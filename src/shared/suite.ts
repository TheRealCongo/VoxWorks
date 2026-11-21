/**
 * What VoxWorks sends to the other Works apps, built from a transcript open in Review. Pure: the main process
 * sends it (src/main/suite.ts).
 * - RoadWorks: a note card with the transcript, and a checklist card with its marks (RoadWorks' add_nodes tool).
 * - ClipWorks: subtitles on the open timeline (ClipWorks' add_subtitles tool), in timeline frames.
 */
import { shortDateTime, timecode } from './format'
import type { Mark, TranscriptLine, TranscriptMeta } from './protocol'

export interface Caption {
  /** Seconds from the start of the recording. */
  start: number
  end: number
  text: string
}

/** Subtitle cues, as the engine's .srt export makes them: each line until the next starts, at reading speed, at most 7 s. */
export function captionsOf(lines: TranscriptLine[]): Caption[] {
  const spoken = lines.filter((l) => l.speaker !== 'system' && l.text.trim())
  return spoken.map((l, i) => {
    const start = l.t
    const reading = Math.max(1.5, l.text.split(/\s+/).filter(Boolean).length / 2.5)
    let end = start + Math.min(7, reading)
    if (i + 1 < spoken.length) end = Math.min(end, Math.max(start + 0.8, spoken[i + 1].t))
    return { start, end, text: l.text.trim() }
  })
}

/** Captions in timeline frames from `offset` on, for ClipWorks. Each keeps at least a frame and never runs into the next. */
export function captionFrames(captions: Caption[], fps: number, offset = 0): { start: number; end: number; text: string }[] {
  const rate = Number.isFinite(fps) && fps > 0 ? fps : 30
  const out = captions.map((c) => ({ start: offset + Math.round(c.start * rate), end: offset + Math.round(c.end * rate), text: c.text }))
  for (let i = 0; i < out.length; i++) {
    if (i + 1 < out.length) out[i].end = Math.min(out[i].end, out[i + 1].start)
    out[i].end = Math.max(out[i].end, out[i].start + 1)
  }
  return out
}

export function speakerName(speaker: string): string {
  return speaker === 'you' ? 'You' : speaker === 'call' ? 'Call' : speaker === 'system' ? 'Note' : speaker
}

const short = (t: number): string => timecode(t).replace(/^00:/, '')

/** RoadWorks' add_nodes: the transcript as a Markdown note, and the marks (if any) as a checklist. */
export function plannerNodes(meta: TranscriptMeta, lines: TranscriptLine[], marks: Mark[], withMarks = true): { type: string; text: string; ref: string }[] {
  const facts = [meta.kind === 'note' ? 'Voice note' : 'Call', meta.source, shortDateTime(meta.recorded), meta.seconds !== null ? timecode(meta.seconds) : null]
  const body = lines.map((l) => (l.speaker === 'system' ? `*${short(l.t)} ${l.text}*` : `**${short(l.t)} ${speakerName(l.speaker)}:** ${l.text}`))
  const note = [`## ${meta.name}`, facts.filter(Boolean).join(' · '), '', ...body.flatMap((b) => [b, ''])].join('\n').trimEnd() + '\n'
  const nodes = [{ type: 'note', ref: 'transcript', text: note }]
  if (withMarks && marks.length) nodes.push({ type: 'todo', ref: 'marks', text: marks.map((m) => `${short(m.t)} ${m.label || 'Mark'} (${meta.name})`).join('\n') })
  return nodes
}
