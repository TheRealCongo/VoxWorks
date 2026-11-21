import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

export interface Launched {
  app: ElectronApplication
  page: Page
  userData: string
}

export function tmpDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

export const VERSION = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8')).version as string

/** Marks the first-run setup and this version's welcome as done, keeping anything already in settings.json. */
function skipFirstRun(userData: string): void {
  const file = join(userData, 'settings.json')
  const s = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : {}
  if (!('setupDone' in s)) s.setupDone = true
  if (!('lastSeenVersion' in s)) s.lastSeenVersion = VERSION
  writeFileSync(file, JSON.stringify(s))
}

/**
 * Launches the built app (npm run build) with its own settings folder and a fast demo engine. The first-run setup and
 * the welcome screen are skipped unless firstRun is set. AutoScript's folder is an empty one unless env names one, and
 * ClipWorks has no agent.json: never this PC's real ones.
 */
export async function launch(userData?: string, env: Record<string, string> = {}, opts: { firstRun?: boolean } = {}): Promise<Launched> {
  const dir = userData ?? tmpDir('scribe-e2e-')
  if (!opts.firstRun) skipFirstRun(dir)
  const app = await electron.launch({
    args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', join(__dirname, '../../out/main/index.js'), `--user-data-dir=${dir}`],
    env: {
      ...process.env,
      SCRIBE_E2E: '1',
      SCRIBE_DEMO_SPEED: '8',
      SCRIBE_AUTOSCRIPT_DIR: tmpDir('scribe-autoscript-'),
      SCRIBE_STUDIO_AGENT: join(tmpDir('scribe-studio-'), 'agent.json'),
      ...env
    }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {})
  await page.waitForSelector('#app:not(.loading)')
  return { app, page, userData: dir }
}

/** Waits for the engine to answer hello and the first lists to load. */
export async function ready(page: Page): Promise<void> {
  await page.waitForSelector('#app[data-ready]', { timeout: 20_000 })
}

export async function goPage(page: Page, name: 'capture' | 'library' | 'review' | 'share' | 'plugins'): Promise<void> {
  await page.click(`[data-page-tab="${name}"]`)
}

export async function close(app: ElectronApplication): Promise<void> {
  await app.close().catch(() => {})
}
