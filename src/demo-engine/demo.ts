/**
 * The demo engine: speaks the real engine protocol with scripted data, so the app can be built and tested before the
 * Python engine exists, and on machines that can't record. Nothing it shows was recorded. Its hello says demo: true
 * and the app labels itself accordingly.
 */
import { writeFileSync } from 'fs'
import { isAbsolute, join, normalize, relative, sep } from 'path'
import {
  PROTOCOL_VERSION, SYSTEM_OUTPUT, type ArgsOf, type CaptureArgs, type Command, type EngineEvent, type ErrorBody, type LogLine,
  type Mark, type PluginInfo, type ResultOf, type Target, type TranscriptLine, type TranscriptMeta
} from '../shared/protocol'
import { fileStamp, recordingFileName, safeStem, timecode } from '../shared/format'

export class DemoError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}

interface Entry {
  meta: TranscriptMeta
  lines: TranscriptLine[]
  marks: Mark[]
}

export interface DemoOptions {
  /** Time runs this many times faster (tests use 10 or more). */
  speed: number
  /** The transcripts folder the sample library pretends to be in until library.list names one. */
  folder: string
  random: () => number
}

const CANCELLED = 'The recording was cancelled before it started.'

const TARGETS: Target[] = [
  { name: 'Discord.exe', pid: 14872, isolatable: true },
  { name: 'Zoom.exe', pid: 9216, isolatable: true },
  { name: 'msedge.exe', pid: 7340, isolatable: true },
  { name: 'Spotify.exe', pid: 11208, isolatable: true },
  { name: SYSTEM_OUTPUT, pid: null, isolatable: false }
]

/** What the call side says during a demo recording, a line or two per segment, in order and then around again. */
const SCRIPT: [string, string][] = [
  ['call', 'Right, last two things on the list and then we can wrap.'],
  ['call', 'The convoy route through Montignac works, but the trucks still clip the bridge rail.'],
  ['you', 'Is that the new bridge prefab or the old one?'],
  ['call', 'New one. I think the collision mesh is a few centimetres off.'],
  ['you', "Okay, log it against patch 1.3 and I'll check it tonight."],
  ['call', 'Spawn table next. Vehicles are still appearing inside the hangar at the airfield.'],
  ['you', "That's the offset on the hangar slot. Move the spawn point out by two metres."],
  ['call', 'And the infantry spawn on the ridge? People keep spawning into the rocks.'],
  ['you', 'Same fix. Every spawn gets a clearance check before it goes live.'],
  ['call', 'Got it. Do we still want the briefing on Friday or push it to Saturday?'],
  ['you', "Friday, 1900. I'll put the OPORD on the planner board tonight."],
  ['call', "Who's running Zeus for the first op?"],
  ['you', 'I will. Mark that one as a decision.'],
  ['call', 'Last thing, the radio mod is still out of date on the server.'],
  ['you', "I'll update it after this call. Anything else?"],
  ['call', "That's it from me. Good session."]
]

const NOTE_SCRIPT = [
  'Idea for the Everon outpost: put the greybox on the ridge above the river crossing.',
  'Two entrances, one covered by the bunker, one open to the treeline.',
  'Check sight lines from the church tower before blocking anything else in.'
]

const PLUGINS: PluginInfo[] = [
  {
    // A made-up plugin, as a user might add one: it is on and has settings.
    id: 'example.room-recorder', name: 'Room Recorder', version: '1.2.0', api_version: 1, compatible: true, enabled: true,
    description: 'Records a meeting room microphone at set times and saves each session as a local transcript.',
    status: 'Enabled', detail: '', configurable: true,
    manifest: {
      id: 'example.room-recorder', name: 'Room Recorder', version: '1.2.0', api_version: 1, entry_point: 'plugin.py:Plugin',
      description: 'Records a meeting room microphone at set times and saves each session as a local transcript.'
    }
  },
  {
    id: 'example.extension', name: 'Example Extension', version: '0.1.0', api_version: 1, compatible: true, enabled: false,
    description: 'The example from PLUGIN_DEVELOPMENT.md. It logs a line when it starts.',
    status: 'Ready', detail: '', configurable: false,
    manifest: { id: 'example.extension', name: 'Example Extension', version: '0.1.0', api_version: 1, entry_point: 'plugin.py:Plugin', description: 'Short user-facing description.' }
  },
  {
    id: 'meeting.summaries', name: 'Meeting Summaries', version: '0.3.0', api_version: 2, compatible: false, enabled: false,
    description: 'Summarise a transcript.',
    status: 'Incompatible', detail: 'Needs plugin API 2; VoxWorks provides 1.', configurable: false,
    manifest: { id: 'meeting.summaries', name: 'Meeting Summaries', version: '0.3.0', api_version: 2, entry_point: 'plugin.py:Plugin', description: 'Summarise a transcript.' }
  }
]

function words(lines: TranscriptLine[]): number {
  return lines.reduce((n, l) => n + l.text.split(/\s+/).filter(Boolean).length, 0)
}

function sampleLibrary(folder: string, now: Date): Entry[] {
  const day = 86_400_000
  const at = (daysAgo: number, h: number, m: number): Date => {
    const d = new Date(now.getTime() - daysAgo * day)
    d.setHours(h, m, Math.floor(daysAgo * 7) % 60, 0)
    // Never in the future: early in the day "today at 14:02" hasn't happened yet, so that sample moves to yesterday
    // (otherwise it sorts above a call recorded just now).
    if (d.getTime() > now.getTime()) d.setTime(d.getTime() - day)
    return d
  }
  const debrief: TranscriptLine[] = SCRIPT.slice(0, 11).map(([speaker, text], i) => ({ t: 778 + i * 9, speaker, text }))
  const make = (
    name: string | null, kind: 'call' | 'note', source: string, when: Date, seconds: number, extra: Partial<TranscriptMeta>, lines: TranscriptLine[], marks: Mark[] = []
  ): Entry => {
    const format = extra.format ?? 'asenc'
    const file = kind === 'note' ? recordingFileName('notes', null, when, format === 'asenc') : recordingFileName('device', extra.plugin ? source.replace(/^Discord voice: /, '') : source, when, format === 'asenc')
    const meta: TranscriptMeta = {
      path: join(folder, file), record_id: Math.abs(hash(file)).toString(36).padStart(8, '0').slice(0, 12), name: name ?? file.replace(/\.(asenc|md)$/, ''),
      kind, source, recorded: when.toISOString(), seconds, words: 0, format, pinned: false, shared: false, plugin: null, model: 'small',
      consent_at: kind === 'call' ? when.toISOString() : null, locked: false, ...extra
    }
    meta.words = meta.locked ? 0 : Math.max(words(lines), Math.round(seconds * 2.3))
    // As the real engine: a locked transcript's length isn't known (it is in the encrypted text).
    if (meta.locked) meta.seconds = null
    return { meta, lines, marks }
  }
  const short = (text: string, speaker = 'call'): TranscriptLine[] => [{ t: 4, speaker, text }]
  return [
    make('Squad ops debrief', 'call', 'Discord.exe', at(0, 14, 2), 922, { pinned: true }, debrief, [
      { t: 192, label: 'Briefing moves to Friday 1900' },
      { t: 587, label: 'Radio mod out of date on server' },
      { t: 823, label: 'Hangar spawn offset' }
    ]),
    make('Patch 1.3 bug triage', 'call', 'Discord.exe', at(1, 20, 10), 3738, { pinned: true }, short('First up, the hangar spawn. Who can reproduce it?')),
    make('Idea: Everon outpost greybox', 'note', 'Microphone', at(1, 8, 47), 185, {}, NOTE_SCRIPT.map((text, i) => ({ t: 3 + i * 40, speaker: 'you', text }))),
    make('Server hosting quote', 'call', 'Zoom.exe', at(3, 16, 30), 2469, {}, short('We can do the 32-slot box at the same price if you commit to twelve months.')),
    make('Mission design review', 'call', 'Discord voice: Ops', at(4, 19, 0), 5264, { pinned: true, plugin: 'cdct.discord-transcriber' }, short('Opening objective first. Is the bridge too easy to hold?')),
    make(null, 'note', 'Microphone', at(5, 22, 14), 72, { format: 'md' }, short('Remember to export the level before Friday.', 'you')),
    make('Ops planning (shared)', 'call', 'Shared file', at(6, 18, 45), 3130, { shared: true }, short('This is the plan for the weekend op, start to finish.')),
    make('Weekly sync', 'call', 'msedge.exe', at(7, 18, 0), 2037, {}, short('Quick round of updates, then the roadmap.')),
    make(null, 'note', 'Microphone', at(8, 7, 30), 48, {}, short('Morning: check the workshop comments on 1.2.', 'you')),
    // Recorded on another PC: no token here until it is unlocked on the Share page.
    make('Strategy call', 'call', 'Zoom.exe', at(2, 11, 15), 1820, { locked: true, consent_at: null }, [{ t: 6, speaker: 'call', text: 'Thanks for sending the token separately.' }])
  ]
}

function hash(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0
  return h
}

type Handler<K extends Command> = (args: ArgsOf<K>) => Promise<ResultOf<K>> | ResultOf<K>

export class DemoEngine {
  private entries: Entry[]
  private folder: string
  private readonly logs: LogLine[] = []
  private readonly plugins = PLUGINS.map((p) => ({ ...p }))
  private rec: {
    args: CaptureArgs
    entry: Entry
    n: number
    seconds: number
    script: number
    timer: NodeJS.Timeout
    levels: NodeJS.Timeout
    level: { call: number; mic: number }
    /** Segments still being transcribed; stop waits for them, as AutoScript drains its queue. */
    inflight: Set<Promise<void>>
  } | null = null
  /** A recording still starting (the demo's model load); STOP cancels it. */
  private starting: { entry: Entry; cancelled: boolean } | null = null
  private readonly handlers: { [K in Command]: Handler<K> }

  constructor(
    private readonly send: (e: EngineEvent) => void,
    private readonly opts: DemoOptions
  ) {
    this.folder = normalize(opts.folder)
    this.entries = sampleLibrary(this.folder, new Date())
    this.log('scribe', 'Demo engine started. Nothing is recorded; every transcript here is sample data.')
    this.log('plugin', 'Room Recorder enabled. Choose Configure to set its times.')
    this.log('plugin', "Plugin 'Meeting Summaries' needs plugin API 2; VoxWorks provides 1.")
    this.handlers = {
      hello: () => ({ version: '0.1.0-demo', api_version: PROTOCOL_VERSION, cuda: false, demo: true, capture: true }),
      'targets.list': () => TARGETS.map((t) => ({ ...t })),
      'capture.start': (a) => this.start(a),
      'capture.stop': () => this.stop(),
      'capture.mark': (a) => this.mark(a.label),
      'library.list': (a) => this.list(a.folder),
      'transcript.read': (a) => {
        const e = this.find(a.path)
        if (e.meta.locked) throw new DemoError('locked', 'This transcript is locked. Unlock it with its token on the Share page.')
        return { meta: { ...e.meta }, lines: e.lines.map((l) => ({ ...l })), marks: e.marks.map((m) => ({ ...m })) }
      },
      'transcript.rename': (a) => {
        const name = a.name.trim()
        if (!name) throw new DemoError('bad_name', 'A transcript needs a name.')
        const e = this.find(a.path)
        e.meta.name = name.slice(0, 120)
        return { ...e.meta }
      },
      'transcript.pin': (a) => {
        const e = this.find(a.path)
        e.meta.pinned = a.pinned
        return { ...e.meta }
      },
      'transcript.delete': (a) => {
        const e = this.find(a.path)
        if (this.rec?.entry === e) throw new DemoError('busy', 'Stop the recording before deleting it.')
        this.entries = this.entries.filter((x) => x !== e)
        return { deleted: true as const }
      },
      'transcript.export': (a) => {
        const e = this.find(a.path)
        if (e.meta.locked) throw new DemoError('locked', 'This transcript is locked. Unlock it with its token on the Share page.')
        writeFileSync(a.dest, exportText(e, a.format), 'utf8')
        return { path: a.dest }
      },
      'token.get': () => {
        throw new DemoError('demo', 'The demo engine has no real tokens to copy.')
      },
      'vault.import': () => ({ added: 0 }),
      'vault.list': () =>
        this.entries
          .filter((e) => e.meta.format === 'asenc' && !e.meta.locked)
          .map((e) => ({ record_id: e.meta.record_id, name: e.meta.name, origin: e.meta.shared ? ('shared' as const) : ('mine' as const) })),
      'share.unlock': (a) => this.unlock(a.path, a.token),
      'plugins.list': () => this.plugins.map((p) => ({ ...p })),
      'plugins.enable': (a) => this.setPlugin(a.id, true),
      'plugins.disable': (a) => this.setPlugin(a.id, false),
      'plugins.configure': (a) => {
        this.plugin(a.id)
        return { opened: false }
      },
      'log.recent': () => this.logs.map((l) => ({ ...l }))
    }
  }

  async handle(cmd: string, args: unknown): Promise<{ ok: true; result: unknown } | { ok: false; error: ErrorBody }> {
    const h = (this.handlers as Record<string, Handler<Command> | undefined>)[cmd]
    if (!h) return { ok: false, error: { code: 'unknown_command', message: `The engine doesn't know ${cmd}.` } }
    try {
      return { ok: true, result: await h((args ?? {}) as never) }
    } catch (e) {
      if (e instanceof DemoError) return { ok: false, error: { code: e.code, message: e.message } }
      return { ok: false, error: { code: 'internal', message: (e as Error).message } }
    }
  }

  /** Stops timers so the process can exit. */
  dispose(): void {
    if (this.starting) this.starting.cancelled = true
    if (this.rec) {
      clearInterval(this.rec.timer)
      clearInterval(this.rec.levels)
      this.rec = null
    }
  }

  private ms(n: number): number {
    return Math.max(5, Math.round(n / this.opts.speed))
  }

  private wait(n: number): Promise<void> {
    return new Promise((r) => setTimeout(r, this.ms(n)))
  }

  private log(source: string, text: string): void {
    const line = { time: new Date().toISOString(), source, text }
    this.logs.push(line)
    if (this.logs.length > 200) this.logs.shift()
    this.send({ event: 'log', ...line })
  }

  private find(path: string): Entry {
    const e = this.entries.find((x) => x.meta.path === path)
    if (!e) throw new DemoError('not_found', 'That transcript is no longer in the folder.')
    return e
  }

  private list(folder: string): TranscriptMeta[] {
    const target = folder ? normalize(folder) : this.folder
    if (target !== this.folder) {
      // The sample library moves to whichever folder the app shows. Paths are compared normalized, because on Windows
      // the same folder can arrive written with / or \.
      for (const e of this.entries) {
        const rel = relative(this.folder, e.meta.path)
        if (rel && rel.split(sep)[0] !== '..' && !isAbsolute(rel)) e.meta.path = join(target, rel)
      }
      this.folder = target
    }
    return this.entries.map((e) => ({ ...e.meta })).sort((a, b) => b.recorded.localeCompare(a.recorded))
  }

  private async start(a: CaptureArgs): Promise<{ record_id: string; path: string }> {
    if (this.rec || this.starting) throw new DemoError('busy', 'A recording is already running.')
    if (a.mode === 'device' && !a.consent_at) throw new DemoError('consent_required', 'Confirm that everyone was told before recording a call.')
    if (a.mode === 'device' && !a.target) throw new DemoError('no_target', 'Pick a program to record.')
    if (a.mode === 'device' && a.target !== SYSTEM_OUTPUT && !TARGETS.some((t) => t.name === a.target))
      throw new DemoError('target_gone', `${a.target} isn't running any more. Pick another program.`)
    const now = new Date()
    const source = a.mode === 'notes' ? 'Microphone' : (a.target as string)
    const file = recordingFileName(a.mode, a.mode === 'notes' ? null : a.target, now, a.encrypted)
    const folder = a.folder || this.folder
    const meta: TranscriptMeta = {
      path: join(folder, file), record_id: `${safeStem(source).slice(0, 4).toLowerCase()}${fileStamp(now).toLowerCase()}`, name: file.replace(/\.(asenc|md)$/, ''),
      kind: a.mode === 'notes' ? 'note' : 'call', source, recorded: now.toISOString(), seconds: null, words: 0, format: a.encrypted ? 'asenc' : 'md',
      pinned: false, shared: false, plugin: null, model: a.model, consent_at: a.mode === 'device' ? a.consent_at : null, locked: false
    }
    const entry: Entry = { meta, lines: [], marks: [] }
    this.entries.unshift(entry)
    const starting = { entry, cancelled: false }
    this.starting = starting
    this.send({ event: 'status', state: 'starting', record_id: meta.record_id, path: meta.path })
    this.log('scribe', `Loading the ${a.model} model on the CPU (demo)`)
    await this.wait(600)
    if (starting.cancelled) throw new DemoError('cancelled', CANCELLED)
    this.starting = null
    const rec = {
      args: { ...a, chunk_seconds: Math.max(3, Math.min(60, Math.round(a.chunk_seconds))) },
      entry, n: 1, seconds: 0, script: a.mode === 'notes' ? 0 : 1,
      timer: setInterval(() => this.tick(), this.ms(1000)),
      levels: setInterval(() => this.levels(), this.ms(66)),
      level: { call: 0.4, mic: 0.1 },
      inflight: new Set<Promise<void>>()
    }
    this.rec = rec
    this.send({ event: 'status', state: 'recording', record_id: meta.record_id, path: meta.path, device: 'cpu' })
    this.send({ event: 'segment', n: 1, state: 'recording', seconds: 0 })
    this.log('scribe', a.mode === 'notes' ? 'Recording the microphone' : `Recording ${source}${a.target === SYSTEM_OUTPUT ? ' (everything you hear)' : ' on its own'}`)
    return { record_id: meta.record_id, path: meta.path }
  }

  private tick(): void {
    const r = this.rec
    if (!r) return
    r.seconds++
    if (r.seconds < r.args.chunk_seconds) {
      this.send({ event: 'segment', n: r.n, state: 'recording', seconds: r.seconds })
      return
    }
    const n = r.n
    const start = (n - 1) * r.args.chunk_seconds
    this.send({ event: 'segment', n, state: 'transcribing', seconds: r.seconds })
    r.n++
    r.seconds = 0
    this.send({ event: 'segment', n: r.n, state: 'recording', seconds: 0 })
    const length = r.args.chunk_seconds
    const job: Promise<void> = this.wait(1200).then(() => {
      r.inflight.delete(job)
      this.transcribe(r, n, start, length)
    })
    r.inflight.add(job)
  }

  private transcribe(r: NonNullable<DemoEngine['rec']>, n: number, start: number, length: number): void {
    const count = 1 + (n % 2)
    for (let i = 0; i < count; i++) {
      let speaker: string
      let text: string
      if (r.args.mode === 'notes') {
        speaker = 'you'
        text = NOTE_SCRIPT[r.script++ % NOTE_SCRIPT.length]
      } else {
        ;[speaker, text] = SCRIPT[r.script++ % SCRIPT.length]
        if (speaker === 'you' && !r.args.mic) continue
      }
      const line = { t: start + Math.round(((i + 0.3) * length) / count), speaker, text }
      r.entry.lines.push(line)
      this.send({ event: 'line', ...line })
    }
    this.send({ event: 'segment', n, state: 'done', seconds: Math.round(length * 0.14 * 10) / 10 })
  }

  private levels(): void {
    const r = this.rec
    if (!r) return
    const rnd = this.opts.random
    const call = r.args.mode === 'device' ? 0.3 + rnd() * 0.5 : 0
    const mic = r.args.mic || r.args.mode === 'notes' ? (rnd() < 0.4 ? 0.2 + rnd() * 0.5 : 0.04) : 0
    r.level.call += (call - r.level.call) * 0.45
    r.level.mic += (mic - r.level.mic) * 0.45
    this.send({ event: 'levels', call: round3(r.level.call), mic: round3(r.level.mic) })
  }

  private mark(label?: string): Mark {
    const r = this.rec
    if (!r) throw new DemoError('not_recording', 'Marks go on a recording that is running.')
    const t = (r.n - 1) * r.args.chunk_seconds + r.seconds
    const last = r.entry.lines[r.entry.lines.length - 1]
    const mark = { t, label: label?.trim() || (last ? last.text.slice(0, 60) : 'Mark') }
    r.entry.marks.push(mark)
    return { ...mark }
  }

  private async stop(): Promise<TranscriptMeta> {
    const s = this.starting
    if (s) {
      // As the real engine does: the start is set aside at once, and its entry never reaches the library.
      s.cancelled = true
      this.starting = null
      this.entries.splice(this.entries.indexOf(s.entry), 1)
      this.send({ event: 'status', state: 'idle' })
      this.log('scribe', 'Recording cancelled before it started')
      throw new DemoError('cancelled', CANCELLED)
    }
    const r = this.rec
    if (!r) throw new DemoError('not_recording', "There's no recording to stop.")
    clearInterval(r.timer)
    clearInterval(r.levels)
    this.send({ event: 'status', state: 'stopping', record_id: r.entry.meta.record_id, path: r.entry.meta.path })
    this.send({ event: 'levels', call: 0, mic: 0 })
    // Segments already queued, then the last partial one, are transcribed before the file is closed.
    await Promise.all([...r.inflight])
    if (r.seconds > 0) {
      this.send({ event: 'segment', n: r.n, state: 'transcribing', seconds: r.seconds })
      await this.wait(800)
      this.transcribe(r, r.n, (r.n - 1) * r.args.chunk_seconds, r.seconds)
    }
    this.rec = null
    const meta = r.entry.meta
    meta.seconds = (r.n - 1) * r.args.chunk_seconds + r.seconds
    meta.words = words(r.entry.lines)
    this.log('scribe', `Saved ${meta.path.split(/[\\/]/).pop()}`)
    this.send({ event: 'saved', meta: { ...meta } })
    this.send({ event: 'status', state: 'idle' })
    return { ...meta }
  }

  private unlock(path: string, token: string): TranscriptMeta {
    if (!/\.asenc$/i.test(path)) throw new DemoError('not_asenc', "That isn't an encrypted transcript (.asenc).")
    const existing = this.entries.find((e) => e.meta.path === path)
    if (existing && !existing.meta.locked) throw new DemoError('already_unlocked', 'That transcript already opens on this PC.')
    // Real tokens are 43 characters (secrets.token_urlsafe(32)). The demo accepts any token that long.
    if (token.trim().length < 43) throw new DemoError('bad_token', "That token doesn't open this file. Check you copied all of it.")
    if (existing) {
      Object.assign(existing.meta, { locked: false, shared: true, source: 'Shared file', seconds: 1820, words: 4100 })
      this.log('scribe', `Unlocked ${existing.meta.name}; its token is saved in this PC's vault`)
      return { ...existing.meta }
    }
    const file = path.split(/[\\/]/).pop() as string
    const stem = file.replace(/\.asenc$/i, '')
    const entry: Entry = {
      meta: {
        path, record_id: Math.abs(hash(path)).toString(36), name: stem, kind: /^VoiceNote_/i.test(stem) ? 'note' : 'call', source: 'Shared file',
        recorded: new Date().toISOString(), seconds: 312, words: 640, format: 'asenc', pinned: false, shared: true, plugin: null, model: 'small', consent_at: null, locked: false
      },
      lines: [{ t: 2, speaker: 'call', text: 'This is a shared transcript, unlocked with its token.' }],
      marks: []
    }
    this.entries.unshift(entry)
    this.log('scribe', `Unlocked ${file}; its token is saved in this PC's vault`)
    return { ...entry.meta }
  }

  private plugin(id: string): PluginInfo {
    const p = this.plugins.find((x) => x.id === id)
    if (!p) throw new DemoError('not_found', "That plugin isn't installed.")
    return p
  }

  private setPlugin(id: string, enabled: boolean): PluginInfo {
    const p = this.plugin(id)
    if (enabled && !p.compatible) throw new DemoError('plugin_incompatible', `${p.name} needs plugin API ${p.api_version}. This version has API ${PROTOCOL_VERSION}.`)
    p.enabled = enabled
    p.status = enabled ? 'Enabled' : 'Disabled'
    this.log(p.id, enabled ? `${p.name} enabled` : `${p.name} disabled`)
    return { ...p }
  }
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

const SPEAKER: Record<string, string> = { you: 'You', call: 'Call', system: 'Note' }

/** The demo's exports, in the same shapes as the real engine's (engine/library.py, export_text). */
function exportText(e: Entry, format: 'md' | 'txt' | 'srt'): string {
  const lines = e.lines
  if (format === 'txt') return lines.map((l) => `${timecode(l.t)}  ${SPEAKER[l.speaker] ?? l.speaker}: ${l.text}`).join('\n') + '\n'
  if (format === 'md') {
    const start = new Date(e.meta.recorded)
    const wall = (t: number): string => new Date(start.getTime() + t * 1000).toTimeString().slice(0, 8)
    const title = e.meta.kind === 'note' ? 'Voice Note' : 'Transcript'
    return `## ${title} \u2014 ${e.meta.recorded.slice(0, 10)}\n\n` + lines.map((l) => `**[${wall(l.t)}]** ${l.speaker === 'you' ? '**You:** ' : ''}${l.text}`).join('\n') + '\n'
  }
  const srt = (s: number): string => `${timecode(s)},${String(Math.round((s % 1) * 1000)).padStart(3, '0')}`
  return lines
    .map((l, i) => {
      const next = lines[i + 1]
      const end = Math.min(l.t + Math.min(7, Math.max(1.5, l.text.split(/\s+/).length / 2.5)), next ? Math.max(l.t + 0.8, next.t) : Infinity)
      return `${i + 1}\n${srt(l.t)} --> ${srt(end)}\n${l.text}\n`
    })
    .join('\n')
}
