# tamntlib-skills

Reusable cross-agent workflows and profile-isolated integration skills packaged as a standalone plugin inside [`tamntlib/agent-plugins`](https://github.com/tamntlib/agent-plugins).

## Included Skills (19)

- **Profile-isolated integrations (`~/.config/tamntlib-skills/{profile}/{skill}/`, default `{profile}` = `default`):**
  `agent-vault`, `backlog`, `discord`, `facebook`, `gh`, `gws`, `microsoft-graph`, `microsoft-teams`, `slack`, `telegram`
- **Cloud & browser CLI workflows (native CLI profile/configuration contracts):**
  `agent-browser`, `aws`, `gcloud`
- **General engineering & agent workflows:**
  `agent-corrective-action`, `authorization-aware-execution`, `git-cleanup`, `local-agent-context`, `minimal-override-configuration`, `project-local-development`

## Installation

- **Claude Code:**
  ```bash
  /plugin marketplace add tamntlib/agent-plugins
  /plugin install tamntlib-skills --marketplace tamntlib/agent-plugins
  ```
- **Antigravity:**
  ```bash
  git clone https://github.com/tamntlib/agent-plugins.git
  agy plugin install ./agent-plugins/plugins/skills
  ```
- **Codex:** install `tamntlib-skills` via `.agents/plugins/marketplace.json`.
- **Hermes:** expose `plugins/skills/skills` via `skills.external_dirs` (read-only) or a Linux bind mount under `~/.hermes/skills/tamntlib/skills` (editable/Curator-managed; avoid directory symlinks because `skill_manage` / `Path.rglob` skips them). For multi-profile setups, also add `AGENT_PROFILE` to `terminal.env_passthrough` in each profile's `config.yaml` (see step 4 below).

## Configuration Convention

1. For profile-scoped skills (`{profile}` `<=64` lowercase `[a-z0-9]` with single hyphens; order: explicit task scope -> `AGENT_PROFILE` -> active session/workspace profile context):
   - **Active profile present:** Privately consult only `~/.config/tamntlib-skills/{profile}/{skill}/` and fail closed if missing—never fall back to `default`, another profile, or host default tool configs.
   - **No profile active (`default`):** Consult `~/.config/tamntlib-skills/default/{skill}/` first; for standalone CLIs with native host configs (`gh`, `gws`), fall back to the host's default CLI config/env only when `~/.config/tamntlib-skills/default/{skill}/` does not exist.
2. For `.env`-keyed API skills (`backlog`, `discord`, `facebook`, `microsoft-graph`, `microsoft-teams`, `slack`, `telegram`), existing explicit process-environment presence wins (including empty values) before consulting `~/.config/tamntlib-skills/{profile}/{skill}/`.
3. Keep user-owned `tamntlib-skills/`, `{profile}/`, and `{skill}/` directories at `0700` and `.env`/credential files at `0600` (or equivalent owner-only Windows ACLs).
4. **Hermes multi-profile note:** Because these shared skills stay agent-neutral (without Hermes-specific `required_environment_variables` frontmatter), set `AGENT_PROFILE=<profile>` in each Hermes profile's `.env` and add `AGENT_PROFILE` to `terminal.env_passthrough` in each profile's `config.yaml` (then restart `hermes-gateway`). Otherwise `execute_code` strips `AGENT_PROFILE` and `gateway.multiplex_profiles` will not resolve per-profile values into child processes.

## License

Apache-2.0 — see `LICENSE` and `NOTICE.md`.
