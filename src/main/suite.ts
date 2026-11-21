/**
 * Sends a transcript to the other Works apps on this PC, through the MCP servers they run for agents:
 * - RoadWorks: http://127.0.0.1:<port>/mcp with the bearer token in %APPDATA%\RoadWorks\agent.json (RoadWorks
 *   writes it while it runs); the add_nodes tool puts cards on the board that is open.
 * - ClipWorks: http://127.0.0.1:<port>/mcp with the bearer token in %APPDATA%\ClipWorks\agent.json. Without that file
 *   it is tried on 47811 (BF_MCP_PORT when ClipWorks was started with another port) with no token. The
 *   add_subtitles tool puts captions on the open timeline, in frames, so project_overview is asked for the frame rate.
 * Both only answer on this PC. Plain Node http, so no browser Origin header is sent (both refuse one).
 */
import { app } from 'electron'
import { promises as fsp } from 'fs'
import http from 'http'
import { join } from 'path'
import { captionFrames, type Caption } from '../shared/suite'

class SuiteError extends Error {}

const TIMEOUT_MS = 60_000

function post(port: number, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any }> {
  const data = Buffer.from(JSON.stringify(body))
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: '/mcp', method: 'POST', timeout: TIMEOUT_MS, headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, Accept: 'application/json', ...headers } },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let json: any = null
          try {
            json = text ? JSON.parse(text) : null
          } catch {
            json = null
          }
          resolve({ status: res.statusCode ?? 0, json })
        })
      }
    )
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    req.end(data)
  })
}

let rpcId = 0

/** One MCP tools/call. Returns the tool's text (JSON when it is), or throws its error message. */
async function callTool(port: number, name: string, args: unknown, headers: Record<string, string>, appName: string): Promise<any> {
  let r: { status: number; json: any }
  try {
    r = await post(port, { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }, headers)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ECONNREFUSED' || code === 'ECONNRESET') throw new SuiteError(`${appName} isn't open. Open it, then send again.`)
    throw new SuiteError(`${appName} didn't answer: ${(e as Error).message}`)
  }
  if (r.status === 401) throw new SuiteError(`${appName} refused the connection. Restart ${appName}, then send again.`)
  if (r.status !== 200 || !r.json) throw new SuiteError(`${appName} answered ${r.status}.`)
  if (r.json.error) throw new SuiteError(`${appName}: ${r.json.error.message ?? 'the request failed.'}`)
  const result = r.json.result ?? {}
  const text = Array.isArray(result.content) ? result.content.filter((c: any) => c?.type === 'text').map((c: any) => String(c.text)).join('\n') : ''
  if (result.isError) throw new SuiteError(`${appName}: ${text || 'the request failed.'}`)
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

// ---------- RoadWorks ----------

function plannerAgentFile(): string {
  return process.env.SCRIBE_PLANNER_AGENT || join(app.getPath('appData'), 'RoadWorks', 'agent.json')
}

export async function sendToPlanner(nodes: { type: string; text: string; ref?: string }[]): Promise<{ added: number }> {
  let agent: { port?: unknown; token?: unknown }
  try {
    agent = JSON.parse(await fsp.readFile(plannerAgentFile(), 'utf8'))
  } catch {
    throw new SuiteError("RoadWorks isn't set up on this PC yet. Open it once, then send again.")
  }
  if (typeof agent.port !== 'number' || typeof agent.token !== 'string') throw new SuiteError("RoadWorks' connection file is damaged. Restart RoadWorks, then send again.")
  const r = await callTool(agent.port, 'add_nodes', { nodes }, { Authorization: `Bearer ${agent.token}`, 'X-Works-Client': 'VoxWorks' }, 'RoadWorks')
  const ids = r && typeof r === 'object' ? (Array.isArray(r.ids) ? r.ids : Array.isArray(r.nodes) ? r.nodes : Array.isArray(r.created) ? r.created : null) : null
  return { added: ids ? ids.length : nodes.length }
}

// ---------- ClipWorks ----------

/** ClipWorks' port and token from its agent.json; without one, 47811 or BF_MCP_PORT and no token. */
async function studio(): Promise<{ port: number; headers: Record<string, string> }> {
  try {
    const a = JSON.parse(await fsp.readFile(process.env.SCRIBE_STUDIO_AGENT || join(app.getPath('appData'), 'ClipWorks', 'agent.json'), 'utf8'))
    if (typeof a?.port === 'number' && typeof a.token === 'string') return { port: a.port, headers: { Authorization: `Bearer ${a.token}` } }
  } catch {
    /* not there */
  }
  const n = Number(process.env.BF_MCP_PORT)
  return { port: Number.isInteger(n) && n > 0 && n < 65536 ? n : 47811, headers: {} }
}

export async function sendToStudio(captions: Caption[], at: 'start' | 'playhead'): Promise<{ created: number; project: string; fps: number; from: number }> {
  if (!captions.length) throw new SuiteError('This transcript has no lines to make subtitles from.')
  const { port, headers } = await studio()
  const overview = await callTool(port, 'project_overview', {}, headers, 'ClipWorks')
  const fps = Number(overview?.fps)
  if (!Number.isFinite(fps) || fps <= 0) throw new SuiteError('ClipWorks has no project open. Open one, then send again.')
  const from = at === 'playhead' ? Math.max(0, Math.round(Number(overview?.playhead) || 0)) : 0
  const r = await callTool(port, 'add_subtitles', { captions: captionFrames(captions, fps, from) }, headers, 'ClipWorks')
  return { created: Number(r?.created) || captions.length, project: typeof overview?.name === 'string' ? overview.name : '', fps, from }
}
