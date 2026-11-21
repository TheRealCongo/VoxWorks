import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { readFileSync } from 'fs'
import { join } from 'path'
import { BUILTIN_THEMES, ICON, contrast } from '../../src/shared/theme'
import { close, goPage, launch, ready, tmpDir } from './helpers'

const VERSION = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8')).version as string
const TOKEN = 'k'.repeat(43)

let app: ElectronApplication
let page: Page
let userData: string

test.beforeEach(async () => {
  ;({ app, page, userData } = await launch())
  await ready(page)
})
test.afterEach(async () => {
  await close(app)
})

async function restart(): Promise<void> {
  await close(app)
  ;({ app, page } = await launch(userData))
  await ready(page)
}

/** Replaces the main process's file dialogs, which a test can't click. */
async function stubDialogs(open: string | null, save: string | null = null): Promise<void> {
  await app.evaluate(({ dialog }, [o, s]) => {
    dialog.showOpenDialog = (async () => ({ canceled: !o, filePaths: o ? [o] : [] })) as typeof dialog.showOpenDialog
    dialog.showSaveDialog = (async () => ({ canceled: !s, filePath: s ?? undefined })) as typeof dialog.showSaveDialog
  }, [open, save])
}

async function startCall(): Promise<void> {
  await page.getByRole('radio', { name: /Discord\.exe/ }).click()
  await page.click('#rec-btn')
  await page.click('#consent-go')
  await expect(page.locator('.pane-head .tag.rec')).toBeVisible()
}

test('opens on Capture with the demo engine, the version and the fixed icon', async () => {
  expect(await page.title()).toBe('VoxWorks')
  await expect(page.locator('.brand-name')).toHaveText('VoxWorks')
  await expect(page.locator('.readout').filter({ hasText: 'Model' })).toContainText('Small · Demo')
  await expect(page.locator('.pane-head').getByText('Demo engine')).toBeVisible()
  await expect(page.locator('.ver')).toHaveText(VERSION)
  await expect(page.locator('[data-page-tab]')).toHaveText(['Capture', 'Library', 'Review', 'Share', 'Plugins'])
  await expect(page.locator('.brand .tile')).toHaveAttribute('fill', ICON.tile)
  await expect(page.locator('.brand .mark')).toHaveAttribute('stroke', ICON.mark)
})

test('the spine: app name, six switcher buttons with this app marked, utilities, toolbar and status bar', async () => {
  await expect(page.locator('.spine .brand-name')).toHaveText('VoxWorks')
  const apps = page.locator('.switcher .sw')
  await expect(apps).toHaveText(['Ba', 'Cl', 'Ro', 'Vo', 'Ca', 'Le'])
  await expect(apps.nth(3)).toHaveAttribute('aria-current', 'true')
  await expect(page.locator('.switcher [aria-current]')).toHaveCount(1)
  await expect(apps.nth(1)).toHaveAttribute('title', 'ClipWorks')
  // Run from source: no other Works app can be started, so the buttons are dimmed (and never clicked here).
  await expect(apps.nth(1)).toHaveClass(/dim/)
  await expect(page.locator('.spine .ub')).toHaveCount(3)
  await expect(page.locator('.toolbar').getByRole('button', { name: 'New recording' })).toBeVisible()
  await expect(page.locator('.toolbar').getByRole('button', { name: 'Unlock' })).toBeVisible()
  await expect(page.locator('.toolbar').getByRole('button', { name: 'Open folder' })).toBeVisible()
  await expect(page.locator('.toolbar .panels .tab')).toHaveText(['Source', 'Live transcript', 'Meters'])
  await expect(page.locator('#st-engine')).toHaveText('Demo engine ready')
  await expect(page.locator('#st-rec')).toHaveText('Not recording')
  await expect(page.locator('#enc-chip')).toHaveText('Encrypted')
  const cssVar = (v: string) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), v)
  expect(await cssVar('--app')).toBe('rgb(255, 106, 19)')
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light')
})

test("Help has the Welcome tour and What's new", async () => {
  await page.click('#help-btn')
  await page.click('#help-tour')
  await expect(page.getByRole('dialog', { name: 'Welcome to VoxWorks' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.click('#help-btn')
  await page.click('#help-whats-new')
  await expect(page.getByRole('dialog', { name: "What's new" })).toBeVisible()
})

test('Ctrl K lists the commands, filters them, runs one and closes with Esc', async () => {
  await page.keyboard.press('Control+k')
  const list = page.locator('#commands')
  await expect(list).toBeVisible()
  await expect(list.locator('[data-cmd="mark"] kbd')).toHaveText('Ctrl M')
  await expect(list.locator('[data-cmd^="app-"]')).toHaveCount(5)
  await expect(list.locator('[data-cmd="app-voxworks"]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(list).toHaveCount(0)
  await page.click('#cmd-btn')
  await page.fill('#cmd-input', 'meters')
  await expect(list.locator('.cmdk-row')).toHaveText(['Hide meters panel'])
  await page.keyboard.press('Enter')
  await expect(list).toHaveCount(0)
  await expect(page.locator('[data-pane="meters"]')).toHaveCount(0)
  await page.keyboard.press('Control+k')
  await page.fill('#cmd-input', 'go to lib')
  await page.keyboard.press('Enter')
  await expect(page.locator('[data-page-tab="library"]')).toHaveAttribute('aria-current', 'page')
})

test('the app colour is VoxWorks orange until another is picked, and the default button returns to it', async () => {
  const rgb = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--app').trim())
  await page.click('[aria-label="Settings"]')
  await page.getByRole('button', { name: 'Appearance' }).click()
  await expect(page.getByRole('radiogroup', { name: 'App colour' })).toBeVisible()
  for (const id of ['light', 'dark', 'high-contrast']) {
    await page.click(`[data-theme-id="${id}"]`)
    await expect.poll(rgb).toBe('rgb(255, 106, 19)')
  }
  await page.click('[data-accent="225"]')
  await expect.poll(rgb).not.toBe('rgb(255, 106, 19)')
  await page.getByRole('radio', { name: 'VoxWorks colour' }).click()
  await expect.poll(rgb).toBe('rgb(255, 106, 19)')
})

test('records a call after "Before you record", marks it, and saves it to the library', async () => {
  await page.getByRole('radio', { name: /Discord\.exe/ }).click()
  await page.click('#rec-btn')
  const dialog = page.getByRole('dialog', { name: 'Before you record' })
  await expect(dialog).toContainText('Tell every participant')
  await dialog.getByText('Cancel').click()
  await expect(dialog).toBeHidden()
  await expect(page.locator('#rec-btn')).toHaveText(/Start recording/)

  await page.click('#rec-btn')
  await page.click('#consent-go')
  await expect(page.locator('.consent')).toContainText('Everyone was told')
  await expect(page.locator('#live-lines .line:not(.pending)')).toHaveCount(2, { timeout: 15_000 })
  await expect(page.locator('#live-lines .who').first()).toHaveText('Call')
  await expect(page.locator('#ro-elapsed')).not.toHaveText('00:00:00')
  await page.keyboard.press('Control+m')
  await expect(page.locator('.toast')).toContainText('Marked')
  await expect(page.locator('.statusbar .chip').first()).toBeVisible()

  await page.click('#rec-btn')
  await expect(page.locator('.toast')).toContainText(/Saved Discord_\d{2}[A-Z]{3}\d{2}_\d{6}\.asenc/, { timeout: 15_000 })
  await expect(page.locator('#rec-btn')).toHaveText(/Start recording/)

  await goPage(page, 'library')
  const first = page.locator('.grid tbody tr').first()
  await expect(first.locator('.name')).toHaveText(/^Discord_/)
  await first.dblclick()
  await expect(page.locator('.pane-head .badge')).toHaveText(/^Discord_/)
  await expect(page.locator('.markrow')).toHaveCount(1)
  await expect(page.locator('#review-lines .line.marked')).toHaveCount(1)
})

test('records a voice note without asking, with every line labelled You', async () => {
  await page.locator('.chip-pair').getByText('Notes').click()
  await expect(page.locator('#rec-btn')).toHaveText(/Start voice note/)
  await page.click('#rec-btn')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('#live-lines .line:not(.pending)').first()).toBeVisible({ timeout: 15_000 })
  // Source can't change mid-recording.
  await page.locator('.chip-pair').getByText('Device').click()
  await expect(page.locator('.toast.error')).toContainText('Stop the recording')
  await page.click('#rec-btn')
  await expect(page.locator('.toast')).toContainText(/Saved VoiceNote_/, { timeout: 15_000 })
  const who = await page.locator('#live-lines .who').allTextContents()
  expect(who.length).toBeGreaterThan(0)
  expect(new Set(who)).toEqual(new Set(['You']))
})

test('pane tabs hide and show panes, keep one showing, and are remembered', async () => {
  const tab = (name: string) => page.locator('.toolbar .panels .tab', { hasText: name })
  await tab('Meters').click()
  await expect(page.locator('[data-pane="meters"]')).toHaveCount(0)
  await tab('Source').click()
  await tab('Live transcript').click()
  await expect(page.locator('[data-pane="transcript"]')).toBeVisible()
  await restart()
  await expect(page.locator('[data-pane="meters"]')).toHaveCount(0)
  await expect(page.locator('[data-pane="source"]')).toHaveCount(0)
  await page.locator('.toolbar .panels .tab', { hasText: 'Meters' }).click()
  await expect(page.locator('[data-pane="meters"]')).toBeVisible()
})

test('library: collections, search, rename, pin and delete', async () => {
  await goPage(page, 'library')
  const rows = page.locator('.grid tbody tr')
  await expect(rows).toHaveCount(10)
  await page.getByRole('button', { name: /Voice notes/ }).click()
  await expect(rows).toHaveCount(3)
  await page.getByRole('button', { name: /All transcripts/ }).click()
  await page.fill('input[aria-label="Search transcripts"]', 'hosting')
  await expect(rows).toHaveCount(1)
  await rows.first().click()
  await page.fill('input[aria-label="Search transcripts"]', '')

  await page.getByRole('button', { name: 'Rename' }).click()
  await page.fill('#rename-input', 'Hosting quote, final')
  await page.keyboard.press('Enter')
  await expect(page.locator('.details-name b')).toHaveText('Hosting quote, final')
  await expect(rows.filter({ hasText: 'Hosting quote, final' })).toHaveCount(1)

  const pinned = page.getByRole('button', { name: /Pinned/ })
  await expect(pinned.locator('.n')).toHaveText('3')
  await page.getByRole('button', { name: 'Pin', exact: true }).click()
  await expect(pinned.locator('.n')).toHaveText('4')

  await page.getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByRole('button', { name: 'Click again to delete' })).toBeVisible()
  await page.getByRole('button', { name: 'Click again to delete' }).click()
  await expect(rows.filter({ hasText: 'Hosting quote, final' })).toHaveCount(0)
  await expect(rows).toHaveCount(9)
})

test('review: speakers, marks and find', async () => {
  await goPage(page, 'review')
  await expect(page.getByText('Pick a transcript to read.')).toBeVisible()
  await page.getByRole('button', { name: 'Go to library' }).click()
  await page.locator('.grid tbody tr', { hasText: 'Squad ops debrief' }).dblclick()
  await expect(page.locator('.spk')).toHaveCount(2)
  await expect(page.locator('.markrow')).toHaveCount(3)
  await page.fill('#find', 'spawn')
  await expect(page.locator('.pane-head .tag', { hasText: 'match' })).toHaveText('5 matches')
  await expect(page.locator('#review-lines mark')).toHaveCount(5)
  await expect(page.locator('#review-lines mark.cur')).toHaveCount(1)
})

test('share: unlocking needs the file and the whole token', async () => {
  await goPage(page, 'share')
  await expect(page.locator('.grid tbody tr').first()).toBeVisible()
  await page.locator('[data-pane="unlock"] button[type="submit"]').click()
  await expect(page.locator('.error')).toHaveText('Choose or drop the .asenc file first.')

  await stubDialogs('/shared/Discord_01OCT26_100000.asenc')
  await page.getByRole('button', { name: 'Choose file' }).click()
  await expect(page.locator('.drop b')).toHaveText('Discord_01OCT26_100000.asenc')
  await page.fill('#token-input', 'too-short')
  await page.locator('[data-pane="unlock"] button[type="submit"]').click()
  await expect(page.locator('.error')).toContainText("doesn't open this file")

  await page.fill('#token-input', TOKEN)
  await page.locator('[data-pane="unlock"] button[type="submit"]').click()
  await expect(page.locator('.toast')).toContainText('Unlocked Discord_01OCT26_100000')
  await expect(page.locator('.grid tbody tr', { hasText: 'Discord_01OCT26_100000' })).toContainText('From someone else')
  await goPage(page, 'library')
  await expect(page.getByRole('button', { name: /Shared with me/ }).locator('.n')).toHaveText('2')
})

test('plugins: turn one on, and an incompatible one stays off', async () => {
  await goPage(page, 'plugins')
  await page.getByRole('button', { name: /Example Extension/ }).click()
  await page.click('#plugin-enabled')
  await expect(page.locator('#plugin-enabled')).toHaveAttribute('aria-checked', 'true')
  await expect(page.locator('.log')).toContainText('Example Extension enabled')
  await expect(page.locator('#plugin-status')).toContainText('Enabled')
  await expect(page.locator('#plugin-configure')).toBeDisabled()
  await page.getByRole('button', { name: /Meeting Summaries/ }).click()
  await expect(page.locator('#plugin-enabled')).toBeDisabled()
  await expect(page.locator('#plugin-status')).toContainText('Incompatible')
  await expect(page.locator('#plugin-status')).toContainText('Needs plugin API 2')
  await page.getByRole('button', { name: /Room Recorder/ }).click()
  await expect(page.locator('[data-pane="plugin"] .badge')).toHaveText('example.room-recorder · 1.2.0')
  await expect(page.locator('#plugin-configure')).toBeEnabled()
})

test('plugins: the folder beside the app opens, and the list can be read again', async () => {
  await goPage(page, 'plugins')
  const dir = join(userData, 'plugins')
  await expect(page.locator('#plugins-dir')).toHaveText(dir)
  await app.evaluate(({ shell }) => {
    const opened: string[] = []
    ;(globalThis as unknown as { opened: string[] }).opened = opened
    shell.openPath = (async (p: string) => {
      opened.push(p)
      return ''
    }) as typeof shell.openPath
  })
  await page.click('#plugins-folder')
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)).toEqual([dir])
  await page.click('#plugins-refresh')
  await expect(page.getByRole('button', { name: /Example Extension/ })).toBeVisible()
})

test('themes restyle the app with readable text and never touch the icon', async () => {
  await page.click('[aria-label="Settings"]')
  await page.getByRole('button', { name: 'Appearance' }).click()
  for (const t of BUILTIN_THEMES) {
    await page.click(`[data-theme-id="${t.id}"]`)
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim())).toBe(t.tokens.bg)
    const [fg, bg] = await page.evaluate(() => {
      const s = getComputedStyle(document.querySelector('.pane') as Element)
      return [getComputedStyle(document.body).color, s.backgroundColor]
    })
    const rgb = (c: string): [number, number, number] => c.match(/\d+/g)!.slice(0, 3).map(Number) as [number, number, number]
    expect(contrast(rgb(fg), rgb(bg)), t.id).toBeGreaterThanOrEqual(7)
    await expect(page.locator('.brand .tile')).toHaveAttribute('fill', ICON.tile)
  }
  await page.click('[data-accent="120"]')
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim())).not.toBe('')
  const before = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim())
  await page.locator('#hue').fill('280')
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim())).not.toBe(before)
  await expect(page.locator('.brand .mark')).toHaveAttribute('stroke', ICON.mark)
})

test('a duplicated theme can be edited, and is still there after a restart', async () => {
  await page.click('[aria-label="Settings"]')
  await page.getByRole('button', { name: 'Appearance' }).click()
  await page.click('[data-theme-id="dark"]')
  await page.click('#theme-duplicate')
  await expect(page.locator('.theme-btn.sel')).toContainText('Dark copy')
  await page.locator('input[data-token="bg"]').fill('#123456')
  await page.fill('#theme-name', 'Night ops')
  await page.locator('input[data-token="fg"]').focus() // blur saves the name
  await expect(page.locator('.theme-btn.sel')).toContainText('Night ops')
  await restart()
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim())).toBe('#123456')
})

test('themes export to a file and import back', async () => {
  const dir = tmpDir('scribe-theme-')
  const file = join(dir, 'Dark.scribetheme.json')
  await stubDialogs(null, file)
  await page.click('[aria-label="Settings"]')
  await page.getByRole('button', { name: 'Appearance' }).click()
  await page.click('[data-theme-id="dark"]')
  await page.getByRole('button', { name: 'Export' }).click()
  await expect(page.locator('.toast')).toContainText('Saved Dark.scribetheme.json')
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  expect(saved).toMatchObject({ format: 'voxworks-theme', name: 'Dark' })
  expect(saved.id).toBeUndefined()

  await stubDialogs(file)
  await page.getByRole('button', { name: 'Import' }).click()
  await expect(page.locator('.toast')).toContainText('Imported the “Dark” theme.')
  await expect(page.locator('.theme-btn')).toHaveCount(4)
})

test('settings: the segment length stays within 3 to 60 seconds', async () => {
  await page.click('[aria-label="Settings"]')
  await page.fill('#set-chunk', '2')
  await page.locator('#set-model').focus()
  await expect(page.locator('#set-chunk')).toHaveValue('3')
  await page.keyboard.press('Escape')
  await expect(page.locator('.segbar .cap')).toContainText('Segments of 3 s')
})

test('the engine restarts after it crashes', async () => {
  const first = await page.evaluate(() => window.scribe.engine.info())
  expect(first.state).toBe('ready')
  process.kill(first.pid!)
  await expect.poll(async () => (await page.evaluate(() => window.scribe.engine.info())).pid, { timeout: 15_000 }).not.toBe(first.pid)
  await expect.poll(async () => (await page.evaluate(() => window.scribe.engine.info())).state, { timeout: 15_000 }).toBe('ready')
  await expect(page.locator('.engine-notice')).toHaveCount(0)
  await startCall()
  await page.click('#rec-btn')
})

test('a locked transcript is unlocked from the Library, then opens', async () => {
  await goPage(page, 'library')
  const row = page.locator('.grid tbody tr', { hasText: 'Strategy call' })
  await expect(row).toContainText('Locked')
  // Its length isn't known until it's unlocked, and it isn't being recorded: a dash, never Live or "Recording".
  await expect(row.locator('td').nth(5)).toHaveText('—')
  await expect(row).not.toContainText('Live')
  await row.click()
  await expect(page.locator('[data-pane="details"]')).toContainText('Not on this PC')
  await expect(page.locator('[data-pane="details"] .meta-row', { hasText: 'Length' }).locator('dd')).toHaveText('Unknown until unlocked')
  await page.locator('[data-pane="details"]').getByRole('button', { name: 'Unlock' }).click()
  await expect(page.locator('.drop b')).toHaveText(/^Zoom_.*\.asenc$/)
  await page.fill('#token-input', TOKEN)
  await page.locator('[data-pane="unlock"] button[type="submit"]').click()
  await expect(page.locator('.toast')).toContainText('Unlocked Strategy call')
  await goPage(page, 'library')
  await page.locator('.grid tbody tr', { hasText: 'Strategy call' }).dblclick()
  await expect(page.locator('#review-lines')).toContainText('Thanks for sending the token separately.')
})

test('exports save where the person picks', async () => {
  const dir = tmpDir('scribe-export-')
  await goPage(page, 'library')
  await page.locator('.grid tbody tr', { hasText: 'Squad ops debrief' }).dblclick()
  for (const format of ['md', 'txt', 'srt']) {
    const dest = join(dir, `debrief.${format}`)
    await stubDialogs(null, dest)
    await page.click(`[data-export="${format}"]`)
    await expect(page.locator('.toast')).toContainText(`Saved debrief.${format}`)
  }
  expect(readFileSync(join(dir, 'debrief.txt'), 'utf8')).toContain('Call: Right, last two things on the list')
  expect(readFileSync(join(dir, 'debrief.srt'), 'utf8')).toMatch(/^1\n00:12:58,000 --> /)
  expect(readFileSync(join(dir, 'debrief.md'), 'utf8')).toMatch(/^## Transcript \u2014 /)
})
