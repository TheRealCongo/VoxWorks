/**
 * VoxWorks' MCP connector, as RoadWorks', for VoxWorks without BaseWorks' Works Connector. AI apps
 * start it from the setup Settings › AI agents gives to copy:
 *   <VoxWorks.exe> <resources>\mcp\voxworks-mcp.cjs   with ELECTRON_RUN_AS_NODE=1
 * so it runs on VoxWorks' own program, with no Node install, cmd or npx. It relays newline-delimited JSON-RPC from stdin
 * to the server VoxWorks runs while "Let AI agents use VoxWorks" is on (src/main/agent.ts), with the token from agent.json,
 * and writes the answers to stdout. stdout carries only the protocol; its own lines go to stderr.
 *
 * VoxWorks writes agent.json (and agent-tools.json, its tool list) when the switch goes on and removes them when the
 * switch goes off, so:
 * - no agent.json: the switch is off; every request is answered with an error that says where to turn it on.
 * - VoxWorks answers /health: everything is relayed.
 * - agent.json but nothing answers /health: VoxWorks is closed. An AI app starting a session doesn't open it: the
 *   connector answers initialize and ping itself, takes notifications, and answers tools/list from agent-tools.json.
 *   Only a request it can't answer (tools/call, or tools/list before VoxWorks has written its tools) starts VoxWorks (no
 *   console window), waits up to 30 s for its server, and is relayed.
 *
 * Environment (in that setup):
 *   WORKS_SCRIBE_AGENT_FILE  <userData>\agent.json: { port, token, pid, version, launch }
 *   WORKS_SCRIBE_LAUNCH      JSON array: the command that starts VoxWorks (else agent.json's launch)
 */
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import { dirname, join } from 'node:path'
import { INSTRUCTIONS, PROTOCOL_VERSIONS, TOOLS_FILE } from '../shared/mcp'

interface Endpoint {
  port: number
  token: string
  version?: unknown
  launch?: unknown
}

type Message = { id?: unknown; method?: unknown; params?: { protocolVersion?: unknown } }

const WAIT_MS = 30_000
const SWITCHED_OFF = "VoxWorks isn't letting AI agents in. Turn on Settings › AI agents › Let AI agents use VoxWorks, then try again."

const log = (text: string): void => void process.stderr.write(`[voxworks-mcp] ${text}\n`)
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const send = (msg: unknown): void => void process.stdout.write(JSON.stringify(msg) + '\n')

/** agent.json, or null when it isn't there (or can't be read). */
function endpoint(): Endpoint | null {
  const file = process.env.WORKS_SCRIBE_AGENT_FILE
  if (!file) throw new Error('This connection is missing WORKS_SCRIBE_AGENT_FILE. Copy the setup again from VoxWorks: Settings › AI agents.')
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'))
    return typeof j?.port === 'number' && typeof j.token === 'string' ? j : null
  } catch {
    return null
  }
}

function request(port: number, path: string, method: string, headers: Record<string, string>, body?: string, timeoutMs = 130_000): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path, method, timeout: timeoutMs, headers: { ...headers, ...(body ? { 'Content-Length': String(Buffer.byteLength(body)) } : {}) } },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }))
      }
    )
    req.on('timeout', () => req.destroy(new Error('VoxWorks took too long to answer.')))
    req.on('error', reject)
    req.end(body)
  })
}

async function alive(e: Endpoint): Promise<boolean> {
  try {
    const r = await request(e.port, '/health', 'GET', {}, undefined, 2000)
    return r.status === 200 && JSON.parse(r.text)?.app === 'voxworks'
  } catch {
    return false
  }
}

function command(v: unknown): string[] | null {
  try {
    const c = typeof v === 'string' ? JSON.parse(v) : v
    return Array.isArray(c) && c.length && c.every((x) => typeof x === 'string' && x) ? c : null
  } catch {
    return null
  }
}

/** Starts VoxWorks and waits for its server. */
async function start(e: Endpoint): Promise<Endpoint> {
  const launch = command(process.env.WORKS_SCRIBE_LAUNCH) ?? command(e.launch)
  if (!launch) throw new Error("VoxWorks isn't running. Open it, then try again.")
  log(`starting ${launch[0]}`)
  const env = { ...process.env }
  // Else VoxWorks' program would run as Node, as this connector does.
  delete env.ELECTRON_RUN_AS_NODE
  let failed = ''
  const child = spawn(launch[0], launch.slice(1), { detached: true, stdio: 'ignore', windowsHide: true, env })
  child.on('error', (err) => (failed = err.message))
  child.unref()
  for (const until = Date.now() + WAIT_MS; Date.now() < until; ) {
    await sleep(400)
    if (failed) throw new Error(`VoxWorks couldn't start: ${failed}`)
    const now = endpoint()
    // VoxWorks started with the switch off, and removed the file.
    if (!now) throw new Error(SWITCHED_OFF)
    if (await alive(now)) return now
  }
  throw new Error("VoxWorks didn't start within 30 seconds. Open it, then try again.")
}

/** agent-tools.json: the tool list VoxWorks wrote beside agent.json, or null before it has. */
function cachedTools(): { version?: unknown; tools: unknown[] } | null {
  try {
    const j = JSON.parse(readFileSync(join(dirname(process.env.WORKS_SCRIBE_AGENT_FILE ?? ''), TOOLS_FILE), 'utf8'))
    return Array.isArray(j?.tools) ? j : null
  } catch {
    return null
  }
}

/**
 * The answer to a message while VoxWorks is closed, without opening it: null for a notification (nothing to answer),
 * undefined when only VoxWorks can answer.
 */
function answerClosed(msg: unknown, e: Endpoint): Record<string, unknown> | null | undefined {
  if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) return undefined
  const m = msg as Message
  if (!('id' in m)) return null
  const ok = (result: unknown): Record<string, unknown> => ({ jsonrpc: '2.0', id: m.id, result })
  switch (m.method) {
    case 'initialize': {
      const asked = m.params?.protocolVersion
      const version = cachedTools()?.version ?? e.version
      return ok({
        protocolVersion: typeof asked === 'string' && PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'voxworks', title: 'VoxWorks', version: typeof version === 'string' ? version : '' },
        instructions: INSTRUCTIONS
      })
    }
    case 'ping':
      return ok({})
    case 'tools/list': {
      const cached = cachedTools()
      return cached ? ok({ tools: cached.tools }) : undefined
    }
    default:
      return undefined
  }
}

async function relay(line: string): Promise<void> {
  let msg: unknown
  try {
    msg = JSON.parse(line)
  } catch {
    return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
  }
  // Notifications (no id) and batches get no error answer.
  const id = typeof msg === 'object' && msg !== null && !Array.isArray(msg) && 'id' in msg ? (msg as { id: unknown }).id : undefined
  try {
    let e = endpoint()
    if (!e) throw new Error(SWITCHED_OFF)
    if (!(await alive(e))) {
      // VoxWorks is closed: answer what can be answered here, and open VoxWorks only when the AI uses it.
      const local = answerClosed(msg, e)
      if (local !== undefined) return local ? send(local) : undefined
      e = await start(e)
    }
    const r = await request(e.port, '/mcp', 'POST', { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${e.token}` }, line)
    if (r.status === 202) return
    if (r.status === 401) throw new Error('VoxWorks refused the connection. Try again; if it keeps happening, restart VoxWorks.')
    if (r.status !== 200) throw new Error(`VoxWorks answered ${r.status}.`)
    if (r.text.trim()) process.stdout.write(r.text.trim() + '\n')
  } catch (err) {
    const message = (err as Error).message || String(err)
    log(message)
    if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32000, message } })
  }
}

let buf = ''
let chain: Promise<void> = Promise.resolve()
const take = (line: string): void => {
  if (line.trim()) chain = chain.then(() => relay(line.trim()))
}
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk: string) => {
  buf += chunk
  for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
    take(buf.slice(0, i))
    buf = buf.slice(i + 1)
  }
})
// The AI app closed: answer what is left, then exit once stdout is written.
process.stdin.on('end', () => {
  take(buf)
  void chain.then(() => process.stdout.write('', () => process.exit(0)))
})
