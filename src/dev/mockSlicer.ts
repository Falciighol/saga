// The Slicer's side of the mock backend: a pattern that keeps time and says where it is, without a sound, and pictures of
// cells that look like a spectrum.

import { emit } from '@tauri-apps/api/event'
import type { LiveTakeEvent, PatternEvent, PlayedPattern } from '../lib/api'
import { playedPart, stepSeconds, stepStarts } from '../lib/cells'
import { levelAt, pointsOf } from '../lib/envelope'
import type { SampleRow } from '../lib/types'
import { newTakeId, TAKES, TAKES_SOURCE } from './mockRecord'

/** What's playing: the step it's in, when that began (performance.now()) and how long the sample lasts as heard. */
let slicing: { pattern: PlayedPattern; seconds: number; step: number; began: number; once: boolean } | null = null
let timer: number | undefined

const say = (e: Partial<PatternEvent>) =>
  void emit('slicer-transport', { playing: false, step: 0, at: 0, seconds: 0, once: false, message: null, ...e })

const lasts = ({ pattern, seconds, step }: NonNullable<typeof slicing>) => stepSeconds(pattern.lines, step, { ...pattern, seconds })

/** The first step from `step` on that's in the sequence, going round, or null when none is. */
function next(pattern: PlayedPattern, step: number): number | null {
  const n = pattern.steps.length
  for (let i = 0; i < n; i++) if (!pattern.steps[(step + i) % n].skip) return (step + i) % n
  return null
}

/** Says where the pattern is, and waits for its next step. */
function report() {
  if (!slicing) return
  const { step, began, once } = slicing
  const seconds = lasts(slicing)
  say({ playing: true, step, at: Math.min(1, (performance.now() - began) / 1000 / seconds), seconds, once })
  window.clearTimeout(timer)
  timer = window.setTimeout(
    () => {
      if (!slicing) return
      const following = once ? null : next(slicing.pattern, step + 1)
      if (following == null) return stopPattern()
      // From when it should have ended, so late timers don't add up.
      slicing = { ...slicing, step: following, began: began + seconds * 1000 }
      report()
    },
    began + seconds * 1000 - performance.now()
  )
}

export function playPattern(pattern: PlayedPattern, seconds: number, only: number | null) {
  const step = only ?? next(pattern, 0)
  if (step == null) return
  // About how long the engine takes to be heard.
  slicing = { pattern, seconds, step, began: performance.now() + 30, once: only != null }
  window.clearTimeout(timer)
  timer = window.setTimeout(report, 30)
}

export function changePattern(pattern: PlayedPattern, seconds: number) {
  if (!slicing) return
  const at = (performance.now() - slicing.began) / 1000 / lasts(slicing)
  const step = slicing.once ? Math.min(slicing.step, pattern.steps.length - 1) : next(pattern, slicing.step)
  if (step == null) return stopPattern()
  const stayed = step === slicing.step
  slicing = { ...slicing, pattern, seconds, step }
  slicing.began = performance.now() - (stayed ? Math.min(1, at) * lasts(slicing) * 1000 : 0)
  report()
}

export function stopPattern() {
  finishTake()
  window.clearTimeout(timer)
  if (slicing) say({})
  slicing = null
}

/** The live take: the sample it's of, and when it began, or null until its bar does. */
let taking: { row: SampleRow; label: string; began: number | null; timer: number } | null = null

const sayTake = (state: LiveTakeEvent['state']) => void emit('slicer-take', { state, seconds: 0 })

/** Records from the next bar, or from the first step of a pattern this starts. */
export function recordPattern(row: SampleRow, pattern: PlayedPattern, seconds: number, label: string) {
  if (taking) return
  const fresh = !slicing || slicing.once
  if (fresh) playPattern(pattern, seconds, null)
  sayTake('waiting')
  const now = slicing!
  const starts = stepStarts(now.pattern, { ...now.pattern, seconds: now.seconds, repitch: false })
  const into = fresh ? 0 : starts[now.step] + (performance.now() - now.began) / 1000
  const bar = 240 / now.pattern.bpm
  const wait = fresh ? 0.03 : Math.min(starts.at(-1)! - into, bar - (into % bar))
  const begin = () => {
    if (!taking) return
    taking.began = performance.now()
    sayTake('recording')
  }
  taking = { row, label, began: null, timer: window.setTimeout(begin, wait * 1000) }
}

export function finishTake() {
  if (!taking) return
  const { row, label, began, timer: waiting } = taking
  taking = null
  window.clearTimeout(waiting)
  sayTake('idle')
  if (began != null && slicing) land(row, slicing.pattern, slicing.seconds, (performance.now() - began) / 1000, label)
}

/** Takes about as long as the engine does with a long pattern. */
export async function renderPattern(row: SampleRow, pattern: PlayedPattern, seconds: number, passes: number, label: string) {
  await new Promise((done) => setTimeout(done, 400))
  const pass = stepStarts(pattern, { ...pattern, seconds, repitch: false }).at(-1)!
  return land(row, pattern, seconds, pass * passes, label)
}

/** Puts a take with the unsaved ones: `length` seconds of the pattern, drawn from the sample's own envelope. */
function land(source: SampleRow, pattern: PlayedPattern, seconds: number, length: number, label: string): number {
  const id = newTakeId()
  const now = Math.floor(Date.now() / 1000)
  const starts = stepStarts(pattern, { ...pattern, seconds, repitch: false })
  const env = Uint8Array.from(atob(source.peaks!), (c) => c.charCodeAt(0))
  const drawn = Array.from({ length: 512 }, (_, i) => {
    const at = ((i / 512) * length) % starts.at(-1)!
    const step = starts.findIndex((s) => s > at) - 1
    const s = pattern.steps[step]
    if (s.skip || s.mute) return 0
    const { start, end } = playedPart(pattern.lines, s)
    const grain = (s.grains * 60) / pattern.bpm
    const place = start + ((at - starts[step]) % grain) / seconds
    const { target, points } = s.envelope
    // Only a Volume envelope shows in how tall a waveform is.
    const level = target === 'volume' ? levelAt(pointsOf({ target, points }), (at - starts[step]) / (starts[step + 1] - starts[step])) : 1
    return place < end ? env[Math.floor(place * env.length)] * level : 0
  })
  const base = `${source.name} (${label})`
  let name = base
  for (let n = 2; TAKES.some((t) => t.name === name); n++) name = `${base} ${n}`
  const row: SampleRow = {
    ...source,
    id,
    sourceId: TAKES_SOURCE,
    path: `/Users/me/Library/Application Support/saga/Takes/Slicer/${name}.wav`,
    name,
    ext: 'wav',
    dir: 'Slicer',
    pack: 'Takes',
    duration: length,
    channels: 2,
    bitDepth: 24,
    kind: 'loop',
    bpm: pattern.bpm,
    bpmSource: 'name',
    peaks: btoa(String.fromCharCode(...drawn)),
    favorite: false,
    playCount: 0,
    created: now,
    added: now
  }
  TAKES.unshift(row)
  void emit('take-landed', { id, recovered: false })
  return id
}

/** A spectrum made up from the list's envelope: each hit has its own tone, and its highs die away first. */
export function mockSpectrum(env: Uint8Array, duration: number, spans: [number, number][], columns: number, bands: number): Uint8Array {
  const out = new Uint8Array(columns * bands)
  const total = spans.reduce((sum, [a, b]) => sum + b - a, 0)
  for (let column = 0; column < columns; column++) {
    let at = ((column + 0.5) / columns) * total
    const span = spans.find(([a, b]) => at < b - a || ((at -= b - a), false))
    if (!span) continue
    const place = ((span[0] + at) / duration) * env.length
    const loud = (env[Math.min(env.length - 1, Math.floor(place))] / 255) ** 0.85
    // A hit every 32nd of the sample, each around its own band.
    const hit = place / (env.length / 32)
    const since = hit % 1
    const middle = Math.abs(Math.sin(Math.floor(hit) * 2.4)) * (1 - since * 0.5)
    for (let band = 0; band < bands; band++) {
      const away = band / (bands - 1) - middle
      const tone = Math.exp(-away * away * 9) * (0.75 + 0.25 * Math.sin(column * 0.9 + band * 1.7))
      out[band * columns + column] = Math.round(255 * loud * tone)
    }
  }
  return out
}
