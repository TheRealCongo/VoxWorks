"""Two things can stop a recording at once: STOP in the window, the window closing, BaseWorks' --quit, the engine's
own stop when the audio fails for good, or the app closing the engine's input. The recording is saved once."""
import io
import json
import threading
import time

import service
from engine_client import Engine
from test_service import folder, record  # noqa: F401  (the fixture and the recording helper)


class Slow:
    """A recorder or transcription worker whose stop takes a while, as a drain of waiting segments does."""

    def __init__(self):
        self.stops = 0

    def stop(self, drain: bool = False):
        self.stops += 1
        time.sleep(0.4)


def test_two_stops_at_once_save_the_recording_once(tmp_path):
    out = io.StringIO()
    svc = service.Service(tmp_path / "data", None, "9.9.9", service.Writer(out), tmp_path / "autoscript")
    path = tmp_path / "Voice Note_20OCT26_040000.md"
    path.write_text("## Voice Note — 2026-10-20\n\n**[04:00:00]** **You:** Hello.\n", encoding="utf-8")
    rec = service.Recording(svc, {"mode": "notes", "folder": str(tmp_path), "encrypted": False})
    rec.recorder, rec.worker, rec.path, rec.recording = Slow(), Slow(), path, True
    rec.start_done.set()
    svc.rec = rec
    answers = []
    threads = [threading.Thread(target=lambda: answers.append(svc.stop_recording())) for _ in range(2)]
    for t in threads:
        t.start()
        time.sleep(0.05)  # the second stop arrives while the first is still draining
    for t in threads:
        t.join(10)
    events = [json.loads(line) for line in out.getvalue().splitlines()]
    assert [e["meta"]["path"] for e in events if e.get("event") == "saved"] == [str(path)]
    assert [e["state"] for e in events if e.get("event") == "status"] == ["stopping", "idle"]
    assert (rec.recorder.stops, rec.worker.stops) == (1, 1)
    assert len(answers) == 2 and answers[0] == answers[1] and answers[0]["path"] == str(path)


def engine_recording(tmp_path, tone_wav, folder, **over):
    e = Engine(tmp_path / "data", None, {"SCRIBE_TEST_WAV": str(tone_wav), "SCRIBE_TEST_MODEL": "fake", "SCRIBE_TEST_SPEED": "10"})
    started = record(e, folder, **over)
    e.wait_event(lambda ev: ev.get("event") == "line")
    return e, started


def test_stop_and_the_app_closing_the_engine_together_save_once(tmp_path, tone_wav, folder):
    e, started = engine_recording(tmp_path, tone_wav, folder, encrypted=False)
    e.proc.stdin.write(json.dumps({"id": 99, "cmd": "capture.stop", "args": {}}) + "\n")
    e.proc.stdin.flush()
    assert e.close() == 0
    assert [ev["meta"]["path"] for ev in e.events if ev.get("event") == "saved"] == [started["path"]]
    assert "Traceback" not in "".join(e.stderr)


def test_the_engine_dying_mid_recording_keeps_every_line_the_window_showed(tmp_path, tone_wav, folder):
    for encrypted in (False, True):
        e, started = engine_recording(tmp_path / str(encrypted), tone_wav, folder, encrypted=encrypted)
        e.wait_event(lambda ev: len([x for x in e.events if x.get("event") == "line"]) >= 2)
        shown = [x["text"] for x in e.events if x.get("event") == "line"]
        e.proc.kill()
        e.proc.wait(10)
        reader = Engine(tmp_path / str(encrypted) / "data", None, {"SCRIBE_TEST_WAV": str(tone_wav), "SCRIBE_TEST_MODEL": "fake"})
        try:
            kept = [line["text"] for line in reader.ok("transcript.read", {"path": started["path"]})["lines"]]
        finally:
            reader.close()
        assert set(shown) <= set(kept)
