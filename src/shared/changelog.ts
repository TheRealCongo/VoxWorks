/**
 * CHANGELOG.md, read for What's new: "## x.y.z" sections, newest first. WELCOME.md, read for the welcome tour:
 * "## <Feature>" sections, one page each, in order.
 */

export interface ChangelogEntry {
  version: string
  body: string
}

/** Compares dotted versions (1.10.0 > 1.9.2). Anything after the numbers is ignored. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0)
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d) return d < 0 ? -1 : 1
  }
  return 0
}

/** The sections, newest first. HTML comments (notes for whoever writes the changelog) are never shown. */
export function parseChangelog(text: string): ChangelogEntry[] {
  const out: ChangelogEntry[] = []
  let cur: { version: string; lines: string[] } | null = null
  for (const line of text.replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, '').split('\n')) {
    const m = /^## \[?v?(\d+(?:\.\d+)*)\]?/.exec(line)
    if (m) {
      if (cur) out.push({ version: cur.version, body: cur.lines.join('\n').trim() })
      cur = { version: m[1], lines: [] }
    } else if (cur) {
      cur.lines.push(line)
    }
  }
  if (cur) out.push({ version: cur.version, body: cur.lines.join('\n').trim() })
  return out.sort((a, b) => compareVersions(b.version, a.version))
}

/**
 * The notes to show after an update: every version newer than the last one seen, up to this one. With no last
 * version (a new install), just this version's.
 */
export function notesSince(entries: ChangelogEntry[], lastSeen: string | null, current: string): ChangelogEntry[] {
  const upTo = entries.filter((e) => compareVersions(e.version, current) <= 0)
  if (!lastSeen) return upTo.slice(0, 1)
  const newer = upTo.filter((e) => compareVersions(e.version, lastSeen) > 0)
  return newer.length ? newer : upTo.slice(0, 1)
}

/**
 * Whether this version's notes are still to show: none seen yet (a new install, or settings from before 0.3), or an
 * update since the last ones seen. Not again for the same version, nor after going back to an older one.
 */
export function notesUnseen(lastSeen: string | null, current: string): boolean {
  return !lastSeen || compareVersions(lastSeen, current) < 0
}

/**
 * What the window opens with, from the last version whose notes or tour were seen. None yet (the first open ever, and
 * copies from before VoxWorks recorded one): the welcome tour, never the changelog. Older than this version: What's new.
 * The same (or newer): nothing.
 */
export function openingScreen(lastSeen: string | null, current: string): 'tour' | 'notes' | null {
  if (!lastSeen) return 'tour'
  return compareVersions(lastSeen, current) < 0 ? 'notes' : null
}

export interface TourStep {
  heading: string
  body: string
}

/** WELCOME.md's "## " sections, in order. Anything before the first one (the title) and HTML comments never show. */
export function parseWelcome(text: string): TourStep[] {
  const out: TourStep[] = []
  for (const line of text.replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, '').split('\n')) {
    const m = /^## (.+)$/.exec(line)
    if (m) out.push({ heading: m[1].trim(), body: '' })
    else if (out.length) out[out.length - 1].body += line + '\n'
  }
  return out.map((s) => ({ heading: s.heading, body: s.body.trim() }))
}

/** Blocks for the welcome screen: paragraphs and bullet lists, with a bullet's wrapped lines joined. */
export type NoteBlock = { kind: 'p'; text: string } | { kind: 'ul'; items: string[] } | { kind: 'h'; text: string }

export function noteBlocks(body: string): NoteBlock[] {
  const blocks: NoteBlock[] = []
  let para: string[] = []
  let list: string[] | null = null
  const flush = (): void => {
    if (para.length) blocks.push({ kind: 'p', text: para.join(' ') })
    para = []
    if (list) blocks.push({ kind: 'ul', items: list })
    list = null
  }
  for (const raw of body.split('\n')) {
    const line = raw.trim()
    if (!line) {
      flush()
    } else if (/^#{3,6} /.test(line)) {
      flush()
      blocks.push({ kind: 'h', text: line.replace(/^#+ /, '') })
    } else if (/^[-*] /.test(line)) {
      if (para.length) {
        blocks.push({ kind: 'p', text: para.join(' ') })
        para = []
      }
      list = list ?? []
      list.push(line.slice(2))
    } else if (list && /^\s{2,}/.test(raw)) {
      list[list.length - 1] += ' ' + line
    } else {
      if (list) flush()
      para.push(line)
    }
  }
  flush()
  return blocks
}
