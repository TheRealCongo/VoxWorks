import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { ScribeApi } from '../shared/api'

const inv =
  (ch: string) =>
  (...args: unknown[]): Promise<any> =>
    ipcRenderer.invoke(ch, ...args)

function listen<A>(ch: string, cb: (a: A) => void): () => void {
  const fn = (_e: Electron.IpcRendererEvent, a: A): void => cb(a)
  ipcRenderer.on(ch, fn)
  return () => ipcRenderer.removeListener(ch, fn)
}

const api: ScribeApi = {
  version: inv('scribe:version'),
  settings: { get: inv('scribe:settings.get'), set: inv('scribe:settings.set') },
  engine: {
    call: inv('scribe:engine.call') as ScribeApi['engine']['call'],
    info: inv('scribe:engine.info'),
    restart: inv('scribe:engine.restart'),
    onEvent: (cb) => listen('scribe:engine.event', cb),
    onInfo: (cb) => listen('scribe:engine.info', cb)
  },
  app: {
    openFolder: inv('scribe:app.openFolder'),
    pickFolder: inv('scribe:app.pickFolder'),
    pickTranscript: inv('scribe:app.pickTranscript'),
    importTheme: inv('scribe:theme.import'),
    exportTheme: inv('scribe:theme.export'),
    pathForFile: (f) => webUtils.getPathForFile(f),
    copyToken: inv('scribe:token.copy'),
    exportTranscript: inv('scribe:transcript.export'),
    importAutoScriptTokens: inv('scribe:vault.import'),
    autoscriptInfo: inv('scribe:autoscript.info'),
    launcherSetup: inv('scribe:app.launcherSetup'),
    pluginsDir: inv('scribe:app.pluginsDir'),
    onFolderChanged: (cb) => listen('scribe:folder.changed', cb)
  },
  suite: {
    toPlanner: inv('scribe:suite.planner'),
    toStudio: inv('scribe:suite.studio')
  },
  works: {
    openApp: inv('works:open-app'),
    apps: inv('works:apps')
  },
  agents: {
    url: inv('scribe:agents.url'),
    suite: inv('scribe:agents.suite'),
    openSuite: inv('scribe:agents.openSuite'),
    snippets: inv('scribe:agents.snippets'),
    copy: inv('scribe:agents.copy')
  }
}

contextBridge.exposeInMainWorld('scribe', api)
