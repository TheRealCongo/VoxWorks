import { EventEmitter } from 'events'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import http from 'http'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { AgentServer, type AgentDeps } from '../../src/main/agent'
import { INSTRUCTIONS } from '../../src/shared/mcp'
import type { EngineEvent, Mark, TranscriptLine, TranscriptMeta } from '../../src/shared/protocol'

const meta = (file: string, extra: Partial<TranscriptMeta> = {}): TranscriptMeta => ({
  path: `C:\\Transcripts\\${file}`, record_id: file, name: file, kind: 'call', source: 'Discord.exe', recorded: '2026-10-14T20:00:00', seconds: 600, words: 10,
  format: 'asenc', pinned: false, shared: false, plugin: null, model: 'small', consent_at: null, locked: false, ...extra
})
const DEBRIEF = 'Discord_15OCT26_140211.asenc'
const LIBRARY = [
  meta(DEBRIEF, { name: 'Squad ops debrief', recorded: '2026-10-15T14:02:11', pinned: true }),
  meta('VoiceNote_14OCT26_084700.md', { name: 'Outpost idea', kind: 'note', source: 'Microphone', format: 'md', recorded: '2026-10-14T08:47:00' }),
  meta('Zoom_13OCT26_111500.asenc', { name: 'Strategy call', source: 'Zoom.exe', recorded: '2026-10-13T11:15:00', locked: true, seconds: null })
]
const LINES: Record<string, TranscriptLine[]> = {
  [DEBRIEF]: [
    { t: 778, speaker: 'call', text: 'The convoy route through Montignac works.' },
    { t: 790, speaker: 'you', text: 'Log it against patch 1.3.' },
    { t: 4000, speaker: 'call', text: 'Good session.' }
  ],
  'VoiceNote_14OCT26_084700.md': [{ t: 3, speaker: 'you', text: 'Put the outpost on the ridge above the convoy route.' }]
}
const MARKS: Mark[] = [{ t: 780, label: 'Bridge rail' }]

function fakeEngine() {
  const calls: { cmd: string; args: any }[] = []
  const engine = Object.assign(new EventEmitter(), {
    calls,
    info: () => ({ kind: 'demo', state: 'ready', pid: 1, hello: { version: 'x', api_version: 1, cuda: false, demo: true }, error: null }),
    call: async (cmd: string, args: any): Promise<any> => {
      calls.push({ cmd, args })
      const m = LIBRARY.find((x) => x.path === args?.path)
      const file = m?.path.split('\\').pop() ?? ''
      switch (cmd) {
        case 'library.list':
          return { ok: true, result: LIBRARY.map((x) => ({ ...x })) }
        case 'transcript.read':
          if (!m) return { ok: false, error: { code: 'not_found', message: 'That transcript is no longer in the folder.' } }
          if (m.locked) return { ok: false, error: { code: 'locked', message: 'This transcript is locked.' } }
          return { ok: true, result: { meta: { ...m }, lines: LINES[file] ?? [], marks: file === DEBRIEF ? MARKS : [] } }
        case 'transcript.rename':
          return { ok: true, result: { ...m, name: args.name } }
        case 'transcript.export':
          writeFileSync(args.dest, 'x')
          return { ok: true, result: { path: args.dest } }
        case 'capture.mark':
          return { ok: true, result: { t: 42, label: args.label ?? 'Mark' } }
        default:
          return { ok: false, error: { code: 'unknown_command', message: `The engine doesn't know ${cmd}.` } }
      }
    }
  })
  return engine
}

const servers: AgentServer[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.set(false)))
})

function setup(opts: { edit?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'scribe-agent-'))
  const engine = fakeEngine()
  const s = { folder: dir, agentsEdit: !!opts.edit }
  const deps = {
    engine: engine as unknown as AgentDeps['engine'],
    version: '0.6.0',
    launch: ['C:\\Works\\VoxWorks.exe'],
    settings: async () => s,
    toPlanner: vi.fn(async (nodes: unknown[]) => ({ added: nodes.length })),
    toStudio: vi.fn(async (captions: unknown[], at: string) => ({ created: captions.length, project: 'Ops', fps: 25, from: at === 'playhead' ? 250 : 0 })),
    log: vi.fn(),
    changed: vi.fn(),
    marked: vi.fn()
  }
  const file = join(dir, 'agent.json')
  const server = new AgentServer(deps, file, 0)
  servers.push(server)
  return { server, engine, deps, settings: s, file, dir }
}

function request(port: number, body: unknown, headers: Record<string, string> = {}, opts: { method?: string; path?: string } = {}): Promise<{ status: number; json: any }> {
  const data = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: opts.path ?? '/mcp', method: opts.method ?? 'POST', headers: { 'Content-Type': 'application/json', ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        resolve({ status: res.statusCode ?? 0, json: text ? JSON.parse(text) : null })
      })
    })
    req.on('error', reject)
    req.end(opts.method === 'GET' ? undefined : data)
  })
}

async function started(opts: { edit?: boolean } = {}) {
  const t = setup(opts)
  const ep = (await t.server.set(true))!
  const auth = { Authorization: `Bearer ${ep.token}` }
  let id = 0
  const rpc = async (method: string, params?: unknown): Promise<any> => (await request(ep.port, { jsonrpc: '2.0', id: ++id, method, params }, auth)).json
  /** A tool's answer: its JSON (or text), and whether it was an error. */
  const tool = async (name: string, args: Record<string, unknown> = {}): Promise<{ error: boolean; value: any }> => {
    const r = await rpc('tools/call', { name, arguments: args })
    const text = r.result.content[0].text as string
    let value: any = text
    try {
      value = JSON.parse(text)
    } catch {
      /* a message */
    }
    return { error: !!r.result.isError, value }
  }
  return { ...t, ep, auth, rpc, tool }
}

describe('AgentServer', () => {
  it('listens while switched on, with agent.json and agent-tools.json; keeps the token while the file is there; switching off stops it', async () => {
    const { server, file, dir } = setup()
    const toolsFile = join(dir, 'agent-tools.json')
    expect(server.endpoint()).toBeNull()
    const ep = (await server.set(true))!
    expect(ep.port).toBeGreaterThan(0)
    expect(ep.token).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ port: ep.port, token: ep.token, pid: process.pid, version: '0.6.0', launch: ['C:\\Works\\VoxWorks.exe'] })
    // The tool list exactly as tools/list answers it, with who answers and what to tell the AI, for a connector while
    // VoxWorks is closed.
    const listed = (await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).body as { result: { tools: unknown[] } }
    expect(JSON.parse(readFileSync(toolsFile, 'utf8'))).toEqual({ version: '0.6.0', name: 'voxworks', instructions: INSTRUCTIONS, tools: listed.result.tools })
    expect(listed.result.tools).toHaveLength(11)
    expect(await server.set(true)).toBe(ep)

    // Another start (the app restarted) keeps the token and the port.
    const again = new AgentServer({ ...(server as any).deps }, file, 0)
    await server.set(false)
    writeFileSync(file, JSON.stringify(ep))
    servers.push(again)
    const ep2 = (await again.set(true))!
    expect(ep2.token).toBe(ep.token)
    expect(ep2.port).toBe(ep.port)

    await again.set(false)
    expect(existsSync(file)).toBe(false)
    expect(existsSync(toolsFile)).toBe(false)
    expect(again.endpoint()).toBeNull()
    await expect(request(ep2.port, {})).rejects.toMatchObject({ code: 'ECONNREFUSED' })
    // Switched on again: a new token.
    expect((await again.set(true))!.token).not.toBe(ep.token)
  })

  it('refuses requests without the token, from browsers, and for other host names; /health answers without one', async () => {
    const { ep, auth } = await started()
    const ping = { jsonrpc: '2.0', id: 1, method: 'ping' }
    expect((await request(ep.port, ping)).status).toBe(401)
    expect((await request(ep.port, ping, { Authorization: `Bearer ${'0'.repeat(64)}` })).status).toBe(401)
    expect((await request(ep.port, ping, { ...auth, Origin: 'https://example.com' })).status).toBe(403)
    expect((await request(ep.port, ping, { ...auth, Host: `evil.example:${ep.port}` })).status).toBe(403)
    expect((await request(ep.port, ping, { ...auth, Host: `localhost:${ep.port}` })).status).toBe(200)
    expect((await request(ep.port, ping, auth, { path: '/other' })).status).toBe(404)
    // /health needs no token, so the connector can tell VoxWorks is up; browsers and other host names still get nothing.
    expect(await request(ep.port, null, {}, { method: 'GET', path: '/health' })).toEqual({ status: 200, json: { ok: true, app: 'voxworks', version: '0.6.0' } })
    expect((await request(ep.port, null, { Origin: 'https://example.com' }, { method: 'GET', path: '/health' })).status).toBe(403)
    expect((await request(ep.port, null, { Host: `evil.example:${ep.port}` }, { method: 'GET', path: '/health' })).status).toBe(403)
    expect((await request(ep.port, null, auth, { method: 'GET' })).status).toBe(405)
    expect((await request(ep.port, 'not json', auth)).json.error.code).toBe(-32700)
    expect((await request(ep.port, 'x'.repeat(9 * 1024 * 1024), auth)).status).toBe(413)
  })

  it('answers initialize, ping and batches; notifications get 202', async () => {
    const { ep, auth, rpc } = await started()
    const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    expect(init.result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'voxworks', version: '0.6.0' } })
    expect((await rpc('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion).toBe('2025-11-25')
    const note = await request(ep.port, { jsonrpc: '2.0', method: 'notifications/initialized' }, auth)
    expect(note).toEqual({ status: 202, json: null })
    expect(await rpc('ping')).toEqual({ jsonrpc: '2.0', id: 3, result: {} })
    // No prompts, resources or completions, and no log level to set: empty answers, as Works Connector gives while
    // VoxWorks is closed. Anything else isn't a method.
    expect((await rpc('prompts/list')).result).toEqual({ prompts: [] })
    expect((await rpc('resources/list')).result).toEqual({ resources: [] })
    expect((await rpc('resources/templates/list')).result).toEqual({ resourceTemplates: [] })
    expect((await rpc('logging/setLevel', { level: 'info' })).result).toEqual({})
    expect((await rpc('completion/complete', { ref: { type: 'ref/prompt', name: 'x' }, argument: { name: 'a', value: '' } })).result).toEqual({ completion: { values: [] } })
    expect((await rpc('resources/read', { uri: 'x' })).error).toEqual({ code: -32601, message: 'Method not found: resources/read' })
    expect((await rpc('constructor')).error.code).toBe(-32601)
    const batch = await request(ep.port, [{ jsonrpc: '2.0', id: 'a', method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { nope: 1 }], auth)
    expect(batch.json).toEqual([{ jsonrpc: '2.0', id: 'a', result: {} }, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } }])
  })

  it('ships its tool list in the build: made from the same tools, for this version, in agent-tools.json\'s shape', async () => {
    const { rpc } = await started()
    const out = join(mkdtempSync(join(tmpdir(), 'scribe-default-tools-')), 'agent-tools.default.json')
    execFileSync(process.execPath, [join(__dirname, '../../scripts/default-tools.cjs'), out])
    const version = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8')).version
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual({ version, name: 'voxworks', instructions: INSTRUCTIONS, tools: (await rpc('tools/list')).result.tools })
  })

  it('keeps no session: Works Connector, having answered initialize itself, can start with tools/call', async () => {
    const { ep, auth } = await started()
    // As the connector sends them: the token (on /health too) and which AI app it runs for; never an Mcp-Session-Id.
    const headers = { ...auth, 'X-Works-Client': 'Claude Code' }
    expect(await request(ep.port, null, headers, { method: 'GET', path: '/health' })).toEqual({ status: 200, json: { ok: true, app: 'voxworks', version: '0.6.0' } })
    const call = await request(ep.port, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_transcripts', arguments: { limit: 1 } } }, headers)
    expect(call.status).toBe(200)
    expect(call.json.result.isError).toBeUndefined()
    expect(JSON.parse(call.json.result.content[0].text)).toMatchObject({ total: LIBRARY.length, transcripts: [expect.objectContaining({ name: expect.any(String) })] })
    expect((await request(ep.port, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, headers)).json.result.tools).toHaveLength(11)
  })

  it('lists its tools: nothing that records, or reaches tokens, plugins or settings', async () => {
    const { rpc } = await started()
    const tools = (await rpc('tools/list')).result.tools as { name: string; inputSchema: any; annotations: any }[]
    expect(tools.map((t) => t.name)).toEqual([
      'list_transcripts', 'search_transcripts', 'read_transcript', 'live_transcript', 'get_status',
      'rename_transcript', 'pin_transcript', 'add_mark', 'export_transcript', 'send_to_planner', 'send_to_studio'
    ])
    expect(tools.filter((t) => t.annotations.readOnlyHint).map((t) => t.name)).toHaveLength(5)
    for (const t of tools) expect(t.inputSchema.type).toBe('object')
    const unknown = await rpc('tools/call', { name: 'start_recording', arguments: {} })
    expect(unknown.error).toEqual({ code: -32602, message: 'Unknown tool: start_recording' })
  })

  it('lists, filters, reads and searches transcripts', async () => {
    const { tool, engine } = await started()
    const all = (await tool('list_transcripts')).value
    expect(all.total).toBe(3)
    expect(all.transcripts[0]).toEqual({
      id: DEBRIEF, name: 'Squad ops debrief', date: '2026-10-15T14:02:11', duration: '00:10:00', source: 'Discord.exe', collection: 'calls', encrypted: true, locked: false, pinned: true
    })
    expect((await tool('list_transcripts', { collection: 'notes' })).value.transcripts.map((t: any) => t.name)).toEqual(['Outpost idea'])
    expect((await tool('list_transcripts', { text: 'zoom' })).value.transcripts.map((t: any) => t.name)).toEqual(['Strategy call'])
    expect((await tool('list_transcripts', { since: '2026-10-14', until: '2026-10-14' })).value.total).toBe(1)
    expect((await tool('list_transcripts', { limit: 1, offset: 1 })).value.transcripts.map((t: any) => t.name)).toEqual(['Outpost idea'])
    expect((await tool('list_transcripts', { collection: 'bogus' })).error).toBe(true)
    expect((await tool('list_transcripts')).value.transcripts[0]).not.toHaveProperty('path')
    expect(engine.calls.find((c) => c.cmd === 'library.list')?.args.folder).toMatch(/scribe-agent-/)

    const read = (await tool('read_transcript', { id: DEBRIEF, from: '00:12:00', to: '800' })).value
    expect(read.lines).toEqual([
      { time: '00:12:58', speaker: 'Call', text: 'The convoy route through Montignac works.' },
      { time: '00:13:10', speaker: 'You', text: 'Log it against patch 1.3.' }
    ])
    expect(read.marks).toEqual([{ time: '00:13:00', label: 'Bridge rail' }])
    const locked = await tool('read_transcript', { id: 'Zoom_13OCT26_111500.asenc' })
    expect(locked).toMatchObject({ error: true, value: expect.stringMatching(/^Locked: .*unlock it in VoxWorks/) })
    expect((await tool('read_transcript', { id: 'C:\\Windows\\win.ini' })).value).toMatch(/no transcript with that id/)
    expect((await tool('read_transcript', { id: DEBRIEF, from: 'soon' })).value).toMatch(/isn't a time/)

    const found = (await tool('search_transcripts', { query: 'CONVOY' })).value
    expect(found.matches).toEqual([
      { id: DEBRIEF, name: 'Squad ops debrief', time: '00:12:58', speaker: 'Call', text: 'The convoy route through Montignac works.' },
      { id: 'VoiceNote_14OCT26_084700.md', name: 'Outpost idea', time: '00:00:03', speaker: 'You', text: 'Put the outpost on the ridge above the convoy route.' }
    ])
    expect(found).toMatchObject({ searched: 2, locked_skipped: 1, more: false })
    expect((await tool('search_transcripts', { query: 'convoy', limit: 1 })).value).toMatchObject({ matches: [{ id: DEBRIEF }], more: true })
  })

  it('edits only with "Agents can edit" on, and logs tool names only', async () => {
    const { tool, engine, deps, settings } = await started()
    const refused = await tool('rename_transcript', { id: DEBRIEF, name: 'Secret plans' })
    expect(refused.error).toBe(true)
    expect(refused.value).toContain('"Agents can edit" is off')
    expect(engine.calls.some((c) => c.cmd === 'transcript.rename')).toBe(false)
    for (const name of ['pin_transcript', 'add_mark', 'export_transcript', 'send_to_planner', 'send_to_studio']) expect((await tool(name, { id: DEBRIEF })).error).toBe(true)
    expect(deps.toPlanner).not.toHaveBeenCalled()

    settings.agentsEdit = true
    const renamed = await tool('rename_transcript', { id: DEBRIEF, name: 'Secret plans' })
    expect(renamed).toMatchObject({ error: false, value: { id: DEBRIEF, name: 'Secret plans' } })
    expect(engine.calls.find((c) => c.cmd === 'transcript.rename')?.args).toEqual({ path: LIBRARY[0].path, name: 'Secret plans' })
    expect(deps.changed).toHaveBeenCalledTimes(1)
    const logged = deps.log.mock.calls.map((c) => c[0] as string)
    expect(logged).toContain('rename_transcript')
    expect(logged).toContain('rename_transcript refused: "Agents can edit" is off')
    expect(logged.join('\n')).not.toContain('Secret')
  })

  it('follows the recording in progress, and marks it', async () => {
    const { tool, engine, deps } = await started({ edit: true })
    expect((await tool('live_transcript')).value).toMatchObject({ recording: false })
    expect((await tool('add_mark', { label: 'Decision' })).value).toMatch(/not recording/)
    engine.emit('event', { event: 'status', state: 'starting' } satisfies EngineEvent)
    expect((await tool('live_transcript')).value).toMatchObject({ recording: true, state: 'starting', lines: [] })
    engine.emit('event', { event: 'status', state: 'recording', record_id: 'r', path: LIBRARY[0].path } satisfies EngineEvent)
    const live = (await tool('live_transcript', { from: 790 })).value
    expect(live).toMatchObject({ recording: true, state: 'recording', id: DEBRIEF, name: 'Squad ops debrief' })
    expect(live.lines.map((l: any) => l.time)).toEqual(['00:13:10', '01:06:40'])
    expect((await tool('add_mark', { label: 'Decision' })).value).toEqual({ time: '00:00:42', label: 'Decision' })
    expect(deps.marked).toHaveBeenCalledWith({ t: 42, label: 'Decision' })
    expect((await tool('get_status')).value).toMatchObject({ app: 'VoxWorks', version: '0.6.0', recording: 'recording', editing: true, demo: true })
    engine.emit('event', { event: 'status', state: 'idle' } satisfies EngineEvent)
    expect((await tool('live_transcript')).value).toMatchObject({ recording: false })
  })

  it("exports into the transcripts folder's Exports folder, never where the agent says", async () => {
    const { tool, dir } = await started({ edit: true })
    const first = (await tool('export_transcript', { id: DEBRIEF, format: 'srt', dest: 'C:\\Windows\\x.srt' })).value
    expect(first.path).toBe(join(dir, 'Exports', 'Squad ops debrief.srt'))
    expect((await tool('export_transcript', { id: DEBRIEF, format: 'srt' })).value.path).toBe(join(dir, 'Exports', 'Squad ops debrief (2).srt'))
    expect((await tool('export_transcript', { id: DEBRIEF, format: 'pdf' })).value).toMatch(/md, txt or srt/)
  })

  it("sends to RoadWorks and ClipWorks as Review's Send does", async () => {
    const { tool, deps } = await started({ edit: true })
    expect((await tool('send_to_planner', { id: DEBRIEF })).value).toEqual({ added: 2 })
    const [nodes] = deps.toPlanner.mock.calls[0] as unknown as [{ type: string; text: string }[]]
    expect(nodes.map((n) => n.type)).toEqual(['note', 'todo'])
    expect(nodes[0].text).toMatch(/^## Squad ops debrief\n/)
    await tool('send_to_planner', { id: DEBRIEF, marks: false })
    expect((deps.toPlanner.mock.calls[1] as unknown as [unknown[]])[0]).toHaveLength(1)
    expect((await tool('send_to_studio', { id: DEBRIEF, at: 'playhead' })).value).toEqual({ created: 3, project: 'Ops', fps: 25, from: 250 })
    expect(deps.toStudio.mock.calls[0][1]).toBe('playhead')
  })
})
