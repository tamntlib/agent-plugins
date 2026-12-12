"""Offline unit tests for the hermes-cdp-cleanup Hermes plugin."""

from __future__ import annotations

import importlib.util
from pathlib import Path
import sys
import types
import unittest


PLUGIN_DIR = Path(__file__).resolve().parent


def _load_plugin_module():
    spec = importlib.util.spec_from_file_location("hermes_cdp_cleanup_plugin", PLUGIN_DIR / "__init__.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class _FakeRegistry:
    def __init__(self, active: set[str] | None = None) -> None:
        self.active = set(active or ())
        self.stopped: list[str] = []

    def get(self, task_id: str):
        return object() if task_id in self.active else None

    def stop(self, task_id: str) -> None:
        self.active.discard(task_id)
        self.stopped.append(task_id)


class _FakeCtx:
    def __init__(self) -> None:
        self.hooks: dict[str, object] = {}

    def register_hook(self, name: str, callback: object) -> None:
        self.hooks[name] = callback


class TestHermesCdpCleanupPlugin(unittest.TestCase):
    def setUp(self) -> None:
        self.plugin = _load_plugin_module()
        self._saved_modules = {
            name: sys.modules.get(name)
            for name in ("hermes_cli", "hermes_cli.config", "tools", "tools.browser_supervisor")
        }

    def tearDown(self) -> None:
        for name, mod in self._saved_modules.items():
            if mod is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = mod

    def _install_stubs(self, *, registry: _FakeRegistry, config: dict | None = None, config_calls: list[int] | None = None) -> None:
        hermes_cli_pkg = types.ModuleType("hermes_cli")
        config_mod = types.ModuleType("hermes_cli.config")

        def load_config_readonly():
            if config_calls is not None:
                config_calls.append(1)
            return {} if config is None else config

        config_mod.load_config_readonly = load_config_readonly
        hermes_cli_pkg.config = config_mod

        tools_pkg = types.ModuleType("tools")
        sup_mod = types.ModuleType("tools.browser_supervisor")
        sup_mod.SUPERVISOR_REGISTRY = registry
        tools_pkg.browser_supervisor = sup_mod

        sys.modules["hermes_cli"] = hermes_cli_pkg
        sys.modules["hermes_cli.config"] = config_mod
        sys.modules["tools"] = tools_pkg
        sys.modules["tools.browser_supervisor"] = sup_mod

    def test_register_wires_declared_hooks(self) -> None:
        ctx = _FakeCtx()
        self.plugin.register(ctx)
        self.assertEqual(
            set(ctx.hooks.keys()),
            {"post_llm_call", "on_session_end", "subagent_stop", "agent_loop_stopped"},
        )

    def test_noop_without_active_supervisor_skips_config_read(self) -> None:
        registry = _FakeRegistry(active=set())
        reads: list[int] = []
        self._install_stubs(registry=registry, config={"browser": {"headed": True}}, config_calls=reads)

        self.plugin._on_turn_done(task_id="task-1")
        self.assertEqual(registry.stopped, [])
        self.assertEqual(reads, [])

    def test_stops_supervisor_for_external_cdp_even_when_headed(self) -> None:
        registry = _FakeRegistry(active={"task-cdp"})
        self._install_stubs(
            registry=registry,
            config={"browser": {"headed": True, "cloud_provider": "local", "cdp_url": "http://127.0.0.1:9222"}},
        )

        self.plugin._on_turn_done(task_id="task-cdp")
        self.assertEqual(registry.stopped, ["task-cdp"])

    def test_stops_supervisor_in_headless_local_mode(self) -> None:
        registry = _FakeRegistry(active={"task-headless"})
        self._install_stubs(registry=registry, config={"browser": {"headed": False, "cloud_provider": "local"}})

        self.plugin._on_turn_done(task_id="task-headless")
        self.assertEqual(registry.stopped, ["task-headless"])

    def test_preserves_headed_local_browser_without_cdp_or_cloud(self) -> None:
        registry = _FakeRegistry(active={"task-headed-local"})
        self._install_stubs(registry=registry, config={"browser": {"headed": True, "cloud_provider": "local"}})

        self.plugin._on_turn_done(task_id="task-headed-local")
        self.assertEqual(registry.stopped, [])
        self.assertIn("task-headed-local", registry.active)

    def test_stops_supervisor_for_headed_cloud_provider(self) -> None:
        registry = _FakeRegistry(active={"task-cloud"})
        self._install_stubs(registry=registry, config={"browser": {"headed": True, "cloud_provider": "browserbase"}})

        self.plugin._on_turn_done(task_id="task-cloud")
        self.assertEqual(registry.stopped, ["task-cloud"])

    def test_subagent_stop_and_loop_stopped_hooks_stop_matching_supervisors(self) -> None:
        registry = _FakeRegistry(active={"child-1", "sess-2"})
        self._install_stubs(registry=registry, config={"browser": {"cdp_url": "http://127.0.0.1:9223"}})

        self.plugin._on_subagent_stop(child_session_id="child-1")
        self.plugin._on_loop_stopped(session_key="sess-2")
        self.assertEqual(registry.stopped, ["child-1", "sess-2"])

    def test_on_session_end_falls_back_to_session_id_when_task_id_absent(self) -> None:
        registry = _FakeRegistry(active={"sess-interrupted"})
        self._install_stubs(registry=registry, config={"browser": {"cdp_url": "http://127.0.0.1:9222"}})

        self.plugin._on_turn_done(session_id="sess-interrupted", interrupted=True)
        self.assertEqual(registry.stopped, ["sess-interrupted"])

    def test_manifest_matches_registered_hooks(self) -> None:
        manifest_text = (PLUGIN_DIR / "plugin.yaml").read_text(encoding="utf-8")
        ctx = _FakeCtx()
        self.plugin.register(ctx)
        for hook_name in ctx.hooks:
            self.assertIn(f"- {hook_name}", manifest_text)


if __name__ == "__main__":
    unittest.main()
