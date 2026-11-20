# VoxWorks engine

The program that records, transcribes, encrypts and manages transcripts. The app (Electron) starts it and talks to it
with JSON lines on stdin and stdout; the protocol is in `../src/shared/protocol.ts`.

| File | What |
|---|---|
| `service.py` | The engine: commands, events, the recording pipeline |
| `library.py` | The transcripts folder: listing, reading, names and pins, deleting, exports |
| `scribe_worker.py` | AutoScript's transcription worker, reporting lines and segments as they finish |
| `plugin_ui.py` | Opens AutoScript plugins' Tk settings windows |
| `testing.py` | Test stand-ins for capture and the model, active only with `SCRIBE_TEST_*` variables |
| `capture.py`, `transcriber.py`, `transcript_security.py`, `plugin_api.py`, `plugin_manager.py` | From AutoScript 4.0.8 (MIT, see `LICENSE-AutoScript.txt`); each file's docstring lists what VoxWorks changed |
| `build.py` | Builds `dist/voxworks-engine/` with PyInstaller for the installer |
| `bundle_plugins.py` | Puts plugins VoxWorks would ship into `dist/plugins/` for the installer (it ships none now; see the file) |

Compatibility with AutoScript is deliberate: the same `.asenc` format, the same token vault layout, the same
`.names.json` and `.pinned.json`, the same transcript text, and plugin API 1. The tests check the encryption against
AutoScript's own code (`tests/fixtures/autoscript_transcript_security.py`).

## Develop

Python 3.12 (as AutoScript's builds; plugins made for AutoScript, such as its Discord one, rely on `audioop`, which 3.13 removed).

```
python -m venv engine/.venv
engine/.venv/Scripts/pip install -r engine/requirements-dev.txt     # Linux/macOS: engine/.venv/bin/pip
engine/.venv/Scripts/python -m pytest engine/tests
engine/.venv/Scripts/python engine/bundle_plugins.py                 # only when VoxWorks ships plugins (none now)
engine/.venv/Scripts/python engine/build.py                          # dist/voxworks-engine/voxworks-engine.exe
```

Run the app on this engine instead of the demo: `SCRIBE_ENGINE=python npm run dev` (it uses `SCRIBE_PYTHON`, default
`py`). Recording needs Windows; elsewhere the engine still lists, opens, unlocks and exports transcripts.

Off Windows there is no DPAPI, so saving a token needs `SCRIBE_INSECURE_VAULT=1`, which stores tokens only
base64-encoded. It is for tests and development, never for real transcripts.

`tests/test_real_speech.py` transcribes real speech with the tiny model when `SCRIBE_TEST_SPEECH_WAV` names a
recording of "The convoy leaves the airfield at nine tonight." The Windows CI makes one with Windows' speech
synthesizer. The model downloads from Hugging Face the first time.
