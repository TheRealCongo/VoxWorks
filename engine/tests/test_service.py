"""The engine as the app sees it: a child process speaking JSON lines. Recording uses the test stand-ins in
testing.py (a WAV file instead of capture, and a model that hears numbered sentences)."""
import json
import queue
import subprocess
import sys
import threading
from pathlib import Path

import pytest

import transcript_security as ts
from engine_client import ENGINE, Engine

TOKEN = "s" * 43


@pytest.fixture
def engine(tmp_path, tone_wav):
    e = Engine(tmp_path / "data", tmp_path / "plugins", {"SCRIBE_TEST_WAV": str(tone_wav), "SCRIBE_TEST_MODEL": "fake", "SCRIBE_TEST_SPEED": "10"})
    yield e
    if e.proc.poll() is None:
        e.close()


@pytest.fixture
def folder(tmp_path):
    f = tmp_path / "transcripts"
    f.mkdir()
    return f


def record(engine, folder, **over):
    args = {"mode": "device", "target": "Discord.exe", "mic": True, "chunk_seconds": 3, "model": "tiny", "keep_audio": False,
            "encrypted": True, "consent_at": "2026-10-15T12:02:11.000Z", "folder": str(folder), **over}
    return engine.ok("capture.start", args)


def test_hello_and_unknown_commands(engine):
    hello = engine.ok("hello")
    assert isinstance(hello.pop("cuda"), bool)  # depends on the PC's CUDA libraries
    assert hello == {"version": "9.9.9", "api_version": 1, "demo": False, "capture": True}
    assert engine.error("no.such.thing") == "unknown_command"
    names = [t["name"] for t in engine.ok("targets.list")]
    assert names == ["Discord.exe", "System output"]


def test_a_call_needs_consent_and_a_program(engine, folder):
    assert engine.error("capture.start", {"mode": "device", "target": "Discord.exe", "consent_at": None, "folder": str(folder)}) == "consent_required"
    assert engine.error("capture.start", {"mode": "device", "target": None, "consent_at": "2026-10-15T12:00:00Z", "folder": str(folder)}) == "no_target"
    assert engine.error("capture.start", {"mode": "device", "target": "Gone.exe", "consent_at": "2026-10-15T12:00:00Z", "folder": str(folder)}) == "target_gone"
    assert engine.error("capture.stop") == "not_recording"


def test_records_a_call_into_an_encrypted_autoscript_transcript(engine, folder):
    started = record(engine, folder)
    path = Path(started["path"])
    assert path.parent == folder and path.name.startswith("Discord_") and path.suffix == ".asenc"
    assert engine.error("capture.start", {"mode": "notes", "folder": str(folder)}) == "busy"
    engine.wait_event(lambda e: e.get("event") == "line" and e["speaker"] == "you")
    engine.wait_event(lambda e: e.get("event") == "line" and e["speaker"] == "call")
    mark = engine.ok("capture.mark", {"label": "Decision made"})
    assert mark["label"] == "Decision made"
    meta = engine.ok("capture.stop")
    assert meta["path"] == str(path) and meta["kind"] == "call" and meta["locked"] is False
    assert meta["consent_at"] is not None and meta["words"] > 0
    states = [e["state"] for e in engine.events if e.get("event") == "status"]
    assert states == ["starting", "recording", "stopping", "idle"]
    # While it started, the app could say what it was doing: opening the audio, then loading the speech model.
    steps = [e.get("step") or e["state"] for e in engine.events if e.get("event") in ("status", "start_step")]
    assert steps[:4] == ["starting", "audio", "model", "recording"]
    assert any(e.get("event") == "levels" and e["call"] > 0 for e in engine.events)
    assert {e["state"] for e in engine.events if e.get("event") == "segment"} >= {"recording", "transcribing", "done"}
    assert any(e.get("event") == "saved" and e["meta"]["path"] == str(path) for e in engine.events)
    # The file is AutoScript's format, opened with the token from the vault.
    token = engine.ok("token.get", {"record_id": started["record_id"]})["token"]
    text = ts.decrypt(path, token)
    assert text.startswith("## Transcript — ")
    assert "**[Operator confirmed participants were informed before recording at " in text
    assert "** **You:** Test sentence" in text
    assert "**[MARK " in text and "Decision made" in text
    # The chunks are gone.
    assert list((path.parent.parent / "data" / "chunks").glob("*.wav")) == []
    lib = engine.ok("library.list", {"folder": str(folder)})
    assert lib[0]["path"] == str(path)
    read = engine.ok("transcript.read", {"path": str(path)})
    assert read["marks"][0]["label"] == "Decision made"
    assert {l["speaker"] for l in read["lines"]} == {"call", "you"}


def test_a_voice_note_is_all_you_and_needs_no_consent(engine, folder):
    started = record(engine, folder, mode="notes", target=None, consent_at=None, encrypted=False)
    path = Path(started["path"])
    assert path.name.startswith("Voice Note_") and path.suffix == ".md"
    engine.wait_event(lambda e: e.get("event") == "line")
    engine.ok("capture.stop")
    text = path.read_text(encoding="utf-8")
    assert text.startswith("## Voice Note — ")
    assert "Operator confirmed" not in text
    assert all("**You:**" in l for l in text.splitlines() if l.startswith("**[") and "MARK" not in l)


def test_stop_while_starting_cancels_the_recording(tmp_path, tone_wav, folder):
    """Starting can take a while (the speech model downloads the first time). STOP then sets the recording aside at
    once: the app is idle, nothing is saved, and a new recording can start."""
    e = Engine(tmp_path / "data", None, {"SCRIBE_TEST_WAV": str(tone_wav), "SCRIBE_TEST_MODEL": "fake", "SCRIBE_TEST_SPEED": "10", "SCRIBE_TEST_MODEL_DELAY": "3"})
    try:
        args = {"mode": "device", "target": "Discord.exe", "mic": True, "chunk_seconds": 3, "model": "tiny", "encrypted": True,
                "consent_at": "2026-10-15T12:02:11.000Z", "folder": str(folder)}
        answers: queue.Queue = queue.Queue()
        threading.Thread(target=lambda: answers.put(e.call("capture.start", args)), daemon=True).start()
        e.wait_event(lambda ev: ev.get("event") == "status" and ev["state"] == "starting")
        assert e.error("capture.stop") == "cancelled"
        assert [ev["state"] for ev in e.events if ev.get("event") == "status"] == ["starting", "idle"]
        assert answers.get(timeout=30)["error"]["code"] == "cancelled"
        assert list(folder.iterdir()) == []
        assert e.error("capture.stop") == "not_recording"
        started = record(e, folder, encrypted=False)
        e.wait_event(lambda ev: ev.get("event") == "line")
        assert Path(e.ok("capture.stop")["path"]) == Path(started["path"])
    finally:
        e.close()


def test_closing_stdin_saves_the_recording(engine, folder):
    started = record(engine, folder, encrypted=False)
    engine.wait_event(lambda e: e.get("event") == "line")
    assert engine.close() == 0
    assert "Test sentence" in Path(started["path"]).read_text(encoding="utf-8")


def test_share_unlock_and_vault(engine, folder, tmp_path):
    shared = tmp_path / "inbox" / "Zoom_01OCT26_100000.asenc"
    shared.parent.mkdir()
    ts.encrypt(shared, "## Transcript — 2026-10-01\n\n**[10:00:05]** Hello from a teammate.\n", TOKEN, "rid-shared")
    engine.ok("library.list", {"folder": str(folder)})
    assert engine.error("transcript.read", {"path": str(shared)}) == "locked"
    assert engine.error("share.unlock", {"path": str(shared), "token": "x" * 43}) == "bad_token"
    assert engine.error("share.unlock", {"path": str(shared), "token": "short"}) == "bad_token"
    meta = engine.ok("share.unlock", {"path": str(shared), "token": TOKEN})
    assert meta["shared"] is True and meta["source"] == "Shared file" and meta["locked"] is False
    assert engine.error("share.unlock", {"path": str(shared), "token": TOKEN}) == "already_unlocked"
    assert engine.ok("transcript.read", {"path": str(shared)})["lines"][0]["text"] == "Hello from a teammate."
    vault = engine.ok("vault.list")
    assert {"record_id": "rid-shared", "name": "(file not in this folder)", "origin": "shared"} in vault
    plain = tmp_path / "notes.md"
    plain.write_text("x")
    assert engine.error("share.unlock", {"path": str(plain), "token": TOKEN}) == "not_asenc"



def test_autoscripts_vault_is_read_but_not_written(engine, folder, tmp_path):
    theirs = ts.TokenVault(tmp_path / "autoscript" / "transcript-tokens.json")
    p = folder / "General_15OCT26_211000.asenc"
    ts.encrypt(p, "## Discord voice transcript\n\n**[21:10:04]** **Alex:** Rally at the depot.\n", TOKEN, "rid-discord")
    [m] = engine.ok("library.list", {"folder": str(folder)})
    assert m["locked"] is True
    theirs.save("rid-discord", TOKEN)
    [m] = engine.ok("library.list", {"folder": str(folder)})
    assert (m["locked"], m["plugin"], m["source"]) == (False, "cdct.discord-transcriber", "Discord voice: General")
    assert engine.ok("token.get", {"record_id": "rid-discord"}) == {"token": TOKEN}
    assert engine.error("share.unlock", {"path": str(p), "token": TOKEN}) == "already_unlocked"
    assert engine.ok("vault.import") == {"added": 1}
    assert engine.ok("vault.import") == {"added": 0}
    engine.ok("transcript.delete", {"path": str(p)})
    assert theirs.get("rid-discord") == TOKEN


def test_exports(engine, folder, tmp_path):
    p = folder / "Discord_15OCT26_140211.md"
    p.write_text("## Transcript — 2026-10-15\n\n**[14:02:20]** Hello.\n**[14:02:31]** **You:** Hi.\n", encoding="utf-8")
    engine.ok("library.list", {"folder": str(folder)})
    for fmt in ("md", "txt", "srt"):
        dest = tmp_path / f"out.{fmt}"
        assert engine.ok("transcript.export", {"path": str(p), "format": fmt, "dest": str(dest)}) == {"path": str(dest)}
    assert (tmp_path / "out.txt").read_text() == "00:00:09  Call: Hello.\n00:00:20  You: Hi.\n"
    assert (tmp_path / "out.srt").read_text().startswith("1\n00:00:09,000 --> 00:00:10,500\nHello.\n")
    assert "## Transcript" in (tmp_path / "out.md").read_text()
    assert engine.error("transcript.export", {"path": str(p), "format": "pdf", "dest": str(tmp_path / "x")}) == "bad_args"


def write_plugin(root: Path, pid: str, api: int = 1, body: str = ""):
    d = root / pid
    d.mkdir(parents=True)
    (d / "plugin.json").write_text(json.dumps({"id": pid, "name": pid.title(), "version": "1.0.0", "api_version": api, "entry_point": "plugin.py:Plugin", "description": f"{pid} test plugin"}))
    (d / "plugin.py").write_text(
        "class Plugin:\n"
        "    def activate(self, context):\n"
        "        context.log('hello from ' + context.app_version)\n"
        "        (context.transcripts_dir / 'from-plugin.md').write_text('## Transcript \\u2014 2026-10-15\\n', encoding='utf-8')\n"
        + body +
        "    def deactivate(self):\n"
        "        pass\n"
    )


def test_plugins(tmp_path, tone_wav, folder):
    plugins = tmp_path / "plugins"
    write_plugin(plugins, "good.one")
    write_plugin(plugins, "future.one", api=2)
    (plugins / "broken").mkdir()
    (plugins / "broken" / "plugin.json").write_text("{not json")
    e = Engine(tmp_path / "data", plugins, {"SCRIBE_TEST_WAV": str(tone_wav), "SCRIBE_TEST_MODEL": "fake"})
    try:
        e.ok("library.list", {"folder": str(folder)})
        listed = {p["id"]: p for p in e.ok("plugins.list")}
        assert listed["good.one"]["compatible"] and not listed["good.one"]["enabled"]
        assert listed["future.one"]["compatible"] is False and listed["future.one"]["api_version"] == 2
        assert listed["invalid.broken"]["compatible"] is False
        assert e.error("plugins.enable", {"id": "future.one"}) == "plugin_incompatible"
        assert e.ok("plugins.enable", {"id": "good.one"})["enabled"] is True
        e.wait_event(lambda ev: ev.get("event") == "log" and ev["text"] == "hello from 9.9.9")
        assert (folder / "from-plugin.md").exists()
        assert e.ok("plugins.configure", {"id": "good.one"}) == {"opened": False}
        assert e.ok("plugins.disable", {"id": "good.one"})["enabled"] is False
        assert json.loads((tmp_path / "data" / "plugins.json").read_text()) == {"enabled": []}
    finally:
        e.close()


def test_plugins_can_import_what_the_discord_plugin_does(tmp_path, tone_wav, folder):
    """AutoScript's Discord plugin imports these from the app. Against the built engine (SCRIBE_ENGINE_EXE, on Windows CI)
    this checks the build includes them."""
    imports = [
        "from transcriber import TranscriptionWorker, load_model",
        "from transcript_security import EncryptedLog, TokenVault, new_token, protect_secret, unprotect_secret",
        "import asyncio, ssl, http.cookies, urllib.request, wave, tempfile, logging, secrets",
    ]
    if sys.version_info < (3, 13):
        imports.append("import audioop")  # gone from Python 3.13; the engine is built with 3.12
    if sys.platform == "win32":
        imports.append("import customtkinter")
        imports.append("from tkinter import messagebox")
    d = tmp_path / "plugins" / "imports"
    d.mkdir(parents=True)
    (d / "plugin.json").write_text(json.dumps({"id": "test.imports", "name": "Imports", "version": "1.0.0", "api_version": 1, "entry_point": "plugin.py:Plugin"}))
    (d / "plugin.py").write_text(
        "class Plugin:\n"
        "    def activate(self, context):\n"
        + "".join(f"        {line}\n" for line in imports)
        + "        context.log('imports ok')\n"
        "    def deactivate(self):\n"
        "        pass\n"
    )
    e = Engine(tmp_path / "data", tmp_path / "plugins", {"SCRIBE_TEST_WAV": str(tone_wav), "SCRIBE_TEST_MODEL": "fake"})
    try:
        e.ok("library.list", {"folder": str(folder)})
        assert e.ok("plugins.enable", {"id": "test.imports"})["status"] == "Enabled"
        e.wait_event(lambda ev: ev.get("event") == "log" and ev["text"] == "imports ok")
    finally:
        e.close()



def write_copy(root: Path, folder_name: str, pid: str, name: str, shipped: bool):
    """A plugin in a folder of its own name, for two copies of one plugin."""
    d = root / folder_name
    d.mkdir(parents=True)
    (d / "plugin.json").write_text(json.dumps({"id": pid, "name": name, "version": "1.0.0", "api_version": 1, "entry_point": "plugin.py:Plugin"}))
    (d / "plugin.py").write_text(
        "class Plugin:\n"
        "    def activate(self, context):\n"
        f"        context.log('started {name}')\n"
        "    def deactivate(self):\n"
        "        pass\n"
    )
    if shipped:
        (d / "bundled-with-scribe.json").write_text(json.dumps({"source": "test"}))


def test_the_copy_voxworks_ships_is_used_and_a_second_copy_is_listed_beside_the_one_in_use(tmp_path, tone_wav, folder):
    plugins = tmp_path / "plugins"
    # A user's own older copy comes first by name; the copy VoxWorks ships is still the one used.
    write_copy(plugins, "AutoScript-Discord-Plugin", "same.one", "Old copy", shipped=False)
    write_copy(plugins, "Example Plugin", "same.one", "Shipped copy", shipped=True)
    # Two copies the user added: the first by name is used (before, the second replaced it and neither ran).
    write_copy(plugins, "a-twin", "twin.one", "First twin", shipped=False)
    write_copy(plugins, "b-twin", "twin.one", "Second twin", shipped=False)
    (tmp_path / "data").mkdir(parents=True, exist_ok=True)
    (tmp_path / "data" / "plugins.json").write_text(json.dumps({"enabled": ["same.one", "twin.one"]}))
    e = Engine(tmp_path / "data", plugins, {"SCRIBE_TEST_WAV": str(tone_wav), "SCRIBE_TEST_MODEL": "fake"})
    try:
        e.ok("library.list", {"folder": str(folder)})
        listed = {p["id"]: p for p in e.ok("plugins.list")}
        assert set(listed) == {"same.one", "duplicate.autoscript-discord-plugin", "twin.one", "duplicate.b-twin"}
        assert (listed["same.one"]["name"], listed["same.one"]["status"]) == ("Shipped copy", "Enabled")
        old = listed["duplicate.autoscript-discord-plugin"]
        assert (old["name"], old["status"], old["compatible"], old["enabled"]) == ("Old copy", "Duplicate ID", False, False)
        assert "VoxWorks ships this plugin now (folder 'Example Plugin')" in old["detail"]
        assert "You can delete the folder 'AutoScript-Discord-Plugin'." in old["detail"]
        assert (listed["twin.one"]["name"], listed["twin.one"]["status"]) == ("First twin", "Enabled")
        assert "'a-twin' already uses the ID 'twin.one'" in listed["duplicate.b-twin"]["detail"]
        assert e.error("plugins.enable", {"id": "duplicate.b-twin"}) == "plugin_incompatible"
        e.wait_event(lambda ev: ev.get("event") == "log" and ev["text"] == "started Shipped copy")
        e.wait_event(lambda ev: ev.get("event") == "log" and ev["text"] == "started First twin")
        assert not [ev for ev in e.events if ev.get("event") == "log" and ev["text"] in ("started Old copy", "started Second twin")]
    finally:
        e.close()


def test_a_segment_that_fails_to_transcribe_is_reported(tmp_path, tone_wav, folder):
    """AutoScript writes an error line into the transcript; VoxWorks also shows it live and in the log."""
    e = Engine(tmp_path / "data", None, {"SCRIBE_TEST_WAV": str(tone_wav), "SCRIBE_TEST_MODEL": "fake", "SCRIBE_TEST_SPEED": "10", "SCRIBE_TEST_MODEL_FAIL": "1"})
    try:
        record(e, folder, encrypted=False, mic=False)  # with the mic, its chunks (not counted as segments) may fail first
        [line] = e.wait_event(lambda ev: ev.get("event") == "line")[:1]
        assert line["speaker"] == "system" and "Segment 1 couldn't be transcribed: RuntimeError: test failure" in line["text"]
        stopped = e.ok("capture.stop")
        assert "**[ERROR transcribing" in Path(stopped["path"]).read_text(encoding="utf-8")
    finally:
        e.close()


@pytest.mark.skipif(sys.platform != "win32", reason="a Windows pipe")
def test_a_command_thread_can_load_native_libraries_while_the_engine_waits_for_commands():
    """On Windows, while a read waited on the stdin pipe, a thread that loaded some native libraries for the first time
    stopped inside the load until stdin had data: proc-tap's resampler loading scipy left every per-program recording
    at "starting". numpy's BLAS stops the same way, so it stands in for scipy here."""
    code = (
        "import sys, threading, time\n"
        f"sys.path.insert(0, {str(ENGINE)!r})\n"
        "import service\n"
        "assert 'numpy' not in sys.modules\n"
        "def load():\n"
        "    time.sleep(0.5)\n"  # the main thread is waiting for commands by now
        "    import numpy.linalg\n"
        "    print('loaded', flush=True)\n"
        "threading.Thread(target=load, daemon=True).start()\n"
        "for line in service.command_lines(sys.stdin):\n"
        "    pass\n"
    )
    proc = subprocess.Popen([sys.executable, "-c", code], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    out: queue.Queue = queue.Queue()
    threading.Thread(target=lambda: out.put(proc.stdout.readline().strip()), daemon=True).start()
    try:
        assert out.get(timeout=20) == "loaded"
    except queue.Empty:
        pytest.fail("loading numpy on another thread stopped while the engine waited for commands")
    finally:
        proc.stdin.close()
        proc.wait(30)


def test_faster_whisper_reads_audio_with_this_pyav(tone_wav):
    """faster-whisper decodes each chunk with PyAV. Newer PyAV refused an argument it passes, and every segment failed
    (found by the Windows real-speech test); transcriber._fit_pyav patches over it."""
    from faster_whisper.audio import decode_audio

    from transcriber import _fit_pyav

    _fit_pyav()
    audio = decode_audio(str(tone_wav))
    assert abs(len(audio) - 16000 * 10) < 1600

