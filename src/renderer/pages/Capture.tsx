import { useEffect, useRef } from 'react'
import { consentStamp, dbfs, timecode } from '@shared/format'
import { SYSTEM_OUTPUT, type TranscriptLine } from '@shared/protocol'
import { fileName, mark, patchSettings, pickTarget, refreshTargets, requestStart, stop } from '../actions'
import { set, useStore } from '../store'
import { Empty, Pane, SectionHead, Tag, Toggle } from '../ui/bits'
import { useElapsed } from '../ui/Bars'
import { Glyph } from '../ui/Glyph'

export function Capture(): React.JSX.Element {
  return (
    <div className="page">
      <Pane page="capture" id="source" title="Source" width={280} head={<SourceTag />}>
        <Source />
      </Pane>
      <Pane page="capture" id="transcript" title="Live transcript" head={<TranscriptHead />}>
        <LiveLines />
        <Transport />
      </Pane>
      <Pane page="capture" id="meters" title="Meters" width={260}>
        <Meters />
      </Pane>
    </div>
  )
}

function SourceTag(): React.JSX.Element {
  const mode = useStore((s) => s.settings.mode)
  return (
    <>
      <span className="grow" />
      <Tag kind="acc">{mode === 'device' ? 'Device' : 'Note'}</Tag>
    </>
  )
}

function Source(): React.JSX.Element {
  const { mode, target, mic, keepAudio } = useStore((s) => s.settings)
  const targets = useStore((s) => s.targets)
  const busy = useStore((s) => s.rec.state !== 'idle')
  const consentAt = useStore((s) => s.rec.consentAt)
  const canCapture = useStore((s) => s.engine.hello?.capture !== false)
  return (
    <div className="pane-body pad stack">
      {!canCapture && <p className="demo-note">Recording works on Windows. Here you can still open, unlock and export transcripts.</p>}
      {mode === 'device' ? (
        <>
          <div className="lbl-row">
            <span className="lbl">Program to record</span>
            <button type="button" className="btn xs" onClick={() => void refreshTargets()} disabled={busy} title="Look for programs again">
              <Glyph name="restart" />
              Refresh
            </button>
          </div>
          <div className="rows" role="radiogroup" aria-label="Program to record">
            {targets.length === 0 && <p className="small">No programs found. Open the call or the app first, then refresh.</p>}
            {targets.map((t) => (
              <button key={t.name} type="button" role="radio" aria-checked={target === t.name} className={`rowbtn${target === t.name ? ' lit' : ''}`} disabled={busy} onClick={() => pickTarget(t.name)}>
                <Glyph name={t.name === SYSTEM_OUTPUT ? 'wave' : 'monitor'} />
                <span className="grow">{t.name === SYSTEM_OUTPUT ? 'Everything you hear' : t.name}</span>
                {t.isolatable ? <Tag kind="ok">On its own</Tag> : <Tag kind="warn">Asks first</Tag>}
              </button>
            ))}
          </div>
          <Toggle label="Include microphone (as You)" on={mic} disabled={busy} onChange={(v) => void patchSettings({ mic: v })} />
        </>
      ) : (
        <>
          <span className="lbl">Microphone</span>
          <div className="rows">
            <div className="rowbtn lit static">
              <Glyph name="mic" />
              <span className="grow">Default microphone</span>
              <Tag kind="ok">Only</Tag>
            </div>
          </div>
          <p className="small">Notes records only your microphone. Every line is labelled You, and no confirmation is needed.</p>
        </>
      )}
      <Toggle label="Keep audio chunks" on={keepAudio} disabled={busy} onChange={(v) => void patchSettings({ keepAudio: v })} />
      {mode === 'device' && (
        <>
          <span className="lbl">Before you record</span>
          {consentAt ? (
            <div className="consent">
              <b>Everyone was told</b>
              <span className="mono">{consentStamp(consentAt)}</span>
              <span className="small">Saved inside this transcript.</span>
            </div>
          ) : (
            <p className="small">Starting asks you to confirm that everyone on the call knows it is being transcribed. The time you confirm is saved in the transcript.</p>
          )}
        </>
      )}
    </div>
  )
}

function TranscriptHead(): React.JSX.Element {
  const rec = useStore((s) => s.rec)
  const follow = useStore((s) => s.follow)
  const demo = useStore((s) => s.engine.hello?.demo === true)
  return (
    <>
      {rec.state === 'recording' && (
        <Tag kind="rec">
          <span className="dot" /> Rec
        </Tag>
      )}
      {rec.path && rec.state !== 'idle' && <span className="badge">{fileName(rec.path)}</span>}
      {demo && <Tag kind="warn">Demo engine</Tag>}
      <span className="grow" />
      <button type="button" className={`chip${follow ? ' lit' : ''}`} aria-pressed={follow} onClick={() => set({ follow: !follow })}>
        <Glyph name="down" />
        Follow
      </button>
      <button type="button" className="btn sm outline" onClick={() => void mark()} disabled={rec.state !== 'recording'} title="Mark this moment (Ctrl M)">
        <Glyph name="flag" />
        Mark
      </button>
    </>
  )
}

/** The latest line at or before each mark gets the mark stripe. */
function markedLines(lines: TranscriptLine[], marks: { t: number }[]): Set<number> {
  const out = new Set<number>()
  for (const m of marks) {
    let idx = -1
    lines.forEach((l, i) => {
      if (l.t <= m.t) idx = i
    })
    if (idx >= 0) out.add(idx)
  }
  return out
}

function LiveLines(): React.JSX.Element {
  const lines = useStore((s) => s.lines)
  const marks = useStore((s) => s.marks)
  const rec = useStore((s) => s.rec.state)
  const step = useStore((s) => s.rec.step)
  const follow = useStore((s) => s.follow)
  const queue = useStore((s) => s.queue)
  const demo = useStore((s) => s.engine.hello?.demo === true)
  const mode = useStore((s) => s.settings.mode)
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (follow && body.current) body.current.scrollTop = body.current.scrollHeight
  }, [lines.length, follow])
  const pending = queue.find((q) => q.state === 'transcribing')
  // What a recording that is starting is doing: opening the audio, then loading the speech model.
  const starting = step === 'audio' ? 'Setting up the audio…' : 'Loading the speech model…'
  const marked = markedLines(lines, marks)
  return (
    <div className="pane-body" ref={body} id="live-body">
      {lines.length === 0 && rec === 'idle' ? (
        <Empty>
          <Glyph name={mode === 'device' ? 'monitor' : 'mic'} size={28} />
          <b>{mode === 'device' ? 'Pick a program under Source, then start.' : 'Start a voice note to see the text here.'}</b>
          <span>Text appears as each segment is transcribed.</span>
          {demo && <span className="demo-note">This is the demo engine: nothing is recorded, and the text is sample dialogue. The real engine comes in milestone 2.</span>}
        </Empty>
      ) : (
        <div className="lines" id="live-lines">
          {lines.map((l, i) => (
            <Line key={i} line={l} marked={marked.has(i)} fresh={i === lines.length - 1} />
          ))}
          {(rec === 'starting' || pending) && (
            <div className="line pending">
              <span className="ts" />
              <span className="who" />
              <span className="txt">{rec === 'starting' ? starting : `Transcribing segment ${String(pending!.n).padStart(3, '0')}…`}</span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export function Line({ line, marked, fresh, html }: { line: TranscriptLine; marked?: boolean; fresh?: boolean; html?: React.ReactNode }): React.JSX.Element {
  const you = line.speaker === 'you'
  const system = line.speaker === 'system'
  return (
    <div className={`line${marked ? ' marked' : ''}${fresh ? ' fresh' : ''}${system ? ' system' : ''}`} data-t={line.t}>
      <span className="ts">{timecode(line.t)}</span>
      <span className={`who ${you ? 'you' : system ? 'system' : 'call'}`}>{you ? 'You' : system ? 'Note' : line.speaker === 'call' ? 'Call' : line.speaker[0].toUpperCase() + line.speaker.slice(1)}</span>
      <span className="txt">{html ?? line.text}</span>
    </div>
  )
}

function Transport(): React.JSX.Element {
  const rec = useStore((s) => s.rec.state)
  const mode = useStore((s) => s.settings.mode)
  const chunk = useStore((s) => s.settings.chunkSeconds)
  const current = useStore((s) => s.queue.find((q) => q.state === 'recording'))
  const canCapture = useStore((s) => s.engine.hello?.capture !== false)
  const elapsed = useElapsed()
  const n = current?.n ?? 0
  const secs = current?.seconds ?? 0
  return (
    <div className="transport">
      <span className="tc mono" id="tc">
        {timecode(elapsed)}
      </span>
      <div className="segbar">
        <div className="cap">
          <span>{rec === 'recording' && n ? `Segment ${String(n).padStart(3, '0')} · ${chunk} s` : `Segments of ${chunk} s`}</span>
          <span className="mono">{rec === 'recording' ? `${secs.toFixed(0)} s` : ''}</span>
        </div>
        <div className="track">
          <div className="fill" style={{ width: `${rec === 'recording' ? Math.min(100, (secs / chunk) * 100) : 0}%` }} />
        </div>
      </div>
      {rec === 'idle' ? (
        <button type="button" className="btn lg primary" id="rec-btn" onClick={requestStart} disabled={!canCapture}>
          <Glyph name="rec" />
          {mode === 'notes' ? 'Start voice note' : 'Start recording'}
        </button>
      ) : (
        <button type="button" className="btn lg stop" id="rec-btn" onClick={() => void stop()} disabled={rec === 'stopping'}>
          <Glyph name="stop" />
          {rec === 'stopping' ? 'Saving…' : rec === 'starting' ? 'Cancel' : 'Stop'}
        </button>
      )}
    </div>
  )
}

const SCALE = ['0', '-6', '-12', '-24', '-40', '-60']

/** Level as a share of the meter: the scale runs from -60 dB at the bottom to 0 dB at the top. */
function meterHeight(level: number): number {
  if (!(level > 0)) return 0
  const db = 20 * Math.log10(Math.min(1, level))
  return Math.max(0, Math.min(100, ((db + 60) / 60) * 100))
}

function Meters(): React.JSX.Element {
  const levels = useStore((s) => s.levels)
  const peaks = useStore((s) => s.peaks)
  const queue = useStore((s) => s.queue)
  const model = useStore((s) => s.settings.model)
  const hello = useStore((s) => s.engine.hello)
  const device = useStore((s) => s.rec.device)
  const mode = useStore((s) => s.settings.mode)
  return (
    <div className="pane-body">
      <div className="meters">
        <div className="scale mono">
          {SCALE.map((s) => (
            <span key={s}>{s}</span>
          ))}
        </div>
        {mode === 'device' && (
          <div className="meter">
            <div className="bars">
              <div className="bar">
                <i style={{ height: `${meterHeight(levels.call)}%` }} />
              </div>
            </div>
            <span>Call</span>
          </div>
        )}
        <div className="meter">
          <div className="bars">
            <div className="bar">
              <i style={{ height: `${meterHeight(levels.mic)}%` }} />
            </div>
          </div>
          <span>You</span>
        </div>
        <div className="peak">
          {mode === 'device' && (
            <span>
              Call peak<b className="mono">{dbfs(peaks.call)}</b>
            </span>
          )}
          <span>
            Mic peak<b className="mono">{dbfs(peaks.mic)}</b>
          </span>
        </div>
      </div>
      <div className="pad">
        <SectionHead right={<span className="n mono">{queue[0]?.n ?? 0}</span>}>Segments</SectionHead>
        {queue.length === 0 ? (
          <p className="small">Each segment is transcribed as soon as it ends.</p>
        ) : (
          <div className="queue">
            {queue.map((q) => (
              <div className="qrow" key={q.n}>
                <span className="mono">{String(q.n).padStart(3, '0')}</span>
                <span>
                  <Tag kind={q.state === 'recording' ? 'rec' : q.state === 'transcribing' ? 'acc' : 'ok'}>{q.state[0].toUpperCase() + q.state.slice(1)}</Tag>
                </span>
                <span className="mono dim">{q.state === 'transcribing' ? '…' : `${q.seconds.toFixed(q.state === 'done' ? 1 : 0)} s`}</span>
              </div>
            ))}
          </div>
        )}
        <SectionHead>Engine</SectionHead>
        <dl className="meta">
          <dt>Model</dt>
          <dd>faster-whisper {model}</dd>
          <dt>Runs on</dt>
          <dd>{hello?.demo ? 'Demo (nothing recorded)' : device ? device.toUpperCase() : hello?.cuda ? 'CUDA' : 'CPU'}</dd>
          <dt>Engine</dt>
          <dd className="mono">{hello?.version ?? '-'}</dd>
        </dl>
      </div>
    </div>
  )
}
