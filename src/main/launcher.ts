/**
 * BaseWorks, the launcher of the Works apps, can install and update VoxWorks. Beside VoxWorks.exe it writes
 * VoxWorks.settings.json: {"ManagedBy": "BaseWorks", "DataFolder": "<chosen>\\Works\\VoxWorks"},
 * a folder the launcher has already made. The first run saves transcripts there instead of asking
 * (src/main/settings.ts). Without the file, or without a full DataFolder path, VoxWorks works as it does on its own.
 * Its ConnectorPath, when there, is the program AI apps run to reach VoxWorks (src/main/connect.ts). It also writes
 * SuitePath (BaseWorks.exe) and AiApps (the AI apps it connected to VoxWorks), which Settings › AI agents shows.
 */
import { spawn } from 'child_process'
import { promises as fsp } from 'fs'
import { isAbsolute } from 'path'
import type { SuiteAiApps } from '../shared/api'

export const SETTINGS_FILE = 'VoxWorks.settings.json'

export interface LauncherSettings {
  /** Who wrote the file. Informational: any launcher's file with a DataFolder counts. */
  managedBy: string
  /** The VoxWorks folder inside the user's Works folder. */
  dataFolder: string
}

/** The file's text, or null without a DataFolder that is a full path. Other fields are ignored. */
export function readLauncherText(text: string): LauncherSettings | null {
  let raw: unknown
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const dataFolder = typeof r.DataFolder === 'string' ? r.DataFolder.trim() : ''
  if (!dataFolder || !isAbsolute(dataFolder)) return null
  return { managedBy: typeof r.ManagedBy === 'string' ? r.ManagedBy : '', dataFolder }
}

/** The file's fields, or null when it can't be read or isn't a JSON object. */
async function readFields(file: string): Promise<Record<string, unknown> | null> {
  const text = await fsp.readFile(file, 'utf8').catch(() => null)
  try {
    const raw: unknown = text === null ? null : JSON.parse(text.replace(/^\uFEFF/, ''))
    return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** A field's value when it is a full path to a file that is there, else null. */
async function fileAt(value: unknown): Promise<string | null> {
  const path = typeof value === 'string' ? value.trim() : ''
  return path && isAbsolute(path) && (await fsp.stat(path).then((s) => s.isFile(), () => false)) ? path : null
}

/**
 * Works Connector, the one program BaseWorks installs for AI apps to reach every Works app: the file's
 * ConnectorPath when it is a full path to a file that is there, else null (VoxWorks on its own, or run from source).
 */
export async function readConnectorPath(files: string[]): Promise<string | null> {
  for (const file of files) {
    const path = await fileAt((await readFields(file))?.ConnectorPath)
    if (path) return path
  }
  return null
}

/**
 * What Settings › AI agents says about AI apps, from the first file that names Works Connector or BaseWorks:
 * SuitePath when that program is there, AiApps (only its names; anything else counts as none), and whether
 * BaseWorks installed VoxWorks (a ConnectorPath that is there). BaseWorks rewrites the file while VoxWorks runs, so it is
 * read each time.
 */
export async function readSuiteAiApps(files: string[]): Promise<SuiteAiApps> {
  for (const file of files) {
    const f = await readFields(file)
    if (!f) continue
    const [connector, suitePath] = await Promise.all([fileAt(f.ConnectorPath), fileAt(f.SuitePath)])
    if (!connector && !suitePath) continue
    const connected = Array.isArray(f.AiApps) ? f.AiApps.filter((n): n is string => typeof n === 'string' && n.trim() !== '').map((n) => n.trim()) : []
    return { suitePath, connected, managed: connector !== null }
  }
  return { suitePath: null, connected: [], managed: false }
}

/**
 * Opens BaseWorks on its AI APPS page (<SuitePath> --ai-apps), on its own so closing VoxWorks leaves it open, and
 * never through a shell. Answers why it couldn't, or null.
 */
export function openSuite(path: string): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const child = spawn(path, ['--ai-apps'], { detached: true, stdio: 'ignore' })
      child.once('error', (e) => resolve(e.message))
      child.once('spawn', () => {
        child.unref()
        resolve(null)
      })
    } catch (e) {
      resolve((e as Error).message)
    }
  })
}

/** The first of these files that has a DataFolder, or null. */
export async function readLauncherSettings(files: string[]): Promise<LauncherSettings | null> {
  for (const file of files) {
    const text = await fsp.readFile(file, 'utf8').catch(() => null)
    const found = text === null ? null : readLauncherText(text)
    if (found) return found
  }
  return null
}
