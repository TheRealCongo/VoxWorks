/**
 * The server for AI agents on the real Python engine (engine/service.py), not the demo. Audio capture and the speech
 * model are the engine's test stand-ins (engine/testing.py); the files, the library, encryption, locking, renaming
 * and exports are the engine's own. Needs the engine's Python, as engine.spec.ts does.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createCipheriv, hkdfSync, randomBytes } from 'crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import http from 'http'
import { join } from 'path'
import { close, goPage, launch, ready, tmpDir } from './helpers'

const ROOT = join(__dirname, '../..')
const PYTHON = process.env.SCRIBE_PYTHON ?? join(ROOT, 'engine', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
const FORMAT = 'autoscript.transcript.aes256gcm.v2'

test.skip(!existsSync(PYTHON), `the engine's Python isn't set up (${PYTHON})`)

/** An .asenc file made the way AutoScript makes one: this PC has no token for it, so it stays locked. */
function lockedFile(path: string, text: string, token: string, id: string): void {
  const salt = randomBytes(32)
  const nonce = randomBytes(12)
  const key = Buffer.from(hkdfSync('sha256', Buffer.from(token, 'utf8'), salt, Buffer.from('AutoScript per-recording transcript v2'), 32))
  const c = createCipheriv('aes-256-gcm', key, nonce)
  c.setAAD(Buffer.from(FORMAT))
  const ct = Buffer.concat([c.update(text, 'utf8'), c.final(), c.getAuthTag()])
  writeFileSync(path, JSON.stringify({ format: FORMAT, id, salt: salt.toString('base64'), nonce: nonce.toString('base64'), ciphertext: ct.toString('base64') }))
}

function toneWav(path: string): void {
  const rate = 16000
  const n = rate * 10
  const b = Buffer.alloc(44 + n * 2)
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34)
  b.write('data', 36); b.writeUInt32LE(n * 2, 40)
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(3000 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2)
  writeFileSync(path, b)
}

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

let app: ElectronApplication | null = null
let page: Page

test.afterEach(async () => {
  if (app) await close(app)
  app = null
})

test('AI agents on the real engine: read with the token, a locked transcript stays locked, edits only when allowed, a live recording is followed and marked', async () => {
  const userData = tmpDir('scribe-agent-engine-ud-')
  const work = tmpDir('scribe-agent-engine-')
  const folder = join(work, 'Transcripts')
  const autoscript = join(work, 'AutoScript')
  mkdirSync(folder)
  mkdirSync(autoscript)
  const wav = join(work, 'tone.wav')
  toneWav(wav)
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ folder }))
  // A transcript made elsewhere: it is in the folder, and this PC has no token for it.
  lockedFile(join(folder, 'Zoom_01OCT26_100000.asenc'), '## Transcript\n\n**[10:00:05]** Not for the agent.\n', 'q'.repeat(43), 'rid-agent-locked')
  const env = {
    SCRIBE_ENGINE: 'python', SCRIBE_PYTHON: PYTHON, SCRIBE_INSECURE_VAULT: '1', SCRIBE_AUTOSCRIPT_DIR: autoscript,
    SCRIBE_TEST_WAV: wav, SCRIBE_TEST_MODEL: 'fake', SCRIBE_TEST_SPEED: '10'
  }
  ;({ app, page } = await launch(userData, env))
  await ready(page)
  await expect(page.locator('.readout').filter({ hasText: 'Model' })).not.toContainText('Demo')

  await page.click('[aria-label="Settings"]')
  await page.click('#set-agents')
  await expect(page.locator('#agents-url')).toHaveText(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
  const agent = JSON.parse(readFileSync(join(userData, 'agent.json'), 'utf8'))
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<{ error: boolean; text: string }> => {
    const r = await post(agent.port, rpc('tools/call', { name, arguments: args }), agent.token)
    expect(r.status).toBe(200)
    return { error: !!r.json.result.isError, text: r.json.result.content[0].text }
  }
  const json = async (name: string, args: Record<string, unknown> = {}): Promise<any> => {
    const r = await call(name, args)
    expect(r.error, r.text).toBe(false)
    return JSON.parse(r.text)
  }
  expect((await post(agent.port, rpc('tools/list'))).status).toBe(401)
  expect(await json('get_status')).toMatchObject({ demo: false, engine: 'ready', folder, recording: 'idle', editing: false })
  await page.keyboard.press('Escape')

  // The engine's own listing: the locked file is there, and it stays locked.
  const first = await json('list_transcripts')
  expect(first.total).toBe(1)
  expect(first.transcripts[0]).toMatchObject({ name: 'Zoom_01OCT26_100000', encrypted: true, locked: true })
  expect(await call('read_transcript', { id: first.transcripts[0].id })).toEqual({ error: true, text: expect.stringMatching(/^Locked: .*unlock it in VoxWorks/) })
  expect((await json('search_transcripts', { query: 'Not for the agent' })).matches).toEqual([])

  // A mark is an edit: "Agents can edit" goes on before the voice note, where the agent follows it live and marks it.
  await page.click('[aria-label="Settings"]')
  await page.click('#set-agents-edit')
  await expect(page.locator('#set-agents-edit')).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape')
  await goPage(page, 'capture')
  await page.locator('.chip-pair').getByText('Notes').click()
  await page.click('#rec-btn')
  await expect(page.locator('#live-lines .line:not(.pending)').first()).toBeVisible({ timeout: 30_000 })
  const live = await json('live_transcript')
  expect(live).toMatchObject({ recording: true, state: 'recording', name: expect.stringMatching(/^Voice Note_/) })
  expect(live.lines.length).toBeGreaterThan(0)
  expect(await json('add_mark', { label: 'Agent mark' })).toMatchObject({ label: 'Agent mark' })
  await expect(page.locator('.toast')).toContainText('An AI agent marked')
  await page.click('#rec-btn')
  await expect(page.locator('.toast')).toContainText(/Saved Voice Note_/, { timeout: 30_000 })
  expect(await json('live_transcript')).toMatchObject({ recording: false })

  // What was saved reads back through the agent: its lines, and its mark.
  const all = await json('list_transcripts')
  expect(all.total).toBe(2)
  const note = all.transcripts.find((t: { name: string }) => t.name.startsWith('Voice Note_'))
  expect(note).toMatchObject({ encrypted: true, locked: false, collection: 'notes' })
  const read = await json('read_transcript', { id: note.id })
  expect(read.lines.length).toBeGreaterThan(0)
  expect(read.lines.map((l: { text: string }) => l.text).join(' ')).toContain('Test sentence')
  expect(read.marks.map((m: { label: string }) => m.label)).toEqual(['Agent mark'])
  const found = await json('search_transcripts', { query: 'Test sentence' })
  expect(found.matches.length).toBeGreaterThan(0)
  expect(found).toMatchObject({ locked_skipped: 1 })

  // Edits: refused while "Agents can edit" is off, then done by the engine once it is on.
  await page.click('[aria-label="Settings"]')
  await page.click('#set-agents-edit')
  await expect(page.locator('#set-agents-edit')).toHaveAttribute('aria-checked', 'false')
  await page.keyboard.press('Escape')
  const refused = await call('rename_transcript', { id: note.id, name: 'Renamed by an agent' })
  expect(refused.error).toBe(true)
  expect(refused.text).toContain('"Agents can edit" is off')
  expect((await json('read_transcript', { id: note.id })).name).toBe(note.name)
  await page.click('[aria-label="Settings"]')
  await page.click('#set-agents-edit')
  await expect(page.locator('#set-agents-edit')).toHaveAttribute('aria-checked', 'true')
  expect(await json('rename_transcript', { id: note.id, name: 'Renamed by an agent' })).toMatchObject({ id: note.id, name: 'Renamed by an agent' })
  expect(await json('pin_transcript', { id: note.id })).toMatchObject({ pinned: true })
  const exported = await json('export_transcript', { id: note.id, format: 'txt' })
  expect(exported.path.startsWith(join(folder, 'Exports'))).toBe(true)
  expect(readFileSync(exported.path, 'utf8')).toContain('Test sentence')
  await page.keyboard.press('Escape')
  await goPage(page, 'library')
  await expect(page.locator('.grid tbody tr', { hasText: 'Renamed by an agent' })).toHaveCount(1)

  // Switched off: nothing listens.
  await page.click('[aria-label="Settings"]')
  await page.click('#set-agents')
  await expect(page.locator('#agents-url')).toHaveCount(0)
  expect(existsSync(join(userData, 'agent.json'))).toBe(false)
  await expect(post(agent.port, rpc('ping'), agent.token)).rejects.toMatchObject({ code: 'ECONNREFUSED' })
})
