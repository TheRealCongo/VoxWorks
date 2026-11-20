import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, clampChunk, normalizeSettings } from '@shared/settings'

describe('settings', () => {
  it('start from the defaults', () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS)
    expect(normalizeSettings('nonsense')).toEqual(DEFAULT_SETTINGS)
  })

  it('keep valid values', () => {
    const s = normalizeSettings({ mode: 'notes', model: 'medium', chunkSeconds: 15, encrypted: false, accent: 190, themeId: 'dark', folder: 'D:\\Transcripts' })
    expect(s).toMatchObject({ mode: 'notes', model: 'medium', chunkSeconds: 15, encrypted: false, accent: 190, themeId: 'dark', folder: 'D:\\Transcripts' })
  })

  it('map the theme ids of earlier versions to the new ones', () => {
    const id = (themeId: string): string => normalizeSettings({ themeId }).themeId
    expect(['console', 'midnight', 'od-green'].map(id)).toEqual(['dark', 'dark', 'dark'])
    expect(id('paper')).toBe('light')
    expect(id('high-contrast')).toBe('high-contrast')
    expect(id('custom-abc')).toBe('custom-abc')
    expect(normalizeSettings({}).themeId).toBe('light')
  })

  it('replace invalid values', () => {
    const s = normalizeSettings({ mode: 'video', model: 'large-v3', chunkSeconds: 'soon', encrypted: 'yes', folder: '   ' })
    expect(s).toMatchObject({ mode: 'device', model: 'small', chunkSeconds: 10, encrypted: true, folder: null })
  })

  it('clamp the segment length', () => {
    expect(clampChunk(1)).toBe(3)
    expect(clampChunk(600)).toBe(60)
    expect(clampChunk('12')).toBe(12)
    expect(clampChunk(7.6)).toBe(8)
  })

  it('drop broken custom themes and keep the rest', () => {
    const s = normalizeSettings({ customThemes: [{ name: 'Good', id: 'custom-a' }, { tokens: {} }, 'x', { name: 'Dup', id: 'custom-a' }] })
    expect(s.customThemes.map((t) => t.name)).toEqual(['Good'])
  })

  it('never hide every pane on a page, and forget unknown panes', () => {
    const s = normalizeSettings({ hiddenPanes: { capture: ['source', 'transcript', 'meters'], library: ['details', 'nope', 'details'], bogus: ['x'] } })
    expect(s.hiddenPanes).toEqual({ library: ['details'] })
  })

  it('ignore window bounds that are too small to use', () => {
    expect(normalizeSettings({ windowBounds: { width: 50, height: 50 } }).windowBounds).toBeNull()
    expect(normalizeSettings({ windowBounds: { width: 1400, height: 900, x: 10, y: 20 } }).windowBounds).toEqual({ width: 1400, height: 900, x: 10, y: 20, maximized: false })
  })

  it('keep the first-run and welcome state', () => {
    expect(normalizeSettings({ setupDone: true, lastSeenVersion: '0.2.0' })).toMatchObject({ setupDone: true, lastSeenVersion: '0.2.0' })
    expect(normalizeSettings({ setupDone: 'yes', lastSeenVersion: '../x' })).toMatchObject({ setupDone: false, lastSeenVersion: null })
  })

  it('load settings from 0.4 and 0.5, which had an updater switch, and forget it', () => {
    const s = normalizeSettings({ folder: 'D:\\Transcripts', setupDone: true, lastSeenVersion: '0.5.0', autoUpdate: false })
    expect(s).toMatchObject({ folder: 'D:\\Transcripts', setupDone: true, lastSeenVersion: '0.5.0' })
    expect(s).not.toHaveProperty('autoUpdate')
  })

  it('keep AI agents off unless switched on, in older settings too', () => {
    expect(normalizeSettings({ folder: 'D:\\Transcripts', setupDone: true })).toMatchObject({ agents: false, agentsEdit: false })
    expect(normalizeSettings({ agents: 'yes', agentsEdit: 1 })).toMatchObject({ agents: false, agentsEdit: false })
    expect(normalizeSettings({ agents: true, agentsEdit: true })).toMatchObject({ agents: true, agentsEdit: true })
  })
})
