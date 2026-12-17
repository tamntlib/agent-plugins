# Agent Vault — Bitwarden Backend (`bw`)

Companion reference for [SKILL.md](SKILL.md). Covers Bitwarden target setup, scope isolation, logins/TOTP, RAM-only SSH keys, and Bitwarden-backed `.env` Secure Notes (`type=2`).

## Vault Scope Boundary (Mandatory)

- **Collection-scoped mode:** Both `organization_id` and `collection_id` are set in `config.json`. Every `list`, `get`, `create`, and `edit` MUST enforce `.organizationId == $org and ((.collectionIds // []) | index($col) != null)`.
- **Dedicated-account mode:** Both `organization_id` and `collection_id` are `null`/omitted, and `bw-data/` + `session` live in `{config_dir}` for a dedicated non-personal Bitwarden account. Every `list` and `get` enforces `.organizationId == null`.
- **Invalid partial config:** Setting only one of `organization_id` or `collection_id` MUST fail closed.
- **Critical `bw list` filter rule:** Bitwarden CLI combines multiple filter flags (`--url`, `--collectionid`, `--organizationid`) with logical **OR**, while `--search` + `--collectionid` uses **AND**. Pass at most `--collectionid` (+ optional `--search`)—never combine `--collectionid` with `--url` or `--organizationid`—and always re-check scope in `jq`.
- **Never** run raw `bw list items`, `bw get item`, `bw get password`, `bw get totp`, or `bw get notes` directly to stdout. Never run `bw lock`, `bw logout`, or ad-hoc `bw unlock` when using a persistent `session` file (Bitwarden invalidates the prior session key immediately).

## First-Time Setup

Follow these steps when `{config_dir}/config.json` does not exist yet (never collect passwords or session keys in chat):

1. **Create an isolated Bitwarden account for agent use** (never link a human's primary personal vault directly):
   - *Option A — Auto-sync to other devices (recommended):* Create a Bitwarden Organization (the Free tier allows 2 users and 2 collections), add the secondary account with Member Role **`User`** and Collection permission **`Can edit`** on dedicated profile collection(s) (e.g., `Personal`, `Work`), then **Confirm** the member from the primary account.
   - *Option B — Standalone bot vault:* Use a dedicated Bitwarden account directly with no Organization.
2. **Authenticate privately outside chat** (run by the user in a private terminal; repeat per independent `{profile}` / `{target}`):
   ```bash
   TARGET_DIR="$HOME/.config/tamntlib-skills/<profile>/agent-vault/<target>"  # <target> = default or <project>[--<env>]
   mkdir -p "$TARGET_DIR/bw-data" && chmod 700 "$TARGET_DIR" "$TARGET_DIR/bw-data"

   # Optional: only for self-hosted Bitwarden / Vaultwarden or EU cloud
   BITWARDENCLI_APPDATA_DIR="$TARGET_DIR/bw-data" bw config server https://<your-bitwarden-url>

   BITWARDENCLI_APPDATA_DIR="$TARGET_DIR/bw-data" bw login
   umask 077 && BITWARDENCLI_APPDATA_DIR="$TARGET_DIR/bw-data" bw unlock --raw > "$TARGET_DIR/session"
   ```
3. **Discover non-secret Organization & Collection IDs** (Option A only):
   ```bash
   (
     set -euo pipefail
     TARGET_DIR="$HOME/.config/tamntlib-skills/<profile>/agent-vault/<target>"
     env BITWARDENCLI_APPDATA_DIR="$TARGET_DIR/bw-data" BW_SESSION="$(cat "$TARGET_DIR/session")" sh -c '
       bw sync >/dev/null
       bw list organizations | jq "[.[] | {id, name}]"
       bw list collections | jq "[.[] | {id, organizationId, name}]"
     '
   )
   ```
4. **Create `{config_dir}/config.json`** (`chmod 700` parent dirs, `chmod 600` file). `bw_appdata_dir` and `session_file` default to `{config_dir}/bw-data` and `{config_dir}/session` when omitted (explicit paths are also supported). Omit `ssh` (or set to `null`) if this target only uses logins/secrets/`.env`; set `organization_id` and `collection_id` to `null` for Option B:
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
   *(Set `ssh.default_ttl` to `null` to keep loaded keys in RAM until reboot/agent restart, or to an OpenSSH duration such as `"8h"` for timed expiry.)*
5. **Configure SSH integration** (optional—only when using `ssh` workflows):
   - Add `Include ~/.ssh/config.d/*.conf` near the top of `~/.ssh/config`, and create `~/.ssh/config.d/` (`0700`) and `~/.ssh/pubkeys/<profile>/` (`0700`).
   - On Linux (`systemd --user` with linger enabled), run one persistent `ssh-agent` unit per profile (`ExecStart=/usr/bin/ssh-agent -D -a %t/ssh-agent-<profile>.sock`). On macOS, point `ssh.agent_sock` to the active user agent socket.
   - *(Optional boot + periodic sync on Linux)* For unattended `ssh`/`git`, cron jobs, and two-way sync of keys added/deleted on other devices, add a `systemd --user` oneshot sync service (`After=ssh-agent-<profile>.service`, `Requires=ssh-agent-<profile>.service`, `Environment="PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin"`) paired with a periodic timer (e.g., `OnUnitInactiveSec=5m`). The sync service should scan all `~/.config/tamntlib-skills/{profile}/agent-vault/*/config.json` files with an `ssh` block, group targets by `ssh.agent_sock`, and for each socket: (a) wait for `{ssh.agent_sock}`, (b) run `bw sync` per target and add missing in-scope Type 5 keys to RAM, (c) derive the SSH alias from `notes` (`alias=...`) or by stripping any leading `default--` from the item name, export `{ssh.pubkey_dir}/{alias}.pub`, and append a missing `Host <alias>` block to `{ssh.config_path}` when `notes` contains valid `host=` and `user=` tokens, and (d) prune removed keys from `ssh-agent` (`ssh-add -d`) **only** when every target sharing that socket synced cleanly (never prune while offline or partially synced).
   - *(Optional Git SSH commit signing)* Because `git commit -S` calls `ssh-keygen -Y sign` using `SSH_AUTH_SOCK` (ignoring `~/.ssh/config`'s `IdentityAgent`), point `user.signingkey` to `{ssh.pubkey_dir}/{alias}.pub` and configure `git config --global gpg.ssh.program ~/.local/bin/git-ssh-keygen-vault`:
     ```bash
     cat > ~/.local/bin/git-ssh-keygen-vault <<'EOF'
     #!/bin/sh
     for a in "$@"; do
       case "$a" in
         */.ssh/pubkeys/*/*.pub)
           prof=${a%/*}; prof=${prof##*/}
           sock="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/ssh-agent-${prof}.sock"
           if [ ! -S "$sock" ] && command -v jq >/dev/null 2>&1; then
             cfg="$HOME/.config/tamntlib-skills/${prof}/agent-vault/default/config.json"
             [ -f "$cfg" ] && sock=$(jq -r '.ssh.agent_sock // empty' "$cfg")
           fi
           [ -S "$sock" ] && export SSH_AUTH_SOCK="$sock"
           break ;;
       esac
     done
     exec ssh-keygen "$@"
     EOF
     chmod 755 ~/.local/bin/git-ssh-keygen-vault
     git config --global gpg.ssh.program "$HOME/.local/bin/git-ssh-keygen-vault"
     ```
6. **Verify setup** by running Snippet 1 (`doctor`).

## Deterministic Selection Procedure

1. **Resolve profile, target & verify vault health.** Confirm active `{profile}` and `{target}`, and run Snippet 1 (`doctor`) when health is unverified in this session. Fail closed on missing config, profile conflict, or `locked`/`unauthenticated` status (ask the user to refresh `session` privately).
2. **Separate scope dimensions.** Keep `profile`, `target`, `project`, `environment` (`dev`/`staging`/`production`), `service/host`, and `account/user` distinct. Never guess production vs staging from fuzzy names.
3. **Discover candidates with non-secret metadata only.**
   - *SSH:* Inspect repo docs, `{ssh.config_path}`, `ssh -G <alias>`, Snippet 4 (`ssh-status`), and Snippet 2 (`list`, `TYPE_FILTER=5`).
   - *Logins / Secrets:* Inspect repo docs and target origin/service, then run Snippet 2 (`list`) with `QUERY="<project-or-service>"` and `TYPE_FILTER=1` (Login) or `2` (Note).
   - *`.env` Secure Notes:* Check explicit `bw_env_item` / `item_id` in `AGENTS.override.md` first; otherwise run Snippet 2 (`list`, `TYPE_FILTER=2`, `QUERY="<project>"`) and match `<project>--<env>.env` (or `<project>--<env>--<component>.env`), falling back to `<project>.env` only when the project intentionally shares one `.env` across environments.
4. **Resolve with two-tier precedence (fail-closed within the active profile).**
   - *Shared service/host (e.g., `github.com`) inside `<project>`:* Prefer `<project>--<service>` (or explicit repo binding) first; if absent, fall back to `default--<service>` of the same Bitwarden `type` inside the active profile.
   - *Project/environment resource:* Match `<project>--<env>` (or `<project>--<env>.env`) first; accept project-wide `<project>` (`<project>.env`) only when verified shared across envs. Never fall back to `default--*`, another project, or another profile.
   - *SSH alias mapping:* Strip any leading `default--` from Type 5 item names (e.g., `default--github.com` -> `Host github.com`), unless overridden by `alias=<host-alias>` in `notes`. Space-separated tokens in `notes` (`host=... user=... port=22 env=... repo=...`) allow automated `Host` block creation.
   - Zero matches or multiple plausible candidates -> **stop and ask the user** to confirm the exact `id` or `alias`.
5. **Load or inject blindly** using Snippets 3, 5, or 9.
6. **Verify effective identity before mutations.**
   - *SSH:* Run `ssh -o BatchMode=yes -o StrictHostKeyChecking=yes <alias> "whoami && hostname"` and confirm expected user and host before making changes.
   - *Logins / APIs:* Confirm the authenticated account with a read-only check before any write action.

## Standard Command Patterns

Set `PROFILE` from the resolved active profile (and `TARGET`, defaulting to `default`) before running any pattern. Never enable `set -x` inside these subshells. On Linux, `flock` serializes concurrent `bw` invocations automatically when installed.

### 1. Vault & Agent Health Check (`doctor`)
```bash
(
  set -euo pipefail
  TARGET="${TARGET:-default}"
  CFG_DIR="$HOME/.config/tamntlib-skills/$PROFILE/agent-vault/$TARGET"
  CFG="$CFG_DIR/config.json"
  ORG_ID=$(jq -r '.organization_id // empty' "$CFG")
  COL_ID=$(jq -r '.collection_id // empty' "$CFG")
  [ -n "$ORG_ID" ] && [ -z "$COL_ID" ] && { echo "Invalid config: collection_id required with organization_id" >&2; exit 1; }
  [ -z "$ORG_ID" ] && [ -n "$COL_ID" ] && { echo "Invalid config: organization_id required with collection_id" >&2; exit 1; }
  APPDATA=$(jq -r --arg d "$CFG_DIR/bw-data" '.bw_appdata_dir // $d' "$CFG"); APPDATA="${APPDATA/#\~/$HOME}"
  SESS=$(jq -r --arg s "$CFG_DIR/session" '.session_file // $s' "$CFG"); SESS="${SESS/#\~/$HOME}"
  [ -f "$SESS" ] || { echo "Bitwarden session file not found in $CFG_DIR (not a Bitwarden target?)" >&2; exit 1; }
  SOCK=$(jq -r '.ssh.agent_sock // empty' "$CFG")
  run_bw() { if command -v flock >/dev/null 2>&1; then flock "$APPDATA/.bw.lock" "$@"; else "$@"; fi; }
  STATUS=$(run_bw env BITWARDENCLI_APPDATA_DIR="$APPDATA" BW_SESSION="$(cat "$SESS")" bw status)
  AGENT_OK="not_configured"
  if [ -n "$SOCK" ]; then
    rc=0; SSH_AUTH_SOCK="$SOCK" ssh-add -l >/dev/null 2>&1 || rc=$?
    case "$rc" in 0) AGENT_OK="ready";; 1) AGENT_OK="empty";; *) AGENT_OK="unreachable";; esac
  fi
  printf '%s' "$STATUS" | jq --arg profile "$PROFILE" --arg target "$TARGET" --arg org "$ORG_ID" --arg col "$COL_ID" --arg agent "$AGENT_OK" \
    '{profile: $profile, target: $target, status: .status, userEmail: .userEmail, lastSync: .lastSync,
      scope: (if $col != "" then "collection" else "vault" end),
      organization_id: (if $org != "" then $org else null end),
      collection_id: (if $col != "" then $col else null end),
      ssh_agent: $agent}'
)
```

### 2. Discover Non-Secret Metadata (`list`)
Set `QUERY` (e.g., `github.com`, `app-core`, `default--`, or `""` for all items in scope) and optional `TYPE_FILTER` (`1` Login, `2` Note, `5` SSH Key, or `""` for all types).
```bash
(
  set -euo pipefail
  TARGET="${TARGET:-default}"
  CFG_DIR="$HOME/.config/tamntlib-skills/$PROFILE/agent-vault/$TARGET"
  CFG="$CFG_DIR/config.json"
  ORG_ID=$(jq -r '.organization_id // empty' "$CFG")
  COL_ID=$(jq -r '.collection_id // empty' "$CFG")
  [ -n "$ORG_ID" ] && [ -z "$COL_ID" ] && { echo "Invalid config: collection_id required with organization_id" >&2; exit 1; }
  [ -z "$ORG_ID" ] && [ -n "$COL_ID" ] && { echo "Invalid config: organization_id required with collection_id" >&2; exit 1; }
  APPDATA=$(jq -r --arg d "$CFG_DIR/bw-data" '.bw_appdata_dir // $d' "$CFG"); APPDATA="${APPDATA/#\~/$HOME}"
  SESS=$(jq -r --arg s "$CFG_DIR/session" '.session_file // $s' "$CFG"); SESS="${SESS/#\~/$HOME}"
  run_bw() { if command -v flock >/dev/null 2>&1; then flock "$APPDATA/.bw.lock" "$@"; else "$@"; fi; }
  run_bw env BITWARDENCLI_APPDATA_DIR="$APPDATA" BW_SESSION="$(cat "$SESS")" \
    sh -c 'bw sync >/dev/null 2>&1 || true; bw list items ${1:+--collectionid "$1"} ${2:+--search "$2"}' _ "$COL_ID" "${QUERY:-}" \
  | jq --arg org "$ORG_ID" --arg col "$COL_ID" --arg tf "${TYPE_FILTER:-}" \
    '[.[] | select((if $col != "" then (.organizationId == $org and ((.collectionIds // []) | index($col) != null)) else (.organizationId == null) end) and ($tf == "" or (.type | tostring) == $tf)) | {
       id, name, type,
       uris: [(.login.uris // [])[] | ((.uri // "") | sub("\\?.*$"; ""))],
       username: .login.username,
       has_password: ((.login.password // "") != ""),
       has_totp: ((.login.totp // "") != ""),
       ssh_fingerprint: .sshKey.keyFingerprint,
       custom_fields: [(.fields // [])[] | .name]
     }]'
)
```

### 3. Blind Login / Secret / TOTP Injection
```bash
(
  set -euo pipefail
  TARGET="${TARGET:-default}"
  CFG_DIR="$HOME/.config/tamntlib-skills/$PROFILE/agent-vault/$TARGET"
  CFG="$CFG_DIR/config.json"
  ORG_ID=$(jq -r '.organization_id // empty' "$CFG")
  COL_ID=$(jq -r '.collection_id // empty' "$CFG")
  [ -n "$ORG_ID" ] && [ -z "$COL_ID" ] && { echo "Invalid config: collection_id required with organization_id" >&2; exit 1; }
  [ -z "$ORG_ID" ] && [ -n "$COL_ID" ] && { echo "Invalid config: organization_id required with collection_id" >&2; exit 1; }
  APPDATA=$(jq -r --arg d "$CFG_DIR/bw-data" '.bw_appdata_dir // $d' "$CFG"); APPDATA="${APPDATA/#\~/$HOME}"
  SESS=$(jq -r --arg s "$CFG_DIR/session" '.session_file // $s' "$CFG"); SESS="${SESS/#\~/$HOME}"
  run_bw() { if command -v flock >/dev/null 2>&1; then flock "$APPDATA/.bw.lock" "$@"; else "$@"; fi; }
  ITEM=$(run_bw env BITWARDENCLI_APPDATA_DIR="$APPDATA" BW_SESSION="$(cat "$SESS")" bw get item "$ITEM_ID")
  printf '%s' "$ITEM" | jq -e --arg org "$ORG_ID" --arg col "$COL_ID" \
    '(if $col != "" then (.organizationId == $org and ((.collectionIds // []) | index($col) != null)) else (.organizationId == null) end)' >/dev/null
  V_USER=$(printf '%s' "$ITEM" | jq -r '.login.username // empty')
  V_PASS=$(printf '%s' "$ITEM" | jq -r '.login.password // empty')
  # Optional TOTP (only when has_totp == true):
  # V_TOTP=$(run_bw env BITWARDENCLI_APPDATA_DIR="$APPDATA" BW_SESSION="$(cat "$SESS")" bw get totp "$ITEM_ID")
  unset ITEM
  # Consume inside this subshell only—never echo V_PASS/V_TOTP or enable verbose/debug output:
  # Example (stdin): printf '%s\n' "$V_PASS" | docker login ghcr.io -u "$V_USER" --password-stdin
  # Example (browser CLI): <browser-cli> fill @e1 "$V_USER" && <browser-cli> fill @e2 "$V_PASS"
)
```

### 4. SSH Status Check (`ssh-status`)
```bash
(
  set -euo pipefail
  TARGET="${TARGET:-default}"
  CFG="$HOME/.config/tamntlib-skills/$PROFILE/agent-vault/$TARGET/config.json"
  SOCK=$(jq -r '.ssh.agent_sock // empty' "$CFG")
  [ -n "$SOCK" ] || { echo "ssh block not configured in $CFG" >&2; exit 1; }
  PUBDIR=$(jq -r '.ssh.pubkey_dir' "$CFG"); PUBDIR="${PUBDIR/#\~/$HOME}"
  CONF=$(jq -r '.ssh.config_path' "$CFG"); CONF="${CONF/#\~/$HOME}"
  LOADED=$(SSH_AUTH_SOCK="$SOCK" ssh-add -l 2>/dev/null | awk '{print $2}' || true)
  printf '=== Configured hosts (%s) ===\n' "$CONF"
  [ -f "$CONF" ] && grep -E '^(# profile=|Host[[:space:]])' "$CONF" || echo "(none)"
  printf '=== Pubkeys vs Agent ===\n'
  for pub in "$PUBDIR"/*.pub; do
    [ -e "$pub" ] || continue
    fp=$(ssh-keygen -lf "$pub" | awk '{print $2}')
    state="not_loaded"
    printf '%s\n' "$LOADED" | grep -qxF "$fp" && state="loaded"
    printf '%-28s %-12s %s\n' "$(basename "$pub" .pub)" "$state" "$fp"
  done
)
```

### 5. Load SSH Key(s) into Profile `ssh-agent` (RAM-Only)
Set `ITEM_ID` to load one specific SSH key, or leave `ITEM_ID=""` to preload **all** Type 5 SSH keys in the active target's scope:
```bash
(
  set -euo pipefail
  TARGET="${TARGET:-default}"
  CFG_DIR="$HOME/.config/tamntlib-skills/$PROFILE/agent-vault/$TARGET"
  CFG="$CFG_DIR/config.json"
  ORG_ID=$(jq -r '.organization_id // empty' "$CFG")
  COL_ID=$(jq -r '.collection_id // empty' "$CFG")
  [ -n "$ORG_ID" ] && [ -z "$COL_ID" ] && { echo "Invalid config: collection_id required with organization_id" >&2; exit 1; }
  [ -z "$ORG_ID" ] && [ -n "$COL_ID" ] && { echo "Invalid config: organization_id required with collection_id" >&2; exit 1; }
  APPDATA=$(jq -r --arg d "$CFG_DIR/bw-data" '.bw_appdata_dir // $d' "$CFG"); APPDATA="${APPDATA/#\~/$HOME}"
  SESS=$(jq -r --arg s "$CFG_DIR/session" '.session_file // $s' "$CFG"); SESS="${SESS/#\~/$HOME}"
  SOCK=$(jq -r '.ssh.agent_sock // empty' "$CFG")
  [ -n "$SOCK" ] || { echo "ssh block not configured in $CFG" >&2; exit 1; }
  TTL=$(jq -r '.ssh.default_ttl // empty' "$CFG")
  run_bw() { if command -v flock >/dev/null 2>&1; then flock "$APPDATA/.bw.lock" "$@"; else "$@"; fi; }

  if [ -n "${ITEM_ID:-}" ]; then
    ITEM=$(run_bw env BITWARDENCLI_APPDATA_DIR="$APPDATA" BW_SESSION="$(cat "$SESS")" bw get item "$ITEM_ID")
    printf '%s' "$ITEM" | jq -e --arg org "$ORG_ID" --arg col "$COL_ID" \
      '.type == 5 and (if $col != "" then (.organizationId == $org and ((.collectionIds // []) | index($col) != null)) else (.organizationId == null) end)' >/dev/null
    printf '%s' "$ITEM" | jq -r '.sshKey.privateKey' | SSH_AUTH_SOCK="$SOCK" ssh-add ${TTL:+-t "$TTL"} -
    unset ITEM
  else
    ITEMS=$(run_bw env BITWARDENCLI_APPDATA_DIR="$APPDATA" BW_SESSION="$(cat "$SESS")" \
      sh -c 'bw sync >/dev/null 2>&1 || true; bw list items ${1:+--collectionid "$1"}' _ "$COL_ID")
    KEYS=$(printf '%s' "$ITEMS" | jq -r --arg org "$ORG_ID" --arg col "$COL_ID" \
      '.[] | select(.type == 5 and ((.sshKey.privateKey // "") != "") and (if $col != "" then (.organizationId == $org and ((.collectionIds // []) | index($col) != null)) else (.organizationId == null) end)) | (((.sshKey.privateKey | rtrimstr("\n")) + "\n") | @base64)')
    unset ITEMS
    while IFS= read -r b64_key; do
      [ -n "$b64_key" ] || continue
      printf '%s' "$b64_key" | base64 -d | SSH_AUTH_SOCK="$SOCK" ssh-add ${TTL:+-t "$TTL"} -
    done <<< "$KEYS"
    unset KEYS
  fi
  SSH_AUTH_SOCK="$SOCK" ssh-add -l || true
)
```

### 6. Create New SSH Key (`Type 5`) with Auto-Sync (Approval Required)
Set `ITEM_NAME` following the naming convention (e.g., `app-core--staging`, `default--github.com`, or `acme--github.com`); `ALIAS` defaults to `${ITEM_NAME#default--}`. Generates Ed25519 in `/dev/shm` on Linux (or an owner-only `mktemp -d` fallback on macOS), uploads Type 5 item via `jq --rawfile` (never putting the private key in process argv or stdout), writes only `.pub` + `Host` block, loads into `{ssh.agent_sock}`, and wipes the temp dir on exit.

*(To migrate an existing disk private key instead of generating a new one: skip `ssh-keygen`, point `$PRIV_PATH` / `$PUB_PATH` to the existing key pair, verify live SSH and Git signing via `{ssh.agent_sock}`, and only remove the legacy disk key after explicit user confirmation.)*
```bash
(
  set -euo pipefail
  umask 077
  TARGET="${TARGET:-default}"
  CFG_DIR="$HOME/.config/tamntlib-skills/$PROFILE/agent-vault/$TARGET"
  CFG="$CFG_DIR/config.json"
  ORG_ID=$(jq -r '.organization_id // empty' "$CFG")
  COL_ID=$(jq -r '.collection_id // empty' "$CFG")
  [ -n "$ORG_ID" ] && [ -z "$COL_ID" ] && { echo "Invalid config: collection_id required with organization_id" >&2; exit 1; }
  [ -z "$ORG_ID" ] && [ -n "$COL_ID" ] && { echo "Invalid config: organization_id required with collection_id" >&2; exit 1; }
  APPDATA=$(jq -r --arg d "$CFG_DIR/bw-data" '.bw_appdata_dir // $d' "$CFG"); APPDATA="${APPDATA/#\~/$HOME}"
  SESS=$(jq -r --arg s "$CFG_DIR/session" '.session_file // $s' "$CFG"); SESS="${SESS/#\~/$HOME}"
  SOCK=$(jq -r '.ssh.agent_sock // empty' "$CFG")
  [ -n "$SOCK" ] || { echo "ssh block not configured in $CFG" >&2; exit 1; }
  TTL=$(jq -r '.ssh.default_ttl // empty' "$CFG")
  PUBDIR=$(jq -r '.ssh.pubkey_dir' "$CFG"); PUBDIR="${PUBDIR/#\~/$HOME}"
  CONF=$(jq -r '.ssh.config_path' "$CFG"); CONF="${CONF/#\~/$HOME}"

  ALIAS="${ALIAS:-${ITEM_NAME#default--}}"
  if [ -f "$CONF" ] && grep -Eq "^Host[[:space:]]+${ALIAS}([[:space:]]|$)" "$CONF"; then
    echo "Alias already exists in $CONF: $ALIAS" >&2; exit 1
  fi

  TMPBASE="/tmp"; [ -d /dev/shm ] && [ -w /dev/shm ] && TMPBASE="/dev/shm"
  TMPDIR=$(mktemp -d "$TMPBASE/agent-vault-ssh.XXXXXX")
  trap 'rm -rf "$TMPDIR"' EXIT
  ssh-keygen -t ed25519 -N "" -C "${PROFILE}:${ALIAS}" -f "$TMPDIR/key" -q
  PUBKEY=$(cat "$TMPDIR/key.pub")
  FP=$(ssh-keygen -lf "$TMPDIR/key.pub" | awk '{print $2}')

  run_bw() { if command -v flock >/dev/null 2>&1; then flock "$APPDATA/.bw.lock" "$@"; else "$@"; fi; }
  CREATED_ID=$(run_bw sh -c '
    set -eu
    export BITWARDENCLI_APPDATA_DIR="$1"
    export BW_SESSION="$(cat "$2")"
    ORG="$3"; COL="$4"; NAME="$5"; NOTES="$6"; PRIV="$7"; PUB="$8"; FP="$9"
    bw sync >/dev/null
    EXISTS=$(bw list items ${COL:+--collectionid "$COL"} --search "$NAME" \
      | jq --arg org "$ORG" --arg col "$COL" --arg name "$NAME" \
        "[.[] | select(.type == 5 and (if \$col != \"\" then (.organizationId == \$org and ((.collectionIds // []) | index(\$col) != null)) else (.organizationId == null) end) and .name == \$name)] | length")
    [ "$EXISTS" -eq 0 ] || { echo "SSH item already exists in vault scope: $NAME" >&2; exit 1; }
    CREATED=$(bw get template item \
      | jq -c \
        --arg org "$ORG" --arg col "$COL" --arg name "$NAME" --arg notes "$NOTES" \
        --rawfile priv "$PRIV" --arg pub "$PUB" --arg fp "$FP" \
        "(if \$col != \"\" then (.organizationId = \$org | .collectionIds = [\$col]) else . end) | .type = 5 | .name = \$name | .notes = \$notes | .sshKey = {privateKey: \$priv, publicKey: \$pub, keyFingerprint: \$fp}" \
      | bw encode | bw create item)
    printf "%s" "$CREATED" | jq -e --arg org "$ORG" --arg col "$COL" \
      "(if \$col != \"\" then (.organizationId == \$org and ((.collectionIds // []) | index(\$col) != null)) else (.organizationId == null) end)" >/dev/null
    printf "%s" "$CREATED" | jq -r ".id"
  ' _ "$APPDATA" "$SESS" "$ORG_ID" "$COL_ID" "$ITEM_NAME" \
    "profile=${PROFILE} env=${ENV_NAME} repo=${REPO_NAME} host=${HOST_ADDR} user=${REMOTE_USER} port=${REMOTE_PORT:-22}" \
    "$TMPDIR/key" "$PUBKEY" "$FP")

  mkdir -p "$PUBDIR" "$(dirname "$CONF")"
  install -m 0644 "$TMPDIR/key.pub" "$PUBDIR/${ALIAS}.pub"
  cat >> "$CONF" <<EOF

# profile=${PROFILE} env=${ENV_NAME} repo=${REPO_NAME} vault_item=${CREATED_ID}
Host ${ALIAS}
    HostName ${HOST_ADDR}
    User ${REMOTE_USER}
    Port ${REMOTE_PORT:-22}
    IdentityAgent ${SOCK}
    IdentityFile ${PUBDIR}/${ALIAS}.pub
    IdentitiesOnly yes
EOF
  chmod 600 "$CONF"
  SSH_AUTH_SOCK="$SOCK" ssh-add ${TTL:+-t "$TTL"} "$TMPDIR/key"

  jq -n --arg alias "$ALIAS" --arg name "$ITEM_NAME" --arg id "$CREATED_ID" --arg fp "$FP" --arg pub "$PUBKEY" \
    '{alias: $alias, vault_name: $name, vault_item_id: $id, fingerprint: $fp, public_key: $pub}'
)
```

### 7. Create New Login Item with Generated Password (Approval Required)
Default password generation policy (unless the user or target service specifies stricter rules): **length `14`**, include **`A-Z`**, **`a-z`**, **`0-9`**, **`!@#$%^&*`**, **minimum `1` number**, **minimum `1` special**, and **avoid ambiguous characters** (`bw generate -ulns --length 14 --minNumber 1 --minSpecial 1 --ambiguous`). Generate directly into the Bitwarden item or subshell consumer—never print generated passwords to chat/logs unless the user explicitly asks for raw output.
```bash
(
  set -euo pipefail
  TARGET="${TARGET:-default}"
  CFG_DIR="$HOME/.config/tamntlib-skills/$PROFILE/agent-vault/$TARGET"
  CFG="$CFG_DIR/config.json"
  ORG_ID=$(jq -r '.organization_id // empty' "$CFG")
  COL_ID=$(jq -r '.collection_id // empty' "$CFG")
  [ -n "$ORG_ID" ] && [ -z "$COL_ID" ] && { echo "Invalid config: collection_id required with organization_id" >&2; exit 1; }
  [ -z "$ORG_ID" ] && [ -n "$COL_ID" ] && { echo "Invalid config: organization_id required with collection_id" >&2; exit 1; }
  APPDATA=$(jq -r --arg d "$CFG_DIR/bw-data" '.bw_appdata_dir // $d' "$CFG"); APPDATA="${APPDATA/#\~/$HOME}"
  SESS=$(jq -r --arg s "$CFG_DIR/session" '.session_file // $s' "$CFG"); SESS="${SESS/#\~/$HOME}"

  run_bw() { if command -v flock >/dev/null 2>&1; then flock "$APPDATA/.bw.lock" "$@"; else "$@"; fi; }
  run_bw sh -c '
    set -eu
    export BITWARDENCLI_APPDATA_DIR="$1"
    export BW_SESSION="$(cat "$2")"
    ORG="$3"; COL="$4"; NAME="$5"; USER="$6"; URI="$7"; NOTES="$8"
    bw sync >/dev/null
    EXISTS=$(bw list items ${COL:+--collectionid "$COL"} --search "$NAME" \
      | jq --arg org "$ORG" --arg col "$COL" --arg name "$NAME" \
        "[.[] | select(.type == 1 and (if \$col != \"\" then (.organizationId == \$org and ((.collectionIds // []) | index(\$col) != null)) else (.organizationId == null) end) and .name == \$name)] | length")
    [ "$EXISTS" -eq 0 ] || { echo "Login item already exists in vault scope: $NAME" >&2; exit 1; }
    GEN_PW=$(bw generate -ulns --length 14 --minNumber 1 --minSpecial 1 --ambiguous)
    CREATED=$(bw get template item \
      | PW="$GEN_PW" jq -c \
        --arg org "$ORG" --arg col "$COL" --arg name "$NAME" \
        --arg user "$USER" --arg uri "$URI" --arg notes "$NOTES" \
        "(if \$col != \"\" then (.organizationId = \$org | .collectionIds = [\$col]) else . end) | .type = 1 | .name = \$name | .notes = \$notes | .login = {username: \$user, password: env.PW, uris: [{match: null, uri: \$uri}]}" \
      | bw encode | bw create item)
    unset GEN_PW
    printf "%s" "$CREATED" | jq -e --arg org "$ORG" --arg col "$COL" \
      "(if \$col != \"\" then (.organizationId == \$org and ((.collectionIds // []) | index(\$col) != null)) else (.organizationId == null) end)" >/dev/null
    printf "%s" "$CREATED" | jq "{id, name, username: .login.username, uris: [.login.uris[]?.uri]}"
  ' _ "$APPDATA" "$SESS" "$ORG_ID" "$COL_ID" "$ITEM_NAME" "$LOGIN_USER" "$LOGIN_URI" "${NOTES:-}"
)
```

### 8. Inspect `.env` Key Names & Diff Against `.env.example` (Zero-Leak)
Set `ITEM_ID` (verified in-scope `type == 2` Secure Note) and optional `EXAMPLE_FILE` (e.g., `.env.example`). Extracts key names in memory and outputs only non-secret key metadata—never prints values.
```bash
(
  set -euo pipefail
  TARGET="${TARGET:-default}"
  CFG_DIR="$HOME/.config/tamntlib-skills/$PROFILE/agent-vault/$TARGET"
  CFG="$CFG_DIR/config.json"
  ORG_ID=$(jq -r '.organization_id // empty' "$CFG")
  COL_ID=$(jq -r '.collection_id // empty' "$CFG")
  [ -n "$ORG_ID" ] && [ -z "$COL_ID" ] && { echo "Invalid config: collection_id required with organization_id" >&2; exit 1; }
  [ -z "$ORG_ID" ] && [ -n "$COL_ID" ] && { echo "Invalid config: organization_id required with collection_id" >&2; exit 1; }
  APPDATA=$(jq -r --arg d "$CFG_DIR/bw-data" '.bw_appdata_dir // $d' "$CFG"); APPDATA="${APPDATA/#\~/$HOME}"
  SESS=$(jq -r --arg s "$CFG_DIR/session" '.session_file // $s' "$CFG"); SESS="${SESS/#\~/$HOME}"
  run_bw() { if command -v flock >/dev/null 2>&1; then flock "$APPDATA/.bw.lock" "$@"; else "$@"; fi; }

  ITEM=$(run_bw env BITWARDENCLI_APPDATA_DIR="$APPDATA" BW_SESSION="$(cat "$SESS")" \
    sh -c 'bw sync >/dev/null 2>&1 || true; bw get item "$1"' _ "$ITEM_ID")
  printf '%s' "$ITEM" | jq -e --arg org "$ORG_ID" --arg col "$COL_ID" \
    '.type == 2 and (if $col != "" then (.organizationId == $org and ((.collectionIds // []) | index($col) != null)) else (.organizationId == null) end)' >/dev/null

  printf '%s' "$ITEM" | python3 -c '
import json, pathlib, re, sys
item = json.load(sys.stdin)
key_re = re.compile(r"^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=")
def extract_keys(text):
    seen, out = set(), []
    for raw in (text or "").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        m = key_re.match(line)
        if m and m.group(1) not in seen:
            seen.add(m.group(1)); out.append(m.group(1))
    return out
vault_keys = extract_keys(item.get("notes") or "")
example_path = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] else ""
res = {"item_id": item.get("id"), "name": item.get("name"), "key_count": len(vault_keys), "keys": vault_keys}
if example_path:
    ex_keys = extract_keys(pathlib.Path(example_path).read_text())
    vset, eset = set(vault_keys), set(ex_keys)
    res["example_file"] = example_path
    res["missing_from_vault"] = [k for k in ex_keys if k not in vset]
    res["extra_in_vault"] = [k for k in vault_keys if k not in eset]
print(json.dumps(res, indent=2))
' "${EXAMPLE_FILE:-}"
  unset ITEM
)
```

### 9. Blind `.env` Injection from Bitwarden (RAM Subshell or Ephemeral `/dev/shm`)
Fetches an in-scope `type == 2` Secure Note and injects parsed `KEY=VALUE` pairs literally without shell `source`/`eval` and without writing plaintext `.env` to the repository.

- **Mode A — RAM child-process env** (best for `compose.yaml` `${VAR}` interpolation or any direct command; pass command after `--`):
```bash
(
  set -euo pipefail
  TARGET="${TARGET:-default}"
  CFG_DIR="$HOME/.config/tamntlib-skills/$PROFILE/agent-vault/$TARGET"
  CFG="$CFG_DIR/config.json"
  ORG_ID=$(jq -r '.organization_id // empty' "$CFG")
  COL_ID=$(jq -r '.collection_id // empty' "$CFG")
  [ -n "$ORG_ID" ] && [ -z "$COL_ID" ] && { echo "Invalid config: collection_id required with organization_id" >&2; exit 1; }
  [ -z "$ORG_ID" ] && [ -n "$COL_ID" ] && { echo "Invalid config: organization_id required with collection_id" >&2; exit 1; }
  APPDATA=$(jq -r --arg d "$CFG_DIR/bw-data" '.bw_appdata_dir // $d' "$CFG"); APPDATA="${APPDATA/#\~/$HOME}"
  SESS=$(jq -r --arg s "$CFG_DIR/session" '.session_file // $s' "$CFG"); SESS="${SESS/#\~/$HOME}"
  run_bw() { if command -v flock >/dev/null 2>&1; then flock "$APPDATA/.bw.lock" "$@"; else "$@"; fi; }

  ITEM=$(run_bw env BITWARDENCLI_APPDATA_DIR="$APPDATA" BW_SESSION="$(cat "$SESS")" \
    sh -c 'bw sync >/dev/null 2>&1 || true; bw get item "$1"' _ "$ITEM_ID")
  printf '%s' "$ITEM" | jq -e --arg org "$ORG_ID" --arg col "$COL_ID" \
    '.type == 2 and (if $col != "" then (.organizationId == $org and ((.collectionIds // []) | index($col) != null)) else (.organizationId == null) end)' >/dev/null

  printf '%s' "$ITEM" | jq -r '.notes // empty' | python3 -c '
import os, re, sys
raw = sys.stdin.read()
key_re = re.compile(r"^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$")
env = dict(os.environ)
for line in raw.splitlines():
    s = line.strip()
    if not s or s.startswith("#"):
        continue
    m = key_re.match(s)
    if not m:
        raise SystemExit("Unsupported/malformed dotenv line (use Mode B for multiline notes)")
    k, v = m.group(1), m.group(2).strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in ("\"", "\x27"):
        q = v[0]; v = v[1:-1]
        if q == "\"":
            esc_map = {"n": "\n", "r": "\r", "t": "\t", "\"": "\"", "\\": "\\"}
            v = re.sub(r"\\([nrt\"\\])", lambda m: esc_map[m.group(1)], v)
    env[k] = v
os.execvpe(sys.argv[1], sys.argv[1:], env)
' docker compose up -d
)
```

- **Mode B — Ephemeral RAM tmpfs `/dev/shm` file (`0600` + `trap EXIT`)** (for `docker compose --env-file`, `docker run --env-file`, or a temporary Compose override replacing `env_file: .env`):
```bash
(
  set -euo pipefail
  umask 077
  TARGET="${TARGET:-default}"
  CFG_DIR="$HOME/.config/tamntlib-skills/$PROFILE/agent-vault/$TARGET"
  CFG="$CFG_DIR/config.json"
  ORG_ID=$(jq -r '.organization_id // empty' "$CFG")
  COL_ID=$(jq -r '.collection_id // empty' "$CFG")
  [ -n "$ORG_ID" ] && [ -z "$COL_ID" ] && { echo "Invalid config: collection_id required with organization_id" >&2; exit 1; }
  [ -z "$ORG_ID" ] && [ -n "$COL_ID" ] && { echo "Invalid config: organization_id required with collection_id" >&2; exit 1; }
  APPDATA=$(jq -r --arg d "$CFG_DIR/bw-data" '.bw_appdata_dir // $d' "$CFG"); APPDATA="${APPDATA/#\~/$HOME}"
  SESS=$(jq -r --arg s "$CFG_DIR/session" '.session_file // $s' "$CFG"); SESS="${SESS/#\~/$HOME}"
  run_bw() { if command -v flock >/dev/null 2>&1; then flock "$APPDATA/.bw.lock" "$@"; else "$@"; fi; }

  TMPBASE="/tmp"; [ -d /dev/shm ] && [ -w /dev/shm ] && TMPBASE="/dev/shm"
  TMPDIR=$(mktemp -d "$TMPBASE/agent-vault-env.XXXXXX")
  trap 'rm -rf "$TMPDIR"' EXIT

  ITEM=$(run_bw env BITWARDENCLI_APPDATA_DIR="$APPDATA" BW_SESSION="$(cat "$SESS")" \
    sh -c 'bw sync >/dev/null 2>&1 || true; bw get item "$1"' _ "$ITEM_ID")
  printf '%s' "$ITEM" | jq -e --arg org "$ORG_ID" --arg col "$COL_ID" \
    '.type == 2 and (if $col != "" then (.organizationId == $org and ((.collectionIds // []) | index($col) != null)) else (.organizationId == null) end)' >/dev/null
  printf '%s' "$ITEM" | jq -r '.notes // empty' > "$TMPDIR/.env"
  unset ITEM

  # Consume inside this subshell; $TMPDIR/.env is wiped on EXIT:
  docker compose --env-file "$TMPDIR/.env" up -d
)
```

### 10. Create `.env` Secure Note (`Type 2`, Approval Required)
Imports an existing local dotenv file (`SOURCE_ENV`) into a new Bitwarden Secure Note (`ITEM_NAME`, e.g., `my-app--dev.env`). Requires live `bw sync` (fails closed offline), checks collisions and the ~6.5 KB safety threshold (Bitwarden's 10,000 encrypted-char `notes` limit), uploads via `jq --rawfile` (never putting secrets in argv), and outputs only `{id, name, bytes}`.
```bash
(
  set -euo pipefail
  TARGET="${TARGET:-default}"
  CFG_DIR="$HOME/.config/tamntlib-skills/$PROFILE/agent-vault/$TARGET"
  CFG="$CFG_DIR/config.json"
  ORG_ID=$(jq -r '.organization_id // empty' "$CFG")
  COL_ID=$(jq -r '.collection_id // empty' "$CFG")
  [ -n "$ORG_ID" ] && [ -z "$COL_ID" ] && { echo "Invalid config: collection_id required with organization_id" >&2; exit 1; }
  [ -z "$ORG_ID" ] && [ -n "$COL_ID" ] && { echo "Invalid config: organization_id required with collection_id" >&2; exit 1; }
  APPDATA=$(jq -r --arg d "$CFG_DIR/bw-data" '.bw_appdata_dir // $d' "$CFG"); APPDATA="${APPDATA/#\~/$HOME}"
  SESS=$(jq -r --arg s "$CFG_DIR/session" '.session_file // $s' "$CFG"); SESS="${SESS/#\~/$HOME}"
  [ -f "$SOURCE_ENV" ] || { echo "Source dotenv file not found: $SOURCE_ENV" >&2; exit 1; }
  SIZE=$(wc -c < "$SOURCE_ENV")
  [ "$SIZE" -le 6500 ] || { echo "Dotenv exceeds safe Bitwarden notes limit (${SIZE} bytes > 6500); split by component" >&2; exit 1; }

  run_bw() { if command -v flock >/dev/null 2>&1; then flock "$APPDATA/.bw.lock" "$@"; else "$@"; fi; }
  run_bw sh -c '
    set -eu
    export BITWARDENCLI_APPDATA_DIR="$1"
    export BW_SESSION="$(cat "$2")"
    ORG="$3"; COL="$4"; NAME="$5"; SRC="$6"; BYTES="$7"
    bw sync >/dev/null
    EXISTS=$(bw list items ${COL:+--collectionid "$COL"} --search "$NAME" \
      | jq --arg org "$ORG" --arg col "$COL" --arg name "$NAME" \
        "[.[] | select(.type == 2 and (if \$col != \"\" then (.organizationId == \$org and ((.collectionIds // []) | index(\$col) != null)) else (.organizationId == null) end) and .name == \$name)] | length")
    [ "$EXISTS" -eq 0 ] || { echo "Secure Note already exists in vault scope: $NAME" >&2; exit 1; }
    CREATED=$(bw get template item \
      | jq -c \
        --arg org "$ORG" --arg col "$COL" --arg name "$NAME" --rawfile notes "$SRC" \
        "(if \$col != \"\" then (.organizationId = \$org | .collectionIds = [\$col]) else . end) | .type = 2 | .name = \$name | .notes = \$notes | .secureNote = {type: 0}" \
      | bw encode | bw create item)
    printf "%s" "$CREATED" | jq -e --arg org "$ORG" --arg col "$COL" \
      "(if \$col != \"\" then (.organizationId == \$org and ((.collectionIds // []) | index(\$col) != null)) else (.organizationId == null) end)" >/dev/null
    printf "%s" "$CREATED" | jq --argjson bytes "$BYTES" "{id, name, bytes: \$bytes}"
  ' _ "$APPDATA" "$SESS" "$ORG_ID" "$COL_ID" "$ITEM_NAME" "$SOURCE_ENV" "$SIZE"
)
```

*(To update an existing verified `$ITEM_ID` in place after explicit approval, fetch the item with `bw get item "$ITEM_ID"`, verify scope and `.type == 2`, replace `.notes` via `jq --rawfile notes "$SOURCE_ENV"`, pipe into `bw encode | bw edit item "$ITEM_ID"`, and verify scope on the response.)*

## Pitfalls

- **Offline cache vs live writes:** Read/load patterns treat `bw sync` as best-effort (`|| true`) so existing keys, logins, and `.env` notes keep working from Bitwarden's encrypted local cache when offline; write patterns require a live `bw sync` and fail closed if offline.
- **Bitwarden `notes` size cap:** Bitwarden enforces a 10,000-character limit on encrypted `notes` (~6–7 KB plaintext). Split large `.env` files by component (`<project>--<env>--api.env`, `<project>--<env>--web.env`).
- **Child command leakage:** Commands executed inside Snippets 3 or 9 must never enable `set -x`, dump `env`, or pass verbose HTTP trace flags (e.g., `curl -v`).
- **Git SSH signing:** Before deleting a migrated key from `~/.ssh/`, verify whether `~/.gitconfig` (`user.signingkey`) or `~/.ssh/allowed_signers` references it, switch `user.signingkey` to `{ssh.pubkey_dir}/{alias}.pub`, and configure `gpg.ssh.program` (see **First-Time Setup** step 5) so signing routes to the profile `ssh-agent` without needing shell `SSH_AUTH_SOCK` overrides.
