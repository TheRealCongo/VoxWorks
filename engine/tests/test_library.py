"""Reading and organising the transcripts folder the way AutoScript does, and exports."""
import json
from pathlib import Path

import pytest

import transcript_security as ts
from library import Library, LibraryError, Origins, captions, export_text, parse_text, stamp_time

TOKEN = "t" * 43
CALL = (
    "## Transcript — 2026-10-15\n\n"
    "**[Operator confirmed participants were informed before recording at 2026-10-15 14:02:11.]**\n\n"
    "**[14:02:20]** The convoy route works.\n"
    "**[14:02:31]** **You:** Is that the new prefab?\n"
    "**[MARK 14:02:40]** Prefab decision\n"
    "**[Audio stream hiccup, reconnecting...]**\n"
    "**[14:03:05]** **Alex:** New one.\n"
)
NOTE = "## Voice Note — 2026-10-14\n\n**[23:59:50]** **You:** Late idea.\n**[00:00:10]** **You:** Past midnight.\n"


@pytest.fixture
def folder(tmp_path):
    f = tmp_path / "transcripts"
    f.mkdir()
    # AutoScript writes plain transcripts in text mode, so CRLF on Windows.
    (f / "Voice Note_14OCT26_235945.md").write_bytes(NOTE.replace("\n", "\r\n").encode())
    return f


@pytest.fixture
def lib(tmp_path):
    return Library(ts.TokenVault(tmp_path / "vault.json"), Origins(tmp_path / "origins.json"))


def add_call(lib, folder, name="Discord_15OCT26_140211.asenc", rid="rid-call", save_token=True):
    p = folder / name
    ts.encrypt(p, CALL, TOKEN, rid)
    if save_token:
        lib.vault.save(rid, TOKEN)
    return p


def test_parse_text():
    p = parse_text(CALL)
    assert p.kind == "call"
    assert p.consent_at == "2026-10-15T14:02:11"
    assert [(s, sp) for s, sp, _ in p.lines] == [(50540, "call"), (50551, "you"), (50585, "Alex")]
    assert p.marks == [(50560, "Prefab decision")]
    assert p.system == [(2, "Audio stream hiccup, reconnecting...")]



DISCORD = "## Discord voice transcript\n\n**[21:10:04]** **Alex:** Rally at the depot.\n**[21:10:09]** **Sam:** Copy.\n"


def test_discord_plugin_transcripts(tmp_path, folder):
    """The Discord plugin saves its tokens in AutoScript's vault; VoxWorks reads that vault but never writes to it."""
    theirs = ts.TokenVault(tmp_path / "autoscript" / "transcript-tokens.json")
    lib = Library(ts.TokenVault(tmp_path / "vault.json"), Origins(tmp_path / "origins.json"), theirs)
    p = folder / "General_15OCT26_211000.asenc"
    ts.encrypt(p, DISCORD, TOKEN, "rid-discord")
    assert parse_text(DISCORD).plugin == "cdct.discord-transcriber"
    assert lib.meta(p)["locked"] is True
    theirs.save("rid-discord", TOKEN)
    m = lib.meta(p)
    assert (m["locked"], m["plugin"], m["source"], m["kind"]) == (False, "cdct.discord-transcriber", "Discord voice: General", "call")
    assert m["recorded"] == "2026-10-15T21:10:00" and m["seconds"] == 9
    assert [(x["t"], x["speaker"]) for x in lib.read(str(p))["lines"]] == [(4, "Alex"), (9, "Sam")]
    assert lib.token("rid-discord") == TOKEN and lib.vault.ids() == []
    lib.folder = folder
    lib.delete(str(p))
    assert theirs.get("rid-discord") == TOKEN


def test_stamp_time():
    assert stamp_time("Discord_15OCT26_140211").isoformat() == "2026-10-15T14:02:11"
    assert stamp_time("Voice Note_14OCT26_235945").isoformat() == "2026-10-14T23:59:45"
    assert stamp_time("transcript_2026-10-15_1792000000") is None


def test_list(lib, folder):
    add_call(lib, folder)
    add_call(lib, folder, "Zoom_13OCT26_090000.asenc", "rid-locked", save_token=False)
    metas = {Path(m["path"]).name: m for m in lib.list(folder)}
    call = metas["Discord_15OCT26_140211.asenc"]
    assert call["kind"] == "call" and call["source"] == "Discord" and call["format"] == "asenc"
    assert call["recorded"] == "2026-10-15T14:02:11"
    assert call["consent_at"] == "2026-10-15T14:02:11"
    assert call["seconds"] == 54 and call["words"] == 11
    assert call["locked"] is False and call["record_id"] == "rid-call"
    note = metas["Voice Note_14OCT26_235945.md"]
    assert note["kind"] == "note" and note["source"] == "Microphone"
    assert note["seconds"] == 25  # across midnight
    locked = metas["Zoom_13OCT26_090000.asenc"]
    assert locked["locked"] is True and locked["seconds"] is None
    assert [Path(m["path"]).name for m in lib.list(folder)][0] == "Discord_15OCT26_140211.asenc"


def test_names_and_pins_use_autoscripts_files(lib, folder):
    p = add_call(lib, folder)
    lib.list(folder)
    assert lib.rename(str(p), "Squad debrief")["name"] == "Squad debrief"
    assert json.loads((folder / ".names.json").read_text()) == {p.name: "Squad debrief"}
    assert lib.pin(str(p), True)["pinned"] is True
    assert json.loads((folder / ".pinned.json").read_text()) == [p.name]
    # Renaming back to the file's own name removes the entry, as AutoScript does with its default title.
    lib.rename(str(p), p.stem)
    assert json.loads((folder / ".names.json").read_text()) == {}
    with pytest.raises(LibraryError):
        lib.rename(str(p), "  ")


def test_read(lib, folder):
    p = add_call(lib, folder)
    lib.list(folder)
    data = lib.read(str(p))
    assert [(l["t"], l["speaker"]) for l in data["lines"]] == [(9, "call"), (20, "you"), (20, "system"), (54, "Alex")]
    assert data["marks"] == [{"t": 29, "label": "Prefab decision"}]
    locked = add_call(lib, folder, "Zoom_13OCT26_090000.asenc", "rid-locked", save_token=False)
    with pytest.raises(LibraryError) as e:
        lib.read(str(locked))
    assert e.value.code == "locked"


def test_delete_removes_name_pin_and_token(lib, folder):
    p = add_call(lib, folder)
    lib.list(folder)
    lib.rename(str(p), "Gone soon")
    lib.pin(str(p), True)
    lib.delete(str(p))
    assert not p.exists()
    assert json.loads((folder / ".names.json").read_text()) == {}
    assert json.loads((folder / ".pinned.json").read_text()) == []
    assert lib.vault.get("rid-call") is None


def test_live_recording_cannot_be_deleted(lib, folder):
    p = add_call(lib, folder)
    lib.list(folder)
    lib.live_path = p
    assert lib.meta(p)["seconds"] is None
    with pytest.raises(LibraryError) as e:
        lib.delete(str(p))
    assert e.value.code == "busy"


def test_exports(lib, folder):
    p = add_call(lib, folder)
    lib.list(folder)
    data = lib.read(str(p))
    txt = export_text(data, "txt")
    assert "00:00:09  Call: The convoy route works." in txt
    assert "00:00:20  You: Is that the new prefab?" in txt
    srt = export_text(data, "srt")
    blocks = srt.strip().split("\n\n")
    assert len(blocks) == 3  # system lines aren't subtitles
    assert blocks[0].splitlines() == ["1", "00:00:09,000 --> 00:00:10,600", "The convoy route works."]
    assert export_text(data, "md", CALL) == CALL


def test_captions_never_overlap():
    lines = [{"t": 0, "speaker": "call", "text": "one two three four five six seven eight nine ten"}, {"t": 2, "speaker": "you", "text": "next"}]
    (s1, e1, _), (s2, e2, _) = captions(lines)
    assert e1 <= s2 and e2 > s2
