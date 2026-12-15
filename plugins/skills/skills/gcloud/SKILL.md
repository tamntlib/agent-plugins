---
name: gcloud
license: Apache-2.0
description: Use for GCP CLI configs/auth, project and resource operations, Cloud Monitoring, and Cloud Billing.
version: 0.2.0
author: tamntlib
platforms:
- linux
- macos
- windows
tags:
- GCP
- Cloud
- Configuration
- Inventory
related_skills: []
---

# Google Cloud CLI (`gcloud`)

Safely select or prepare a profile- and target-isolated `gcloud` CLI directory (`CLOUDSDK_CONFIG`), resolve the target GCP project (and deployment environment when applicable), and run live project/resource operations, Cloud Monitoring queries, or Cloud Billing lookups. Reads are the default—this workflow does not deploy infrastructure, change IAM, or configure Application Default Credentials (ADC) unless explicitly authorized; it requires the Google Cloud CLI and an authorized identity.

## When to Use
- “List instances on GCP.”
- “Use this project and staging environment.”
- “Create a target gcloud configuration without changing other projects or host defaults.”
- Read or operate on GCP projects/resources, Cloud Monitoring metrics, or Cloud Billing SKUs with explicit `{profile}`, `{target}`, project, and account scope.

## Prerequisites
- Run `gcloud version` to verify the CLI; reuse existing installations.
- If missing, consult https://cloud.google.com/sdk/docs/install and agree on an installation method before adding host dependencies.
- Reuse existing authorized credentials inside `{config_dir}`. Never inspect credential files, print tokens, or automatically create service-account keys.
- Update package-managed installations through their package manager, not `gcloud components update`.

## Profile & Environment
- **Config dir:** Resolve `{profile}` in order: explicit task profile -> `AGENT_PROFILE` -> active session/workspace profile context, then resolve `{target}` (`default` for the optional profile default, or `{name}` for a project/environment target such as `<project>` or `<project>--<env>`) and use `{config_dir}` = `~/.config/tamntlib-skills/{profile}/gcloud/{target}` (Windows: `%USERPROFILE%\.config\tamntlib-skills\{profile}\gcloud\{target}`).
  - **Target resolution:** explicit task target -> repo local context (`AGENTS.override.md`) -> unique exact match against `{profile}/gcloud/{name}/` -> `default/` when configured (both `core/project` and `core/account` set) and non-conflicting with repo metadata. If an explicit or declared `{target}` override is missing or invalid, fail closed—never fall back to `default/`.
  - **Active profile present:** Use `{config_dir}` and fail closed if missing/invalid—never fall back to `default` profile, another profile, or host `~/.config/gcloud/` (`%APPDATA%\gcloud` on Windows).
  - **No profile active (`default`):** Use `~/.config/tamntlib-skills/default/gcloud/{target}` if present; only when `{target}` is `default` and that directory does not exist, fall back to the host default `gcloud` config dir.
- **Target isolation & invocation:** Each `{config_dir}` is an independent `CLOUDSDK_CONFIG` directory containing its own credentials and `default` configuration (`0700` dir, `0600` credential/token DBs, or owner-only Windows ACLs), so `--configuration` is omitted when binding `CLOUDSDK_CONFIG="$CONFIG_DIR"`. Always unset ambient `CLOUDSDK_CONFIG`, `CLOUDSDK_ACTIVE_CONFIG_NAME`, `CLOUDSDK_CORE_PROJECT`, `CLOUDSDK_CORE_ACCOUNT`, and `CLOUDSDK_AUTH_IMPERSONATE_SERVICE_ACCOUNT` before invoking `gcloud`.

## How to Run
Run resource commands only after completing the selection procedure, binding `CLOUDSDK_CONFIG="$CONFIG_DIR"` and passing `--project` explicitly:

```bash
env -u CLOUDSDK_CONFIG -u CLOUDSDK_ACTIVE_CONFIG_NAME -u CLOUDSDK_CORE_PROJECT \
  -u CLOUDSDK_CORE_ACCOUNT -u CLOUDSDK_AUTH_IMPERSONATE_SERVICE_ACCOUNT \
  CLOUDSDK_CONFIG="$CONFIG_DIR" \
  gcloud projects describe "$PROJECT_ID" --format='json(projectId,name,lifecycleState)'
```

Use the task-appropriate service command (for example, `compute instances list`, `run services list`, `storage ls`, or `logging read` below) rather than assuming every project enables the Compute Engine API. Never silently create or mutate `default/`, globally activate configurations, or rely on an unverified host default; read-only use of `{profile}/gcloud/default/` is acceptable only when explicitly configured by the user (non-empty `core/project` and `core/account`), non-conflicting with repo metadata, and verified live.

## Quick Reference
```bash
gcloud version
ls -1 "$HOME/.config/tamntlib-skills/$PROFILE/gcloud"
# With GCLOUD_ENV="env -u CLOUDSDK_CONFIG -u CLOUDSDK_ACTIVE_CONFIG_NAME -u CLOUDSDK_CORE_PROJECT -u CLOUDSDK_CORE_ACCOUNT -u CLOUDSDK_AUTH_IMPERSONATE_SERVICE_ACCOUNT CLOUDSDK_CONFIG=$CONFIG_DIR"
$GCLOUD_ENV gcloud config list --format='yaml(core.project,core.account,auth.impersonate_service_account)'
$GCLOUD_ENV gcloud auth list --format='json(account,status)'
$GCLOUD_ENV gcloud projects list --format='json(projectId,name,lifecycleState)'
$GCLOUD_ENV gcloud config set core/project "$PROJECT_ID"
$GCLOUD_ENV gcloud config set core/account "$ACCOUNT"
$GCLOUD_ENV gcloud projects describe "$PROJECT_ID" --format='json(projectId,name,lifecycleState)'
$GCLOUD_ENV gcloud compute instances list --project="$PROJECT_ID" --format='json(name,zone,machineType,status,labels)'
$GCLOUD_ENV gcloud run services list --project="$PROJECT_ID" --region="$REGION" --format=json
$GCLOUD_ENV gcloud storage ls "gs://$BUCKET/$PREFIX"
$GCLOUD_ENV gcloud logging read "$FILTER" --project="$PROJECT_ID" --limit=50 --format='table(timestamp,severity,resource.type)'
```

## Procedure
1. **Discover local context.** Check the workspace name and relevant non-secret project documentation (`README`, `AGENTS.override.md`), and list target directories under `~/.config/tamntlib-skills/{profile}/gcloud/`. Do not read `.env` or credential files. Missing target dirs do not prove an environment is absent.
2. **Keep scope dimensions separate:** `{profile}`, `{target}`, workspace/project name, GCP project ID (`core/project`), and—when applicable—deployment environment. A project ID supplied in reply to “which project?” does not also select an environment; never derive environment solely from the project ID.
3. **Resolve the project.** If the mapping is unknown, inspect an existing verified target directory with `$GCLOUD_ENV gcloud config list` and use it only for read-only `projects list` discovery. Sort and present display names and exact IDs so the user can choose; do not omit candidates whose names look unrelated to the repo. Discovery access does not automatically select that target for operations.
4. **Resolve the environment (when environment-scoped).** Required only when targeting environment-scoped workloads or resources (pure project-level queries such as Cloud Billing Catalog, project-wide Cloud Monitoring, or project metadata/IAM inspection do not require an environment label). When needed, use explicit user context or verified project docs/targets, normalizing only generic aliases (`dev`/`development`, `staging`/`stage`, `prod`/`production`). If ambiguous, ask (batching independent missing questions); never infer environment solely from a target name or `core/project`.
5. **Select an existing target or validate a new name.**
   - Reuse an existing verified target directory whenever possible: inspect `gcloud config list` and `gcloud auth list` to confirm account, impersonation, and project.
   - When creating a new target directory, validate the proposed `{target}` name against `^[a-z][a-z0-9-]*$` (lowercase ASCII letters, digits, and hyphens; `--` before env; must start with a letter; no underscores; never auto-create `default/` for a project).
   - Check existing targets for name collisions before creation; never overwrite a mismatched target or silently alter an explicit name.
6. **Obtain creation approval if absent.** State the missing target and propose its exact `{target}` name, GCP project ID, and account. Ask once for permission to create it and run the requested read; do not treat an environment answer alone as creation approval.
7. **Create and authenticate inside `{config_dir}`.** After approval, `mkdir -p "$CONFIG_DIR" && chmod 700 "$CONFIG_DIR"`, run `CLOUDSDK_CONFIG="$CONFIG_DIR" gcloud auth login --no-launch-browser` (or approved account login) when credentials are not yet present in that target dir, then set `core/project` and `core/account` inside `$CONFIG_DIR`, stopping on any failure.
8. **Read back the configuration.** Run `$GCLOUD_ENV gcloud config list` and `$GCLOUD_ENV gcloud auth list` and confirm exact project, account, and any impersonation setting. Stop on mismatches; never fall back silently to `default/`, host `~/.config/gcloud/`, inherited `CLOUDSDK_*`, or project-local environment files.
9. **Read live resources.** Run `projects describe` or the task-scoped read command with explicit `--project="$PROJECT_ID"` and verify exit status. Parse JSON output and compute any declared counts programmatically. A failed API call is not an empty inventory; permission or disabled-API errors do not authorize enabling APIs or granting roles.
10. **Report the actual scope.** Present `{profile}`, `{target}` (noting explicitly if `default/` was used), queried resource fields, any configuration changes, and blockers. A target directory name does not filter project-wide resources: explicitly label unfiltered responses as project-wide, and verify label or name filters before claiming environment isolation.

## Pitfalls
- Repo folder, GCP project ID, and environment can all differ; verify their mapping in the current workspace rather than assuming they match.
- `gcloud auth login` authenticates the CLI inside `CLOUDSDK_CONFIG`; ADC (`GOOGLE_APPLICATION_CREDENTIALS` / `application-default login`) serves applications separately. Configure ADC only when explicitly requested.
- CLI success does not prove application authentication works; investigate runtime identity separately.
- Never print full environment or configuration dumps, authorization codes, or partial secrets. Avoid `set -x` and `--log-http` in sensitive flows.
- Reads are the default. Deployments, uploads, IAM/billing/API changes, and deletions require explicit scope. Do not use `--quiet` to bypass unapproved decisions.
- Storage scope is the bucket and prefix, not merely `--project`; uploads can trigger pipelines. Bound log queries by resource, time, and count to avoid unnecessary personal data.
- Check exit codes, do not hide errors with `|| true`, and never retry an uncertain mutation without inspecting the target first.
- After external mutations, read back the exact target and check asynchronous operation or health status before claiming success.

## Monitoring & Billing Pitfalls
- **Metric descriptor paths:** Query Cloud Monitoring descriptors with the full metric-type path under `/metricDescriptors/` without percent-encoding its `/` path separators. Keep GAUGE samples, DELTA intervals, and DISTRIBUTION aggregations distinct, and preserve actual time windows and pagination.
- **Regional pricing verification:** Verify regional pricing via paginated Cloud Billing Catalog SKUs for the exact service, region, edition, and usage type; static pricing-page HTML can remain on the default region even when a region query parameter is supplied.
- **Provisioned vs. guest disk usage:** A disk's provisioned `sizeGb` or `READY` state does not report remaining filesystem capacity. Measure guest space via authorized guest commands (`df`) or Ops Agent telemetry (`agent.googleapis.com/disk/bytes_used` filtered to the exact `gce_instance` ID and `device`/`state` labels), reporting sample freshness rather than equating telemetry with direct guest reads.

## Verification
After configuration readback matches the intended project and account under `CLOUDSDK_CONFIG="$CONFIG_DIR"`, verify live access with `$GCLOUD_ENV gcloud projects describe "$PROJECT_ID"` or the task-scoped read command (do not mandate `compute instances list`, which fails on projects without the Compute Engine API enabled). A successful exit status and parsed response prove live API access; local configuration creation alone does not.
