"""WASAPI loopback audio capture, chunked to rolling WAV files.

Two capture paths: `LoopbackRecorder` captures the full default output
device mix; `ProcessLoopbackRecorder` isolates a single process's audio via
Windows' WASAPI process-loopback API (AUDIOCLIENT_ACTIVATION_PARAMS /
PROCESS_LOOPBACK), wrapped by the third-party `proc-tap` package rather than
hand-rolled here. `make_recorder()` is the single entry point that picks
between them and reports which one it actually built.

From AutoScript 4.0.8 (MIT). VoxWorks changes: the module imports on any platform (capture itself is
Windows-only), VoxWorks' own windows are left out of the program list, recorders report peak levels
through an optional on_level(source, peak) callback for the app's meters, and `LoopbackRecorder` keeps time through
silence (see `_next_buffer`), so STOP saves the segment in progress and sound after a silence is timed when it played.
The segment in progress is also kept when the audio stream fails (before reconnecting) and when the recorded program
closes.
"""
import ctypes
import os
import queue
import sys
import threading
import time
import wave
from ctypes import wintypes
from pathlib import Path

import numpy as np
import psutil

try:
    import pyaudiowpatch as pyaudio
except Exception:      # not on Windows, or the native library failed to load
    pyaudio = None

try:
    from proctap import ProcessAudioCapture
    PROC_TAP_AVAILABLE = True
except Exception:      # broad on purpose - a native-extension load failure can surface as OSError
    PROC_TAP_AVAILABLE = False

# proc-tap always delivers this fixed format regardless of the source
# device - it's not derived per-capture the way LoopbackRecorder's is.
PROC_TAP_SAMPLE_RATE = 48000
PROC_TAP_CHANNELS = 2
PROC_TAP_BYTES_PER_FRAME = PROC_TAP_CHANNELS * 4  # float32

# WASAPI loopback delivers nothing while no program plays sound. Audio still missing this many seconds after it was
# due is silence (while anything plays it arrives every ~21 ms, at most ~33 ms apart, measured on a Realtek output).
LOOPBACK_SILENCE_AFTER = 0.2
# How often the wait for loopback audio looks again, and for STOP.
LOOPBACK_POLL = 0.01

_user32 = ctypes.windll.user32 if sys.platform == "win32" else None
_GWL_EXSTYLE = -20
_WS_EX_TOOLWINDOW = 0x00000080
_GW_OWNER = 4

# shell/system windows that technically pass the visible-top-level-window
# check but aren't apps a user would pick as a call target
_EXCLUDED_TITLES = {"Program Manager", "Windows Input Experience"}
_EXCLUDED_PROCESSES = {"searchhost.exe", "shellexperiencehost.exe", "textinputhost.exe",
                        "startmenuexperiencehost.exe", "systemsettings.exe",
                        "applicationframehost.exe",
                        # VoxWorks itself and its engine
                        "voxworks.exe", "voxworks-engine.exe"}


def _is_as_process(proc: psutil.Process) -> bool:
    """Whether `proc` belongs to AutoScript or its legacy executable name."""
    try:
        if proc.name().casefold() in {"autoscript.exe", "cdct.exe"}:
            return True
        command = " ".join(proc.cmdline()).casefold()
    except (psutil.NoSuchProcess, psutil.AccessDenied):
        return False
    return "discordcalltranscriber" in command and "gui.py" in command


def list_open_windows() -> list[tuple[str, str, int]]:
    """Enumerates visible top-level windows with a taskbar presence.

    Returns a sorted list of (window_title, process_name, pid) tuples, deduped
    by process name (keeps whichever window/pid was seen first per process -
    a second window of an already-seen exe, e.g. a second browser window, is
    not offered as a separate target). Excludes every AutoScript instance plus
    common shell/system windows.

    The pid is the *main window's* owning process, which for multi-process
    apps (browsers, Discord) is not necessarily the process actually playing
    audio - but Windows' PROCESS_LOOPBACK capture defaults to including the
    whole descendant process tree of the pid it's given, so targeting this
    pid still isolates the right audio in practice (verified against a real
    multi-process Chromium instance; see autoscript_proctap_spike memory).
    """
    if _user32 is None:
        return []
    results: dict[str, tuple[str, int]] = {}
    own_pid = os.getpid()

    @ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)
    def callback(hwnd, _lparam):
        if not _user32.IsWindowVisible(hwnd):
            return True
        if _user32.GetWindow(hwnd, _GW_OWNER) != 0:
            return True
        ex_style = _user32.GetWindowLongW(hwnd, _GWL_EXSTYLE)
        if ex_style & _WS_EX_TOOLWINDOW:
            return True

        length = _user32.GetWindowTextLengthW(hwnd)
        if length == 0:
            return True
        buf = ctypes.create_unicode_buffer(length + 1)
        _user32.GetWindowTextW(hwnd, buf, length + 1)
        title = buf.value.strip()
        # The target selector itself is part of AutoScript's UI. Its main window
        # and transient settings/dropdown windows must never be offered as
        # audio-capture targets, even when a launcher process owns them.
        if not title or title in _EXCLUDED_TITLES or title.casefold().startswith(("autoscript", "cdct", "voxworks")):
            return True

        pid = wintypes.DWORD()
        _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value == own_pid:
            return True
        try:
            proc = psutil.Process(pid.value)
            pname = proc.name()
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            return True
        if _is_as_process(proc) or pname.lower() in _EXCLUDED_PROCESSES:
            return True

        results.setdefault(pname, (title, pid.value))
        return True

    _user32.EnumWindows(callback, 0)
    return sorted(
        ((title, pname, pid) for pname, (title, pid) in results.items()),
        key=lambda kv: kv[0].lower(),
    )


def process_running(name: str) -> bool:
    target = name.strip().lower()
    if not target:
        return False
    if not target.endswith(".exe"):
        target += ".exe"
    for proc in psutil.process_iter(["name"]):
        try:
            if proc.info["name"] and proc.info["name"].lower() == target:
                return True
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue
    return False


def get_default_loopback_device(pa: "pyaudio.PyAudio") -> dict:
    wasapi_info = pa.get_host_api_info_by_type(pyaudio.paWASAPI)
    default_speakers = pa.get_device_info_by_index(wasapi_info["defaultOutputDevice"])

    if not default_speakers.get("isLoopbackDevice"):
        for loopback in pa.get_loopback_device_info_generator():
            if default_speakers["name"] in loopback["name"]:
                default_speakers = loopback
                break
        else:
            raise RuntimeError(
                "Could not find a loopback-capable match for the default output "
                f"device ({default_speakers['name']}). Is WASAPI available?"
            )
    return default_speakers


def get_default_microphone_device(pa: "pyaudio.PyAudio") -> dict:
    """Return Windows' current default input device for optional mic capture."""
    wasapi_info = pa.get_host_api_info_by_type(pyaudio.paWASAPI)
    device_index = wasapi_info.get("defaultInputDevice")
    if device_index is None or device_index < 0:
        raise RuntimeError("No default microphone is available")
    microphone = pa.get_device_info_by_index(device_index)
    if microphone.get("maxInputChannels", 0) < 1:
        raise RuntimeError("The default microphone has no input channels")
    return microphone


MAX_CONSECUTIVE_STREAM_ERRORS = 5


class LoopbackRecorder:
    """Records the default output device in rolling chunks, one WAV file per chunk.

    Each finished chunk (path, wall_clock_start) is pushed onto `chunk_queue`.
    A transient WASAPI read error (e.g. the audio session briefly going
    inactive) reopens the stream and keeps going rather than silently killing
    the recording thread. `on_error(message, fatal)` - if given - is called
    for both transient hiccups and, if retries are exhausted, the final
    give-up; `fatal=True` means the recorder has stopped itself.
    """

    def __init__(
        self,
        chunk_seconds: int,
        out_dir: Path,
        chunk_queue: "queue.Queue",
        on_error=None,
        device_getter=get_default_loopback_device,
        chunk_prefix: str = "chunk",
        speaker_label: str | None = None,
        on_level=None,
    ):
        self.chunk_seconds = chunk_seconds
        self.on_level = on_level
        self.out_dir = out_dir
        self.chunk_queue = chunk_queue
        self.on_error = on_error
        self.chunk_prefix = chunk_prefix
        self.speaker_label = speaker_label
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._pa = pyaudio.PyAudio()
        self.device = device_getter(self._pa)

    def start(self):
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def stop(self):
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=self.chunk_seconds + 10)
        # _pa.terminate() happens inside _run()'s own finally block, so it
        # runs exactly once regardless of whether the thread stopped because
        # of this or because it gave up on its own after repeated errors.

    def _open_stream(self):
        device = self.device
        return self._pa.open(
            format=pyaudio.paInt16,
            channels=device["maxInputChannels"],
            rate=int(device["defaultSampleRate"]),
            input=True,
            input_device_index=device["index"],
            frames_per_buffer=1024,
        )

    def _next_buffer(self, stream, frames: int, due: float) -> "bytes | None":
        """The next `frames` of audio, or None once the recording stops; `due` (time.monotonic()) is when they will
        all have played.

        While no program plays sound, WASAPI loopback delivers nothing at all, so a plain read waited for the next
        sound however long that took: STOP then couldn't save the segment in progress (its last lines were lost),
        and the segment's start was stamped before the silence instead of when its sound played. Here the wait looks
        for STOP, and audio still missing LOOPBACK_SILENCE_AFTER s after it was due is silence: whatever did arrive is
        returned, short, and the caller fills the rest of the buffer with zeros."""
        while True:
            available = stream.get_read_available()
            if available >= frames:
                return stream.read(frames, exception_on_overflow=False)
            if self._stop.is_set():
                return None
            if time.monotonic() >= due + LOOPBACK_SILENCE_AFTER:
                return stream.read(available, exception_on_overflow=False) if available else b""
            time.sleep(LOOPBACK_POLL)

    def _run(self):
        device = self.device
        channels = device["maxInputChannels"]
        rate = int(device["defaultSampleRate"])
        frames_per_buffer = 1024
        buffer_bytes = frames_per_buffer * channels * self._pa.get_sample_size(pyaudio.paInt16)

        stream = self._open_stream()
        consecutive_errors = 0

        try:
            while not self._stop.is_set():
                chunk_start_wall = time.time()
                chunk_start = time.monotonic()
                frames = []
                heard = False
                frames_needed = int(rate * self.chunk_seconds / frames_per_buffer)
                read_error = None
                for i in range(frames_needed):
                    if self._stop.is_set():
                        break
                    try:
                        data = self._next_buffer(stream, frames_per_buffer, chunk_start + (i + 1) * frames_per_buffer / rate)
                    except Exception as exc:
                        read_error = exc
                        break
                    if data is None:
                        break
                    # Silence fills what didn't play, so the segment keeps time with the clock it is stamped by.
                    frames.append(data.ljust(buffer_bytes, b"\0"))
                    if data:
                        heard = True
                        if self.on_level:
                            samples = np.frombuffer(data, dtype=np.int16)
                            self.on_level(float(np.abs(samples).max()) / 32768.0 if samples.size else 0.0)

                # Nothing played (or nothing was recorded before STOP): no segment, as when the read waited for sound.
                # What was heard is a segment also when the stream failed partway through it; it reconnects below.
                if heard:
                    chunk_path = self.out_dir / f"{self.chunk_prefix}_{time.time_ns()}.wav"
                    with wave.open(str(chunk_path), "wb") as wf:
                        wf.setnchannels(channels)
                        wf.setsampwidth(self._pa.get_sample_size(pyaudio.paInt16))
                        wf.setframerate(rate)
                        wf.writeframes(b"".join(frames))

                    item = (chunk_path, chunk_start_wall)
                    if self.speaker_label:
                        item += (self.speaker_label,)
                    self.chunk_queue.put(item)

                if read_error is not None:
                    consecutive_errors += 1
                    if self.on_error:
                        self.on_error(f"Audio stream hiccup, reconnecting... ({read_error})", False)
                    try:
                        stream.stop_stream()
                        stream.close()
                    except Exception:
                        pass
                    if consecutive_errors > MAX_CONSECUTIVE_STREAM_ERRORS:
                        if self.on_error:
                            self.on_error(
                                "Audio capture failed repeatedly and stopped - "
                                "restart the recording to try again.",
                                True,
                            )
                        return
                    time.sleep(0.5)
                    try:
                        stream = self._open_stream()
                    except Exception as exc2:
                        if self.on_error:
                            self.on_error(f"Could not reopen audio stream: {exc2}", False)
                        time.sleep(1)
                    continue

                consecutive_errors = 0
        finally:
            try:
                stream.stop_stream()
                stream.close()
            except Exception:
                pass
            try:
                self._pa.terminate()
            except Exception:
                pass


class MicrophoneRecorder(LoopbackRecorder):
    """Captures the default microphone in parallel with call/system audio."""

    def __init__(self, chunk_seconds: int, out_dir: Path, chunk_queue: "queue.Queue", on_error=None, on_level=None):
        super().__init__(
            chunk_seconds, out_dir, chunk_queue, on_error=on_error, on_level=on_level,
            device_getter=get_default_microphone_device, chunk_prefix="microphone",
            speaker_label="You",
        )


class CombinedRecorder:
    """Starts and stops several compatible audio sources as one recording."""

    def __init__(self, *recorders):
        self.recorders = recorders

    def start(self):
        started = []
        try:
            for recorder in self.recorders:
                recorder.start()
                started.append(recorder)
        except Exception:
            for recorder in reversed(started):
                try:
                    recorder.stop()
                except Exception:
                    pass
            raise

    def stop(self):
        for recorder in reversed(self.recorders):
            recorder.stop()


# How often the accumulator checks whether the target process has exited.
# proc-tap's backend never surfaces this on its own - it just keeps streaming
# silence forever for a dead/nonexistent pid (verified empirically, see
# autoscript_proctap_spike memory) - so this is the only way to detect it.
LIVENESS_CHECK_INTERVAL = 2.0


class ProcessLoopbackRecorder:
    """Records a single process's audio (via `proc-tap`'s WASAPI process-
    loopback backend) in rolling chunks, mirroring `LoopbackRecorder`'s
    public surface so callers don't need to know which one they have.

    proc-tap's own callback runs on its internal capture thread and must
    stay cheap (no file I/O) - it just hands raw float32 PCM off to a queue
    that a separate accumulator thread turns into chunk_seconds-sized WAV
    files, same shape as `LoopbackRecorder._run()`.
    """

    def __init__(
        self,
        chunk_seconds: int,
        out_dir: Path,
        chunk_queue: "queue.Queue",
        pid: int,
        on_error=None,
        on_level=None,
    ):
        self.chunk_seconds = chunk_seconds
        self.out_dir = out_dir
        self.chunk_queue = chunk_queue
        self.pid = pid
        self.on_error = on_error
        self.on_level = on_level
        self._raw_q: "queue.SimpleQueue" = queue.SimpleQueue()
        self._first_data = threading.Event()
        self._stop = threading.Event()
        self._tap: "ProcessAudioCapture | None" = None
        self._accum_thread: "threading.Thread | None" = None

    def _on_data(self, pcm: bytes, _frames: int):
        self._first_data.set()
        self._raw_q.put(pcm)

    def probe(self, timeout: float) -> bool:
        """Starts the real tap + accumulator, blocks up to `timeout`s for the
        first callback. False (or an exception raised out of here) means the
        caller must `.stop()` this and fall back."""
        self._tap = ProcessAudioCapture(pid=self.pid, on_data=self._on_data, resample_quality="best")
        self._tap.start()
        self._accum_thread = threading.Thread(target=self._accumulate, daemon=True)
        self._accum_thread.start()
        return self._first_data.wait(timeout)

    def start(self):
        if self._tap is None:
            self.probe(timeout=0)

    def stop(self):
        self._stop.set()
        try:
            if self._tap is not None:
                self._tap.close()
        except Exception:
            pass
        if self._accum_thread:
            self._accum_thread.join(timeout=self.chunk_seconds + 10)

    def _write_chunk(self, raw_bytes: bytes, chunk_start_wall: float):
        float_samples = np.frombuffer(raw_bytes, dtype=np.float32)
        clipped = np.clip(float_samples, -1.0, 1.0)
        int16_samples = (clipped * 32767.0).astype(np.int16)

        chunk_path = self.out_dir / f"chunk_{int(chunk_start_wall)}.wav"
        with wave.open(str(chunk_path), "wb") as wf:
            wf.setnchannels(PROC_TAP_CHANNELS)
            wf.setsampwidth(2)
            wf.setframerate(PROC_TAP_SAMPLE_RATE)
            wf.writeframes(int16_samples.tobytes())

        self.chunk_queue.put((chunk_path, chunk_start_wall))

    def _accumulate(self):
        bytes_needed = int(PROC_TAP_SAMPLE_RATE * self.chunk_seconds) * PROC_TAP_BYTES_PER_FRAME
        buf = bytearray()
        chunk_start_wall = time.time()
        last_liveness_check = time.time()
        closed = False

        while not self._stop.is_set():
            try:
                pcm = self._raw_q.get(timeout=0.5)
            except queue.Empty:
                pcm = None

            now = time.time()
            if now - last_liveness_check >= LIVENESS_CHECK_INTERVAL:
                last_liveness_check = now
                if not psutil.pid_exists(self.pid):
                    # The audio already handed over is the end of the program's sound: keep it, with whatever is
                    # still queued (proc-tap may have added silence after the program closed, which is harmless).
                    if pcm is not None:
                        buf.extend(pcm)
                    while True:
                        try:
                            buf.extend(self._raw_q.get_nowait())
                        except queue.Empty:
                            break
                    closed = True
                    break

            if pcm is None:
                continue

            buf.extend(pcm)
            if self.on_level:
                samples = np.frombuffer(pcm, dtype=np.float32)
                self.on_level(min(1.0, float(np.abs(samples).max())) if samples.size else 0.0)
            if len(buf) >= bytes_needed:
                chunk_bytes = bytes(buf[:bytes_needed])
                del buf[:bytes_needed]
                self._write_chunk(chunk_bytes, chunk_start_wall)
                chunk_start_wall = time.time()

        # mirrors LoopbackRecorder._run()'s behavior of flushing a final
        # partial chunk on a clean stop rather than discarding it; the same
        # when the program closed, before saying so (which stops the recording)
        if buf:
            self._write_chunk(bytes(buf), chunk_start_wall)
        if closed and self.on_error:
            self.on_error(
                "The program being captured has closed - stopped recording its audio.",
                True,
            )


def make_recorder(
    chunk_seconds: int,
    out_dir: Path,
    chunk_queue: "queue.Queue",
    target_pid: "int | None" = None,
    on_error=None,
    probe_timeout: float = 2.5,
    include_microphone: bool = False,
    microphone_only: bool = False,
    on_level=None,
):
    """Single construction path for both recorder types.

    Returns (recorder, mode, reason): mode is "process", "full", or
    "microphone"; reason is
    None on success, else a short human-readable string explaining why
    per-process isolation wasn't used, for the caller to show the user
    before silently falling back to full-device capture.
    """
    # on_level(source, peak): source is "call" for the program or device, "mic" for the microphone.
    call_level = (lambda peak: on_level("call", peak)) if on_level else None
    mic_level = (lambda peak: on_level("mic", peak)) if on_level else None

    def with_microphone(recorder, mode: str, reason: str | None):
        if not include_microphone:
            return recorder, mode, reason
        microphone = MicrophoneRecorder(chunk_seconds, out_dir, chunk_queue, on_error=on_error, on_level=mic_level)
        return CombinedRecorder(recorder, microphone), mode, reason

    # Voice-note mode intentionally never opens a loopback or process-audio
    # source. It uses the same default microphone and chunk metadata as the
    # optional call microphone, so the transcriber continues to label lines
    # as "You" without needing a separate transcription path.
    if microphone_only:
        return MicrophoneRecorder(chunk_seconds, out_dir, chunk_queue, on_error=on_error, on_level=mic_level), "microphone", None

    if target_pid is None:
        return with_microphone(
            LoopbackRecorder(chunk_seconds, out_dir, chunk_queue, on_error=on_error, on_level=call_level), "full", None
        )

    if not PROC_TAP_AVAILABLE:
        return with_microphone(
            LoopbackRecorder(chunk_seconds, out_dir, chunk_queue, on_error=on_error, on_level=call_level),
            "full", "per-process capture unavailable on this build",
        )

    candidate = ProcessLoopbackRecorder(chunk_seconds, out_dir, chunk_queue, target_pid, on_error=on_error, on_level=call_level)
    try:
        if candidate.probe(probe_timeout):
            return with_microphone(candidate, "process", None)
        reason = "no audio activity detected from that program"
    except Exception as exc:
        reason = str(exc)

    try:
        candidate.stop()
    except Exception:
        pass
    return with_microphone(
        LoopbackRecorder(chunk_seconds, out_dir, chunk_queue, on_error=on_error, on_level=call_level), "full", reason
    )
