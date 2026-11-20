import { describe, expect, it, vi } from 'vitest'
import { join } from 'path'
import { DemoEngine } from '../../src/demo-engine/demo'
import { SYSTEM_OUTPUT, type CaptureArgs, type EngineEvent, type TranscriptMeta } from '@shared/protocol'

function engine(): { e: DemoEngine; events: EngineEvent[] } {
  const events: EngineEvent[] = []
  const e = new DemoEngine((ev) => events.push(ev), { speed: 200, folder: '/docs/VoxWorks', random: () => 0.5 })
  return { e, events }
}
async function ok<T>(p: Promise<{ ok: true; result: unknown } | { ok: false; error: { code: string } }>): Promise<T> {
  const r = await p
  if (!r.ok) throw new Error(`failed: ${r.error.code}`)
  return r.result as T
}
async function code(p: Promise<{ ok: boolean; error?: { code: string } }>): Promise<string | undefined> {
  return (await p).error?.code
}
const args = (over: Partial<CaptureArgs> = {}): CaptureArgs => ({
  mode: 'device', target: 'Discord.exe', mic: true, chunk_seconds: 3, model: 'small', keep_audio: false, encrypted: true,
  consent_at: new Date().toISOString(), folder: '/docs/VoxWorks', ...over
})
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('demo engine', () => {
  it('says it is the demo', async () => {
    const { e } = engine()
    expect(await ok(e.handle('hello', {}))).toMatchObject({ demo: true, api_version: 1 })
    expect(await code(e.handle('nope', {}))).toBe('unknown_command')
  })

  it('needs the "told everyone" confirmation for a call, but not for a voice note', async () => {
    const { e } = engine()
    expect(await code(e.handle('capture.start', args({ consent_at: null })))).toBe('consent_required')
    expect(await code(e.handle('capture.start', args({ target: 'Gone.exe' })))).toBe('target_gone')
    await ok(e.handle('capture.start', args({ mode: 'notes', target: null, consent_at: null })))
    await ok(e.handle('capture.stop', {}))
    e.dispose()
  })

  it('never dates a sample transcript in the future, even just after midnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const now = new Date(2026, 9, 16, 1, 0, 0)
      vi.setSystemTime(now)
      const { e } = engine()
      const lib = await ok<TranscriptMeta[]>(e.handle('library.list', { folder: '/docs/VoxWorks' }))
      expect(lib.length).toBeGreaterThan(0)
      expect(lib.filter((m) => new Date(m.recorded).getTime() > now.getTime()).map((m) => m.name)).toEqual([])
      e.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('records a call: segments, lines, a mark, and a saved transcript at the top of the library', async () => {
    const { e, events } = engine()
    const started = await ok<{ path: string }>(e.handle('capture.start', args()))
    expect(started.path).toMatch(/Discord_\d{2}[A-Z]{3}\d{2}_\d{6}\.asenc$/)
    expect(await code(e.handle('capture.start', args()))).toBe('busy')
    await sleep(80)
    const mark = await ok<{ t: number }>(e.handle('capture.mark', { label: 'Decision' }))
    expect(mark.t).toBeGreaterThanOrEqual(0)
    const meta = await ok<TranscriptMeta>(e.handle('capture.stop', {}))
    expect(meta.seconds).toBeGreaterThan(0)
    expect(meta.words).toBeGreaterThan(0)
    expect(events.some((x) => x.event === 'line')).toBe(true)
    expect(events.some((x) => x.event === 'levels')).toBe(true)
    expect(events.filter((x) => x.event === 'status').map((x) => (x as { state: string }).state)).toEqual(['starting', 'recording', 'stopping', 'idle'])
    const saved = events.find((x) => x.event === 'saved') as { meta: TranscriptMeta }
    expect(saved.meta.path).toBe(started.path)
    const lib = await ok<TranscriptMeta[]>(e.handle('library.list', { folder: '/docs/VoxWorks' }))
    expect(lib[0].path).toBe(started.path)
    const read = await ok<{ marks: { label: string }[]; lines: unknown[] }>(e.handle('transcript.read', { path: started.path }))
    expect(read.marks.map((m) => m.label)).toEqual(['Decision'])
    expect(read.lines.length).toBeGreaterThan(0)
  })

  it('STOP while starting cancels: idle at once, nothing in the library, and a new recording can start', async () => {
    const { e, events } = engine()
    const start = e.handle('capture.start', args())
    expect(await code(e.handle('capture.stop', {}))).toBe('cancelled')
    expect(await code(start)).toBe('cancelled')
    expect(events.filter((x) => x.event === 'status').map((x) => (x as { state: string }).state)).toEqual(['starting', 'idle'])
    const path = (events.find((x) => x.event === 'status') as { path: string }).path
    const lib = await ok<TranscriptMeta[]>(e.handle('library.list', { folder: '/docs/VoxWorks' }))
    expect(lib.map((m) => m.path)).not.toContain(path)
    await ok(e.handle('capture.start', args()))
    await ok(e.handle('capture.stop', {}))
  })

  it('labels every line You in a voice note, and leaves out You when the microphone is off', async () => {
    const a = engine()
    await ok(a.e.handle('capture.start', args({ mode: 'notes', target: null, consent_at: null })))
    await sleep(60)
    await ok(a.e.handle('capture.stop', {}))
    const notes = a.events.filter((x) => x.event === 'line') as { speaker: string }[]
    expect(notes.length).toBeGreaterThan(0)
    expect(new Set(notes.map((l) => l.speaker))).toEqual(new Set(['you']))

    const b = engine()
    await ok(b.e.handle('capture.start', args({ mic: false, target: SYSTEM_OUTPUT })))
    await sleep(60)
    await ok(b.e.handle('capture.stop', {}))
    const call = b.events.filter((x) => x.event === 'line') as { speaker: string }[]
    expect(call.length).toBeGreaterThan(0)
    expect(call.every((l) => l.speaker === 'call')).toBe(true)
  })

  it('unlocks a shared file only with a full token', async () => {
    const { e } = engine()
    expect(await code(e.handle('share.unlock', { path: '/x/notes.md', token: 'x'.repeat(43) }))).toBe('not_asenc')
    expect(await code(e.handle('share.unlock', { path: '/x/Discord_01OCT26_100000.asenc', token: 'short' }))).toBe('bad_token')
    const meta = await ok<TranscriptMeta>(e.handle('share.unlock', { path: '/x/Discord_01OCT26_100000.asenc', token: 'x'.repeat(43) }))
    expect(meta).toMatchObject({ shared: true, source: 'Shared file', kind: 'call' })
    const vault = await ok<{ name: string; origin: string }[]>(e.handle('vault.list', {}))
    expect(vault.find((v) => v.name === meta.name)?.origin).toBe('shared')
  })

  it('renames, pins and deletes', async () => {
    const { e } = engine()
    const [first] = await ok<TranscriptMeta[]>(e.handle('library.list', { folder: '/docs/VoxWorks' }))
    expect(await code(e.handle('transcript.rename', { path: first.path, name: '   ' }))).toBe('bad_name')
    expect((await ok<TranscriptMeta>(e.handle('transcript.rename', { path: first.path, name: 'Renamed' }))).name).toBe('Renamed')
    expect((await ok<TranscriptMeta>(e.handle('transcript.pin', { path: first.path, pinned: false }))).pinned).toBe(false)
    await ok(e.handle('transcript.delete', { path: first.path }))
    expect(await code(e.handle('transcript.read', { path: first.path }))).toBe('not_found')
  })

  it("won't enable a plugin that needs a newer plugin API", async () => {
    const { e } = engine()
    expect(await code(e.handle('plugins.enable', { id: 'meeting.summaries' }))).toBe('plugin_incompatible')
    expect((await ok<{ enabled: boolean }>(e.handle('plugins.enable', { id: 'example.extension' }))).enabled).toBe(true)
  })

  it('moves the sample library to the folder the app uses', async () => {
    const { e } = engine()
    const lib = await ok<TranscriptMeta[]>(e.handle('library.list', { folder: '/elsewhere' }))
    expect(lib.filter((m) => !m.shared).every((m) => m.path.startsWith(join('/elsewhere', 'x').slice(0, -1)))).toBe(true)
  })
})
