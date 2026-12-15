# tamntlib-skills

Reusable cross-agent workflows and profile-isolated integration skills packaged as a standalone plugin inside [`tamntlib/agent-plugins`](https://github.com/tamntlib/agent-plugins).

## Included Skills (20)

- **Profile-isolated integrations (`~/.config/tamntlib-skills/{profile}/{skill}/{target}/`, default `{profile}` = `default`, `{target}` = `default` or `{name}`):**
  `agent-vault`, `aws`, `backlog`, `cloudflare`, `discord`, `facebook`, `gcloud`, `gh`, `gws`, `microsoft-graph`, `microsoft-teams`, `slack`, `telegram`
- **Browser CLI workflow (profile-routed CDP endpoint):**
  `agent-browser`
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

1. For profile-scoped integration skills, resolve `{profile}` (`<=64` lowercase `[a-z0-9]` with single hyphens; order: explicit task scope -> `AGENT_PROFILE` -> active session/workspace profile context) and `{target}` (`default` for the profile's optional default, or a `{name}` override matching `^[a-z0-9][a-z0-9-]*$`):
   - **Target resolution order within `{profile}`:** explicit user/task target -> repo local context (`AGENTS.override.md`, e.g., `- Skill targets: gh -> acme, slack -> acme-corp, aws -> acme--staging`) -> unique exact match against existing `{profile}/{skill}/{name}/` directories by target workspace/org URL or repo name -> `default/` when configured and non-conflicting. Stop and ask on ambiguity.
   - **Fail-closed override & profile isolation:** If an explicit or declared `{target}` override is missing or invalid, fail closed—never fall back to `default/` inside `{profile}`. When an active profile is present, privately consult only `~/.config/tamntlib-skills/{profile}/{skill}/{target}/` and fail closed if missing—never fall back to `default` profile, another profile, or host default tool configs.
   - **No profile active (`default`):** Consult `~/.config/tamntlib-skills/default/{skill}/{target}/` first; for standalone CLIs with native host configs (`aws`, `cloudflare`, `gcloud`, `gh`, `gws`), fall back to the host's default CLI config/env only when `{target}` is `default` and `~/.config/tamntlib-skills/default/{skill}/default/` does not exist.
2. For `.env`-keyed API skills (`backlog`, `discord`, `facebook`, `microsoft-graph`, `microsoft-teams`, `slack`, `telegram`), existing explicit process-environment presence wins (including empty values) before consulting `~/.config/tamntlib-skills/{profile}/{skill}/{target}/`.
3. Keep user-owned `tamntlib-skills/`, `{profile}/`, `{skill}/`, and `{target}/` directories at `0700` and `.env`/credential files at `0600` (or equivalent owner-only Windows ACLs).
4. **Hermes multi-profile note:** Because these shared skills stay agent-neutral (without Hermes-specific `required_environment_variables` frontmatter), set `AGENT_PROFILE=<profile>` in each Hermes profile's `.env` and add `AGENT_PROFILE` to `terminal.env_passthrough` in each profile's `config.yaml` (then restart `hermes-gateway`). Otherwise `execute_code` strips `AGENT_PROFILE` and `gateway.multiplex_profiles` will not resolve per-profile values into child processes.

## License

Apache-2.0 — see `LICENSE` and `NOTICE.md`.
