/**
 * Closing VoxWorks, or losing the engine, during a recording on the real Python engine (engine/service.py with its test
 * stand-ins for the audio and the speech model): every line the window showed is in the saved transcript, once. The
 * demo engine's versions of these are in quit.spec.ts. Needs the engine's Python: engine/.venv or SCRIBE_PYTHON.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync, spawn } from 'child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { close, goPage, launch, ready, tmpDir } from './helpers'

const ROOT = join(__dirname, '../..')
const ELECTRON: string = require('electron')
const MAIN = join(ROOT, 'out/main/index.js')
const PYTHON = process.env.SCRIBE_PYTHON ?? join(ROOT, 'engine', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')

test.skip(!existsSync(PYTHON), `the engine's Python isn't set up (${PYTHON})`)

let app: ElectronApplication | null = null
let page: Page
let userData: string
let folder: string
let env: Record<string, string>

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

const within = <T>(p: Promise<T>, ms: number): Promise<T | 'still running'> => Promise.race([p, new Promise<'still running'>((r) => setTimeout(() => r('still running'), ms))])

/** VoxWorks on the real engine, recording a voice note (a plain .md file: no token, nothing on the clipboard). */
async function recording(extra: Record<string, string> = {}): Promise<{ shown: () => Promise<string[]>; exited: Promise<number | null> }> {
  userData = tmpDir('scribe-quit-engine-ud-')
  const work = tmpDir('scribe-quit-engine-')
  folder = join(work, 'Transcripts')
  mkdirSync(folder)
  const autoscript = join(work, 'AutoScript')
  mkdirSync(autoscript)
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ folder, encrypted: false }))
  const wav = join(work, 'tone.wav')
  toneWav(wav)
  env = { SCRIBE_ENGINE: 'python', SCRIBE_PYTHON: PYTHON, SCRIBE_INSECURE_VAULT: '1', SCRIBE_AUTOSCRIPT_DIR: autoscript, SCRIBE_TEST_WAV: wav, SCRIBE_TEST_MODEL: 'fake', SCRIBE_TEST_SPEED: '10', ...extra }
  ;({ app, page } = await launch(userData, env))
  await ready(page)
  await goPage(page, 'capture')
  await page.locator('.chip-pair').getByText('Notes').click()
  await page.click('#rec-btn')
  const lines = page.locator('#live-lines .line:not(.pending)')
  await expect(lines.nth(1)).toBeVisible({ timeout: 30_000 })
  const exited = new Promise<number | null>((r) => app!.process().once('exit', (code) => r(code)))
  return { shown: () => lines.allTextContents(), exited }
}

/** The saved voice note's text: exactly one file, and the sentences in it. */
function saved(): string {
  const files = readdirSync(folder).filter((f) => f.endsWith('.md'))
  expect(files).toHaveLength(1)
  return readFileSync(join(folder, files[0]), 'utf8')
}

/** Ends the engine's whole process tree, as a crash would (the engine's Python may start through a launcher). */
function killEngine(pid: number): void {
  if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
  else process.kill(pid, 'SIGKILL')
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const sentences = (shown: string[]): string[] => shown.map((t) => (/Test sentence \d+\./.exec(t) ?? [''])[0]).filter(Boolean)

test.afterEach(async () => {
  if (app) await close(app)
  app = null
})

test('closing the window during a recording saves every line it showed, then VoxWorks and its engine end', async () => {
  const { shown, exited } = await recording()
  const before = sentences(await shown())
  expect(before.length).toBeGreaterThanOrEqual(2)
  const pid = (await page.evaluate(() => window.scribe.engine.info())).pid as number
  await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()).catch(() => {})
  expect(await within(exited, 30_000)).toBe(0)
  app = null
  const text = saved()
  for (const s of before) expect(text).toContain(s)
  // The engine went with it.
  await expect.poll(() => alive(pid), { timeout: 10_000 }).toBe(false)
})

test('BaseWorks closing VoxWorks (--quit) during a recording on the real engine saves every line it showed', async () => {
  const { shown, exited } = await recording({ SCRIBE_SINGLE_INSTANCE: '1' })
  const before = sentences(await shown())
  const child = spawn(ELECTRON, ['--no-sandbox', MAIN, '--quit', `--user-data-dir=${userData}`], { env: { ...process.env, SCRIBE_E2E: '1', SCRIBE_SINGLE_INSTANCE: '1' }, stdio: 'ignore', windowsHide: true })
  const second = await within(new Promise<number | null>((r) => child.on('exit', (code) => r(code))), 30_000)
  if (second === 'still running') child.kill()
  expect(second).toBe(0)
  expect(await within(exited, 30_000)).toBe(0)
  app = null
  const text = saved()
  for (const s of before) expect(text).toContain(s)
})

test('the engine dying during a recording: the window says so, the lines it showed are kept, and the next recording works', async () => {
  const { shown } = await recording()
  const before = sentences(await shown())
  const pid = (await page.evaluate(() => window.scribe.engine.info())).pid as number
  killEngine(pid)
  await expect(page.locator('.toast')).toContainText('The engine stopped during the recording', { timeout: 15_000 })
  await expect(page.locator('#rec-btn')).toHaveText(/Start voice note/)
  const text = saved()
  for (const s of before) expect(text).toContain(s)
  // The engine restarts by itself, and a new recording starts.
  await expect.poll(async () => (await page.evaluate(() => window.scribe.engine.info())).state, { timeout: 20_000 }).toBe('ready')
  await page.click('#rec-btn')
  await expect(page.locator('#live-lines .line:not(.pending)').first()).toBeVisible({ timeout: 30_000 })
  await page.click('#rec-btn')
  await expect(page.locator('.toast').filter({ hasText: /Saved Voice Note_/ })).toBeVisible({ timeout: 30_000 })
  expect(readdirSync(folder).filter((f) => f.endsWith('.md'))).toHaveLength(2)
})
