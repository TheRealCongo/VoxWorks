/** What the Spine frame (Spine.tsx) shares with the pages: the elapsed clock, the engine notice and the toast. */
import { restartEngine } from '../actions'
import { useStore } from '../store'
import { Glyph } from './Glyph'

/**
 * Seconds of audio recorded so far, from the engine's segment events, so the clock matches the times on the lines.
 * Segments still recording or being transcribed count their audio; done segments carry their transcription time instead.
 */
export function useElapsed(): number {
  const chunk = useStore((s) => s.settings.chunkSeconds)
  const active = useStore((s) => s.rec.state !== 'idle')
  const queue = useStore((s) => s.queue)
  if (!active) return 0
  return queue.reduce((t, q) => (q.state === 'done' ? t : Math.max(t, (q.n - 1) * chunk + q.seconds)), 0)
}

/** Shown when the engine isn't ready: starting, restarting after a crash, or stopped for good. */
export function EngineNotice(): React.JSX.Element | null {
  const engine = useStore((s) => s.engine)
  if (engine.state === 'ready') return null
  const text =
    engine.state === 'starting' ? 'Starting the engine…' : engine.state === 'restarting' ? `Restarting the engine. ${engine.error ?? ''}` : engine.state === 'failed' ? (engine.error ?? 'The engine stopped.') : 'The engine is stopped.'
  return (
    <div className={`engine-notice ${engine.state}`} role="status">
      <span>{text}</span>
      {(engine.state === 'failed' || engine.state === 'stopped') && (
        <button type="button" className="btn sm outline" onClick={() => void restartEngine()}>
          <Glyph name="restart" />
          Restart engine
        </button>
      )}
    </div>
  )
}

export function ToastView(): React.JSX.Element | null {
  const toast = useStore((s) => s.toast)
  if (!toast) return null
  return (
    <div key={toast.id} className={`toast ${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'}>
      {toast.text}
    </div>
  )
}
