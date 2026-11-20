/** settings.json in the user data folder (%APPDATA%\VoxWorks). Writes are atomic and one at a time. */
import { app } from 'electron'
import { promises as fsp } from 'fs'
import { dirname, join } from 'path'
import { normalizeSettings, type AppSettings } from '../shared/settings'
import type { SuiteAiApps } from '../shared/api'
import { SETTINGS_FILE, readConnectorPath, readLauncherSettings, readSuiteAiApps } from './launcher'

let cache: AppSettings | null = null
let chain: Promise<void> = Promise.resolve()
/** BaseWorks' DataFolder, read while the first run is still to do. */
let launcherFolder: string | null = null

function file(): string {
  return join(app.getPath('userData'), 'settings.json')
}

export function defaultFolder(): string {
  return join(app.getPath('documents'), 'VoxWorks')
}

/** Where BaseWorks' file may be: beside VoxWorks.exe (where the launcher writes it), or in the settings folder. */
function launcherFiles(): string[] {
  const out = [join(dirname(app.getPath('exe')), SETTINGS_FILE), join(app.getPath('userData'), SETTINGS_FILE)]
  if (process.env.SCRIBE_LAUNCHER_SETTINGS) out.unshift(process.env.SCRIBE_LAUNCHER_SETTINGS)
  return out
}

export async function loadSettings(): Promise<AppSettings> {
  if (cache) return cache
  let raw: unknown = {}
  let existed = false
  try {
    raw = JSON.parse(await fsp.readFile(file(), 'utf8'))
    existed = true
  } catch {
    /* first start, or a damaged file: start from the defaults */
  }
  const s = normalizeSettings(raw)
  // Settings from 0.1 and 0.2, before the first-run setup: the folder was already chosen.
  if (existed && typeof raw === 'object' && raw !== null && !('setupDone' in raw)) s.setupDone = true
  // Installed by BaseWorks: the first run saves transcripts in the folder the launcher made, without asking. A
  // folder the user picks afterwards (Settings) wins: the launcher's file is only read while the first run is to do.
  launcherFolder = s.setupDone ? null : ((await readLauncherSettings(launcherFiles()))?.dataFolder ?? null)
  if (launcherFolder) s.folder = launcherFolder
  if (!s.folder) s.folder = defaultFolder()
  // Two loads at start: the first to finish is kept.
  return (cache ??= s)
}

/** Works Connector from BaseWorks' file, or null. */
export function connectorPath(): Promise<string | null> {
  return readConnectorPath(launcherFiles())
}

/** What BaseWorks' file says about AI apps (Settings › AI agents), read now: BaseWorks rewrites it while VoxWorks runs. */
export function suiteAiApps(): Promise<SuiteAiApps> {
  return readSuiteAiApps(launcherFiles())
}

/** BaseWorks' folder while the first run is still to do (it then only offers AutoScript's tokens); else null. */
export async function launcherSetupFolder(): Promise<string | null> {
  return (await loadSettings()).setupDone ? null : launcherFolder
}

async function writeAtomic(path: string, text: string): Promise<void> {
  const tmp = `${path}.tmp`
  await fsp.mkdir(join(path, '..'), { recursive: true })
  await fsp.writeFile(tmp, text, 'utf8')
  await fsp.rename(tmp, path)
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const cur = await loadSettings()
  cache = normalizeSettings({ ...cur, ...patch })
  if (!cache.folder) cache.folder = cur.folder ?? defaultFolder()
  const snapshot = JSON.stringify(cache, null, 2)
  chain = chain.catch(() => {}).then(() => writeAtomic(file(), snapshot))
  await chain
  return cache
}
