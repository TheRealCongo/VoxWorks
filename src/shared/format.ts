/** Text formats shared by the app and the engines. Pure. */

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
const pad = (n: number, w = 2): string => String(n).padStart(w, '0')

/** 00:14:32. Negative or broken input shows 00:00:00. */
export function timecode(seconds: number): string {
  const s = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`
}

/**
 * A transcript's length in the Library: 'live' only for the one being recorded (`recording`, the app's own recording),
 * else its timecode, or a dash when it isn't known (a locked transcript's length is in its encrypted text).
 */
export function libraryLength(m: { path: string; seconds: number | null }, recording: string | null): 'live' | string {
  if (recording !== null && m.path === recording) return 'live'
  return m.seconds === null ? '—' : timecode(m.seconds)
}

/** AutoScript's file stamp, DDMMMYY_HHMMSS: 15OCT26_140211. */
export function fileStamp(d: Date): string {
  return `${pad(d.getDate())}${MONTHS[d.getMonth()]}${pad(d.getFullYear() % 100)}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

/** AutoScript's _safe_filename_stem: a program name made safe for a Windows file name. */
export function safeStem(label: string): string {
  const cleaned = label.replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').replace(/^[ ._]+|[ ._]+$/g, '')
  return cleaned.slice(0, 80) || 'SystemAudio'
}

/** The file name AutoScript would give a new recording. */
export function recordingFileName(mode: 'device' | 'notes', target: string | null, when: Date, encrypted: boolean): string {
  const stem = mode === 'notes' ? 'VoiceNote' : safeStem((target ?? '').replace(/\.exe$/i, '') || 'SystemAudio')
  return `${stem}_${fileStamp(when)}.${encrypted ? 'asenc' : 'md'}`
}

/** 15 Oct 26 14:02 */
export function shortDateTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const m = MONTHS[d.getMonth()]
  return `${pad(d.getDate())} ${m[0]}${m.slice(1).toLowerCase()} ${pad(d.getFullYear() % 100)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 15 Oct 26 14:02:11, the stamp the "Before you record" confirmation shows. */
export function consentStamp(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const m = MONTHS[d.getMonth()]
  return `${pad(d.getDate())} ${m[0]}${m.slice(1).toLowerCase()} ${pad(d.getFullYear() % 100)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** Names as a sentence lists them: "Claude Code", "Claude Code and Hermes", "Codex, Cursor and Hermes". */
export function andList(names: string[]): string {
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

export function count(n: number): string {
  return Math.round(n).toLocaleString('en-US')
}

/** Peak level (0 to 1) as dBFS, as the meters label it. Silence shows -inf. */
export function dbfs(level: number): string {
  if (!(level > 0)) return '-inf dB'
  return `${(20 * Math.log10(Math.min(1, level))).toFixed(1)} dB`
}
