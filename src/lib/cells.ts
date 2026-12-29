// The Slicer's pattern: a sample cut into cells, and one step per cell that says which cell plays, which part of it, and
// how often. Each time is a grain. Everything here is plain data and arithmetic; the sound is made in src-tauri/src/cells.rs.

import { noEnvelope, type Envelope } from './envelope'
import { fmtSeconds } from './format'

/** Mirrors `MAX_CELLS` in src-tauri/src/cells.rs. */
export const MAX_CELLS = 64
/** Mirrors `SILENT_DB` in src-tauri/src/cells.rs: turned all the way down is silence. */
const SILENT_DB = -36
/** The counts a sample can be cut into equally. */
export const CELL_COUNTS = [4, 8, 16, 32, 64]
/** Steps shown at a time. */
export const PAGE = 8
/** The narrowest cell a line can be dragged or added to, as a share of the sample. */
const MIN_CELL = 0.004

/** What a grain does when its part of the cell runs out before the next one starts. Mirrors `Fill` in src-tauri/src/cells.rs. */
export type Fill = 'stop' | 'repeat' | 'stretch'

/** The values a step's knobs set. */
export interface StepKnobs {
  /** Where in the cell it starts, 0–1. */
  position: number
  /** How much of the cell it plays, 0–1. Never past the end of the cell. */
  size: number
  /** Beats from one grain to the next: one of `GRAINS`. The first one starts with the step. */
  grains: number
  /** Semitones, on top of the sample's own pitch change. */
  tune: number
  space: number
  ambient: number
  /** dB. */
  level: number
}

export type KnobKey = keyof StepKnobs

/** One step of the pattern. Mirrors `Step` in src-tauri/src/cells.rs. */
export interface Step extends StepKnobs {
  cell: number
  /** Keeps its time, without a sound. */
  mute: boolean
  reverse: boolean
  /** Taken out of the sequence, which gets shorter. */
  skip: boolean
  /** What changes over the time it lasts, across all its grains. */
  envelope: Envelope
}

/** The cells and what's played on them. Mirrors `Pattern` in src-tauri/src/cells.rs, without the tempo. */
export interface Pattern {
  /** Where each cell begins, as fractions of what plays of the sample. The first is 0. */
  lines: number[]
  /** One step per cell, in order. */
  steps: Step[]
  /** How long each step lasts in beats, or null for as long as its own cell. */
  stepBeats: number | null
  fill: Fill
  /** On top of every step's level. */
  gainDb: number
}

// ---- knobs ----

/** The note values grains can come at, in beats, from the slowest. D is dotted, T a triplet; 1 is a whole bar. */
export const GRAINS: [label: string, beats: number][] = [
  ['2', 8],
  ['1', 4],
  ['1/2D', 3],
  ['1/2', 2],
  ['1/4D', 1.5],
  ['1/2T', 4 / 3],
  ['1/4', 1],
  ['1/8D', 0.75],
  ['1/4T', 2 / 3],
  ['1/8', 0.5],
  ['1/16D', 0.375],
  ['1/8T', 1 / 3],
  ['1/16', 0.25],
  ['1/32D', 0.1875],
  ['1/16T', 1 / 6],
  ['1/32', 0.125],
  ['1/32T', 1 / 12]
]

/** The place in `GRAINS` of the note value closest to so many beats. */
function noteOf(beats: number): number {
  const off = (i: number) => Math.abs(Math.log(GRAINS[i][1] / beats))
  return GRAINS.reduce((best, _, i) => (off(i) < off(best) ? i : best), 0)
}

/** How the values are shown and turned, which the knobs' menus switch. */
export interface KnobUnits {
  /** Tune in cents rather than whole semitones. */
  cents: boolean
  /** Added to the level that's shown, so it's the total. */
  gainDb: number
}

interface KnobInfo {
  key: KnobKey
  name: string
  hint: string
  initial: number
  /** The first of a group, set apart from the knob before it. */
  leads?: boolean
}

/** The knobs, in the order the sound passes through them. */
export const KNOBS: KnobInfo[] = [
  { key: 'position', name: 'Position', hint: 'Where in its cell each grain starts', initial: 0 },
  { key: 'size', name: 'Size', hint: 'How much of the cell each grain plays', initial: 1 },
  { key: 'grains', name: 'Grains', hint: 'How often the part plays again while the step lasts', initial: 0.25, leads: true },
  { key: 'tune', name: 'Tune', hint: 'Pitch', initial: 0 },
  { key: 'space', name: 'Space', hint: 'Spreads the grains between left and right, at the same volume', initial: 0.2, leads: true },
  { key: 'ambient', name: 'Ambient', hint: 'Sends the grains into a reverb and flanger', initial: 0 },
  { key: 'level', name: 'Output', hint: 'The level', initial: 0, leads: true }
]

const RANGES: Record<Exclude<KnobKey, 'grains'>, [min: number, max: number]> = {
  position: [0, 0.98],
  size: [0.02, 1],
  tune: [-24, 24],
  space: [0, 1],
  ambient: [0, 1],
  level: [SILENT_DB, 0]
}

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x))

/** How far round a knob a value is, 0–1. */
export function knobTurn(key: KnobKey, value: number): number {
  if (key === 'grains') return noteOf(value) / (GRAINS.length - 1)
  const [min, max] = RANGES[key]
  return clamp((value - min) / (max - min), 0, 1)
}

/** The value that far round a knob, before rounding. */
function knobValue(key: KnobKey, turn: number): number {
  const at = clamp(turn, 0, 1)
  if (key === 'grains') return GRAINS[Math.round(at * (GRAINS.length - 1))][1]
  const [min, max] = RANGES[key]
  return min + at * (max - min)
}

/** The turns at every multiple of `by` in a knob's range, and at both its ends. */
function stopsEvery(key: Exclude<KnobKey, 'grains'>, by: number): number[] {
  const [min, max] = RANGES[key]
  const values = [min]
  for (let n = Math.floor(min / by) + 1; n * by < max - 1e-9; n++) values.push(n * by)
  return [...values, max].map((v) => knobTurn(key, v))
}

/** Where scrolling stops a knob, as turns from the lowest, which are also the marks around it. Dragging goes in between. */
export const KNOB_STOPS: Record<KnobKey, number[]> = {
  position: stopsEvery('position', 0.05),
  size: stopsEvery('size', 0.05),
  grains: GRAINS.map((_, i) => i / (GRAINS.length - 1)),
  tune: stopsEvery('tune', 1),
  space: stopsEvery('space', 0.05),
  ambient: stopsEvery('ambient', 0.05),
  level: stopsEvery('level', 2)
}

const roundTo = (v: number, unit: number) => Math.round(v / unit) * unit
/** Stops 0.1 + 0.2 from being saved as 0.30000000000000004. */
const tidy = (v: number) => Number(v.toFixed(6))

/** A value the knob can stop at. Fine turns stop at smaller ones. */
function settle(key: KnobKey, value: number, fine: boolean): number {
  switch (key) {
    case 'grains':
      return value
    case 'level':
      return tidy(roundTo(value, fine ? 0.1 : 0.5))
    default:
      return tidy(roundTo(value, fine && key !== 'tune' ? 0.001 : 0.01))
  }
}

/** Where a knob starts. */
export const initialValue = (key: KnobKey) => KNOBS.find((k) => k.key === key)!.initial

/** How much of the cell really plays: a late Position leaves less of it than Size asks for. */
export const playedSize = (s: Pick<Step, 'position' | 'size'>) => Math.min(s.size, 1 - s.position)

/** How far round a knob is, for what it really does. Only Size can be held back. */
export function reachedTurn(key: KnobKey, step: Step): number {
  return knobTurn(key, key === 'size' ? playedSize(step) : step[key])
}

/** The turn one stop on from where a step's knob is, or null at the end of it. */
export function nextStop(key: KnobKey, step: Step, dir: 1 | -1): number | null {
  const at = reachedTurn(key, step)
  if (dir > 0 ? at >= 1 : at <= 0) return null
  const stops = KNOB_STOPS[key]
  // A step tuned in cents keeps them, as it does when it's dragged: it goes on by a whole semitone.
  if (key === 'tune') return at + dir / (stops.length - 1)
  const on = stops.filter((s) => (s - at) * dir > 1e-6)
  return on.at(dir > 0 ? 0 : -1) ?? null
}

interface Turning {
  selected: number
  /** Every step moves by the same amount, so the differences between them survive. Otherwise only `selected` moves. */
  linked: boolean
  units: KnobUnits
  /** Stops at smaller values. */
  fine?: boolean
  /** Goes exactly there: a value someone typed, such as half a semitone. */
  exact?: boolean
}

/** Turns a knob by `delta` (1 is all the way round) from where every step stood in `from`. */
export function turnKnob(from: Step[], key: KnobKey, delta: number, { selected, linked, units, fine, exact }: Turning): Step[] {
  // In semitones the amount is rounded, not each result, so a step set in cents keeps them.
  const [low, high] = RANGES.tune
  const by = key === 'tune' && !units.cents && !exact ? Math.round(delta * (high - low)) / (high - low) : delta
  return from.map((s, i) => {
    if (!linked && i !== selected) return s
    // Turning Size down starts from what really plays, so every bit of the turn does something.
    const start = by < 0 && !exact ? reachedTurn(key, s) : knobTurn(key, s[key])
    return { ...s, [key]: settle(key, knobValue(key, start + by), !!(fine || exact)) }
  })
}

/** One press of an arrow key on a knob: the smallest turn that changes the selected step, or ten times as much. */
export function nudgeKnob(steps: Step[], key: KnobKey, dir: 1 | -1, big: boolean, how: Turning): Step[] {
  const [low, high] = RANGES.tune
  const smallest = key === 'tune' ? (how.units.cents ? 0.01 : 1) / (high - low) : 0.01
  const tens = key === 'tune' && !how.units.cents ? 12 : 10
  for (let n = 1; n <= 25; n++) {
    const next = turnKnob(steps, key, dir * smallest * n * (big ? tens : 1), how)
    if (next[how.selected][key] !== steps[how.selected][key]) return next
  }
  return steps
}

/** Sets a knob to a value someone typed. Linked, the other steps move by as much. */
export function typeKnob(steps: Step[], key: KnobKey, value: number, how: Turning): Step[] {
  const by = knobTurn(key, value) - knobTurn(key, steps[how.selected][key])
  return turnKnob(steps, key, by, { ...how, exact: true })
}

const signed = (v: number, digits: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(digits)}`

/** A knob's value as text: "1/16T", "−5 st", "64%". */
export function knobText(key: KnobKey, step: Step, units: KnobUnits): string {
  const v = key === 'size' ? playedSize(step) : step[key]
  switch (key) {
    case 'grains':
      return GRAINS[noteOf(v)][0]
    case 'tune':
      return units.cents ? `${signed(v * 100, 0)} ct` : `${signed(v, Number.isInteger(v) ? 0 : 2)} st`
    case 'level':
      return v <= SILENT_DB ? '−∞ dB' : `${signed(tidy(v + units.gainDb), 1)} dB`
    default:
      return `${Number((v * 100).toFixed(1))}%`
  }
}

/** The value someone typed for a knob, or null when it isn't one. Takes what `knobText` shows, with or without the unit. */
export function parseKnob(key: KnobKey, text: string, units: KnobUnits): number | null {
  const s = text.trim().replace('−', '-').replace(',', '.')
  if (key === 'grains') return GRAINS.find(([label]) => label === s.replaceAll(' ', '').toUpperCase())?.[1] ?? null
  if (key === 'level' && /^-?(∞|inf)/i.test(s)) return SILENT_DB
  const n = parseFloat(s)
  if (!Number.isFinite(n)) return null
  switch (key) {
    case 'tune':
      return settle(key, clamp(units.cents ? n / 100 : n, ...RANGES.tune), true)
    case 'level':
      return settle(key, clamp(n - units.gainDb, ...RANGES.level), true)
    default:
      return settle(key, clamp(n / 100, ...RANGES[key]), true)
  }
}

// ---- cells ----

export function newStep(cell: number): Step {
  const knobs = Object.fromEntries(KNOBS.map((k) => [k.key, k.initial])) as unknown as StepKnobs
  return { cell, ...knobs, mute: false, reverse: false, skip: false, envelope: noEnvelope() }
}

export const equalLines = (count: number) => Array.from({ length: count }, (_, i) => i / count)

/** Where a cell ends: at the next line, or the end of the sample. */
export const cellEnd = (lines: number[], cell: number) => lines[cell + 1] ?? 1

/** The cell a place in the sample is in. */
export function cellAt(lines: number[], at: number): number {
  let cell = 0
  while (cell + 1 < lines.length && lines[cell + 1] <= at + 1e-6) cell++
  return cell
}

/** The cell a step plays (`start` to `end`) and the part of it that sounds (`from` to `to`), as fractions of the sample. */
export function playedPart(lines: number[], step: Pick<Step, 'cell' | 'position' | 'size'>) {
  const start = lines[step.cell]
  const end = cellEnd(lines, step.cell)
  const from = start + step.position * (end - start)
  return { start, end, from, to: from + playedSize(step) * (end - start) }
}

type Cut = Pick<Pattern, 'lines' | 'steps'>

/**
 * Cuts into equal parts again. Each new cell takes the settings of the one it came from, and a step that plays another cell
 * goes on playing the same place in the sample.
 */
export function recut({ steps }: Cut, count: number): Cut {
  const before = steps.length
  return {
    lines: equalLines(count),
    steps: Array.from({ length: count }, (_, i) => {
      const parent = Math.min(before - 1, Math.floor((i * before) / count))
      const step = steps[parent]
      if (step.cell === parent) return { ...step, cell: i }
      const nth = i - Math.ceil((parent * count) / before)
      return { ...step, cell: clamp(Math.floor((step.cell * count) / before) + nth, 0, count - 1) }
    })
  }
}

/**
 * Splits the cell at `at` in two. The new cell takes the settings of the one it came from, and the others keep theirs. Null
 * when there's no room for another.
 */
export function splitCell({ lines, steps }: Cut, at: number): (Cut & { added: number }) | null {
  const cell = cellAt(lines, at)
  if (lines.length >= MAX_CELLS || at - lines[cell] < MIN_CELL || cellEnd(lines, cell) - at < MIN_CELL) return null
  const moved = steps.map((s) => (s.cell > cell ? { ...s, cell: s.cell + 1 } : s))
  const own = steps[cell].cell === cell
  const added = cell + 1
  return {
    lines: [...lines.slice(0, added), at, ...lines.slice(added)],
    steps: [...moved.slice(0, added), { ...moved[cell], cell: own ? added : moved[cell].cell }, ...moved.slice(added)],
    added
  }
}

/** Takes away the line a cell begins at, so the cell before it runs on. The first cell has no line to take. */
export function joinCell({ lines, steps }: Cut, cell: number): Cut | null {
  if (cell < 1 || cell >= lines.length) return null
  const without = <T>(list: T[]) => list.filter((_, i) => i !== cell)
  return { lines: without(lines), steps: without(steps).map((s) => (s.cell >= cell ? { ...s, cell: s.cell - 1 } : s)) }
}

/** Moves the line a cell begins at, stopping short of its neighbours. */
export function moveLine(lines: number[], cell: number, to: number): number[] {
  const at = clamp(to, lines[cell - 1] + MIN_CELL, cellEnd(lines, cell) - MIN_CELL)
  return lines.map((f, i) => (i === cell ? at : f))
}

// ---- time ----

/** The note values a step can last, in beats: the ones grains come at, with whole bars written as notes too. */
export const STEP_NOTES = GRAINS.map(([label, beats]): [label: string, beats: number] => [
  label.includes('/') ? label : `${label}/1`,
  beats
])

/** What the lengths of a pattern's steps and grains come from, on the sample it plays. */
export interface Timing {
  /** How long the whole sample lasts, as heard. */
  seconds: number
  /** The tempo you hear. */
  bpm: number
  stepBeats: number | null
  fill: Fill
  /** Speed and pitch are one, so Tune changes how long a part lasts. */
  repitch: boolean
}

/** Seconds each step lasts. */
export function stepSeconds(lines: number[], step: number, { stepBeats, bpm, seconds }: Omit<Timing, 'fill' | 'repitch'>): number {
  return stepBeats != null ? (stepBeats * 60) / bpm : (cellEnd(lines, step) - lines[step]) * seconds
}

/** Where each step begins in the pattern, in seconds, and after them all how long it is. A skipped step takes no time. */
export function stepStarts({ lines, steps }: Cut, timing: Timing): number[] {
  const starts = [0]
  steps.forEach((s, i) => starts.push(starts[i] + (s.skip ? 0 : stepSeconds(lines, i, timing))))
  return starts
}

/** No grain starts with less than this share of its time left in the step. Mirrors `LEAST_GRAIN` in src-tauri/src/cells.rs. */
const LEAST_GRAIN = 0.2

/** A step's grains in time, in seconds, and the part of the sample they play. */
export interface Grains {
  /** How long the step lasts, and how many grains it has room for. */
  lasts: number
  count: number
  /** From one grain to the next, and how long each of them sounds. */
  every: number
  sounds: number
  /** What's heard of the part, as fractions of the sample: all of it, unless the next grain comes sooner. */
  from: number
  to: number
  /** How much of the sample is read each second. */
  speed: number
}

/** Mirrors `Player::grain_at` and `Player::part` in src-tauri/src/cells.rs. */
export function grainsOf({ lines, steps }: Cut, index: number, timing: Timing): Grains {
  const step = steps[index]
  const { from, to } = playedPart(lines, step)
  const lasts = stepSeconds(lines, index, timing)
  const every = (step.grains * 60) / timing.bpm
  const count = 1 + Math.max(0, Math.floor(lasts / every - LEAST_GRAIN))
  const room = count > 1 ? every : lasts
  const speed =
    timing.fill === 'stretch' ? (to - from) / room : (timing.repitch ? Math.pow(2, step.tune / 12) : 1) / Math.max(0.001, timing.seconds)
  const heard = Math.min(to - from, room * speed)
  return {
    lasts,
    count,
    every,
    sounds: timing.fill === 'stop' ? heard / speed : room,
    ...(step.reverse ? { from: to - heard, to } : { from, to: from + heard }),
    speed
  }
}

/**
 * What a step reads when it's `at` (0–1) of the way through: which of its grains, and the place in the sample as a fraction.
 * The place is null when nothing is read: the step is muted, or its part ran out before the next grain. The engine also reads
 * a few milliseconds around it when it stretches.
 */
export function readingAt(cells: Cut, index: number, at: number, timing: Timing): { grain: number; place: number | null } {
  const step = cells.steps[index]
  const { lasts, count, every, speed } = grainsOf(cells, index, timing)
  const gone = at * lasts
  const grain = Math.min(count - 1, Math.floor(gone / every + 1e-9))
  const { from, to } = playedPart(cells.lines, step)
  const read = (gone - grain * every) * speed
  const into = timing.fill === 'repeat' ? read % (to - from) : read
  if (step.mute || into > to - from + 1e-9) return { grain, place: null }
  return { grain, place: step.reverse ? to - into : from + into }
}

const NOTES: typeof STEP_NOTES = [...STEP_NOTES, ['1/64', 0.0625]]

/** A length as a note when it is one, give or take what a loop's file is off by; as milliseconds or seconds when it isn't. */
export function lengthText(seconds: number, bpm: number | null): string {
  const beats = bpm ? (seconds * bpm) / 60 : 0
  return NOTES.find(([, b]) => Math.abs(beats / b - 1) < 0.01)?.[0] ?? fmtSeconds(seconds)
}

// ---- hits ----

/** How long before and after a moment its loudness is compared, in seconds. */
const BEFORE = 0.03
const AFTER = 0.012
/** How much louder it has to get: this many times, plus this much of the loudest moment. */
const RISE_TIMES = 1.5
const RISE_BY = 0.07
/** Hits don't come closer together than this, in seconds. */
const APART = 0.045

/**
 * Where hits begin, as fractions of the sample, from its waveform's `peaks` (0–255 each, evenly spaced over `seconds`). It
 * goes by loudness alone, which is what a line dragged to a hit is looking for: the edge you can see.
 */
export function findHits(peaks: Uint8Array, seconds: number): number[] {
  const n = peaks.length
  const perSecond = n / Math.max(0.01, seconds)
  const before = Math.max(1, Math.round(BEFORE * perSecond))
  const after = Math.max(1, Math.round(AFTER * perSecond))
  const apart = Math.max(1, Math.round(APART * perSecond))
  const loudest = (a: number, b: number) => {
    let m = 0
    for (let i = Math.max(0, a); i < Math.min(n, b); i++) m = Math.max(m, peaks[i])
    return m / 255
  }
  const rise = (i: number) => {
    const was = loudest(i - before, i)
    const is = loudest(i, i + after)
    return is > was * RISE_TIMES + RISE_BY ? is - was : 0
  }
  const hits: number[] = []
  let i = 0
  while (i < n) {
    if (!rise(i)) {
      i++
      continue
    }
    // The first moment that counts looks ahead to the hit, so go to where the climb is steepest, then to its foot.
    let at = i
    let most = rise(i)
    for (let j = i + 1; j < Math.min(n, i + after); j++) {
      const r = rise(j)
      if (r >= most) [at, most] = [j, r]
    }
    hits.push(at / n)
    i = at + apart
  }
  return hits
}

/** The closest of `places` to `at`, or `at` itself when there are none. */
export function nearest(places: number[], at: number): number {
  return places.reduce((best, p) => (Math.abs(p - at) < Math.abs(best - at) ? p : best), places[0] ?? at)
}
