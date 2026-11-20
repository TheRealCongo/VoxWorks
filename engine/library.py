"""The transcripts folder: listing, reading, names, pins, deleting and exporting.

Everything stays compatible with AutoScript 4.0.8, which reads the same folder:
- transcripts are the top-level *.asenc and *.md files;
- display names live in .names.json ({"<file name>": "<name>"}) and pins in .pinned.json (a sorted list of file names);
- the text is AutoScript's markdown: a "## Transcript — YYYY-MM-DD" or "## Voice Note — ..." header, then lines like
  "**[14:30:05]** **You:** hello" and system lines like "**[...]**".
"""
from __future__ import annotations

import hashlib
import json
import re
import threading
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path

from transcript_security import TokenVault, _atomic, decrypt, transcript_id

NAMES_FILE = ".names.json"
PINS_FILE = ".pinned.json"

# AutoScript's Discord plugin (AutoScript-Discord-Plugin) writes its sessions into the same folder with this header.
DISCORD_HEADER = "## Discord voice transcript"
DISCORD_PLUGIN = "cdct.discord-transcriber"
HEADER_RE = re.compile(r"^## (Transcript|Voice Note) — (\d{4}-\d{2}-\d{2})")
LINE_RE = re.compile(r"^\*\*\[(\d{2}):(\d{2}):(\d{2})\]\*\*\s*(?:\*\*(.+?):\*\*\s*)?(.*)$")
MARK_RE = re.compile(r"^\*\*\[MARK (\d{2}):(\d{2}):(\d{2})\]\*\*\s*(.*)$")
SYSTEM_RE = re.compile(r"^\*\*\[(.+)\]\*\*\s*(.*)$")
CONSENT_RE = re.compile(r"Operator confirmed participants were informed before recording at (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})")
STAMP_RE = re.compile(r"_(\d{2})([A-Za-z]{3})(\d{2})_(\d{2})(\d{2})(\d{2})$")
MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]


class LibraryError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


@dataclass
class Parsed:
    kind: str = "call"
    header_date: str | None = None
    consent_at: str | None = None  # ISO, local time
    lines: list = field(default_factory=list)  # [(seconds-of-day, speaker, text)]
    marks: list = field(default_factory=list)  # [(seconds-of-day, label)]
    system: list = field(default_factory=list)  # [(after line index, text)]
    plugin: str | None = None  # the plugin that wrote it, when its header says so


def parse_text(text: str) -> Parsed:
    """AutoScript's markdown, line by line. Unknown lines are ignored, as AutoScript's viewer does."""
    p = Parsed()
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        if line.startswith(DISCORD_HEADER):
            p.plugin = DISCORD_PLUGIN
            continue
        m = HEADER_RE.match(line)
        if m:
            p.kind = "note" if m.group(1) == "Voice Note" else "call"
            p.header_date = m.group(2)
            continue
        m = CONSENT_RE.search(line)
        if m:
            p.consent_at = m.group(1).replace(" ", "T")
            continue
        m = MARK_RE.match(line)
        if m:
            p.marks.append((int(m.group(1)) * 3600 + int(m.group(2)) * 60 + int(m.group(3)), m.group(4).strip()))
            continue
        m = LINE_RE.match(line)
        if m:
            sod = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + int(m.group(3))
            label = m.group(4)
            speaker = "you" if label == "You" else (label or "call")
            p.lines.append((sod, speaker, m.group(5).strip()))
            continue
        m = SYSTEM_RE.match(line)
        if m:
            p.system.append((len(p.lines), (m.group(1) + (" " + m.group(2) if m.group(2) else "")).strip()))
    return p


def stamp_time(stem: str) -> datetime | None:
    """The recording time in AutoScript's file name, e.g. Discord_15OCT26_143005."""
    m = STAMP_RE.search(stem)
    if not m or m.group(2).upper() not in MONTHS:
        return None
    try:
        return datetime(2000 + int(m.group(3)), MONTHS.index(m.group(2).upper()) + 1, int(m.group(1)), int(m.group(4)), int(m.group(5)), int(m.group(6)))
    except ValueError:
        return None


def label_of(stem: str) -> str:
    m = STAMP_RE.search(stem)
    return stem[: m.start()] if m else stem


def relative(sod: int, start_sod: int) -> int:
    """Seconds from the start, across midnight if the recording ran past it."""
    return (sod - start_sod) % 86400


def _read_json(path: Path, default):
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
        return value if isinstance(value, type(default)) else default
    except (OSError, ValueError):
        return default


class Origins:
    """Which vault tokens came from someone else (unlocked shared files). AutoScript's vault doesn't record this."""

    def __init__(self, path: Path):
        self.path = path
        self._lock = threading.Lock()

    def shared(self) -> set[str]:
        return set(x for x in _read_json(self.path, {}).get("shared", []) if isinstance(x, str))

    def set_shared(self, record_id: str, shared: bool) -> None:
        with self._lock:
            ids = self.shared()
            ids.add(record_id) if shared else ids.discard(record_id)
            _atomic(self.path, json.dumps({"shared": sorted(ids)}).encode("utf-8"))


class Library:
    def __init__(self, vault: TokenVault, origins: Origins, fallback: TokenVault | None = None):
        self.vault = vault
        # AutoScript's vault, read only: plugins made for AutoScript (the Discord one) save their tokens there.
        self.fallback = fallback
        self.origins = origins
        self.folder: Path | None = None
        self._cache: dict[str, tuple[tuple[int, int], dict, Parsed | None]] = {}
        self._lock = threading.Lock()
        self.live_path: Path | None = None

    # ---- names and pins (AutoScript's files) ----

    def _names(self) -> dict:
        return _read_json(self.folder / NAMES_FILE, {}) if self.folder else {}

    def _pins(self) -> list:
        return [x for x in _read_json(self.folder / PINS_FILE, []) if isinstance(x, str)] if self.folder else []

    def _save_names(self, names: dict) -> None:
        _atomic(self.folder / NAMES_FILE, json.dumps(names, ensure_ascii=False).encode("utf-8"))

    def _save_pins(self, pins: list) -> None:
        _atomic(self.folder / PINS_FILE, json.dumps(sorted(set(pins))).encode("utf-8"))

    # ---- reading ----

    def token(self, record_id: str) -> str | None:
        if not record_id:
            return None
        return self.vault.get(record_id) or (self.fallback.get(record_id) if self.fallback else None)

    def text_of(self, path: Path) -> str | None:
        """The plain text, or None when it's encrypted and this PC has no token for it."""
        if path.suffix.lower() == ".md":
            return path.read_text(encoding="utf-8")
        rid = transcript_id(path)
        token = self.token(rid) if rid else None
        if not token:
            return None
        return decrypt(path, token)

    def record_id(self, path: Path) -> str:
        if path.suffix.lower() == ".asenc":
            return transcript_id(path)
        return "md-" + hashlib.sha1(path.name.encode("utf-8")).hexdigest()[:16]

    def meta(self, path: Path, names: dict | None = None, pins: list | None = None, shared_ids: set | None = None) -> dict:
        names = self._names() if names is None else names
        pins = self._pins() if pins is None else pins
        shared_ids = self.origins.shared() if shared_ids is None else shared_ids
        st = path.stat()
        key = (st.st_mtime_ns, st.st_size)
        with self._lock:
            cached = self._cache.get(str(path))
        # A locked file stays cached until its token turns up (a plugin can save it to AutoScript's vault any time).
        if cached and cached[0] == key and not (cached[1]["locked"] and cached[1]["format"] == "asenc" and self.token(cached[1]["record_id"])):
            base, parsed = cached[1], cached[2]
        else:
            base, parsed = self._build(path, st.st_mtime)
            with self._lock:
                self._cache[str(path)] = (key, base, parsed)
        m = dict(base)
        m["name"] = names.get(path.name) or base["name"]
        m["pinned"] = path.name in pins
        m["shared"] = m["record_id"] in shared_ids
        if m["shared"]:
            m["source"] = "Shared file"
        if self.live_path is not None and path == self.live_path:
            m["seconds"] = None
        return m

    def _build(self, path: Path, mtime: float) -> tuple[dict, Parsed | None]:
        stem = path.stem
        fmt = "asenc" if path.suffix.lower() == ".asenc" else "md"
        rid = self.record_id(path)
        try:
            text = self.text_of(path)
        except Exception:
            text = None
        parsed = parse_text(text) if text is not None else None
        label = label_of(stem)
        note = (parsed.kind == "note") if parsed else label.replace(" ", "").lower() == "voicenote"
        start = stamp_time(stem)
        if start is None and parsed and parsed.header_date and parsed.lines:
            sod = parsed.lines[0][0]
            start = datetime.fromisoformat(parsed.header_date) + timedelta(seconds=sod)
        if start is None:
            start = datetime.fromtimestamp(mtime)
        start_sod = start.hour * 3600 + start.minute * 60 + start.second
        seconds = None
        words = 0
        if parsed:
            if parsed.lines:
                seconds = relative(parsed.lines[-1][0], start_sod)
            else:
                seconds = 0
            words = sum(len(t.split()) for _, _, t in parsed.lines)
        meta = {
            "path": str(path),
            "record_id": rid,
            "name": stem,
            "kind": "note" if note else "call",
            "source": "Microphone" if note else (f"Discord voice: {label}" if parsed and parsed.plugin == DISCORD_PLUGIN else (label or "System audio")),
            "recorded": start.isoformat(),
            "seconds": seconds,
            "words": words,
            "format": fmt,
            "pinned": False,
            "shared": False,
            "plugin": parsed.plugin if parsed else None,
            "model": "",
            "consent_at": parsed.consent_at if parsed else None,
            "locked": parsed is None,
        }
        return meta, parsed

    def list(self, folder: Path) -> list[dict]:
        self.folder = folder
        if not folder.is_dir():
            return []
        files = [p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in (".asenc", ".md") and not p.name.startswith(".")]
        names, pins, shared_ids = self._names(), self._pins(), self.origins.shared()
        out = []
        for p in files:
            try:
                out.append(self.meta(p, names, pins, shared_ids))
            except OSError:
                continue
        out.sort(key=lambda m: m["recorded"], reverse=True)
        return out

    def resolve(self, path_str: str) -> Path:
        path = Path(path_str)
        if not path.is_file():
            raise LibraryError("not_found", "That transcript is no longer in the folder.")
        return path

    def read(self, path_str: str) -> dict:
        path = self.resolve(path_str)
        try:
            text = self.text_of(path)
        except Exception:
            raise LibraryError("damaged", "This transcript couldn't be decrypted. The token may not match, or the file is damaged.")
        if text is None:
            raise LibraryError("locked", "This transcript is locked. Unlock it with its token on the Share page.")
        meta = self.meta(path)
        parsed = parse_text(text)
        start = datetime.fromisoformat(meta["recorded"])
        start_sod = start.hour * 3600 + start.minute * 60 + start.second
        lines = [{"t": relative(sod, start_sod), "speaker": sp, "text": tx} for sod, sp, tx in parsed.lines]
        # System lines (capture notes, errors) keep their place among the lines.
        for idx, txt in reversed(parsed.system):
            t = lines[idx - 1]["t"] if idx > 0 and idx - 1 < len(lines) else 0
            lines.insert(min(idx, len(lines)), {"t": t, "speaker": "system", "text": txt})
        marks = [{"t": relative(sod, start_sod), "label": label} for sod, label in parsed.marks]
        return {"meta": meta, "lines": lines, "marks": marks}

    # ---- changes ----

    def _in_folder(self, path: Path) -> bool:
        return self.folder is not None and path.parent.resolve() == self.folder.resolve()

    def rename(self, path_str: str, name: str) -> dict:
        path = self.resolve(path_str)
        name = name.strip()
        if not name:
            raise LibraryError("bad_name", "A transcript needs a name.")
        if not self._in_folder(path):
            raise LibraryError("outside", "Only transcripts in the transcripts folder can be renamed.")
        names = self._names()
        if name == path.stem:
            names.pop(path.name, None)
        else:
            names[path.name] = name[:120]
        self._save_names(names)
        return self.meta(path)

    def pin(self, path_str: str, pinned: bool) -> dict:
        path = self.resolve(path_str)
        if not self._in_folder(path):
            raise LibraryError("outside", "Only transcripts in the transcripts folder can be pinned.")
        pins = [p for p in self._pins() if p != path.name]
        if pinned:
            pins.append(path.name)
        self._save_pins(pins)
        return self.meta(path)

    def delete(self, path_str: str) -> None:
        path = self.resolve(path_str)
        if self.live_path is not None and path == self.live_path:
            raise LibraryError("busy", "Stop the recording before deleting it.")
        rid = self.record_id(path)
        path.unlink()
        with self._lock:
            self._cache.pop(str(path), None)
        if self._in_folder(path):
            names = self._names()
            if names.pop(path.name, None) is not None:
                self._save_names(names)
            pins = self._pins()
            if path.name in pins:
                self._save_pins([p for p in pins if p != path.name])
        if path.suffix.lower() == ".asenc" and rid:
            self.vault.remove(rid)
            self.origins.set_shared(rid, False)

    def forget(self, path: Path) -> None:
        with self._lock:
            self._cache.pop(str(path), None)

    def find_by_id(self, record_id: str) -> Path | None:
        if not self.folder or not self.folder.is_dir():
            return None
        for p in self.folder.glob("*.asenc"):
            if transcript_id(p) == record_id:
                return p
        return None


# ---- exports ----


def _srt_time(seconds: float) -> str:
    ms = int(round(max(0.0, seconds) * 1000))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def captions(lines: list[dict]) -> list[tuple[float, float, str]]:
    """Subtitle cues from transcript lines: each line until the next one starts, at most a reading-speed length."""
    spoken = [l for l in lines if l["speaker"] != "system" and l["text"].strip()]
    out = []
    for i, l in enumerate(spoken):
        start = float(l["t"])
        reading = max(1.5, len(l["text"].split()) / 2.5)
        end = start + min(7.0, reading)
        if i + 1 < len(spoken):
            end = min(end, max(start + 0.8, float(spoken[i + 1]["t"])))
        out.append((start, end, l["text"].strip()))
    return out


def speaker_name(sp: str) -> str:
    return "You" if sp == "you" else "Call" if sp == "call" else "Note" if sp == "system" else sp


def export_text(data: dict, fmt: str, plain: str | None = None) -> str:
    lines = data["lines"]
    if fmt == "md":
        if plain is not None:
            return plain
        raise LibraryError("bad_format", "No text to export.")
    if fmt == "txt":
        out = []
        for l in lines:
            t = int(l["t"])
            out.append(f"{t // 3600:02d}:{t // 60 % 60:02d}:{t % 60:02d}  {speaker_name(l['speaker'])}: {l['text']}")
        return "\n".join(out) + "\n"
    if fmt == "srt":
        blocks = []
        for i, (s, e, text) in enumerate(captions(lines), 1):
            blocks.append(f"{i}\n{_srt_time(s)} --> {_srt_time(e)}\n{text}\n")
        return "\n".join(blocks)
    raise LibraryError("bad_format", f"Unknown export format {fmt}.")
