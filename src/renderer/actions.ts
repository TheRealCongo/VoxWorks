/** Everything the window does: engine calls, engine events, settings. Errors become toasts with the engine's reason. */
import type { ArgsOf, Command, EngineEvent, ResultOf, TranscriptMeta } from '@shared/protocol'
import { SYSTEM_OUTPUT } from '@shared/protocol'
import { PANES, type AppSettings, type PageId } from '@shared/settings'
import { timecode } from '@shared/format'
import { DEFAULT_THEME_ID, duplicateTheme, findTheme, isBuiltin, type ThemeDef } from '@shared/theme'
import { NO_SWITCH_TEXT } from '@shared/works'
import { captionsOf, plannerNodes } from '@shared/suite'
import type { EngineInfo } from '@shared/api'
import { notesUnseen, openingScreen } from '@shared/changelog'
import { get, set, type Collection, type Welcome } from './store'

const api = (): Window['scribe'] => window.scribe

class CallError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}

async function call<K extends Command>(cmd: K, args: ArgsOf<K>): Promise<ResultOf<K>> {
  const r = await api().engine.call(cmd, args)
  if (!r.ok) throw new CallError(r.error.code, r.error.message)
  return r.result
}

let toastSeq = 0
let toastTimer: ReturnType<typeof setTimeout> | null = null
export function toast(text: string, kind: 'ok' | 'error' = 'ok'): void {
  set({ toast: { id: ++toastSeq, text, kind } })
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => set({ toast: null }), kind === 'error' ? 6000 : 3000)
}

/** Runs an action and turns a failure into an error toast. */
async function attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn()
  } catch (e) {
    toast((e as Error).message || 'Something went wrong.', 'error')
    return undefined
  }
}

// ---------- start-up ----------

export async function init(): Promise<void> {
  const [version, settings, engine, launcherSetup, agentUrl] = await Promise.all([
    api().version(), api().settings.get(), api().engine.info(), api().app.launcherSetup(), api().agents.url()
  ])
  set({ version, settings, engine, launcherSetup, agentUrl, loaded: true })
  // BaseWorks chose where transcripts go when it installed VoxWorks, so only AutoScript's tokens are left to offer,
  // and without any there is nothing to ask.
  if (launcherSetup && !launcherSetup.tokens) void patchSettings({ folder: launcherSetup.folder, setupDone: true })
  // The first open ever: the welcome tour, before any other first-run prompt. Otherwise the setup, or What's new.
  if (openingScreen(settings.lastSeenVersion, version) === 'tour') set({ popup: 'tour' })
  else nextPrompt()
  api().engine.onEvent(onEvent)
  api().engine.onInfo(onInfo)
  api().app.onFolderChanged(onFolderChanged)
  if (engine.state === 'ready') await loadAll()
}

async function loadAll(): Promise<void> {
  // The library first: listing the folder tells the engine where plugins should write.
  await Promise.all([refreshTargets(), refreshVault(), refreshLogs(), refreshLibrary().then(refreshPlugins)])
  set({ listsLoaded: true })
}

/** Something wrote to the transcripts folder (a plugin, AutoScript, the Explorer). The live recording's own writes don't count. */
function onFolderChanged(names: string[]): void {
  const s = get()
  if (!s.listsLoaded || s.engine.state !== 'ready') return
  const live = s.rec.path ? fileName(s.rec.path) : null
  if (names.length && names.every((n) => n === live || n.endsWith('.tmp'))) return
  void refreshLibrary(true)
}

function onInfo(info: EngineInfo): void {
  const was = get().engine
  set({ engine: info })
  if (info.state === 'ready' && was.state !== 'ready') void loadAll()
  if (info.state !== 'ready' && was.state === 'ready' && get().rec.state !== 'idle') {
    set({ rec: { ...get().rec, state: 'idle', startedAt: null }, levels: { call: 0, mic: 0 } })
    toast('The engine stopped during the recording. Text up to the last finished segment is in the transcript.', 'error')
  }
}

function onEvent(e: EngineEvent): void {
  const s = get()
  switch (e.event) {
    case 'status': {
      if (e.state === 'starting') {
        set({ rec: { ...s.rec, state: 'starting', recordId: e.record_id ?? null, path: e.path ?? null, step: null }, lines: [], marks: [], queue: [], peaks: { call: 0, mic: 0 } })
      } else if (e.state === 'recording') {
        set({ rec: { ...s.rec, state: 'recording', recordId: e.record_id ?? s.rec.recordId, path: e.path ?? s.rec.path, startedAt: Date.now(), device: e.device ?? null } })
      } else if (e.state === 'stopping') {
        set({ rec: { ...s.rec, state: 'stopping' } })
      } else {
        set({ rec: { ...s.rec, state: 'idle', startedAt: null }, levels: { call: 0, mic: 0 } })
      }
      break
    }
    case 'start_step':
      if (s.rec.state === 'starting') set({ rec: { ...s.rec, step: e.step } })
      break
    case 'levels':
      set({ levels: { call: e.call, mic: e.mic }, peaks: { call: Math.max(s.peaks.call, e.call), mic: Math.max(s.peaks.mic, e.mic) } })
      break
    case 'segment': {
      const queue = s.queue.filter((q) => q.n !== e.n)
      queue.push({ n: e.n, state: e.state, seconds: e.seconds })
      queue.sort((a, b) => b.n - a.n)
      set({ queue: queue.slice(0, 4) })
      break
    }
    case 'line':
      set({ lines: [...s.lines, { t: e.t, speaker: e.speaker, text: e.text }] })
      break
    case 'saved':
      upsert(e.meta, true)
      toast(`Saved ${fileName(e.meta.path)}`)
      void refreshVault()
      break
    case 'log':
      set({ logs: [...s.logs.slice(-499), { time: e.time, source: e.source, text: e.text }] })
      break
    case 'error':
      toast(e.message, 'error')
      break
    case 'notice':
      toast(e.text)
      break
    case 'mark':
      set({ marks: [...s.marks, { t: e.t, label: e.label }] })
      toast(`An AI agent marked ${timecode(e.t)}`)
      break
  }
}

export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

function upsert(meta: TranscriptMeta, top = false): void {
  const lib = get().library
  const exists = lib.some((m) => m.path === meta.path)
  set({ library: top || !exists ? [meta, ...lib.filter((m) => m.path !== meta.path)] : lib.map((m) => (m.path === meta.path ? meta : m)) })
  // The first transcript in an empty library is selected, so Details isn't left blank.
  if (!get().selected) set({ selected: meta.path })
  const r = get().review
  if (r && r.meta.path === meta.path) set({ review: { ...r, meta } })
}

export async function restartEngine(): Promise<void> {
  set({ engine: await api().engine.restart() })
}

// ---------- settings ----------

export async function patchSettings(patch: Partial<AppSettings>): Promise<void> {
  set({ settings: { ...get().settings, ...patch } })
  const saved = await api().settings.set(patch)
  set({ settings: saved })
}

export function go(page: PageId): void {
  set({ page })
}

export function togglePane(page: PageId, id: string): void {
  const hidden = get().settings.hiddenPanes[page] ?? []
  const next = hidden.includes(id) ? hidden.filter((x) => x !== id) : [...hidden, id]
  if (next.length >= PANES[page].length) return // one pane always stays
  void patchSettings({ hiddenPanes: { ...get().settings.hiddenPanes, [page]: next } })
}

export function setMode(mode: 'device' | 'notes'): void {
  if (get().rec.state !== 'idle') return toast('Stop the recording before switching between Device and Notes.', 'error')
  void patchSettings({ mode })
}

export function setEncrypted(encrypted: boolean): void {
  void patchSettings({ encrypted })
  toast(encrypted ? 'New recordings save as encrypted .asenc files.' : 'New recordings save as plain Markdown (.md).')
}

// ---------- capture ----------

export async function refreshTargets(): Promise<void> {
  const targets = await attempt(() => call('targets.list', {}))
  if (targets) set({ targets })
}

export function pickTarget(name: string): void {
  if (get().rec.state !== 'idle') return
  void patchSettings({ target: name })
}

/** Start: a call needs the "Before you record" confirmation first; a voice note doesn't. */
export function requestStart(): void {
  const s = get()
  if (s.rec.state !== 'idle') return
  if (s.engine.state !== 'ready') return toast("The engine isn't running yet.", 'error')
  if (s.settings.mode === 'device') {
    if (!s.settings.target || !s.targets.some((t) => t.name === s.settings.target)) {
      go('capture')
      return toast('Pick the program to record under Source.', 'error')
    }
    set({ popup: 'consent' })
    return
  }
  void begin(null)
}

export async function begin(consentAt: string | null, allowFull = false): Promise<void> {
  const s = get().settings
  set({ popup: null, isolation: null, rec: { ...get().rec, consentAt } })
  go('capture')
  const r = await api().engine.call('capture.start', {
    mode: s.mode,
    target: s.mode === 'device' ? s.target : null,
    mic: s.mode === 'notes' ? true : s.mic,
    chunk_seconds: s.chunkSeconds,
    model: s.model,
    keep_audio: s.keepAudio,
    encrypted: s.encrypted,
    consent_at: s.mode === 'device' ? consentAt : null,
    folder: s.folder ?? '',
    allow_full: allowFull
  })
  if (!r.ok) {
    if (r.error.code === 'cancelled') return // STOP while starting; stop() said so
    // AutoScript asks before falling back to everything you hear; so does VoxWorks.
    if (r.error.code === 'isolation_failed') return set({ popup: 'isolation', isolation: r.error.message })
    return toast(r.error.message, 'error')
  }
  if (r.result.token_copied) toast("Recording. This transcript's token is on your clipboard for a minute.")
  else toast(s.mode === 'notes' ? 'Recording a voice note.' : `Recording ${s.target === SYSTEM_OUTPUT ? 'everything you hear' : s.target}.`)
}

export async function stop(): Promise<void> {
  const state = get().rec.state
  if (state === 'starting') {
    // While the audio opens or the speech model loads (the first time, it downloads), STOP cancels and nothing is kept.
    // not_recording: the start failed just now, and its own error says why.
    const r = await api().engine.call('capture.stop', {})
    if (!r.ok && r.error.code === 'cancelled') toast('Recording cancelled.')
    else if (!r.ok && r.error.code !== 'not_recording') toast(r.error.message, 'error')
    return
  }
  if (state !== 'recording') return
  await attempt(() => call('capture.stop', {}))
}

export async function mark(): Promise<void> {
  if (get().rec.state !== 'recording') return
  const m = await attempt(() => call('capture.mark', {}))
  if (!m) return
  set({ marks: [...get().marks, m] })
  toast(`Marked ${timecode(m.t)}`)
}

// ---------- library ----------

export async function refreshLibrary(quiet = false): Promise<void> {
  const folder = get().settings.folder ?? ''
  const library = quiet ? await call('library.list', { folder }).catch(() => undefined) : await attempt(() => call('library.list', { folder }))
  if (!library) return
  const sel = get().selected
  set({ library, selected: sel && library.some((m) => m.path === sel) ? sel : (library[0]?.path ?? null) })
}

export function setCollection(collection: Collection): void {
  set({ collection })
}

export function select(path: string): void {
  set({ selected: path })
}

export async function rename(path: string, name: string): Promise<boolean> {
  const meta = await attempt(() => call('transcript.rename', { path, name }))
  if (meta) upsert(meta)
  return !!meta
}

export async function pin(meta: TranscriptMeta): Promise<void> {
  const r = await attempt(() => call('transcript.pin', { path: meta.path, pinned: !meta.pinned }))
  if (r) upsert(r)
}

export async function remove(meta: TranscriptMeta): Promise<void> {
  const r = await attempt(() => call('transcript.delete', { path: meta.path }))
  if (!r) return
  const library = get().library.filter((m) => m.path !== meta.path)
  set({ library, selected: library[0]?.path ?? null, review: get().review?.meta.path === meta.path ? null : get().review })
  toast(`Deleted ${meta.name}`)
  void refreshVault()
}

export async function openReview(path: string): Promise<void> {
  const r = await api().engine.call('transcript.read', { path })
  if (!r.ok) {
    if (r.error.code === 'locked') {
      setUnlockPath(path)
      go('share')
    }
    return toast(r.error.message, 'error')
  }
  set({ review: r.result, page: 'review', find: '' })
}

export async function copyToken(recordId: string): Promise<void> {
  const r = await api().app.copyToken(recordId)
  if (r.copied) toast('Token copied. Send it separately from the file.')
  else toast(r.message ?? "That transcript's token couldn't be copied.", 'error')
}

export async function exportTranscript(path: string, format: 'md' | 'txt' | 'srt', name: string): Promise<void> {
  const r = await api().app.exportTranscript(path, format, name)
  if (!r) return
  if ('error' in r) return toast(r.error, 'error')
  toast(`Saved ${fileName(r.path)}`)
}

export async function importAutoScriptTokens(): Promise<void> {
  const r = await api().app.importAutoScriptTokens()
  if ('error' in r) return toast(r.error, 'error')
  toast(r.added ? `Copied ${r.added} token${r.added === 1 ? '' : 's'} from AutoScript.` : 'AutoScript has no tokens this PC is missing.')
  void refreshLibrary()
  void refreshVault()
}

// ---------- share ----------

export async function refreshVault(): Promise<void> {
  const vault = await attempt(() => call('vault.list', {}))
  if (vault) set({ vault })
}

export function setUnlockPath(path: string | null): void {
  set({ unlock: { ...get().unlock, path, error: null } })
}

export async function unlock(token: string): Promise<boolean> {
  const path = get().unlock.path
  if (!path) {
    set({ unlock: { ...get().unlock, error: 'Choose or drop the .asenc file first.' } })
    return false
  }
  if (!token.trim()) {
    set({ unlock: { ...get().unlock, error: 'Paste the token you were sent.' } })
    return false
  }
  set({ unlock: { ...get().unlock, busy: true, error: null } })
  const r = await api().engine.call('share.unlock', { path, token: token.trim() })
  if (!r.ok) {
    set({ unlock: { path, busy: false, error: r.error.message } })
    return false
  }
  set({ unlock: { path: null, busy: false, error: null } })
  upsert(r.result, true)
  set({ selected: r.result.path })
  toast(`Unlocked ${r.result.name}. It's in Library under Shared with me.`)
  void refreshVault()
  return true
}

// ---------- plugins ----------

export async function refreshPlugins(): Promise<void> {
  const plugins = await attempt(() => call('plugins.list', {}))
  if (!plugins) return
  const sel = get().pluginSel
  set({ plugins, pluginSel: sel && plugins.some((p) => p.id === sel) ? sel : (plugins[0]?.id ?? null) })
}

export async function refreshLogs(): Promise<void> {
  const logs = await attempt(() => call('log.recent', {}))
  // The engine's log, with what AI agents did (the main process's lines, which the engine doesn't keep).
  if (logs) set({ logs: [...logs, ...get().logs.filter((l) => l.source === 'agent')].sort((a, b) => Date.parse(a.time) - Date.parse(b.time)) })
}

export async function setPluginEnabled(id: string, enabled: boolean): Promise<void> {
  const p = await attempt(() => call(enabled ? 'plugins.enable' : 'plugins.disable', { id }))
  if (p) set({ plugins: get().plugins.map((x) => (x.id === id ? p : x)) })
}

export async function configurePlugin(id: string): Promise<void> {
  const r = await attempt(() => call('plugins.configure', { id }))
  if (r && !r.opened) toast(get().engine.hello?.demo ? 'The demo engine has no plugin settings to open.' : 'This plugin has no settings window.')
}

export async function openPluginsFolder(): Promise<void> {
  const dir = await api().app.pluginsDir()
  const err = await api().app.openFolder('plugins')
  if (err) toast(`Couldn't open ${dir}: ${err}`, 'error')
}

// ---------- the other Works apps ----------

export function askSend(to: 'planner' | 'studio'): void {
  if (get().review) set({ popup: 'send', sendTo: to })
}

/** Sends the transcript in Review. Returns the reason when it couldn't (the popup shows it), or null when sent. */
export async function sendReview(opts: { marks: boolean; at: 'start' | 'playhead' }): Promise<string | null> {
  const s = get()
  const r = s.review
  if (!r || !s.sendTo) return 'Open a transcript in Review first.'
  if (s.sendTo === 'planner') {
    const res = await api().suite.toPlanner(plannerNodes(r.meta, r.lines, r.marks, opts.marks))
    if ('error' in res) return res.error
    toast(`Added ${res.added === 1 ? 'a card' : `${res.added} cards`} to the board open in RoadWorks.`)
  } else {
    const res = await api().suite.toStudio(captionsOf(r.lines), opts.at)
    if ('error' in res) return res.error
    toast(`Added ${res.created} subtitle${res.created === 1 ? '' : 's'} to ${res.project ? `“${res.project}”` : 'the open timeline'} in ClipWorks, from frame ${res.from}. Ctrl+Z in ClipWorks undoes it.`)
  }
  set({ popup: null, sendTo: null })
  return null
}

/** The spine's switcher: opens another Works app or brings its window forward; a toast says when it can't. */
export async function openWorksApp(id: string): Promise<void> {
  const text = await api().works.openApp(id)
  if (text) toast(text, text === NO_SWITCH_TEXT ? 'ok' : 'error')
}

// ---------- AI agents ----------

/** Settings › AI agents: the main process starts or stops the server as it saves the switch. */
export async function setAgents(patch: Pick<Partial<AppSettings>, 'agents' | 'agentsEdit'>): Promise<void> {
  await patchSettings(patch)
  set({ agentUrl: await api().agents.url() })
}

/** Settings › AI agents › Connect in BaseWorks: BaseWorks opens on its AI APPS page. */
export async function openSuiteAiApps(): Promise<void> {
  const err = await api().agents.openSuite()
  if (err) toast(`Couldn't open BaseWorks: ${err}`, 'error')
}

export async function copyAgentSetup(kind: 'json' | 'toml'): Promise<void> {
  if (await api().agents.copy(kind)) toast(`Copied. Paste it into the AI app's MCP settings${kind === 'toml' ? ' (Codex: config.toml)' : ''}.`)
}

// ---------- first run and welcome ----------

/** The first-run choice (or BaseWorks' folder). Copying AutoScript's tokens is offered there too. */
export async function finishSetup(folder: string, copyTokens: boolean): Promise<void> {
  await patchSettings({ folder, setupDone: true })
  if (copyTokens) await importAutoScriptTokens()
  nextPrompt()
  await refreshLibrary()
  void refreshPlugins()
}

/** The first-run setup while it is still to do; else What's new after an update; else nothing. */
function nextPrompt(): void {
  const { settings, version } = get()
  if (!settings.setupDone) set({ popup: 'setup' })
  else if (openingScreen(settings.lastSeenVersion, version) === 'notes') showWelcome('update', settings.lastSeenVersion)
  else set({ popup: null })
}

/**
 * SKIP TOUR, GET STARTED or Esc on the welcome tour. It counts as seen for this version, so the changelog waits for
 * the next update; then the first-run setup, if it is still to do.
 */
export function endTour(): void {
  void patchSettings({ lastSeenVersion: get().version })
  nextPrompt()
}

/** What's new. This version's notes count as seen as soon as they show, so they never show twice. */
function showWelcome(kind: Welcome['kind'], since: string | null = null): void {
  const { settings, version } = get()
  set({ popup: 'welcome', welcome: { kind, since } })
  if (notesUnseen(settings.lastSeenVersion, version)) void patchSettings({ lastSeenVersion: version })
}

export function showWhatsNew(): void {
  showWelcome('notes')
}

/** Help › Welcome tour. */
export function showTour(): void {
  set({ popup: 'tour' })
}

/** Ctrl K: the list of commands. */
export function openCommands(): void {
  set({ popup: 'commands' })
}

/** Closes the open popup. The first-run setup can't be closed; it has to be answered. Closing the tour skips it. */
export function closePopup(): void {
  const s = get()
  if (s.popup === 'setup') return
  if (s.popup === 'tour') return endTour()
  set({ popup: null, welcome: null, sendTo: null, ...(s.popup === 'isolation' ? { isolation: null } : {}) })
}

// ---------- appearance ----------

export function setTheme(themeId: string): void {
  void patchSettings({ themeId })
}

export function duplicateCurrentTheme(): void {
  const s = get().settings
  const copy = duplicateTheme(findTheme(s.themeId, s.customThemes), s.customThemes)
  void patchSettings({ customThemes: [...s.customThemes, copy], themeId: copy.id })
  toast(`Made “${copy.name}”. Change any color below.`)
}

export function updateCustomTheme(theme: ThemeDef): void {
  if (isBuiltin(theme.id)) return
  void patchSettings({ customThemes: get().settings.customThemes.map((t) => (t.id === theme.id ? theme : t)) })
}

export function deleteCustomTheme(id: string): void {
  const s = get().settings
  const t = s.customThemes.find((x) => x.id === id)
  if (!t) return
  void patchSettings({ customThemes: s.customThemes.filter((x) => x.id !== id), themeId: s.themeId === id ? DEFAULT_THEME_ID : s.themeId })
  toast(`Deleted the “${t.name}” theme.`)
}

export async function importTheme(): Promise<void> {
  const r = await api().app.importTheme()
  if (!r) return
  if ('error' in r) return toast(`That file isn't a theme: ${r.error}`, 'error')
  const s = get().settings
  const taken = new Set([...s.customThemes.map((t) => t.id)])
  const theme = taken.has(r.theme.id) ? { ...r.theme, id: duplicateTheme(r.theme, []).id } : r.theme
  await patchSettings({ customThemes: [...s.customThemes, theme], themeId: theme.id })
  toast(`Imported the “${theme.name}” theme.`)
}

export async function exportTheme(theme: ThemeDef): Promise<void> {
  const path = await api().app.exportTheme(theme)
  if (path) toast(`Saved ${fileName(path)}`)
}

// ---------- folders ----------

export async function openFolder(): Promise<void> {
  const folder = get().settings.folder
  if (!folder) return
  const err = await api().app.openFolder('transcripts')
  if (err) toast(`Couldn't open ${folder}: ${err}`, 'error')
}

export async function chooseFolder(): Promise<void> {
  const folder = await api().app.pickFolder(get().settings.folder)
  if (!folder) return
  await patchSettings({ folder })
  void refreshLibrary()
}
