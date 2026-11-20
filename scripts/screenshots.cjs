/**
 * Takes the showcase screenshots in docs/screenshots/ from the built app, on the demo engine, with a fresh settings
 * folder, at 1600 x 900 and twice the pixel density (3200 x 1800 files).
 * Usage: npm run screenshots (on Linux without a display: xvfb-run -a npm run screenshots)
 */
const { _electron } = require('@playwright/test')
const { mkdirSync, mkdtempSync, writeFileSync } = require('fs')
const { tmpdir } = require('os')
const { join } = require('path')

const root = join(__dirname, '..')
const outDir = join(root, 'docs', 'screenshots')
const W = 1600
const H = 900
let cdp = null

/** An AutoScript install for the first-run screen to find: its transcripts folder and two saved tokens. */
function fakeAutoScript() {
  const dir = mkdtempSync(join(tmpdir(), 'scribe-shots-as-'))
  const data = join(dir, 'AutoScript')
  mkdirSync(join(data, 'transcripts'), { recursive: true })
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ data_dir: data }))
  writeFileSync(join(dir, 'transcript-tokens.json'), JSON.stringify({ a: 'x', b: 'y' }))
  return dir
}

async function launch() {
  const app = await _electron.launch({
    args: ['--no-sandbox', join(root, 'out/main/index.js'), `--user-data-dir=${mkdtempSync(join(tmpdir(), 'scribe-shots-'))}`],
    env: { ...process.env, SCRIBE_E2E: '1', SCRIBE_DEMO_SPEED: '3', SCRIBE_AUTOSCRIPT_DIR: fakeAutoScript() }
  })
  const page = await app.firstWindow()
  // Twice the pixel density, through Chromium's device emulation (independent of the screen it runs on).
  cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: false })
  await page.waitForSelector('#app[data-ready]', { timeout: 30_000 })
  // Toasts are confirmations, not part of the design.
  await page.addStyleTag({ content: '.toast { display: none !important; }' })
  return { app, page }
}

async function shot(page, name) {
  await page.waitForTimeout(400)
  // Captured through DevTools, which keeps the 2x device scale (Playwright's own screenshot resets it).
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(outDir, `${name}.png`), Buffer.from(data, 'base64'))
  console.log(`docs/screenshots/${name}.png`)
}

async function theme(page, id) {
  await page.click('[aria-label="Settings"]')
  await page.getByRole('button', { name: 'APPEARANCE' }).click()
  await page.click(`[data-theme-id="${id}"]`)
  await page.keyboard.press('Escape')
}

;(async () => {
  mkdirSync(outDir, { recursive: true })
  const { app, page } = await launch()

  // A fresh settings folder: the welcome tour, then the first-run setup.
  await page.waitForSelector('#tour')
  await shot(page, '13-welcome')
  await page.click('#tour-skip')
  await page.waitForSelector('#setup .choice[data-choice="autoscript"]')
  await shot(page, '12-first-run')
  await page.click('#setup-go')
  await page.waitForSelector('#setup', { state: 'detached' })

  await page.getByRole('radio', { name: /Discord\.exe/ }).click()
  await page.click('#rec-btn')
  await shot(page, '02-before-you-record')
  await page.click('#consent-go')
  await page.waitForSelector('#live-lines .line:not(.pending) >> nth=3', { timeout: 30_000 })
  await page.keyboard.press('Control+m')
  await page.waitForSelector('#live-lines .line:not(.pending) >> nth=4', { timeout: 30_000 })
  await shot(page, '01-capture')
  await page.click('#rec-btn')
  await page.waitForSelector('#rec-btn:has-text("START RECORDING")', { timeout: 30_000 })

  await page.click('[data-page-tab="library"]')
  await page.locator('.grid tbody tr', { hasText: 'Squad ops debrief' }).click()
  await shot(page, '03-library')

  await page.locator('.grid tbody tr', { hasText: 'Squad ops debrief' }).dblclick()
  await page.fill('#find', 'spawn')
  await page.locator('#find').blur()
  await shot(page, '04-review')

  await page.click('#send-studio')
  await shot(page, '14-send-to-studio')
  await page.keyboard.press('Escape')

  await page.click('[data-page-tab="share"]')
  await shot(page, '05-share')

  await page.click('[data-page-tab="plugins"]')
  await shot(page, '06-plugins')

  await page.click('[aria-label="Settings"]')
  await shot(page, '07-settings-general')
  await page.getByRole('button', { name: 'APPEARANCE' }).click()
  await shot(page, '08-settings-appearance')
  await page.keyboard.press('Escape')

  await theme(page, 'paper')
  await page.click('[data-page-tab="library"]')
  await shot(page, '09-theme-paper')
  await theme(page, 'od-green')
  await page.click('[data-page-tab="review"]')
  await shot(page, '10-theme-od-green')
  await theme(page, 'midnight')
  await page.click('[data-page-tab="capture"]')
  await shot(page, '11-theme-midnight')

  await app.close()
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
