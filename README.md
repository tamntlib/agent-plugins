# tamntlib/agent-plugins

A public multi-plugin marketplace monorepo for **Antigravity**, **Claude Code**, **Codex**, and **Hermes**. Every plugin under `plugins/` is independently installable and loosely coupled through a single convention (`AGENT_PROFILE`, defaulting to `default`).

## Plugins

| Plugin Name | Directory | Purpose | Target Agents |
|---|---|---|---|
| `tamntlib-agent-profiles` | `plugins/agent-profiles/` | Cross-platform, zero-dep multi-profile isolation (`SessionStart` hooks, `CLAUDE_ENV_FILE`, rules, skill, CLI) | Antigravity, Claude Code, Codex |
| `tamntlib-agent-hindsight` | `plugins/agent-hindsight/` | Cross-platform, zero-dep Hindsight memory bridge (auto-recall, background auto-retain, MCP proxy, CLI) | Antigravity, Claude Code, Codex |
| `tamntlib-skills` | `plugins/skills/` | 20 reusable cross-agent engineering workflows and profile-isolated integration skills | Antigravity, Claude Code, Codex, Hermes |
| `tamntlib-hermes-builtin-skills` | `plugins/hermes-builtin-skills/` | Curated built-in skills synced from `NousResearch/hermes-agent` (MIT) for non-Hermes agents | Antigravity, Claude Code, Codex |
| `tamntlib-skills-hermes` | `plugins/skills-hermes/` | 3 public Hermes configuration, feature, and response verification skills | Hermes |
| `hermes-cdp-cleanup` | `plugins/hermes-cdp-cleanup/` | Standalone Hermes plugin that stops per-task `browser_exec` CDP supervisors after each turn (`NousResearch/hermes-agent#154330` workaround) | Hermes |

## Prerequisites

- **Node.js >= 18** on `PATH` for `tamntlib-agent-profiles` and `tamntlib-agent-hindsight`.
- A running **Hindsight API server** (default `http://127.0.0.1:8888`) if you use `tamntlib-agent-hindsight`.

## Installation

### Claude Code

Register the marketplace once, then install only the plugins you need (do **not** install Hermes-only plugins `tamntlib-skills-hermes` or `hermes-cdp-cleanup`):

```bash
/plugin marketplace add tamntlib/agent-plugins
/plugin install tamntlib-agent-profiles --marketplace tamntlib/agent-plugins
/plugin install tamntlib-agent-hindsight --marketplace tamntlib/agent-plugins
/plugin install tamntlib-skills --marketplace tamntlib/agent-plugins
/plugin install tamntlib-hermes-builtin-skills --marketplace tamntlib/agent-plugins
```

### Antigravity

Clone the repository and install individual plugin directories with `agy plugin install` (or symlink each directory into `~/.gemini/config/plugins/<plugin-name>` for live updates; do **not** install Hermes-only plugins):

```bash
git clone https://github.com/tamntlib/agent-plugins.git
agy plugin install ./agent-plugins/plugins/agent-profiles
agy plugin install ./agent-plugins/plugins/agent-hindsight
agy plugin install ./agent-plugins/plugins/skills
agy plugin install ./agent-plugins/plugins/hermes-builtin-skills
```

### Codex

Register `.agents/plugins/marketplace.json` from your checkout to install `tamntlib-agent-profiles`, `tamntlib-agent-hindsight`, `tamntlib-skills`, or `tamntlib-hermes-builtin-skills` (skip `tamntlib-skills-hermes`, which is Hermes-only). On Codex, `tamntlib-agent-hindsight` uses `SessionStart` + `Stop` hooks and exposes MCP `recall`/`reflect`/`retain` tools.

### Hermes

Do **not** install `plugins/hermes-builtin-skills/`, `plugins/agent-profiles/`, or `plugins/agent-hindsight/` into Hermes (Hermes already ships built-in skills, native `hermes profile`, and its own official `hindsight` plugin), and do **not** clone the whole monorepo inside `~/.hermes/skills/`.

Expose only `plugins/skills/skills` and `plugins/skills-hermes/skills` using one of two patterns:

- **Read-only (Linux / macOS, no root required):** add both directories to `skills.external_dirs` in `~/.hermes/config.yaml`:
  ```yaml
  skills:
    external_dirs:
      - /path/to/agent-plugins/plugins/skills/skills
      - /path/to/agent-plugins/plugins/skills-hermes/skills
  ```
- **Editable / Background-Curator-managed (Linux):** use `mount --bind` (and `/etc/fstab` with `bind,nofail`) into `~/.hermes/skills/tamntlib/{skills,skills-hermes}` instead of directory symlinks, because Hermes `skill_manage` (`Path.rglob("SKILL.md")`) does not traverse directory symlinks.

If you use Hermes multi-profile (`default`, `work`, etc.) with profile-scoped skills under `tamntlib-skills`, set `AGENT_PROFILE=<profile>` in each profile's `.env` (`~/.hermes/.env`, `~/.hermes/profiles/<name>/.env`) **and** allowlist `AGENT_PROFILE` under `terminal.env_passthrough` in each profile's `config.yaml` (then restart `hermes-gateway`):

```yaml
terminal:
  env_passthrough:
    - AGENT_PROFILE
```

Without `terminal.env_passthrough`, Hermes's `execute_code` sandbox strips `AGENT_PROFILE` by default, and `gateway.multiplex_profiles` will not inject per-profile `AGENT_PROFILE` values into `terminal` or `execute_code` subprocesses.

Standalone Hermes plugins can be installed directly by subdirectory:

```bash
hermes plugins install https://github.com/tamntlib/agent-plugins#plugins/hermes-cdp-cleanup --enable
```

## Profile & Configuration Convention

- Single environment variable: `AGENT_PROFILE` (defaults to `default` when unset).
- Skill integration credentials live under `~/.config/tamntlib-skills/{profile}/{skill}/{target}/` (`0700` dirs, `0600` files), where `{target}` is `default` (optional profile default) or `{name}` (project/workspace/env override).
- `tamntlib-agent-profiles` config lives under `~/.config/agent-profiles/config.json` (Windows: `%APPDATA%\agent-profiles\config.json`).
- `tamntlib-agent-hindsight` config lives under `~/.config/agent-hindsight/{profile}/` (Windows: `%APPDATA%\agent-hindsight\{profile}\`).

## License

Apache-2.0 — see `LICENSE` and `NOTICE.md`.
