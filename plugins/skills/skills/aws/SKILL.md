---
name: aws
license: Apache-2.0
description: Use for AWS CLI auth/SSO, profile setup or selection, and resource operations.
version: 0.2.0
author: tamntlib
platforms:
- linux
- macos
- windows
tags:
- AWS
- Cloud
- Profiles
- Inventory
related_skills: []
---

# AWS Profile and Resource Selection

Resolve repository context, environment, profile-isolated `{config_dir}`, AWS identity, and region before reading or modifying cloud resources with AWS CLI v2.

## When to Use
- Listing or inspecting AWS resources in a target account and region (e.g., EC2 instances, S3 buckets, IAM roles).
- Selecting or verifying a profile- and target-isolated AWS configuration and caller identity before AWS CLI operations.
- Setting up a target-specific AWS configuration under `~/.config/tamntlib-skills/{profile}/aws/{target}/` without altering host defaults.

## Prerequisites
- Run `aws --version` to reuse an existing AWS CLI v2 installation. If missing, consult https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html and obtain approval before installing host dependencies.
- Confirm the target account's approved auth method from the user or verified project docs (IAM Identity Center / SSO, existing role or credential provider, ambient workload identity, or IAM user access keys). Another project's SSO config does not establish the auth method for this account.

## Profile & Environment
- **Config dir:** Resolve `{profile}` in order: explicit task profile -> `AGENT_PROFILE` -> active session/workspace profile context, then resolve `{target}` (`default` for the optional profile default, or `{name}` for a project/environment target such as `<project>` or `<project>--<env>`) and use `{config_dir}` = `~/.config/tamntlib-skills/{profile}/aws/{target}` (Windows: `%USERPROFILE%\.config\tamntlib-skills\{profile}\aws\{target}`).
  - **Target resolution:** explicit task target -> repo local context (`AGENTS.override.md`) -> unique exact match against `{profile}/aws/{name}/` -> `default/` when configured and non-conflicting with repo metadata. If an explicit or declared `{target}` override is missing or invalid, fail closed—never fall back to `default/`.
  - **Active profile present:** Use `{config_dir}` and fail closed if missing/invalid—never fall back to `default` profile, another profile, or host `~/.aws/`.
  - **No profile active (`default`):** Use `~/.config/tamntlib-skills/default/aws/{target}` if present; only when `{target}` is `default` and that directory does not exist, fall back to host default `~/.aws/` (or verified ambient workload identity such as EC2 IMDS, ECS task roles, or IRSA).
- **Target layout & invocation:** Each `{config_dir}` holds a single self-contained target (`config` with `[default]` plus any `[sso-session ...]` block, and optional `credentials` with `[default]`), so `--profile` is omitted when binding `AWS_CONFIG_FILE="$CONFIG_DIR/config"` and `AWS_SHARED_CREDENTIALS_FILE="$CONFIG_DIR/credentials"`. Always unset ambient `AWS_PROFILE`, `AWS_DEFAULT_PROFILE`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `AWS_CREDENTIAL_EXPIRATION`, `AWS_CONFIG_FILE`, `AWS_SHARED_CREDENTIALS_FILE`, and unexpected `AWS_ENDPOINT_URL*` first.
- **SSO cache boundary:** AWS CLI v2 hardcodes SSO token cache reads/writes to `~/.aws/sso/cache` (and CLI role cache to `~/.aws/cli/cache`) via `HOME`. Do not override `HOME` as a workaround; keep `config` and `credentials` strictly isolated in `{config_dir}` (`0700` dirs, `0600` files, or owner-only Windows ACLs).

## Security and Scope
- Read-only is the default. Account creation, IAM grants, resource mutations, SSM commands, uploads, and deletions require explicit task authorization; local target creation never authorizes cloud mutations.
- Never collect, type, log, print, or store passwords, access keys, session tokens, MFA/OTP codes, OAuth authorization codes, `device_code` values, or credential-file contents in chat, CLI arguments, repo files, or reports.
- Reuse existing authorized access; do not create IAM access keys, copy credentials between profiles/targets, or reuse CI/CD credentials for read-only work.
- Inspect local config only via the allowlisted non-secret `aws configure get` keys below—never read `credentials`, dump env vars, run `aws configure list` (may expose partial keys), or enable debug logging.
- Keep TLS verification enabled and never substitute local emulator output for live AWS evidence.

## How to Run

After selecting `{profile}` and `{target}` and verifying caller identity via STS, invoke AWS CLI v2 with the scoped `{config_dir}` files, `--region`, `--no-cli-pager`, and `--output json`:

```bash
env -u AWS_PROFILE -u AWS_DEFAULT_PROFILE -u AWS_ACCESS_KEY_ID \
  -u AWS_SECRET_ACCESS_KEY -u AWS_SESSION_TOKEN -u AWS_CREDENTIAL_EXPIRATION \
  AWS_CONFIG_FILE="$CONFIG_DIR/config" \
  AWS_SHARED_CREDENTIALS_FILE="$CONFIG_DIR/credentials" \
  aws --region "$REGION" --no-cli-pager <service> <operation> --output json
```

- Pass `--region` explicitly on every operation (do not rely silently on a default region).
- Never silently create or modify `default/`, and never fall back to `default/` on auth or target mismatch.
- Read-only use of `{profile}/aws/default/` (when explicitly configured by the user and non-conflicting with repo metadata) or host/ambient workload identity (only when no profile is active and `default/aws/default/` is absent) is permitted after verifying identity via `sts get-caller-identity`.

## Quick Reference
```bash
aws --version
ls -1 "$HOME/.config/tamntlib-skills/$PROFILE/aws"
# With AWS_ENV="env -u AWS_PROFILE -u AWS_DEFAULT_PROFILE -u AWS_ACCESS_KEY_ID -u AWS_SECRET_ACCESS_KEY -u AWS_SESSION_TOKEN -u AWS_CREDENTIAL_EXPIRATION AWS_CONFIG_FILE=$CONFIG_DIR/config AWS_SHARED_CREDENTIALS_FILE=$CONFIG_DIR/credentials"
$AWS_ENV aws configure get region
$AWS_ENV aws configure get sso_account_id
$AWS_ENV aws configure get sso_role_name
$AWS_ENV aws configure get sso_session
$AWS_ENV aws configure get sso_start_url
$AWS_ENV aws configure get sso_region
$AWS_ENV aws configure get role_arn
$AWS_ENV aws configure get source_profile
$AWS_ENV aws configure get credential_process
$AWS_ENV aws configure get endpoint_url
$AWS_ENV aws configure get services
$AWS_ENV aws --region "$REGION" --no-cli-pager sts get-caller-identity --output json
```

## Procedure
1. **Discover context.** Inspect relevant non-secret repository documentation (`README`, `AGENTS.override.md`), run `aws --version`, and list target directories under `~/.config/tamntlib-skills/{profile}/aws/` (local read-only).
2. **Separate scope dimensions.** Keep `{profile}`, `{target}`, repository, deployment environment, expected AWS account ID, expected role/principal, and resource region distinct. Resolve missing values from verified docs or batch focused questions for the user.
3. **Inspect candidate metadata safely.** Query only the allowlisted `aws configure get` keys above against `$CONFIG_DIR/config`; missing optional keys are not auth failures, and `configure get` reads config files only (not runtime env overrides).
4. **Select or create a target.**
   - Prefer an existing matching `{target}` directory and preserve its exact name (`<project>` or `<project>--<env>`).
   - Verify account/role/region metadata before use; do not parse target names to infer environment or IAM boundaries.
   - Check the existing target list for collisions before creating a new target; never overwrite an existing target, invent suffixes silently, or auto-create `default/` for a project.
   - For a new target, follow `<project>[--<env>]` (`^[a-z][a-z0-9-]*$`, `--` before env, no underscores) or ask the user for an explicit name, confirming target account, role/provider, region, and auth method before creation.
5. **Set up only the confirmed auth method inside `{config_dir}` (`0700` dir, `0600` files).**
   - *Existing role or credential provider:* follow its approved workflow inside `$CONFIG_DIR/config` (temporary session credentials require the provider's setup, not the static key wizard).
   - *Approved IAM user access keys:* have the user run `AWS_CONFIG_FILE="$CONFIG_DIR/config" AWS_SHARED_CREDENTIALS_FILE="$CONFIG_DIR/credentials" aws configure` locally in a private, unrecorded terminal as the executing OS user, setting region and `json` output, then share only the non-secret target name and scope.
   - *Confirmed IAM Identity Center (SSO):*
     - Consult https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html if needed, then run `AWS_CONFIG_FILE="$CONFIG_DIR/config" AWS_SHARED_CREDENTIALS_FILE="$CONFIG_DIR/credentials" aws configure sso --profile default --use-device-code --no-browser` in an interactive PTY/background shell, entering known session name, start URL, SSO region, and registration scope directly.
     - Share the CLI-generated verification URL and temporary device **user code** together so the user can approve on AWS (narrowly permitted for user-requested login; do not persist the user code). After approval, complete account/role, client region, and output prompts from verified scope (ask only if ambiguous); if a raw-terminal menu ignores `\n`, send `\r` for Enter and verify the selection.
     - For expired SSO sessions, run `AWS_CONFIG_FILE="$CONFIG_DIR/config" AWS_SHARED_CREDENTIALS_FILE="$CONFIG_DIR/credentials" aws sso login --use-device-code --no-browser` with the same handoff (if expired, initiate a fresh login), and read back allowlisted target metadata afterward.
6. **Verify effective identity.** Run `sts get-caller-identity` with the selected `{config_dir}` and region. Compare `Account` and `Arn` against expectations (STS assumed-role session ARNs need semantic role comparison, not literal equality with an IAM role ARN). If expected identity was unknown, confirm it with the user before reading resources. Stop on mismatch or auth failure; never fall back to `default/`.
7. **Read scoped resources.** Run the authorized AWS CLI read with automatic pagination enabled (never use `--no-paginate` or `--max-items` and claim completeness). Parse JSON with Python or `jq` (e.g., flattening `Reservations[].Instances[]` for EC2), deduplicating by region and resource ID and computing counts programmatically. Persist batches to a task-local JSON file for multi-region queries.
8. **Report actual coverage.** Show `{profile}`, `{target}` (noting explicitly if `default/` was used), account, region(s), resource IDs, requested attributes/tags (never invent absent values), and any per-region errors. Label unfiltered reads as the full selected account/region; for environment-specific subsets, establish verified tag keys/values or exact resource IDs first. For all-region queries, confirm the enabled/authorized region set and record every success/failure before claiming totals.

## Pitfalls
- **Metadata != effective identity:** Role chains, credential providers, and env overrides can change effective credentials; STS verification is mandatory. If overrides are suspected, check variable names/presence and allowlisted metadata only—never print secrets, silently unset unrelated host env vars globally, or run unfamiliar credential providers.
- **Endpoint overrides:** Unexpected `AWS_ENDPOINT_URL*` or profile endpoints can divert traffic from AWS; resolve them before treating output as live AWS evidence.
- **STS != permissions:** `sts get-caller-identity` identifies the caller only. Treat `AccessDenied` as a blocker, never an empty inventory.
- **Regionality & SSO region:** Most resources (including EC2) are regional, and the SSO region often differs from the workload region; do not conflate them.
- **Shared SSO token cache:** Because AWS CLI v2 caches SSO tokens in `~/.aws/sso/cache` keyed by session/start URL, targets sharing an `[sso-session]` reuse that login without re-prompting, while each target's `{config_dir}/config` remains isolated.
- **Eventual consistency:** Recently changed or terminated resources (e.g., terminated EC2 instances) can remain visible briefly; preserve returned states and verify mutations with bounded retries.
- **Shared accounts:** One AWS account can host multiple environments; neither account ID, `Name` tag, nor target name alone proves isolation.
- **Mutations:** Never suppress failures or blindly retry uncertain writes; after authorized changes, read back the exact target and verify health.

## Verification
For target creation or SSO login alone, verify allowlisted target metadata and a matching `sts get-caller-identity` result—do not run unrelated resource inventories. When resource access is requested, verify the scoped read using the same `{config_dir}` and region with complete pagination. A genuine empty result set (e.g., empty `Reservations` for EC2) is a valid empty inventory; a failed command, `AccessDenied`, or a locally created target is not. Distinguish local/static checks from live AWS calls.
