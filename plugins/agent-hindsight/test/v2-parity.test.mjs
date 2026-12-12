import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  CORRECTION_GUIDANCE,
  RECALL_FAILED_NOTE,
  RELAYED_CONTENT_NOTE,
  compileLinePatterns,
  fillTagTemplates,
  formatLocalDate,
  formatMemoryLine,
  normalizeExtraOptions,
  parseSessionContext,
  stripQueryLines,
  withRelayedNote,
} from "../src/banks.mjs";
import { runCli } from "../src/cli.mjs";
import {
  fetchSessionContext,
  recallMemories,
  reflectMemory,
  retainTurns,
} from "../src/client.mjs";
import {
  RECALL_BLOCKED_OPTIONS,
  loadProfileConfig,
  resolveEffectiveBank,
  writeProfileConfigAtomic,
} from "../src/config.mjs";
import { handleRecallHook, handleSessionStart, handleSessionStartAsync } from "../src/hooks.mjs";
import { markExtraBankFailed } from "../src/state.mjs";
import { extractNewTurns, formatToolCallLines } from "../src/transcript.mjs";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "agent-hindsight-v2-"));
}

function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      handler(req, res, body);
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

test("formatLocalDate and formatMemoryLine match Hermes 2.0.0 date formatting", () => {
  // 18:30 UTC on Nov 24 is already Nov 25 in Asia/Ho_Chi_Minh (UTC+7)
  assert.equal(formatLocalDate("2026-11-24T18:30:00Z", "Asia/Ho_Chi_Minh"), "2026-11-25");
  // Naive timestamp treated as UTC
  assert.equal(formatLocalDate("2026-11-24T18:30:00", "Asia/Ho_Chi_Minh"), "2026-11-25");
  assert.equal(formatLocalDate("2026-11-24", "UTC"), "2026-11-24");
  assert.equal(formatLocalDate("not-a-date", "UTC"), "");
  assert.equal(formatLocalDate(null, "UTC"), "");

  assert.equal(
    formatMemoryLine({ text: "Plain fact" }, { timeZone: "UTC" }),
    "Plain fact"
  );
  assert.equal(
    formatMemoryLine(
      {
        text: "Deployed service",
        mentioned_at: "2026-11-25T10:00:00Z",
        occurred_start: "2026-11-24T12:00:00Z",
        occurred_end: "2026-11-24T14:00:00Z",
      },
      { timeZone: "UTC" }
    ),
    "Deployed service (mentioned: 2026-11-25) [occurred: 2026-11-24]"
  );
  assert.equal(
    formatMemoryLine(
      {
        text: "Migration window",
        mentioned_at: "2026-11-26T00:00:00Z",
        occurred_start: "2026-11-20T00:00:00Z",
        occurred_end: "2026-11-25T00:00:00Z",
      },
      { timeZone: "UTC" }
    ),
    "Migration window (mentioned: 2026-11-26) [occurred: 2026-11-20 → 2026-11-25]"
  );
  assert.equal(
    formatMemoryLine(
      { text: "Started on-call", occurred_start: "2026-12-01T00:00:00Z" },
      { timeZone: "UTC" }
    ),
    "Started on-call [occurred from: 2026-12-01]"
  );
  assert.equal(
    formatMemoryLine(
      { text: "Freeze ended", occurred_end: "2026-12-05T00:00:00Z" },
      { timeZone: "UTC" }
    ),
    "Freeze ended [occurred until: 2026-12-05]"
  );
});

test("compileLinePatterns and stripQueryLines preserve regex commas and degrade safely", () => {
  // Commas inside regex quantifiers must NOT split patterns
  const parsed = compileLinePatterns("^\\[meta\\]\\s+\\w{1,3}:.*$\n[invalid(");
  assert.equal(parsed.patterns.length, 1);
  assert.equal(parsed.warnings.length, 1);

  const query = "[meta] id: 123\nHow do we rotate the TLS cert?";
  assert.equal(stripQueryLines(query, parsed.patterns), "How do we rotate the TLS cert?");

  // If every line matches, degrade to original query instead of emptying recall
  const allMatch = "[meta] id: 123\n[meta] env: prod";
  assert.equal(stripQueryLines(allMatch, parsed.patterns), allMatch);
});

test("parseSessionContext and normalizeExtraOptions validate entries and block protected keys", () => {
  const sc = parseSessionContext("mental_model:arch, page:runbook, bare-id, unknown:foo, page:");
  assert.deepEqual(sc.entries, [
    { kind: "mental_model", ref: "arch" },
    { kind: "page", ref: "runbook" },
    { kind: "mental_model", ref: "bare-id" },
  ]);
  assert.equal(sc.warnings.length, 2);

  const opts = normalizeExtraOptions(
    { include: { entities: { max_tokens: 200 } }, tags: ["evil"], tag_groups: [], query: "hijack" },
    RECALL_BLOCKED_OPTIONS,
    "recallOptions"
  );
  assert.deepEqual(opts.options, { include: { entities: { max_tokens: 200 } } });
  assert.equal(opts.warnings.length, 3);
});

test("recall_exclude_tags sends tag_groups, split mode divides max_tokens across active banks, and pass-through options merge safely", async () => {
  const tmp = makeTempDir();
  const seenRequests = [];
  const { server, url } = await startMockServer((req, res, body) => {
    const parsed = body ? JSON.parse(body) : null;
    seenRequests.push({ method: req.method, url: req.url, body: parsed });
    res.writeHead(200, { "Content-Type": "application/json" });
    if (req.url.endsWith("/memories/recall")) {
      res.end(
        JSON.stringify({
          results: [
            {
              text: `hit from ${req.url}`,
              mentioned_at: "2026-12-08T05:00:00Z",
            },
          ],
        })
      );
      return;
    }
    if (req.url.endsWith("/reflect")) {
      res.end(JSON.stringify({ text: "synthesized answer" }));
      return;
    }
    res.end(JSON.stringify({ ok: true }));
  });

  try {
    const cfgDir = path.join(tmp, "cfg");
    const stateDir = path.join(tmp, "state");
    writeProfileConfigAtomic(cfgDir, "work", {
      api_url: url,
      bank_id: "work",
      recall_additional_banks: ["team-kb", "paused-kb"],
      recall_tags: ["profile:work"],
      recall_tags_match: "any_strict",
      recall_exclude_tags: ["scratch", "archived"],
      recall_max_tokens: 3000,
      recall_max_tokens_mode: "split",
      recall_query_strip_patterns: ["^HEADER:"],
      recall_max_input_chars: 40,
      reflect_budget: "low",
      recall_options: { custom_flag: true, tags: ["override-attempt"] },
      reflect_options: { max_tokens: 512, query: "override-attempt" },
      retain_options: { custom_retain_hint: "v2", operation_id: "override-attempt" },
    });

    const cfg = loadProfileConfig("work", { configDir: cfgDir, env: {} });
    assert.equal(cfg.recallMaxTokensMode, "split");
    assert.equal(cfg.reflectBudget, "low");
    assert.deepEqual(cfg.recallExcludeTags, ["scratch", "archived"]);
    assert.equal(cfg.warnings.length, 3);

    // Pause paused-kb so split divides 3000 across the 2 active banks (1500 each)
    markExtraBankFailed(stateDir, "recall", "paused-kb", 300000, 1000);
    await recallMemories(cfg, "HEADER: noise noise noise noise\nReal question about nginx", {
      stateDir,
      nowMs: 2000,
    });

    const recallReqs = seenRequests.filter((r) => r.url.endsWith("/memories/recall"));
    assert.equal(recallReqs.length, 2);
    for (const r of recallReqs) {
      assert.equal(r.body.max_tokens, 1500);
      assert.equal(r.body.query, "Real question about nginx");
      assert.equal(r.body.custom_flag, true);
      assert.equal(r.body.tags, undefined);
      assert.equal(r.body.tags_match, undefined);
      assert.deepEqual(r.body.tag_groups, [
        { tags: ["profile:work"], match: "any_strict" },
        { not: { tags: ["scratch", "archived"], match: "any_strict" } },
      ]);
    }

    // Reflect uses reflect_budget="low" while recall used default budget="mid"
    await reflectMemory(cfg, "HEADER: drop me\nSummarize architecture");
    const reflectReq = seenRequests.find((r) => r.url.endsWith("/reflect"));
    assert.equal(reflectReq.body.budget, "low");
    assert.equal(reflectReq.body.max_tokens, 512);
    assert.equal(reflectReq.body.query, "Summarize architecture");

    // Retain passes through custom top-level field without overriding operation_id
    await retainTurns(cfg, {
      conversationId: "conv-1",
      turns: [{ user: "u", assistant: "a" }],
      operationId: "op-real-id",
      stateDir,
    });
    const retainReq = seenRequests.find((r) => r.url.endsWith("/memories"));
    assert.equal(retainReq.body.custom_retain_hint, "v2");
    assert.equal(retainReq.body.operation_id, "op-real-id");
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("handleSessionStartAsync loads session_context (mental models + pages with legacy fallback) and skips HTTP when unset", async () => {
  const tmp = makeTempDir();
  const hits = [];
  const { server, url } = await startMockServer((req, res) => {
    hits.push(req.url);
    if (req.url === "/v1/default/banks/work/mental-models/arch-mm?detail=content") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ name: "Architecture", content: "Use Postgres RLS." }));
      return;
    }
    if (req.url === "/v1/default/banks/work/pages/ops-page") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "not found" }));
      return;
    }
    if (req.url === "/v1/default/banks/work/knowledge-base/pages/ops-page") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ name: "Ops Runbook", body: "Always verify readback." }));
      return;
    }
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "boom" }));
  });

  try {
    const cfgDir = path.join(tmp, "cfg");
    const stateDir = path.join(tmp, "state");

    // 1. No session_context -> zero HTTP requests
    writeProfileConfigAtomic(cfgDir, "clean", { api_url: url, bank_id: "clean" });
    const cleanOut = await handleSessionStartAsync(
      "agy",
      { conversationId: "s0", cwd: tmp },
      { configDir: cfgDir, stateDir, disableAgentProfiles: true, env: { AGENT_PROFILE: "clean" } }
    );
    assert.equal(hits.length, 0);
    assert.match(cleanOut.injectSteps[0].systemMessage.systemMessage, /Hindsight bank: `clean`/);

    // 2. Configured session_context -> loads mental model + fallback page in order, ignores failing entry
    writeProfileConfigAtomic(cfgDir, "work", {
      api_url: url,
      bank_id: "work",
      session_context: ["mental_model:arch-mm", "mental_model:broken-mm", "page:ops-page"],
    });
    const out = await handleSessionStartAsync(
      "agy",
      { conversationId: "s1", cwd: tmp },
      { configDir: cfgDir, stateDir, disableAgentProfiles: true, env: { AGENT_PROFILE: "work" } }
    );
    const msg = out.injectSteps[0].systemMessage.systemMessage;
    assert.match(msg, /# Hindsight Session Context/);
    assert.match(msg, /## Architecture\nUse Postgres RLS\./);
    assert.match(msg, /## Ops Runbook\nAlways verify readback\./);
    assert.ok(msg.indexOf("## Architecture") < msg.indexOf("## Ops Runbook"));

    // Direct fetchSessionContext helper works identically
    const direct = await fetchSessionContext(
      loadProfileConfig("work", { configDir: cfgDir, env: {} }),
      "work"
    );
    assert.match(direct, /## Architecture/);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("handleRecallHook injects dated bullets, strips boilerplate before truncation, and CLI reports version 2.0.0", async () => {
  const tmp = makeTempDir();
  try {
    const cfgDir = path.join(tmp, "cfg");
    const stateDir = path.join(tmp, "state");
    writeProfileConfigAtomic(cfgDir, "personal", {
      api_url: "http://127.0.0.1:8888",
      bank_id: "personal",
      recall_query_strip_patterns: ["^NOISE:"],
      recall_max_input_chars: 30,
      recall_max_tokens_mode: "split",
      reflect_budget: "low",
    });

    let seenQuery = "";
    const out = await handleRecallHook(
      "agy",
      {
        conversationId: "c-v2",
        cwd: tmp,
        lastUserInput: "NOISE: 123456789012345678901234567890\nHow does backup work?",
      },
      {
        configDir: cfgDir,
        stateDir,
        disableAgentProfiles: true,
        env: { AGENT_PROFILE: "personal" },
        timeZone: "UTC",
        recallFn: async (_cfg, q) => {
          seenQuery = q;
          return {
            results: [
              {
                text: "Backups run nightly via restic.",
                mentioned_at: "2026-12-07T10:00:00Z",
                occurred_start: "2026-12-01T00:00:00Z",
                occurred_end: "2026-12-01T00:00:00Z",
              },
            ],
          };
        },
      }
    );
    assert.equal(seenQuery, "How does backup work?");
    const msg = out.injectSteps[0].systemMessage.systemMessage;
    assert.match(
      msg,
      /- Backups run nightly via restic\. \(mentioned: 2026-12-07\) \[occurred: 2026-12-01\]/
    );

    // CLI version & status JSON
    let verOut = "";
    assert.equal(await runCli(["--version"], { stdout: (s) => (verOut += s) }), 0);
    assert.equal(verOut.trim(), "2.0.0");

    let statusOut = "";
    assert.equal(
      await runCli(["status", "--json", "--config-dir", cfgDir], {
        stdout: (s) => (statusOut += s),
        disableAgentProfiles: true,
        env: { AGENT_PROFILE: "personal" },
      }),
      0
    );
    const parsedStatus = JSON.parse(statusOut);
    assert.equal(parsedStatus.recallMaxTokensMode, "split");
    assert.equal(parsedStatus.reflectBudget, "low");
    assert.deepEqual(parsedStatus.recallQueryStripPatterns, ["^NOISE:"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("fillTagTemplates, timeout seconds fallback, recall failure note, and correction guidance match Hermes 2.0.0", async () => {
  assert.deepEqual(
    fillTagTemplates(
      ["profile:{profile}", "project:{project}", "topic:{missing}", "ws:{workspace}", "plain"],
      { profile: "work", project: "billing", workspace: "billing" }
    ),
    ["profile:work", "project:billing", "topic:{missing}", "ws:billing", "plain"]
  );
  // Empty known placeholder drops the tag
  assert.deepEqual(
    fillTagTemplates(["project:{project}", "profile:{profile}"], { profile: "work", project: "" }),
    ["profile:work"]
  );
  assert.equal(withRelayedNote("chat context."), `chat context. ${RELAYED_CONTENT_NOTE}`);

  const tmp = makeTempDir();
  try {
    const cfgDir = path.join(tmp, "cfg");
    const stateDir = path.join(tmp, "state");
    const repo = path.join(tmp, "my-service");
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });

    // Single `timeout` (seconds) maps to both recallTimeoutMs and retainTimeoutMs
    writeProfileConfigAtomic(cfgDir, "work", {
      api_url: "http://127.0.0.1:8888",
      bank_id: "work",
      timeout: 12,
      recall_tags: ["profile:{profile}", "project:{project}"],
      recall_exclude_tags: ["skip:{project}"],
      retain_tags: ["project:{project}"],
    });
    const cfg = loadProfileConfig("work", { configDir: cfgDir, env: {} });
    assert.equal(cfg.recallTimeoutMs, 12000);
    assert.equal(cfg.retainTimeoutMs, 12000);

    // HINDSIGHT_TIMEOUT env var also works when config omits timeout
    writeProfileConfigAtomic(cfgDir, "envt", { api_url: "http://127.0.0.1:8888", bank_id: "envt" });
    const envCfg = loadProfileConfig("envt", {
      configDir: cfgDir,
      env: { HINDSIGHT_TIMEOUT: "9" },
    });
    assert.equal(envCfg.recallTimeoutMs, 9000);
    assert.equal(envCfg.retainTimeoutMs, 9000);

    // Explicit recall_timeout_ms overrides `timeout`
    writeProfileConfigAtomic(cfgDir, "ov", {
      api_url: "http://127.0.0.1:8888",
      bank_id: "ov",
      timeout: 12,
      recall_timeout_ms: 4500,
    });
    const ovCfg = loadProfileConfig("ov", { configDir: cfgDir, env: {} });
    assert.equal(ovCfg.recallTimeoutMs, 4500);
    assert.equal(ovCfg.retainTimeoutMs, 12000);

    // Resolved tag placeholders inside repo vs outside repo
    const inRepo = resolveEffectiveBank(cfg, { cwd: repo }, { homeDir: tmp });
    assert.deepEqual(inRepo.recallTags, ["profile:work", "project:my-service"]);
    assert.deepEqual(inRepo.recallExcludeTags, ["skip:my-service"]);
    assert.deepEqual(inRepo.retainTags, ["project:my-service"]);
    const outRepo = resolveEffectiveBank(cfg, { cwd: tmp }, { homeDir: tmp });
    assert.deepEqual(outRepo.recallTags, ["profile:work"]);
    assert.deepEqual(outRepo.recallExcludeTags, []);
    assert.deepEqual(outRepo.retainTags, []);

    // SessionStart includes correction guidance in hybrid mode, omits in context-only mode
    const ssHybrid = handleSessionStart(
      "agy",
      { conversationId: "s-hyb", cwd: repo },
      { configDir: cfgDir, stateDir, disableAgentProfiles: true, env: { AGENT_PROFILE: "work" } }
    );
    assert.ok(ssHybrid.injectSteps[0].systemMessage.systemMessage.includes(CORRECTION_GUIDANCE));

    writeProfileConfigAtomic(cfgDir, "ctxonly", {
      api_url: "http://127.0.0.1:8888",
      bank_id: "ctxonly",
      memory_mode: "context",
    });
    const ssCtx = handleSessionStart(
      "agy",
      { conversationId: "s-ctx", cwd: repo },
      { configDir: cfgDir, stateDir, disableAgentProfiles: true, env: { AGENT_PROFILE: "ctxonly" } }
    );
    assert.equal(
      ssCtx.injectSteps[0].systemMessage.systemMessage.includes(CORRECTION_GUIDANCE),
      false
    );

    // Recall failure injects fixed RECALL_FAILED_NOTE without leaking exception URL/text
    const failOut = await handleRecallHook(
      "agy",
      { conversationId: "c-fail", cwd: repo, lastUserInput: "Check deployment history" },
      {
        configDir: cfgDir,
        stateDir,
        disableAgentProfiles: true,
        env: { AGENT_PROFILE: "work" },
        recallFn: async () => {
          throw new Error("ECONNREFUSED http://secret-internal-host:8888");
        },
      }
    );
    const failMsg = failOut.injectSteps[0].systemMessage.systemMessage;
    assert.equal(failMsg, RECALL_FAILED_NOTE);
    assert.equal(failMsg.includes("secret-internal-host"), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("transcript parser extracts tool call summaries across Antigravity/Claude/Codex and retainTurns sends role=tool + relayed note", async () => {
  const tmp = makeTempDir();
  try {
    // 1. Antigravity transcript with intermediate tool-only PLANNER_RESPONSE + final answer
    const agyTr = path.join(tmp, "agy-tools.jsonl");
    const longArg = "x".repeat(200);
    fs.writeFileSync(
      agyTr,
      [
        JSON.stringify({ type: "USER_INPUT", step_index: 1, content: "Inspect config", created_at: "2026-12-08T01:00:00Z" }),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          step_index: 2,
          tool_calls: [{ name: "read_file", args: { Path: "/etc/hosts", note: longArg } }],
        }),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          step_index: 3,
          content: "Checked hosts file.",
          tool_calls: [{ name: "run_command", args: { CommandLine: "uname -a" } }],
        }),
      ].join("\n") + "\n",
      "utf8"
    );
    const agyTurns = extractNewTurns(agyTr, -1);
    assert.equal(agyTurns.length, 1);
    assert.equal(agyTurns[0].toolCalls.length, 2);
    assert.ok(agyTurns[0].toolCalls[0].startsWith("Tool call: read_file(Path=/etc/hosts, note="));
    assert.ok(agyTurns[0].toolCalls[0].length < 200); // 120-char per-arg cap applied
    assert.equal(agyTurns[0].toolCalls[1], "Tool call: run_command(CommandLine=uname -a)");

    // 2. Claude Code tool_use blocks + 20-call cap
    const manyCalls = Array.from({ length: 23 }, (_, i) => ({ name: `tool_${i}`, args: { n: i } }));
    const capped = formatToolCallLines(manyCalls);
    assert.equal(capped.length, 21);
    assert.equal(capped[20], "... and 3 more tool calls");

    const claudeTr = path.join(tmp, "claude-tools.jsonl");
    fs.writeFileSync(
      claudeTr,
      [
        JSON.stringify({ type: "user", message: { role: "user", content: "Fetch page" }, timestamp: "2026-12-08T02:00:00Z" }),
        JSON.stringify({
          type: "assistant",
          message: {
            role: "assistant",
            content: [{ type: "tool_use", name: "WebFetch", input: { url: "https://example.com" } }],
          },
        }),
        JSON.stringify({
          type: "assistant",
          message: { role: "assistant", content: [{ type: "text", text: "Summary of article." }] },
        }),
      ].join("\n") + "\n",
      "utf8"
    );
    const claudeTurns = extractNewTurns(claudeTr, -1);
    assert.equal(claudeTurns.length, 1);
    assert.deepEqual(claudeTurns[0].toolCalls, ["Tool call: WebFetch(url=https://example.com)"]);

    // 3. retainTurns emits [user, tool, assistant] and appends RELAYED_CONTENT_NOTE to context
    const seen = [];
    const { server, url } = await startMockServer((req, res, body) => {
      seen.push(JSON.parse(body));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    try {
      await retainTurns(
        { apiUrl: url, bankId: "b1", profile: "personal", retainTags: [] },
        { conversationId: "c-tools", turns: agyTurns, agent: "agy", retainTags: ["project:demo"] }
      );
      const item = seen[0].items[0];
      assert.ok(item.context.includes(RELAYED_CONTENT_NOTE));
      assert.deepEqual(item.tags, ["project:demo", "session:agy-c-tools"]);
      const msgs = JSON.parse(item.content);
      assert.equal(msgs.length, 3);
      assert.equal(msgs[0].role, "user");
      assert.equal(msgs[1].role, "tool");
      assert.match(msgs[1].content, /^Tool call: read_file/);
      assert.equal(msgs[2].role, "assistant");
    } finally {
      server.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
