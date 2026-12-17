---
name: agent-vault
description: Use whenever creating, loading, rotating, or using SSH keys, logins, passwords, TOTP, secrets, or vault-backed .env configs—supports profile-isolated Bitwarden CLI (with RAM-only SSH keys) and Infisical REST API.
version: 0.2.0
author: tamntlib
license: Apache-2.0
platforms:
- linux
- macos
tags:
- agent-vault
- vault
- bitwarden
- infisical
- dotenv
- secrets
- ssh
- credentials
- authentication
related_skills: []
---

# Agent Vault (`agent-vault`)

Discover, blindly inject, create, and manage profile-isolated credentials—logins (username, password, TOTP), secure secrets, RAM-only SSH keys, and opt-in vault-backed `.env` configurations—across **Bitwarden CLI (`bw`)** and **Infisical REST API (`curl` + `jq`)** under `~/.config/tamntlib-skills/`.

## Backend References

Load only the backend guide needed for the active operation:

- **Bitwarden** (SSH keys, interactive logins/TOTP, secure notes, Bitwarden-backed `.env`): [bitwarden.md](bitwarden.md)
- **Infisical** (project-scoped or org Machine Identity Universal Auth, static Bearer token, REST API key-only diff, blind `.env` injection, authorized writes, plus optional CLI OAuth/SSO fallback): [infisical.md](infisical.md)

## When to Use

- Resolving and blindly injecting a service/website username, password, TOTP, or API secret for a CLI command, script, or browser login without exposing secret values to chat, logs, or transcripts.
- Selecting which SSH host alias and key belong to the active profile and project, or loading profile-scoped SSH keys from Bitwarden into an isolated per-profile `ssh-agent` (RAM-only, no plaintext SSH private keys on disk).
- Creating a new SSH key or login item in Bitwarden for automatic cross-device sync.
- Inspecting key-only `.env` drift, blindly injecting `.env` variables at runtime (without leaving plaintext `.env` in a repository), or migrating/updating `.env` secrets on Bitwarden or Infisical for projects that opt in to vault-backed `.env`.
- Bootstrapping a new profile or project target under `~/.config/tamntlib-skills/{profile}/agent-vault/{target}/`.

## Prerequisites

- `jq` available on `PATH` (`jq --version`).
- **Bitwarden targets:** `bw` (Bitwarden CLI) on `PATH` (`bw --version`), plus OpenSSH (`ssh`, `ssh-add`, `ssh-keygen`) and a running `ssh-agent` socket when using SSH workflows.
- **Infisical targets & literal `.env` injection:** `curl` and `python3` (stdlib only)—no `infisical` CLI host installation required for Machine Identity Universal Auth or pre-issued tokens (`INFISICAL_TOKEN`). Installing `infisical` CLI is only needed for the optional user OAuth/SSO fallback when you cannot create or obtain a Machine Identity/token.
- Reuse existing installations and request explicit approval before installing host packages.

## Profile, Target & Backend Isolation

- **Config dir:** Resolve `{profile}` in order: explicit task profile -> `AGENT_PROFILE` -> active session/workspace profile context, then resolve `{target}` (`default` for the profile's default target, or `{name}` for a project/environment override) and use `{config_dir}` = `~/.config/tamntlib-skills/{profile}/agent-vault/{target}`.
- **Target naming (`{target}`):**
  - `default` — profile default vault target.
  - `<project>` — create only when a project uses a **different** account, server, collection, or Machine Identity from `default/` (environments such as `dev`/`staging`/`prod` are selected inside that target).
  - `<project>--<env>` — create only when environments of the same project require **different credentials, privilege levels, or backends** (e.g., `dev` read-write vs `prod` read-only, or `dev` on Bitwarden vs `prod` on Infisical).
  - Never infer Infisical `project_id`, environment slugs, or Bitwarden item IDs solely from directory names; always read explicit config/repo metadata or verify via discovery.
- **Target resolution order within `{profile}`:**
  1. Explicit target requested in the task.
  2. Repo local context (`AGENTS.override.md`, e.g., `- Skill targets: agent-vault -> acme`).
  3. Unique exact match against `{profile}/agent-vault/{name}/`.
  4. `{profile}/agent-vault/default/`.
- **Fail-closed isolation:**
  - Every `{target}` is **self-contained** (no cross-target inheritance or shared session directories). If an explicit or declared `{target}` override is missing, invalid, or locked, fail closed—never fall back to `default/`.
  - When an active profile is present, consult only `~/.config/tamntlib-skills/{profile}/agent-vault/{target}/config.json` and fail closed if missing/invalid—never fall back to `default` profile, another profile, or an unscoped host vault.
  - When no profile is active (`default`), consult `~/.config/tamntlib-skills/default/agent-vault/{target}/config.json`; fail closed if missing.
  - **Capability split on Infisical-only project overrides:** An Infisical-only `{target}` (`config.json` with `infisical` and no Bitwarden fields) handles `.env`/app-secret operations only; SSH keys and interactive logins remain on `{profile}/agent-vault/default/` (or an explicitly declared Bitwarden target).

### Minimal Target `config.json` Shapes

Keep `config.json` strictly non-secret (`0700` dirs, `0600` files) and omit default keys (`bw_appdata_dir` defaults to `./bw-data`, `session_file` defaults to `./session`, standalone Infisical credentials default to `./infisical.env`, and Infisical REST auth auto-detects Universal Auth vs `INFISICAL_TOKEN`):

1. **Bitwarden-only target** (e.g., `personal/default`, `project-b`, `project-d`):
   ```json
   {
     "organization_id": "<org-uuid-or-null>",
     "collection_id": "<collection-uuid-or-null>",
     "ssh": {
       "agent_sock": "/run/user/1000/ssh-agent-<profile>.sock",
       "config_path": "/home/<user>/.ssh/config.d/<profile>.conf",
       "pubkey_dir": "/home/<user>/.ssh/pubkeys/<profile>",
       "default_ttl": null
     }
   }
   ```
   *(Omit `ssh` when unused; `.env` implicitly uses Bitwarden when no `infisical` block exists.)*

2. **Hybrid Bitwarden + Infisical target** (e.g., `work/default` using Bitwarden for SSH/logins and Infisical for `.env`):
   ```json
   {
     "organization_id": "<org-uuid-or-null>",
     "collection_id": "<collection-uuid-or-null>",
     "ssh": { "...optional..." },
     "infisical": {
       "domain": "https://vault.example.com",
       "bw_auth_item": "default--infisical"
     }
   }
   ```
   - `bw_auth_item` pulls Universal Auth `clientId` (`username`) and `clientSecret` (`password`) from that **same target's** Bitwarden scope (zero extra Infisical secret files on disk; omit `bw_auth_item` to read `./infisical.env` instead).
   - Omitting `env_default` on a hybrid target automatically fails closed (`explicit`) for `.env`. Set `"env_default": "infisical"` (or `"bitwarden"`) only when you intentionally want a default `.env` backend for projects without overrides.

3. **Infisical-only target** (most common when you only have access to specific projects without Organization Settings—e.g., `work/project-a`, `personal/project-c`, `client-x/default`, `work/project-f--prod`):
   ```json
   {
     "infisical": {
       "domain": "https://vault.example.com",
       "project_id": "<project-uuid>"
     }
   }
   ```
   - Reads either Universal Auth (`INFISICAL_UNIVERSAL_AUTH_CLIENT_ID` + `INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET`) or a pre-issued Bearer token (`INFISICAL_TOKEN`) from `./infisical.env` (`0600`) in the same directory.
   - `project_id` is optional when `.infisical.json` is present or when one credential spans multiple projects; optional keys inside `infisical`: `default_env`, `env_map` (e.g., `{"production": "prod", "local": "dev"}`), `path` (default `"/"`), `paths` (monorepo map, e.g., `{".env": "/", "apps/api/.env": "/api"}`).

## Opt-In `.env` Source Selection

Not every project uses a vault for `.env`. Support three explicit `.env` sources: **`local`** (normal local `.env` file on disk), **`bitwarden`** (Type 2 Secure Note), and **`infisical`** (Infisical REST API).

Resolve a project's `.env` source in strict order:
1. **Explicit task instruction** (`local`, `bitwarden`, or `infisical`, plus target/env if stated).
2. **Repo declarations (non-secret metadata only):**
   - `AGENTS.override.md` (uncommitted, ignored via `.git/info/exclude`): e.g., `env_provider: local|bitwarden|infisical`, optional `vault_target`, `infisical_project_id`, `env_map`, `paths`, or `bw_env_item`.
   - Native `.infisical.json` (`workspaceId`, `defaultEnvironment`) signals Infisical.
   - **Conflict rule:** If `.infisical.json` conflicts with `AGENTS.override.md` or a declared target's `project_id`/backend, **fail closed** and ask the user.
3. **Matching project override directory:** `{profile}/agent-vault/<project>[--<env>]/config.json`.
4. **Existing local `.env` with no vault binding:** Keep **`local`**—never auto-migrate, override, or delete an existing local `.env`.
5. **Profile `default/config.json`** (only when no local `.env` exists or the user asks to use vault):
   - Bitwarden-only target -> `bitwarden`.
   - Infisical-only target -> `infisical`.
   - Hybrid target -> use `env_default` if explicitly set (`"infisical"` or `"bitwarden"`); otherwise **fail closed (`explicit`)** and ask whether the project uses `local`, `bitwarden`, or `infisical`.

## Standardized Naming Conventions

- **Bitwarden items** (classify by native `type`: `1` Login, `2` Secure Note, `5` SSH Key; never add `ssh:`/`login:`/`secret:` prefixes):
  - Profile-wide shared service/host: `default--<service-or-host>` (e.g., `default--github.com`, `default--infisical`).
  - Project-wide (shared across envs): `<project>`.
  - Project + specific environment: `<project>--<env>`.
  - Project override of shared service/host: `<project>--<service-or-host>`.
- **Bitwarden `.env` Secure Notes (`type=2`, dotenv content in `.notes`):**
  - Recommended names: `<project>.env` (shared across envs), `<project>--<env>.env`, or `<project>--<env>--<component>.env` (monorepo sub-apps). Explicit item name or `item_id` overrides are always allowed when names differ.
  - Bitwarden caps `notes` at **10,000 encrypted characters (~6–7 KB plaintext)**—split large `.env` bundles by component rather than exceeding the limit.
- **Infisical Machine Identity Login item in Bitwarden (`type=1`):**
  - Store `clientId` in `login.username`, `clientSecret` in `login.password`, and the Infisical base URL in `login.uris` (e.g., `default--infisical`).

## Secret Handling & Safe Runtime `.env` Injection

- Read `session`, `infisical.env`, local `.env`, and vault secrets **only inside an execution subshell**—never via chat-returning file-read tools.
- Never print, echo, log, enable `set -x`, pass verbose HTTP trace flags (`curl -v`), or expose secrets, `BW_SESSION`, `INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET`, `accessToken`, TOTP codes, or SSH private keys in chat, process argv (`ps`), shell history, repo files, or reports.
- Never `source` or `eval` raw `.env` text—always parse `KEY=VALUE` literally (`python3` stdlib) to prevent shell expansion/injection.
- **For vault-backed `.env` runs (zero plaintext `.env` left in the repo):**
  - **Mode A — RAM child-process env:** Parse/fetch `KEY=VALUE` in memory and launch the child command directly (`os.execvpe`), e.g., `docker compose up -d` when `compose.yaml` uses `${VAR}` interpolation. Handles multiline values and `$` losslessly.
  - **Mode B — Ephemeral RAM tmpfs (`/dev/shm` on Linux, `0700` dir / `0600` file, `trap 'rm -rf "$TMPDIR"' EXIT`):** Render `.env` in RAM and pass via `docker compose --env-file "$TMP_ENV" ...`, `docker run --env-file "$TMP_ENV" ...`, or a temporary Compose override for repos with `env_file: .env`. *(Pitfall: containers that bind-mount `./.env:/app/.env:ro` require container env vars or explicit user approval before writing a persistent file.)*
- **Key-only drift check:** Always inspect/diff against `.env.example` using **key names only** (never print values).

## Authority & Write Gate

- Holding a valid Bitwarden session or Infisical Machine Identity grants **no write authority** over vault items, secrets, or remote systems.
- **Explicit human approval required** before:
  - Creating, editing, rotating, or deleting any Bitwarden item or Infisical secret (state `{profile}`, `{target}`, backend, project, env, path, and affected key names only).
  - Mutating remote servers over SSH or submitting state-changing forms/APIs after login.
  - Migrating a local `.env` to a vault or deleting local `.env` / legacy `~/.ssh/` private keys (delete old files only after verifying live container/workload/SSH runs cleanly from vault).
- Always check for existing item/key/alias collisions before creating; never overwrite silently.

## Verification

- **Bitwarden targets:** Run Snippet 1 (`doctor`) in [bitwarden.md](bitwarden.md) -> `status: "unlocked"`, expected org/collection scope, expected `ssh_agent` state.
- **Infisical targets:** Run Snippet 1 (`doctor`) in [infisical.md](infisical.md) -> `token_ok: true`, expected `domain` and `auth_source`, zero secret values printed.
- **`.env` workflows:** Confirm key-only diff matches `.env.example`, no plaintext `.env` was left in the repo worktree, and the target container/command starts cleanly with zero secret leakage in stdout/stderr/logs.
