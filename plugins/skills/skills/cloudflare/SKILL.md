---
name: cloudflare
license: Apache-2.0
description: Use for Cloudflare CLI (`cf`) auth/profiles, account and zone selection, and resource operations.
version: 0.1.0
author: tamntlib
platforms:
- linux
- macos
- windows
tags:
- Cloudflare
- Cloud
- Profiles
- Inventory
related_skills: []
---

# Cloudflare CLI (`cf`)

Resolve project context, profile-isolated `{config_dir}`, target Cloudflare Account ID, and zone (when zone-scoped) before reading or modifying Cloudflare resources with the official `cf` CLI.

## When to Use
- Listing or inspecting Cloudflare resources for a target account or zone (Zones, DNS, Pages, Workers, Workers Builds, Tunnels/Zero Trust, WAF/Rulesets, Turnstile, R2/KV/D1).
- Selecting, verifying, or creating a profile- and target-isolated `cf` configuration under `~/.config/tamntlib-skills/{profile}/cloudflare/{target}/`.
- Performing explicitly authorized Cloudflare configuration changes with read-back verification.

## Prerequisites
- Run `cf --version` to verify and reuse an existing `cf` installation (requires Node.js >= 22). If missing, consult https://developers.cloudflare.com/cf/ and obtain approval before installing host dependencies (`npm install -g cf`).
- Reuse existing authorized credentials inside `{config_dir}`. Never inspect credential files, print OAuth/API tokens, or dump environment variables.
- Discover exact subcommands and flags with `cf cli search "<query>"` (keep queries anonymous—no domains, emails, account IDs, or tokens), `cf <command> --help`, `cf schema <command>`, and `cf docs search "<question>"` instead of guessing from memory.

## Profile & Environment
- **Config dir:** Resolve `{profile}` in order: explicit task profile -> `AGENT_PROFILE` -> active session/workspace profile context, then resolve `{target}` (`default` for the optional profile default, or `{name}` for a project/environment target) and use `{config_dir}` = `~/.config/tamntlib-skills/{profile}/cloudflare/{target}` (Windows: `%USERPROFILE%\.config\tamntlib-skills\{profile}\cloudflare\{target}`).
  - **Target resolution:** explicit task target -> repo local context (`AGENTS.override.md`) -> unique exact match against `{profile}/cloudflare/{name}/` -> `default/` when configured and non-conflicting with repo metadata. If an explicit or declared `{target}` override is missing or invalid, fail closed—never fall back to `default/`.
  - **Active profile present:** Use `{config_dir}` and fail closed if missing/invalid—never fall back to `default` profile, another profile, or host defaults.
  - **No profile active (`default`):** Use `~/.config/tamntlib-skills/default/cloudflare/{target}` if present; only when `{target}` is `default` and that directory does not exist, fall back to the host default `cf` config directory (`~/.config/cloudflare` on Linux, `~/Library/Preferences/cloudflare` on macOS, `%APPDATA%\xdg.config\cloudflare` on Windows).
- **Secret handling:** Read `{config_dir}` files only inside the execution runtime (never via chat-returning file-read tools) and parse `.env` literally as `KEY=value` (do not shell-source). Pass credentials only via in-memory settings or a scoped child env—never in CLI args, logs, or chat output. Keep newly created config dirs at `0700` and credential files at `0600` (or owner-only Windows ACLs).

### Target Naming, `.env`, & `XDG_CONFIG_HOME` Binding
- Bind `XDG_CONFIG_HOME="$CONFIG_DIR"` when invoking `cf`; `cf` stores its files under `"$CONFIG_DIR/cloudflare/"` on Linux, macOS, and Windows.
- **Target directory (`{target}`):** matches the same convention as `aws` and `gcloud` (`default` for the optional profile default, or `<project>` / `<project>--<env>` matching `^[a-z][a-z0-9-]*$`, no underscores).
- **OAuth profile name (`$CF_PROFILE`):** derive deterministically as `${PROFILE}--${TARGET}` (e.g., `work--landing-page`, `work--default`, `personal--default`). This avoids `cf`'s reserved names (`default`, `staging`), prevents OS Keyring collisions across profiles/targets on macOS/Windows/Linux desktop, and requires no prior knowledge of `account_id` before login.
- **Account ID & optional API Token (`{config_dir}/.env`, `0600`):**
  - Store `CLOUDFLARE_ACCOUNT_ID=<32-hex>` in `{config_dir}/.env` (discovered via `cf auth whoami --json` after OAuth login when unknown beforehand, or confirmed from Cloudflare Dashboard).
  - When a target uses a scoped API Token instead of OAuth, also store `CLOUDFLARE_API_TOKEN=<token>` in `{config_dir}/.env`, inject both into the scoped child env, and omit `--profile` (`CLOUDFLARE_API_TOKEN` overrides `--profile` and blocks `cf auth create/delete`).

## Security and Scope
- Read-only is the default. Creating, editing, purging, rotating, deploying, or deleting Cloudflare resources (DNS records, `proxied` toggles, SSL/TLS, WAF/Rulesets/Redirects, Pages/Workers/Builds triggers, Tunnels, Turnstile, secrets/env vars, API tokens) requires explicit task authorization naming the `{profile}`, `{target}`, `account_id`, target zone/resource, and exact change.
- Local target/profile creation (`cf auth create`) never authorizes cloud mutations.
- Never silently create/modify `default/`, run `cf auth activate`/`deactivate`, or fall back to `default/` on target or account mismatch.
- Always run `cf` from a sanitized child env unsetting ambient `CLOUDFLARE_API_TOKEN`, `CF_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_AUTH_PROFILE`, and `CLOUDFLARE_AUTH_USE_KEYRING` before binding the verified target values.

## How to Run
After selecting `{profile}` and `{target}`, loading `CLOUDFLARE_ACCOUNT_ID` (and optional `CLOUDFLARE_API_TOKEN`) from `{config_dir}/.env`, and verifying access via `cf auth whoami --json`, invoke `cf` with `XDG_CONFIG_HOME="$CONFIG_DIR"`, explicit `CLOUDFLARE_ACCOUNT_ID="$ACCOUNT_ID"`, and `--profile "$CF_PROFILE"` (or scoped `CLOUDFLARE_API_TOKEN` without `--profile`):

```bash
env -u CLOUDFLARE_API_TOKEN -u CF_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID \
  -u CLOUDFLARE_ZONE_ID -u CLOUDFLARE_AUTH_PROFILE -u CLOUDFLARE_AUTH_USE_KEYRING \
  XDG_CONFIG_HOME="$CONFIG_DIR" \
  CLOUDFLARE_ACCOUNT_ID="$ACCOUNT_ID" \
  cf --profile "$CF_PROFILE" <command>
```

- Structured API commands output JSON by default (there is no global `--json` or `--account-id` flag).
- On Windows PowerShell, apply the equivalent scoped child-process environment without modifying persistent user env vars.

## Quick Reference
```bash
cf --version
cf cli search "<query>"
ls -1 "$HOME/.config/tamntlib-skills/$PROFILE/cloudflare"
# CF_PROFILE="${PROFILE}--${TARGET}"
env -u CLOUDFLARE_API_TOKEN -u CF_API_TOKEN -u CLOUDFLARE_AUTH_PROFILE \
  XDG_CONFIG_HOME="$CONFIG_DIR" cf auth list
env -u CLOUDFLARE_API_TOKEN -u CF_API_TOKEN -u CLOUDFLARE_AUTH_PROFILE \
  XDG_CONFIG_HOME="$CONFIG_DIR" cf auth create "$CF_PROFILE" --device --no-browser
env -u CLOUDFLARE_API_TOKEN -u CF_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID -u CLOUDFLARE_ZONE_ID -u CLOUDFLARE_AUTH_PROFILE \
  XDG_CONFIG_HOME="$CONFIG_DIR" cf --profile "$CF_PROFILE" auth whoami --json
env -u CLOUDFLARE_API_TOKEN -u CF_API_TOKEN -u CLOUDFLARE_AUTH_PROFILE \
  XDG_CONFIG_HOME="$CONFIG_DIR" cf --profile "$CF_PROFILE" auth scopes

# Account- and zone-scoped reads ($CF_ENV = unset ambient CLOUDFLARE_* + XDG_CONFIG_HOME="$CONFIG_DIR" + CLOUDFLARE_ACCOUNT_ID="$ACCOUNT_ID")
$CF_ENV cf --profile "$CF_PROFILE" zones list --account-id "$ACCOUNT_ID"
$CF_ENV cf --profile "$CF_PROFILE" dns records list --zone "$ZONE"
$CF_ENV cf --profile "$CF_PROFILE" pages list
$CF_ENV cf --profile "$CF_PROFILE" workers list
$CF_ENV cf --profile "$CF_PROFILE" builds get "$BUILD_UUID"
$CF_ENV cf --profile "$CF_PROFILE" tunnels list
$CF_ENV cf --profile "$CF_PROFILE" rulesets list --zone "$ZONE"
$CF_ENV cf --profile "$CF_PROFILE" turnstile widgets list
```

## Procedure
1. **Discover context.** Check relevant non-secret repository docs (`README`, `AGENTS.override.md`, `wrangler.toml`, `cloudflare.config.ts`), run `cf --version`, and list target directories under `~/.config/tamntlib-skills/{profile}/cloudflare/`. Do not read `.env` or credential files via chat-returning tools.
2. **Separate scope dimensions.** Keep `{profile}`, `{target}`, repository, environment, Cloudflare Account ID, target zone/domain, and resource name distinct. Do not infer account or zone solely from a folder name; ask focused questions when multiple targets remain plausible.
3. **Select or create a target.**
   - Prefer an existing matching `{target}` directory and load `CLOUDFLARE_ACCOUNT_ID` (and optional `CLOUDFLARE_API_TOKEN`) from `{config_dir}/.env` inside the execution runtime.
   - Check existing targets for collisions before creating a new one; never overwrite an existing target without confirmation or auto-create `default/` for a project.
   - To create a new OAuth target (even when `account_id` is unknown beforehand):
     1. Confirm the exact `{target}` name (`<project>` or `<project>--<env>`) with the user, then `mkdir -p "$CONFIG_DIR" && chmod 700 "$CONFIG_DIR"`.
     2. Run `XDG_CONFIG_HOME="$CONFIG_DIR" cf auth create "${PROFILE}--${TARGET}" --device --no-browser` (with ambient `CLOUDFLARE_API_TOKEN` unset). Share the verification URL and temporary user code together without persisting them.
     3. Run `cf --profile "${PROFILE}--${TARGET}" auth whoami --json` to list accessible `accounts[]` (`id`, `name`). If `account_id` was unknown and multiple accounts exist, present the list so the user can choose the exact target account; then write `CLOUDFLARE_ACCOUNT_ID=<selected_id>` into `{config_dir}/.env` (`0600`).
4. **Verify live identity and account access.** Run `cf --profile "$CF_PROFILE" auth whoami --json` under the sanitized env. Confirm `authenticated: true`, `profile.name == "$CF_PROFILE"`, `profile.overridden == false`, and that `$ACCOUNT_ID` from `{config_dir}/.env` appears in `accounts[].id` (for token-based targets, confirm token validity and expected account access). Stop on mismatch, missing account, or auth failure; never fall back to `default/`.
5. **Read scoped resources with full pagination.** Run the verified `cf` read command (passing `--account-id "$ACCOUNT_ID"` on `cf zones list` and `--zone "$ZONE"` on zone-scoped commands). Inspect the `result_info` metadata on stderr (`page`, `per_page`, `count`, `total_count`, `cursor`) and paginate manually via `--page`/`--per-page` or `--cursor` until exhausted before claiming totals or completeness.
6. **Execute authorized mutations safely.** Read current state first, optionally preview with `--dry-run`, avoid `--force`/`-f` to bypass unapproved destructive prompts, apply minimal changes, and read back the exact resource to verify final state.
7. **Report actual coverage.** Report `{profile}`, `{target}` (noting explicitly if `default/` was used), verified account ID (and account name from `whoami`), zone/resource IDs, pagination completeness, and any errors or scope blockers.

## Pitfalls
- **`cwd/.env` hijacking:** `cf` automatically loads `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `CLOUDFLARE_ZONE_ID` from `.env` in the current working directory whenever absent from process env. If `cf auth whoami --json` reports `profile.overridden: true` inside a repo, run pure API commands from a neutral working directory (e.g., `/tmp`) so project `.env` files cannot hijack OAuth.
- **`cf zones list` ignores `CLOUDFLARE_ACCOUNT_ID`:** Always pass `--account-id "$ACCOUNT_ID"` to `cf zones list`; without it, Cloudflare returns zones across every account accessible to the logged-in email.
- **No automatic list pagination:** `cf <product> list` returns a single page by default; inspect `result_info` on stderr and paginate explicitly before claiming totals or completeness.
- **OAuth shares email-level access:** A `cf` OAuth token authenticates a Cloudflare email and can access any account that email belongs to. Target safety depends on passing explicit `CLOUDFLARE_ACCOUNT_ID` / `--account-id` / `--zone`; use a single-account scoped API token when server-side isolation is required.
- **`403` / missing scopes != empty inventory:** Run `cf --profile "$CF_PROFILE" auth scopes [product]` to diagnose missing OAuth scopes. Never treat `403` as empty or silently re-authenticate with broader scopes.
- **Global API keys unsupported:** `cf` rejects legacy `CLOUDFLARE_API_KEY` + `CLOUDFLARE_EMAIL`; only scoped API tokens or OAuth are supported.
- **Tool boundaries:** Use `cf` for Cloudflare API and resource management; use repo-pinned `wrangler` when a project explicitly relies on Wrangler dev/deploy scripts, and `cloudflared` for running tunnel daemons on hosts or containers.

## Verification
For target creation alone, verify `cf auth list` under `XDG_CONFIG_HOME="$CONFIG_DIR"` includes `$CF_PROFILE`, `{config_dir}/.env` (`0600`) records the selected `CLOUDFLARE_ACCOUNT_ID`, and `cf --profile "$CF_PROFILE" auth whoami --json` confirms `authenticated: true`, `profile.overridden: false`, and `$ACCOUNT_ID` in `accounts[]`. For resource tasks, verify the live scoped read (with complete pagination) or fresh post-mutation read-back on the exact target account and zone.
