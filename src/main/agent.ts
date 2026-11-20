/**
 * The MCP server for AI agents (Settings › General › AI agents), off until the user switches it on. MCP's
 * Streamable HTTP with plain JSON answers: POST http://127.0.0.1:<port>/mcp, JSON-RPC 2.0 (initialize, ping,
 * tools/list, tools/call, empty prompt and resource lists, and batches of them). As RoadWorks': only this PC, the bearer token in
 * <userData>\agent.json, and requests from browsers (an Origin header) or for another host name are refused, which
 * blocks DNS-rebinding pages. GET /health answers without the token, so the connector AI apps run (Works Connector,
 * or src/agent-shim/voxworks-mcp.ts) can tell VoxWorks is up; agent-tools.json beside agent.json holds the tool list, which
 * the connector answers from while VoxWorks is closed.
 *
 * The tools relay to the engine and to suite.ts, as Review does. Reading is always allowed; changing anything needs
 * "Agents can edit". No tool starts or stops a recording (a person confirms everyone was told), and none reaches
 * tokens, plugins or settings: an encrypted transcript is read only when VoxWorks itself can open it.
 * No Electron imports, so it is tested with plain Node (tests/unit/agent.test.ts).
 */
import { randomBytes, timingSafeEqual } from 'crypto'
import { promises as fsp } from 'fs'
import http from 'http'
import { join } from 'path'
import { timecode } from '../shared/format'
import { INSTRUCTIONS, PROTOCOL_VERSIONS, READ_MAX, SEARCH_MAX, SERVER_NAME, TOOLS, TOOLS_FILE, agentTools, emptyResult, rpcError, toolList, type Collection, type ToolDef, type ToolName } from '../shared/mcp'
import type { ArgsOf, Command, Mark, RecordingState, ResultOf, TranscriptLine, TranscriptMeta } from '../shared/protocol'
import type { AppSettings } from '../shared/settings'
import { captionsOf, plannerNodes, speakerName, type Caption } from '../shared/suite'
import type { EngineClient } from './engine'

export const DEFAULT_PORT = 47831
const MAX_BODY = 8 * 1024 * 1024
const EDIT_OFF = '"Agents can edit" is off in VoxWorks. The user can switch it on in Settings › General › AI agents; reading still works.'
const LOCKED = 'Locked: this transcript is encrypted and VoxWorks has no token for it on this PC. The user can unlock it in VoxWorks (Share page); agents never get tokens.'

/** <userData>\agent.json while agents are switched on. */
export interface AgentEndpoint {
  port: number
  token: string
  pid: number
  version: string
  /** The command that starts VoxWorks (the program first), for the connector when VoxWorks isn't running. */
  launch: string[]
}

export interface AgentDeps {
  engine: Pick<EngineClient, 'call' | 'info' | 'on'>
  version: string
  /** The command that starts VoxWorks, written into agent.json. */
  launch: string[]
  /** settings.json: the transcripts folder and "Agents can edit". */
  settings(): Promise<Pick<AppSettings, 'folder' | 'agentsEdit'>>
  toPlanner(nodes: { type: string; text: string; ref?: string }[]): Promise<{ added: number }>
  toStudio(captions: Caption[], at: 'start' | 'playhead'): Promise<{ created: number; project: string; fps: number; from: number }>
  /** A line for VoxWorks' log: the tool's name, never what it was given or answered. */
  log(text: string): void
  /** An agent renamed or pinned a transcript: the Library lists the folder again. */
  changed(): void
  /** An agent marked the recording. */
  marked(m: Mark): void
}

interface Tool extends ToolDef {
  run(a: Record<string, unknown>): Promise<unknown>
}

/** A transcript's id: its file name in the transcripts folder. */
const idOf = (path: string): string => path.split(/[\\/]/).pop() ?? path

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')

function int(v: unknown, d: number, min: number, max: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : d
}

/** Seconds from 90, "90", "1:30" or "00:01:30"; null when not given. */
function time(v: unknown, name: string): number | null {
  if (v === undefined || v === null || v === '') return null
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v
  if (typeof v === 'string' && /^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(v.trim())) return v.trim().split(':').reduce((s, p) => s * 60 + Number(p), 0)
  throw new Error(`${name} isn't a time. Use seconds or hh:mm:ss.`)
}

/** A date (YYYY-MM-DD: until means to the end of that day) or an ISO time, as milliseconds; null when not given. */
function day(v: unknown, name: string, end: boolean): number | null {
  if (v === undefined || v === null || v === '') return null
  const s = String(v).trim()
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  const t = d ? new Date(+d[1], +d[2] - 1, +d[3] + (end ? 1 : 0)).getTime() - (end ? 1 : 0) : Date.parse(s)
  if (!Number.isFinite(t)) throw new Error(`${name} isn't a date. Use YYYY-MM-DD.`)
  return t
}

/** The Library's collections (src/renderer/pages/Library.tsx). */
const COLLECTIONS: Record<string, (m: TranscriptMeta) => boolean> = {
  all: () => true,
  pinned: (m) => m.pinned,
  calls: (m) => m.kind === 'call' && !m.shared,
  notes: (m) => m.kind === 'note' && !m.shared,
  shared: (m) => m.shared,
  plugins: (m) => !!m.plugin
} satisfies Record<Collection, (m: TranscriptMeta) => boolean>
const collectionOf = (m: TranscriptMeta): string => (m.shared ? 'shared' : m.plugin ? 'plugins' : m.kind === 'note' ? 'notes' : 'calls')

function summary(m: TranscriptMeta): Record<string, unknown> {
  return {
    id: idOf(m.path), name: m.name, date: m.recorded, duration: m.seconds === null ? null : timecode(m.seconds), source: m.source,
    collection: collectionOf(m), encrypted: m.format === 'asenc', locked: m.locked, pinned: m.pinned
  }
}
const lineOut = (l: TranscriptLine): Record<string, string> => ({ time: timecode(l.t), speaker: speakerName(l.speaker), text: l.text })
const markOut = (m: Mark): Record<string, string> => ({ time: timecode(m.t), label: m.label })

function same(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** Writes then renames, so a reader never sees half a file. */
async function writeJson(path: string, value: unknown): Promise<void> {
  await fsp.writeFile(`${path}.tmp`, JSON.stringify(value, null, 2), 'utf8')
  await fsp.rename(`${path}.tmp`, path)
}

function listen(srv: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onErr = (e: Error): void => {
      srv.off('listening', onOk)
      reject(e)
    }
    const onOk = (): void => {
      srv.off('error', onErr)
      resolve((srv.address() as { port: number }).port)
    }
    srv.once('error', onErr)
    srv.once('listening', onOk)
    srv.listen(port, '127.0.0.1')
  })
}

/** The request body, or null when it is over MAX_BODY (the rest is read and dropped, so the answer still arrives). */
function readBody(req: http.IncomingMessage): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let n = 0
    req.on('data', (c: Buffer) => {
      n += c.length
      if (n <= MAX_BODY) chunks.push(c)
    })
    req.on('end', () => resolve(n > MAX_BODY ? null : Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

const textResult = (value: unknown): Record<string, unknown> => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 1) }] })
const errorResult = (message: string): Record<string, unknown> => ({ content: [{ type: 'text', text: message }], isError: true })

export class AgentServer {
  private server: http.Server | null = null
  private current: AgentEndpoint | null = null
  private chain: Promise<unknown> = Promise.resolve()
  /** The recording in progress, from the engine's status events. */
  private live: { state: RecordingState; path: string | null } = { state: 'idle', path: null }
  private readonly tools: Tool[]

  constructor(
    private readonly deps: AgentDeps,
    /** <userData>\agent.json */
    private readonly file: string,
    private readonly preferredPort = DEFAULT_PORT
  ) {
    deps.engine.on('event', (e) => {
      if (e.event === 'status') this.live = { state: e.state, path: e.state === 'idle' ? null : (e.path ?? this.live.path) }
    })
    deps.engine.on('info', (i) => {
      if (i.state !== 'ready') this.live = { state: 'idle', path: null }
    })
    this.tools = this.makeTools()
  }

  endpoint(): AgentEndpoint | null {
    return this.current
  }

  /** The endpoint once switching on or off has finished. */
  settled(): Promise<AgentEndpoint | null> {
    return this.chain.then(
      () => this.current,
      () => this.current
    )
  }

  /** Switches the server on (settings.json's agents) or off. One switch at a time. */
  set(on: boolean): Promise<AgentEndpoint | null> {
    const next = this.chain.catch(() => {}).then(() => (on ? this.start() : this.stop().then(() => null)))
    this.chain = next
    return next
  }

  /**
   * Listens on the port it had last time, else 47831, else any free one, and writes agent.json. The token stays the
   * same while the file is there; switching off removes the file, so switching on again makes a new token.
   */
  private async start(): Promise<AgentEndpoint> {
    if (this.current) return this.current
    let old: { port?: unknown; token?: unknown } = {}
    try {
      old = JSON.parse(await fsp.readFile(this.file, 'utf8'))
    } catch {
      /* none yet */
    }
    const token = typeof old.token === 'string' && old.token.length >= 32 ? old.token : randomBytes(32).toString('hex')
    let port = 0
    const srv = http.createServer((req, res) => {
      const send = (status: number, body?: unknown, headers: Record<string, string> = {}): void => {
        res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers })
        res.end(body === undefined ? '' : JSON.stringify(body))
      }
      const serve = async (): Promise<void> => {
        const host = (req.headers.host ?? '').toLowerCase()
        if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(403, { error: 'bad host' })
        if (req.headers.origin) return send(403, { error: 'browsers may not call VoxWorks' })
        const path = (req.url ?? '/').split('?')[0]
        if (path === '/health') return send(200, { ok: true, app: 'voxworks', version: this.deps.version })
        if (path !== '/mcp') return send(404, { error: 'not found' })
        const auth = String(req.headers.authorization ?? '')
        if (!auth.startsWith('Bearer ') || !same(auth.slice(7).trim(), token)) return send(401, { error: 'missing or wrong token' })
        if (req.method !== 'POST') return send(405, { error: 'POST only' }, { Allow: 'POST' })
        const body = await readBody(req)
        if (!body) return send(413, { error: 'too large' })
        let payload: unknown
        try {
          payload = JSON.parse(body.toString('utf8'))
        } catch {
          return send(400, rpcError(null, -32700, 'Parse error'))
        }
        const r = await this.handle(payload)
        if (r.body === null) {
          res.writeHead(202)
          res.end()
        } else send(r.status, r.body)
      }
      serve().catch(() => {
        if (!res.headersSent) send(500, { error: 'internal error' })
      })
    })
    const first = typeof old.port === 'number' && Number.isInteger(old.port) && old.port > 0 && old.port < 65536 ? old.port : this.preferredPort
    try {
      port = await listen(srv, first)
    } catch {
      port = await listen(srv, 0)
    }
    const ep: AgentEndpoint = { port, token, pid: process.pid, version: this.deps.version, launch: this.deps.launch }
    try {
      await fsp.mkdir(join(this.file, '..'), { recursive: true })
      // The tools first: with agent.json there, the connector answers tools/list from them while VoxWorks is closed.
      await writeJson(this.toolsFile(), agentTools(this.deps.version))
      await writeJson(this.file, ep)
    } catch (e) {
      srv.close()
      throw e
    }
    this.server = srv
    this.current = ep
    return ep
  }

  private async stop(): Promise<void> {
    const s = this.server
    this.server = null
    this.current = null
    if (s)
      await new Promise<void>((r) => {
        s.close(() => r())
        s.closeAllConnections()
      })
    await fsp.rm(this.file, { force: true })
    await fsp.rm(this.toolsFile(), { force: true })
  }

  /** <userData>\agent-tools.json, beside agent.json. VoxWorks' tools don't change while it runs. */
  private toolsFile(): string {
    return join(this.file, '..', TOOLS_FILE)
  }

  /** One POST body: the HTTP status and the JSON answer (null: 202, nothing to answer). */
  async handle(payload: unknown): Promise<{ status: number; body: unknown }> {
    if (Array.isArray(payload)) {
      const out = (await Promise.all(payload.map((m) => this.one(m)))).filter((r) => r !== null)
      return out.length ? { status: 200, body: out } : { status: 202, body: null }
    }
    const r = await this.one(payload)
    return r ? { status: 200, body: r } : { status: 202, body: null }
  }

  private async one(raw: unknown): Promise<Record<string, unknown> | null> {
    const msg = (typeof raw === 'object' && raw !== null ? raw : {}) as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown }
    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return rpcError(msg.id, -32600, 'Invalid request')
    // Notifications (notifications/initialized and the like) are never answered and do nothing here.
    if (!('id' in msg)) return null
    const params = (typeof msg.params === 'object' && msg.params !== null ? msg.params : {}) as Record<string, unknown>
    const ok = (result: unknown): Record<string, unknown> => ({ jsonrpc: '2.0', id: msg.id, result })
    switch (msg.method) {
      case 'initialize': {
        const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
        return ok({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, title: 'VoxWorks', version: this.deps.version },
          instructions: INSTRUCTIONS
        })
      }
      case 'ping':
        return ok({})
      case 'tools/list':
        return ok({ tools: toolList() })
      case 'tools/call': {
        const name = typeof params.name === 'string' ? params.name : ''
        const tool = this.tools.find((t) => t.name === name)
        if (!tool) return rpcError(msg.id, -32602, `Unknown tool: ${name.slice(0, 80)}`)
        const a = params.arguments
        const args = (typeof a === 'object' && a !== null && !Array.isArray(a) ? a : {}) as Record<string, unknown>
        if (tool.edit && !(await this.deps.settings()).agentsEdit) {
          this.deps.log(`${name} refused: "Agents can edit" is off`)
          return ok(errorResult(EDIT_OFF))
        }
        this.deps.log(name)
        try {
          return ok(textResult(await tool.run(args)))
        } catch (e) {
          return ok(errorResult((e as Error)?.message || String(e)))
        }
      }
      default: {
        // No prompts, resources or completions, and no log level to set: empty answers, so AI apps carry on.
        const empty = emptyResult(msg.method)
        return empty ? ok(empty) : rpcError(msg.id, -32601, `Method not found: ${msg.method.slice(0, 80)}`)
      }
    }
  }

  // ---------- relays ----------

  private async call<K extends Command>(cmd: K, args: ArgsOf<K>): Promise<ResultOf<K>> {
    const r = await this.deps.engine.call(cmd, args)
    if (r.ok) return r.result
    throw new Error(r.error.code === 'locked' ? LOCKED : r.error.message)
  }

  private async folder(): Promise<string> {
    const { folder } = await this.deps.settings()
    if (!folder) throw new Error("VoxWorks hasn't been given a transcripts folder yet.")
    return folder
  }

  private async library(a: Record<string, unknown> = {}): Promise<TranscriptMeta[]> {
    const list = await this.call('library.list', { folder: await this.folder() })
    const c = a.collection === undefined ? 'all' : String(a.collection)
    const test = COLLECTIONS[c]
    if (!test) throw new Error(`There's no collection ${c.slice(0, 40)}. Use one of: ${Object.keys(COLLECTIONS).join(', ')}.`)
    const text = str(a.text, 200).toLowerCase()
    const since = day(a.since, 'since', false)
    const until = day(a.until, 'until', true)
    return list.filter((m) => {
      const t = Date.parse(m.recorded)
      if (!test(m) || (since !== null && t < since) || (until !== null && t > until)) return false
      return !text || [m.name, m.source, idOf(m.path)].some((s) => s.toLowerCase().includes(text))
    })
  }

  private async find(id: unknown): Promise<TranscriptMeta> {
    const want = str(id, 300)
    if (!want) throw new Error('Give the transcript id (list_transcripts has them).')
    const m = (await this.call('library.list', { folder: await this.folder() })).find((x) => idOf(x.path) === want)
    if (!m) throw new Error("There's no transcript with that id in VoxWorks' folder. list_transcripts has the ids.")
    return m
  }

  /** The tools as listed (src/shared/mcp.ts), each with what it does here. */
  private makeTools(): Tool[] {
    const run: Record<ToolName, Tool['run']> = {
      list_transcripts: async (a) => {
        const list = await this.library(a)
        const offset = int(a.offset, 0, 0, 1_000_000)
        return { total: list.length, offset, transcripts: list.slice(offset, offset + int(a.limit, 50, 1, 200)).map(summary) }
      },
      search_transcripts: async (a) => {
        const q = str(a.query, 200).toLowerCase()
        if (!q) throw new Error('Give the words to search for.')
        const limit = int(a.limit, 50, 1, 200)
        const list = await this.library(a)
        const matches: Record<string, unknown>[] = []
        let searched = 0
        let skipped = 0
        for (const m of list.slice(0, SEARCH_MAX)) {
          if (matches.length >= limit) break
          const r = m.locked ? null : await this.deps.engine.call('transcript.read', { path: m.path })
          if (!r?.ok) {
            skipped++
            continue
          }
          searched++
          for (const l of r.result.lines) {
            if (!l.text.toLowerCase().includes(q)) continue
            matches.push({ id: idOf(m.path), name: m.name, ...lineOut(l) })
            if (matches.length >= limit) break
          }
        }
        return { matches, searched, locked_skipped: skipped, more: matches.length >= limit || list.length > SEARCH_MAX }
      },
      read_transcript: async (a) => {
        const m = await this.find(a.id)
        const from = time(a.from, 'from')
        const to = time(a.to, 'to')
        const within = (t: number): boolean => (from === null || t >= from) && (to === null || t <= to)
        const r = await this.call('transcript.read', { path: m.path })
        const lines = r.lines.filter((l) => within(l.t))
        const more = lines.length > READ_MAX ? { more_from: timecode(lines[READ_MAX].t) } : {}
        return { ...summary(r.meta), lines: lines.slice(0, READ_MAX).map(lineOut), marks: r.marks.filter((k) => within(k.t)).map(markOut), ...more }
      },
      live_transcript: async (a) => {
        const { state, path } = this.live
        if (state === 'idle') return { recording: false, note: 'VoxWorks is not recording.' }
        if (!path) return { recording: true, state, lines: [], marks: [], note: 'The recording is starting; there is no text yet.' }
        const from = time(a.from, 'from')
        const r = await this.call('transcript.read', { path })
        return {
          recording: true, state, id: idOf(path), name: r.meta.name, source: r.meta.source, started: r.meta.recorded,
          lines: r.lines.filter((l) => from === null || l.t >= from).map(lineOut), marks: r.marks.map(markOut)
        }
      },
      get_status: async () => {
        const s = await this.deps.settings()
        const info = this.deps.engine.info()
        return { app: 'VoxWorks', version: this.deps.version, engine: info.state, demo: info.hello?.demo ?? false, folder: s.folder, recording: this.live.state, editing: s.agentsEdit }
      },
      rename_transcript: async (a) => {
        const m = await this.find(a.id)
        const name = str(a.name, 120)
        if (!name) throw new Error('Give the new name.')
        const r = await this.call('transcript.rename', { path: m.path, name })
        this.deps.changed()
        return summary(r)
      },
      pin_transcript: async (a) => {
        const m = await this.find(a.id)
        const r = await this.call('transcript.pin', { path: m.path, pinned: a.pinned !== false })
        this.deps.changed()
        return summary(r)
      },
      add_mark: async (a) => {
        if (this.live.state !== 'recording') throw new Error('VoxWorks is not recording. Marks go on a recording that is running.')
        const label = str(a.label, 120)
        const mark = await this.call('capture.mark', label ? { label } : {})
        this.deps.marked(mark)
        return markOut(mark)
      },
      export_transcript: async (a) => {
        const format = a.format === undefined ? 'md' : a.format
        if (format !== 'md' && format !== 'txt' && format !== 'srt') throw new Error('format is md, txt or srt.')
        const m = await this.find(a.id)
        // Not the transcripts folder itself, where a .md would show in the Library as another transcript.
        const dir = join(await this.folder(), 'Exports')
        await fsp.mkdir(dir, { recursive: true })
        const stem = m.name.replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').replace(/[. ]+$/, '').trim().slice(0, 100) || 'Transcript'
        let dest = join(dir, `${stem}.${format}`)
        for (let n = 2; n < 1000 && (await fsp.access(dest).then(() => true, () => false)); n++) dest = join(dir, `${stem} (${n}).${format}`)
        return { path: (await this.call('transcript.export', { path: m.path, format, dest })).path }
      },
      send_to_planner: async (a) => {
        const r = await this.call('transcript.read', { path: (await this.find(a.id)).path })
        return this.deps.toPlanner(plannerNodes(r.meta, r.lines, r.marks, a.marks !== false))
      },
      send_to_studio: async (a) => {
        const r = await this.call('transcript.read', { path: (await this.find(a.id)).path })
        return this.deps.toStudio(captionsOf(r.lines), a.at === 'playhead' ? 'playhead' : 'start')
      }
    }
    return TOOLS.map((t: ToolDef) => ({ ...t, run: run[t.name as ToolName] }))
  }
}
