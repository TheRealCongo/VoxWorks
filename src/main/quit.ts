/**
 * However VoxWorks is closed (its window, BaseWorks' close request, or `VoxWorks.exe --quit`, which BaseWorks
 * also sends when VoxWorks is still running 4 s after its close request), a recording in progress is stopped and saved as
 * STOP does before the app exits (src/main/index.ts). With --quit, VoxWorks stays open rather than lose a recording it
 * can't stop and save. No Electron imports, so it is tested with plain Node (tests/unit/quit.test.ts).
 */
import type { EngineClient } from './engine'

export const QUIT_ARG = '--quit'

/**
 * How long a stop waits for the engine, from STOP (src/main/ipc.ts) or a quit: long enough for the segments not yet
 * transcribed, the one in progress included, to be transcribed and the file closed.
 */
export const STOP_TIMEOUT_MS = 120_000

/** Stops a recording in progress before quitting: null when VoxWorks may quit, else why --quit leaves it open. */
export async function stopForQuit(engine: Pick<EngineClient, 'call'>): Promise<string | null> {
  const r = await engine.call('capture.stop', {}, STOP_TIMEOUT_MS)
  // Saved, or there was nothing to save (a recording still starting, now cancelled; no recording; no engine).
  if (r.ok || ['cancelled', 'not_recording', 'engine_unavailable'].includes(r.error.code)) return null
  return `BaseWorks asked VoxWorks to close, but the recording couldn't be stopped and saved (${r.error.message}), so VoxWorks stays open.`
}
