/**
 * The engine protocol: one JSON object per line on the engine's stdin and stdout.
 * The app sends { id, cmd, args }; the engine answers { id, ok: true, result } or { id, ok: false, error }, and sends
 * events ({ event, ... }) whenever it likes. Field names are snake_case because the real engine is Python.
 * Pure: no Electron, no Node APIs, so the app, the demo engine and the tests share it.
 */

export const PROTOCOL_VERSION = 1

export type Mode = 'device' | 'notes'
export type ModelSize = 'tiny' | 'base' | 'small' | 'medium'
export const MODEL_SIZES: ModelSize[] = ['tiny', 'base', 'small', 'medium']

/** The name the engine uses for "capture everything you hear" (it asks first; see the Capture page). */
export const SYSTEM_OUTPUT = 'System output'

export interface Target {
  /** The program's file name, e.g. Discord.exe, or SYSTEM_OUTPUT. */
  name: string
  /** Its window title, when the engine knows it. */
  title?: string
  pid: number | null
  /** Windows can capture this program's audio on its own. */
  isolatable: boolean
}

export interface CaptureArgs {
  mode: Mode
  /** A program name from targets.list, SYSTEM_OUTPUT, or null in notes mode. */
  target: string | null
  mic: boolean
  chunk_seconds: number
  model: ModelSize
  keep_audio: boolean
  encrypted: boolean
  /** ISO time the operator confirmed they told everyone. Required in device mode, null in notes mode. */
  consent_at: string | null
  folder: string
  /** After the engine said it couldn't record the program on its own (isolation_failed): record everything instead. */
  allow_full?: boolean
}

export interface TranscriptMeta {
  path: string
  record_id: string
  name: string
  kind: 'call' | 'note'
  /** Program, "Microphone", "Shared file", or a plugin's label. */
  source: string
  /** ISO time the recording started. */
  recorded: string
  /**
   * Null while it is still recording, and when it isn't known: a locked transcript's length is in its encrypted text.
   * Which transcript is recording comes from the status events, not from this.
   */
  seconds: number | null
  words: number
  format: 'asenc' | 'md'
  pinned: boolean
  /** Unlocked with a token someone else sent. */
  shared: boolean
  /** Made by a plugin (its id), e.g. cdct.discord-transcriber. */
  plugin: string | null
  model: string
  consent_at: string | null
  /** Encrypted, and this PC has no token for it: unlock it on the Share page. */
  locked: boolean
}

export interface TranscriptLine {
  /** Seconds from the start of the recording. */
  t: number
  /** 'call', 'you', 'system' (a note from the app, such as a capture problem), or a name a plugin gave. */
  speaker: string
  text: string
}

export interface Mark {
  t: number
  label: string
}

export interface VaultEntry {
  record_id: string
  name: string
  origin: 'mine' | 'shared'
}

export interface PluginInfo {
  id: string
  name: string
  version: string
  api_version: number
  /** False when the plugin needs a different plugin API; it is listed but can't be enabled. */
  compatible: boolean
  enabled: boolean
  description: string
  manifest: Record<string, unknown>
  /** The engine's status words (Enabled, Error, Incompatible...) and why. */
  status?: string
  detail?: string
  /** The plugin has its own settings window. */
  configurable?: boolean
}

export interface LogLine {
  time: string
  source: string
  text: string
}

export interface Hello {
  version: string
  api_version: number
  cuda: boolean
  /** The demo engine: scripted data, nothing is recorded. */
  demo: boolean
  /** This engine can record here (Windows). Without it, the library, sharing and exports still work. */
  capture?: boolean
}

/** Every command, its arguments and its result. */
export interface Commands {
  hello: { args: Record<string, never>; result: Hello }
  'targets.list': { args: Record<string, never>; result: Target[] }
  /** token_copied is added by the app's main process when it put the new transcript's token on the clipboard. */
  'capture.start': { args: CaptureArgs; result: { record_id: string; path: string; token_copied?: boolean } }
  /** Stops and saves the recording. While it is still starting, cancels it instead: error 'cancelled', nothing kept. */
  'capture.stop': { args: Record<string, never>; result: TranscriptMeta }
  'capture.mark': { args: { label?: string }; result: Mark }
  'library.list': { args: { folder: string }; result: TranscriptMeta[] }
  'transcript.read': { args: { path: string }; result: { meta: TranscriptMeta; lines: TranscriptLine[]; marks: Mark[] } }
  'transcript.rename': { args: { path: string; name: string }; result: TranscriptMeta }
  'transcript.pin': { args: { path: string; pinned: boolean }; result: TranscriptMeta }
  'transcript.delete': { args: { path: string }; result: { deleted: true } }
  'transcript.export': { args: { path: string; format: 'md' | 'txt' | 'srt'; dest: string }; result: { path: string } }
  /** Main process only: the window never sees a token (see MAIN_ONLY). */
  'token.get': { args: { record_id: string }; result: { token: string } }
  'vault.list': { args: Record<string, never>; result: VaultEntry[] }
  /** Copies AutoScript's saved tokens (or another vault file's) into this PC's VoxWorks vault. */
  'vault.import': { args: { path?: string }; result: { added: number } }
  'share.unlock': { args: { path: string; token: string }; result: TranscriptMeta }
  'plugins.list': { args: Record<string, never>; result: PluginInfo[] }
  'plugins.enable': { args: { id: string }; result: PluginInfo }
  'plugins.disable': { args: { id: string }; result: PluginInfo }
  'plugins.configure': { args: { id: string }; result: { opened: boolean } }
  'log.recent': { args: Record<string, never>; result: LogLine[] }
}
export type Command = keyof Commands
/** Commands only the app's main process may send; the window's calls to them are refused. */
export const MAIN_ONLY: Command[] = ['token.get']
export type ArgsOf<K extends Command> = Commands[K]['args']
export type ResultOf<K extends Command> = Commands[K]['result']

export type RecordingState = 'idle' | 'starting' | 'recording' | 'stopping'

export type EngineEvent =
  | { event: 'status'; state: RecordingState; record_id?: string; path?: string; device?: 'cuda' | 'cpu' }
  /**
   * While a recording starts, what it is doing: 'audio' while it opens the program's or the PC's sound (seconds on some
   * PCs), then 'model' while it loads the speech model (the first time, it downloads).
   */
  | { event: 'start_step'; step: 'audio' | 'model' }
  /** Peak levels from 0 to 1, about 15 a second while recording. */
  | { event: 'levels'; call: number; mic: number }
  /**
   * A segment's progress. While recording, sent about once a second with the seconds of audio so far (the app's clock
   * adds these up); 'transcribing' when the segment ends; 'done' with how long transcription took.
   */
  | { event: 'segment'; n: number; state: 'recording' | 'transcribing' | 'done'; seconds: number }
  | { event: 'line'; t: number; speaker: string; text: string }
  | { event: 'saved'; meta: TranscriptMeta }
  | { event: 'log'; time: string; source: string; text: string }
  | { event: 'error'; code: string; message: string }
  /** Main process only: a plugin asked for a token on the clipboard. Never forwarded to the window. */
  | { event: 'copy_token'; token: string }
  /** Something to tell the person, from the main process. */
  | { event: 'notice'; text: string }
  /** From the main process: an AI agent marked the recording (src/main/agent.ts). */
  | { event: 'mark'; t: number; label: string }

export interface ErrorBody {
  code: string
  message: string
}
export interface Request {
  id: number
  cmd: string
  args: unknown
}
export type Response = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: ErrorBody }
export type Message = Request | Response | EngineEvent

export function encode(msg: Message): string {
  return JSON.stringify(msg) + '\n'
}

export function isResponse(m: unknown): m is Response {
  return typeof m === 'object' && m !== null && typeof (m as Response).id === 'number' && typeof (m as Response).ok === 'boolean'
}
export function isRequest(m: unknown): m is Request {
  return typeof m === 'object' && m !== null && typeof (m as Request).id === 'number' && typeof (m as Request).cmd === 'string'
}
export function isEvent(m: unknown): m is EngineEvent {
  return typeof m === 'object' && m !== null && typeof (m as EngineEvent).event === 'string'
}

/** Longest line accepted. A transcript.read result for a long call is a few MB; anything far past that is a bug. */
export const MAX_LINE = 32 * 1024 * 1024

/**
 * Splits a byte stream into JSON messages. Chunks can end mid-line or mid-character; blank lines are ignored;
 * a line that isn't JSON, or is longer than MAX_LINE, is reported and skipped without losing the lines around it.
 */
export class LineDecoder {
  private buf = ''
  private readonly utf8 = new TextDecoder('utf-8')
  private skipping = false

  constructor(
    private readonly onMessage: (m: unknown) => void,
    private readonly onBadLine: (line: string, reason: string) => void = () => {}
  ) {}

  push(chunk: Uint8Array | string): void {
    this.buf += typeof chunk === 'string' ? chunk : this.utf8.decode(chunk, { stream: true })
    let nl: number
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl)
      this.buf = this.buf.slice(nl + 1)
      if (this.skipping) {
        this.skipping = false
        continue
      }
      this.line(line)
    }
    if (this.buf.length > MAX_LINE) {
      this.onBadLine(this.buf.slice(0, 200), 'too long')
      this.buf = ''
      this.skipping = true
    }
  }

  /** The stream ended: a last line without a newline still counts. */
  end(): void {
    this.buf += this.utf8.decode()
    if (this.buf && !this.skipping) this.line(this.buf)
    this.buf = ''
    this.skipping = false
  }

  private line(raw: string): void {
    const line = raw.trim()
    if (!line) return
    let m: unknown
    try {
      m = JSON.parse(line)
    } catch {
      this.onBadLine(line.slice(0, 200), 'not JSON')
      return
    }
    this.onMessage(m)
  }
}
