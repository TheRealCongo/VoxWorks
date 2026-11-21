/** What the preload script gives the window as window.scribe. */
import type { ArgsOf, Command, EngineEvent, ErrorBody, Hello, ResultOf } from './protocol'
import type { Caption } from './suite'
import type { AppsAvailable } from './works'
import type { AppSettings } from './settings'
import type { ThemeDef } from './theme'

export type EngineKind = 'demo' | 'python' | 'exe'
export type EngineState = 'starting' | 'ready' | 'restarting' | 'failed' | 'stopped'

export interface EngineInfo {
  kind: EngineKind
  state: EngineState
  pid: number | null
  hello: Hello | null
  /** Why the engine isn't running, when it isn't. */
  error: string | null
}

/**
 * The first run on a PC where BaseWorks installed VoxWorks: transcripts go to the folder the launcher made (its
 * DataFolder, src/main/launcher.ts), so the setup doesn't ask where; it only offers to copy AutoScript's tokens, when
 * there are any.
 */
export interface LauncherSetup {
  folder: string
  /** How many tokens AutoScript saved on this PC. */
  tokens: number
}

/** What a call returns across IPC: the engine's answer, or why there wasn't one. */
export type CallResult<T> = { ok: true; result: T } | { ok: false; error: ErrorBody }

/**
 * What BaseWorks' VoxWorks.settings.json says about AI apps (src/main/launcher.ts). BaseWorks connects
 * them to every Works app at once from its AI APPS page; Settings › AI agents shows this and opens that page.
 */
export interface SuiteAiApps {
  /** BaseWorks.exe, when the file names it and it is there; else null. */
  suitePath: string | null
  /** The AI apps connected to VoxWorks as BaseWorks last saw them, such as "Claude Code" or "Hermes". */
  connected: string[]
  /** BaseWorks installed VoxWorks: the file names Works Connector. */
  managed: boolean
}

export interface ScribeApi {
  version(): Promise<string>
  settings: {
    get(): Promise<AppSettings>
    set(patch: Partial<AppSettings>): Promise<AppSettings>
  }
  engine: {
    call<K extends Command>(cmd: K, args: ArgsOf<K>): Promise<CallResult<ResultOf<K>>>
    info(): Promise<EngineInfo>
    restart(): Promise<EngineInfo>
    onEvent(cb: (e: EngineEvent) => void): () => void
    onInfo(cb: (info: EngineInfo) => void): () => void
  }
  app: {
    /** Opens one of VoxWorks' folders in Explorer: the transcripts folder or the plugins folder. Answers an error text, or null. */
    openFolder(which: 'transcripts' | 'plugins'): Promise<string | null>
    pickFolder(current: string | null): Promise<string | null>
    pickTranscript(): Promise<string | null>
    importTheme(): Promise<{ theme: ThemeDef } | { error: string } | null>
    exportTheme(theme: ThemeDef): Promise<string | null>
    /** A dropped file's path (Electron's webUtils.getPathForFile). */
    pathForFile(file: File): string
    /** The main process puts the transcript's token on the clipboard; the window never sees it. */
    copyToken(recordId: string): Promise<{ copied: boolean; message?: string }>
    /** Asks where to save, then the engine writes it. Null when the person cancels. */
    exportTranscript(path: string, format: 'md' | 'txt' | 'srt', name: string): Promise<{ path: string } | { error: string } | null>
    /** Copies AutoScript's saved tokens into this PC's VoxWorks vault. */
    importAutoScriptTokens(): Promise<{ added: number } | { error: string }>
    /** AutoScript's transcripts folder and how many tokens it saved, for the first-run setup. */
    autoscriptInfo(): Promise<{ folder: string | null; tokens: number }>
    /** While the first-run setup is still to do on a PC where BaseWorks installed VoxWorks: what it asks; else null. */
    launcherSetup(): Promise<LauncherSetup | null>
    /** Where plugins are installed: plugins\ beside VoxWorks.exe. */
    pluginsDir(): Promise<string>
    /** Files changed in the transcripts folder (names, gathered for a moment). */
    onFolderChanged(cb: (names: string[]) => void): () => void
  }
  /** The other Works apps on this PC (src/main/suite.ts). */
  suite: {
    /** Cards on the board open in RoadWorks. */
    toPlanner(nodes: { type: string; text: string; ref?: string }[]): Promise<{ added: number } | { error: string }>
    /** Subtitles on the timeline open in ClipWorks, from its start or its playhead. */
    toStudio(captions: Caption[], at: 'start' | 'playhead'): Promise<{ created: number; project: string; fps: number; from: number } | { error: string }>
  }
  /** The spine's app switcher (src/main/switcher.ts). */
  works: {
    /** Opens another Works app, or brings its window forward. Answers a message for a toast when it couldn't, or null. */
    openApp(id: string): Promise<string | null>
    /** Per app: can it be started from here? */
    apps(): Promise<AppsAvailable>
  }
  /** The MCP server for AI agents (src/main/agent.ts), while Settings has it switched on, and the AI apps that use it. */
  agents: {
    /** Its address, or null while it is off. */
    url(): Promise<string | null>
    /** The AI apps BaseWorks connected to VoxWorks, read from its file now. */
    suite(): Promise<SuiteAiApps>
    /** Opens BaseWorks on its AI APPS page. Answers why it couldn't, or null. */
    openSuite(): Promise<string | null>
    /** The setup for any other AI app, as JSON (most apps) and TOML (Codex). It holds no key. */
    snippets(): Promise<{ json: string; toml: string }>
    /** Puts one of them on the clipboard. */
    copy(kind: 'json' | 'toml'): Promise<boolean>
  }
}
