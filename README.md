# VoxWorks

A Windows app that turns calls and voice notes into text on your own PC. Nothing leaves your computer: recording,
transcription and encryption all run locally. Built from AutoScript's engine; AutoScript itself stays a separate,
free, open-source app.

VoxWorks is one of the Works apps (with ClipWorks, RoadWorks, LeafWorks and CapWorks). **BaseWorks** installs and
updates them, but VoxWorks also runs on its own: download it, unzip it and start it.

What it does: records a program's audio (a call) or your microphone (voice notes) and transcribes it with
faster-whisper; reads, unlocks and exports the same transcripts AutoScript does (Markdown, plain text, subtitles);
encrypts transcripts you share, with a token only you hand out; runs AutoScript plugins; and sends a transcript to
RoadWorks (cards on a board) or ClipWorks (subtitles on a timeline) when those are open on the same PC.

- Changes: [CHANGELOG.md](CHANGELOG.md)
- Licence: MIT ([LICENSE](LICENSE)); the parts taken from AutoScript are MIT too
  ([engine/LICENSE-AutoScript.txt](engine/LICENSE-AutoScript.txt))

## Install

Download `VoxWorks.zip` from the latest GitHub release, unzip it, and run `VoxWorks\VoxWorks.exe`, or install it with
BaseWorks. `VoxWorks.zip.sha256` beside it holds the zip's SHA-256 (`Get-FileHash VoxWorks.zip` in PowerShell shows
the same value). The build isn't code-signed, so Windows SmartScreen may say "Windows protected your PC": choose
**More info**, then **Run anyway**.

## Develop

Needs Node 22.

```
npm install
npm run dev          # the app with hot reload
npm test             # unit tests (Vitest)
npm run typecheck
npm run build && npx playwright test   # end-to-end tests; on Linux: xvfb-run -a npx playwright test
npm run dist:win     # Windows installer and zip in dist/
npm run icon         # re-render build/icon.png and build/icon.ico from build/icon.svg
npm run screenshots  # take showcase screenshots into docs/screenshots/ (on Linux: xvfb-run -a npm run screenshots)
```

If `npm install` runs with install scripts turned off, Electron's binary is missing; fetch it with
`node node_modules/electron/install.js`.

| Folder | What |
|---|---|
| `src/main/` | Electron's main process: the window, settings, and `engine.ts`, which runs the engine and restarts it if it stops |
| `src/preload/` | `window.scribe`, the window's only way to reach the main process |
| `src/renderer/` | The interface (React): pages, popups, the console stylesheet |
| `src/shared/` | Code both sides use: the engine protocol, themes, settings, formats |
| `src/demo-engine/` | The demo engine: the real protocol with scripted data |
| `tests/unit/`, `tests/e2e/` | Vitest and Playwright tests |

### Engines

The app runs its engine as a separate program and talks to it with JSON lines (`src/shared/protocol.ts`).

- The installed app runs `resources/engine/voxworks-engine.exe`, built from `engine/` (see [engine/README.md](engine/README.md)).
- From source it runs the demo engine (scripted data, nothing recorded), unless `SCRIBE_ENGINE=python` (engine/service.py
  with `SCRIBE_PYTHON`) or `SCRIBE_ENGINE=<path to an engine program>`.
- `SCRIBE_DEMO_SPEED=8` makes the demo engine's time run 8 times faster (the end-to-end tests use it).
- `SCRIBE_PLANNER_AGENT` and `SCRIBE_STUDIO_AGENT` name RoadWorks' and ClipWorks' `agent.json`, and `BF_MCP_PORT`
  ClipWorks' port when it has none, for Send to RoadWorks and ClipWorks (the tests point them at stand-in servers).
- `SCRIBE_AUTOSCRIPT_DIR` stands in for `%APPDATA%\AutoScript` (AutoScript's settings and token vault, which VoxWorks
  reads and never changes). The end-to-end tests point it at an empty folder.
- `SCRIBE_LAUNCHER_SETTINGS` names a BaseWorks settings file to read before the one beside the program (the
  end-to-end tests use it; see "BaseWorks" below).
- `SCRIBE_E2E=1` (the end-to-end tests and `npm run screenshots`) never shows the window, mutes it, and lets several
  copies run at once; `SCRIBE_SINGLE_INSTANCE=1` keeps it to one VoxWorks per settings folder, as in normal use.

The Windows build needs the engine built first: `python engine/build.py`, then `npm run dist:win`.

### Releases

Set the version in `package.json`, add its `## <version>` section to `CHANGELOG.md` (the release notes, and what
users see the first time they open the update: plain words, a few short lines, as the note at its top says),
commit, then tag and push: `git tag v0.8.0 && git push origin v0.8.0`.
The very first time VoxWorks opens on a PC (no version seen recorded in settings.json) it shows the welcome tour from
`WELCOME.md` instead: one page per `## ` feature, skippable. Finishing or skipping it records the version, so the
changelog shows from the next update on (`openingScreen` in `src/shared/changelog.ts`).
`.github/workflows/release.yml` builds the engine and the app on Windows and makes a GitHub release with
`VoxWorks.zip` (one `VoxWorks` folder holding `VoxWorks.exe`) and `VoxWorks.zip.sha256`. BaseWorks installs and
updates from these releases; VoxWorks has no updater of its own.

### BaseWorks

BaseWorks unpacks `VoxWorks.zip` into its install folder and writes `VoxWorks.settings.json` beside `VoxWorks.exe`:
`{"ManagedBy": "BaseWorks", "DataFolder": "<chosen>\\Works\\VoxWorks"}`. VoxWorks reads `DataFolder` (a full path),
from there or from `%APPDATA%\VoxWorks\` (`src/main/launcher.ts`). On the first start it saves transcripts there
instead of asking, and only offers to copy AutoScript's tokens when there are any. A folder picked later in Settings
wins. Without the file, VoxWorks asks where to save transcripts. It also reads `ConnectorPath`, `SuitePath` and
`AiApps` (see "AI agents" below).

However VoxWorks is closed (its window, the launcher's close request, or `VoxWorks.exe --quit`, which the launcher
sends when VoxWorks is still running 4 s after its close request), a recording in progress is stopped as STOP does
and saved before VoxWorks exits (`src/main/quit.ts`, `src/main/index.ts`). `--quit` never shows the window; if the
recording can't be stopped and saved it leaves VoxWorks open and says why in its log, and with no VoxWorks running it
ends at once.

Settings, custom themes and the window position are in `%APPDATA%\VoxWorks\settings.json`. Plugins go in `plugins\`
beside `VoxWorks.exe` (from source: `%APPDATA%\VoxWorks\plugins`). VoxWorks ships no plugins; AutoScript plugins
copied there are listed on the Plugins page and stay off until you turn them on.

### AI agents (MCP)

Settings › General › AI agents › **Let AI agents use VoxWorks** (off by default) starts an MCP server for agents such
as Claude Code or RoadWorks' agent panel (`src/main/agent.ts`): Streamable HTTP with plain JSON answers at
`POST http://127.0.0.1:47831/mcp` (another free port if that one is taken), on this PC only, with
`Authorization: Bearer <token>`. Requests with an `Origin` header or another host name are refused; `GET /health`
answers without the token. VoxWorks has no prompts or resources: `prompts/list`, `resources/list`,
`resources/templates/list`, `logging/setLevel` and `completion/complete` get empty answers. While it is on,
`%APPDATA%\VoxWorks\agent.json` holds `{port, token, pid, version, launch}` (`launch`: the command that starts
VoxWorks) and `agent-tools.json` beside it `{version, name, instructions, tools}` (the tools exactly as `tools/list`
answers them); turning it off closes the server and removes both, so turning it on again makes a new token. Closing
VoxWorks leaves them, as agents are still switched on. `npm run build` also makes
`resources/mcp/agent-tools.default.json` in the same shape from the same tool definitions (`scripts/default-tools.cjs`,
`src/shared/mcp.ts`), shipped with the app.

Installed by BaseWorks, whose `VoxWorks.settings.json` beside the exe names `ConnectorPath`, AI apps run
**Works Connector**, BaseWorks' one connector for every Works app, so nothing of VoxWorks' runs until an AI uses it:

```
command: <ConnectorPath>
args:    ["--app", "voxworks", "--agent-file", "%APPDATA%\VoxWorks\agent.json",
          "--default-tools", "<install folder>\resources\mcp\agent-tools.default.json",
          "--needs-ai-switch", "--launch", "<install folder>\VoxWorks.exe"]
```

BaseWorks writes this entry (named `voxworks`) into the AI apps' configs itself, from its AI APPS page, for every
Works app at once. VoxWorks never changes an AI app's config.

Without a `ConnectorPath` (VoxWorks on its own, or run from source), AI apps connect through a stdio connector:
`src/agent-shim/voxworks-mcp.ts`, bundled by `npm run shim` (part of `npm run build`) to
`resources/mcp/voxworks-mcp.cjs` and shipped beside the app. The app runs it with VoxWorks' own program, so no Node
install, cmd or npx is involved:

```
command: <install folder>\VoxWorks.exe
args:    ["<install folder>\resources\mcp\voxworks-mcp.cjs"]
env:     ELECTRON_RUN_AS_NODE=1
         WORKS_SCRIBE_AGENT_FILE=%APPDATA%\VoxWorks\agent.json
         WORKS_SCRIBE_LAUNCH=["<install folder>\VoxWorks.exe"]
```

It reads `agent.json`, checks `/health`, and relays JSON lines from stdin to `/mcp` with the token. Without
`agent.json` (agents switched off) it answers every request with an error saying to turn on Settings › AI agents ›
Let AI agents use VoxWorks. With `agent.json` but nothing answering (VoxWorks closed), an AI app starting a session
doesn't open VoxWorks: the connector answers `initialize` and `ping` itself, takes notifications, and answers
`tools/list` from `agent-tools.json`. Only a request it can't answer (`tools/call`, or `tools/list` before VoxWorks
has written its tools) starts VoxWorks (detached, no console window), waits up to 30 s, and is relayed.

AI apps (Claude Code, Codex, Claude Desktop, Cursor and Hermes) are connected in BaseWorks, on its AI APPS page.
BaseWorks also writes `SuitePath` (its `BaseWorks.exe`) and `AiApps` (the AI apps connected to VoxWorks as it last
saw them, such as `["Claude Code", "Hermes"]`) into `VoxWorks.settings.json`, refreshed at each of its starts,
installs, Connects and Removes. Below the switches, Settings shows those AI apps, read each time it opens
(`src/main/launcher.ts`), and **Connect in BaseWorks** runs `<SuitePath> --ai-apps` (detached, never through a
shell), which opens BaseWorks on that page. With a settings file that names no `SuitePath` Settings asks to update
BaseWorks; without BaseWorks (VoxWorks on its own, or run from source) it says VoxWorks can be installed through it.
Any AI app can also get the entry above as JSON or TOML to copy (`src/main/connect.ts`).

- Reading: `list_transcripts`, `search_transcripts`, `read_transcript`, `live_transcript`, `get_status`. Ids are file
  names in the transcripts folder. An encrypted transcript reads only when VoxWorks has its token; agents never get one.
- With **Agents can edit** on as well: `rename_transcript`, `pin_transcript`, `add_mark` (live recording),
  `export_transcript` (into `Exports\` in the transcripts folder), `send_to_planner`, `send_to_studio` (as Review's
  Send, to RoadWorks and ClipWorks). Otherwise they answer with an error naming the switch.
- No tool starts or stops a recording, or reaches tokens, plugins or settings. Each call's tool name goes in the log
  on the Plugins page.
