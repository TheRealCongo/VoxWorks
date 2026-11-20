/** The window's state. Actions that talk to the engine live in actions.ts. */
import { create } from 'zustand'
import type { EngineInfo, LauncherSetup } from '@shared/api'
import type { LogLine, Mark, PluginInfo, RecordingState, Target, TranscriptLine, TranscriptMeta, VaultEntry } from '@shared/protocol'
import { DEFAULT_SETTINGS, type AppSettings, type PageId } from '@shared/settings'

export type Collection = 'all' | 'pinned' | 'calls' | 'notes' | 'shared' | 'plugins'
export type Popup = null | 'settings' | 'consent' | 'isolation' | 'setup' | 'tour' | 'welcome' | 'send' | 'commands'

/** What's new: after an update, or opened from Settings. (The first open ever shows the welcome tour instead.) */
export type Welcome = { kind: 'update' | 'notes'; since: string | null }

export interface SegmentRow {
  n: number
  state: 'recording' | 'transcribing' | 'done'
  seconds: number
}

export interface Toast {
  id: number
  text: string
  kind: 'ok' | 'error'
}

export interface State {
  loaded: boolean
  /** The engine answered and the first lists are in. */
  listsLoaded: boolean
  version: string
  settings: AppSettings
  engine: EngineInfo
  page: PageId
  popup: Popup
  settingsTab: 'general' | 'appearance'
  toast: Toast | null

  targets: Target[]
  rec: {
    state: RecordingState
    recordId: string | null
    path: string | null
    /** Date.now() when recording began, for the elapsed clock. */
    startedAt: number | null
    consentAt: string | null
    device: 'cuda' | 'cpu' | null
    /** While starting: what the engine is doing (its start_step event). */
    step: 'audio' | 'model' | null
  }
  /** Why the program couldn't be recorded on its own, while asking whether to record everything instead. */
  isolation: string | null
  welcome: Welcome | null
  /** The app the transcript in Review is being sent to, while asking. */
  sendTo: 'planner' | 'studio' | null
  /** On a first run after BaseWorks installed VoxWorks: the folder it made, and AutoScript's token count to offer. */
  launcherSetup: LauncherSetup | null
  lines: TranscriptLine[]
  marks: Mark[]
  queue: SegmentRow[]
  levels: { call: number; mic: number }
  peaks: { call: number; mic: number }
  follow: boolean

  library: TranscriptMeta[]
  collection: Collection
  query: string
  selected: string | null

  review: { meta: TranscriptMeta; lines: TranscriptLine[]; marks: Mark[] } | null
  find: string

  vault: VaultEntry[]
  unlock: { path: string | null; error: string | null; busy: boolean }

  plugins: PluginInfo[]
  pluginSel: string | null
  logs: LogLine[]

  /** The address of the server for AI agents, while it is switched on. */
  agentUrl: string | null
}

export const initialState: State = {
  loaded: false,
  listsLoaded: false,
  version: '',
  settings: DEFAULT_SETTINGS,
  engine: { kind: 'demo', state: 'starting', pid: null, hello: null, error: null },
  page: 'capture',
  popup: null,
  settingsTab: 'general',
  toast: null,
  targets: [],
  rec: { state: 'idle', recordId: null, path: null, startedAt: null, consentAt: null, device: null, step: null },
  isolation: null,
  welcome: null,
  sendTo: null,
  launcherSetup: null,
  lines: [],
  marks: [],
  queue: [],
  levels: { call: 0, mic: 0 },
  peaks: { call: 0, mic: 0 },
  follow: true,
  library: [],
  collection: 'all',
  query: '',
  selected: null,
  review: null,
  find: '',
  vault: [],
  unlock: { path: null, error: null, busy: false },
  plugins: [],
  pluginSel: null,
  logs: [],
  agentUrl: null
}

export const useStore = create<State>(() => initialState)
export const get = useStore.getState
export const set = useStore.setState
