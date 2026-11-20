/**
 * The MCP connector AI apps run (src/agent-shim/voxworks-mcp.ts), built as it ships and run with Node, against a
 * stand-in for VoxWorks' server: it relays with the token, answers with the switch's name while agents are off, and
 * while VoxWorks is closed answers a session's start itself (tools/list from agent-tools.json), starting VoxWorks (here a
 * script that writes agent.json) only for what needs it.
 */
import { spawn, type ChildProcess } from 'child_process'
import { build } from 'esbuild'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

let shim = ''
const children: ChildProcess[] = []
const servers: Server[] = []

beforeAll(async () => {
  shim = join(mkdtempSync(join(tmpdir(), 'scribe-shim-')), 'voxworks-mcp.cjs')
  await build({ entryPoints: [join(__dirname, '../../src/agent-shim/voxworks-mcp.ts')], bundle: true, platform: 'node', format: 'cjs', target: 'node22', outfile: shim, logLevel: 'warning' })
})

afterEach(() => {
  for (const c of children.splice(0)) if (c.exitCode === null) c.kill()
  for (const s of servers.splice(0)) s.close()
})

/** VoxWorks' server: /health without a token, /mcp with it; notifications get 202. */
async function scribe(token: string): Promise<{ port: number; seen: { auth: string | undefined; method: string }[] }> {
  const seen: { auth: string | undefined; method: string }[] = []
  const server = createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ ok: true, app: 'voxworks', version: '0.6.0' }))
    }
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const m = JSON.parse(body)
      seen.push({ auth: req.headers.authorization, method: m.method })
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' })
        return res.end('{"error":"missing or wrong token"}')
      }
      if (!('id' in m)) {
        res.writeHead(202)
        return res.end()
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { method: m.method } }))
    })
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { port: (server.address() as AddressInfo).port, seen }
}

/** A port nothing listens on any more. */
async function deadPort(): Promise<number> {
  const s = createServer()
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
  const port = (s.address() as AddressInfo).port
  await new Promise<void>((r) => s.close(() => r()))
  return port
}

/** Runs the connector as an AI app does: JSON-RPC lines in, answers out. */
function connector(env: Record<string, string>) {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('WORKS_SCRIBE_')))
  const child = spawn(process.execPath, [shim], { env: { ...inherited, ELECTRON_RUN_AS_NODE: '1', ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  children.push(child)
  const lines: string[] = []
  const waiting: ((l: string) => void)[] = []
  let buf = ''
  child.stdout!.setEncoding('utf8')
  child.stdout!.on('data', (c: string) => {
    buf += c
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      const w = waiting.shift()
      if (w) w(line)
      else lines.push(line)
    }
  })
  child.stderr!.resume()
  return {
    send: (m: unknown): void => void child.stdin!.write((typeof m === 'string' ? m : JSON.stringify(m)) + '\n'),
    next: (): Promise<any> =>
      new Promise((resolve, reject) => {
        const l = lines.shift()
        if (l !== undefined) return resolve(JSON.parse(l))
        const t = setTimeout(() => reject(new Error('no answer')), 15_000)
        waiting.push((x) => {
          clearTimeout(t)
          resolve(JSON.parse(x))
        })
      }),
    end: (): Promise<number | null> =>
      new Promise((resolve) => {
        child.once('exit', (code) => resolve(code))
        child.stdin!.end()
      })
  }
}

const rpc = (id: number, method: string): unknown => ({ jsonrpc: '2.0', id, method, params: {} })
const SWITCH = 'Turn on Settings › AI agents › Let AI agents use VoxWorks'

describe('voxworks-mcp connector', () => {
  it('relays requests to VoxWorks with the token from agent.json, and says when the token is refused', async () => {
    const token = 'a'.repeat(64)
    const { port, seen } = await scribe(token)
    const file = join(mkdtempSync(join(tmpdir(), 'scribe-shim-')), 'agent.json')
    writeFileSync(file, JSON.stringify({ port, token, pid: 1, version: '0.6.0', launch: [] }))
    const c = connector({ WORKS_SCRIBE_AGENT_FILE: file })
    c.send(rpc(1, 'initialize'))
    expect(await c.next()).toEqual({ jsonrpc: '2.0', id: 1, result: { method: 'initialize' } })
    // A notification gets no answer: the next line is the next request's.
    c.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    c.send(rpc(2, 'tools/list'))
    expect(await c.next()).toMatchObject({ id: 2, result: { method: 'tools/list' } })
    c.send('not json')
    expect(await c.next()).toEqual({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    expect(seen).toEqual([
      { auth: `Bearer ${token}`, method: 'initialize' },
      { auth: `Bearer ${token}`, method: 'notifications/initialized' },
      { auth: `Bearer ${token}`, method: 'tools/list' }
    ])
    // Switched off and on again in VoxWorks: a new token, which the connector doesn't have yet.
    writeFileSync(file, JSON.stringify({ port, token: 'b'.repeat(64), pid: 1, version: '0.6.0', launch: [] }))
    c.send(rpc(3, 'ping'))
    expect((await c.next()).error.message).toMatch(/refused the connection/)
    expect(await c.end()).toBe(0)
  })

  it('answers every request with where to switch agents on while there is no agent.json, and starts nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'scribe-shim-'))
    const marker = join(dir, 'started')
    const c = connector({
      WORKS_SCRIBE_AGENT_FILE: join(dir, 'agent.json'),
      WORKS_SCRIBE_LAUNCH: JSON.stringify([process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, '')`])
    })
    c.send(rpc(1, 'initialize'))
    const r = await c.next()
    expect(r).toMatchObject({ jsonrpc: '2.0', id: 1, error: { code: -32000 } })
    expect(r.error.message).toContain(SWITCH)
    c.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    c.send(rpc(2, 'tools/list'))
    expect(await c.next()).toMatchObject({ id: 2, error: { message: expect.stringContaining(SWITCH) } })
    c.send(rpc(3, 'tools/call'))
    expect(await c.next()).toMatchObject({ id: 3, error: { message: expect.stringContaining(SWITCH) } })
    expect(await c.end()).toBe(0)
    expect(existsSync(marker)).toBe(false)
  })

  it('with no tool list yet, answers initialize itself, and tools/list starts VoxWorks (without ELECTRON_RUN_AS_NODE) and waits for it', { timeout: 30_000 }, async () => {
    const token = 'c'.repeat(64)
    const { port, seen } = await scribe(token)
    const { env, marker } = await closedScribe(port, token)
    const c = connector(env)
    c.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })
    expect(await c.next()).toMatchObject({ id: 1, result: { protocolVersion: '2025-06-18', serverInfo: { name: 'voxworks', version: '0.6.0' } } })
    expect(existsSync(marker)).toBe(false)
    c.send(rpc(2, 'tools/list'))
    expect(await c.next()).toEqual({ jsonrpc: '2.0', id: 2, result: { method: 'tools/list' } })
    expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual({ runAsNode: null })
    expect(seen).toEqual([{ auth: `Bearer ${token}`, method: 'tools/list' }])
    expect(await c.end()).toBe(0)
  })

  it('while VoxWorks is closed, answers initialize, ping and tools/list from agent-tools.json without opening it; tools/call opens it', { timeout: 30_000 }, async () => {
    const token = 'd'.repeat(64)
    const { port, seen } = await scribe(token)
    const tools = [{ name: 'list_transcripts', description: 'x', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, destructiveHint: false } }]
    const { env, marker } = await closedScribe(port, token, { version: '0.6.1', tools })
    const c = connector(env)
    c.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })
    expect(await c.next()).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'voxworks', title: 'VoxWorks', version: '0.6.1' }, instructions: expect.stringContaining('VoxWorks') }
    })
    // A version VoxWorks doesn't speak gets its newest.
    c.send({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } })
    expect((await c.next()).result.protocolVersion).toBe('2025-11-25')
    c.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    c.send(rpc(3, 'ping'))
    expect(await c.next()).toEqual({ jsonrpc: '2.0', id: 3, result: {} })
    c.send(rpc(4, 'tools/list'))
    expect(await c.next()).toEqual({ jsonrpc: '2.0', id: 4, result: { tools } })
    expect(existsSync(marker)).toBe(false)
    expect(seen).toEqual([])
    // The AI uses VoxWorks: now it opens.
    c.send(rpc(5, 'tools/call'))
    expect(await c.next()).toEqual({ jsonrpc: '2.0', id: 5, result: { method: 'tools/call' } })
    expect(existsSync(marker)).toBe(true)
    expect(seen).toEqual([{ auth: `Bearer ${token}`, method: 'tools/call' }])
    expect(await c.end()).toBe(0)
  })
})

/**
 * VoxWorks closed with agents on: agent.json left from its last run (nothing listens on its port), agent-tools.json when
 * a cache is given, and a "VoxWorks" to start, which writes agent.json for the live server and what it was started with.
 */
async function closedScribe(port: number, token: string, cache?: { version: string; tools: unknown[] }): Promise<{ env: Record<string, string>; marker: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'scribe-shim-'))
  const file = join(dir, 'agent.json')
  writeFileSync(file, JSON.stringify({ port: await deadPort(), token, pid: 1, version: '0.6.0', launch: [] }))
  if (cache) writeFileSync(join(dir, 'agent-tools.json'), JSON.stringify(cache))
  const fake = join(dir, 'fake-scribe.cjs')
  const marker = join(dir, 'started.json')
  writeFileSync(
    fake,
    `const fs = require('fs')
fs.writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ runAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null }))
fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify({ port: ${port}, token: ${JSON.stringify(token)}, pid: process.pid, version: '0.6.0', launch: [] }))
`
  )
  return { env: { WORKS_SCRIBE_AGENT_FILE: file, WORKS_SCRIBE_LAUNCH: JSON.stringify([process.execPath, fake]) }, marker }
}
