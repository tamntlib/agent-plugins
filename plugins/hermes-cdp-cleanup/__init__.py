"""Stop per-task browser_exec CDP supervisors after each turn.

Standalone workaround for NousResearch/hermes-agent#154330 using only published
Hermes plugin surfaces (``hermes_cli.config`` and ``tools.browser_supervisor``).
"""

from __future__ import annotations

import logging
from typing import Any

logger = logging.getLogger(__name__)

_LOCAL_CLOUD_PROVIDERS = frozenset({"", "local", "none"})
_TRUTHY_STRINGS = frozenset({"1", "true", "yes", "on"})


def _is_truthy(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        return value.strip().lower() in _TRUTHY_STRINGS
    return False


def _is_headed_local_browser() -> bool:
    """True only when this profile runs a local headed browser without external CDP or cloud."""
    try:
        from hermes_cli.config import load_config_readonly

        cfg = load_config_readonly()
    except Exception:
        logger.debug("hermes-cdp-cleanup: failed to read profile config", exc_info=True)
        return False

    browser = cfg.get("browser") if isinstance(cfg, dict) else None
    if not isinstance(browser, dict):
        return False
    if not _is_truthy(browser.get("headed")):
        return False
    if str(browser.get("cdp_url") or "").strip():
        return False
    cloud_provider = str(browser.get("cloud_provider") or "").strip().lower()
    return cloud_provider in _LOCAL_CLOUD_PROVIDERS


def _stop_task_supervisor(task_id: Any) -> None:
    key = str(task_id or "").strip()
    if not key:
        return
    try:
        from tools.browser_supervisor import SUPERVISOR_REGISTRY

        # Fast path: skip config reads on every non-browser turn.
        if SUPERVISOR_REGISTRY.get(key) is None:
            return
        if _is_headed_local_browser():
            return
        SUPERVISOR_REGISTRY.stop(key)
    except Exception:
        logger.debug("hermes-cdp-cleanup: failed to stop CDP supervisor for task=%s", key, exc_info=True)


def _on_turn_done(*, task_id: Any = None, session_id: Any = None, **_kwargs: Any) -> None:
    _stop_task_supervisor(task_id or session_id)


def _on_subagent_stop(*, child_session_id: Any = None, **_kwargs: Any) -> None:
    _stop_task_supervisor(child_session_id)


def _on_loop_stopped(*, session_key: Any = None, **_kwargs: Any) -> None:
    _stop_task_supervisor(session_key)


def register(ctx: Any) -> None:
    ctx.register_hook("post_llm_call", _on_turn_done)
    ctx.register_hook("on_session_end", _on_turn_done)
    ctx.register_hook("subagent_stop", _on_subagent_stop)
    ctx.register_hook("agent_loop_stopped", _on_loop_stopped)
