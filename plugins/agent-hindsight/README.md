# tamntlib-agent-hindsight

Cross-platform, **zero-dependency** Node.js plugin that connects **Antigravity**, **Claude Code**, and **Codex** to a [Hindsight](https://github.com/vectorize-io/hindsight) memory server with strict per-profile isolation.

- **Zero dependencies**: Node.js >= 18 built-in `fetch`, atomic JSON conversation state (no SQLite native bindings), works on Windows, macOS, Linux, and WSL.
- **Profile-isolated**: automatically integrates with `tamntlib-agent-profiles` when installed (fail-closed on conflicts/errors), or works standalone via `AGENT_PROFILE` (default `default`).
- **Auto-recall & background auto-retain**: injects relevant memories before each turn and asynchronously retains completed turns on `Stop` without blocking the agent loop.
- **Secret-safe MCP proxy**: bundles a stdio-to-Streamable-HTTP MCP proxy (`scripts/mcp.mjs`) that reads your local `config.json` and `0600` `.env` at runtime — zero credentials in plugin manifests.

## Prerequisites

- **Node.js >= 18** on `PATH` (`node --version`).
- A running **Hindsight API server** (default `http://127.0.0.1:8888`).
- Optional: `tamntlib-agent-profiles` for workspace/marker-based multi-profile resolution (otherwise uses `AGENT_PROFILE`, defaulting to `default`).

## Installation

> **Hermes:** Do **not** install this plugin into Hermes. Use Hermes's official `hindsight` plugin instead; you can share a single config file across both by setting `"extends": "~/.hermes/hindsight/config.json"` inside `~/.config/agent-hindsight/<profile>/config.json`.

### Antigravity

```bash
git clone https://github.com/tamntlib/agent-plugins.git
agy plugin install ./agent-plugins/plugins/agent-hindsight
```

Antigravity automatically loads `plugin.json`, `hooks.json` (`SessionStart`, `PreInvocation`, `Stop`), `mcp_config.json`, `rules/AGENTS.md`, and `skills/agent-hindsight/SKILL.md`.

### Claude Code

```bash
/plugin marketplace add tamntlib/agent-plugins
/plugin install tamntlib-agent-hindsight --marketplace tamntlib/agent-plugins
```

Claude Code automatically loads `.claude-plugin/plugin.json`, `hooks/claude-hooks.json` (`SessionStart`, `UserPromptSubmit`, `Stop`), `.mcp.json`, and `skills/agent-hindsight/SKILL.md`.

### Codex

Install `tamntlib-agent-hindsight` via `.agents/plugins/marketplace.json` from the repository checkout. Codex loads `.codex-plugin/plugin.json`, `hooks/codex-hooks.json` (`SessionStart`, `Stop`), `.mcp.json` (use MCP `recall`/`reflect`/`retain` for on-demand queries), and `skills/agent-hindsight/SKILL.md`.

## Configuration

Run `init` for each profile you want to customize:

```bash
node bin/agent-hindsight.mjs init --profile default --url http://127.0.0.1:8888 --bank default
```

If your Hindsight API server enforces bearer-token auth, store the key in a private `0600` `.env` file beside `config.json`:

```bash
chmod 700 ~/.config/agent-hindsight/default
printf 'HINDSIGHT_API_KEY=<your-api-key>\n' > ~/.config/agent-hindsight/default/.env
chmod 600 ~/.config/agent-hindsight/default/.env
```

Files live under `~/.config/agent-hindsight/<profile>/` (or `%APPDATA%\agent-hindsight\<profile>\` on Windows):

- `config.json` (`0600`): non-secret settings supporting both `camelCase` and Hermes `snake_case` keys (`extends`, `apiUrl`, `bankId`, `bankIdTemplate`, `trustedProjectDirs`, `mirrorToOwnBank`, `additionalBanks`, `recallAdditionalBanks`, `memoryMode`, `autoRecall`, `autoRetain`, `budget`, `reflectBudget`, `maxTokens`, `recallMaxTokensMode`, `recallMaxInputChars`, `recallQueryStripPatterns`, `recallPromptPreamble`, `recallPrefetchMethod`, `reflectTags`, `reflectTagsMatch`, `recallMinScores`, `recallTags`, `recallTagsMatch`, `recallExcludeTags`, `recallTypes`, `sessionContext`, `recallOptions`, `reflectOptions`, `retainOptions`, `retainTags`, `observationScopes`, `retainAsync`, `retainEveryNTurns`, `retainContext`, `retainStrategy`, `retainUserPrefix`, `retainAssistantPrefix`, `retainSource`, `timeout`, `recallTimeoutMs`, `retainTimeoutMs`). Use `"extends": "/path/to/base/config.json"` (supports `~/` and relative paths) to inherit a shared config file and override only client-specific fields (such as `"retainSource": ""`).
- `.env` (`0600`, optional): secret/endpoint overrides (`HINDSIGHT_API_KEY`, `HINDSIGHT_API_URL`, `HINDSIGHT_BANK_ID`, `HINDSIGHT_BANK_ID_TEMPLATE`, `HINDSIGHT_MCP_URL`, `HINDSIGHT_TIMEOUT`, `HINDSIGHT_RETAIN_STRATEGY`, `HINDSIGHT_RETAIN_SOURCE`, `HINDSIGHT_RETAIN_CONTEXT`, `HINDSIGHT_RETAIN_USER_PREFIX`, `HINDSIGHT_RETAIN_ASSISTANT_PREFIX`, `HINDSIGHT_RETAIN_OBSERVATION_SCOPES`, `HINDSIGHT_RETAIN_TAGS`).

Multi-bank, recall, and retain semantics mirror Hermes Hindsight `2.0.0` 1:1 across hook-based agents: `.hindsight/config.toml` lookup in `trustedProjectDirs` -> `bankIdTemplate` (`{project}` from git root, linked worktrees, and symlinks) -> static `bankId`; tag template placeholders (`{profile}`, `{project}`, `{workspace}`, `{platform}`, `{user}`); multi-bank write fan-out (`mirrorToOwnBank`, `additionalBanks`) and concurrent recall (`recallAdditionalBanks`) with `recallMaxTokensMode` (`"per_bank"` / `"split"`), 80% extra-bank timeout, and 5-minute cooldown; dated recall bullets (`mentioned` / `occurred`), fixed recall-failure notice, correction guidance, `recallQueryStripPatterns` before `recallMaxInputChars` (`800`), `recallExcludeTags` via `tag_groups`, `recallMinScores`, `reflectBudget`, `sessionContext` (`mental_model:<id>` / `page:<id>` injected on `SessionStart`), per-turn tool-call summaries with relayed-content context note, `timeout` (seconds) fallback, safe pass-through API options (`recallOptions` / `reflectOptions` / `retainOptions` with protected isolation keys blocked), `recallPrefetchMethod` (`"recall"` / `"reflect"`), `retainEveryNTurns`, and persistent transient-failure retry queue with idempotent `operation_id`. Dedicated banks automatically default to `recallTags: []`, `retainTags: []`, and `observationScopes: "shared"`; shared `"default"` banks preserve `profile:<active>` tag isolation automatically.

## Verification

```bash
npm test
node bin/agent-hindsight.mjs doctor --no-network
```

## License

Apache-2.0
