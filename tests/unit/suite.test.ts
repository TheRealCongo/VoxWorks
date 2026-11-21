import { mkdtempSync, writeFileSync } from 'fs'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sendToStudio } from '../../src/main/suite'
import { captionFrames, captionsOf, plannerNodes } from '../../src/shared/suite'
import type { TranscriptMeta } from '../../src/shared/protocol'

const LINES = [
  { t: 9, speaker: 'call', text: 'Hello.' },
  { t: 12, speaker: 'system', text: 'Audio stream hiccup' },
  { t: 20, speaker: 'you', text: 'Hi.' },
  { t: 20.5, speaker: 'Alex', text: 'One two three four five six seven eight nine ten.' }
]

const META: TranscriptMeta = {
  path: 'C:/t/Discord_15OCT26_140211.asenc', record_id: 'r', name: 'Squad ops debrief', kind: 'call', source: 'Discord.exe',
  recorded: '2026-10-15T14:02:11', seconds: 922, words: 20, format: 'asenc', pinned: false, shared: false, plugin: null, model: 'small',
  consent_at: null, locked: false
}

describe('suite', () => {
  it('makes the same captions as the .srt export', () => {
    // engine/tests/test_service.py: "00:00:09,000 --> 00:00:10,500 Hello."
    expect(captionsOf(LINES)).toEqual([
      { start: 9, end: 10.5, text: 'Hello.' },
      { start: 20, end: 20.8, text: 'Hi.' },
      { start: 20.5, end: 24.5, text: 'One two three four five six seven eight nine ten.' }
    ])
  })

  it('turns captions into frames that never overlap', () => {
    const f = captionFrames(captionsOf(LINES), 25, 100)
    expect(f.map((c) => [c.start, c.end])).toEqual([[325, 363], [600, 613], [613, 713]])
    expect(captionFrames([{ start: 1, end: 1, text: 'x' }], 0)).toEqual([{ start: 30, end: 31, text: 'x' }])
  })

  it('makes a note card and a checklist of the marks for RoadWorks', () => {
    const nodes = plannerNodes(META, LINES, [{ t: 192, label: 'Briefing moves to Friday' }])
    expect(nodes[0].type).toBe('note')
    expect(nodes[0].text).toBe(
      '## Squad ops debrief\nCall · Discord.exe · 15 Oct 26 14:02 · 00:15:22\n\n**00:09 Call:** Hello.\n\n*00:12 Audio stream hiccup*\n\n**00:20 You:** Hi.\n\n**00:20 Alex:** One two three four five six seven eight nine ten.\n'
    )
    expect(nodes[1]).toEqual({ type: 'todo', ref: 'marks', text: '03:12 Briefing moves to Friday (Squad ops debrief)' })
    expect(plannerNodes(META, LINES, [{ t: 1, label: 'x' }], false)).toHaveLength(1)
    expect(plannerNodes(META, LINES, [])).toHaveLength(1)
  })
})

// ---------- Send to ClipWorks (src/main/suite.ts), against a stand-in for ClipWorks' MCP server ----------

// Never the real %APPDATA%: each test names ClipWorks' agent.json with SCRIBE_STUDIO_AGENT.
vi.mock('electron', () => ({ app: { getPath: () => join(tmpdir(), 'scribe-no-appdata') } }))

async function fakeStudio(status = 200): Promise<{ port: number; calls: { auth: string | undefined; name: string }[] }> {
  const calls: { auth: string | undefined; name: string }[] = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const m = JSON.parse(body)
      calls.push({ auth: req.headers.authorization, name: m.params?.name })
      if (status !== 200) {
        res.writeHead(status)
        return res.end('{"error":"missing or wrong token"}')
      }
      const out = m.params?.name === 'project_overview' ? { name: 'Ops', fps: 25, playhead: 0 } : { created: m.params?.arguments?.captions?.length }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(out) }] } }))
    })
  })
  studios.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { port: (server.address() as AddressInfo).port, calls }
}

const studios: Server[] = []
const CAPTIONS = captionsOf(LINES)
const agentFile = (port: number, token: string): string => {
  const file = join(mkdtempSync(join(tmpdir(), 'scribe-studio-')), 'agent.json')
  writeFileSync(file, JSON.stringify({ port, token, pid: 1, version: '1.0.0' }))
  return file
}

describe('Send to ClipWorks', () => {
  afterEach(() => {
    delete process.env.SCRIBE_STUDIO_AGENT
    delete process.env.BF_MCP_PORT
    for (const s of studios.splice(0)) s.close()
  })

  it("sends with the port and token in ClipWorks' agent.json", async () => {
    const studio = await fakeStudio()
    process.env.SCRIBE_STUDIO_AGENT = agentFile(studio.port, 's'.repeat(43))
    process.env.BF_MCP_PORT = '1'
    expect(await sendToStudio(CAPTIONS, 'start')).toEqual({ created: 3, project: 'Ops', fps: 25, from: 0 })
    expect(studio.calls).toEqual([
      { auth: `Bearer ${'s'.repeat(43)}`, name: 'project_overview' },
      { auth: `Bearer ${'s'.repeat(43)}`, name: 'add_subtitles' }
    ])
  })

  it('without that file, sends to BF_MCP_PORT with no token', async () => {
    const studio = await fakeStudio()
    process.env.SCRIBE_STUDIO_AGENT = join(mkdtempSync(join(tmpdir(), 'scribe-studio-')), 'agent.json')
    process.env.BF_MCP_PORT = String(studio.port)
    expect((await sendToStudio(CAPTIONS, 'start')).created).toBe(3)
    expect(studio.calls).toEqual([
      { auth: undefined, name: 'project_overview' },
      { auth: undefined, name: 'add_subtitles' }
    ])
  })

  it("says ClipWorks isn't open, or refused the connection, as before", async () => {
    const refused = await fakeStudio(401)
    process.env.SCRIBE_STUDIO_AGENT = agentFile(refused.port, 'x'.repeat(43))
    await expect(sendToStudio(CAPTIONS, 'start')).rejects.toThrow('ClipWorks refused the connection. Restart ClipWorks, then send again.')
    const gone = await fakeStudio()
    studios.pop()!.close()
    process.env.SCRIBE_STUDIO_AGENT = agentFile(gone.port, 'x'.repeat(43))
    await expect(sendToStudio(CAPTIONS, 'start')).rejects.toThrow("ClipWorks isn't open. Open it, then send again.")
  })
})
