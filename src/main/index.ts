import { app, BrowserWindow, ipcMain, Menu } from 'electron'
import { join } from 'path'
import { version } from '../../package.json'
import type { EngineEvent } from '../shared/protocol'
import { EngineClient } from './engine'
import { resolveEngineSpec } from './engineSpec'
import { registerIpc } from './ipc'
import { QUIT_ARG, stopForQuit } from './quit'
import { loadSettings, saveSettings, suiteAiApps } from './settings'
import { registerSwitcher } from './switcher'
import { createMainWindow } from './window'

// Settings, the token vault and logs live in %APPDATA%\VoxWorks, apart from AutoScript's. Never over an explicit
// --user-data-dir (tests).
if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', join(app.getPath('appData'), 'VoxWorks'))

const engine = new EngineClient(resolveEngineSpec())
/** Quitting: 'stopping' while a recording in progress is saved and the engine ends, then 'done'. */
let shutdown: 'running' | 'stopping' | 'done' = 'running'
// BaseWorks closing VoxWorks, for instance to update it (src/main/quit.ts).
const quitAsked = process.argv.includes(QUIT_ARG)
let closingForSuite = false
// One stop at a time, however many ways VoxWorks is asked to close.
let stopping: Promise<string | null> | null = null
const stopRecording = (): Promise<string | null> => (stopping ??= stopForQuit(engine).finally(() => (stopping = null)))
// One VoxWorks at a time. The e2e tests skip it (they reopen a settings folder as soon as they close it), unless a test
// asks for it.
const single = process.env.SCRIBE_E2E !== '1' || process.env.SCRIBE_SINGLE_INSTANCE === '1'

if ((single && !app.requestSingleInstanceLock({ quit: quitAsked })) || quitAsked) {
  // VoxWorks is running and has this one's request (it comes to the front, or with --quit closes), or --quit found no
  // VoxWorks running: nothing to start. --quit ends at once, before Electron starts anything (not even its caches).
  if (quitAsked) app.exit(0)
  else app.quit()
} else {
  app.on('second-instance', (_e, argv, _cwd, data) => {
    if ((data as { quit?: unknown } | null)?.quit === true || argv.includes(QUIT_ARG)) return void quitForSuite()
    const w = BrowserWindow.getAllWindows()[0]
    if (!w) return
    if (w.isMinimized()) w.restore()
    w.focus()
  })

  app.whenReady().then(async () => {
    app.setAppUserModelId('io.github.therealcongo.voxworks')
    if (app.isPackaged) Menu.setApplicationMenu(null)
    registerIpc(engine, version)
    registerSwitcher(ipcMain, async () => (await suiteAiApps()).suitePath)
    const settings = await loadSettings()
    const win = createMainWindow(settings)
    rememberBounds(win)
    void engine.start()
  })

  // However VoxWorks is closed (its window, BaseWorks' close request, --quit), a recording in progress is stopped
  // and saved as STOP does, then the engine finishes, before the app exits. Quitting again meanwhile waits for that.
  app.on('before-quit', (e) => {
    if (shutdown === 'done') return
    e.preventDefault()
    if (shutdown === 'stopping') return
    shutdown = 'stopping'
    void stopRecording()
      .then(() => engine.stop())
      .finally(() => {
        shutdown = 'done'
        app.quit()
      })
  })
  app.on('window-all-closed', () => app.quit())
}

/**
 * BaseWorks' --quit, which it also sends when VoxWorks is still running 4 s after its close request: a recording in
 * progress is stopped and saved first, and VoxWorks stays open if it can't be. When VoxWorks is already closing, that
 * finishes by itself. The window isn't shown for it.
 */
async function quitForSuite(): Promise<void> {
  if (shutdown !== 'running' || closingForSuite) return
  closingForSuite = true
  const problem = await stopRecording()
  closingForSuite = false
  if (!problem) return app.quit()
  BrowserWindow.getAllWindows()[0]?.webContents.send('scribe:engine.event', { event: 'log', time: new Date().toISOString(), source: 'scribe', text: problem } satisfies EngineEvent)
}

function rememberBounds(win: BrowserWindow): void {
  const save = (): void => {
    if (win.isDestroyed() || win.isMinimized()) return
    const b = win.getNormalBounds()
    void saveSettings({ windowBounds: { x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() } })
  }
  let t: ReturnType<typeof setTimeout> | null = null
  const later = (): void => {
    if (t) clearTimeout(t)
    t = setTimeout(save, 600)
  }
  win.on('resize', later)
  win.on('move', later)
  win.on('maximize', save)
  win.on('unmaximize', save)
}
