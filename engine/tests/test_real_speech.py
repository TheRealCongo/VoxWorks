"""The real speech model on real speech. Needs the model download, so it runs only when SCRIBE_TEST_SPEECH_WAV names a
recording of the sentence below (the Windows CI makes one with Windows' speech synthesizer)."""
import os
from pathlib import Path

import pytest

import transcript_security as ts
from engine_client import Engine

WAV = os.environ.get("SCRIBE_TEST_SPEECH_WAV")
SENTENCE = "The convoy leaves the airfield at nine tonight."


@pytest.mark.skipif(not WAV, reason="set SCRIBE_TEST_SPEECH_WAV to a recording of: " + SENTENCE)
def test_transcribes_speech_with_the_tiny_model(tmp_path):
    folder = tmp_path / "transcripts"
    folder.mkdir()
    e = Engine(tmp_path / "data", None, {"SCRIBE_TEST_WAV": WAV, "SCRIBE_TEST_SPEED": "1"})
    try:
        started = e.ok("capture.start", {"mode": "notes", "target": None, "mic": True, "chunk_seconds": 10, "model": "tiny",
                                          "keep_audio": False, "encrypted": True, "consent_at": None, "folder": str(folder)}, timeout=600)
        [first] = e.wait_event(lambda ev: ev.get("event") == "line", timeout=300)[:1]
        assert first["speaker"] != "system", first["text"]
        e.ok("capture.stop", timeout=300)
        token = e.ok("token.get", {"record_id": started["record_id"]})["token"]
        text = ts.decrypt(Path(started["path"]), token).lower()
        heard = [w for w in ("convoy", "airfield", "nine", "tonight") if w in text]
        assert len(heard) >= 2, text
    finally:
        e.close()
