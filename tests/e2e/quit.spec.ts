/**
 * How BaseWorks closes VoxWorks (src/main/quit.ts): its close request, then `VoxWorks.exe --quit` if VoxWorks is
 * still running 4 s later. A recording in progress is stopped and saved before VoxWorks exits, and the window is never
 * shown or raised for it; with no VoxWorks running, a --quit launch ends at once and starts nothing. Here with one VoxWorks
 * per settings folder, as users have (SCRIBE_SINGLE_INSTANCE), and the demo engine.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { spawn } from 'child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { close, goPage, launch, ready, tmpDir } from './helpers'

const ELECTRON: string = require('electron')
const MAIN = join(__dirname, '../../out/main/index.js')

let app: ElectronApplication | null = null
let page: Page

test.afterEach(async () => {
  if (app) await close(app)
  app = null
})

/** `VoxWorks --quit` for this settings folder, as BaseWorks runs it: its exit code and how long it took. */
function quitLaunch(userData: string): Promise<{ code: number | null; ms: number }> {
  const t = Date.now()
  // --no-sandbox as in helpers.launch: on a Linux runner Electron stops at once without it (the SUID sandbox helper isn't
  // set up there), and the exit code comes back as null. It changes nothing on Windows.
  const child = spawn(ELECTRON, ['--no-sandbox', MAIN, '--quit', `--user-data-dir=${userData}`], {
    env: { ...process.env, SCRIBE_E2E: '1', SCRIBE_SINGLE_INSTANCE: '1' },
    stdio: 'ignore',
    windowsHide: true
  })
  const guard = setTimeout(() => child.kill(), 30_000)
  return new Promise((resolve) =>
    child.on('exit', (code) => {
      clearTimeout(guard)
      resolve({ code, ms: Date.now() - t })
    })
  )
}

const within = <T>(p: Promise<T>, ms: number): Promise<T | 'still running'> => Promise.race([p, new Promise<'still running'>((r) => setTimeout(() => r('still running'), ms))])

/**
 * VoxWorks recording a voice note, and what its main process does from then on, in files (the app is gone by the end):
 * each recording the engine saved, each call that would show or raise the window, and each request from another
 * VoxWorks launch.
 */
async function recording(): Promise<{ userData: string; exited: Promise<number | null>; files: { saved: string; shown: string; second: string } }> {
  const userData = tmpDir('scribe-quit-')
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ folder: tmpDir('scribe-quit-folder-') }))
  ;({ app, page } = await launch(userData, { SCRIBE_SINGLE_INSTANCE: '1' }))
  await ready(page)
  await goPage(page, 'capture')
  await page.locator('.chip-pair').getByText('Notes').click()
  await page.click('#rec-btn')
  await expect(page.locator('#live-lines .line:not(.pending)').first()).toBeVisible({ timeout: 15_000 })
  const notes = tmpDir('scribe-quit-notes-')
  const files = { saved: join(notes, 'saved.jsonl'), shown: join(notes, 'shown.txt'), second: join(notes, 'second.txt') }
  await app.evaluate(({ app: electronApp, BrowserWindow }, f) => {
    const fs = process.getBuiltinModule('fs')
    const events = process.getBuiltinModule('events')
    const proto = events.EventEmitter.prototype as unknown as { emit: (name: string | symbol, ...a: unknown[]) => boolean }
    const emit = proto.emit
    proto.emit = function (this: unknown, name: string | symbol, ...a: unknown[]) {
      if (name === 'event' && (a[0] as { event?: string })?.event === 'saved') fs.appendFileSync(f.saved, JSON.stringify(a[0]) + '\n')
      return emit.call(this, name, ...a)
    }
    const win = BrowserWindow.prototype as unknown as Record<string, (...a: unknown[]) => unknown>
    for (const m of ['show', 'showInactive', 'focus', 'restore', 'moveTop', 'maximize']) {
      const orig = win[m]
      win[m] = function (this: unknown, ...a: unknown[]) {
        fs.appendFileSync(f.shown, `${m}\n`)
        return orig.apply(this, a)
      }
    }
    electronApp.on('second-instance', () => fs.appendFileSync(f.second, 'second-instance\n'))
  }, files)
  const exited = new Promise<number | null>((r) => app!.process().once('exit', (code) => r(code)))
  return { userData, exited, files }
}

/** The recordings saved: exactly one here, with its time and words. */
function savedOnce(file: string): void {
  const saved = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  expect(saved).toHaveLength(1)
  expect(saved[0].meta).toMatchObject({ name: expect.stringMatching(/^VoiceNote_/) })
  expect(saved[0].meta.seconds).toBeGreaterThan(0)
  expect(saved[0].meta.words).toBeGreaterThan(0)
}

/** BaseWorks' close request: what WM_CLOSE does to the window. */
const closeRequest = (a: ElectronApplication): Promise<void> => a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()).catch(() => {})

test('--quit while recording: the running VoxWorks stops and saves the recording, then quits, never showing its window', async () => {
  const { userData, exited, files } = await recording()
  const second = await quitLaunch(userData)
  expect(second.code).toBe(0)
  expect(await within(exited, 30_000)).toBe(0)
  app = null
  savedOnce(files.saved)
  expect(readFileSync(files.second, 'utf8')).toBe('second-instance\n')
  expect(existsSync(files.shown)).toBe(false)
})

test("BaseWorks' close while recording, then --quit if VoxWorks is still running 4 s later: saved once, then gone", async () => {
  const { userData, exited, files } = await recording()
  await closeRequest(app!)
  let code = await within(exited, 4000)
  const quitNeeded = code === 'still running'
  if (quitNeeded) {
    expect((await quitLaunch(userData)).code).toBe(0)
    code = await within(exited, 30_000)
  }
  test.info().annotations.push({ type: 'close', description: quitNeeded ? '--quit was sent after 4 s' : 'VoxWorks had exited within 4 s' })
  expect(code).toBe(0)
  app = null
  savedOnce(files.saved)
  expect(existsSync(files.shown)).toBe(false)
})

test('--quit while VoxWorks is still saving after a close request: it finishes the save, once, and both end', async () => {
  const { userData, exited, files } = await recording()
  await closeRequest(app!)
  const second = await quitLaunch(userData)
  expect(second.code).toBe(0)
  expect(await within(exited, 30_000)).toBe(0)
  app = null
  test.info().annotations.push({ type: 'second-instance', description: existsSync(files.second) ? 'reached VoxWorks while it was closing' : 'VoxWorks had already exited' })
  savedOnce(files.saved)
  expect(existsSync(files.shown)).toBe(false)
})

test('--quit with no VoxWorks running ends at once and starts nothing', async () => {
  const userData = tmpDir('scribe-quit-')
  const r = await quitLaunch(userData)
  expect(r.code).toBe(0)
  expect(r.ms).toBeLessThan(15_000)
  // Nothing in the settings folder at all: neither VoxWorks nor Electron got as far as starting. On Linux and macOS the
  // single-instance check that --quit needs leaves Chromium's own lock entries (Windows uses a system lock instead).
  const left = readdirSync(userData).filter((n) => !/^Singleton(Lock|Cookie|Socket)$/.test(n))
  expect(left).toEqual([])
})
