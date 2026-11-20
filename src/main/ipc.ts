/** The window's requests (src/preload/index.ts). Channel names start with scribe:. */
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron'
import { promises as fsp } from 'fs'
import { join } from 'path'
import { isBuiltin, themeFile, validateTheme, type ThemeDef } from '../shared/theme'
import type { AppSettings } from '../shared/settings'
import { MAIN_ONLY, type ArgsOf, type Command, type EngineEvent } from '../shared/protocol'
import { connectorPath, launcherSetupFolder, loadSettings, saveSettings, suiteAiApps } from './settings'
import type { EngineClient } from './engine'
import { autoscriptInfo } from './autoscript'
import { pluginsDir } from './engineSpec'
import { FolderWatch } from './watch'
import { STOP_TIMEOUT_MS } from './quit'
import { sendToPlanner, sendToStudio } from './suite'
import { AgentServer } from './agent'
import { agentEntry, snippets } from './connect'
import { openSuite } from './launcher'
import type { Caption } from '../shared/suite'

const THEME_FILTER = [{ name: 'VoxWorks theme', extensions: ['json'] }]
/** A start waits for the engine however long the speech model takes to download; STOP cancels it. */
const START_TIMEOUT_MS = 60 * 60_000

export function registerIpc(engine: EngineClient, appVersion: string): void {
  const win = (): BrowserWindow | undefined => BrowserWindow.getAllWindows()[0]
  const folderWatch = new FolderWatch((names) => win()?.webContents.send('scribe:folder.changed', names))
  // The folder is watched once it is chosen (after the first-run setup).
  const watchFolder = (s: AppSettings): void => void folderWatch.watch(s.setupDone ? s.folder : null)
  const agentLog = (text: string): void =>
    win()?.webContents.send('scribe:engine.event', { event: 'log', time: new Date().toISOString(), source: 'agent', text } satisfies EngineEvent)
  const agentFile = join(app.getPath('userData'), 'agent.json')
  // What starts VoxWorks, and the connector AI apps run with VoxWorks' own program (from source: the project's).
  const launch = app.isPackaged ? [process.execPath] : [process.execPath, join(__dirname, '../..')]
  const mcpDir = app.isPackaged ? join(process.resourcesPath, 'mcp') : join(__dirname, '../../resources/mcp')
  // Works Connector when BaseWorks installed it, else the connector on VoxWorks' own program (src/main/connect.ts).
  const entry = connectorPath().then((c) => agentEntry(c, { exe: process.execPath, mcpDir, agentFile, launch }))
  const agents = new AgentServer(
    {
      engine,
      version: appVersion,
      launch,
      settings: loadSettings,
      toPlanner: sendToPlanner,
      toStudio: sendToStudio,
      log: agentLog,
      changed: () => win()?.webContents.send('scribe:folder.changed', []),
      marked: (m) => win()?.webContents.send('scribe:engine.event', { event: 'mark', ...m } satisfies EngineEvent)
    },
    agentFile
  )
  // The agents' server listens only while Settings has it switched on.
  const applyAgents = (s: AppSettings): Promise<unknown> => agents.set(s.agents).catch((e) => agentLog(`The server for AI agents couldn't start: ${(e as Error).message}`))
  void loadSettings().then((s) => {
    watchFolder(s)
    void applyAgents(s)
  })

  ipcMain.handle('scribe:version', () => appVersion)
  ipcMain.handle('scribe:settings.get', () => loadSettings())
  ipcMain.handle('scribe:settings.set', async (_e, patch: Partial<AppSettings>) => {
    const s = await saveSettings(patch)
    watchFolder(s)
    await applyAgents(s)
    return s
  })
  ipcMain.handle('scribe:agents.url', async () => {
    const ep = await agents.settled()
    return ep ? `http://127.0.0.1:${ep.port}/mcp` : null
  })
  // BaseWorks connects AI apps to every Works app; Settings › AI agents shows what it last saw and opens it. The
  // window never names the program: it is the one BaseWorks' file names.
  ipcMain.handle('scribe:agents.suite', () => suiteAiApps())
  ipcMain.handle('scribe:agents.openSuite', async () => {
    const { suitePath } = await suiteAiApps()
    return suitePath ? openSuite(suitePath) : "it isn't on this PC."
  })
  ipcMain.handle('scribe:agents.snippets', async () => snippets(await entry))
  ipcMain.handle('scribe:agents.copy', async (_e, kind: 'json' | 'toml') => {
    clipboard.writeText(snippets(await entry)[kind === 'toml' ? 'toml' : 'json'])
    return true
  })
  ipcMain.handle('scribe:autoscript.info', () => autoscriptInfo())
  ipcMain.handle('scribe:app.launcherSetup', async () => {
    const folder = await launcherSetupFolder()
    return folder ? { folder, tokens: (await autoscriptInfo()).tokens } : null
  })
  // Errors come back as { error } so the window can show the reason as it is.
  ipcMain.handle('scribe:suite.planner', async (_e, nodes: { type: string; text: string; ref?: string }[]) => {
    try {
      return await sendToPlanner(Array.isArray(nodes) ? nodes.slice(0, 50) : [])
    } catch (e) {
      return { error: (e as Error).message }
    }
  })
  ipcMain.handle('scribe:suite.studio', async (_e, captions: Caption[], at: 'start' | 'playhead') => {
    try {
      return await sendToStudio(Array.isArray(captions) ? captions : [], at === 'playhead' ? 'playhead' : 'start')
    } catch (e) {
      return { error: (e as Error).message }
    }
  })
  ipcMain.handle('scribe:app.pluginsDir', () => pluginsDir())

  ipcMain.handle('scribe:engine.call', async (_e, cmd: Command, args: unknown) => {
    if (MAIN_ONLY.includes(cmd)) return { ok: false, error: { code: 'refused', message: `${cmd} isn't available to the window.` } }
    // STOP transcribes what's left before it saves, which on a slow PC can take longer than other commands.
    const timeout = cmd === 'capture.start' ? START_TIMEOUT_MS : cmd === 'capture.stop' ? STOP_TIMEOUT_MS : undefined
    const r = await engine.call(cmd, args as never, timeout)
    // A new encrypted recording's token goes on the clipboard, as AutoScript does; it never reaches the window.
    if (cmd === 'capture.start' && r.ok && (args as ArgsOf<'capture.start'>).encrypted && engine.info().kind !== 'demo') {
      const t = await engine.call('token.get', { record_id: (r.result as { record_id: string }).record_id })
      if (t.ok) {
        await copySecret(t.result.token, 60_000)
        return { ok: true, result: { ...(r.result as object), token_copied: true } }
      }
    }
    return r
  })
  ipcMain.handle('scribe:engine.info', () => engine.info())
  ipcMain.handle('scribe:engine.restart', () => engine.restart())
  engine.on('event', (e: EngineEvent) => {
    if (e.event === 'copy_token') {
      // A plugin asked for a token on the clipboard (AutoScript's PluginContext.copy_token).
      void copySecret(e.token, 60_000)
      win()?.webContents.send('scribe:engine.event', { event: 'notice', text: 'A plugin put a transcript token on your clipboard. It clears in a minute.' } satisfies EngineEvent)
      return
    }
    win()?.webContents.send('scribe:engine.event', e)
  })

  ipcMain.handle('scribe:token.copy', async (_e, recordId: string) => {
    const t = await engine.call('token.get', { record_id: String(recordId) })
    if (!t.ok) return { copied: false, message: t.error.message }
    await copySecret(t.result.token, 0)
    return { copied: true }
  })
  ipcMain.handle('scribe:transcript.export', async (_e, path: string, format: 'md' | 'txt' | 'srt', name: string) => {
    const w = win()
    const labels = { md: 'Markdown', txt: 'Plain text', srt: 'Subtitles' } as const
    const opts = {
      title: format === 'srt' ? 'Save subtitles' : 'Save a plain copy',
      defaultPath: `${String(name).replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').trim() || 'Transcript'}.${format}`,
      filters: [{ name: labels[format], extensions: [format] }]
    }
    const r = w ? await dialog.showSaveDialog(w, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return null
    const out = await engine.call('transcript.export', { path, format, dest: r.filePath })
    return out.ok ? { path: out.result.path } : { error: out.error.message }
  })
  ipcMain.handle('scribe:vault.import', async () => {
    const r = await engine.call('vault.import', {})
    return r.ok ? r.result : { error: r.error.message }
  })
  engine.on('info', (info) => win()?.webContents.send('scribe:engine.info', info))

  // The window names one of VoxWorks' folders, never a path: shell.openPath runs whatever Windows has for a path, so the
  // window must not get to choose one.
  ipcMain.handle('scribe:app.openFolder', async (_e, which: unknown) => {
    const target = which === 'plugins' ? pluginsDir() : which === 'transcripts' ? (await loadSettings()).folder : null
    if (!target) return "That isn't one of VoxWorks' folders."
    await fsp.mkdir(target, { recursive: true }).catch(() => {})
    const err = await shell.openPath(target)
    return err || null
  })
  ipcMain.handle('scribe:app.pickFolder', async (_e, current: string | null) => {
    const w = win()
    const opts = { title: 'Where should transcripts be saved?', defaultPath: current ?? undefined, properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] }
    const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts)
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })
  ipcMain.handle('scribe:app.pickTranscript', async () => {
    const w = win()
    const opts = { title: 'Open a shared transcript', filters: [{ name: 'Encrypted transcript', extensions: ['asenc'] }], properties: ['openFile'] as 'openFile'[] }
    const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts)
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })
  ipcMain.handle('scribe:theme.import', async () => {
    const w = win()
    const opts = { title: 'Import a theme', filters: THEME_FILTER, properties: ['openFile'] as 'openFile'[] }
    const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts)
    const path = r.canceled ? null : r.filePaths[0]
    if (!path) return null
    try {
      const text = await fsp.readFile(path, 'utf8')
      if (text.length > 100_000) return { error: 'That file is too big to be a theme.' }
      return { theme: validateTheme(JSON.parse(text)) }
    } catch (e) {
      return { error: e instanceof SyntaxError ? "That file isn't JSON." : (e as Error).message }
    }
  })
  ipcMain.handle('scribe:theme.export', async (_e, theme: ThemeDef) => {
    const t = validateTheme({ ...theme, id: isBuiltin(theme.id) ? undefined : theme.id })
    const w = win()
    const opts = { title: 'Export theme', defaultPath: `${t.name.replace(/[^\w -]/g, '').trim() || 'Theme'}.voxworks-theme.json`, filters: THEME_FILTER }
    const r = w ? await dialog.showSaveDialog(w, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return null
    await fsp.writeFile(r.filePath, JSON.stringify(themeFile(t), null, 2), 'utf8')
    return r.filePath
  })
}

let clearTimer: ReturnType<typeof setTimeout> | null = null

/** Puts a token on the clipboard; with a delay, clears it then if it is still the token. */
async function copySecret(token: string, clearAfterMs: number): Promise<void> {
  await clipboard.writeText(token)
  if (clearTimer) clearTimeout(clearTimer)
  clearTimer = null
  if (clearAfterMs > 0)
    clearTimer = setTimeout(async () => {
      if ((await clipboard.readText()) === token) clipboard.clear()
    }, clearAfterMs)
}
