/**
 * Colors. Theme presets (Light, Dark, High contrast) set every interface color, as in RoadWorks; the app colour (the
 * accent) is VoxWorks' orange unless a swatch or hue is picked, with ClipWorks' swatches and colour math. The app icon is not themed: it always uses
 * build/icon.svg's colors (see ICON below). Pure: the renderer applies themeVars() to the document.
 */

export const THEME_TOKENS = ['bg', 'surface', 'card', 'field', 'rule', 'fg', 'muted', 'dim', 'faint', 'on', 'off', 'call'] as const
export type ThemeToken = (typeof THEME_TOKENS)[number]

export const TOKEN_LABELS: Record<ThemeToken, string> = {
  bg: 'Background',
  surface: 'Panels',
  card: 'Raised panels',
  field: 'Fields',
  rule: 'Borders',
  fg: 'Text',
  muted: 'Secondary text',
  dim: 'Labels',
  faint: 'Faint text',
  on: 'On and success',
  off: 'Off and danger',
  call: 'Call speaker'
}

/** The CSS custom property each token sets (ClipWorks' names, so its stylesheet ports unchanged). */
const CSS_VAR: Record<ThemeToken, string> = {
  bg: '--bg',
  surface: '--surface',
  card: '--card',
  field: '--field',
  rule: '--rule',
  fg: '--fg',
  muted: '--muted',
  dim: '--dim',
  faint: '--faint',
  on: '--on',
  off: '--off',
  call: '--spk-call'
}

export interface ThemeDef {
  id: string
  name: string
  dark: boolean
  /** The theme's own accent hue (0-359), used when the accent is set to 'theme'. */
  hue: number
  /** Saturation and value for the accent; defaults suit dark or light surfaces. */
  sv?: [number, number]
  /** Alpha of the text color for soft rules, frames and outlines. */
  soft?: [number, number, number]
  tokens: Record<ThemeToken, string>
}

export const ICON = { tile: '#FF6A13', mark: '#FFFFFF' } as const

/** The app colour (--app): VoxWorks' colour, what the accent is while it is set to 'theme'. */
export const APP_COLOUR = ICON.tile

const light: ThemeDef = {
  id: 'light',
  name: 'Light',
  dark: false,
  hue: 22,
  tokens: { bg: '#F4F6F8', surface: '#FFFFFF', card: '#F4F6F8', field: '#FFFFFF', rule: '#DADFE4', fg: '#14171B', muted: '#555D66', dim: '#666E77', faint: '#A3AAB1', on: '#24764A', off: '#C9362B', call: '#2F6AA3' }
}

export const BUILTIN_THEMES: ThemeDef[] = [
  light,
  {
    id: 'dark',
    name: 'Dark',
    dark: true,
    hue: 22,
    tokens: { bg: '#16181B', surface: '#1C1E21', card: '#24272B', field: '#1C1E21', rule: '#383C41', fg: '#E5E7E9', muted: '#A8AFB5', dim: '#8A929A', faint: '#5A6168', on: '#4CC27A', off: '#F0645A', call: '#7FB2E5' }
  },
  {
    id: 'high-contrast',
    name: 'High contrast',
    dark: true,
    hue: 22,
    sv: [1, 1],
    soft: [0.35, 0.6, 0.8],
    tokens: { bg: '#000000', surface: '#000000', card: '#0D0D0D', field: '#000000', rule: '#FFFFFF', fg: '#FFFFFF', muted: '#E6E6E6', dim: '#CCCCCC', faint: '#9A9A9A', on: '#55FF88', off: '#FF5555', call: '#7AD0FF' }
  }
]

/** Theme ids saved by earlier versions, and the theme each one is now. */
const LEGACY_THEME_IDS: Record<string, string> = { console: 'dark', midnight: 'dark', 'od-green': 'dark', paper: 'light' }

/** A saved theme id as it is today: an old built-in id becomes its replacement; anything else stays. */
export function currentThemeId(id: string): string {
  return LEGACY_THEME_IDS[id] ?? id
}

export const DEFAULT_THEME_ID = 'light'

/** 'theme' is VoxWorks' own colour (ICON.tile) in every theme; a number is a hue from ClipWorks' swatches or slider; white and black are ClipWorks' greys. */
export type Accent = 'theme' | number | 'white' | 'black'
/** ClipWorks' accent swatches (its Theme.presets, plus white and black). */
export const ACCENT_SWATCHES: Accent[] = [32, 0, 120, 190, 225, 280, 'white', 'black']

const HEX = /^#[0-9a-f]{6}$/i
type RGB = [number, number, number]

/** ClipWorks' hsvToRgb, unchanged, so a hue gives the same accent in both apps. */
export function hsvToRgb(h: number, s: number, v: number): RGB {
  const f = (n: number): number => {
    const k = (n + h / 60) % 6
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1))
  }
  return [f(5), f(3), f(1)].map((x) => Math.round(x * 255)) as RGB
}

export function hexToRgb(hex: string): RGB {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as RGB
}

export function accentRgb(theme: ThemeDef, accent: Accent): RGB {
  if (accent === 'white') return [220, 226, 232]
  if (accent === 'black') return [120, 128, 138]
  const [s, v] = theme.sv ?? (theme.dark ? [0.8, 0.85] : [0.85, 0.72])
  if (accent === 'theme') return hexToRgb(APP_COLOUR)
  return hsvToRgb(accent, s, v)
}

function luminance([r, g, b]: RGB): number {
  const c = (x: number): number => {
    const v = x / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b)
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: RGB | string, b: RGB | string): number {
  const la = luminance(typeof a === 'string' ? hexToRgb(a) : a)
  const lb = luminance(typeof b === 'string' ? hexToRgb(b) : b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

const DARK_TEXT = '#14171B'
const LIGHT_TEXT = '#FFFFFF'

/** Dark or white text for a coloured background, whichever contrasts more. */
function onColourRgb(rgb: RGB): string {
  return contrast(rgb, DARK_TEXT) >= contrast(rgb, LIGHT_TEXT) ? DARK_TEXT : LIGHT_TEXT
}

export function onColour(hex: string): string {
  return onColourRgb(hexToRgb(hex))
}

/** Every CSS custom property for a theme and accent. */
export function themeVars(theme: ThemeDef, accent: Accent): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of THEME_TOKENS) out[CSS_VAR[k]] = theme.tokens[k]
  const fg = hexToRgb(theme.tokens.fg).join(', ')
  const [a1, a2, a3] = theme.soft ?? [0.06, 0.07, 0.14]
  out['--rule-soft'] = `rgba(${fg}, ${a1})`
  out['--frame'] = `rgba(${fg}, ${a2})`
  out['--outline'] = `rgba(${fg}, ${a3})`
  out['--disabled'] = theme.tokens.faint
  const rgb = accentRgb(theme, accent)
  out['--accent'] = `rgb(${rgb.join(', ')})`
  out['--accent-rgb'] = rgb.join(', ')
  // ClipWorks lifts toward white for hover text on dark surfaces; on light ones the lift goes darker instead.
  out['--lift'] = `rgb(${rgb.map((c) => Math.round(theme.dark ? c + (255 - c) * 0.45 : c * 0.62)).join(', ')})`
  out['--on-accent'] = onColourRgb(rgb)
  // The spine, primary buttons and the current tab use the app colour; --accent and --on-accent are the same colour under the older names.
  out['--app'] = out['--accent']
  out['--on-app'] = out['--on-accent']
  // Rec red is only for recording: the light red on light themes, the theme's own red on dark ones. Warnings need a darker amber on light grounds.
  out['--rec'] = theme.dark ? theme.tokens.off : '#C9362B'
  out['--warn'] = theme.dark ? '#E9A23B' : '#9A5B00'
  out['color-scheme'] = theme.dark ? 'dark' : 'light'
  return out
}

export function findTheme(id: string, custom: ThemeDef[]): ThemeDef {
  const now = currentThemeId(id)
  return custom.find((t) => t.id === id) ?? BUILTIN_THEMES.find((t) => t.id === now) ?? light
}

export function isBuiltin(id: string): boolean {
  return BUILTIN_THEMES.some((t) => t.id === id)
}

function clampHue(h: unknown, fallback: number): number {
  return typeof h === 'number' && Number.isFinite(h) ? ((Math.round(h) % 360) + 360) % 360 : fallback
}

export function normalizeAccent(raw: unknown): Accent {
  if (raw === 'theme' || raw === 'white' || raw === 'black') return raw
  if (typeof raw === 'number' && Number.isFinite(raw)) return clampHue(raw, 32)
  return 'theme'
}

let seq = 0
export function newThemeId(): string {
  return `custom-${Date.now().toString(36)}-${(seq++).toString(36)}`
}

/**
 * Checks a theme from a .voxworks-theme.json file or saved settings. Missing or invalid colors come from Light,
 * as RoadWorks' validateTheme does. A theme can't take a built-in's id.
 */
export function validateTheme(raw: unknown): ThemeDef {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('A theme file is a JSON object')
  const r = raw as Record<string, unknown>
  if (typeof r.name !== 'string' || !r.name.trim()) throw new Error('The theme has no name')
  const src = typeof r.tokens === 'object' && r.tokens !== null ? (r.tokens as Record<string, unknown>) : {}
  const tokens = {} as Record<ThemeToken, string>
  for (const k of THEME_TOKENS) {
    const v = src[k]
    tokens[k] = typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : light.tokens[k]
  }
  const dark = typeof r.dark === 'boolean' ? r.dark : true
  const id = typeof r.id === 'string' && /^custom-[\w-]{1,40}$/.test(r.id) ? r.id : newThemeId()
  const theme: ThemeDef = { id, name: r.name.trim().slice(0, 60), dark, hue: clampHue(r.hue, 22), tokens }
  const sv = r.sv
  if (Array.isArray(sv) && sv.length === 2 && sv.every((x) => typeof x === 'number' && x >= 0 && x <= 1)) theme.sv = [sv[0], sv[1]]
  const soft = r.soft
  if (Array.isArray(soft) && soft.length === 3 && soft.every((x) => typeof x === 'number' && x >= 0 && x <= 1)) theme.soft = [soft[0], soft[1], soft[2]]
  return theme
}

/** A built-in or custom theme copied for editing. */
export function duplicateTheme(t: ThemeDef, existing: ThemeDef[]): ThemeDef {
  const names = new Set(existing.map((x) => x.name))
  let name = `${t.name} copy`
  for (let n = 2; names.has(name); n++) name = `${t.name} copy ${n}`
  return { ...t, id: newThemeId(), name, tokens: Object.fromEntries(THEME_TOKENS.map((k) => [k, t.tokens[k].toLowerCase()])) as Record<ThemeToken, string>, sv: t.sv ? [...t.sv] : undefined, soft: t.soft ? [...t.soft] : undefined }
}

/** What Export writes: the theme without its id, so an import never collides. */
export function themeFile(t: ThemeDef): Record<string, unknown> {
  const { id: _id, ...rest } = t
  return { format: 'voxworks-theme', version: 1, ...rest }
}
