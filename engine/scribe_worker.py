"""AutoScript's TranscriptionWorker, reporting each line, each finished chunk and each failed one to the engine as it goes.

The text written to the transcript is exactly AutoScript's: "**[HH:MM:SS]** **You:** text".
"""
from __future__ import annotations

import time
from pathlib import Path
from typing import Callable

from transcriber import TranscriptionWorker


class ScribeWorker(TranscriptionWorker):
    def __init__(self, *args, on_text: Callable[[float, str | None, str], None] | None = None,
                 on_chunk_done: Callable[[Path, float], None] | None = None,
                 on_error: Callable[[Path, Exception], None] | None = None, **kwargs):
        super().__init__(*args, **kwargs)
        self.on_text = on_text
        self.on_chunk_done = on_chunk_done
        self.on_error = on_error

    def _transcribe_chunk(self, chunk_path: Path, chunk_start_wall: float, speaker_label: str | None = None):
        began = time.monotonic()
        try:
            try:
                segments, _info = self.model.transcribe(str(chunk_path), vad_filter=True)
                segments = list(segments)  # the model works while this is read; its errors surface here
            except Exception as exc:
                # AutoScript's worker writes "**[ERROR transcribing ...]**" into the transcript; the app hears of it too.
                if self.on_error:
                    self.on_error(chunk_path, exc)
                raise
            for seg in segments:
                text = seg.text.strip()
                if not text:
                    continue
                ts = time.localtime(chunk_start_wall + seg.start)
                stamp = time.strftime("%H:%M:%S", ts)
                speaker = f"**{speaker_label}:** " if speaker_label else ""
                self._append_line(f"**[{stamp}]** {speaker}{text}")
                if self.on_text:
                    self.on_text(chunk_start_wall + seg.start, speaker_label, text)
        finally:
            if self.on_chunk_done:
                self.on_chunk_done(chunk_path, time.monotonic() - began)
