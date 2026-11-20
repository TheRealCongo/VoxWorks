/**
 * The app on the real Python engine (engine/service.py), not the demo. Audio capture and the speech model are the
 * engine's test stand-ins (engine/testing.py): a tone file instead of a call, and a model that hears numbered
 * sentences. Everything else is real: files, encryption, the token vault, the clipboard, unlocking and exports.
 * Needs the engine's Python: engine/.venv (see engine/requirements-dev.txt) or SCRIBE_PYTHON.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import { createCipheriv, hkdfSync, randomBytes } from 'crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { close, goPage, launch, ready, tmpDir } from './helpers'

const ROOT = join(__dirname, '../..')
const PYTHON = process.env.SCRIBE_PYTHON ?? join(ROOT, 'engine', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
const FORMAT = 'autoscript.transcript.aes256gcm.v2'

test.skip(!existsSync(PYTHON), `the engine's Python isn't set up (${PYTHON})`)

/** An .asenc file made the way AutoScript makes one, with Node's crypto instead of Python's. */
function autoscriptFile(path: string, text: string, token: string, id: string): void {
  const salt = randomBytes(32)
  const nonce = randomBytes(12)
  const key = Buffer.from(hkdfSync('sha256', Buffer.from(token, 'utf8'), salt, Buffer.from('AutoScript per-recording transcript v2'), 32))
  const c = createCipheriv('aes-256-gcm', key, nonce)
  c.setAAD(Buffer.from(FORMAT))
  const ct = Buffer.concat([c.update(text, 'utf8'), c.final(), c.getAuthTag()])
  writeFileSync(path, JSON.stringify({ format: FORMAT, id, salt: salt.toString('base64'), nonce: nonce.toString('base64'), ciphertext: ct.toString('base64') }))
}

/**
 * A token as a vault holds it on this PC. On Windows that is DPAPI, always: the engine's test mode
 * (SCRIBE_INSECURE_VAULT) is only for systems without it. So the engine's own code protects it there.
 */
function vaultEntry(token: string): string {
  if (process.platform !== 'win32') return Buffer.from('scribe-insecure:' + token).toString('base64')
  const code = 'import sys; from transcript_security import protect_secret; print(protect_secret(sys.argv[1]))'
  return execFileSync(PYTHON, ['-c', code, token], { cwd: join(ROOT, 'engine'), encoding: 'utf8', windowsHide: true }).trim()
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

let app: ElectronApplication
let page: Page
let folder: string
let autoscript: string
let userData: string
let env: Record<string, string>

test.beforeEach(async () => {
  userData = tmpDir('voxworks-engine-ud-')
  const work = tmpDir('voxworks-engine-')
  folder = join(work, 'Transcripts')
  mkdirSync(folder)
  autoscript = join(work, 'AutoScript')
  mkdirSync(autoscript)
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ folder }))
  const wav = join(work, 'tone.wav')
  toneWav(wav)
  env = {
    SCRIBE_ENGINE: 'python', SCRIBE_PYTHON: PYTHON, SCRIBE_INSECURE_VAULT: '1', SCRIBE_AUTOSCRIPT_DIR: autoscript,
    SCRIBE_TEST_WAV: wav, SCRIBE_TEST_MODEL: 'fake', SCRIBE_TEST_SPEED: '10'
  }
  ;({ app, page } = await launch(userData, env))
  await ready(page)
})
test.afterEach(async () => {
  await close(app)
})

const clipboardText = (): Promise<string> => app.evaluate(({ clipboard }) => clipboard.readText())

test('runs the real engine', async () => {
  await expect(page.locator('.readout').filter({ hasText: 'Model' })).not.toContainText('Demo')
  await expect(page.locator('.pane-head').getByText('Demo engine')).toHaveCount(0)
  await goPage(page, 'library')
  await expect(page.getByText('No transcripts in this folder yet.')).toBeVisible()
})

test('records a call into an encrypted transcript, with its token on the clipboard', async () => {
  await page.getByRole('radio', { name: /Discord\.exe/ }).click()
  await page.click('#rec-btn')
  await page.click('#consent-go')
  await expect(page.locator('.toast')).toContainText("token is on your clipboard")
  const token = await clipboardText()
  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
  await expect(page.locator('#live-lines .line:not(.pending)').nth(1)).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('#live-lines')).toContainText('Test sentence')
  await page.click('#rec-btn')
  await expect(page.locator('.toast')).toContainText(/Saved Discord_\d{2}[A-Z]{3}\d{2}_\d{6}\.asenc/, { timeout: 30_000 })
  const files = readdirSync(folder).filter((f) => f.endsWith('.asenc'))
  expect(files).toHaveLength(1)
  expect(JSON.parse(readFileSync(join(folder, files[0]), 'utf8')).format).toBe(FORMAT)

  await goPage(page, 'library')
  const row = page.locator('.grid tbody tr').first()
  await expect(row).toContainText('ASENC')
  await expect(page.locator('[data-pane="details"]')).toContainText("In this PC's vault")
  await app.evaluate(({ clipboard }) => clipboard.writeText('something else'))
  await page.getByRole('button', { name: 'Copy token' }).click()
  await expect(page.locator('.toast')).toContainText('Token copied')
  expect(await clipboardText()).toBe(token)
  await row.dblclick()
  await expect(page.locator('#review-lines')).toContainText('Test sentence')
  await expect(page.locator('#review-lines .who.you').first()).toBeVisible()
})

test('CANCEL while the speech model loads: nothing is saved, and the next recording starts', async () => {
  await close(app)
  ;({ app, page } = await launch(userData, { ...env, SCRIBE_TEST_AUDIO_DELAY: '2', SCRIBE_TEST_MODEL_DELAY: '5' }))
  await ready(page)
  await page.locator('.chip-pair').getByText('Notes').click()
  await page.click('#rec-btn')
  // What the start is doing: opening the audio, then loading the speech model.
  await expect(page.locator('#live-lines .line.pending')).toContainText('Setting up the audio')
  await expect(page.locator('#live-lines .line.pending')).toContainText('Loading the speech model')
  await expect(page.locator('#rec-btn')).toHaveText(/Cancel/)
  await page.click('#rec-btn')
  await expect(page.locator('.toast')).toContainText('Recording cancelled.')
  await expect(page.locator('#rec-btn')).toHaveText(/Start voice note/)
  expect(readdirSync(folder)).toEqual([])

  await page.click('#rec-btn')
  await expect(page.locator('#live-lines .line:not(.pending)').first()).toBeVisible({ timeout: 30_000 })
  await page.click('#rec-btn')
  await expect(page.locator('.toast')).toContainText(/Saved Voice Note_/, { timeout: 30_000 })
  expect(readdirSync(folder)).toHaveLength(1)
})

test('the window can never ask the engine for a token', async () => {
  const r = await page.evaluate(() => window.scribe.engine.call('token.get' as never, { record_id: 'x' } as never))
  expect(r).toEqual({ ok: false, error: { code: 'refused', message: "token.get isn't available to the window." } })
})

test("unlocks a transcript AutoScript made, then exports it", async () => {
  const token = 'q'.repeat(43)
  const file = join(folder, 'Zoom_01OCT26_100000.asenc')
  autoscriptFile(file, '## Transcript — 2026-10-01\n\n**[10:00:05]** Hello from AutoScript.\n**[10:00:09]** **You:** Hi.\n', token, 'rid-autoscript')
  await goPage(page, 'library')
  await page.reload()
  await ready(page)
  await goPage(page, 'library')
  const row = page.locator('.grid tbody tr', { hasText: 'Zoom_01OCT26_100000' })
  await expect(row).toContainText('Locked')
  await expect(row.locator('td').nth(5)).toHaveText('—') // not LIVE: nothing is recording it
  await row.click()
  await page.locator('[data-pane="details"]').getByRole('button', { name: 'Unlock' }).click()
  await page.fill('#token-input', 'w'.repeat(43))
  await page.locator('[data-pane="unlock"] button[type="submit"]').click()
  await expect(page.locator('.error')).toContainText("doesn't open this file")
  await page.fill('#token-input', token)
  await page.locator('[data-pane="unlock"] button[type="submit"]').click()
  await expect(page.locator('.toast')).toContainText('Unlocked')
  await expect(page.locator('.grid tbody tr', { hasText: 'Zoom_01OCT26_100000' })).toContainText('From someone else')

  await goPage(page, 'library')
  await page.locator('.grid tbody tr', { hasText: 'Zoom_01OCT26_100000' }).dblclick()
  await expect(page.locator('#review-lines')).toContainText('Hello from AutoScript.')
  const dest = join(tmpDir('scribe-srt-'), 'zoom.srt')
  await app.evaluate(({ dialog }, d) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: d })) as typeof dialog.showSaveDialog
  }, dest)
  await page.click('[data-export="srt"]')
  await expect(page.locator('.toast')).toContainText('Saved zoom.srt')
  // Times count from the start of the recording (10:00:00, from the file name), as the audio does. On Windows the
  // engine writes text files with CRLF line ends, as AutoScript does; subtitle players read either.
  expect(readFileSync(dest, 'utf8').replace(/\r\n/g, '\n')).toBe('1\n00:00:05,000 --> 00:00:06,500\nHello from AutoScript.\n\n2\n00:00:09,000 --> 00:00:10,500\nHi.\n')
})

test("a Discord plugin's transcript shows up by itself, and opens with the token in AutoScript's vault", async () => {
  // The plugin saves its tokens in AutoScript's vault; VoxWorks only reads it.
  const token = 'd'.repeat(43)
  writeFileSync(join(autoscript, 'transcript-tokens.json'), JSON.stringify({ 'rid-discord': vaultEntry(token) }))
  await goPage(page, 'library')
  await expect(page.getByText('No transcripts in this folder yet.')).toBeVisible()
  autoscriptFile(join(folder, 'General_15OCT26_211000.asenc'), '## Discord voice transcript\n\n**[21:10:04]** **Alex:** Rally at the depot.\n', token, 'rid-discord')
  const row = page.locator('.grid tbody tr', { hasText: 'General_15OCT26_211000' })
  await expect(row).toContainText('Discord voice: General')
  await expect(row).toContainText('ASENC')
  await expect(page.getByRole('button', { name: /From plugins/ }).locator('.n')).toHaveText('1')
  await row.dblclick()
  await expect(page.locator('#review-lines')).toContainText('Rally at the depot.')
})
