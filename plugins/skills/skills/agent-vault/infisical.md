# Agent Vault — Infisical Backend (REST API & CLI OAuth Fallback)

Companion reference for [SKILL.md](SKILL.md). Designed for **least-privilege, project-scoped access**—works without Organization Admin rights. Uses Infisical's **v4 REST API** directly with `curl`, `jq`, and `python3` stdlib (stateless, profile/target-isolated, zero global keyring state), with an optional `infisical` CLI fallback when only user OAuth/SSO login is available.

## Choosing an Auth Method (No Org Admin Required)

Pick the highest option your Infisical role allows:

1. **Project-scoped Machine Identity — Universal Auth (recommended when you can manage a project's Access Control):**
   - Inside each project: **Project -> Access Control -> Machine Identities** -> create a project-scoped Machine Identity with a least-privilege role (e.g., `Viewer` or a custom role scoped to `dev`/`staging`), enable **Universal Auth** with a short access-token TTL (e.g., `900`–`3600` seconds), and record `Client ID` + `Client Secret`.
   - Store each project under its own target `{profile}/agent-vault/<project>/` (`config.json` + `./infisical.env` `0600`), or split `<project>--<env>/` when `dev` and `prod` use different identities.
   - *(If you also have **Organization Settings** access and want one identity across a chosen subset of projects: create an Org Machine Identity with Org Role **`No Access`**, add it only to those specific projects via each project's **Access Control -> Machine Identities -> Add Identity**, and store it once under `{profile}/agent-vault/default/`.)*
2. **Pre-issued Bearer Token — Machine Identity Token Auth or Project Service Token (when an admin gives you a token):**
   - Works identically over the REST API below without requiring Universal Auth login exchange. Store `INFISICAL_TOKEN=<token>` in `{config_dir}/infisical.env` (`0600`) (or in `bw_auth_item`'s `password` field with empty `username`).
3. **User OAuth / SSO / Email Login via `infisical` CLI (fallback when you only have regular member/viewer access to a few projects and cannot create identities or tokens):**
   - Infisical does **not** expose a CLI-free OAuth Device Flow (`--device --no-browser`) over plain `curl` (email/password uses SRP v3, and OAuth/SSO uses a localhost browser callback handled by `infisical` CLI).
   - See **User OAuth / SSO Fallback (`infisical` CLI)** at the bottom of this file. Note that user login inherits your full personal permissions across your accessible projects—keep the explicit write gate strict.

## First-Time Setup (REST API — Options 1 & 2)

Choose the matching target config shape under `~/.config/tamntlib-skills/{profile}/agent-vault/{target}/` (`0700` dir, `0600` files):

- **Standalone Infisical target (typical for project-scoped access, e.g., `work/project-a/`, `personal/project-c/`, `work/project-f--prod/`):**
  1. Create `{config_dir}/config.json` (`0600`, non-secret):
     ```json
     {
       "infisical": {
         "domain": "https://vault.example.com",
         "project_id": "<project-uuid>"
       }
     }
     ```
     *(Omit `project_id` if `.infisical.json` exists or one credential covers multiple projects; optional keys inside `infisical`: `default_env`, `env_map`, `path`, `paths`.)*
  2. Create `{config_dir}/infisical.env` privately outside chat (`umask 077`, `0600`) using **either** Universal Auth **or** a pre-issued Bearer token:
     ```bash
     # Option 1 — Machine Identity Universal Auth:
     INFISICAL_UNIVERSAL_AUTH_CLIENT_ID=<client-id>
     INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET=<client-secret>

     # Option 2 — Pre-issued Bearer token (Token Auth / Service Token):
     # INFISICAL_TOKEN=<bearer-token>
     ```
- **Hybrid target (Bitwarden + Infisical in the same target, e.g., `work/default/` — zero extra secret files on disk):**
  1. Save the credential in that target's Bitwarden scope as a Login item (`type=1`, e.g., `default--infisical` or `<project>--infisical`):
     - *Universal Auth:* `username` = `clientId`, `password` = `clientSecret`, `uri` = `https://vault.example.com`.
     - *Pre-issued Bearer token:* `username` = empty, `password` = `<bearer-token>`, `uri` = `https://vault.example.com`.
  2. Add the `infisical` block to `{config_dir}/config.json`:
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
     *(Omit `env_default` to stay fail-closed `explicit`; add `"env_default": "infisical"` only if you want projects without overrides to default to Infisical.)*
- **Verify setup** by running Snippet 1 (`doctor`).

## Domain, Project & Environment Resolution

- **`domain`:** Base instance origin **without** trailing `/` or `/api` (e.g., `https://vault.example.com`). Fail closed if missing or malformed.
- **`project_id` (UUID):** Never guess from directory names. Resolve in order: explicit task `PROJECT_ID` -> repo `.infisical.json` (`workspaceId`) -> repo `AGENTS.override.md` -> `config.json` (`infisical.project_id`) -> verified unique match from `GET /api/v1/projects` (Snippet 1, when permitted). Fail closed on conflict or ambiguity.
- **`environment` (slug, e.g., `dev`, `staging`, `prod`):** Resolve in order: explicit task `ENV_SLUG` (mapped through `infisical.env_map` if present) -> repo `AGENTS.override.md` -> repo `.infisical.json` (`defaultEnvironment`) -> `config.json` (`infisical.default_env`). If unresolved, stop and ask—never guess `prod` vs `staging`.
- **`secret_path`:** Defaults to `/` unless overridden by task, `AGENTS.override.md`, or `config.json` (`infisical.path` / `infisical.paths`).

## Shared Auth Subshell Pattern

Every snippet below keeps secrets and bearer tokens out of process `argv` (`ps` / `/proc/*/cmdline`):
- Universal Auth sends `{clientId, clientSecret}` via `env.INF_CID`/`env.INF_CSEC` -> `jq` -> `curl --data-binary @-`.
- Pre-issued `INFISICAL_TOKEN` skips the login POST and binds `INF_TOKEN` directly in subshell RAM.
- `INF_TOKEN` is supplied to `curl` via `--config <(printf 'header = "Authorization: Bearer %s"\n' "$INF_TOKEN")` (process substitution FD—never on the `curl` command line or on disk).

## Standard Command Patterns

Set `PROFILE` from the resolved active profile (and `TARGET`, defaulting to `default` or `<project>[--<env>]`) before running any pattern. Never enable `set -x` or `curl -v` inside these subshells.

### 1. Health Check & Accessible Projects (`doctor`)
Authenticates via Universal Auth or direct `INFISICAL_TOKEN` and reports non-secret status, configured `project_id`, and accessible projects (or `"project_id_required"` for strictly project-scoped identities that cannot list org projects).
```bash
(
  set -euo pipefail
  TARGET="${TARGET:-default}"
  CFG_DIR="$HOME/.config/tamntlib-skills/$PROFILE/agent-vault/$TARGET"
  CFG="$CFG_DIR/config.json"
  DOMAIN=$(jq -r '.infisical.domain // empty' "$CFG"); DOMAIN="${DOMAIN%/}"; DOMAIN="${DOMAIN%/api}"
  [ -n "$DOMAIN" ] || { echo "infisical.domain not configured in $CFG" >&2; exit 1; }
  CFG_PROJ_ID=$(jq -r '.infisical.project_id // empty' "$CFG")
  BW_AUTH_ITEM=$(jq -r '.infisical.bw_auth_item // empty' "$CFG")

  INF_CID=""; INF_CSEC=""; INF_TOKEN=""
  if [ -n "$BW_AUTH_ITEM" ]; then
    AUTH_SRC="bitwarden:$BW_AUTH_ITEM"
    ORG_ID=$(jq -r '.organization_id // empty' "$CFG")
    COL_ID=$(jq -r '.collection_id // empty' "$CFG")
    [ -n "$ORG_ID" ] && [ -z "$COL_ID" ] && { echo "Invalid config: collection_id required with organization_id" >&2; exit 1; }
    [ -z "$ORG_ID" ] && [ -n "$COL_ID" ] && { echo "Invalid config: organization_id required with collection_id" >&2; exit 1; }
    APPDATA=$(jq -r --arg d "$CFG_DIR/bw-data" '.bw_appdata_dir // $d' "$CFG"); APPDATA="${APPDATA/#\~/$HOME}"
    SESS=$(jq -r --arg s "$CFG_DIR/session" '.session_file // $s' "$CFG"); SESS="${SESS/#\~/$HOME}"
    run_bw() { if command -v flock >/dev/null 2>&1; then flock "$APPDATA/.bw.lock" "$@"; else "$@"; fi; }
    MATCHES=$(run_bw env BITWARDENCLI_APPDATA_DIR="$APPDATA" BW_SESSION="$(cat "$SESS")" \
      sh -c 'bw sync >/dev/null 2>&1 || true; bw list items ${1:+--collectionid "$1"} --search "$2"' _ "$COL_ID" "$BW_AUTH_ITEM" \
      | jq --arg org "$ORG_ID" --arg col "$COL_ID" --arg q "$BW_AUTH_ITEM" \
        '[.[] | select(.type == 1 and (if $col != "" then (.organizationId == $org and ((.collectionIds // []) | index($col) != null)) else (.organizationId == null) end) and (.name == $q or .id == $q))]')
    COUNT=$(printf '%s' "$MATCHES" | jq 'length')
    [ "$COUNT" -eq 1 ] || { echo "Expected 1 Bitwarden Login matching $BW_AUTH_ITEM, found $COUNT" >&2; exit 1; }
    INF_CID=$(printf '%s' "$MATCHES" | jq -r '.[0].login.username // empty')
    INF_CSEC=$(printf '%s' "$MATCHES" | jq -r '.[0].login.password // empty')
    unset MATCHES
    if [ -z "$INF_CID" ] && [ -n "$INF_CSEC" ]; then
      INF_TOKEN="$INF_CSEC"; INF_CSEC=""
    fi
  else
    CRED_FILE=$(jq -r --arg f "$CFG_DIR/infisical.env" '.infisical.credentials_file // $f' "$CFG"); CRED_FILE="${CRED_FILE/#\~/$HOME}"
    AUTH_SRC="file:$CRED_FILE"
    [ -f "$CRED_FILE" ] || { echo "Infisical credentials file not found: $CRED_FILE" >&2; exit 1; }
    CREDS=$(python3 -c '
import pathlib, sys
vals = {}
for raw in pathlib.Path(sys.argv[1]).read_text().splitlines():
    s = raw.strip()
    if not s or s.startswith("#") or "=" not in s: continue
    k, v = s.split("=", 1)
    k = k.strip().removeprefix("export ").strip()
    v = v.strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in ("\"", "\x27"): v = v[1:-1]
    vals[k] = v
tok = vals.get("INFISICAL_TOKEN", "")
cid = vals.get("INFISICAL_UNIVERSAL_AUTH_CLIENT_ID", "")
csec = vals.get("INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET", "")
if tok:
    print("token"); print(tok); print("")
elif cid and csec:
    print("universal-auth"); print(cid); print(csec)
else:
    raise SystemExit("Set INFISICAL_TOKEN or INFISICAL_UNIVERSAL_AUTH_CLIENT_ID + CLIENT_SECRET")
' "$CRED_FILE")
    MODE=$(printf '%s\n' "$CREDS" | sed -n '1p')
    if [ "$MODE" = "token" ]; then
      INF_TOKEN=$(printf '%s\n' "$CREDS" | sed -n '2p')
    else
      INF_CID=$(printf '%s\n' "$CREDS" | sed -n '2p')
      INF_CSEC=$(printf '%s\n' "$CREDS" | sed -n '3p')
    fi
    unset CREDS
  fi

  EXPIRES_IN="null"
  if [ -n "$INF_TOKEN" ]; then
    AUTH_MODE="token"
  else
    AUTH_MODE="universal-auth"
    [ -n "$INF_CID" ] && [ -n "$INF_CSEC" ] || { echo "Empty Infisical credentials" >&2; exit 1; }
    AUTH_RESP=$(INF_CID="$INF_CID" INF_CSEC="$INF_CSEC" jq -cn '{clientId: env.INF_CID, clientSecret: env.INF_CSEC}' \
      | curl -fsS -X POST "$DOMAIN/api/v1/auth/universal-auth/login" -H 'Content-Type: application/json' --data-binary @-)
    unset INF_CID INF_CSEC
    INF_TOKEN=$(printf '%s' "$AUTH_RESP" | jq -r '.accessToken // empty')
    EXPIRES_IN=$(printf '%s' "$AUTH_RESP" | jq -r '.expiresIn // 0')
    unset AUTH_RESP
    [ -n "$INF_TOKEN" ] || { echo "Infisical auth failed: missing accessToken" >&2; exit 1; }
  fi

  PROJECTS=$(curl -fsS --config <(printf 'header = "Authorization: Bearer %s"\n' "$INF_TOKEN") \
    "$DOMAIN/api/v1/projects?includeRoles=false" 2>/dev/null \
    | jq '[(.projects // .workspaces // .)[]? | {id: (.id // ._id), name, slug, environments: [(.environments // [])[] | .slug]}]' 2>/dev/null \
    || printf '"project_id_required"')
  unset INF_TOKEN

  jq -n --arg profile "$PROFILE" --arg target "$TARGET" --arg domain "$DOMAIN" \
    --arg auth_src "$AUTH_SRC" --arg auth_mode "$AUTH_MODE" --arg cfg_proj "$CFG_PROJ_ID" \
    --argjson exp "$EXPIRES_IN" --argjson projects "$PROJECTS" \
    '{profile: $profile, target: $target, domain: $domain, auth_source: $auth_src, auth_mode: $auth_mode,
      token_ok: true, expires_in_sec: $exp,
      configured_project_id: (if $cfg_proj != "" then $cfg_proj else null end),
      projects: $projects}'
)
```

### 2. Discover Secret Keys Only & Diff Against `.env.example` (Zero-Leak)
Set `ENV_SLUG` (or rely on `infisical.default_env`), optional `PROJECT_ID` (defaults to `infisical.project_id` in `config.json` or `.infisical.json` `workspaceId`), optional `SECRET_PATH` (default `/`), and optional `EXAMPLE_FILE` (e.g., `.env.example`). Uses `viewSecretValue=false` **and** strips values in Python as defense in depth.
```bash
(
  set -euo pipefail
  TARGET="${TARGET:-default}"
  CFG_DIR="$HOME/.config/tamntlib-skills/$PROFILE/agent-vault/$TARGET"
  CFG="$CFG_DIR/config.json"
  DOMAIN=$(jq -r '.infisical.domain // empty' "$CFG"); DOMAIN="${DOMAIN%/}"; DOMAIN="${DOMAIN%/api}"
  [ -n "$DOMAIN" ] || { echo "infisical.domain not configured in $CFG" >&2; exit 1; }
  PROJECT_ID="${PROJECT_ID:-$(jq -r '.infisical.project_id // empty' "$CFG")}"
  [ -n "$PROJECT_ID" ] || [ ! -f .infisical.json ] || PROJECT_ID=$(jq -r '.workspaceId // empty' .infisical.json)
  [ -n "$PROJECT_ID" ] || { echo "PROJECT_ID required (env, .infisical.json, or config.json)" >&2; exit 1; }
  ENV_SLUG="${ENV_SLUG:-$(jq -r '.infisical.default_env // empty' "$CFG")}"
  [ -n "$ENV_SLUG" ] || [ ! -f .infisical.json ] || ENV_SLUG=$(jq -r '.defaultEnvironment // empty' .infisical.json)
  [ -n "$ENV_SLUG" ] || { echo "ENV_SLUG required" >&2; exit 1; }
  SECRET_PATH="${SECRET_PATH:-$(jq -r '.infisical.path // "/"' "$CFG")}"
  BW_AUTH_ITEM=$(jq -r '.infisical.bw_auth_item // empty' "$CFG")

  INF_CID=""; INF_CSEC=""; INF_TOKEN=""
  if [ -n "$BW_AUTH_ITEM" ]; then
    ORG_ID=$(jq -r '.organization_id // empty' "$CFG")
    COL_ID=$(jq -r '.collection_id // empty' "$CFG")
    [ -n "$ORG_ID" ] && [ -z "$COL_ID" ] && { echo "Invalid config: collection_id required with organization_id" >&2; exit 1; }
    [ -z "$ORG_ID" ] && [ -n "$COL_ID" ] && { echo "Invalid config: organization_id required with collection_id" >&2; exit 1; }
    APPDATA=$(jq -r --arg d "$CFG_DIR/bw-data" '.bw_appdata_dir // $d' "$CFG"); APPDATA="${APPDATA/#\~/$HOME}"
    SESS=$(jq -r --arg s "$CFG_DIR/session" '.session_file // $s' "$CFG"); SESS="${SESS/#\~/$HOME}"
    run_bw() { if command -v flock >/dev/null 2>&1; then flock "$APPDATA/.bw.lock" "$@"; else "$@"; fi; }
    MATCHES=$(run_bw env BITWARDENCLI_APPDATA_DIR="$APPDATA" BW_SESSION="$(cat "$SESS")" \
      sh -c 'bw sync >/dev/null 2>&1 || true; bw list items ${1:+--collectionid "$1"} --search "$2"' _ "$COL_ID" "$BW_AUTH_ITEM" \
      | jq --arg org "$ORG_ID" --arg col "$COL_ID" --arg q "$BW_AUTH_ITEM" \
        '[.[] | select(.type == 1 and (if $col != "" then (.organizationId == $org and ((.collectionIds // []) | index($col) != null)) else (.organizationId == null) end) and (.name == $q or .id == $q))]')
    [ "$(printf '%s' "$MATCHES" | jq 'length')" -eq 1 ] || { echo "Expected 1 Bitwarden Login matching $BW_AUTH_ITEM" >&2; exit 1; }
    INF_CID=$(printf '%s' "$MATCHES" | jq -r '.[0].login.username // empty')
    INF_CSEC=$(printf '%s' "$MATCHES" | jq -r '.[0].login.password // empty')
    unset MATCHES
    if [ -z "$INF_CID" ] && [ -n "$INF_CSEC" ]; then INF_TOKEN="$INF_CSEC"; INF_CSEC=""; fi
  else
    CRED_FILE=$(jq -r --arg f "$CFG_DIR/infisical.env" '.infisical.credentials_file // $f' "$CFG"); CRED_FILE="${CRED_FILE/#\~/$HOME}"
    [ -f "$CRED_FILE" ] || { echo "Infisical credentials file not found: $CRED_FILE" >&2; exit 1; }
    CREDS=$(python3 -c '
import pathlib, sys
vals = {}
for raw in pathlib.Path(sys.argv[1]).read_text().splitlines():
    s = raw.strip()
    if not s or s.startswith("#") or "=" not in s: continue
    k, v = s.split("=", 1)
    k = k.strip().removeprefix("export ").strip()
    v = v.strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in ("\"", "\x27"): v = v[1:-1]
    vals[k] = v
tok = vals.get("INFISICAL_TOKEN", "")
cid = vals.get("INFISICAL_UNIVERSAL_AUTH_CLIENT_ID", "")
csec = vals.get("INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET", "")
if tok: print("token"); print(tok); print("")
elif cid and csec: print("universal-auth"); print(cid); print(csec)
else: raise SystemExit("Missing Infisical credentials")
' "$CRED_FILE")
    if [ "$(printf '%s\n' "$CREDS" | sed -n '1p')" = "token" ]; then
      INF_TOKEN=$(printf '%s\n' "$CREDS" | sed -n '2p')
    else
      INF_CID=$(printf '%s\n' "$CREDS" | sed -n '2p')
      INF_CSEC=$(printf '%s\n' "$CREDS" | sed -n '3p')
    fi
    unset CREDS
  fi

  if [ -z "$INF_TOKEN" ]; then
    INF_TOKEN=$(INF_CID="$INF_CID" INF_CSEC="$INF_CSEC" jq -cn '{clientId: env.INF_CID, clientSecret: env.INF_CSEC}' \
      | curl -fsS -X POST "$DOMAIN/api/v1/auth/universal-auth/login" -H 'Content-Type: application/json' --data-binary @- \
      | jq -r '.accessToken // empty')
    unset INF_CID INF_CSEC
    [ -n "$INF_TOKEN" ] || { echo "Infisical auth failed" >&2; exit 1; }
  fi

  curl -fsS -G --config <(printf 'header = "Authorization: Bearer %s"\n' "$INF_TOKEN") \
    --data-urlencode "projectId=$PROJECT_ID" \
    --data-urlencode "environment=$ENV_SLUG" \
    --data-urlencode "secretPath=$SECRET_PATH" \
    --data-urlencode "includeImports=true" \
    --data-urlencode "viewSecretValue=false" \
    "$DOMAIN/api/v4/secrets" \
  | python3 -c '
import json, pathlib, re, sys
data = json.load(sys.stdin)
keys, seen = [], set()
for imp in data.get("imports") or []:
    for s in imp.get("secrets") or []:
        k = s.get("secretKey")
        if k and k not in seen: seen.add(k); keys.append(k)
for s in data.get("secrets") or []:
    k = s.get("secretKey")
    if k and k not in seen: seen.add(k); keys.append(k)
res = {
    "project_id": sys.argv[1], "environment": sys.argv[2], "secret_path": sys.argv[3],
    "key_count": len(keys), "keys": keys,
}
ex_file = sys.argv[4] if len(sys.argv) > 4 else ""
if ex_file:
    key_re = re.compile(r"^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=")
    ex_keys, eseen = [], set()
    for raw in pathlib.Path(ex_file).read_text().splitlines():
        s = raw.strip()
        if not s or s.startswith("#"): continue
        m = key_re.match(s)
        if m and m.group(1) not in eseen: eseen.add(m.group(1)); ex_keys.append(m.group(1))
    res["example_file"] = ex_file
    res["missing_from_vault"] = [k for k in ex_keys if k not in seen]
    res["extra_in_vault"] = [k for k in keys if k not in eseen]
print(json.dumps(res, indent=2))
' "$PROJECT_ID" "$ENV_SLUG" "$SECRET_PATH" "${EXAMPLE_FILE:-}"
  unset INF_TOKEN
)
```

### 3. Blind `.env` Injection from Infisical (RAM Subshell or Ephemeral `/dev/shm`)
Fetches secrets with `expandSecretReferences=true&includeImports=true`, merges `imports` first and direct `secrets` second (direct secrets win), and injects blindly without leaving plaintext `.env` in the repo.

Set `ENV_SLUG` (or `default_env`), optional `PROJECT_ID`, optional `SECRET_PATH` (default `/`), and `INJECT_MODE` (`exec` for Mode A child-process env, or `shm` for Mode B ephemeral `/dev/shm/.env`).
```bash
(
  set -euo pipefail
  umask 077
  TARGET="${TARGET:-default}"
  INJECT_MODE="${INJECT_MODE:-exec}"
  CFG_DIR="$HOME/.config/tamntlib-skills/$PROFILE/agent-vault/$TARGET"
  CFG="$CFG_DIR/config.json"
  DOMAIN=$(jq -r '.infisical.domain // empty' "$CFG"); DOMAIN="${DOMAIN%/}"; DOMAIN="${DOMAIN%/api}"
  [ -n "$DOMAIN" ] || { echo "infisical.domain not configured in $CFG" >&2; exit 1; }
  PROJECT_ID="${PROJECT_ID:-$(jq -r '.infisical.project_id // empty' "$CFG")}"
  [ -n "$PROJECT_ID" ] || [ ! -f .infisical.json ] || PROJECT_ID=$(jq -r '.workspaceId // empty' .infisical.json)
  [ -n "$PROJECT_ID" ] || { echo "PROJECT_ID required (env, .infisical.json, or config.json)" >&2; exit 1; }
  ENV_SLUG="${ENV_SLUG:-$(jq -r '.infisical.default_env // empty' "$CFG")}"
  [ -n "$ENV_SLUG" ] || [ ! -f .infisical.json ] || ENV_SLUG=$(jq -r '.defaultEnvironment // empty' .infisical.json)
  [ -n "$ENV_SLUG" ] || { echo "ENV_SLUG required" >&2; exit 1; }
  SECRET_PATH="${SECRET_PATH:-$(jq -r '.infisical.path // "/"' "$CFG")}"
  BW_AUTH_ITEM=$(jq -r '.infisical.bw_auth_item // empty' "$CFG")

  INF_CID=""; INF_CSEC=""; INF_TOKEN=""
  if [ -n "$BW_AUTH_ITEM" ]; then
    ORG_ID=$(jq -r '.organization_id // empty' "$CFG")
    COL_ID=$(jq -r '.collection_id // empty' "$CFG")
    [ -n "$ORG_ID" ] && [ -z "$COL_ID" ] && { echo "Invalid config: collection_id required with organization_id" >&2; exit 1; }
    [ -z "$ORG_ID" ] && [ -n "$COL_ID" ] && { echo "Invalid config: organization_id required with collection_id" >&2; exit 1; }
    APPDATA=$(jq -r --arg d "$CFG_DIR/bw-data" '.bw_appdata_dir // $d' "$CFG"); APPDATA="${APPDATA/#\~/$HOME}"
    SESS=$(jq -r --arg s "$CFG_DIR/session" '.session_file // $s' "$CFG"); SESS="${SESS/#\~/$HOME}"
    run_bw() { if command -v flock >/dev/null 2>&1; then flock "$APPDATA/.bw.lock" "$@"; else "$@"; fi; }
    MATCHES=$(run_bw env BITWARDENCLI_APPDATA_DIR="$APPDATA" BW_SESSION="$(cat "$SESS")" \
      sh -c 'bw sync >/dev/null 2>&1 || true; bw list items ${1:+--collectionid "$1"} --search "$2"' _ "$COL_ID" "$BW_AUTH_ITEM" \
      | jq --arg org "$ORG_ID" --arg col "$COL_ID" --arg q "$BW_AUTH_ITEM" \
        '[.[] | select(.type == 1 and (if $col != "" then (.organizationId == $org and ((.collectionIds // []) | index($col) != null)) else (.organizationId == null) end) and (.name == $q or .id == $q))]')
    [ "$(printf '%s' "$MATCHES" | jq 'length')" -eq 1 ] || { echo "Expected 1 Bitwarden Login matching $BW_AUTH_ITEM" >&2; exit 1; }
    INF_CID=$(printf '%s' "$MATCHES" | jq -r '.[0].login.username // empty')
    INF_CSEC=$(printf '%s' "$MATCHES" | jq -r '.[0].login.password // empty')
    unset MATCHES
    if [ -z "$INF_CID" ] && [ -n "$INF_CSEC" ]; then INF_TOKEN="$INF_CSEC"; INF_CSEC=""; fi
  else
    CRED_FILE=$(jq -r --arg f "$CFG_DIR/infisical.env" '.infisical.credentials_file // $f' "$CFG"); CRED_FILE="${CRED_FILE/#\~/$HOME}"
    [ -f "$CRED_FILE" ] || { echo "Infisical credentials file not found: $CRED_FILE" >&2; exit 1; }
    CREDS=$(python3 -c '
import pathlib, sys
vals = {}
for raw in pathlib.Path(sys.argv[1]).read_text().splitlines():
    s = raw.strip()
    if not s or s.startswith("#") or "=" not in s: continue
    k, v = s.split("=", 1)
    k = k.strip().removeprefix("export ").strip()
    v = v.strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in ("\"", "\x27"): v = v[1:-1]
    vals[k] = v
tok = vals.get("INFISICAL_TOKEN", "")
cid = vals.get("INFISICAL_UNIVERSAL_AUTH_CLIENT_ID", "")
csec = vals.get("INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET", "")
if tok: print("token"); print(tok); print("")
elif cid and csec: print("universal-auth"); print(cid); print(csec)
else: raise SystemExit("Missing Infisical credentials")
' "$CRED_FILE")
    if [ "$(printf '%s\n' "$CREDS" | sed -n '1p')" = "token" ]; then
      INF_TOKEN=$(printf '%s\n' "$CREDS" | sed -n '2p')
    else
      INF_CID=$(printf '%s\n' "$CREDS" | sed -n '2p')
      INF_CSEC=$(printf '%s\n' "$CREDS" | sed -n '3p')
    fi
    unset CREDS
  fi

  if [ -z "$INF_TOKEN" ]; then
    INF_TOKEN=$(INF_CID="$INF_CID" INF_CSEC="$INF_CSEC" jq -cn '{clientId: env.INF_CID, clientSecret: env.INF_CSEC}' \
      | curl -fsS -X POST "$DOMAIN/api/v1/auth/universal-auth/login" -H 'Content-Type: application/json' --data-binary @- \
      | jq -r '.accessToken // empty')
    unset INF_CID INF_CSEC
    [ -n "$INF_TOKEN" ] || { echo "Infisical auth failed" >&2; exit 1; }
  fi

  PAYLOAD=$(curl -fsS -G --config <(printf 'header = "Authorization: Bearer %s"\n' "$INF_TOKEN") \
    --data-urlencode "projectId=$PROJECT_ID" \
    --data-urlencode "environment=$ENV_SLUG" \
    --data-urlencode "secretPath=$SECRET_PATH" \
    --data-urlencode "expandSecretReferences=true" \
    --data-urlencode "includeImports=true" \
    "$DOMAIN/api/v4/secrets")
  unset INF_TOKEN

  if [ "$INJECT_MODE" = "exec" ]; then
    # Mode A: Inject directly into child-process memory (best for Compose ${VAR} interpolation)
    printf '%s' "$PAYLOAD" | python3 -c '
import json, os, sys
data = json.load(sys.stdin)
env = dict(os.environ)
for imp in data.get("imports") or []:
    for s in imp.get("secrets") or []:
        if s.get("secretKey"): env[s["secretKey"]] = str(s.get("secretValue") or "")
for s in data.get("secrets") or []:
    if s.get("secretKey"): env[s["secretKey"]] = str(s.get("secretValue") or "")
os.execvpe(sys.argv[1], sys.argv[1:], env)
' docker compose up -d
  else
    # Mode B: Ephemeral RAM tmpfs .env (for docker compose --env-file / Compose env_file override)
    TMPBASE="/tmp"; [ -d /dev/shm ] && [ -w /dev/shm ] && TMPBASE="/dev/shm"
    TMPDIR=$(mktemp -d "$TMPBASE/agent-vault-env.XXXXXX")
    trap 'rm -rf "$TMPDIR"' EXIT
    printf '%s' "$PAYLOAD" | python3 -c '
import json, pathlib, re, sys
data = json.load(sys.stdin)
merged = {}
for imp in data.get("imports") or []:
    for s in imp.get("secrets") or []:
        if s.get("secretKey"): merged[s["secretKey"]] = str(s.get("secretValue") or "")
for s in data.get("secrets") or []:
    if s.get("secretKey"): merged[s["secretKey"]] = str(s.get("secretValue") or "")
safe_bare = re.compile(r"^[A-Za-z0-9_./:@%+,-]+$")
lines = []
for k, v in merged.items():
    if v == "" or safe_bare.match(v):
        lines.append(f"{k}={v}")
    else:
        esc = v.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n").replace("\r", "\\r").replace("$", "$$")
        lines.append(f"{k}=\"{esc}\"")
pathlib.Path(sys.argv[1]).write_text("\n".join(lines) + "\n")
' "$TMPDIR/.env"
    unset PAYLOAD
    docker compose --env-file "$TMPDIR/.env" up -d
  fi
)
```

*(Note on `docker run --env-file` vs `docker compose --env-file`: `docker run --env-file` does not strip quotes or support multiline values—prefer Mode A or single-line bare `KEY=VALUE` for `docker run`. For repos whose `compose.yaml` hardcodes `env_file: .env`, pass a temporary Compose override `-f compose.yaml -f "$TMPDIR/override.yaml"` pointing `env_file` to `"$TMPDIR/.env"` so no plaintext `.env` is written in the repository.)*

### 4. Batch Create or Update Secrets from Local `.env` (Approval Required)
Before running: inspect key names only (never values), compare against existing keys via Snippet 2, and get explicit human approval naming `{profile}`, `{target}`, `domain`, `PROJECT_ID`, `ENV_SLUG`, `SECRET_PATH`, and exact keys to create or update.

Set `SOURCE_ENV`, `ENV_SLUG`, optional `PROJECT_ID`, optional `SECRET_PATH` (default `/`), and `OP` (`create` -> `POST /api/v4/secrets/batch`, or `update` -> `PATCH /api/v4/secrets/batch`). Parses and validates the entire dotenv file before sending any HTTP mutation.
```bash
(
  set -euo pipefail
  TARGET="${TARGET:-default}"
  OP="${OP:-create}"
  CFG_DIR="$HOME/.config/tamntlib-skills/$PROFILE/agent-vault/$TARGET"
  CFG="$CFG_DIR/config.json"
  DOMAIN=$(jq -r '.infisical.domain // empty' "$CFG"); DOMAIN="${DOMAIN%/}"; DOMAIN="${DOMAIN%/api}"
  [ -n "$DOMAIN" ] || { echo "infisical.domain not configured in $CFG" >&2; exit 1; }
  PROJECT_ID="${PROJECT_ID:-$(jq -r '.infisical.project_id // empty' "$CFG")}"
  [ -n "$PROJECT_ID" ] || [ ! -f .infisical.json ] || PROJECT_ID=$(jq -r '.workspaceId // empty' .infisical.json)
  [ -n "$PROJECT_ID" ] || { echo "PROJECT_ID required (env, .infisical.json, or config.json)" >&2; exit 1; }
  ENV_SLUG="${ENV_SLUG:-$(jq -r '.infisical.default_env // empty' "$CFG")}"
  [ -n "$ENV_SLUG" ] || [ ! -f .infisical.json ] || ENV_SLUG=$(jq -r '.defaultEnvironment // empty' .infisical.json)
  [ -n "$ENV_SLUG" ] || { echo "ENV_SLUG required" >&2; exit 1; }
  SECRET_PATH="${SECRET_PATH:-$(jq -r '.infisical.path // "/"' "$CFG")}"
  [ -f "$SOURCE_ENV" ] || { echo "Source dotenv file not found: $SOURCE_ENV" >&2; exit 1; }
  METHOD="POST"; [ "$OP" = "update" ] && METHOD="PATCH"
  [ "$OP" = "create" ] || [ "$OP" = "update" ] || { echo "OP must be create or update" >&2; exit 1; }
  BW_AUTH_ITEM=$(jq -r '.infisical.bw_auth_item // empty' "$CFG")

  INF_CID=""; INF_CSEC=""; INF_TOKEN=""
  if [ -n "$BW_AUTH_ITEM" ]; then
    ORG_ID=$(jq -r '.organization_id // empty' "$CFG")
    COL_ID=$(jq -r '.collection_id // empty' "$CFG")
    [ -n "$ORG_ID" ] && [ -z "$COL_ID" ] && { echo "Invalid config: collection_id required with organization_id" >&2; exit 1; }
    [ -z "$ORG_ID" ] && [ -n "$COL_ID" ] && { echo "Invalid config: organization_id required with collection_id" >&2; exit 1; }
    APPDATA=$(jq -r --arg d "$CFG_DIR/bw-data" '.bw_appdata_dir // $d' "$CFG"); APPDATA="${APPDATA/#\~/$HOME}"
    SESS=$(jq -r --arg s "$CFG_DIR/session" '.session_file // $s' "$CFG"); SESS="${SESS/#\~/$HOME}"
    run_bw() { if command -v flock >/dev/null 2>&1; then flock "$APPDATA/.bw.lock" "$@"; else "$@"; fi; }
    MATCHES=$(run_bw env BITWARDENCLI_APPDATA_DIR="$APPDATA" BW_SESSION="$(cat "$SESS")" \
      sh -c 'bw sync >/dev/null 2>&1 || true; bw list items ${1:+--collectionid "$1"} --search "$2"' _ "$COL_ID" "$BW_AUTH_ITEM" \
      | jq --arg org "$ORG_ID" --arg col "$COL_ID" --arg q "$BW_AUTH_ITEM" \
        '[.[] | select(.type == 1 and (if $col != "" then (.organizationId == $org and ((.collectionIds // []) | index($col) != null)) else (.organizationId == null) end) and (.name == $q or .id == $q))]')
    [ "$(printf '%s' "$MATCHES" | jq 'length')" -eq 1 ] || { echo "Expected 1 Bitwarden Login matching $BW_AUTH_ITEM" >&2; exit 1; }
    INF_CID=$(printf '%s' "$MATCHES" | jq -r '.[0].login.username // empty')
    INF_CSEC=$(printf '%s' "$MATCHES" | jq -r '.[0].login.password // empty')
    unset MATCHES
    if [ -z "$INF_CID" ] && [ -n "$INF_CSEC" ]; then INF_TOKEN="$INF_CSEC"; INF_CSEC=""; fi
  else
    CRED_FILE=$(jq -r --arg f "$CFG_DIR/infisical.env" '.infisical.credentials_file // $f' "$CFG"); CRED_FILE="${CRED_FILE/#\~/$HOME}"
    [ -f "$CRED_FILE" ] || { echo "Infisical credentials file not found: $CRED_FILE" >&2; exit 1; }
    CREDS=$(python3 -c '
import pathlib, sys
vals = {}
for raw in pathlib.Path(sys.argv[1]).read_text().splitlines():
    s = raw.strip()
    if not s or s.startswith("#") or "=" not in s: continue
    k, v = s.split("=", 1)
    k = k.strip().removeprefix("export ").strip()
    v = v.strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in ("\"", "\x27"): v = v[1:-1]
    vals[k] = v
tok = vals.get("INFISICAL_TOKEN", "")
cid = vals.get("INFISICAL_UNIVERSAL_AUTH_CLIENT_ID", "")
csec = vals.get("INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET", "")
if tok: print("token"); print(tok); print("")
elif cid and csec: print("universal-auth"); print(cid); print(csec)
else: raise SystemExit("Missing Infisical credentials")
' "$CRED_FILE")
    if [ "$(printf '%s\n' "$CREDS" | sed -n '1p')" = "token" ]; then
      INF_TOKEN=$(printf '%s\n' "$CREDS" | sed -n '2p')
    else
      INF_CID=$(printf '%s\n' "$CREDS" | sed -n '2p')
      INF_CSEC=$(printf '%s\n' "$CREDS" | sed -n '3p')
    fi
    unset CREDS
  fi

  if [ -z "$INF_TOKEN" ]; then
    INF_TOKEN=$(INF_CID="$INF_CID" INF_CSEC="$INF_CSEC" jq -cn '{clientId: env.INF_CID, clientSecret: env.INF_CSEC}' \
      | curl -fsS -X POST "$DOMAIN/api/v1/auth/universal-auth/login" -H 'Content-Type: application/json' --data-binary @- \
      | jq -r '.accessToken // empty')
    unset INF_CID INF_CSEC
    [ -n "$INF_TOKEN" ] || { echo "Infisical auth failed" >&2; exit 1; }
  fi

  BODY=$(python3 -c '
import json, pathlib, re, sys
key_re = re.compile(r"^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$")
esc_map = {"n": "\n", "r": "\r", "t": "\t", "\"": "\"", "\\": "\\"}
secrets, seen = [], set()
for raw in pathlib.Path(sys.argv[1]).read_text().splitlines():
    s = raw.strip()
    if not s or s.startswith("#"): continue
    m = key_re.match(s)
    if not m: raise SystemExit("Unsupported/malformed dotenv line")
    k, v = m.group(1), m.group(2).strip()
    if k in seen: raise SystemExit(f"Duplicate key in dotenv: {k}")
    seen.add(k)
    if len(v) >= 2 and v[0] == v[-1] and v[0] in ("\"", "\x27"):
        q = v[0]; v = v[1:-1]
        if q == "\"":
            v = re.sub(r"\\([nrt\"\\])", lambda m: esc_map[m.group(1)], v)
    secrets.append({"secretKey": k, "secretValue": v})
if not secrets: raise SystemExit("No secrets parsed from source dotenv")
print(json.dumps({"projectId": sys.argv[2], "environment": sys.argv[3], "secretPath": sys.argv[4], "secrets": secrets}))
' "$SOURCE_ENV" "$PROJECT_ID" "$ENV_SLUG" "$SECRET_PATH")

  printf '%s' "$BODY" \
  | curl -fsS -X "$METHOD" --config <(printf 'header = "Authorization: Bearer %s"\n' "$INF_TOKEN") \
      -H 'Content-Type: application/json' --data-binary @- \
      "$DOMAIN/api/v4/secrets/batch" \
  | jq '{updated_count: ((.secrets // []) | length), keys: [(.secrets // [])[] | .secretKey]}'
  unset BODY INF_TOKEN
)
```

## User OAuth / SSO Fallback (`infisical` CLI)

Use this **only** when your Infisical account has regular member/viewer access to a few projects and you cannot obtain a Project-scoped Machine Identity or pre-issued token. Obtain explicit user approval before installing `infisical` CLI on the host.

- **How Infisical OAuth/SSO login works:** `infisical login --domain "$DOMAIN"` starts a **localhost browser callback** (there is no device-code `--device --no-browser` mode).
  - *Desktop (macOS/Linux GUI):* run `infisical login --domain "$DOMAIN"` directly in a private terminal.
  - *Headless Linux over SSH:* either use `infisical login --domain "$DOMAIN" -i` (interactive terminal email/password prompt when password login is enabled), or forward the CLI callback port over SSH (`ssh -L <port>:localhost:<port> ...`) to complete OAuth/SSO in your local browser.
- **Profile & headless isolation:**
  - Isolate CLI state inside `{config_dir}` using `XDG_CONFIG_HOME="$CFG_DIR"` and `INFISICAL_PROFILE="${PROFILE}--${TARGET}"`; on headless Linux without a desktop keyring, run `infisical vault set file` first.
  - Never print raw secret values (`infisical export` or `infisical secrets` directly to stdout)—pipe key-only discovery through `jq -r '.[].secretKey'` and run workloads via `infisical run --domain "$DOMAIN" --projectId "$PROJECT_ID" --env "$ENV_SLUG" --path "$SECRET_PATH" -- <cmd>` (or render into `/dev/shm` `0600` + `trap EXIT` when a `compose.yaml` requires `--env-file`).
- **Security boundary:** User OAuth/SSO inherits your full human account permissions across every project you belong to—always verify `projectId`/`env` before reading and require explicit approval before any mutation.

## Pitfalls

- **`/api` suffix in `domain`:** Always store the base origin (`https://vault.example.com`) without `/api`; snippets append `/api/v1/...` and `/api/v4/...`.
- **Legacy self-hosted Infisical servers:** Modern Infisical uses `/api/v4/secrets` and `/api/v4/secrets/batch` with `projectId`. If an older server returns `404` on `/api/v4/secrets`, use `/api/v3/secrets/raw` with `workspaceId` instead and verify `viewSecretValue=false` support live.
- **No secret-value fallback on `403`:** A `403` from Infisical means the identity/token lacks permission for that project, environment, or path—treat it as a scope blocker, never as an empty secret set.
- **Never leak tokens via `curl` argv:** Always pass `Authorization: Bearer` via `--config <(...)` (or stdin) rather than `-H "Authorization: Bearer $INF_TOKEN"`, and never run `curl -v` or `set -x`.
- **Token TTL:** Universal Auth returns a short-lived `accessToken` per subshell; do not persist `accessToken` to disk.
