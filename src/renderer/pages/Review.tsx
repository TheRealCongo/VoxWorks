import { useEffect, useMemo } from 'react'
import { count, timecode } from '@shared/format'
import type { TranscriptLine } from '@shared/protocol'
import { askSend, exportTranscript, go } from '../actions'
import { set, useStore } from '../store'
import { Empty, Pane, SectionHead, Tag } from '../ui/bits'
import { Glyph } from '../ui/Glyph'
import { Line } from './Capture'

export function Review(): React.JSX.Element {
  const review = useStore((s) => s.review)
  if (!review)
    return (
      <div className="page">
        <section className="pane grow">
          <header className="pane-head">
            <span className="title">Review</span>
          </header>
          <Empty>
            <Glyph name="doc" size={28} />
            <b>Pick a transcript to read.</b>
            <span>Double-click one in the Library, or select it and choose Open in Review.</span>
            <button type="button" className="btn outline" onClick={() => go('library')}>
              <Glyph name="list" />
              Go to library
            </button>
          </Empty>
        </section>
      </div>
    )
  return (
    <div className="page">
      <Pane page="review" id="outline" title="Outline" width={260}>
        <Outline />
      </Pane>
      <Pane page="review" id="transcript" title="Transcript" head={<FindHead />}>
        <Reader />
      </Pane>
      <Pane page="review" id="export" title="Export" width={300}>
        <Export />
      </Pane>
    </div>
  )
}

function wordsBySpeaker(lines: TranscriptLine[]): [string, number][] {
  const m = new Map<string, number>()
  for (const l of lines) m.set(l.speaker, (m.get(l.speaker) ?? 0) + l.text.split(/\s+/).filter(Boolean).length)
  return [...m.entries()].sort((a, b) => b[1] - a[1])
}

function scrollToTime(t: number): void {
  const rows = [...document.querySelectorAll<HTMLElement>('#review-lines .line')]
  let target: HTMLElement | undefined
  for (const r of rows) if (Number(r.dataset.t) <= t) target = r
  target = target ?? rows[0]
  if (!target) return
  target.scrollIntoView({ block: 'center' })
  target.classList.remove('flash')
  void target.offsetWidth
  target.classList.add('flash')
}

function Outline(): React.JSX.Element {
  const review = useStore((s) => s.review)!
  const speakers = wordsBySpeaker(review.lines)
  const total = speakers.reduce((n, [, w]) => n + w, 0) || 1
  return (
    <div className="pane-body pad">
      <SectionHead>Speakers</SectionHead>
      {speakers.map(([sp, w]) => (
        <div className="spk" key={sp}>
          <div className="top">
            <b className={sp === 'you' ? 'you' : 'call'}>{sp === 'you' ? 'You' : sp === 'call' ? 'Call' : sp}</b>
            <span className="mono dim">{count(w)} words</span>
          </div>
          <div className="barline">
            <i className={sp === 'you' ? 'you' : 'call'} style={{ width: `${Math.round((w / total) * 100)}%` }} />
          </div>
        </div>
      ))}
      <SectionHead right={<span className="n mono">{review.marks.length}</span>}>Marks</SectionHead>
      {review.marks.length === 0 ? (
        <p className="small">No marks. Press Mark, or Ctrl M, while recording to mark a moment.</p>
      ) : (
        review.marks.map((m, i) => (
          <button type="button" className="markrow" key={i} onClick={() => scrollToTime(m.t)}>
            <span className="mono">{timecode(m.t)}</span>
            <span>{m.label}</span>
          </button>
        ))
      )}
    </div>
  )
}

function FindHead(): React.JSX.Element {
  const review = useStore((s) => s.review)!
  const find = useStore((s) => s.find)
  const hits = useMemo(() => countHits(review.lines, find), [review.lines, find])
  return (
    <>
      <span className="badge">{review.meta.name}</span>
      <span className="grow" />
      <label className="searchbox narrow">
        <Glyph name="search" />
        <input
          className="field"
          type="search"
          id="find"
          placeholder="Find in transcript"
          aria-label="Find in transcript"
          value={find}
          onChange={(e) => set({ find: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') nextHit(e.shiftKey ? -1 : 1)
          }}
        />
      </label>
      <Tag kind="acc">{find.trim() ? `${hits} match${hits === 1 ? '' : 'es'}` : 'Find'}</Tag>
    </>
  )
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function countHits(lines: TranscriptLine[], find: string): number {
  const q = find.trim()
  if (!q) return 0
  const re = new RegExp(escapeRe(q), 'gi')
  return lines.reduce((n, l) => n + (l.text.match(re)?.length ?? 0), 0)
}

let current = 0
function nextHit(dir: 1 | -1): void {
  const marks = [...document.querySelectorAll<HTMLElement>('#review-lines mark')]
  if (!marks.length) return
  marks.forEach((m) => m.classList.remove('cur'))
  current = (current + dir + marks.length) % marks.length
  marks[current].classList.add('cur')
  marks[current].scrollIntoView({ block: 'center' })
}

function highlight(text: string, q: string): React.ReactNode {
  if (!q) return text
  const parts = text.split(new RegExp(`(${escapeRe(q)})`, 'gi'))
  return parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))
}

function Reader(): React.JSX.Element {
  const review = useStore((s) => s.review)!
  const find = useStore((s) => s.find.trim())
  useEffect(() => {
    current = -1
    if (find) nextHit(1)
  }, [find])
  const marked = useMemo(() => {
    const out = new Set<number>()
    for (const { t } of review.marks) {
      let idx = -1
      review.lines.forEach((l, i) => {
        if (l.t <= t) idx = i
      })
      if (idx >= 0) out.add(idx)
    }
    return out
  }, [review.lines, review.marks])
  return (
    <div className="pane-body">
      {review.lines.length === 0 ? (
        <Empty>This transcript has no text yet.</Empty>
      ) : (
        <div className="lines" id="review-lines">
          {review.lines.map((l, i) => (
            <Line key={i} line={l} marked={marked.has(i)} html={highlight(l.text, find)} />
          ))}
        </div>
      )}
    </div>
  )
}

const EXPORTS: { format: 'md' | 'txt' | 'srt'; title: string; detail: string }[] = [
  { format: 'md', title: 'Markdown', detail: '.md as AutoScript writes it: times, speakers, marks' },
  { format: 'txt', title: 'Plain text', detail: '.txt, one line per sentence' },
  { format: 'srt', title: 'Subtitles', detail: '.srt timed from the start of the recording' }
]

function Export(): React.JSX.Element {
  const meta = useStore((s) => s.review!.meta)
  return (
    <div className="pane-body pad">
      {meta.format === 'asenc' && <p className="small">Exports are plain copies. Keep them as safe as the recording.</p>}
      {EXPORTS.map((x) => (
        <div className="exp" key={x.format}>
          <Glyph name="doc" />
          <div className="grow">
            <b>{x.title}</b>
            <small>{x.detail}</small>
          </div>
          <button type="button" className="btn sm outline" data-export={x.format} onClick={() => void exportTranscript(meta.path, x.format, meta.name)}>
            Save
          </button>
        </div>
      ))}
      <SectionHead>Send to another Works app</SectionHead>
      <div className="exp">
        <Glyph name="send" />
        <div className="grow">
          <b>RoadWorks</b>
          <small>A note card with the marks as a checklist</small>
        </div>
        <button type="button" className="btn sm outline" id="send-planner" onClick={() => askSend('planner')}>
          Send
        </button>
      </div>
      <div className="exp">
        <Glyph name="send" />
        <div className="grow">
          <b>ClipWorks</b>
          <small>Subtitles on the open timeline</small>
        </div>
        <button type="button" className="btn sm outline" id="send-studio" onClick={() => askSend('studio')}>
          Send
        </button>
      </div>
    </div>
  )
}
