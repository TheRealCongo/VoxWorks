/** What AutoScript left on this PC, for the first-run setup. Read only: VoxWorks never changes AutoScript's files. */
import { promises as fsp } from 'fs'
import { join } from 'path'
import { autoscriptDir } from './engineSpec'

export interface AutoScriptInfo {
  /** AutoScript's transcripts folder, when it has one with files in it. */
  folder: string | null
  /** How many transcript tokens AutoScript's vault holds. */
  tokens: number
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await fsp.readFile(path, 'utf8'))
  } catch {
    return null
  }
}

export async function autoscriptInfo(dir = autoscriptDir()): Promise<AutoScriptInfo> {
  // AutoScript 4 keeps its data folder in config.json ("data_dir"); transcripts are in its transcripts\ folder.
  const config = await readJson(join(dir, 'config.json'))
  const dataDir = config && typeof config === 'object' ? (config as Record<string, unknown>).data_dir : null
  let folder: string | null = null
  if (typeof dataDir === 'string' && dataDir) {
    const t = join(dataDir, 'transcripts')
    if ((await fsp.stat(t).catch(() => null))?.isDirectory()) folder = t
  }
  const vault = await readJson(join(dir, 'transcript-tokens.json'))
  const tokens = vault && typeof vault === 'object' && !Array.isArray(vault) ? Object.values(vault).filter((v) => typeof v === 'string').length : 0
  return { folder, tokens }
}
