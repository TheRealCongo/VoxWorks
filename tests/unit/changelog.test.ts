import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { compareVersions, noteBlocks, notesSince, notesUnseen, openingScreen, parseChangelog, parseWelcome } from '../../src/shared/changelog'
import { version } from '../../package.json'

const TEXT = `# Changelog

## 0.10.0

Ten.

## 0.9.1

- Fix one
  wrapped
- Fix two

## [0.9.0] - 2026-01-01

### Added

Nine.
`

describe('changelog', () => {
  it('compares versions as numbers', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBe(1)
    expect(compareVersions('1.0', '1.0.0')).toBe(0)
    expect(compareVersions('0.2.0', '0.3.0')).toBe(-1)
  })

  it('reads sections, newest first', () => {
    expect(parseChangelog(TEXT).map((e) => e.version)).toEqual(['0.10.0', '0.9.1', '0.9.0'])
    expect(parseChangelog(TEXT.replace(/\n/g, '\r\n'))[1].body).toBe('- Fix one\r\n  wrapped\r\n- Fix two'.replace(/\r\n/g, '\n'))
  })

  it('shows every version since the last one seen', () => {
    const e = parseChangelog(TEXT)
    expect(notesSince(e, '0.9.0', '0.10.0').map((x) => x.version)).toEqual(['0.10.0', '0.9.1'])
    expect(notesSince(e, null, '0.10.0').map((x) => x.version)).toEqual(['0.10.0'])
    // A build older than the newest notes (running from source mid-release) doesn't show future notes.
    expect(notesSince(e, '0.9.0', '0.9.1').map((x) => x.version)).toEqual(['0.9.1'])
    // Seen already, or a downgrade: this version's notes.
    expect(notesSince(e, '0.10.0', '0.10.0').map((x) => x.version)).toEqual(['0.10.0'])
  })

  it("shows a version's notes once: after an install or an update, not again, nor after going back", () => {
    expect(notesUnseen(null, '0.6.0')).toBe(true)
    expect(notesUnseen('0.5.0', '0.6.0')).toBe(true)
    expect(notesUnseen('0.6.0', '0.6.0')).toBe(false)
    expect(notesUnseen('0.7.0', '0.6.0')).toBe(false)
  })

  it('never shows the note for whoever writes the changelog', () => {
    const e = parseChangelog(`<!--\nWrite plain words.\n## 9.9.9 is not a section\n-->\n${TEXT.replace('Ten.', 'Ten. <!-- not for users -->')}`)
    expect(e.map((x) => x.version)).toEqual(['0.10.0', '0.9.1', '0.9.0'])
    expect(e[0].body).toBe('Ten.')
  })

  it('turns notes into paragraphs, headings and lists', () => {
    const [, nine, old] = parseChangelog(TEXT)
    expect(noteBlocks(nine.body)).toEqual([{ kind: 'ul', items: ['Fix one wrapped', 'Fix two'] }])
    expect(noteBlocks(old.body)).toEqual([{ kind: 'h', text: 'Added' }, { kind: 'p', text: 'Nine.' }])
  })

  it("has this version's notes", () => {
    const entries = parseChangelog(readFileSync(join(__dirname, '../../CHANGELOG.md'), 'utf8'))
    expect(entries[0].version).toBe(version)
    expect(entries[0].body.length).toBeGreaterThan(20)
    expect(entries[0].body).not.toContain('<!--')
  })

  it('opens with the welcome tour the first time ever, What’s new after an update, else nothing', () => {
    // Never recorded: a new install, or a copy from before VoxWorks recorded one. The tour, never the changelog.
    expect(openingScreen(null, '0.6.0')).toBe('tour')
    expect(openingScreen('0.5.0', '0.6.0')).toBe('notes')
    expect(openingScreen('0.6.0', '0.6.0')).toBeNull()
    expect(openingScreen('0.7.0', '0.6.0')).toBeNull()
  })

  it('reads the tour: a page per "## " section, without the note or the title', () => {
    const steps = parseWelcome('<!--\nPlain words.\n## Not a page\n-->\n# Welcome\n\nIntro.\n\n## Record\n\nPress Start.\nTell everyone.\n\n## Save a copy\n\nMarkdown or text.\n')
    expect(steps).toEqual([
      { heading: 'Record', body: 'Press Start.\nTell everyone.' },
      { heading: 'Save a copy', body: 'Markdown or text.' }
    ])
  })

  it('ships a tour of 5 to 7 short pages', () => {
    const steps = parseWelcome(readFileSync(join(__dirname, '../../WELCOME.md'), 'utf8'))
    expect(steps.length).toBeGreaterThanOrEqual(5)
    expect(steps.length).toBeLessThanOrEqual(7)
    for (const s of steps) {
      expect(s.heading.length).toBeGreaterThan(3)
      expect(noteBlocks(s.body)).toHaveLength(1)
      expect(s.body.length).toBeLessThan(300)
      expect(s.body).not.toContain('<!--')
    }
  })
})
