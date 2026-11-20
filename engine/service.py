"""VoxWorks' engine: AutoScript's capture, transcription, encryption and plugins behind a JSON-lines protocol.

The app starts this program and talks to it over stdin and stdout, one JSON object per line (the protocol is in
src/shared/protocol.ts in the app). Requests are {id, cmd, args}; answers are {id, ok, result | error}; events are
{event, ...}. The engine ends when stdin closes, after finishing any recording it is writing.

Usage: voxworks-engine --data-dir <folder> [--plugins-dir <folder>] [--app-version <x.y.z>] [--autoscript-dir <folder>]
"""
from __future__ import annotations

import argparse
import json
import os
import queue
import secrets
import sys
import threading
import time
import traceback
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from pathlib import Path

import testing
from library import Library, LibraryError, Origins, export_text, parse_text
from plugin_api import PLUGIN_API_VERSION
from transcript_security import EncryptedLog, TokenVault, decrypt, new_token, transcript_id

PROTOCOL_VERSION = 1
SYSTEM_OUTPUT = "System output"
LEVEL_INTERVAL = 1 / 15
COMMAND_POLL = 0.02
CANCELLED = "The recording was cancelled before it started."


class EngineError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def safe_stem(label: str) -> str:
    """AutoScript's _safe_filename_stem."""
    import re

    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", label).strip(" ._")
    return cleaned[:80] or "SystemAudio"


MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]


def file_stamp(d: datetime) -> str:
    # AutoScript uses strftime("%d%b%y_%H%M%S").upper(); spelled out so the month is English on every locale.
    return f"{d.day:02d}{MONTHS[d.month - 1]}{d.year % 100:02d}_{d.hour:02d}{d.minute:02d}{d.second:02d}"


class Writer:
    """One JSON object per line on stdout, from any thread."""

    def __init__(self, stream):
        self.stream = stream
        self.lock = threading.Lock()

    def send(self, msg: dict) -> None:
        data = json.dumps(msg, ensure_ascii=False) + "\n"
        with self.lock:
            try:
                self.stream.write(data)
                self.stream.flush()
            except (OSError, ValueError):
                pass


class PlainLog:
    """A plain .md transcript, written the way AutoScript writes one (text mode, so CRLF on Windows)."""

    def __init__(self, path: Path, header: str):
        self.path = path
        self.text = header
        self._lock = threading.Lock()
        path.write_text(header, encoding="utf-8")

    def append(self, line: str) -> None:
        with self._lock:
            self.text += line + "\n"
            with open(self.path, "a", encoding="utf-8") as f:
                f.write(line + "\n")


class SegmentQueue(queue.Queue):
    """The chunk queue between recorders and the transcriber. Tells the recording when a segment ends."""

    def __init__(self, on_put):
        super().__init__()
        self.on_put = on_put

    def put(self, item, block=True, timeout=None):
        self.on_put(item)
        super().put(item, block, timeout)


class Recording:
    def __init__(self, svc: "Service", args: dict):
        self.svc = svc
        self.args = args
        self.mode = args.get("mode")
        self.chunk = max(3, min(60, int(args.get("chunk_seconds") or 10)))
        self.encrypted = bool(args.get("encrypted", True))
        self.started_wall = time.time()
        self.recorder = None
        self.worker = None
        self.log = None
        self.path: Path | None = None
        self.record_id = ""
        self.segment = 1
        self.segment_start = time.time()
        self.chunk_segments: dict[str, int] = {}
        self.levels = {"call": 0.0, "mic": 0.0}
        self.levels_lock = threading.Lock()
        self.marks: list[dict] = []
        self.last_text = ""
        self.stopping = threading.Event()
        self.stopped = threading.Event()
        self.device = "cpu"
        self.saved_meta: dict | None = None
        self.primary_label = "You" if self.mode == "notes" else None
        # STOP while starting (Service.cancel_start) sets cancelled; once live, STOP stops and saves instead. live
        # changes under the service's rec_lock. start_done: start() has returned, whichever way.
        self.cancelled = threading.Event()
        self.live = False
        self.start_done = threading.Event()
        self.recording = False
        # STOP, a window close, --quit, a failed audio device and the app closing the engine's input can all stop it
        # at once: the first does the saving, the others wait for it and answer with its result.
        self.stop_lock = threading.Lock()

    # ---- start ----

    def start(self) -> dict:
        a = self.args
        folder = Path(a.get("folder") or "")
        if not a.get("folder"):
            raise EngineError("no_folder", "Choose a transcripts folder in Settings first.")
        folder.mkdir(parents=True, exist_ok=True)
        if self.mode not in ("device", "notes"):
            raise EngineError("bad_mode", "Pick Device or Notes.")
        target = a.get("target")
        consent = a.get("consent_at")
        if self.mode == "device" and not consent:
            raise EngineError("consent_required", "Confirm that everyone was told before recording a call.")
        if self.mode == "device" and not target:
            raise EngineError("no_target", "Pick a program to record.")
        with self.svc.rec_lock:
            self._end_if_cancelled()
            self.svc.status("starting")
        # What the start is doing, for the app's status line: opening the audio takes seconds on some PCs.
        self.svc.send({"event": "start_step", "step": "audio"})
        chunks = self.svc.chunks_dir
        chunks.mkdir(parents=True, exist_ok=True)
        q = SegmentQueue(self._on_chunk)
        pid = None
        if self.mode == "device" and target != SYSTEM_OUTPUT:
            pid = self.svc.pid_of(target)
            if pid is None:
                raise EngineError("target_gone", f"{target} isn't running any more. Pick another program.")
        on_level = self._on_level
        if testing.enabled():
            recorder, how, reason = testing.make_recorder(self.chunk, chunks, q, "microphone" if self.mode == "notes" else "device", bool(a.get("mic")), on_level)
        else:
            if not self.svc.can_capture:
                raise EngineError("capture_unsupported", "Recording needs Windows. This engine can still open, unlock and export transcripts.")
            from capture import make_recorder

            try:
                recorder, how, reason = make_recorder(
                    self.chunk, chunks, q, target_pid=pid, on_error=self._on_capture_error,
                    include_microphone=self.mode == "device" and bool(a.get("mic")), microphone_only=self.mode == "notes", on_level=on_level,
                )
            except Exception as exc:
                raise EngineError("capture_failed", f"Couldn't start capturing audio: {exc}")
        self.recorder = recorder
        self._end_if_cancelled()
        opening_note = ""
        if how == "full" and pid is not None:
            # Process isolation failed. AutoScript asks before capturing everything; so does the app.
            if not a.get("allow_full"):
                try:
                    recorder.stop()
                except Exception:
                    pass
                raise EngineError("isolation_failed", f"Couldn't record {target} on its own ({reason}).")
            opening_note = f"**[Capturing full system output — could not isolate {safe_stem(target.removesuffix('.exe'))} ({reason})]**\n\n"
        self.svc.send({"event": "start_step", "step": "model"})
        try:
            model, device = self.svc.model(a.get("model") or "small")
        except Exception as exc:
            self._end_if_cancelled()  # cancelled meanwhile: that's the answer, not the model
            try:
                recorder.stop()
            except Exception:
                pass
            raise EngineError("model_failed", f"The speech model couldn't load: {exc}")
        self.device = device
        # The last point STOP cancels the start: from here on it stops and saves the recording.
        with self.svc.rec_lock:
            self.live = not self.cancelled.is_set()
        self._end_if_cancelled()
        # File name and header, as AutoScript writes them.
        when = datetime.fromtimestamp(self.started_wall)
        label = "Voice Note" if self.mode == "notes" else (SYSTEM_OUTPUT.replace(" ", "") if target == SYSTEM_OUTPUT else target.removesuffix(".exe").removesuffix(".EXE"))
        if target == SYSTEM_OUTPUT:
            label = "SystemAudio"
        path = folder / f"{safe_stem(label)}_{file_stamp(when)}{'.asenc' if self.encrypted else '.md'}"
        n = 2
        while path.exists():
            path = folder / f"{safe_stem(label)}_{file_stamp(when)}_{n}{'.asenc' if self.encrypted else '.md'}"
            n += 1
        title = "Voice Note" if self.mode == "notes" else "Transcript"
        disclosure = ""
        if self.mode == "device" and consent:
            disclosure = f"**[Operator confirmed participants were informed before recording at {local_time(consent)}.]**\n\n"
        header = f"## {title} — {date.fromtimestamp(self.started_wall).isoformat()}\n\n" + disclosure + opening_note
        if self.encrypted:
            token = new_token()
            self.record_id = secrets.token_urlsafe(16)
            self.svc.vault.save(self.record_id, token)
            self.log = EncryptedLog(path, token, self.record_id, header)
        else:
            self.record_id = self.svc.library.record_id(path)
            self.log = PlainLog(path, header)
        self.path = path
        self.svc.library.live_path = path
        from scribe_worker import ScribeWorker

        self.worker = ScribeWorker(model, q, path, delete_chunks=not a.get("keep_audio"), write_line=self.log.append, on_text=self._on_text, on_chunk_done=self._on_chunk_done, on_error=self._on_transcribe_error)
        try:
            recorder.start()
            self.worker.start()
        except Exception as exc:
            try:
                recorder.stop()
            except Exception:
                pass
            path.unlink(missing_ok=True)
            self.svc.library.live_path = None
            raise EngineError("capture_failed", f"Couldn't start capturing audio: {exc}")
        self.segment_start = time.time()
        self.recording = True
        threading.Thread(target=self._tick, daemon=True).start()
        self.svc.status("recording", record_id=self.record_id, path=str(path), device=device)
        self.svc.send({"event": "segment", "n": 1, "state": "recording", "seconds": 0})
        what = "the microphone" if self.mode == "notes" else ("everything you hear" if target == SYSTEM_OUTPUT else f"{target} ({'on its own' if how == 'process' else 'full system output'})")
        self.svc.log("scribe", f"Recording {what} with the {a.get('model') or 'small'} model on {device.upper()}")
        return {"record_id": self.record_id, "path": str(path)}

    def _end_if_cancelled(self) -> None:
        """STOP pressed while starting: close the audio opened so far and end the start. The service has already set
        this recording aside and told the app, and no transcript file exists yet."""
        if not self.cancelled.is_set():
            return
        if self.recorder is not None:
            try:
                self.recorder.stop()
            except Exception:
                pass
        raise EngineError("cancelled", CANCELLED)

    # ---- live ----

    def _on_level(self, source: str, peak: float) -> None:
        with self.levels_lock:
            self.levels[source] = max(self.levels[source], peak)

    def _tick(self) -> None:
        last_second = time.time()
        while not self.stopping.is_set():
            time.sleep(LEVEL_INTERVAL)
            with self.levels_lock:
                levels, self.levels = self.levels, {"call": 0.0, "mic": 0.0}
            self.svc.send({"event": "levels", "call": round(levels["call"], 3), "mic": round(levels["mic"], 3)})
            now = time.time()
            if now - last_second >= 1:
                last_second = now
                self.svc.send({"event": "segment", "n": self.segment, "state": "recording", "seconds": round(now - self.segment_start)})
        self.svc.send({"event": "levels", "call": 0, "mic": 0})

    def _on_chunk(self, item) -> None:
        path, _start, *meta = item
        label = meta[0] if meta else None
        if label != self.primary_label:
            return
        n = self.segment
        self.chunk_segments[str(path)] = n
        self.svc.send({"event": "segment", "n": n, "state": "transcribing", "seconds": round(time.time() - self.segment_start)})
        self.segment += 1
        self.segment_start = time.time()
        if not self.stopping.is_set():
            self.svc.send({"event": "segment", "n": self.segment, "state": "recording", "seconds": 0})

    def _on_chunk_done(self, path: Path, took: float) -> None:
        n = self.chunk_segments.pop(str(path), None)
        if n is not None:
            self.svc.send({"event": "segment", "n": n, "state": "done", "seconds": round(took, 1)})

    def _on_transcribe_error(self, path: Path, exc: Exception) -> None:
        n = self.chunk_segments.get(str(path))
        what = f"Segment {n}" if n is not None else "A segment"
        message = f"{what} couldn't be transcribed: {type(exc).__name__}: {exc}"
        self.svc.log("scribe", message)
        self.svc.send({"event": "line", "t": max(0, int(time.time() - self.started_wall)), "speaker": "system", "text": message})

    def _on_text(self, wall: float, label: str | None, text: str) -> None:
        self.last_text = text
        speaker = "you" if label == "You" else (label or "call")
        self.svc.send({"event": "line", "t": max(0, int(wall - self.started_wall)), "speaker": speaker, "text": text})

    def _on_capture_error(self, message: str, fatal: bool) -> None:
        if not fatal:
            self.svc.log("capture", message)
            return
        try:
            self.log.append(f"**[{message}]**")
        except Exception:
            pass
        self.svc.send({"event": "error", "code": "capture_stopped", "message": message})
        threading.Thread(target=self.svc.stop_recording, daemon=True).start()

    def mark(self, label: str | None) -> dict:
        now = time.time()
        stamp = time.strftime("%H:%M:%S", time.localtime(now))
        text = (label or "").strip() or (self.last_text[:60] if self.last_text else "Mark")
        self.log.append(f"**[MARK {stamp}]** {text}")
        mark = {"t": max(0, int(now - self.started_wall)), "label": text}
        self.marks.append(mark)
        return mark

    # ---- stop ----

    def stop(self) -> dict | None:
        self.start_done.wait()  # STOP just as the start finishes waits for it
        if not self.recording:
            return None  # the start failed, and said why
        if self.stopped.is_set():
            return self.saved_meta or {}
        with self.stop_lock:
            if self.stopped.is_set():
                return self.saved_meta or {}
            self.stopping.set()
            self.svc.status("stopping", record_id=self.record_id, path=str(self.path))
            if self.recorder is not None:
                try:
                    self.recorder.stop()  # flushes the last partial segment
                except Exception as exc:
                    self.svc.log("capture", f"Stopping capture: {exc}")
            if self.worker is not None:
                self.worker.stop(drain=True)
            self.svc.library.live_path = None
            self.svc.library.forget(self.path)
            meta = self.svc.library.meta(self.path)
            self.saved_meta = meta
            self.stopped.set()
            self.svc.log("scribe", f"Saved {self.path.name}")
            self.svc.send({"event": "saved", "meta": meta})
            self.svc.status("idle")
            return meta


def local_time(iso: str) -> str:
    """The app sends ISO times (UTC); transcripts store local time like AutoScript: YYYY-MM-DD HH:MM:SS."""
    try:
        d = datetime.fromisoformat(iso.replace("Z", "+00:00"))
        if d.tzinfo is not None:
            d = d.astimezone().replace(tzinfo=None)
        return d.strftime("%Y-%m-%d %H:%M:%S")
    except ValueError:
        return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


class Service:
    def __init__(self, data_dir: Path, plugins_dir: Path | None, app_version: str, writer: Writer, autoscript_dir: Path | None = None):
        self.data_dir = data_dir
        self.app_version = app_version
        self.writer = writer
        self.vault = TokenVault(data_dir / "transcript-tokens.json")
        self.origins = Origins(data_dir / "vault-origins.json")
        # AutoScript's folder: its vault is read (never written) for transcripts that AutoScript or its plugins made.
        self.autoscript_dir = autoscript_dir or Path(os.environ.get("APPDATA", str(Path.home()))) / "AutoScript"
        self.autoscript_vault = TokenVault(self.autoscript_dir / "transcript-tokens.json")
        self.library = Library(self.vault, self.origins, self.autoscript_vault)
        self.chunks_dir = data_dir / "chunks"
        self.logs: deque = deque(maxlen=300)
        self.rec: Recording | None = None
        self.rec_lock = threading.Lock()
        self.models: dict[str, tuple] = {}
        self.models_lock = threading.Lock()
        self.can_capture = sys.platform == "win32"
        self.plugins_dir = plugins_dir
        self.plugin_manager = None
        self.plugin_folder: Path | None = None
        self.plugins_lock = threading.RLock()
        self._clean_chunks()

    # ---- output ----

    def send(self, msg: dict) -> None:
        self.writer.send(msg)

    def log(self, source: str, text: str) -> None:
        line = {"time": datetime.now().astimezone().isoformat(), "source": source, "text": text}
        self.logs.append(line)
        self.send({"event": "log", **line})

    def status(self, state: str, **extra) -> None:
        self.send({"event": "status", "state": state, **{k: v for k, v in extra.items() if v is not None}})

    def _clean_chunks(self) -> None:
        # Leftover chunks from a crash; AutoScript deletes them at start too.
        if self.chunks_dir.is_dir():
            for p in self.chunks_dir.glob("*.wav"):
                try:
                    p.unlink()
                except OSError:
                    pass

    # ---- helpers ----

    def model(self, size: str):
        size = size if size in ("tiny", "base", "small", "medium") else "small"
        with self.models_lock:
            if size not in self.models:
                self.log("scribe", f"Loading the {size} speech model (the first time, it downloads)")
                self.models[size] = testing.load_model(size) if testing.enabled() or os.environ.get("SCRIBE_TEST_MODEL") else self._load_real(size)
            return self.models[size]

    def _load_real(self, size: str):
        from transcriber import load_model

        return load_model(size)

    def targets(self) -> list[dict]:
        out = []
        if testing.enabled():
            out.append({"name": "Discord.exe", "title": "Discord", "pid": os.getpid(), "isolatable": True})
        elif self.can_capture:
            from capture import PROC_TAP_AVAILABLE, list_open_windows

            for title, name, pid in list_open_windows():
                out.append({"name": name, "title": title, "pid": pid, "isolatable": PROC_TAP_AVAILABLE})
        if out or self.can_capture:
            out.append({"name": SYSTEM_OUTPUT, "title": "Everything you hear", "pid": None, "isolatable": False})
        return out

    def pid_of(self, name: str) -> int | None:
        for t in self.targets():
            if t["name"].lower() == name.lower() and t["pid"] is not None:
                return t["pid"]
        return None

    def cancel_start(self) -> bool:
        """STOP while a recording is still starting (opening the audio, loading the speech model, which the first time
        downloads): it is set aside at once, so the app is idle and a new recording can start, and its thread closes
        what it opened at its next step, keeping nothing. False when no recording is starting."""
        with self.rec_lock:
            rec = self.rec
            if rec is None or rec.live:
                return False
            rec.cancelled.set()
            self.rec = None
        self.status("idle")
        self.log("scribe", "Recording cancelled before it started")
        return True

    def stop_recording(self) -> dict | None:
        with self.rec_lock:
            rec = self.rec
        if rec is None:
            return None
        meta = rec.stop()
        with self.rec_lock:
            if self.rec is rec:
                self.rec = None
        return meta

    # ---- plugins ----

    def plugins(self):
        # Commands run on a thread pool; one lock keeps two calls from loading or switching plugins at once.
        with self.plugins_lock:
            if self.plugin_manager is None and self.plugins_dir is not None:
                from plugin_manager import PluginManager

                self.plugins_dir.mkdir(parents=True, exist_ok=True)
                self.plugin_manager = PluginManager(
                    self.plugins_dir, self.data_dir / "plugins.json", self.app_version, self.plugin_folder or self.data_dir / "transcripts",
                    log=lambda text: self.log("plugin", text), copy_token=lambda token: self.send({"event": "copy_token", "token": token}),
                )
                self.plugin_manager.discover()
                self.plugin_manager.activate_enabled()
            return self.plugin_manager

    def set_folder(self, folder: Path) -> None:
        """Plugins write into the transcripts folder; when it changes, enabled plugins restart with the new one."""
        with self.plugins_lock:
            if self.plugin_folder == folder:
                return
            self.plugin_folder = folder
            pm = self.plugin_manager
            if pm is not None:
                pm.transcripts_dir = folder
                for rec in list(pm.plugins.values()):
                    if rec.enabled and rec.instance is not None:
                        pm.set_enabled(rec.plugin_id, False)
                        pm.set_enabled(rec.plugin_id, True)

    def plugin_info(self, rec) -> dict:
        manifest = {}
        try:
            manifest = json.loads((rec.folder / "plugin.json").read_text(encoding="utf-8"))
        except Exception:
            pass
        blocked = rec.status in ("Incompatible", "Invalid manifest", "Duplicate ID")
        api = manifest.get("api_version", PLUGIN_API_VERSION) if isinstance(manifest, dict) else PLUGIN_API_VERSION
        return {
            "id": rec.plugin_id, "name": rec.name, "version": rec.version, "api_version": api if isinstance(api, int) else 0,
            "compatible": not blocked, "enabled": bool(rec.enabled), "description": rec.description or "",
            "manifest": manifest if isinstance(manifest, dict) else {}, "status": rec.status, "detail": rec.detail or "",
            "configurable": callable(getattr(rec.instance, "open_settings", None)),
        }

    # ---- commands ----

    def handle(self, cmd: str, args: dict):
        fn = getattr(self, "cmd_" + cmd.replace(".", "_"), None)
        if fn is None:
            raise EngineError("unknown_command", f"The engine doesn't know {cmd}.")
        return fn(args or {})

    def cmd_hello(self, a):
        from transcriber import _cuda_runtime_available

        return {"version": self.app_version, "api_version": PROTOCOL_VERSION, "cuda": _cuda_runtime_available(), "demo": False, "capture": self.can_capture or testing.enabled()}

    def cmd_targets_list(self, a):
        return self.targets()

    def cmd_capture_start(self, a):
        with self.rec_lock:
            if self.rec is not None:
                raise EngineError("busy", "A recording is already running.")
            rec = Recording(self, a)
            self.rec = rec
        try:
            return rec.start()
        except Exception:
            with self.rec_lock:
                current = self.rec is rec
                if current:
                    self.rec = None
            if current:  # a cancelled start was set aside, and the app told, already
                self.library.live_path = None
                self.status("idle")
            raise
        finally:
            rec.start_done.set()

    def cmd_capture_stop(self, a):
        if self.cancel_start():
            raise EngineError("cancelled", CANCELLED)
        meta = self.stop_recording()
        if meta is None:
            raise EngineError("not_recording", "There's no recording to stop.")
        return meta

    def cmd_capture_mark(self, a):
        with self.rec_lock:
            rec = self.rec
        if rec is None or rec.log is None or rec.stopping.is_set():
            raise EngineError("not_recording", "Marks go on a recording that is running.")
        return rec.mark(a.get("label"))

    def cmd_library_list(self, a):
        folder = Path(a.get("folder") or "")
        if not a.get("folder"):
            raise EngineError("no_folder", "Choose a transcripts folder in Settings first.")
        self.set_folder(folder)
        return self.library.list(folder)

    def cmd_transcript_read(self, a):
        return self.library.read(a.get("path", ""))

    def cmd_transcript_rename(self, a):
        return self.library.rename(a.get("path", ""), a.get("name", ""))

    def cmd_transcript_pin(self, a):
        return self.library.pin(a.get("path", ""), bool(a.get("pinned")))

    def cmd_transcript_delete(self, a):
        self.library.delete(a.get("path", ""))
        return {"deleted": True}

    def cmd_transcript_export(self, a):
        fmt = a.get("format")
        dest = a.get("dest")
        if fmt not in ("md", "txt", "srt") or not dest:
            raise EngineError("bad_args", "Export needs a format (md, txt or srt) and where to save it.")
        data = self.library.read(a.get("path", ""))
        plain = self.library.text_of(Path(a["path"])) if fmt == "md" else None
        Path(dest).write_text(export_text(data, fmt, plain), encoding="utf-8")
        return {"path": dest}

    def cmd_token_get(self, a):
        token = self.library.token(a.get("record_id", ""))
        if not token:
            raise EngineError("no_token", "There's no token for that transcript on this PC.")
        return {"token": token}

    def cmd_token_copy(self, a):
        # The app copies tokens itself (token.get, from its main process); kept for the protocol's older name.
        raise EngineError("unsupported", "Use token.get from the app's main process.")

    def cmd_vault_list(self, a):
        shared = self.origins.shared()
        by_id = {}
        if self.library.folder and self.library.folder.is_dir():
            for p in self.library.folder.glob("*.asenc"):
                rid = transcript_id(p)
                if rid:
                    by_id[rid] = p
        names = self.library._names()
        out = []
        for rid in self.vault.ids():
            p = by_id.get(rid)
            name = (names.get(p.name) or p.stem) if p else "(file not in this folder)"
            out.append({"record_id": rid, "name": name, "origin": "shared" if rid in shared else "mine"})
        return out

    def cmd_vault_import(self, a):
        src = Path(a["path"]) if a.get("path") else self.autoscript_vault.path
        if not src.is_file():
            raise EngineError("not_found", "AutoScript's saved tokens weren't found on this PC.")
        added = self.vault.import_from(src)
        self.library._cache.clear()
        self.log("scribe", f"Copied {added} token{'s' if added != 1 else ''} from AutoScript")
        return {"added": added}

    def cmd_share_unlock(self, a):
        path = Path(a.get("path", ""))
        token = (a.get("token") or "").strip()
        if not path.is_file():
            raise EngineError("not_found", "That file isn't there any more.")
        if path.suffix.lower() != ".asenc":
            raise EngineError("not_asenc", "That isn't an encrypted transcript (.asenc).")
        rid = transcript_id(path)
        if not rid:
            raise EngineError("not_asenc", "That file isn't an encrypted transcript VoxWorks can read.")
        if self.library.token(rid):
            raise EngineError("already_unlocked", "That transcript already opens on this PC.")
        try:
            decrypt(path, token)
        except ValueError as exc:
            if "token" in str(exc):
                raise EngineError("bad_token", "That token doesn't open this file. Check you copied all of it.")
            raise EngineError("not_asenc", "That file isn't an encrypted transcript VoxWorks can read.")
        except Exception:
            raise EngineError("bad_token", "That token doesn't open this file. Check you copied all of it.")
        self.vault.save(rid, token)
        self.origins.set_shared(rid, True)
        self.library.forget(path)
        self.log("scribe", f"Unlocked {path.name}; its token is saved in this PC's vault")
        return self.library.meta(path)

    def cmd_plugins_list(self, a):
        with self.plugins_lock:
            pm = self.plugins()
            if pm is None:
                return []
            pm.discover()
            return [self.plugin_info(r) for r in sorted(pm.plugins.values(), key=lambda r: r.name.casefold())]

    def _set_plugin(self, a, enabled: bool):
        with self.plugins_lock:
            pm = self.plugins()
            if pm is None or a.get("id") not in pm.plugins:
                raise EngineError("not_found", "That plugin isn't installed.")
            rec = pm.plugins[a["id"]]
            if enabled and rec.status in ("Incompatible", "Invalid manifest", "Duplicate ID"):
                raise EngineError("plugin_incompatible", rec.detail or f"{rec.name} can't be turned on ({rec.status}).")
            rec = pm.set_enabled(a["id"], enabled)
        if enabled and rec.status == "Error":
            raise EngineError("plugin_error", f"{rec.name} couldn't start: {rec.detail}")
        self.log(rec.plugin_id, f"{rec.name} {'enabled' if enabled else 'disabled'}")
        return self.plugin_info(rec)

    def cmd_plugins_enable(self, a):
        return self._set_plugin(a, True)

    def cmd_plugins_disable(self, a):
        return self._set_plugin(a, False)

    def cmd_plugins_configure(self, a):
        pm = self.plugins()
        if pm is None or a.get("id") not in pm.plugins:
            raise EngineError("not_found", "That plugin isn't installed.")
        rec = pm.plugins[a["id"]]
        if not callable(getattr(rec.instance, "open_settings", None)):
            return {"opened": False}
        from plugin_ui import open_settings

        open_settings(pm, a["id"], lambda text: self.log(rec.plugin_id, text))
        return {"opened": True}

    def cmd_log_recent(self, a):
        return list(self.logs)

    def shutdown(self) -> None:
        self.cancel_start()
        try:
            self.stop_recording()
        except Exception:
            traceback.print_exc(file=sys.stderr)
        if self.plugin_manager is not None:
            try:
                self.plugin_manager.shutdown()
            except Exception:
                traceback.print_exc(file=sys.stderr)


def command_lines(stream):
    """The app's commands, one per line, until it closes stdin.

    On Windows a read that waits on the stdin pipe holds it until data comes, and meanwhile a thread loading some native
    libraries for the first time stops inside the load (scipy's and numpy's BLAS look at stdin as they start): the first
    recording of one program loads scipy for proc-tap and never got past "starting". So there the pipe is read only when
    PeekNamedPipe says a command is waiting, and no read is left pending."""
    if sys.platform != "win32":
        yield from stream
        return
    import ctypes
    import msvcrt
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)  # a private handle: its argtypes are ours alone
    try:
        fd = stream.fileno()
        handle = wintypes.HANDLE(msvcrt.get_osfhandle(fd))
    except (OSError, ValueError):
        fd, handle = None, None
    if handle is None or kernel32.GetFileType(handle) != 3:  # FILE_TYPE_PIPE; a console or a file reads as before
        yield from stream
        return
    peek = kernel32.PeekNamedPipe
    peek.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD, ctypes.c_void_p, ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p]
    peek.restype = wintypes.BOOL
    available = wintypes.DWORD()
    pending = b""
    while peek(handle, None, 0, None, ctypes.byref(available), None):  # fails once the app has closed stdin
        if not available.value:
            time.sleep(COMMAND_POLL)
            continue
        pending += os.read(fd, available.value)
        *lines, pending = pending.split(b"\n")
        for line in lines:
            yield line.decode("utf-8", "replace")
    if pending:
        yield pending.decode("utf-8", "replace")


def run(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="voxworks-engine")
    parser.add_argument("--data-dir", required=True)
    parser.add_argument("--plugins-dir", default=None)
    parser.add_argument("--app-version", default="0.0.0")
    parser.add_argument("--autoscript-dir", default=None)
    args = parser.parse_args(argv)
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", newline="\n" if stream is not sys.stdin else None)
        except (AttributeError, ValueError):
            pass
    # Test runs: if the engine stops answering, every thread's stack goes to stderr, where the tests show it.
    if os.environ.get("SCRIBE_DUMP_STACKS"):
        import faulthandler

        faulthandler.dump_traceback_later(float(os.environ["SCRIBE_DUMP_STACKS"]), repeat=True, file=sys.stderr)
    writer = Writer(sys.stdout)
    data_dir = Path(args.data_dir)
    data_dir.mkdir(parents=True, exist_ok=True)
    svc = Service(data_dir, Path(args.plugins_dir) if args.plugins_dir else None, args.app_version, writer,
                  Path(args.autoscript_dir) if args.autoscript_dir else None)
    pool = ThreadPoolExecutor(max_workers=6)

    def answer(rid, cmd, cargs):
        try:
            result = svc.handle(cmd, cargs)
            writer.send({"id": rid, "ok": True, "result": result})
        except (EngineError, LibraryError) as exc:
            writer.send({"id": rid, "ok": False, "error": {"code": exc.code, "message": str(exc)}})
        except Exception as exc:
            traceback.print_exc(file=sys.stderr)
            writer.send({"id": rid, "ok": False, "error": {"code": "internal", "message": f"{type(exc).__name__}: {exc}"}})

    # The capture modules load native libraries (numpy, PortAudio, proc-tap). Load them here, on the main thread before
    # it starts reading commands, rather than first inside a command's worker thread (see command_lines).
    import capture  # noqa: F401
    import scribe_worker  # noqa: F401

    svc.log("scribe", f"Engine {args.app_version} started")
    for raw in command_lines(sys.stdin):
        line = raw.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            print(f"engine ignored a line that isn't JSON: {line[:200]}", file=sys.stderr)
            continue
        if not isinstance(msg, dict) or not isinstance(msg.get("id"), int) or not isinstance(msg.get("cmd"), str):
            continue
        pool.submit(answer, msg["id"], msg["cmd"], msg.get("args") if isinstance(msg.get("args"), dict) else {})
    svc.shutdown()
    pool.shutdown(wait=True, cancel_futures=False)
    return 0


if __name__ == "__main__":
    sys.exit(run())
