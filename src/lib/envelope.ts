// A step's envelope in the Slicer: a curve over the time the step lasts, and what it moves. Up always lets more through, and all
// the way up is the step without an envelope, so one shape works for a level and for a filter. Everything here is plain data and
// arithmetic; the sound is made in src-tauri/src/envelope.rs.

/** What an envelope moves. Mirrors `Target` in src-tauri/src/envelope.rs. */
export type EnvelopeTarget = 'volume' | 'lowpass' | 'highpass' | 'ambient'

/** Mirrors `Point` in src-tauri/src/envelope.rs. */
export interface EnvelopePoint {
  /** How far into the step, 0–1. The first point stays at 0 and the last at 1. */
  at: number
  /** 0–1. */
  level: number
  /** How the line to the next point curves, −1 to 1: below 0 it moves early, above 0 late. */
  bend: number
}

/** Without points it does nothing. Mirrors `Envelope` in src-tauri/src/envelope.rs. */
export interface Envelope {
  target: EnvelopeTarget
  points: EnvelopePoint[]
}

/** Mirrors `MAX_POINTS` in src-tauri/src/envelope.rs. */
const MAX_POINTS = 32
/** How sharply a line that's bent all the way curves. Mirrors `SHARPEST` in src-tauri/src/envelope.rs. */
const SHARPEST = 6
/** Hz, closed and open. Mirror `LOWPASS` and `HIGHPASS` in src-tauri/src/envelope.rs. */
const CUTOFFS = { lowpass: [60, 20_000], highpass: [8_000, 10] } as const

export const TARGETS: { target: EnvelopeTarget; name: string; hint: string }[] = [
  { target: 'volume', name: 'Volume', hint: 'The envelope turns the step down' },
  { target: 'lowpass', name: 'Low-pass', hint: 'The envelope takes the highs away, until only the lows are left' },
  { target: 'highpass', name: 'High-pass', hint: 'The envelope takes the lows away, until only the highs are left' },
  { target: 'ambient', name: 'Ambient', hint: "The envelope turns the step's Ambient down" }
]

export const targetName = (target: EnvelopeTarget) => TARGETS.find((t) => t.target === target)!.name

/** A function, because the store asks for one while it's being made. */
export function noEnvelope(): Envelope {
  return { target: 'volume', points: [] }
}

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x))
/** Fine enough for any step, and short enough to send many of them while one is dragged. */
const tidy = (v: number) => Number(v.toFixed(4))

const p = (at: number, level: number, bend = 0): EnvelopePoint => ({ at, level, bend })

/** All the way up from start to end: what there is to drag when a step has no envelope. */
const FLAT = [p(0, 1), p(1, 1)]

/** An envelope's points, or the flat line that stands for none. */
export const pointsOf = ({ points }: Envelope) => (points.length ? points : FLAT)

/** Whether it changes anything. */
export const isShaped = ({ points }: Envelope) => points.some(({ level }) => level < 1)

// ---- presets ----

/** A shape with a name. It says nothing about what the envelope moves, so each can be tried on all of it. */
export interface EnvelopePreset {
  name: string
  points: EnvelopePoint[]
}

/** One you saved. */
export interface SavedEnvelope extends EnvelopePreset {
  id: string
}

export const ENVELOPE_PRESETS: EnvelopePreset[] = [
  { name: 'Pluck', points: [p(0, 1, -0.6), p(1, 0)] },
  { name: 'Fade out', points: [p(0, 1), p(1, 0)] },
  { name: 'Swell', points: [p(0, 0, 0.5), p(1, 1)] },
  { name: 'Pump', points: [p(0, 0, 0.2), p(0.6, 1), p(1, 1)] },
  { name: 'Breathe', points: [p(0, 0, -0.3), p(0.5, 1, 0.3), p(1, 0)] },
  { name: 'Staccato', points: [p(0, 1), p(0.5, 1), p(0.5, 0), p(1, 0)] },
  { name: 'Gate', points: [0, 0.25, 0.5, 0.75].flatMap((at) => [p(at, 1), p(at + 0.125, 1), p(at + 0.125, 0), p(at + 0.25, 0)]) },
  { name: 'Echo', points: [1, 0.55, 0.3, 0.15].flatMap((level, i) => [p(i / 4, level, -0.5), p((i + 1) / 4, 0)]) }
]

const same = (a: EnvelopePoint[], b: EnvelopePoint[]) =>
  a.length === b.length && a.every((x, i) => (['at', 'level', 'bend'] as const).every((k) => Math.abs(x[k] - b[i][k]) < 1e-3))

/** The preset an envelope has the shape of, a built-in one first. */
export const presetOf = <T extends EnvelopePreset>({ points }: Envelope, presets: T[]): T | undefined =>
  presets.find((preset) => same(points, preset.points))

// ---- the curve ----

/** How far along a line is after `u` (0–1) of its time. Mirrors `bent` in src-tauri/src/envelope.rs. */
function bent(u: number, bend: number): number {
  const curve = bend * SHARPEST
  return Math.abs(curve) < 1e-3 ? u : Math.expm1(curve * u) / Math.expm1(curve)
}

/** The line a place in the step is on: the one that begins at this point. */
function lineAt(points: EnvelopePoint[], at: number): number {
  let i = 0
  while (i + 2 < points.length && points[i + 1].at <= at) i++
  return i
}

/** The level at a place in the step, 0–1. Mirrors `Shape::level` in src-tauri/src/envelope.rs, which also takes a moment over edges. */
export function levelAt(points: EnvelopePoint[], at: number): number {
  const i = lineAt(points, at)
  const [a, b] = [points[i], points[i + 1]]
  if (!b || at <= a.at) return a.level
  if (at >= b.at) return b.level
  return a.level + (b.level - a.level) * bent((at - a.at) / (b.at - a.at), a.bend)
}

/** Pieces a bent line is drawn in. */
const PIECES = 24

/** One line of the shape as an SVG path in a box of this size. `on` goes on from where the last one ended. */
export function linePath(points: EnvelopePoint[], line: number, width: number, height: number, on = false): string {
  const [a, b] = [points[line], points[line + 1]]
  const place = (u: number) => {
    const x = (a.at + (b.at - a.at) * u) * width
    const y = (1 - a.level - (b.level - a.level) * bent(u, a.bend)) * height
    return `${x.toFixed(2)} ${y.toFixed(2)}`
  }
  const straight = !a.bend || a.at === b.at || a.level === b.level
  const stops = straight ? [1] : Array.from({ length: PIECES }, (_, i) => (i + 1) / PIECES)
  return `${on ? '' : `M${place(0)}`}${stops.map((u) => `L${place(u)}`).join('')}`
}

/** The whole shape as an SVG path in a box of this size. */
export const shapePath = (points: EnvelopePoint[], width: number, height: number) =>
  points
    .slice(1)
    .map((_, i) => linePath(points, i, width, height, i > 0))
    .join('')

// ---- changing it ----

/** Moves a point, stopping at its neighbours. The first and last only go up and down. */
export function movePoint(points: EnvelopePoint[], index: number, at: number, level: number): EnvelopePoint[] {
  const [before, after] = [points[index - 1], points[index + 1]]
  const place = before && after ? tidy(clamp(at, before.at, after.at)) : points[index].at
  return points.map((x, i) => (i === index ? { ...x, at: place, level: tidy(clamp(level, 0, 1)) } : x))
}

/** Adds a point. On the line that's there, the shape stays as it was. Null when there's no room for another. */
export function addPoint(points: EnvelopePoint[], at: number, level: number): { points: EnvelopePoint[]; added: number } | null {
  if (points.length >= MAX_POINTS || at <= 0 || at >= 1) return null
  const i = lineAt(points, at)
  const [a, b] = [points[i], points[i + 1]]
  // A part of a bent line is the same curve, bent by as much less as it's shorter.
  const u = b.at > a.at ? (at - a.at) / (b.at - a.at) : 0
  const added = { at: tidy(at), level: tidy(clamp(level, 0, 1)), bend: tidy(a.bend * (1 - u)) }
  return { points: [...points.slice(0, i), { ...a, bend: tidy(a.bend * u) }, added, ...points.slice(i + 1)], added: i + 1 }
}

/** Takes a point away. The first and last can't go. */
export function removePoint(points: EnvelopePoint[], index: number): EnvelopePoint[] | null {
  const [before, gone, after] = [points[index - 1], points[index], points[index + 1]]
  if (!before || !after) return null
  // The two lines become one again if they led the same way.
  const between = (gone.level - before.level) * (after.level - gone.level) >= 0
  const bend = between ? tidy(clamp(before.bend + gone.bend, -1, 1)) : 0
  return points.flatMap((x, i) => (i === index ? [] : [i === index - 1 ? { ...x, bend } : x]))
}

/** What dragging a line does: a level one goes up and down, an edge goes left and right, and any other bends. */
export function lineKind(points: EnvelopePoint[], line: number): 'level' | 'edge' | 'slope' {
  const [a, b] = [points[line], points[line + 1]]
  if (Math.abs(b.level - a.level) < 0.005) return 'level'
  return b.at - a.at < 0.002 ? 'edge' : 'slope'
}

/** The line after it was dragged so far, in shares of the step and of the whole level, from how it was in `points`. */
export function dragLine(points: EnvelopePoint[], line: number, along: number, up: number): EnvelopePoint[] {
  const [a, b] = [points[line], points[line + 1]]
  const move = (change: (x: EnvelopePoint) => Partial<EnvelopePoint>) =>
    points.map((x, i) => (i === line || i === line + 1 ? { ...x, ...change(x) } : x))
  switch (lineKind(points, line)) {
    case 'level':
      return move((x) => ({ level: tidy(clamp(x.level + up, 0, 1)) }))
    case 'edge': {
      const [before, after] = [points[line - 1], points[line + 2]]
      if (!before || !after) return points
      const at = tidy(clamp(a.at + along, before.at, after.at))
      return move(() => ({ at }))
    }
    case 'slope': {
      // The middle of the line follows the pointer: it's at 1 / (1 + e^(curve / 2)) of the way, which says how far to bend it.
      const least = 1 / (1 + Math.exp(SHARPEST / 2))
      const middle = clamp(bent(0.5, a.bend) + up / (b.level - a.level), least, 1 - least)
      const bend = tidy(clamp((2 * Math.log(1 / middle - 1)) / SHARPEST, -1, 1))
      return points.map((x, i) => (i === line ? { ...x, bend } : x))
    }
  }
}

export const straighten = (points: EnvelopePoint[], line: number) => points.map((x, i) => (i === line ? { ...x, bend: 0 } : x))

/** What a level comes to: "−6.0 dB", "1.2 kHz", or how much is left of a step's `ambient`. */
export function levelText(target: EnvelopeTarget, level: number, ambient: number): string {
  if (target === 'ambient') return `${Math.round(level * ambient * 100)}%`
  if (target === 'volume') return level <= 0 ? '−∞ dB' : level >= 0.995 ? '0 dB' : `−${(-20 * Math.log10(level)).toFixed(1)} dB`
  if (level >= 1) return 'Open'
  const [closed, open] = CUTOFFS[target]
  const hz = closed * Math.pow(open / closed, level)
  return hz < 1000 ? `${Math.round(hz)} Hz` : `${Number((hz / 1000).toFixed(1))} kHz`
}
