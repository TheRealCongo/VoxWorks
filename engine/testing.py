"""Stand-ins for the microphone, loopback capture and speech model, used only by the engine's tests and only when
their environment variables are set. They let the whole recording pipeline run on machines without audio devices.

- SCRIBE_TEST_WAV=<file.wav>: every recorder plays this file instead of capturing, one chunk per segment length,
  SCRIBE_TEST_SPEED times faster than real time.
- SCRIBE_TEST_MODEL=fake: a model that "hears" one numbered sentence per chunk. Leave it unset to transcribe the WAV
  with the real faster-whisper model (the Windows CI does this with the tiny model).
- SCRIBE_TEST_MODEL_DELAY=<seconds>: loading the model takes this long, as a first-time download does.
- SCRIBE_TEST_AUDIO_DELAY=<seconds>: opening the audio takes this long, as it does on some PCs.
"""
from __future__ import annotations

import os
import queue
import threading
import time
import wave
from pathlib import Path


def enabled() -> bool:
    return bool(os.environ.get("SCRIBE_TEST_WAV"))


class FileRecorder:
    """Plays a WAV file into chunk files as if it were being recorded."""

    def __init__(self, chunk_seconds: int, out_dir: Path, chunk_queue: "queue.Queue", label: str | None, on_level=None, source: str = "call"):
        self.chunk_seconds = chunk_seconds
        self.out_dir = out_dir
        self.chunk_queue = chunk_queue
        self.label = label
        self.on_level = on_level
        self.source = source
        self.speed = float(os.environ.get("SCRIBE_TEST_SPEED", "1") or 1)
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        with wave.open(os.environ["SCRIBE_TEST_WAV"], "rb") as wf:
            self.params = wf.getparams()
            self.frames = wf.readframes(wf.getnframes())

    def start(self):
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def stop(self):
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=30)

    def _run(self):
        bytes_per_second = self.params.framerate * self.params.nchannels * self.params.sampwidth
        per_chunk = bytes_per_second * self.chunk_seconds
        pos = 0
        n = 0
        while not self._stop.is_set():
            start = time.time()
            end_pos = pos
            # Stream in tenths of the chunk so the level meters and stop() react quickly.
            for _ in range(10):
                if self._stop.is_set():
                    break
                time.sleep(self.chunk_seconds / 10 / self.speed)
                end_pos = min(len(self.frames), end_pos + per_chunk // 10)
                if self.on_level:
                    self.on_level(0.5)
            piece = self.frames[pos:end_pos] if end_pos > pos else b""
            pos = end_pos if end_pos < len(self.frames) else 0
            if not piece:
                continue
            n += 1
            path = self.out_dir / f"test-{self.source}_{time.time_ns()}.wav"
            with wave.open(str(path), "wb") as wf:
                wf.setparams(self.params)
                wf.writeframes(piece)
            item = (path, start)
            if self.label:
                item += (self.label,)
            self.chunk_queue.put(item)


class _Segment:
    def __init__(self, start: float, text: str):
        self.start = start
        self.text = text


class FakeModel:
    """Hears one sentence per chunk: 'Test sentence 1.', 'Test sentence 2.', ..."""

    def __init__(self):
        self.n = 0
        self._lock = threading.Lock()

    def transcribe(self, path: str, vad_filter: bool = True):
        if os.environ.get("SCRIBE_TEST_MODEL_FAIL"):
            raise RuntimeError("test failure")
        with self._lock:
            self.n += 1
            n = self.n
        return iter([_Segment(0.5, f"Test sentence {n}.")]), None


def make_recorder(chunk_seconds, out_dir, chunk_queue, mode: str, include_microphone: bool, on_level=None):
    """Mirrors capture.make_recorder for the test recorders: (recorder, mode, reason)."""
    from capture import CombinedRecorder

    time.sleep(float(os.environ.get("SCRIBE_TEST_AUDIO_DELAY") or 0))
    call_level = (lambda p: on_level("call", p)) if on_level else None
    mic_level = (lambda p: on_level("mic", p)) if on_level else None
    if mode == "microphone":
        return FileRecorder(chunk_seconds, out_dir, chunk_queue, "You", mic_level, "mic"), "microphone", None
    rec = FileRecorder(chunk_seconds, out_dir, chunk_queue, None, call_level, "call")
    if include_microphone:
        rec = CombinedRecorder(rec, FileRecorder(chunk_seconds, out_dir, chunk_queue, "You", mic_level, "mic"))
    return rec, "process", None


def load_model(size: str):
    time.sleep(float(os.environ.get("SCRIBE_TEST_MODEL_DELAY") or 0))
    if os.environ.get("SCRIBE_TEST_MODEL") == "fake":
        return FakeModel(), "cpu"
    from transcriber import load_model as real

    return real(size)
