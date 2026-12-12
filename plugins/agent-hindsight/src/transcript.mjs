import fs from "node:fs";

const MAX_TOOL_CALLS_PER_TURN = 20;
const MAX_TOOL_ARG_CHARS = 120;

function extractTextContent(content) {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    const parts = [];
    for (const block of content) {
      if (typeof block === "string") {
        parts.push(block);
      } else if (block && typeof block === "object" && block.type === "text" && typeof block.text === "string") {
        parts.push(block.text);
      }
    }
    return parts.join("\n");
  }
  return "";
}

/**
 * Format tool call arguments with per-argument truncation (120 chars), matching Hermes 2.0.0 `_format_arguments`.
 */
export function formatToolArguments(rawArgs) {
  let args = rawArgs;
  if (typeof rawArgs === "string") {
    try {
      args = JSON.parse(rawArgs);
    } catch {
      args = rawArgs;
    }
  }
  if (args && typeof args === "object" && !Array.isArray(args)) {
    return Object.entries(args)
      .map(([k, v]) => {
        const str = typeof v === "string" ? v : JSON.stringify(v);
        return `${k}=${String(str ?? "").slice(0, MAX_TOOL_ARG_CHARS)}`;
      })
      .join(", ");
  }
  return String(args ?? "").slice(0, MAX_TOOL_ARG_CHARS);
}

/**
 * Format collected `{ name, args }` calls into Hermes 2.0.0 `"Tool call: name(k=v, ...)"` lines
 * capped at 20 calls per turn (outputs are never included).
 */
export function formatToolCallLines(calls = []) {
  if (!Array.isArray(calls) || calls.length === 0) {
    return [];
  }
  const lines = calls
    .slice(0, MAX_TOOL_CALLS_PER_TURN)
    .map((c) => `Tool call: ${c.name || "unknown"}(${formatToolArguments(c.args)})`);
  if (calls.length > MAX_TOOL_CALLS_PER_TURN) {
    lines.push(`... and ${calls.length - MAX_TOOL_CALLS_PER_TURN} more tool calls`);
  }
  return lines;
}

function extractRawToolCalls(obj) {
  const calls = [];
  // Antigravity PLANNER_RESPONSE: { tool_calls: [{ name, args }] }
  // OpenAI / Codex assistant: { tool_calls: [{ function: { name, arguments } }] }
  const directList = Array.isArray(obj.tool_calls)
    ? obj.tool_calls
    : Array.isArray(obj.message?.tool_calls)
      ? obj.message.tool_calls
      : [];
  for (const tc of directList) {
    if (!tc || typeof tc !== "object") continue;
    if (tc.function && typeof tc.function === "object") {
      calls.push({ name: String(tc.function.name || "unknown"), args: tc.function.arguments });
    } else if (typeof tc.name === "string") {
      calls.push({ name: tc.name, args: tc.args ?? tc.arguments ?? tc.input });
    }
  }

  // Claude Code assistant content blocks: [{ type: "tool_use", name, input }]
  const blocks = Array.isArray(obj.message?.content)
    ? obj.message.content
    : Array.isArray(obj.content)
      ? obj.content
      : [];
  for (const block of blocks) {
    if (block && typeof block === "object" && block.type === "tool_use" && typeof block.name === "string") {
      calls.push({ name: block.name, args: block.input });
    }
  }

  // Codex / Responses API standalone item: { type: "function_call", name, arguments }
  if (obj.type === "function_call" && typeof obj.name === "string") {
    calls.push({ name: obj.name, args: obj.arguments });
  }
  return calls;
}

/**
 * Parse a transcript JSONL file from Antigravity, Claude Code, or Codex into normalized events.
 */
function readTranscriptEvents(transcriptPath) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return [];
  }
  let text;
  try {
    text = fs.readFileSync(transcriptPath, "utf8");
  } catch {
    return [];
  }

  const events = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) {
      continue;
    }
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== "object") {
      continue;
    }

    // Antigravity format: { type: "USER_INPUT" | "PLANNER_RESPONSE", step_index, content, tool_calls, created_at }
    if (obj.type === "USER_INPUT" && Number.isInteger(obj.step_index)) {
      events.push({
        role: "user",
        step: obj.step_index,
        content: String(obj.content || ""),
        timestamp: String(obj.created_at || ""),
      });
      continue;
    }
    if (obj.type === "PLANNER_RESPONSE") {
      events.push({
        role: "assistant",
        step: Number.isInteger(obj.step_index) ? obj.step_index : i,
        content: String(obj.content || ""),
        toolCalls: extractRawToolCalls(obj),
        timestamp: String(obj.created_at || ""),
      });
      continue;
    }

    if (obj.type === "function_call") {
      const toolCalls = extractRawToolCalls(obj);
      if (toolCalls.length > 0) {
        events.push({
          role: "assistant",
          step: i,
          content: "",
          toolCalls,
          timestamp: String(obj.timestamp || obj.created_at || ""),
        });
      }
      continue;
    }

    // Claude Code / Codex format: { type: "user" | "assistant", message: { role, content }, timestamp }
    const role = obj.message?.role || obj.role || obj.type;
    if (role === "user" && !obj.isMeta) {
      const textVal = extractTextContent(obj.message?.content ?? obj.content);
      if (textVal.trim()) {
        events.push({
          role: "user",
          step: i,
          content: textVal,
          timestamp: String(obj.timestamp || obj.created_at || ""),
        });
      }
    } else if (role === "assistant") {
      const textVal = extractTextContent(obj.message?.content ?? obj.content);
      const toolCalls = extractRawToolCalls(obj);
      if (textVal.trim() || toolCalls.length > 0) {
        events.push({
          role: "assistant",
          step: i,
          content: textVal,
          toolCalls,
          timestamp: String(obj.timestamp || obj.created_at || ""),
        });
      }
    }
  }
  return events;
}

export function latestUserStepIndex(transcriptPath) {
  const events = readTranscriptEvents(transcriptPath);
  let latest = -1;
  for (const ev of events) {
    if (ev.role === "user" && ev.step > latest) {
      latest = ev.step;
    }
  }
  return latest;
}

/**
 * Extract completed (user, assistant) turns with user step strictly greater than `afterStep`,
 * including formatted per-turn tool-call summaries when present.
 */
export function extractNewTurns(transcriptPath, afterStep = -1) {
  const events = readTranscriptEvents(transcriptPath);
  const turns = [];
  let curStep = -1;
  let curUser = "";
  let curTs = "";
  let curAssistant = "";
  let curToolCalls = [];

  const flush = () => {
    if (curStep > afterStep && curUser.trim() && curAssistant.trim()) {
      const turn = {
        step: curStep,
        user: curUser.trim(),
        assistant: curAssistant.trim(),
        timestamp: curTs,
      };
      const formattedCalls = formatToolCallLines(curToolCalls);
      if (formattedCalls.length > 0) {
        turn.toolCalls = formattedCalls;
      }
      turns.push(turn);
    }
    curStep = -1;
    curUser = "";
    curTs = "";
    curAssistant = "";
    curToolCalls = [];
  };

  for (const ev of events) {
    if (ev.role === "user") {
      flush();
      curStep = ev.step;
      curUser = ev.content;
      curTs = ev.timestamp;
    } else if (ev.role === "assistant" && curStep >= 0) {
      if (Array.isArray(ev.toolCalls) && ev.toolCalls.length > 0) {
        curToolCalls.push(...ev.toolCalls);
      }
      const trimmed = ev.content.trim();
      if (trimmed) {
        curAssistant = trimmed;
      }
    }
  }
  flush();
  return turns;
}
