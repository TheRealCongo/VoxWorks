/**
 * An AI app asks VoxWorks to send a transcript to RoadWorks or ClipWorks while that app is closed: the tool answers at
 * once with a plain error that says so (the real src/main/suite.ts against a connection file left behind, a missing
 * one and a port nobody listens on), and nothing is started.
 */
import { createServer } from 'http'
import type { AddressInfo } from 'net'
import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentServer, type AgentDeps } from '../../src/main/agent'
import { sendToPlanner, sendToStudio } from '../../src/main/suite'
import type { TranscriptMeta } from '../../src/shared/protocol'

// Never the real %APPDATA%: each test names the connection files with SCRIBE_PLANNER_AGENT and SCRIBE_STUDIO_AGENT.
vi.mock('electron', () => ({ app: { getPath: () => join(tmpdir(), 'scribe-no-appdata') } }))

const FILE = 'Discord_15OCT26_140211.asenc'
const dir = mkdtempSync(join(tmpdir(), 'scribe-suite-closed-'))
const META = {
  path: join(dir, FILE), record_id: 'r', name: 'Squad ops debrief', kind: 'call', source: 'Discord.exe', recorded: '2026-10-15T14:02:11', seconds: 60,
  words: 4, format: 'asenc', pinned: false, shared: false, plugin: null, model: 'small', consent_at: null, locked: false
} as TranscriptMeta

const engine = {
  info: () => ({ kind: 'demo', state: 'ready', pid: 1, hello: null, error: null }),
  on: () => engine,
  call: async (cmd: string): Promise<any> => {
    if (cmd === 'library.list') return { ok: true, result: [META] }
    if (cmd === 'transcript.read') return { ok: true, result: { meta: META, lines: [{ t: 3, speaker: 'call', text: 'The convoy leaves at nine.' }], marks: [{ t: 3, label: 'Leave time' }] } }
    return { ok: false, error: { code: 'unknown_command', message: cmd } }
  }
}

function server(): AgentServer {
  const deps = {
    engine: engine as unknown as AgentDeps['engine'], version: '0.7.0', launch: [join(dir, 'VoxWorks.exe')],
    settings: async () => ({ folder: dir, agentsEdit: true }), toPlanner: sendToPlanner, toStudio: sendToStudio, log: vi.fn(), changed: vi.fn(), marked: vi.fn()
  }
  return new AgentServer(deps, join(dir, 'agent.json'), 0)
}

async function tool(s: AgentServer, name: string, args: Record<string, unknown>): Promise<{ error: boolean; text: string; ms: number }> {
  const t = Date.now()
  const r = (await s.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).body as { result: { isError?: boolean; content: { text: string }[] } }
  return { error: !!r.result.isError, text: r.result.content[0].text, ms: Date.now() - t }
}

/** A port nothing listens on: a server that was open and closed. */
async function closedPort(): Promise<number> {
  const s = createServer()
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
  const port = (s.address() as AddressInfo).port
  await new Promise<void>((r) => s.close(() => r()))
  return port
}

const agentFile = (port: number, token: string): string => {
  const file = join(mkdtempSync(join(tmpdir(), 'scribe-closed-')), 'agent.json')
  writeFileSync(file, JSON.stringify({ port, token, pid: 1, version: '1.0.0' }))
  return file
}

describe('send_to_planner and send_to_studio while the other app is closed', () => {
  afterEach(() => {
    delete process.env.SCRIBE_PLANNER_AGENT
    delete process.env.SCRIBE_STUDIO_AGENT
    delete process.env.BF_MCP_PORT
  })

  it('RoadWorks: no connection file, or one left by a RoadWorks that has closed', async () => {
    const s = server()
    process.env.SCRIBE_PLANNER_AGENT = join(mkdtempSync(join(tmpdir(), 'scribe-none-')), 'agent.json')
    const none = await tool(s, 'send_to_planner', { id: FILE })
    expect(none).toMatchObject({ error: true, text: expect.stringContaining("RoadWorks isn't set up on this PC yet") })
    process.env.SCRIBE_PLANNER_AGENT = agentFile(await closedPort(), 'p'.repeat(43))
    const stale = await tool(s, 'send_to_planner', { id: FILE })
    expect(stale).toMatchObject({ error: true, text: expect.stringContaining("RoadWorks isn't open") })
    expect(Math.max(none.ms, stale.ms)).toBeLessThan(5000)
  })

  it('ClipWorks: no connection file and nothing on its port, or a file left by a ClipWorks that has closed', async () => {
    const s = server()
    process.env.SCRIBE_STUDIO_AGENT = join(mkdtempSync(join(tmpdir(), 'scribe-none-')), 'agent.json')
    process.env.BF_MCP_PORT = String(await closedPort())
    const none = await tool(s, 'send_to_studio', { id: FILE })
    expect(none).toMatchObject({ error: true, text: expect.stringContaining("ClipWorks isn't open") })
    process.env.SCRIBE_STUDIO_AGENT = agentFile(await closedPort(), 's'.repeat(43))
    const stale = await tool(s, 'send_to_studio', { id: FILE, at: 'playhead' })
    expect(stale).toMatchObject({ error: true, text: expect.stringContaining("ClipWorks isn't open") })
    expect(Math.max(none.ms, stale.ms)).toBeLessThan(5000)
  })
})
