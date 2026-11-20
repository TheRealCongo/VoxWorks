/**
 * Plugins page with two copies of one plugin, and one with a damaged manifest, on the real engine (the demo engine has
 * neither): the copy that isn't used says it is a duplicate you can delete, and the broken one says it can't be read.
 * Neither is described as needing a newer plugin API. Needs the engine's Python: engine/.venv or SCRIBE_PYTHON.
 */
import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { close, goPage, launch, ready, tmpDir } from './helpers'

const ROOT = join(__dirname, '../..')
const PYTHON = process.env.SCRIBE_PYTHON ?? join(ROOT, 'engine', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')

test.skip(!existsSync(PYTHON), `the engine's Python isn't set up (${PYTHON})`)

function copy(plugins: string, folder: string, name: string, shipped: boolean): void {
  const d = join(plugins, folder)
  mkdirSync(d, { recursive: true })
  writeFileSync(join(d, 'plugin.json'), JSON.stringify({ id: 'same.one', name, version: '1.0.0', api_version: 1, entry_point: 'plugin.py:Plugin', description: `${name} of the plugin` }))
  writeFileSync(join(d, 'plugin.py'), 'class Plugin:\n    def activate(self, context):\n        pass\n    def deactivate(self):\n        pass\n')
  if (shipped) writeFileSync(join(d, 'bundled-with-scribe.json'), JSON.stringify({ source: 'test' }))
}

test('a second copy of a plugin is listed as a duplicate to delete, and a damaged one as unreadable, never as needing a newer API', async () => {
  const userData = tmpDir('scribe-plugins-ud-')
  const work = tmpDir('scribe-plugins-')
  const plugins = join(userData, 'plugins')
  copy(plugins, 'AutoScript-Discord-Plugin', 'Old copy', false)
  copy(plugins, 'Example Plugin', 'Shipped copy', true)
  mkdirSync(join(plugins, 'broken'))
  writeFileSync(join(plugins, 'broken', 'plugin.json'), '{not json')
  const autoscript = join(work, 'AutoScript')
  mkdirSync(autoscript)
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ folder: join(work, 'Transcripts') }))
  const { app, page } = await launch(userData, { SCRIBE_ENGINE: 'python', SCRIBE_PYTHON: PYTHON, SCRIBE_INSECURE_VAULT: '1', SCRIBE_AUTOSCRIPT_DIR: autoscript })
  try {
    await ready(page)
    await goPage(page, 'plugins')
    const row = (name: string) => page.locator('.rowbtn', { hasText: name })
    await expect(row('Shipped copy')).toContainText('Off')

    await row('Old copy').click()
    await expect(page.locator('#plugin-status')).toContainText('Duplicate ID')
    await expect(page.locator('#plugin-status')).toContainText("VoxWorks ships this plugin now (folder 'Example Plugin'), so this copy isn't used. You can delete the folder 'AutoScript-Discord-Plugin'.")
    await expect(page.locator('#plugin-enabled')).toBeDisabled()
    await expect(row('Old copy')).toContainText('Duplicate')
    await expect(row('Old copy')).not.toContainText('API')
    await expect(page.locator('[data-pane="plugin"]')).not.toContainText('plugin API')

    await row('broken').click()
    await expect(page.locator('#plugin-status')).toContainText('Invalid manifest')
    await expect(row('broken')).not.toContainText('API')
    await expect(page.locator('[data-pane="plugin"]')).not.toContainText('plugin API')
  } finally {
    await close(app)
  }
})
