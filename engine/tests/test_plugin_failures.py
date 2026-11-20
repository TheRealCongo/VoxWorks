"""What the 0.7.0 notes promise about plugins that misbehave: one that fails to load or to start doesn't stop the others,
and turning a plugin off keeps its own data (its settings and bot token live in its data folder, keyed by its id)."""
import json

from engine_client import Engine
from test_service import folder, write_plugin  # noqa: F401  (the fixture and the plugin writer)


def engine_with(tmp_path, tone_wav, plugins):
    return Engine(tmp_path / "data", plugins, {"SCRIBE_TEST_WAV": str(tone_wav), "SCRIBE_TEST_MODEL": "fake"})


def write_failing(root, pid, source):
    d = root / pid
    d.mkdir(parents=True)
    (d / "plugin.json").write_text(json.dumps({"id": pid, "name": pid.title(), "version": "1.0.0", "api_version": 1, "entry_point": "plugin.py:Plugin"}))
    (d / "plugin.py").write_text(source)


def test_a_plugin_that_fails_to_load_says_why_and_the_others_still_run(tmp_path, tone_wav, folder):
    plugins = tmp_path / "plugins"
    write_plugin(plugins, "good.one")
    write_failing(plugins, "bad.one", "raise RuntimeError('boom at import')\n")
    e = engine_with(tmp_path, tone_wav, plugins)
    try:
        e.ok("library.list", {"folder": str(folder)})
        assert e.error("plugins.enable", {"id": "bad.one"}) == "plugin_error"
        listed = {p["id"]: p for p in e.ok("plugins.list")}
        assert (listed["bad.one"]["status"], listed["bad.one"]["detail"]) == ("Error", "boom at import")
        assert e.ok("plugins.enable", {"id": "good.one"})["status"] == "Enabled"
        assert e.ok("plugins.disable", {"id": "bad.one"})["status"] == "Disabled"
    finally:
        e.close()


def test_an_enabled_plugin_that_fails_to_start_does_not_stop_the_others(tmp_path, tone_wav, folder):
    plugins = tmp_path / "plugins"
    write_plugin(plugins, "good.one")
    write_failing(plugins, "bad.one", "class Plugin:\n    def activate(self, context):\n        raise RuntimeError('boom in activate')\n")
    (tmp_path / "data").mkdir()
    (tmp_path / "data" / "plugins.json").write_text(json.dumps({"enabled": ["bad.one", "good.one"]}))
    e = engine_with(tmp_path, tone_wav, plugins)
    try:
        e.ok("library.list", {"folder": str(folder)})
        listed = {p["id"]: p for p in e.ok("plugins.list")}
        assert (listed["good.one"]["status"], listed["bad.one"]["status"], listed["bad.one"]["detail"]) == ("Enabled", "Error", "boom in activate")
    finally:
        e.close()


def test_turning_a_plugin_off_keeps_its_data(tmp_path, tone_wav, folder):
    plugins = tmp_path / "plugins"
    write_failing(
        plugins, "keeper",
        "class Plugin:\n"
        "    def activate(self, context):\n"
        "        context.data_dir.mkdir(parents=True, exist_ok=True)\n"
        "        f = context.data_dir / 'settings.json'\n"
        "        if not f.exists():\n"
        "            f.write_text('{\"token\": \"kept\"}')\n"
        "        context.log('ready')\n"
        "    def deactivate(self):\n"
        "        pass\n")
    e = engine_with(tmp_path, tone_wav, plugins)
    try:
        e.ok("library.list", {"folder": str(folder)})
        e.ok("plugins.enable", {"id": "keeper"})
        e.wait_event(lambda ev: ev.get("event") == "log" and ev["text"] == "ready")
        e.ok("plugins.disable", {"id": "keeper"})
        kept = tmp_path / "data" / "plugins" / "keeper" / "settings.json"
        assert kept.read_text() == '{"token": "kept"}'
        e.ok("plugins.enable", {"id": "keeper"})
        assert kept.read_text() == '{"token": "kept"}'
    finally:
        e.close()
