"""Recording everything you hear (capture.LoopbackRecorder) against a stand-in for WASAPI loopback, which delivers
nothing at all while no program plays sound: a read waits for the next sound, however long that takes. And recording
one program (capture.ProcessLoopbackRecorder) when that program closes."""
import queue
import threading
import time
import types
import wave

import numpy as np
import pytest

import capture

RATE = 16000
SOUND = 1000  # every sample the stand-in plays


class Loopback:
    """PyAudio and its loopback stream: sound plays from `start` to `end` seconds after the stream opens, and outside
    that nothing arrives. A read waits for its audio, as PortAudio's does. With `fail_at`, the stream fails once, that
    many seconds after it first opened, as when the audio device glitches; opening it again starts a new stream."""

    def __init__(self, start: float, end: float, fail_at: float | None = None):
        self.start, self.end = start, end
        self.fail_at = fail_at
        self.opens: list[float] = []
        self.opened = 0.0
        self.taken = 0
        self.errors: list[tuple[str, bool]] = []  # what the recorder reported: (message, fatal)

    def open(self, **_kw):
        self.opened = time.time()
        self.opens.append(self.opened)
        self.taken = 0
        return self

    def get_sample_size(self, _fmt):
        return 2

    def terminate(self):
        pass

    def played(self) -> int:
        t = time.time() - self.opened
        return int(max(0.0, min(t, self.end) - self.start) * RATE)

    def get_read_available(self) -> int:
        if self.fail_at is not None and time.time() - self.opens[0] >= self.fail_at:
            self.fail_at = None
            raise OSError("Unanticipated host error")
        return self.played() - self.taken

    def read(self, n, exception_on_overflow=False):
        give_up = time.time() + 15
        while self.get_read_available() < n:
            if time.time() > give_up:
                raise OSError("nothing played for 15 s")
            time.sleep(0.005)
        self.taken += n
        return np.full(n, SOUND, dtype=np.int16).tobytes()

    def stop_stream(self):
        pass

    def close(self):
        pass


@pytest.fixture
def record(tmp_path, monkeypatch):
    """Starts a one-second-segment recording of the stand-in; returns (recorder, segments queue, stand-in)."""

    def start(sound_from: float, sound_to: float, fail_at: float | None = None):
        loopback = Loopback(sound_from, sound_to, fail_at)
        monkeypatch.setattr(capture, "pyaudio", types.SimpleNamespace(PyAudio=lambda: loopback, paInt16=8))
        q = queue.Queue()
        device = {"index": 0, "name": "Speakers [Loopback]", "maxInputChannels": 1, "defaultSampleRate": RATE}
        rec = capture.LoopbackRecorder(1, tmp_path, q, device_getter=lambda _pa: device,
                                       on_error=lambda message, fatal: loopback.errors.append((message, fatal)))
        rec.start()
        return rec, q, loopback

    return start


def segments(q) -> list[tuple[np.ndarray, float]]:
    """Each segment handed to the transcriber: its samples and the wall-clock time it is stamped with."""
    out = []
    while not q.empty():
        path, start_wall = q.get_nowait()[:2]
        with wave.open(str(path), "rb") as wf:
            out.append((np.frombuffer(wf.readframes(wf.getnframes()), dtype=np.int16), start_wall))
    return out


def test_stop_keeps_the_segment_in_progress_after_the_sound_stops(record):
    """The call ends partway through a segment, so nothing plays any more, and then STOP is pressed: that segment
    goes to the transcriber at once, with every sample heard, rather than waiting for a sound that never comes."""
    rec, q, loopback = record(0.2, 1.4)
    time.sleep(2.0)
    pressed = time.time()
    rec.stop()
    assert time.time() - pressed < 1
    got = segments(q)
    assert sum(np.count_nonzero(s) for s, _ in got) == loopback.played() == int(1.2 * RATE)


def test_a_segment_after_silence_is_timed_from_when_its_sound_played(record):
    """Recording starts before anything plays (here the call starts 1.5 s in): its first lines are timed from when
    they were heard, not from when the segment began waiting for sound, and silence alone isn't transcribed."""
    rec, q, loopback = record(1.5, 2.8)
    time.sleep(3.0)
    rec.stop()
    got = segments(q)
    assert got and all(np.count_nonzero(s) for s, _ in got)
    samples, start_wall = got[0]
    heard_at = start_wall + np.flatnonzero(samples)[0] / RATE - loopback.opened
    assert abs(heard_at - 1.5) < 0.4


def test_a_stream_glitch_keeps_the_audio_heard_before_it(record):
    """The audio stream fails 0.6 s into a segment: what was heard until then is still a segment, timed from its own
    start, and the recorder reconnects and records on, as before."""
    rec, q, loopback = record(0.0, 60.0, fail_at=0.6)
    time.sleep(1.6)
    rec.stop()
    got = segments(q)
    assert [fatal for _, fatal in loopback.errors] == [False]  # a hiccup, not the end of the recording
    assert len(loopback.opens) == 2  # reconnected
    (before, before_start), (after, after_start) = got
    assert abs(before_start - loopback.opens[0]) < 0.1
    assert np.count_nonzero(before) >= 8 * 1024
    assert after_start >= loopback.opens[1] - 0.1 and np.count_nonzero(after)


def test_the_segment_in_progress_is_kept_when_the_recorded_program_closes(tmp_path, monkeypatch):
    """The program being recorded (a Discord call) closes partway through a segment: that segment is written and
    queued, as STOP does, before the recorder says the program closed, which stops the recording. It ends with the
    program's last sound: the audio in hand when the closing was noticed, and what proc-tap had still queued."""
    checks = []
    # Running at the first look, gone at the next: by then one piece is in hand and one is still queued.
    monkeypatch.setattr(capture.psutil, "pid_exists", lambda _pid: checks.append(_pid) or len(checks) == 1)
    monkeypatch.setattr(capture, "LIVENESS_CHECK_INTERVAL", 0)
    q = queue.Queue()
    reported = []
    rec = capture.ProcessLoopbackRecorder(10, tmp_path, q, pid=4321, on_error=lambda message, fatal: reported.append((fatal, q.qsize())))
    # The program's sound as proc-tap hands it over (48 kHz stereo float32): one second, then two half seconds.
    for seconds in (1, 0.5, 0.5):
        rec._raw_q.put(np.full(int(capture.PROC_TAP_SAMPLE_RATE * seconds) * capture.PROC_TAP_CHANNELS, 0.5, dtype=np.float32).tobytes())
    started = time.time()
    accumulating = threading.Thread(target=rec._accumulate, daemon=True)
    accumulating.start()
    accumulating.join(5)
    assert not accumulating.is_alive()
    assert len(checks) == 2
    assert reported == [(True, 1)]  # said once the segment was queued
    path, start_wall = q.get_nowait()
    with wave.open(str(path), "rb") as wf:
        assert wf.getnframes() == 2 * capture.PROC_TAP_SAMPLE_RATE
    assert abs(start_wall - started) < 0.5
