# tamntlib-skills-hermes

Public Hermes configuration, feature, and response verification skills packaged inside [`tamntlib/agent-plugins`](https://github.com/tamntlib/agent-plugins).

> **Hermes only:** Do **not** install this plugin into Antigravity, Claude Code, or Codex.

## Included Skills (3)

- `hermes-configuration-maintenance`: edit, prune, and verify named Hermes profile configuration (`config.yaml` and `.env`), provider fallbacks, MCP secret externalization, API listener binding, and timeout watchdogs.
- `hermes-feature-verification`: verify Hermes features across CLI/TUI, Desktop, Web Dashboard, remote auth, SSH boundaries, and projects/workspaces end to end.
- `hermes-response-verification`: verify claims about Hermes behavior, memory layers, credentials, session history, and runtime retries before answering.

## Installation (Hermes)

- **Read-only (Linux / macOS, no root required):** add `plugins/skills-hermes/skills` to `skills.external_dirs` in `~/.hermes/config.yaml`:
  ```yaml
  skills:
    external_dirs:
      - /path/to/agent-plugins/plugins/skills-hermes/skills
  ```
- **Editable / Background-Curator-managed (Linux):** bind-mount `plugins/skills-hermes/skills` into `~/.hermes/skills/tamntlib/skills-hermes` (via `mount --bind` / `/etc/fstab`) instead of a directory symlink, since Hermes `skill_manage` (`Path.rglob("SKILL.md")`) does not traverse directory symlinks.

## License

Apache-2.0 — see `LICENSE` and `NOTICE.md`.
