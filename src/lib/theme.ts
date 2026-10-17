// The palette lives here (not in CSS) so canvas drawing uses the exact same colors. It follows the Saga design system
// (design/saga-design-system): one ground for every accent, a pack of ramps per accent, and roles picked from them.
// Every text and fill pair below passes WCAG AA in each accent and both themes; re-check before moving a stop.

import { hex, ramp, rgba, type Ramp } from './color'

export type ThemePref = 'system' | 'dark' | 'light'
export type ResolvedTheme = 'dark' | 'light'
export type Accent = 'violet' | 'blue' | 'mint' | 'lime' | 'amber' | 'coral'

interface Hue {
  hue: number
  chroma: number
}

interface Pack {
  label: string
  brand: Hue
  success: Hue
  danger: Hue
  warning: Hue
  info: Hue
}

const STATUS = {
  success: { hue: 152, chroma: 0.14 },
  danger: { hue: 30, chroma: 0.185 },
  warning: { hue: 78, chroma: 0.15 },
  info: { hue: 232, chroma: 0.13 }
}

/** Each accent moves any status hue within 26° of its own, so a selected row never reads as a status. */
export const ACCENTS: Record<Accent, Pack> = {
  violet: { label: 'Violet', brand: { hue: 288, chroma: 0.165 }, ...STATUS },
  blue: { label: 'Blue', brand: { hue: 260, chroma: 0.145 }, ...STATUS, info: { hue: 205, chroma: 0.13 } },
  mint: { label: 'Mint', brand: { hue: 167, chroma: 0.13 }, ...STATUS, success: { hue: 136, chroma: 0.14 } },
  lime: { label: 'Lime', brand: { hue: 125, chroma: 0.165 }, ...STATUS, success: { hue: 158, chroma: 0.13 } },
  amber: { label: 'Amber', brand: { hue: 79, chroma: 0.145 }, ...STATUS, warning: { hue: 106, chroma: 0.14 } },
  coral: { label: 'Coral', brand: { hue: 34, chroma: 0.17 }, ...STATUS, danger: { hue: 6, chroma: 0.18 } }
}

export const ACCENT_ORDER: Accent[] = ['violet', 'blue', 'mint', 'lime', 'amber', 'coral']

// The ground: warm paper at the light end, cool graphite at the dark end. Its chroma fades out through the middle, where
// the hue changes, so the change never shows. The dark stops are spaced so four text levels pass AA in light mode.
const GROUND_L = [0.985, 0.958, 0.92, 0.865, 0.745, 0.665, 0.495, 0.43, 0.355, 0.215, 0.17]
const GROUND_C = [0.75, 0.85, 0.55, 0.2, 0.05, 0.05, 0.2, 0.5, 0.75, 0.9, 0.85]
const GROUND_HUE = [92, 92, 92, 92, 92, 262, 262, 262, 262, 262, 262]
const GROUND = ramp(GROUND_L, GROUND_C, 0.009, GROUND_HUE)

// Tailwind v4's lightness spine for the colored ramps. White text on 600 passes AA, and so does dark ink on 400.
const COLOR_L = [0.97, 0.932, 0.882, 0.809, 0.707, 0.623, 0.546, 0.488, 0.424, 0.379, 0.282]
const COLOR_C = [0.1, 0.19, 0.36, 0.58, 0.84, 1.0, 0.98, 0.88, 0.76, 0.66, 0.46]
const colorRamp = (h: Hue) => ramp(COLOR_L, COLOR_C, h.chroma, h.hue)

/** The accent's swatch in Settings. */
export const accentSwatch = (a: Accent) => hex(colorRamp(ACCENTS[a].brand)[400])

export interface Palette {
  /** The window, behind the list and the Lab. */
  bg: string
  /** Title bar and sidebar. */
  chrome: string
  /** Cards, popovers, menus and dialogs. */
  panel: string
  /** Hover, and quiet fills such as a segmented control's track. */
  raised: string
  /** A stronger fill: pressed, open, or hovered inside something already raised. */
  raised2: string
  /** The chosen segment of a segmented control. */
  seg: string
  /** Dividers and card edges. */
  line: string
  /** Control edges: inputs, chips, ghost buttons, popovers. */
  line2: string
  /** A control's edge on hover. */
  line3: string
  text: string
  text2: string
  text3: string
  /** Placeholders, counts and faint glyphs. Still passes AA. */
  text4: string
  /** Fills: the primary button, the playing row's play button, a switch that's on, focus rings, playheads. */
  accent: string
  accentHover: string
  /** Accent text and icons. */
  accentInk: string
  /** Selected rows, the active nav item and chips that are on. */
  accentSoft: string
  /** Waveforms and meters. */
  accentWave: string
  /** Text and icons drawn on `accent` or `dangerFill`. */
  onAccent: string
  success: string
  successSoft: string
  danger: string
  dangerSoft: string
  /** A destructive button. */
  dangerFill: string
  warning: string
  warningSoft: string
  info: string
  infoSoft: string
  wave: string
  wave2: string
  /** Recording, and only recording: the Record button, the REC dot, a take being written. A cooler, deeper red than
   *  the destructive one and every accent, so it reads as "recording" next to all of them. It doesn't change with the
   *  accent. */
  rec: string
  /** `rec` as a quiet fill, for the armed ring. */
  recSoft: string
  /** Marks drawn on `rec`, such as the stop square. */
  onRec: string
  /** The Lab keyboard's black keys, darker than any surface in either theme. */
  keyBlack: string
  keyBlackText: string
  overlay: string
  shadow: string
}

// The dark theme sits on true black, with cards a step above it, so OLED screens switch their pixels off.
const OLED_BG = '#000000'
const OLED_PANEL = '#0e0e10'

const status = (r: Ramp, ink: 300 | 700) => ({ ink: hex(r[ink]), soft: rgba(r[500], 0.12) })

export function palette(theme: ResolvedTheme, accent: Accent): Palette {
  const pack = ACCENTS[accent]
  const brand = colorRamp(pack.brand)
  const s = (stop: keyof Ramp) => hex(GROUND[stop])
  const dark = theme === 'dark'
  const ink = dark ? 300 : 700
  const [success, danger, warning, info] = [pack.success, pack.danger, pack.warning, pack.info].map((h) => status(colorRamp(h), ink))
  const fill = (r: Ramp) => hex(r[dark ? 400 : 600])
  const tint = dark ? '255 255 255' : '40 32 16'

  return {
    bg: dark ? OLED_BG : s(100),
    chrome: dark ? OLED_BG : s(50),
    panel: dark ? OLED_PANEL : s(50),
    raised: `rgb(${tint} / ${dark ? 0.04 : 0.05})`,
    raised2: `rgb(${tint} / 0.08)`,
    seg: dark ? 'rgb(255 255 255 / 0.12)' : s(50),
    line: dark ? 'rgb(255 255 255 / 0.06)' : s(200),
    line2: dark ? 'rgb(255 255 255 / 0.1)' : s(300),
    line3: dark ? 'rgb(255 255 255 / 0.16)' : s(400),
    text: dark ? s(100) : s(900),
    text2: dark ? s(300) : s(800),
    text3: dark ? s(400) : s(700),
    text4: dark ? s(500) : s(600),
    accent: fill(brand),
    accentHover: hex(brand[dark ? 300 : 700]),
    accentInk: hex(brand[ink]),
    accentSoft: rgba(brand[dark ? 400 : 500], dark ? 0.14 : 0.12),
    accentWave: fill(brand),
    onAccent: dark ? s(950) : '#ffffff',
    success: success.ink,
    successSoft: success.soft,
    danger: danger.ink,
    dangerSoft: danger.soft,
    dangerFill: fill(colorRamp(pack.danger)),
    warning: warning.ink,
    warningSoft: warning.soft,
    info: info.ink,
    infoSoft: info.soft,
    wave: dark ? s(700) : s(300),
    wave2: s(500),
    rec: dark ? '#f0444f' : '#d42536',
    recSoft: dark ? 'rgb(240 68 79 / 0.16)' : 'rgb(212 37 54 / 0.14)',
    onRec: '#ffffff',
    keyBlack: dark ? '#0b0c0e' : '#2a2b2e',
    keyBlackText: dark ? '#868a91' : '#c9c7c1',
    overlay: dark ? 'rgb(0 0 0 / 0.6)' : 'rgb(28 24 16 / 0.32)',
    shadow: dark
      ? '0 18px 48px rgb(0 0 0 / 0.5), 0 0 0 1px rgb(255 255 255 / 0.04)'
      : '0 18px 48px rgb(40 30 10 / 0.16), 0 0 0 1px rgb(0 0 0 / 0.05)'
  }
}

/** `accentHover` → `--accent-hover`. */
const varName = (key: string) => `--${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`

export function applyPalette(p: Palette, theme: ResolvedTheme) {
  const root = document.documentElement
  for (const [key, value] of Object.entries(p)) root.style.setProperty(varName(key), value)
  root.dataset.theme = theme
  root.style.colorScheme = theme
}

/** Colors offered for collections; distinct in lightness as well as hue. They're the user's data, not the theme's. */
export const COLLECTION_COLORS = [
  { name: 'Amber', hex: '#D9A441' },
  { name: 'Blue', hex: '#6FA3D8' },
  { name: 'Violet', hex: '#B887D6' },
  { name: 'Green', hex: '#5DBB8A' },
  { name: 'Coral', hex: '#E07C6A' },
  { name: 'Grey', hex: '#9AA0A8' }
]
