import { describe, expect, it } from 'vitest'
import { andList, consentStamp, count, dbfs, fileStamp, libraryLength, recordingFileName, safeStem, shortDateTime, timecode } from '@shared/format'

describe('format', () => {
  it('timecode', () => {
    expect(timecode(0)).toBe('00:00:00')
    expect(timecode(14 * 60 + 32)).toBe('00:14:32')
    expect(timecode(3 * 3600 + 5)).toBe('03:00:05')
    expect(timecode(-4)).toBe('00:00:00')
    expect(timecode(Number.NaN)).toBe('00:00:00')
  })

  it("the Library's length: LIVE only for the transcript being recorded, never for a locked one", () => {
    const recording = 'C:\\T\\Discord_16OCT26_120000.asenc'
    // A locked transcript's length isn't known (it's in the encrypted text): a dash, whether or not something records.
    const locked = { path: 'C:\\T\\Zoom_01OCT26_100000.asenc', seconds: null }
    expect(libraryLength(locked, null)).toBe('—')
    expect(libraryLength(locked, recording)).toBe('—')
    expect(libraryLength({ path: recording, seconds: null }, recording)).toBe('live')
    expect(libraryLength({ path: 'C:\\T\\VoiceNote_15OCT26_140211.md', seconds: 14 * 60 + 32 }, recording)).toBe('00:14:32')
  })

  it("AutoScript's file names", () => {
    const d = new Date(2026, 9, 15, 14, 2, 11)
    expect(fileStamp(d)).toBe('15OCT26_140211')
    expect(recordingFileName('device', 'Discord.exe', d, true)).toBe('Discord_15OCT26_140211.asenc')
    expect(recordingFileName('notes', 'Discord.exe', d, false)).toBe('VoiceNote_15OCT26_140211.md')
    expect(recordingFileName('device', null, d, true)).toBe('SystemAudio_15OCT26_140211.asenc')
    expect(safeStem('a<b>:c?.')).toBe('a_b_c')
    expect(safeStem('...')).toBe('SystemAudio')
  })

  it('dates', () => {
    const iso = new Date(2026, 9, 15, 14, 2, 11).toISOString()
    expect(shortDateTime(iso)).toBe('15 Oct 26 14:02')
    expect(consentStamp(iso)).toBe('15 Oct 26 14:02:11')
    expect(shortDateTime('not a date')).toBe('')
  })

  it('numbers', () => {
    expect(count(12066)).toBe('12,066')
    expect(dbfs(1)).toBe('0.0 dB')
    expect(dbfs(0.5)).toBe('-6.0 dB')
    expect(dbfs(0)).toBe('-inf dB')
  })

  it('lists names as a sentence does', () => {
    expect(andList([])).toBe('')
    expect(andList(['Claude Code'])).toBe('Claude Code')
    expect(andList(['Claude Code', 'Hermes'])).toBe('Claude Code and Hermes')
    expect(andList(['Claude Code', 'Codex', 'Claude Desktop', 'Cursor', 'Hermes'])).toBe('Claude Code, Codex, Claude Desktop, Cursor and Hermes')
  })
})
