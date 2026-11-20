import { app, BrowserWindow, shell } from 'electron'
import { join } from 'path'
import { findTheme } from '../shared/theme'
import type { AppSettings } from '../shared/settings'

function iconPath(): string {
  return app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(__dirname, '../../build/icon.png')
}

export function createMainWindow(settings: AppSettings): BrowserWindow {
  const b = settings.windowBounds
  // The e2e tests and the docs screenshots (SCRIBE_E2E) never show the window: nothing on the desktop or the taskbar,
  // and no focus taken, and nothing out of the speakers. Playwright drives it and captures it all the same.
  const e2e = process.env.SCRIBE_E2E === '1'
  const win = new BrowserWindow({
    width: b?.width ?? 1440,
    height: b?.height ?? 900,
    ...(b?.x !== undefined && b?.y !== undefined ? { x: b.x, y: b.y } : {}),
    minWidth: 1100,
    minHeight: 640,
    title: 'VoxWorks',
    // The theme's background, so the window doesn't flash a different color before the page draws.
    backgroundColor: findTheme(settings.themeId, settings.customThemes).tokens.bg,
    show: false,
    autoHideMenuBar: true,
    icon: iconPath(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webviewTag: false
    }
  })
  if (e2e) win.webContents.setAudioMuted(true)
  win.once('ready-to-show', () => {
    if (e2e) return
    const show = (): void => {
      if (b?.maximized) win.maximize()
      win.show()
    }
    show()
    // Started without a console window (the AI agents' connector, src/agent-shim/voxworks-mcp.ts, uses windowsHide),
    // Windows can turn a program's first show into a hide. The second one shows it.
    if (!win.isVisible()) show()
  })
  // Links never navigate the app window; web links open in the browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    const dev = process.env['ELECTRON_RENDERER_URL']
    if (dev && url.startsWith(dev)) return
    e.preventDefault()
    if (/^https?:/i.test(url)) void shell.openExternal(url)
  })
  if (process.env['ELECTRON_RENDERER_URL']) void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
  return win
}
