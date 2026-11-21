/** App settings, saved as settings.json in %APPDATA%\VoxWorks. Pure: main loads and saves, the renderer edits. */
import { MODEL_SIZES, type Mode, type ModelSize } from './protocol'
import { DEFAULT_THEME_ID, currentThemeId, normalizeAccent, validateTheme, type Accent, type ThemeDef } from './theme'

export type PageId = 'capture' | 'library' | 'review' | 'share' | 'plugins'
export const PAGES: PageId[] = ['capture', 'library', 'review', 'share', 'plugins']

/** Each page's panes, left to right. The top bar's pane tabs show and hide them. */
export const PANES: Record<PageId, { id: string; title: string }[]> = {
  capture: [
    { id: 'source', title: 'Source' },
    { id: 'transcript', title: 'Live transcript' },
    { id: 'meters', title: 'Meters' }
  ],
  library: [
    { id: 'collections', title: 'Collections' },
    { id: 'transcripts', title: 'Transcripts' },
    { id: 'details', title: 'Details' }
  ],
  review: [
    { id: 'outline', title: 'Outline' },
    { id: 'transcript', title: 'Transcript' },
    { id: 'export', title: 'Export' }
  ],
  share: [
    { id: 'how', title: 'How it works' },
    { id: 'vault', title: 'Token vault' },
    { id: 'unlock', title: 'Unlock' }
  ],
  plugins: [
    { id: 'installed', title: 'Installed' },
    { id: 'plugin', title: 'Plugin' },
    { id: 'log', title: 'Log' }
  ]
}

export interface WindowBounds {
  x?: number
  y?: number
  width: number
  height: number
  maximized?: boolean
}

export interface AppSettings {
  /**
   * Where transcripts are saved. Null until main fills in the default: on a first run, the folder BaseWorks made
   * when the launcher installed VoxWorks, otherwise Documents\VoxWorks.
   */
  folder: string | null
  mode: Mode
  /** The last program picked on the Capture page. */
  target: string | null
  mic: boolean
  keepAudio: boolean
  encrypted: boolean
  model: ModelSize
  chunkSeconds: number
  themeId: string
  accent: Accent
  customThemes: ThemeDef[]
  /** Hidden panes per page. Every page keeps at least one pane showing. */
  hiddenPanes: Partial<Record<PageId, string[]>>
  windowBounds: WindowBounds | null
  /** The first-run folder picker has been answered. */
  setupDone: boolean
  /** The version whose welcome screen (release notes) was last seen. */
  lastSeenVersion: string | null
  /** AI agents may use VoxWorks through its MCP server (src/main/agent.ts). */
  agents: boolean
  /** ...and may change things: rename, pin, mark, export, send to RoadWorks or ClipWorks. */
  agentsEdit: boolean
}

export const DEFAULT_SETTINGS: AppSettings = {
  folder: null,
  mode: 'device',
  target: null,
  mic: true,
  keepAudio: false,
  encrypted: true,
  model: 'small',
  chunkSeconds: 10,
  themeId: DEFAULT_THEME_ID,
  accent: 'theme',
  customThemes: [],
  hiddenPanes: {},
  windowBounds: null,
  setupDone: false,
  lastSeenVersion: null,
  agents: false,
  agentsEdit: false
}

export const CHUNK_MIN = 3
export const CHUNK_MAX = 60

const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d)

export function clampChunk(v: unknown): number {
  const n = typeof v === 'string' ? Number(v) : v
  if (typeof n !== 'number' || !Number.isFinite(n)) return DEFAULT_SETTINGS.chunkSeconds
  return Math.min(CHUNK_MAX, Math.max(CHUNK_MIN, Math.round(n)))
}

function hiddenPanes(v: unknown): AppSettings['hiddenPanes'] {
  const out: AppSettings['hiddenPanes'] = {}
  if (typeof v !== 'object' || v === null) return out
  for (const page of Object.keys(PANES) as PageId[]) {
    const list = (v as Record<string, unknown>)[page]
    if (!Array.isArray(list)) continue
    const known = PANES[page].map((p) => p.id)
    const hidden = [...new Set(list.filter((x): x is string => typeof x === 'string' && known.includes(x)))]
    if (hidden.length && hidden.length < known.length) out[page] = hidden
  }
  return out
}

function bounds(v: unknown): WindowBounds | null {
  if (typeof v !== 'object' || v === null) return null
  const b = v as Record<string, unknown>
  if (typeof b.width !== 'number' || typeof b.height !== 'number' || b.width < 200 || b.height < 200) return null
  const out: WindowBounds = { width: Math.round(b.width), height: Math.round(b.height), maximized: b.maximized === true }
  if (typeof b.x === 'number' && typeof b.y === 'number') {
    out.x = Math.round(b.x)
    out.y = Math.round(b.y)
  }
  return out
}

/** Settings from disk or from the window: anything missing or wrong falls back to the default. */
export function normalizeSettings(raw: unknown): AppSettings {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const d = DEFAULT_SETTINGS
  const customThemes: ThemeDef[] = []
  if (Array.isArray(r.customThemes)) {
    for (const t of r.customThemes) {
      try {
        const v = validateTheme(t)
        if (!customThemes.some((c) => c.id === v.id)) customThemes.push(v)
      } catch {
        /* a broken theme is dropped, the rest load */
      }
    }
  }
  return {
    folder: typeof r.folder === 'string' && r.folder.trim() ? r.folder : null,
    mode: r.mode === 'notes' ? 'notes' : 'device',
    target: typeof r.target === 'string' && r.target.trim() ? r.target.slice(0, 260) : null,
    mic: bool(r.mic, d.mic),
    keepAudio: bool(r.keepAudio, d.keepAudio),
    encrypted: bool(r.encrypted, d.encrypted),
    model: MODEL_SIZES.includes(r.model as ModelSize) ? (r.model as ModelSize) : d.model,
    chunkSeconds: clampChunk(r.chunkSeconds),
    themeId: typeof r.themeId === 'string' && r.themeId ? currentThemeId(r.themeId) : d.themeId,
    accent: normalizeAccent(r.accent),
    customThemes,
    hiddenPanes: hiddenPanes(r.hiddenPanes),
    windowBounds: bounds(r.windowBounds),
    setupDone: bool(r.setupDone, d.setupDone),
    lastSeenVersion: typeof r.lastSeenVersion === 'string' && /^\d+(\.\d+)*$/.test(r.lastSeenVersion) ? r.lastSeenVersion : null,
    agents: bool(r.agents, d.agents),
    agentsEdit: bool(r.agentsEdit, d.agentsEdit)
  }
}
