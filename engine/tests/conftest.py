import math
import os
import struct
import sys
import wave
from pathlib import Path

import pytest

ENGINE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ENGINE))


@pytest.fixture(autouse=True)
def insecure_vault(monkeypatch):
    """Off Windows there is no DPAPI; the vault's test mode stores tokens base64-encoded."""
    if sys.platform != "win32":
        monkeypatch.setenv("SCRIBE_INSECURE_VAULT", "1")


@pytest.fixture
def tone_wav(tmp_path) -> Path:
    """Ten seconds of a quiet tone, 16 kHz mono, standing in for recorded audio."""
    path = tmp_path / "tone.wav"
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"".join(struct.pack("<h", int(3000 * math.sin(2 * math.pi * 440 * i / 16000))) for i in range(16000 * 10)))
    return path
