"""Local encrypted transcript storage and per-recording sharing tokens.

From AutoScript 4.0.8 (MIT). The file format, key derivation and vault layout are unchanged, so VoxWorks and
AutoScript open each other's transcripts and tokens, and plugins that import this module keep working.
VoxWorks changes: the module imports on any platform (DPAPI is Windows-only; elsewhere tokens can only be
stored in the insecure test mode), the vault can list, copy and remove entries, and EncryptedLog appends are locked.
"""
from __future__ import annotations

import base64
import ctypes
import json
import os
import secrets
import sys
import tempfile
import threading
from ctypes import wintypes
from pathlib import Path

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

FORMAT = "autoscript.transcript.aes256gcm.v2"
AAD = FORMAT.encode("ascii")

# Outside Windows there is no DPAPI. Tests and development on other systems set SCRIBE_INSECURE_VAULT=1, which
# stores tokens merely base64-encoded; without it, saving a token fails instead of storing it unprotected.
INSECURE_PREFIX = "scribe-insecure:"


def _insecure_allowed() -> bool:
    return os.environ.get("SCRIBE_INSECURE_VAULT") == "1"


class _Blob(ctypes.Structure):
    _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_byte))]


if sys.platform == "win32":
    # ctypes otherwise assumes 32-bit integer arguments.  On 64-bit Windows that
    # truncates the DATA_BLOB pointers passed to DPAPI and can terminate the
    # process while saving a token.  Declare the native signatures explicitly.
    # Private handles (WinDLL, not windll): another module setting argtypes on the shared windll functions, such as
    # AutoScript's own copy of this file loaded by a plugin, can't change these.
    _crypt32 = ctypes.WinDLL("crypt32")
    _kernel32 = ctypes.WinDLL("kernel32")
    _CryptProtectData = _crypt32.CryptProtectData
    _CryptProtectData.argtypes = (
        ctypes.POINTER(_Blob), wintypes.LPCWSTR, ctypes.POINTER(_Blob),
        ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(_Blob),
    )
    _CryptProtectData.restype = wintypes.BOOL
    _CryptUnprotectData = _crypt32.CryptUnprotectData
    _CryptUnprotectData.argtypes = (
        ctypes.POINTER(_Blob), ctypes.POINTER(wintypes.LPWSTR), ctypes.POINTER(_Blob),
        ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(_Blob),
    )
    _CryptUnprotectData.restype = wintypes.BOOL
    _LocalFree = _kernel32.LocalFree
    _LocalFree.argtypes = (ctypes.c_void_p,)
    _LocalFree.restype = ctypes.c_void_p

    def protect_secret(value: str) -> str:
        """Protect a small local secret for the current Windows user with DPAPI."""
        raw = value.encode("utf-8")
        source_buffer = ctypes.create_string_buffer(raw)
        source = _Blob(len(raw), ctypes.cast(source_buffer, ctypes.POINTER(ctypes.c_byte)))
        target = _Blob()
        if not _CryptProtectData(ctypes.byref(source), None, None, None, None, 0, ctypes.byref(target)):
            raise ctypes.WinError()
        try:
            return base64.b64encode(ctypes.string_at(target.pbData, target.cbData)).decode("ascii")
        finally:
            _LocalFree(target.pbData)

    def unprotect_secret(value: str) -> str:
        """Read a value previously protected by :func:`protect_secret`."""
        raw = base64.b64decode(value.encode("ascii"))
        source_buffer = ctypes.create_string_buffer(raw)
        source = _Blob(len(raw), ctypes.cast(source_buffer, ctypes.POINTER(ctypes.c_byte)))
        target = _Blob()
        if not _CryptUnprotectData(ctypes.byref(source), None, None, None, None, 0, ctypes.byref(target)):
            raise ctypes.WinError()
        try:
            return ctypes.string_at(target.pbData, target.cbData).decode("utf-8")
        finally:
            _LocalFree(target.pbData)

else:

    def protect_secret(value: str) -> str:
        """Test mode only (SCRIBE_INSECURE_VAULT=1): the value is base64-encoded, not protected."""
        if not _insecure_allowed():
            raise OSError("Tokens can only be protected on Windows")
        return base64.b64encode((INSECURE_PREFIX + value).encode("utf-8")).decode("ascii")

    def unprotect_secret(value: str) -> str:
        raw = base64.b64decode(value.encode("ascii")).decode("utf-8")
        if not _insecure_allowed() or not raw.startswith(INSECURE_PREFIX):
            raise OSError("This token was protected on another system")
        return raw[len(INSECURE_PREFIX):]


def new_token() -> str:
    """A 256-bit URL-safe secret intended for manual sharing."""
    return secrets.token_urlsafe(32)


def _key(token: str, salt: bytes) -> bytes:
    if not token or len(token) < 32:
        raise ValueError("A valid transcript token is required")
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=salt, info=b"AutoScript per-recording transcript v2").derive(token.encode("utf-8"))


def _atomic(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(prefix=".autoscript-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
        os.replace(temp, path)
    finally:
        Path(temp).unlink(missing_ok=True)


def encrypt(path: Path, text: str, token: str, transcript_id: str) -> None:
    salt, nonce = os.urandom(32), os.urandom(12)
    ciphertext = AESGCM(_key(token, salt)).encrypt(nonce, text.encode("utf-8"), AAD)
    _atomic(path, json.dumps({"format": FORMAT, "id": transcript_id, "salt": base64.b64encode(salt).decode(), "nonce": base64.b64encode(nonce).decode(), "ciphertext": base64.b64encode(ciphertext).decode()}).encode("utf-8"))


def decrypt(path: Path, token: str) -> str:
    value = json.loads(Path(path).read_bytes())
    if value.get("format") != FORMAT:
        raise ValueError("This is not a current AutoScript encrypted transcript")
    salt, nonce, ciphertext = (base64.b64decode(value[name], validate=True) for name in ("salt", "nonce", "ciphertext"))
    return AESGCM(_key(token, salt)).decrypt(nonce, ciphertext, AAD).decode("utf-8")


class EncryptedLog:
    def __init__(self, path: Path, token: str, transcript_id: str, header: str):
        self.path, self.token, self.transcript_id, self.text = path, token, transcript_id, header
        self._lock = threading.Lock()
        encrypt(path, header, token, transcript_id)

    def append(self, line: str) -> None:
        # The transcription thread and the service (marks, capture errors) both append.
        with self._lock:
            self.text += line + "\n"
            encrypt(self.path, self.text, self.token, self.transcript_id)


class TokenVault:
    def __init__(self, path: Path):
        self.path = path
        self._lock = threading.Lock()

    def _read(self) -> dict:
        try:
            values = json.loads(self.path.read_text(encoding="utf-8"))
            return values if isinstance(values, dict) else {}
        except (OSError, ValueError):
            return {}

    def save(self, transcript_id: str, token: str) -> None:
        with self._lock:
            values = self._read()
            values[transcript_id] = protect_secret(token)
            _atomic(self.path, json.dumps(values).encode("utf-8"))

    def get(self, transcript_id: str) -> str | None:
        try:
            value = self._read().get(transcript_id)
            return unprotect_secret(value) if value else None
        except (OSError, ValueError):
            return None

    def ids(self) -> list[str]:
        return [k for k, v in self._read().items() if isinstance(k, str) and isinstance(v, str)]

    def remove(self, transcript_id: str) -> None:
        with self._lock:
            values = self._read()
            if values.pop(transcript_id, None) is not None:
                _atomic(self.path, json.dumps(values).encode("utf-8"))

    def import_from(self, other: Path) -> int:
        """Copies entries from another vault file (AutoScript's) that this one doesn't have. DPAPI blobs belong to the
        Windows user, not the app, so they are copied as they are. Returns how many were added."""
        try:
            theirs = json.loads(Path(other).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return 0
        if not isinstance(theirs, dict):
            return 0
        with self._lock:
            values = self._read()
            added = 0
            for k, v in theirs.items():
                if isinstance(k, str) and isinstance(v, str) and k not in values:
                    values[k] = v
                    added += 1
            if added:
                _atomic(self.path, json.dumps(values).encode("utf-8"))
            return added


def transcript_id(path: Path) -> str:
    try:
        value = json.loads(Path(path).read_bytes())
        return value.get("id", "") if isinstance(value, dict) else ""
    except (OSError, ValueError):
        return ""
