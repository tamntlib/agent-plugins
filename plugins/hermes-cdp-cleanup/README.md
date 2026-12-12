# hermes-cdp-cleanup

Standalone Hermes Agent plugin that stops per-task `browser_exec` CDP supervisors after each turn while preserving headed local browser windows.

## Why

Upstream [NousResearch/hermes-agent#154330](https://github.com/NousResearch/hermes-agent/pull/154330) fixes a leaked CDP WebSocket supervisor per turn when `browser_exec` connects via an external `browser.cdp_url` (or cloud provider). Until that PR is merged upstream, this plugin provides the same cleanup without maintaining a core fork, using only published Hermes plugin APIs (`hermes_cli.config` and `tools.browser_supervisor`).

## Behavior

- Registers `post_llm_call`, `on_session_end`, `subagent_stop`, and `agent_loop_stopped`.
- Fast-paths with a single `SUPERVISOR_REGISTRY.get(task_id)` check so non-browser turns incur zero config I/O.
- Stops the task's `browser_exec` CDP supervisor unless the active profile is configured for a local headed browser (`browser.headed: true`, no `browser.cdp_url`, and local/unset `browser.cloud_provider`).
- Requires `plugins.isolation: in_process` (Hermes's default) because it stops supervisors in the agent's in-process `SUPERVISOR_REGISTRY`.
- Safe to remove once `NousResearch/hermes-agent#154330` is included in your installed Hermes release.

## Installation

### From GitHub

```bash
hermes plugins install https://github.com/tamntlib/agent-plugins#plugins/hermes-cdp-cleanup --enable
```

### Local development link (per profile)

```bash
# Default profile
ln -s /path/to/agent-plugins/plugins/hermes-cdp-cleanup ~/.hermes/plugins/hermes-cdp-cleanup
hermes plugins enable hermes-cdp-cleanup
hermes plugins doctor hermes-cdp-cleanup

# Named profile (e.g. work)
ln -s /path/to/agent-plugins/plugins/hermes-cdp-cleanup ~/.hermes/profiles/<profile>/plugins/hermes-cdp-cleanup
hermes -p <profile> plugins enable hermes-cdp-cleanup
hermes -p <profile> plugins doctor hermes-cdp-cleanup
```

Restart `hermes-gateway` after enabling if running the gateway daemon.

## License

Apache-2.0 — see `../../LICENSE`.
