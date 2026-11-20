"""The encrypted transcript format and the token vault, including compatibility with AutoScript's own code."""
import ctypes
import importlib.util
import json
import sys
import types

import pytest
from cryptography.exceptions import InvalidTag

import transcript_security as ts

TOKEN = "t" * 43


def load_autoscript(monkeypatch):
    """AutoScript 4.0.8's transcript_security.py, unchanged. Its DPAPI setup runs at import, so off Windows it gets a
    stand-in windll; only its encryption is used here."""
    if sys.platform != "win32":
        class Fn:
            def __call__(self, *a):
                raise OSError("no DPAPI in this test")

        lib = types.SimpleNamespace(CryptProtectData=Fn(), CryptUnprotectData=Fn(), LocalFree=Fn())
        monkeypatch.setattr(ctypes, "windll", types.SimpleNamespace(crypt32=lib, kernel32=lib), raising=False)
    spec = importlib.util.spec_from_file_location("autoscript_ts", __file__.replace("test_security.py", "fixtures/autoscript_transcript_security.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_round_trip(tmp_path):
    p = tmp_path / "a.asenc"
    ts.encrypt(p, "## Transcript — 2026-10-15\n\nhello\n", TOKEN, "rid-1")
    data = json.loads(p.read_text())
    assert list(data) == ["format", "id", "salt", "nonce", "ciphertext"]
    assert data["format"] == "autoscript.transcript.aes256gcm.v2"
    assert data["id"] == "rid-1"
    assert ts.decrypt(p, TOKEN).endswith("hello\n")
    assert ts.transcript_id(p) == "rid-1"


def test_wrong_and_short_tokens(tmp_path):
    p = tmp_path / "a.asenc"
    ts.encrypt(p, "x", TOKEN, "rid")
    with pytest.raises(InvalidTag):
        ts.decrypt(p, "u" * 43)
    with pytest.raises(ValueError, match="token"):
        ts.decrypt(p, "short")


def test_autoscript_reads_ours_and_we_read_theirs(tmp_path, monkeypatch):
    autoscript = load_autoscript(monkeypatch)
    ours = tmp_path / "ours.asenc"
    theirs = tmp_path / "theirs.asenc"
    ts.EncryptedLog(ours, TOKEN, "id-ours", "## Transcript — 2026-10-15\n\n").append("**[14:30:05]** **You:** hello")
    autoscript.encrypt(theirs, "## Voice Note — 2026-10-15\n\n**[09:00:00]** **You:** from AutoScript\n", TOKEN, "id-theirs")
    assert autoscript.decrypt(ours, TOKEN) == "## Transcript — 2026-10-15\n\n**[14:30:05]** **You:** hello\n"
    assert ts.decrypt(theirs, TOKEN).endswith("from AutoScript\n")
    assert autoscript.transcript_id(ours) == "id-ours"


def test_vault(tmp_path):
    v = ts.TokenVault(tmp_path / "transcript-tokens.json")
    v.save("a", TOKEN)
    v.save("b", "u" * 43)
    assert v.get("a") == TOKEN
    assert sorted(v.ids()) == ["a", "b"]
    v.remove("a")
    assert v.get("a") is None
    assert v.ids() == ["b"]
    # The vault file has AutoScript's layout: {id: protected token}.
    assert set(json.loads((tmp_path / "transcript-tokens.json").read_text())) == {"b"}


def test_vault_import_copies_only_new_entries(tmp_path):
    mine = ts.TokenVault(tmp_path / "mine.json")
    theirs = ts.TokenVault(tmp_path / "theirs.json")
    mine.save("shared", TOKEN)
    theirs.save("shared", "u" * 43)
    theirs.save("new", "v" * 43)
    assert mine.import_from(tmp_path / "theirs.json") == 1
    assert mine.get("shared") == TOKEN
    assert mine.get("new") == "v" * 43
    assert mine.import_from(tmp_path / "missing.json") == 0


@pytest.mark.skipif(sys.platform == "win32", reason="Windows has DPAPI")
def test_no_unprotected_tokens_off_windows_unless_testing(tmp_path, monkeypatch):
    monkeypatch.delenv("SCRIBE_INSECURE_VAULT")
    with pytest.raises(OSError):
        ts.TokenVault(tmp_path / "v.json").save("a", TOKEN)
