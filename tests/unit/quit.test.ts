/** BaseWorks' --quit (src/main/quit.ts): VoxWorks quits only once a recording in progress is stopped and saved. */
import { describe, expect, it } from 'vitest'
import { STOP_TIMEOUT_MS, stopForQuit } from '../../src/main/quit'

/** An engine whose capture.stop answers r, and which notes how it was called. */
function engine(r: { ok: true; result: unknown } | { ok: false; error: { code: string; message: string } }) {
  const calls: unknown[][] = []
  return { calls, call: async (...a: unknown[]) => (calls.push(a), r) } as never as { calls: unknown[][]; call: never }
}

describe('stopForQuit', () => {
  it('stops a recording in progress as STOP does, with time for the last segment, then lets VoxWorks quit', async () => {
    const e = engine({ ok: true, result: { path: 'C:\\T\\VoiceNote_1.asenc', seconds: 42 } })
    expect(await stopForQuit(e)).toBeNull()
    expect(e.calls).toEqual([['capture.stop', {}, STOP_TIMEOUT_MS]])
    expect(STOP_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000)
  })

  it('lets VoxWorks quit when nothing is recording, a recording was only starting, or there is no engine', async () => {
    expect(await stopForQuit(engine({ ok: false, error: { code: 'not_recording', message: "There's no recording to stop." } }))).toBeNull()
    expect(await stopForQuit(engine({ ok: false, error: { code: 'cancelled', message: 'The recording was cancelled before it started.' } }))).toBeNull()
    expect(await stopForQuit(engine({ ok: false, error: { code: 'engine_unavailable', message: "The engine isn't running." } }))).toBeNull()
  })

  it("keeps VoxWorks open when the recording can't be stopped and saved", async () => {
    const why = await stopForQuit(engine({ ok: false, error: { code: 'timeout', message: "The engine didn't answer capture.stop in time." } }))
    expect(why).toBe("BaseWorks asked VoxWorks to close, but the recording couldn't be stopped and saved (The engine didn't answer capture.stop in time.), so VoxWorks stays open.")
  })
})
