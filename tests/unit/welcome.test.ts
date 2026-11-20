/**
 * What the window opens with (src/renderer/actions.ts), with a stand-in for the main process: the welcome tour the
 * first time ever and never the changelog, the tour recorded when it is finished or skipped, then nothing, and What's
 * new after an update.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closePopup, endTour, init } from '../../src/renderer/actions'
import { get, set } from '../../src/renderer/store'
import { DEFAULT_SETTINGS, type AppSettings } from '../../src/shared/settings'
import type { LauncherSetup } from '../../src/shared/api'

const VERSION = '0.6.0'

function scribe(saved: Partial<AppSettings>, launcherSetup: LauncherSetup | null = null) {
  let settings: AppSettings = { ...DEFAULT_SETTINGS, folder: 'C:\\Transcripts', ...saved }
  const writes: Partial<AppSettings>[] = []
  const api = {
    version: async () => VERSION,
    settings: {
      get: async () => settings,
      set: vi.fn(async (patch: Partial<AppSettings>) => {
        writes.push(patch)
        settings = { ...settings, ...patch }
        return settings
      })
    },
    engine: { info: async () => ({ kind: 'demo', state: 'starting', pid: null, hello: null, error: null }), onEvent: () => () => {}, onInfo: () => () => {} },
    app: { launcherSetup: async () => launcherSetup, onFolderChanged: () => () => {} },
    agents: { url: async () => null }
  }
  ;(globalThis as unknown as { window: unknown }).window = { scribe: api }
  return { writes, saved: () => settings }
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

afterEach(() => {
  set({ popup: null, welcome: null })
  delete (globalThis as { window?: unknown }).window
})

describe('opening screen', () => {
  it('the first open ever shows the welcome tour before the first-run setup, never the changelog', async () => {
    const s = scribe({ lastSeenVersion: null, setupDone: false })
    await init()
    expect(get().popup).toBe('tour')
    expect(get().welcome).toBeNull()
    expect(s.writes).toEqual([])
    // Finishing it (GET STARTED) records this version; the setup comes next.
    endTour()
    await settle()
    expect(s.writes).toEqual([{ lastSeenVersion: VERSION }])
    expect(get().popup).toBe('setup')
  })

  it('a copy that never recorded a version (0.4, 0.5) gets the tour too; Esc skips it and records the version', async () => {
    const s = scribe({ lastSeenVersion: null, setupDone: true })
    await init()
    expect(get().popup).toBe('tour')
    closePopup()
    await settle()
    expect(s.saved().lastSeenVersion).toBe(VERSION)
    expect(get().popup).toBeNull()
    expect(get().welcome).toBeNull()
  })

  it('installed by BaseWorks: the tour, and no setup after it', async () => {
    const s = scribe({ lastSeenVersion: null, setupDone: false }, { folder: 'D:\\Suite\\VoxWorks', tokens: 0 })
    await init()
    expect(get().popup).toBe('tour')
    endTour()
    await settle()
    expect(s.saved()).toMatchObject({ folder: 'D:\\Suite\\VoxWorks', setupDone: true, lastSeenVersion: VERSION })
    expect(get().popup).toBeNull()
  })

  it('the next open shows nothing', async () => {
    const s = scribe({ lastSeenVersion: VERSION, setupDone: true })
    await init()
    expect(get().popup).toBeNull()
    expect(s.writes).toEqual([])
  })

  it("after an update, What's new as before, never the tour", async () => {
    const s = scribe({ lastSeenVersion: '0.5.0', setupDone: true })
    await init()
    await settle()
    expect(get().popup).toBe('welcome')
    expect(get().welcome).toEqual({ kind: 'update', since: '0.5.0' })
    expect(s.writes).toEqual([{ lastSeenVersion: VERSION }])
  })
})
