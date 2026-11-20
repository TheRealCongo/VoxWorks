/**
 * The welcome tour the first time VoxWorks ever opens (never the changelog), then the first-run setup (where transcripts
 * go, AutoScript's folder and tokens), the same first run when BaseWorks installed VoxWorks, and what's new after an
 * update.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { compareVersions, parseChangelog, parseWelcome } from '../../src/shared/changelog'
import { VERSION, close, goPage, launch, ready, tmpDir } from './helpers'

let app: ElectronApplication | null = null
let page: Page

test.afterEach(async () => {
  if (app) await close(app)
  app = null
})

const settingsOf = (userData: string): Record<string, unknown> => JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8'))
/** settings.json once the app has written it; empty before. */
const savedSettings = (userData: string): Record<string, unknown> => (existsSync(join(userData, 'settings.json')) ? settingsOf(userData) : {})

/** BaseWorks' VoxWorks.settings.json, byte order mark first as Windows PowerShell writes it. */
const TOUR = parseWelcome(readFileSync(join(__dirname, '../../WELCOME.md'), 'utf8'))

/** The welcome tour, which comes first on a fresh profile; skipped with SKIP TOUR or Esc. */
async function skipTour(page: Page, how: 'button' | 'esc' = 'button'): Promise<void> {
  const tour = page.getByRole('dialog', { name: 'Welcome to VoxWorks' })
  await expect(tour).toBeVisible()
  if (how === 'esc') await page.keyboard.press('Escape')
  else await page.click('#tour-skip')
  await expect(tour).toBeHidden()
}

function launcherFile(dataFolder: string): string {
  const file = join(tmpDir('scribe-launcher-'), 'VoxWorks.settings.json')
  writeFileSync(file, `\uFEFF${JSON.stringify({ ManagedBy: 'BaseWorks', DataFolder: dataFolder })}`)
  return file
}

test("first open: the welcome tour, not the changelog; skipped, it's recorded and the setup follows", async () => {
  const userData = tmpDir('scribe-first-')
  ;({ app, page } = await launch(userData, {}, { firstRun: true }))
  await ready(page)
  const tour = page.getByRole('dialog', { name: 'Welcome to VoxWorks' })
  await expect(tour).toBeVisible()
  await expect(page.locator('#setup')).toHaveCount(0)
  await expect(page.locator('[data-version]')).toHaveCount(0)
  await expect(tour.locator('#tour-step')).toHaveText(`1 of ${TOUR.length}`)
  await expect(tour.locator('#tour-heading')).toHaveText(TOUR[0].heading)
  await expect(tour.locator('#tour-back')).toHaveCount(0)
  await page.click('#tour-next')
  await expect(tour.locator('#tour-step')).toHaveText(`2 of ${TOUR.length}`)
  await expect(tour.locator('#tour-heading')).toHaveText(TOUR[1].heading)
  await page.click('#tour-back')
  await expect(tour.locator('#tour-step')).toHaveText(`1 of ${TOUR.length}`)
  expect(savedSettings(userData).lastSeenVersion ?? null).toBeNull()
  await page.click('#tour-skip')
  await expect(tour).toBeHidden()
  await expect.poll(() => savedSettings(userData).lastSeenVersion).toBe(VERSION)
  await expect(page.getByRole('dialog', { name: 'Where should transcripts be saved?' })).toBeVisible()
})

test("first run: asks where transcripts go, offers AutoScript's folder and tokens, after the tour", async () => {
  const autoscript = tmpDir('scribe-as-')
  const data = tmpDir('autoscript-data-')
  mkdirSync(join(data, 'transcripts'))
  writeFileSync(join(autoscript, 'config.json'), JSON.stringify({ data_dir: data }))
  writeFileSync(join(autoscript, 'transcript-tokens.json'), JSON.stringify({ a: 'x', b: 'y' }))
  const userData = tmpDir('scribe-first-')
  ;({ app, page } = await launch(userData, { SCRIBE_AUTOSCRIPT_DIR: autoscript }, { firstRun: true }))
  await ready(page)
  await skipTour(page, 'esc')

  const setup = page.getByRole('dialog', { name: 'Where should transcripts be saved?' })
  await expect(setup).toBeVisible()
  await expect(setup.locator('.choice .lbl')).toHaveText(['Documents', "AutoScript's folder", 'Another folder…'])
  await expect(setup.locator('[data-choice="documents"]')).toHaveAttribute('aria-checked', 'true')
  await expect(setup.locator('[data-choice="autoscript"] .path')).toHaveText(join(data, 'transcripts'))
  await expect(setup.locator('#setup-tokens')).toContainText("Copy AutoScript's 2 saved tokens")
  // It has to be answered: Escape and clicking outside leave it open.
  await page.keyboard.press('Escape')
  await page.mouse.click(5, 5)
  await expect(setup).toBeVisible()

  await setup.locator('[data-choice="autoscript"]').click()
  await page.click('#setup-go')
  // No welcome or changelog after it: the tour was the welcome.
  await expect(setup).toBeHidden()
  await expect(page.locator('.popup')).toHaveCount(0)
  await expect(page.locator('.toast')).toContainText('AutoScript')
  await expect.poll(() => savedSettings(userData)).toMatchObject({ folder: join(data, 'transcripts'), setupDone: true, lastSeenVersion: VERSION })

  await close(app)
  ;({ app, page } = await launch(userData, { SCRIBE_AUTOSCRIPT_DIR: autoscript }, { firstRun: true }))
  await ready(page)
  await expect(page.locator('.popup')).toHaveCount(0)
})

test('first run without AutoScript: the whole tour to GET STARTED, then Documents or a folder you pick', async () => {
  const userData = tmpDir('scribe-first-')
  ;({ app, page } = await launch(userData, {}, { firstRun: true }))
  await ready(page)
  for (let i = 0; i < TOUR.length - 1; i++) {
    await expect(page.locator('#tour-step')).toHaveText(`${i + 1} of ${TOUR.length}`)
    await expect(page.locator('#tour-next')).toHaveText('Next')
    await page.click('#tour-next')
  }
  await expect(page.locator('#tour-heading')).toHaveText(TOUR[TOUR.length - 1].heading)
  await expect(page.locator('#tour-next')).toHaveText('Get started')
  await page.click('#tour-next')
  await expect(page.locator('#tour')).toHaveCount(0)
  const setup = page.getByRole('dialog', { name: 'Where should transcripts be saved?' })
  await expect(setup.locator('.choice .lbl')).toHaveText(['Documents', 'Another folder…'])
  await expect(setup.locator('#setup-tokens')).toHaveCount(0)
  const picked = tmpDir('scribe-picked-')
  await app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as typeof dialog.showOpenDialog
  }, picked)
  await setup.locator('[data-choice="other"]').click()
  await expect(setup.locator('[data-choice="other"]')).toHaveAttribute('aria-checked', 'true')
  await expect(setup.locator('[data-choice="other"] .path')).toHaveText(picked)
  await page.click('#setup-go')
  await page.keyboard.press('Escape')
  await expect(page.locator('.popup')).toHaveCount(0)
  expect(settingsOf(userData)).toMatchObject({ folder: picked, setupDone: true, lastSeenVersion: VERSION })
})

test("installed by BaseWorks: transcripts go to its folder without asking, and AutoScript's tokens are offered", async () => {
  const autoscript = tmpDir('scribe-as-')
  const asData = tmpDir('autoscript-data-')
  mkdirSync(join(asData, 'transcripts'))
  writeFileSync(join(autoscript, 'config.json'), JSON.stringify({ data_dir: asData }))
  writeFileSync(join(autoscript, 'transcript-tokens.json'), JSON.stringify({ a: 'x', b: 'y' }))
  const data = tmpDir('scribe-suite-')
  const userData = tmpDir('scribe-first-')
  ;({ app, page } = await launch(userData, { SCRIBE_AUTOSCRIPT_DIR: autoscript, SCRIBE_LAUNCHER_SETTINGS: launcherFile(data) }, { firstRun: true }))
  await ready(page)
  await skipTour(page)

  const setup = page.getByRole('dialog', { name: "Copy AutoScript's tokens?" })
  await expect(setup).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Where should transcripts be saved?' })).toHaveCount(0)
  await expect(setup.locator('.choice')).toHaveCount(0)
  await expect(setup.locator('#setup-suite-folder')).toHaveText(data)
  await expect(setup.locator('#setup-tokens')).toContainText("Copy AutoScript's 2 saved tokens")
  await page.keyboard.press('Escape')
  await expect(setup).toBeVisible()

  await page.click('#setup-go')
  await expect(setup).toBeHidden()
  await expect(page.locator('.popup')).toHaveCount(0)
  await expect(page.locator('.toast')).toContainText('AutoScript')
  await expect.poll(() => savedSettings(userData)).toMatchObject({ folder: data, setupDone: true, lastSeenVersion: VERSION })

  // The library lists the BaseWorks folder.
  await goPage(page, 'library')
  const file = page.locator('[data-pane="details"] .clip')
  await expect(file).toBeVisible()
  expect((await file.getAttribute('title'))?.startsWith(join(data, ''))).toBe(true)
})

test('installed by BaseWorks, without AutoScript tokens: straight to the tour, and a folder you pick later wins', async () => {
  // A folder that isn't there yet, so watching it shows: the watch makes it.
  const data = join(tmpDir('scribe-suite-'), 'VoxWorks')
  const launcher = launcherFile(data)
  const userData = tmpDir('scribe-first-')
  ;({ app, page } = await launch(userData, { SCRIBE_LAUNCHER_SETTINGS: launcher }, { firstRun: true }))
  await ready(page)
  await expect(page.locator('#tour')).toBeVisible()
  await expect(page.locator('#setup')).toHaveCount(0)
  await expect.poll(() => savedSettings(userData)).toMatchObject({ folder: data, setupDone: true })
  await expect.poll(() => existsSync(data)).toBe(true)
  await skipTour(page)
  await expect(page.locator('.popup')).toHaveCount(0)
  await expect.poll(() => savedSettings(userData).lastSeenVersion).toBe(VERSION)

  // Settings › General › Transcripts folder › CHANGE still works, and the launcher's file doesn't override it again.
  const picked = tmpDir('scribe-picked-')
  await app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as typeof dialog.showOpenDialog
  }, picked)
  await page.click('[aria-label="Settings"]')
  await expect(page.locator('#set-folder')).toHaveText(data)
  await page.getByRole('button', { name: 'Change', exact: true }).click()
  await expect(page.locator('#set-folder')).toHaveText(picked)
  await expect.poll(() => savedSettings(userData).folder).toBe(picked)
  await close(app)
  ;({ app, page } = await launch(userData, { SCRIBE_LAUNCHER_SETTINGS: launcher }, { firstRun: true }))
  await ready(page)
  await expect(page.locator('.popup')).toHaveCount(0)
  await page.click('[aria-label="Settings"]')
  await expect(page.locator('#set-folder')).toHaveText(picked)
})

test("after an update, what's new shows once, with only the new version's notes", async () => {
  const previous = parseChangelog(readFileSync(join(__dirname, '../../CHANGELOG.md'), 'utf8')).find((e) => compareVersions(e.version, VERSION) < 0)
  expect(previous).toBeTruthy()
  const userData = tmpDir('scribe-upd-')
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ setupDone: true, lastSeenVersion: previous?.version }))
  ;({ app, page } = await launch(userData))
  await ready(page)
  const whatsNew = page.getByRole('dialog', { name: `WHAT'S NEW IN VOXWORKS ${VERSION}` })
  await expect(whatsNew).toBeVisible()
  await expect(whatsNew.locator('[data-version]')).toHaveCount(1)
  await expect(whatsNew.locator('[data-version]')).toHaveAttribute('data-version', VERSION)
  await expect(whatsNew.locator('[data-version] li').first()).toBeVisible()
  await expect(whatsNew.locator('button')).toHaveCount(1)
  // Seen as soon as it shows: closing the app without answering it doesn't bring it back.
  await expect.poll(() => savedSettings(userData).lastSeenVersion).toBe(VERSION)
  await close(app)
  ;({ app, page } = await launch(userData))
  await ready(page)
  await expect(page.locator('.popup')).toHaveCount(0)
})

test("after skipping versions, what's new lists each one since the last version seen", async () => {
  const userData = tmpDir('scribe-upd-')
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ setupDone: true, lastSeenVersion: '0.1.0' }))
  ;({ app, page } = await launch(userData))
  await ready(page)
  const welcome = page.getByRole('dialog', { name: `WHAT'S NEW IN VOXWORKS ${VERSION}` })
  await expect(welcome).toBeVisible()
  const shown = await welcome.locator('[data-version]').evaluateAll((els) => els.map((e) => e.getAttribute('data-version')))
  expect(shown[0]).toBe(VERSION)
  expect(shown).not.toContain('0.1.0')
  expect(shown).toContain('0.2.0')
  await expect(welcome.locator('li').first()).toBeVisible()
  await page.click('#welcome-go')
  await expect(welcome).toBeHidden()
  await expect.poll(() => settingsOf(userData).lastSeenVersion).toBe(VERSION)

  // Settings › General › What's new shows this version's notes again.
  await page.click('[aria-label="Settings"]')
  await page.click('#whats-new')
  const notes = page.getByRole('dialog', { name: "What's new" })
  await expect(notes.locator('[data-version]')).toHaveCount(1)
  await expect(notes.locator('.section-head')).toHaveText([VERSION])
})

test('settings from before the first-run setup count as set up, and get the tour (no version recorded yet)', async () => {
  const userData = tmpDir('scribe-old-')
  const folder = tmpDir('scribe-old-folder-')
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ folder }))
  ;({ app, page } = await launch(userData, {}, { firstRun: true }))
  await ready(page)
  await expect(page.getByRole('dialog', { name: 'Welcome to VoxWorks' })).toBeVisible()
  await expect(page.locator('[data-version]')).toHaveCount(0)
  await skipTour(page)
  await expect(page.locator('.popup')).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: 'Where should transcripts be saved?' })).toHaveCount(0)
})
