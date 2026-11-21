/**
 * Send to RoadWorks and Send to ClipWorks, against stand-ins for their MCP servers: RoadWorks' on a port named in its
 * agent.json with a bearer token; ClipWorks' the same way, or on BF_MCP_PORT with no token when ClipWorks has no agent.json
 * The transcript is the demo engine's "Squad ops debrief".
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { writeFileSync } from 'fs'
import { createServer, type IncomingHttpHeaders, type Server } from 'http'
import type { AddressInfo } from 'net'
import { join } from 'path'
import { close, goPage, launch, ready, tmpDir } from './helpers'

interface Call {
  headers: IncomingHttpHeaders
  name: string
  args: any
}

/** An MCP server that answers tools/call from `tools` (a tool returns its result, or throws for isError). */
async function fakeMcp(tools: Record<string, (args: any) => unknown>): Promise<{ server: Server; port: number; calls: Call[] }> {
  const calls: Call[] = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const m = JSON.parse(body)
      calls.push({ headers: req.headers, name: m.params?.name, args: m.params?.arguments })
      let result: unknown
      try {
        result = { content: [{ type: 'text', text: JSON.stringify(tools[m.params?.name]?.(m.params?.arguments)) }] }
      } catch (e) {
        result = { content: [{ type: 'text', text: (e as Error).message }], isError: true }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { server, port: (server.address() as AddressInfo).port, calls }
}

let app: ElectronApplication | null = null
let page: Page
const servers: Server[] = []

test.afterEach(async () => {
  if (app) await close(app)
  app = null
  for (const s of servers.splice(0)) s.close()
})

async function openDebrief(env: Record<string, string>): Promise<void> {
  ;({ app, page } = await launch(undefined, env))
  await ready(page)
  await goPage(page, 'library')
  await page.locator('.grid tbody tr', { hasText: 'Squad ops debrief' }).dblclick()
  await expect(page.locator('#review-lines')).toBeVisible()
}

function plannerAgent(port: number): string {
  const file = join(tmpDir('scribe-roadworks-'), 'agent.json')
  writeFileSync(file, JSON.stringify({ port, token: 't'.repeat(43), pid: process.pid, version: '5.0.0', launch: [] }))
  return file
}

test('sends a transcript to RoadWorks as a note card and a checklist of its marks', async () => {
  const planner = await fakeMcp({ add_nodes: (a) => ({ created: a.nodes.map((_: unknown, i: number) => ({ id: `n${i}` })) }) })
  servers.push(planner.server)
  await openDebrief({ SCRIBE_PLANNER_AGENT: plannerAgent(planner.port) })
  await page.click('#send-planner')
  const dialog = page.getByRole('dialog', { name: 'Send to RoadWorks' })
  await expect(dialog).toContainText('its 3 marks as a checklist')
  await expect(dialog).toContainText('saves it as plain text')
  await page.click('#send-go')
  await expect(dialog).toBeHidden()
  await expect(page.locator('.toast')).toContainText('Added 2 cards to the board open in RoadWorks.')
  const [call] = planner.calls
  expect(call.name).toBe('add_nodes')
  expect(call.headers.authorization).toBe(`Bearer ${'t'.repeat(43)}`)
  expect(call.headers['x-works-client']).toBe('VoxWorks')
  expect(call.headers.origin).toBeUndefined()
  const [note, todo] = call.args.nodes
  expect(note.type).toBe('note')
  expect(note.text).toMatch(/^## Squad ops debrief\nCall · Discord\.exe · /)
  expect(note.text).toContain('**12:58 Call:** ')
  expect(todo).toEqual({ type: 'todo', ref: 'marks', text: expect.stringContaining('03:12 Briefing moves to Friday 1900 (Squad ops debrief)') })
  expect(todo.text.split('\n')).toHaveLength(3)
})

test("says why RoadWorks didn't take it, and keeps the window open", async () => {
  const planner = await fakeMcp({
    add_nodes: () => {
      throw new Error('The user has turned off agent editing in RoadWorks (Settings → Agents). Read-only tools still work.')
    }
  })
  servers.push(planner.server)
  await openDebrief({ SCRIBE_PLANNER_AGENT: plannerAgent(planner.port) })
  await page.click('#send-planner')
  await page.click('#send-marks')
  await page.click('#send-go')
  await expect(page.locator('#send-error')).toContainText('RoadWorks: The user has turned off agent editing')
  expect(planner.calls[0].args.nodes).toHaveLength(1)
  await page.keyboard.press('Escape')
  await expect(page.locator('#send')).toHaveCount(0)
})

test("RoadWorks that isn't set up or isn't open", async () => {
  await openDebrief({ SCRIBE_PLANNER_AGENT: join(tmpDir('scribe-none-'), 'agent.json') })
  await page.click('#send-planner')
  await page.click('#send-go')
  await expect(page.locator('#send-error')).toContainText("RoadWorks isn't set up on this PC yet")
  await close(app!)
  // A connection file left by a RoadWorks that has closed.
  const gone = await fakeMcp({})
  gone.server.close()
  await openDebrief({ SCRIBE_PLANNER_AGENT: plannerAgent(gone.port) })
  await page.click('#send-planner')
  await page.click('#send-go')
  await expect(page.locator('#send-error')).toContainText("RoadWorks isn't open")
})

test('sends a transcript to ClipWorks as subtitles from the playhead, with the token in its agent.json', async () => {
  const studio = await fakeMcp({ project_overview: () => ({ name: 'Ops montage', fps: 25, playhead: 250 }), add_subtitles: (a) => ({ created: a.captions.length }) })
  servers.push(studio.server)
  const studioAgent = join(tmpDir('scribe-studio-'), 'agent.json')
  writeFileSync(studioAgent, JSON.stringify({ port: studio.port, token: 's'.repeat(43), pid: process.pid, version: '1.0.0' }))
  await openDebrief({ SCRIBE_STUDIO_AGENT: studioAgent })
  await page.click('#send-studio')
  const dialog = page.getByRole('dialog', { name: 'Send to ClipWorks' })
  await expect(dialog).toContainText('as 11 subtitles')
  await dialog.locator('[data-at="playhead"]').click()
  await page.click('#send-go')
  await expect(page.locator('.toast')).toContainText('Added 11 subtitles to “Ops montage” in ClipWorks, from frame 250.')
  expect(studio.calls.map((c) => c.name)).toEqual(['project_overview', 'add_subtitles'])
  expect(studio.calls.map((c) => c.headers.authorization)).toEqual([`Bearer ${'s'.repeat(43)}`, `Bearer ${'s'.repeat(43)}`])
  const caps = studio.calls[1].args.captions as { start: number; end: number; text: string }[]
  expect(caps).toHaveLength(11)
  // The debrief's first line is 12:58 into the recording: 778 s at 25 fps, after frame 250.
  expect(caps[0]).toMatchObject({ start: 250 + 778 * 25 })
  for (let i = 0; i < caps.length; i++) {
    expect(caps[i].end).toBeGreaterThan(caps[i].start)
    if (i) expect(caps[i].start).toBeGreaterThanOrEqual(caps[i - 1].end)
  }
})

test("ClipWorks that isn't open, or has no project (no agent.json)", async () => {
  const studio = await fakeMcp({ project_overview: () => ({}) })
  servers.push(studio.server)
  await openDebrief({ BF_MCP_PORT: String(studio.port) })
  await page.click('#send-studio')
  await page.click('#send-go')
  await expect(page.locator('#send-error')).toContainText('ClipWorks has no project open')
  expect(studio.calls[0].headers.authorization).toBeUndefined()
  studio.server.close()
  await page.click('#send-go')
  await expect(page.locator('#send-error')).toContainText("ClipWorks isn't open")
})
