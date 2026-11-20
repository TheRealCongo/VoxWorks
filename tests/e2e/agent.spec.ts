/**
 * The server for AI agents (Settings › General › AI agents), with the demo engine and a transcripts folder of its own:
 * off until switched on, then the token from agent.json, read tools, edits refused until "Agents can edit", a mark on
 * a live recording, and nothing listening once it is off again. Then the setup to copy, and the connector run from it,
 * with VoxWorks open, switched off, and closed. Last, with BaseWorks’ file: the setup runs Works Connector, and
 * Settings shows the AI apps BaseWorks connected, read again each time it opens, and opens BaseWorks.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { spawn } from 'child_process'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import http from 'http'
import { join } from 'path'
import { VERSION, close, goPage, launch, ready, tmpDir } from './helpers'

let app: ElectronApplication | null = null
let page: Page

test.afterEach(async () => {
  if (app) await close(app)
  app = null
})

function post(port: number, body: unknown, token?: string): Promise<{ status: number; json: any }> {
  const data = Buffer.from(JSON.stringify(body))
  const headers: Record<string, string | number> = { 'Content-Type': 'application/json', 'Content-Length': data.length }
  if (token) headers.Authorization = `Bearer ${token}`
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers }, (res) => {
      let text = ''
      res.on('data', (c) => (text += c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, json: text ? JSON.parse(text) : null }))
    })
    req.on('error', reject)
    req.end(data)
  })
}

let rpcId = 0
const rpc = (method: string, params?: unknown): unknown => ({ jsonrpc: '2.0', id: ++rpcId, method, params })

test('AI agents: off by default; switched on, they read with the token and edit only when allowed; switched off, nothing listens', async () => {
  const userData = tmpDir('scribe-e2e-')
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ folder: tmpDir('scribe-agent-folder-') }))
  ;({ app, page } = await launch(userData))
  await ready(page)
  const file = join(userData, 'agent.json')
  expect(existsSync(file)).toBe(false)

  await page.click('[aria-label="Settings"]')
  await expect(page.locator('#set-agents')).toHaveAttribute('aria-checked', 'false')
  await expect(page.locator('#set-agents-edit')).toBeDisabled()
  await expect(page.locator('#agents-url')).toHaveCount(0)
  // Run from source, without BaseWorks: only the setup to copy, greyed out while agents are off.
  await expect(page.locator('#agents-suite-hint')).toHaveText(
    'Install VoxWorks through BaseWorks to connect AI apps in one click, or copy the setup below into your AI app.'
  )
  await expect(page.locator('#agents-suite-open')).toHaveCount(0)
  await expect(page.locator('#agent-apps')).toHaveClass(/\boff\b/)
  await expect(page.locator('#agents-copy')).toBeDisabled()
  await page.click('#set-agents')
  await expect(page.locator('#agents-url')).toHaveText(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
  const agent = JSON.parse(readFileSync(file, 'utf8'))
  expect(agent).toMatchObject({ port: expect.any(Number), token: expect.stringMatching(/^[0-9a-f]{64}$/), version: VERSION })
  expect(JSON.parse(readFileSync(join(userData, 'agent-tools.json'), 'utf8'))).toMatchObject({ version: VERSION, tools: expect.any(Array) })
  await expect(page.locator('#agents-url')).toHaveText(`http://127.0.0.1:${agent.port}/mcp`)
  await expect(page.locator('#agents-copy')).toBeEnabled()
  await expect(page.locator('#set-agents-edit')).toBeEnabled()

  // Switched on, it stays on after a restart, with the same address and token.
  await close(app)
  ;({ app, page } = await launch(userData))
  await ready(page)
  expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ port: agent.port, token: agent.token })
  expect(JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8'))).toMatchObject({ agents: true, agentsEdit: false })

  expect((await post(agent.port, rpc('tools/list'))).status).toBe(401)
  expect((await post(agent.port, rpc('tools/list'), 'f'.repeat(64))).status).toBe(401)
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<{ error: boolean; text: string }> => {
    const r = await post(agent.port, rpc('tools/call', { name, arguments: args }), agent.token)
    expect(r.status).toBe(200)
    return { error: !!r.json.result.isError, text: r.json.result.content[0].text }
  }
  const tools = (await post(agent.port, rpc('tools/list'), agent.token)).json.result.tools.map((t: { name: string }) => t.name)
  expect(tools).toEqual(expect.arrayContaining(['list_transcripts', 'search_transcripts', 'read_transcript', 'live_transcript', 'get_status', 'rename_transcript']))
  expect(tools.filter((n: string) => /start|stop|token|plugin|setting/.test(n))).toEqual([])

  const listed = JSON.parse((await call('list_transcripts', { text: 'debrief' })).text)
  expect(listed.total).toBe(1)
  const debrief = listed.transcripts[0]
  expect(debrief).toMatchObject({ name: 'Squad ops debrief', collection: 'calls', encrypted: true, locked: false, pinned: true })
  const read = JSON.parse((await call('read_transcript', { id: debrief.id })).text)
  expect(read.lines[0]).toEqual({ time: '00:12:58', speaker: 'Call', text: 'Right, last two things on the list and then we can wrap.' })
  expect(read.marks).toHaveLength(3)
  const strategy = JSON.parse((await call('list_transcripts', { text: 'strategy' })).text).transcripts[0]
  expect(strategy.locked).toBe(true)
  expect(await call('read_transcript', { id: strategy.id })).toEqual({ error: true, text: expect.stringMatching(/^Locked: .*unlock it in VoxWorks/) })
  const found = JSON.parse((await call('search_transcripts', { query: 'hangar' })).text)
  expect(found.matches.map((m: { name: string }) => m.name)).toContain('Squad ops debrief')

  const refused = await call('rename_transcript', { id: debrief.id, name: 'Renamed by an agent' })
  expect(refused.error).toBe(true)
  expect(refused.text).toContain('"Agents can edit" is off')
  await page.click('[aria-label="Settings"]')
  await page.click('#set-agents-edit')
  await expect(page.locator('#set-agents-edit')).toHaveAttribute('aria-checked', 'true')
  expect((await call('rename_transcript', { id: debrief.id, name: 'Renamed by an agent' })).error).toBe(false)
  await page.keyboard.press('Escape')
  await goPage(page, 'library')
  await expect(page.locator('.grid tbody tr', { hasText: 'Renamed by an agent' })).toHaveCount(1)

  // A voice note: the agent follows it and marks it; the window shows the mark.
  expect(JSON.parse((await call('live_transcript')).text)).toMatchObject({ recording: false })
  await goPage(page, 'capture')
  await page.locator('.chip-pair').getByText('Notes').click()
  await page.click('#rec-btn')
  await expect(page.locator('#live-lines .line:not(.pending)').first()).toBeVisible({ timeout: 15_000 })
  const live = JSON.parse((await call('live_transcript')).text)
  expect(live).toMatchObject({ recording: true, state: 'recording', name: expect.stringMatching(/^VoiceNote_/) })
  expect(live.lines.length).toBeGreaterThan(0)
  expect(JSON.parse((await call('add_mark', { label: 'Agent mark' })).text)).toMatchObject({ label: 'Agent mark' })
  await expect(page.locator('.toast')).toContainText('An AI agent marked')
  await page.click('#rec-btn')
  await expect(page.locator('.toast')).toContainText(/Saved VoiceNote_/, { timeout: 15_000 })

  // VoxWorks' log shows what agents did, by tool name.
  await goPage(page, 'plugins')
  await expect(page.locator('.log')).toContainText('[agent] list_transcripts')
  await expect(page.locator('.log')).toContainText('[agent] rename_transcript refused: "Agents can edit" is off')
  await expect(page.locator('.log')).not.toContainText('Renamed by an agent')

  await page.click('[aria-label="Settings"]')
  await page.click('#set-agents')
  await expect(page.locator('#agents-url')).toHaveCount(0)
  await expect(page.locator('#set-agents-edit')).toBeDisabled()
  expect(existsSync(file)).toBe(false)
  expect(existsSync(join(userData, 'agent-tools.json'))).toBe(false)
  await expect(post(agent.port, rpc('ping'), agent.token)).rejects.toMatchObject({ code: 'ECONNREFUSED' })
})

type Entry = { command: string; args: string[]; env: Record<string, string> }

/** Runs the connector from an AI app's config entry, as the app would: one request per line, the answers back. */
async function viaConnector(entry: Entry, messages: unknown[], launch = [process.execPath, '-e', '']): Promise<any[]> {
  // It never starts a real VoxWorks here (that would use this PC's settings): its launch command is a stand-in.
  const env = { ...process.env, ...entry.env, WORKS_SCRIBE_LAUNCH: JSON.stringify(launch) }
  const child = spawn(entry.command, entry.args, { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  const guard = setTimeout(() => child.kill(), 40_000)
  let out = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (c: string) => (out += c))
  const exited = new Promise((r) => child.on('exit', r))
  for (const m of messages) child.stdin.write(JSON.stringify(m) + '\n')
  child.stdin.end()
  await exited
  clearTimeout(guard)
  return out.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
}

test('The setup: AI apps given it run the connector on VoxWorks’ own program, which reaches VoxWorks with its token', async () => {
  const userData = tmpDir('scribe-e2e-')
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ folder: tmpDir('scribe-agent-folder-'), agents: true }))
  ;({ app, page } = await launch(userData))
  await ready(page)
  await page.click('[aria-label="Settings"]')
  await expect(page.locator('#agents-url')).toHaveText(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
  await expect(page.locator('#agent-apps')).not.toHaveClass(/\boff\b/)

  // The setup's entry, as an AI app would hold it.
  await expect(page.locator('#agents-setup')).toContainText('"voxworks"')
  const exe = await app.evaluate(() => process.execPath)
  const entry = JSON.parse((await page.locator('#agents-setup').textContent()) ?? '').mcpServers['voxworks'] as Entry
  expect(entry).toEqual({
    command: exe,
    args: [join(__dirname, '../../resources/mcp/voxworks-mcp.cjs')],
    env: { ELECTRON_RUN_AS_NODE: '1', WORKS_SCRIBE_AGENT_FILE: join(userData, 'agent.json'), WORKS_SCRIBE_LAUNCH: JSON.stringify([exe, join(__dirname, '../..')]) }
  })
  expect(JSON.parse(readFileSync(join(userData, 'agent.json'), 'utf8')).launch).toEqual([exe, join(__dirname, '../..')])

  // The connector from that entry reaches this VoxWorks with the token, as Claude Code would.
  const answers = await viaConnector(entry, [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_transcripts', arguments: { text: 'debrief' } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/list' }
  ])
  expect(answers.map((a) => a.id)).toEqual([1, 2, 3])
  expect(answers[0].result.serverInfo).toMatchObject({ name: 'voxworks' })
  expect(JSON.parse(answers[1].result.content[0].text).transcripts[0].name).toBe('Squad ops debrief')
  const liveTools = answers[2].result.tools
  expect(liveTools.map((t: { name: string }) => t.name)).toContain('read_transcript')

  // The same setup as TOML, for Codex, on the clipboard.
  await page.getByRole('button', { name: 'TOML (Codex)' }).click()
  await expect(page.locator('#agents-setup')).toContainText('[mcp_servers.voxworks]')
  await page.click('#agents-copy')
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toContain('[mcp_servers.voxworks]')

  // Switched off: greyed out, and the connector says where to switch agents back on.
  await page.click('#set-agents')
  await expect(page.locator('#agent-apps')).toHaveClass(/\boff\b/)
  await expect(page.locator('#agents-copy')).toBeDisabled()
  const off = await viaConnector(entry, [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }])
  expect(off).toHaveLength(1)
  expect(off[0].error.message).toContain('Turn on Settings › AI agents › Let AI agents use VoxWorks')

  // Switched on again, then VoxWorks closed: an AI app starting a session doesn't open it. The connector answers
  // initialize, ping and tools/list itself (the tools as VoxWorks listed them); only a tool call would start VoxWorks.
  await page.click('#set-agents')
  await expect(page.locator('#agents-url')).toHaveText(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
  await close(app!)
  app = null
  expect(existsSync(join(userData, 'agent.json'))).toBe(true)
  const marker = join(tmpDir('scribe-launch-'), 'started')
  const closed = await viaConnector(
    entry,
    [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'ping' },
      { jsonrpc: '2.0', id: 3, method: 'tools/list' }
    ],
    [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, '')`]
  )
  expect(closed.map((a) => a.id)).toEqual([1, 2, 3])
  expect(closed[0].result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'voxworks', version: VERSION } })
  expect(closed[1].result).toEqual({})
  expect(closed[2].result.tools).toEqual(liveTools)
  expect(existsSync(marker)).toBe(false)
})

test('BaseWorks: the setup runs Works Connector, and Settings shows the AI apps BaseWorks connected and opens it', async () => {
  // BaseWorks' file and stand-ins for its programs: only their paths are read. The stand-in for BaseWorks.exe
  // isn't a program, so opening it fails and nothing starts.
  const suite = tmpDir('scribe-suite-')
  const connector = join(suite, 'WorksConnector.exe')
  writeFileSync(connector, '')
  const suiteExe = join(suite, 'BaseWorks.exe')
  writeFileSync(suiteExe, 'not a program')
  const launcherFile = join(suite, 'VoxWorks.settings.json')
  const suiteFile = (fields: Record<string, unknown>): void => writeFileSync(launcherFile, JSON.stringify({ ManagedBy: 'BaseWorks', ConnectorPath: connector, ...fields }))
  // A file with ConnectorPath only, without SuitePath.
  suiteFile({})
  const userData = tmpDir('scribe-e2e-')
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ folder: tmpDir('scribe-agent-folder-'), agents: true }))
  ;({ app, page } = await launch(userData, { SCRIBE_LAUNCHER_SETTINGS: launcherFile }))
  await ready(page)

  await page.click('[aria-label="Settings"]')
  await expect(page.locator('#agents-suite-hint')).toHaveText('Update BaseWorks to connect AI apps from its AI apps page.')
  await expect(page.locator('#agents-suite-open')).toHaveCount(0)
  // The setup runs Works Connector, with nothing of VoxWorks' in its environment.
  const exe = await app.evaluate(() => process.execPath)
  const tools = join(__dirname, '../../resources/mcp/agent-tools.default.json')
  const args = ['--app', 'voxworks', '--agent-file', join(userData, 'agent.json'), '--default-tools', tools, '--needs-ai-switch', '--launch', exe, join(__dirname, '../..')]
  await expect(page.locator('#agents-setup')).toContainText('"voxworks"')
  expect(JSON.parse((await page.locator('#agents-setup').textContent()) ?? '')).toEqual({ mcpServers: { 'voxworks': { command: connector, args } } })
  expect(JSON.parse(readFileSync(tools, 'utf8'))).toMatchObject({ version: VERSION, name: 'voxworks', tools: expect.any(Array) })
  await page.getByRole('button', { name: 'TOML (Codex)' }).click()
  await expect(page.locator('#agents-setup')).toContainText(`command = ${JSON.stringify(connector)}`)
  await expect(page.locator('#agents-setup')).toContainText('startup_timeout_sec = 30')
  await expect(page.locator('#agents-setup')).not.toContainText('ELECTRON_RUN_AS_NODE')

  // BaseWorks rewrites the file while VoxWorks runs: Settings reads it again each time it opens.
  suiteFile({ SuitePath: suiteExe, AiApps: ['Claude Code', 'Hermes'] })
  await page.keyboard.press('Escape')
  await page.click('[aria-label="Settings"]')
  await expect(page.locator('#agents-suite-hint')).toHaveText('AI apps reach VoxWorks through BaseWorks, which connects them to all your Works apps at once.')
  await expect(page.locator('#agents-suite-status')).toHaveText('Connected to Claude Code and Hermes.')
  await expect(page.getByText('As BaseWorks last saw it.')).toBeVisible()
  await page.click('#agents-suite-open')
  await expect(page.locator('.toast')).toContainText("Couldn't open BaseWorks: ")

  suiteFile({ SuitePath: suiteExe, AiApps: [] })
  await page.keyboard.press('Escape')
  await page.click('[aria-label="Settings"]')
  await expect(page.locator('#agents-suite-status')).toHaveText('Not connected to an AI app yet.')
  // The button opens BaseWorks whether or not agents are switched on here.
  await page.click('#set-agents')
  await expect(page.locator('#agent-apps')).toHaveClass(/\boff\b/)
  await expect(page.locator('#agents-suite-open')).toBeEnabled()
})
