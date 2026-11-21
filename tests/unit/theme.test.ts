import { describe, expect, it } from 'vitest'
import {
  ACCENT_SWATCHES, BUILTIN_THEMES, DEFAULT_THEME_ID, ICON, THEME_TOKENS, accentRgb, contrast, currentThemeId, duplicateTheme, findTheme,
  hexToRgb, hsvToRgb, normalizeAccent, onColour, themeFile, themeVars, validateTheme
} from '@shared/theme'

describe('theme presets', () => {
  it('are Light, Dark and High contrast, with Light the default', () => {
    expect(BUILTIN_THEMES.map((t) => t.id)).toEqual(['light', 'dark', 'high-contrast'])
    expect(DEFAULT_THEME_ID).toBe('light')
  })

  it('map the ids saved by earlier versions', () => {
    expect(['console', 'midnight', 'od-green'].map(currentThemeId)).toEqual(['dark', 'dark', 'dark'])
    expect(currentThemeId('paper')).toBe('light')
    expect(currentThemeId('high-contrast')).toBe('high-contrast')
    expect(currentThemeId('custom-x')).toBe('custom-x')
    expect(findTheme('light', []).id).toBe('light')
    expect(findTheme('midnight', []).id).toBe('dark')
  })

  it('match the spec token table', () => {
    expect(findTheme('light', []).tokens).toMatchObject({ bg: '#F4F6F8', surface: '#FFFFFF', rule: '#DADFE4', fg: '#14171B', on: '#24764A', off: '#C9362B', call: '#2F6AA3' })
    expect(findTheme('dark', []).tokens).toMatchObject({ bg: '#16181B', surface: '#1C1E21', card: '#24272B', rule: '#383C41', fg: '#E5E7E9', on: '#4CC27A' })
    expect(findTheme('high-contrast', []).tokens).toMatchObject({ bg: '#000000', rule: '#FFFFFF', fg: '#FFFFFF', call: '#7AD0FF' })
  })

  it('define every token as a hex color', () => {
    for (const t of BUILTIN_THEMES) for (const k of THEME_TOKENS) expect(t.tokens[k], `${t.id}.${k}`).toMatch(/^#[0-9a-f]{6}$/i)
  })

  it('keep text readable', () => {
    for (const t of BUILTIN_THEMES) {
      const { bg, surface, card, fg, muted, dim, call } = t.tokens
      expect(contrast(fg, bg), `${t.id} text`).toBeGreaterThanOrEqual(7)
      expect(contrast(fg, card), `${t.id} text on raised panels`).toBeGreaterThanOrEqual(7)
      expect(contrast(muted, surface), `${t.id} secondary text`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(dim, surface), `${t.id} labels`).toBeGreaterThanOrEqual(3)
      expect(contrast(call, surface), `${t.id} call speaker`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('give accent buttons readable text with every swatch', () => {
    for (const t of BUILTIN_THEMES)
      for (const a of ['theme' as const, ...ACCENT_SWATCHES]) {
        const v = themeVars(t, a)
        const rgb = v['--accent-rgb'].split(', ').map(Number) as [number, number, number]
        expect(contrast(rgb, v['--on-accent']), `${t.id} ${a}`).toBeGreaterThanOrEqual(3.5)
      }
  })
})

describe('accent', () => {
  it("matches ClipWorks' colour math", () => {
    // ClipWorks' default accent is #d9892b (217, 137, 43) from hue 32.
    const [r, g, b] = hsvToRgb(32, 0.8, 0.85)
    expect(r).toBe(217)
    expect(Math.abs(g - 137)).toBeLessThanOrEqual(1)
    expect(b).toBe(43)
    expect(accentRgb(BUILTIN_THEMES[0], 'white')).toEqual([220, 226, 232])
    expect(accentRgb(BUILTIN_THEMES[0], 'black')).toEqual([120, 128, 138])
  })

  it("is VoxWorks' own colour for 'theme' in every theme, built-in or custom", () => {
    for (const t of [...BUILTIN_THEMES, validateTheme({ name: 'Mine', dark: false, hue: 200 })]) {
      expect(accentRgb(t, 'theme'), t.id).toEqual([255, 106, 19])
      const v = themeVars(t, 'theme')
      expect(v['--app'], t.id).toBe('rgb(255, 106, 19)')
      expect(v['--accent'], t.id).toBe(v['--app'])
      expect(v['--accent-rgb'], t.id).toBe('255, 106, 19')
      expect(v['--on-app'], t.id).toBe(v['--on-accent'])
    }
    expect(accentRgb(findTheme('dark', []), 'theme')).toEqual([...hexToRgb(ICON.tile)])
  })

  it('picks dark or white text for the app colour by contrast', () => {
    expect(onColour('#FF6A13')).toBe('#14171B')
    expect(onColour('#F5B400')).toBe('#14171B')
    expect(onColour('#7C4DFF')).toBe('#FFFFFF')
    expect(onColour('#1F7FFF')).toBe('#14171B')
  })

  it('lifts toward white on dark themes and darker on light ones', () => {
    const dark = themeVars(findTheme('dark', []), 32)['--lift']
    const light = themeVars(findTheme('light', []), 32)['--lift']
    const sum = (s: string): number => s.match(/\d+/g)!.map(Number).reduce((a, b) => a + b, 0)
    const accent = accentRgb(findTheme('dark', []), 32).reduce((a, b) => a + b, 0)
    expect(sum(dark)).toBeGreaterThan(accent)
    expect(sum(light)).toBeLessThan(sum(themeVars(findTheme('light', []), 32)['--accent']))
  })

  it('normalizes saved values', () => {
    expect(normalizeAccent(400)).toBe(40)
    expect(normalizeAccent(-30)).toBe(330)
    expect(normalizeAccent('white')).toBe('white')
    expect(normalizeAccent('pink')).toBe('theme')
    expect(normalizeAccent(Number.NaN)).toBe('theme')
  })
})

describe('theme files', () => {
  it('fill missing and invalid colors from Light', () => {
    const t = validateTheme({ name: ' Mine ', tokens: { bg: '#FF0000', fg: 'red', rule: '#12' } })
    expect(t.name).toBe('Mine')
    expect(t.tokens.bg).toBe('#ff0000')
    expect(t.tokens.fg).toBe(BUILTIN_THEMES[0].tokens.fg)
    expect(t.tokens.rule).toBe(BUILTIN_THEMES[0].tokens.rule)
    expect(t.id).toMatch(/^custom-/)
  })

  it('reject junk with a reason', () => {
    expect(() => validateTheme(null)).toThrow(/JSON object/)
    expect(() => validateTheme([])).toThrow(/JSON object/)
    expect(() => validateTheme({ tokens: {} })).toThrow(/name/)
  })

  it('never take a built-in id', () => {
    expect(validateTheme({ id: 'dark', name: 'Fake' }).id).not.toBe('dark')
  })

  it('survive export and import', () => {
    const copy = duplicateTheme(findTheme('light', []), [])
    copy.tokens.bg = '#abcdef'
    const back = validateTheme(JSON.parse(JSON.stringify(themeFile(copy))))
    expect(back.tokens).toEqual(copy.tokens)
    expect(back.dark).toBe(false)
    expect(back.hue).toBe(copy.hue)
    expect(back.id).not.toBe(copy.id)
  })

  it('name copies so they do not clash', () => {
    const a = duplicateTheme(findTheme('dark', []), [])
    const b = duplicateTheme(findTheme('dark', []), [a])
    expect(a.name).toBe('Dark copy')
    expect(b.name).toBe('Dark copy 2')
    a.tokens.bg = '#000001'
    expect(findTheme('dark', []).tokens.bg).toBe('#16181B')
  })

  it('fall back to Light for an unknown id', () => {
    expect(findTheme('gone', []).id).toBe('light')
  })
})

describe('icon', () => {
  it("is the SVG master's colors", () => {
    expect(ICON).toEqual({ tile: '#FF6A13', mark: '#FFFFFF' })
  })
})
