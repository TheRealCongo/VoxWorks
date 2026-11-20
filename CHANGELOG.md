<!--
People see the newest section the first time they open an update (the app never shows this note). Write it in plain
words: a few short lines on what changed for them, with no internal names (code, files, branches). Each section starts
with "## <version>", which the release workflow checks.
-->
# Changelog

## 0.8.0

- **A new name: VoxWorks.** The app is now called VoxWorks and is one of the Works apps. BaseWorks installs and
  updates it, and it also runs on its own: download it from the release page, unzip it and start it.
- **Now open source.** VoxWorks is free and open source under the MIT licence.
- **No Discord plugin comes with it any more.** Plugins still work: put a plugin's folder in the plugins folder beside
  the app and turn it on in Plugins.
- **The settings file has a new name**, VoxWorks.settings.json, which BaseWorks writes beside the app.
- **A new icon** on the taskbar, the desktop shortcut and the window.
- **A new look.** A coloured strip runs down the left side with the name VoxWorks on it. Labels are now written in
  normal capitals, not all capitals, and there are three themes: Light (the new default), Dark and High contrast. If you
  used Console, Midnight or OD green before, you now have Dark; Paper became Light. Your own themes still work.
- **Switch between Works apps** with the small buttons on the strip (Ba, Cu, Ro, Vo, Ca, Le). They open the app, or bring
  it to the front if it is already open. Without BaseWorks installed they say so instead.
- **Where things moved.** The page tabs (Capture, Library, Review, Share, Plugins) are now across the top, next to the
  Source, Target, Model and Elapsed readouts. New recording, Unlock and Open folder are on the bar under them, and the
  buttons that show or hide a page's panels are at the right end of that bar, under "Panels". Device or Notes and
  Encrypted or Plain are in the bar along the bottom, with the engine and recording state and the version. Settings,
  Help (the Welcome tour and What's new) and Open folder are on the strip.
- **Search commands.** Press Ctrl K, or use the box at the top, to find any command: go to a page, show or hide a panel,
  start a recording, mark a moment, open Settings or another Works app.
- **The accent colour is now the app colour.** It starts as the VoxWorks orange in every theme; pick another colour in
  Settings, or press "VoxWorks colour" to go back.

## 0.7.0

- Two copies of the same plugin no longer stop both: the first one works, and the other is listed as a duplicate.

## 0.6.4

- Connecting AI apps has moved to the launcher's AI APPS page, which now includes Hermes. Settings shows which AI apps
  are connected and opens the launcher to change that.

## 0.6.3

- STOP no longer loses the last lines of a recording of everything you hear when the call ended a few seconds earlier.
- The first lines after a quiet stretch now show the right time, instead of the time the recording started.
- When the program you're recording (like Discord) closes, the lines from just before it closed are now kept.
- A hiccup in your sound device during a recording no longer loses the lines from just before it.
- While a recording starts, the app now says whether it's setting up the audio or loading the speech model.
- Task Manager now shows the app's engine by name instead of a blank.
- A locked transcript in the Library no longer shows as LIVE. Its length shows once you unlock it.

## 0.6.2

- Recording one program (like Discord) no longer gets stuck on "Loading the speech model…".
- STOP now works while a recording is starting: it cancels it and nothing is saved.
- AI apps now reach the app through the launcher's connector, so it doesn't run in the background unless you open it
  or ask an AI to use it. If an AI app was connected, the app updates its connection for you.
- Closing the app while you're recording, or the launcher closing it for an update, now stops and saves the recording
  first.

## 0.6.1

A small safety fix.

- Open folder now opens only the app's own folders (your transcripts and plugins), nothing else.

## 0.6.0

The launcher now installs and updates the app.

- Updates come through the launcher, so the app no longer updates itself.
- On a new install, transcripts go in the launcher's work folder and the app doesn't ask where. You can still change
  the folder in Settings.
- Already using the app? Your transcripts stay where they are.
- AI agents like Claude can now find and read your transcripts, if you switch it on in Settings. They can't start
  recordings.
- Connect AI apps like Claude, Codex and Cursor from Settings in one click.

## 0.5.0

Send to the board and timeline apps, and a fix that matters for every recording.

- Review › Send: the transcript becomes a note card on the board open in the board app, and its marks a checklist
  beside it. The board app has to be open with agent editing on.
- Review › Send: the transcript becomes subtitles on the timeline open in the video editor, from its start or from the
  playhead, each at its time in the recording. Ctrl+Z in the editor takes them off again.
- Both ask first, say what goes where, and say why when the other app can't take it.
- Fixed: with the newest version of the audio library the speech model uses, every segment failed to transcribe.

## 0.4.0

- A segment the speech model can't transcribe now shows in the live transcript and the plugin log, not only in the
  saved file.

## 0.3.0

Plugins, the first-run setup and this welcome screen.

- First start asks where transcripts are saved: Documents, AutoScript's transcripts folder (both apps then list the
  same transcripts), or a folder you pick. When AutoScript has saved tokens on this PC, it offers to copy them too.
- After an update, this screen lists what changed since the version you last used. Settings › General › What's new
  shows it again.
- AutoScript's Discord Voice Transcriber plugin works here: put its folder in `plugins\` beside the app. Its sessions
  show in Library › From plugins as "Discord voice: <channel>", and open with the tokens it saves in AutoScript's vault
  (the app reads that vault and never changes it).
- Transcripts that plugins or AutoScript write appear in the Library by themselves, without a refresh.
- Plugins page: each plugin's status and any error, the plugins folder with a button to open it, and a button to look
  for new plugins. A plugin's settings window opens in front of the app.

## 0.2.0

The real engine: the app now records and transcribes, using AutoScript's capture and speech model.

- Record a call (one program on its own, or everything you hear after asking) or a voice note. Text appears as each
  segment is transcribed, with live levels and segments. The token of a new encrypted recording goes on your
  clipboard for a minute, as in AutoScript.
- Transcripts are AutoScript's: the same .asenc files, tokens, names and pins, so each app opens the other's.
  Transcripts recorded elsewhere show as locked until you unlock them with their token.
- Settings › General copies AutoScript's saved tokens, so transcripts it recorded on this PC open here too.
- Review saves Markdown, plain text and subtitles (.srt).
- Marks are saved in the transcript, so they come back in Review.

## 0.1.0

The first build: the whole app, running on the demo engine. Nothing is recorded yet; the real engine comes next.

- A console look, with Capture, Library, Review, Share and Plugins pages. The top bar's pane tabs show and hide panes,
  and the app remembers them.
- Capture: pick a program or switch to Notes, confirm "Before you record" for calls, then watch the transcript,
  segments and levels live. Mark moments with MARK or Ctrl M.
- Library: collections, search, rename, pin and delete. Review: speakers, marks and find.
- Share: the token vault and unlocking a shared .asenc file. Plugins: turn plugins on and off, with their manifest and log.
- Settings: model, segment length, transcripts folder, microphone and audio chunks. Appearance: five theme presets
  (Console, Midnight, OD green, Paper, High contrast), your own themes to edit, import and export, and an accent colour
  from a set of swatches or a hue slider. The app icon always keeps its own colors.
- The engine runs as its own program. If it stops, the app restarts it and says so.
