import { useMemo } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import {
  CELL_COUNTS,
  equalLines,
  GRAINS,
  initialValue,
  joinCell,
  KNOBS,
  moveLine,
  nearest,
  newStep,
  nextStop,
  nudgeKnob,
  PAGE,
  parseKnob,
  reachedTurn,
  recut,
  splitCell,
  turnKnob,
  typeKnob,
  type KnobKey,
  type KnobUnits,
  type Pattern,
  type Step,
  type StepKnobs,
  type Timing
} from '../lib/cells'
import { spansLength, type Cut, type Span } from '../lib/cuts'
import { ENVELOPE_PRESETS, noEnvelope, type Envelope, type EnvelopePoint, type EnvelopeTarget, type SavedEnvelope } from '../lib/envelope'
import { fmtBpm, hasTempo } from '../lib/format'
import { computeProcessing, keyLabel, type Edit, type ProcessParams, type Project, type StretchMode } from '../lib/processing'
import type { SampleRow } from '../lib/types'
import { useBrowse } from './browse'
import { clampBpm, editFor, useEdits, useProject } from './project'
import { toast } from './toasts'

/** Whose tempo the pattern plays at: the project's, the sample's own, or one of its own. */
export type TempoFrom = 'project' | 'sample' | 'custom'

/** What can turn every step together: each knob, and the envelope. */
export type Linkable = KnobKey | 'envelope'

/** What undo steps back through: everything about the pattern, and the step that was selected. */
interface Snapshot extends Pattern {
  /** Without `stepBeats`, steps last as long as their own cells rather than by themselves (`autoBeats`). */
  byCell: boolean
  /** How many equal cells the sample was last cut into, which is what steps lasting by themselves go by. */
  parts: number
  tempoFrom: TempoFrom
  /** The tempo `custom` plays at, once one has been set. */
  ownBpm: number | null
  /** Cut into equal parts, or where you put the lines. */
  cut: 'equal' | 'manual'
  /** Knobs that turn every step together, and whether the envelope is the same for every step. */
  linked: Record<Linkable, boolean>
  selected: number
}

interface SlicerValues extends Snapshot {
  /** The eight steps the pads show, counted from 0. */
  page: number
  /** The pads turn to the page of the step that's playing. */
  follow: boolean
  /** What the step display shows: the step's cell, or its envelope in time. */
  display: 'sound' | 'envelope'
  /** The envelope shapes you saved, in the order you did. */
  envelopes: SavedEnvelope[]
  /** Tune is turned and shown in cents. It only changes how the value looks, so undo leaves it alone. */
  cents: boolean
  /** How many times Render writes the pattern. */
  passes: number
  /** The sample the lines were last put on by hand, until another one has been offered an equal cut. */
  cutOn: number | null
}

interface SlicerState extends SlicerValues {
  /** The sample being sliced: the last one selected that has a sound. The pattern isn't tied to it. */
  row: SampleRow | null
  /** The part of the sample the waveform shows, 0–1. */
  view: [from: number, to: number]
  /** The next click on the waveform chooses the cell the selected step plays. */
  picking: boolean
  /** The cell a step is about to play, lit on the waveform while its thread is dragged or a cell is being picked. */
  pointing: { step: number; cell: number } | null
  undo: Snapshot[]
  redo: Snapshot[]
  copied: (StepKnobs & Pick<Step, 'reverse' | 'envelope'>) | null
}

const FIRST_COUNT = 16
const EVERYTHING: [number, number] = [0, 1]
/** The least of a sample the waveform zooms in to. */
const MIN_VIEW = 0.02
const HISTORY = 200
/** What "+6 dB output" adds. */
export const BOOST_DB = 6

/** The Slicer's pattern, remembered between launches. It stays put when another sample is selected. */
export const useSlicer = create<SlicerState>()(
  persist(
    (): SlicerState => ({
      lines: equalLines(FIRST_COUNT),
      steps: Array.from({ length: FIRST_COUNT }, (_, i) => newStep(i)),
      stepBeats: null,
      byCell: false,
      parts: FIRST_COUNT,
      tempoFrom: 'project',
      ownBpm: null,
      fill: 'stop',
      gainDb: 0,
      cut: 'equal',
      linked: { position: false, size: true, grains: true, tune: true, space: true, ambient: true, level: true, envelope: true },
      selected: 0,
      page: 0,
      follow: false,
      display: 'sound',
      envelopes: [],
      cents: false,
      passes: 2,
      cutOn: null,
      row: null,
      view: EVERYTHING,
      picking: false,
      pointing: null,
      undo: [],
      redo: [],
      copied: null
    }),
    {
      name: 'saga-slicer',
      version: 4,
      migrate: (saved, version) => {
        const noted = version < 2 ? grainsAsNotes(saved as SlicerValues & { inTime?: boolean }) : (saved as SlicerValues)
        const timed = version < 3 ? stepsByThemselves(noted) : noted
        return (version < 4 ? stepsWithEnvelopes(timed) : timed) as SlicerState
      },
      partialize: (s): SlicerValues => ({
        ...snapshot(s),
        page: s.page,
        follow: s.follow,
        display: s.display,
        envelopes: s.envelopes,
        cents: s.cents,
        passes: s.passes,
        cutOn: s.cutOn
      })
    }
  )
)

/** Before version 2 grains were counted per second, or per beat with `inTime`. Only the second kind has a note value to keep. */
function grainsAsNotes({ inTime, ...saved }: SlicerValues & { inTime?: boolean }): SlicerValues {
  const note = (perBeat: number) => GRAINS.find(([, beats]) => inTime && Math.abs(beats * perBeat - 1) < 0.01)?.[1]
  return { ...saved, steps: saved.steps.map((s) => ({ ...s, grains: note(s.grains) ?? initialValue('grains') })) }
}

/**
 * Before version 3 steps lasted as long as their cells unless they had a note value, and the count they were cut into wasn't kept.
 * These three have to be function declarations: the store reads what was saved while it's being made, before any `const` below it.
 */
function stepsByThemselves(saved: SlicerValues): SlicerValues {
  return { ...saved, byCell: false, parts: nearest(CELL_COUNTS, saved.steps.length) }
}

/** Before version 4 steps had no envelope. */
function stepsWithEnvelopes(saved: SlicerValues): SlicerValues {
  return { ...saved, steps: saved.steps.map((s) => ({ ...s, envelope: noEnvelope() })), linked: { ...saved.linked, envelope: true } }
}

// A MIDI file has no sound to cut, so selecting one leaves the last sample in place.
useBrowse.subscribe(({ selected }, before) => {
  if (selected === before.selected || selected?.kind === 'midi') return
  const { row } = useSlicer.getState()
  useSlicer.setState(selected?.id === row?.id ? { row: selected } : { row: selected, view: EVERYTHING })
})

// ---- the sample as the pattern plays it ----

/** What there is to cut: the sample after the editor's region, cuts and reverse, at the tempo it's heard at. */
export interface SlicedSound {
  row: SampleRow
  /** The parts of the file that are left, in seconds, and the ones among them that are silenced. */
  kept: Span[]
  silences: Cut[]
  reverse: boolean
  /** Seconds of the file, and seconds as heard. */
  length: number
  seconds: number
  /** The tempo you hear, counted in the same beats as the ruler (a 174 BPM loop can be counted at 87), or null without one. */
  bpm: number | null
  /** The tempo steps and grains are counted at: the one you hear, or the one that was chosen for a sample without one. */
  tempo: number
  /** Where that comes from. A sample without a tempo has none to give, so it plays at the project's. */
  tempoFrom: TempoFrom
  /** Seconds of the file per beat. */
  beat: number | null
  /** How far its pitch is from the file's, before any step is tuned. */
  semitones: number
  mode: StretchMode
  /** What the engine makes of the file: the same as the preview's. */
  params: ProcessParams
}

type Tempo = Pick<Snapshot, 'tempoFrom' | 'ownBpm'>

export function slicedSound(row: SampleRow, project: Project, edit: Edit, { tempoFrom, ownBpm }: Tempo): SlicedSound {
  const from = tempoFrom === 'sample' && !hasTempo(row) ? 'project' : tempoFrom
  // The pattern chooses for itself whether to follow the project, whatever Sync says for the rest of Saga.
  const at = { ...project, sync: from !== 'sample' }
  if (from === 'sample') at.bpm = row.bpm!
  if (from === 'custom') at.bpm = ownBpm ?? project.bpm
  // Next to the project's tempo a loop may count as half or double time, as in the preview. One that's typed means the
  // loop's own beats, or lowering it would speed the cells up where the count changes.
  const literal = from === 'custom' && edit.multiplier === 'auto'
  const p = computeProcessing(row, at, literal ? { ...edit, multiplier: 1 } : edit)
  const length = spansLength(p.kept)
  const bpm = p.sourceBpm && p.sourceBpm * p.rate
  return {
    row,
    kept: p.kept,
    silences: edit.cuts.filter((c) => c.silence),
    reverse: edit.reverse,
    length,
    seconds: length / p.rate,
    bpm,
    tempo: bpm || at.bpm,
    tempoFrom: from,
    beat: p.sourceBpm && 60 / p.sourceBpm,
    semitones: p.semitones,
    mode: p.mode,
    params: p.params
  }
}

/** The sample as it's heard right now, or null without one. */
export function soundNow(): SlicedSound | null {
  const s = useSlicer.getState()
  return s.row && slicedSound(s.row, useProject.getState(), editFor(s.row.id), s)
}

/** What a take of the pattern is called after the sample's name, so its tempo and key can be read from there: "chopped, 120 BPM,
 *  Dm". The key is left out when the steps aren't all tuned alike. */
export function takeLabel({ row, tempo, semitones }: SlicedSound, steps: Step[]): string {
  const [first, ...rest] = steps.filter((s) => !s.skip && !s.mute).map((s) => s.tune)
  const up = semitones + (first ?? 0)
  const inKey = row.keyPc != null && (row.keyMode === 0 || row.keyMode === 1) && rest.every((t) => t === first)
  const key = inKey && Math.abs(up - Math.round(up)) < 0.05 && keyLabel(row.keyPc! + Math.round(up), row.keyMode!)
  return ['chopped', `${fmtBpm(tempo)} BPM`, key].filter(Boolean).join(', ')
}

type StepLength = Pick<Snapshot, 'stepBeats' | 'byCell' | 'parts' | 'cut'>

/** How long steps last by themselves, in beats: an equal share of the sample, wherever its lines are moved to, or 1/16 when it has
 *  no tempo. */
export const autoBeats = ({ parts }: Pick<Snapshot, 'parts'>, { bpm, tempo, seconds }: SlicedSound) =>
  bpm ? (seconds * tempo) / 60 / parts : 0.25

/** How long steps last in beats, or null for as long as their own cells. */
export function stepBeatsFor(s: StepLength, sound: SlicedSound): number | null {
  if (s.stepBeats != null) return s.stepBeats
  // Equal cells are that share already. Left to the engine, which counts their frames, an untouched loop comes out as it was.
  return s.byCell || (s.cut === 'equal' && sound.bpm) ? null : autoBeats(s, sound)
}

/** What the lengths of the pattern's steps and grains come from. */
export const timingOf = (s: StepLength & Pick<Snapshot, 'fill'>, sound: SlicedSound): Timing => ({
  seconds: sound.seconds,
  bpm: sound.tempo,
  stepBeats: stepBeatsFor(s, sound),
  fill: s.fill,
  repitch: sound.mode === 'repitch'
})

/** `timingOf`, for components. */
export function useTiming(sound: SlicedSound): Timing {
  const stepBeats = useSlicer((s) => s.stepBeats)
  const byCell = useSlicer((s) => s.byCell)
  const parts = useSlicer((s) => s.parts)
  const cut = useSlicer((s) => s.cut)
  const fill = useSlicer((s) => s.fill)
  return useMemo(() => timingOf({ stepBeats, byCell, parts, cut, fill }, sound), [stepBeats, byCell, parts, cut, fill, sound])
}

/** Stretch or Repitch is the project's setting; one made for this sample alone gives way to it. */
export function setStretchMode(mode: StretchMode) {
  useProject.getState().set({ mode })
  const { row } = useSlicer.getState()
  if (row && editFor(row.id).mode != null) useEdits.getState().update(row.id, { mode: null })
}

// ---- undo ----

function snapshot(s: Snapshot): Snapshot {
  const { lines, steps, stepBeats, byCell, parts, tempoFrom, ownBpm, fill, gainDb, cut, linked, selected } = s
  return { lines, steps, stepBeats, byCell, parts, tempoFrom, ownBpm, fill, gainDb, cut, linked, selected }
}

const pageOf = (step: number) => Math.floor(step / PAGE)

/** What `change` takes. Where the lines were put isn't undone with them. */
type Patch = Partial<Snapshot & Pick<SlicerValues, 'cutOn'>>

/** Changes the pattern, as one step of undo. */
function change(patch: Patch) {
  const s = useSlicer.getState()
  useSlicer.setState({
    ...patch,
    ...(patch.selected != null && { page: pageOf(patch.selected) }),
    undo: [...s.undo.slice(1 - HISTORY), snapshot(s)],
    redo: []
  })
}

/** Changes the pattern over and over during a drag, which is one step of undo however far it goes. */
function dragChange() {
  let begun = false
  return (patch: Patch) => {
    if (begun) useSlicer.setState(patch)
    else change(patch)
    begun = true
  }
}

/** Steps back through the changes to the pattern, or on again. */
export function undoSlice(forward = false) {
  const s = useSlicer.getState()
  const [from, to] = forward ? [s.redo, s.undo] : [s.undo, s.redo]
  const next = from[from.length - 1]
  if (!next) return
  const rest = from.slice(0, -1)
  const kept = [...to, snapshot(s)]
  useSlicer.setState({ ...next, page: pageOf(next.selected), ...(forward ? { redo: rest, undo: kept } : { undo: rest, redo: kept }) })
}

// ---- cells ----

/** Cuts the sample into this many equal cells. */
export function cutEqually(count: number) {
  const s = useSlicer.getState()
  if (s.cut === 'equal' && s.steps.length === count) return
  const selected = Math.min(count - 1, Math.floor((s.selected * count) / s.steps.length))
  change({ ...recut(s, count), cut: 'equal', parts: count, selected })
}

/** Equal goes back to the nearest even count; Manual keeps the lines where they are, to be moved. */
export function setCutBy(cut: 'equal' | 'manual') {
  const s = useSlicer.getState()
  if (cut === s.cut) return
  if (cut === 'equal') cutEqually(nearest(CELL_COUNTS, s.steps.length))
  else change({ cut })
}

/** The lines were just put where they are by hand, on the sample that's there now. */
const byHand = () => ({ cut: 'manual', cutOn: useSlicer.getState().row?.id ?? null }) as const

/** Another sample keeps the lines where they were put on the last one, though its hits are elsewhere. Offers an equal cut, once. */
export function offerEqualCut() {
  const { row, cut, cutOn } = useSlicer.getState()
  if (cut !== 'manual' || cutOn == null || !row || row.id === cutOn) return
  useSlicer.setState({ cutOn: null })
  toast('The cells are still where you put them on the last sample', 'info', { label: 'Cut equally', run: () => setCutBy('equal') })
}

/** Begins a new cell at a place in the sample. */
export function addCell(at: number) {
  const split = splitCell(useSlicer.getState(), at)
  if (!split) return
  const { added, ...cells } = split
  change({ ...cells, ...byHand(), selected: added })
}

/** Takes away the line a cell begins at. */
export function removeLine(cell: number) {
  const s = useSlicer.getState()
  const joined = joinCell(s, cell)
  if (joined) change({ ...joined, ...byHand(), selected: s.selected >= cell ? s.selected - 1 : s.selected })
}

/** Starts dragging the line a cell begins at. Returns what to call with where it should go. */
export function grabLine(cell: number) {
  const { lines } = useSlicer.getState()
  const move = dragChange()
  return (at: number) => move({ lines: moveLine(lines, cell, at), ...byHand() })
}

// ---- steps ----

export function selectStep(step: number) {
  const last = useSlicer.getState().steps.length - 1
  const selected = Math.max(0, Math.min(last, step))
  useSlicer.setState({ selected, page: pageOf(selected) })
}

/** Turns to the pads before or after the ones showing. */
export function turnPage(by: 1 | -1) {
  const { page, steps } = useSlicer.getState()
  useSlicer.setState({ page: Math.max(0, Math.min(pageOf(steps.length - 1), page + by)) })
}

const patchStep = (steps: Step[], step: number, patch: Partial<Step>) => steps.map((s, i) => (i === step ? { ...s, ...patch } : s))

/** Makes a step play another cell. It keeps its knobs. */
export function playCell(step: number, cell: number) {
  const { steps } = useSlicer.getState()
  if (steps[step].cell !== cell) change({ steps: patchStep(steps, step, { cell }) })
}

/** The previous or next cell for the selected step, going round at the ends. */
export function stepCell(by: 1 | -1) {
  const { steps, selected } = useSlicer.getState()
  playCell(selected, (steps[selected].cell + by + steps.length) % steps.length)
}

/** Starts dragging a step's thread. Returns what to call with the cell it's over. */
export function grabThread(step: number) {
  const move = dragChange()
  return (cell: number) => {
    const { steps } = useSlicer.getState()
    useSlicer.setState({ pointing: { step, cell } })
    if (steps[step].cell !== cell) move({ steps: patchStep(steps, step, { cell }) })
  }
}

export function toggleStep(step: number, what: 'mute' | 'reverse' | 'skip') {
  const { steps } = useSlicer.getState()
  change({ steps: patchStep(steps, step, { [what]: !steps[step][what] }) })
}

const knobsOf = (step: Step) => Object.fromEntries(KNOBS.map(({ key }) => [key, step[key]])) as unknown as StepKnobs

export function copyStep(step: number) {
  const s = useSlicer.getState().steps[step]
  useSlicer.setState({ copied: { ...knobsOf(s), reverse: s.reverse, envelope: s.envelope } })
}

/** Gives a step the copied one's knobs and envelope. It goes on playing its own cell. */
export function pasteStep(step: number) {
  const { copied, steps } = useSlicer.getState()
  if (copied) change({ steps: patchStep(steps, step, copied) })
}

/** Gives every step this one's knobs and envelope. */
export function copyToAll(step: number) {
  const { steps } = useSlicer.getState()
  const { envelope } = steps[step]
  const knobs = knobsOf(steps[step])
  change({ steps: steps.map((s) => ({ ...s, ...knobs, envelope })) })
}

// ---- knobs ----

export const unitsOf = ({ cents, gainDb }: Pick<SlicerState, 'cents' | 'gainDb'>): KnobUnits => ({ cents, gainDb })

const turning = (s: SlicerState, key: KnobKey) => ({ selected: s.selected, linked: s.linked[key], units: unitsOf(s) })
const differs = (a: Step[], b: Step[], key: KnobKey) => a.some((s, i) => s[key] !== b[i][key])

/** Starts turning a knob. Returns what to call with how far it has been turned since, where 1 is all the way round. */
export function grabKnob(key: KnobKey) {
  const from = useSlicer.getState().steps
  const turn = dragChange()
  return (delta: number, fine: boolean) => {
    const s = useSlicer.getState()
    const steps = turnKnob(from, key, delta, { ...turning(s, key), fine })
    if (differs(steps, s.steps, key)) turn({ steps })
  }
}

/** Scrolling that pauses for longer than this, in milliseconds, is another step of undo. */
const SCROLL_PAUSE = 600
/** The scrolling that's going on: the knob it turns, from where, and what tells whether anything else has happened since. */
let scrolling: { key: KnobKey; from: Step; turn: ReturnType<typeof grabKnob>; selected: number; undo: Snapshot[]; at: number } | null = null

/**
 * Turns a knob to its next stop. Scrolling on is all one turn, like a drag: one step of undo, and linked steps that ran into
 * the end of the knob get their differences back on the way out.
 */
export function scrollKnob(key: KnobKey, dir: 1 | -1) {
  const { steps, selected, undo } = useSlicer.getState()
  const at = performance.now()
  const step = steps[selected]
  const going =
    scrolling?.key === key && scrolling.selected === selected && scrolling.undo === undo && at - scrolling.at < SCROLL_PAUSE
      ? scrolling
      : { key, selected, from: step, turn: grabKnob(key) }
  const stop = nextStop(key, step, dir)
  if (stop != null) going.turn(stop - reachedTurn(key, going.from), true)
  scrolling = { ...going, undo: useSlicer.getState().undo, at }
}

export function stepKnob(key: KnobKey, dir: 1 | -1, big: boolean) {
  const s = useSlicer.getState()
  const steps = nudgeKnob(s.steps, key, dir, big, turning(s, key))
  if (differs(steps, s.steps, key)) change({ steps })
}

/** Sets a knob to what someone typed. Anything that isn't a value leaves it alone. */
export function enterKnob(key: KnobKey, text: string) {
  const s = useSlicer.getState()
  const value = parseKnob(key, text, unitsOf(s))
  if (value == null) return
  const steps = typeKnob(s.steps, key, value, turning(s, key))
  if (differs(steps, s.steps, key)) change({ steps })
}

/** Puts a knob back where it started: on every step when it's linked. */
export function resetKnob(key: KnobKey) {
  const { steps, selected, linked } = useSlicer.getState()
  const value = initialValue(key)
  const next = steps.map((s, i) => (linked[key] || i === selected ? { ...s, [key]: value } : s))
  if (differs(next, steps, key)) change({ steps: next })
}

export function toggleLinked(key: Linkable) {
  const { linked } = useSlicer.getState()
  change({ linked: { ...linked, [key]: !linked[key] } })
}

// ---- envelopes ----

/** The steps with the selected one's envelope changed. Linked, every step gets the same one. */
function enveloped(patch: Partial<Envelope>): Step[] {
  const { steps, selected, linked } = useSlicer.getState()
  const envelope = { ...steps[selected].envelope, ...patch }
  return steps.map((s, i) => (linked.envelope || i === selected ? { ...s, envelope } : s))
}

/** Gives the selected step's envelope another shape. It goes on moving what it moved. */
export const setEnvelope = (points: EnvelopePoint[]) => change({ steps: enveloped({ points }) })

/** What the envelope moves. Its shape stays, to hear it on something else. */
export function setEnvelopeTarget(target: EnvelopeTarget) {
  const { steps, selected } = useSlicer.getState()
  if (steps[selected].envelope.target !== target) change({ steps: enveloped({ target }) })
}

/** Starts dragging a part of the envelope. Returns what to call with its shape. */
export function grabEnvelope() {
  const move = dragChange()
  return (points: EnvelopePoint[]) => move({ steps: enveloped({ points }) })
}

/** Keeps the selected step's shape under a name. One that's taken gets a number, so nothing is written over. */
export function saveEnvelope(wanted: string) {
  const { steps, selected, envelopes } = useSlicer.getState()
  const taken = (name: string) => [...ENVELOPE_PRESETS, ...envelopes].some((e) => e.name.toLowerCase() === name.toLowerCase())
  let name = wanted
  for (let n = 2; taken(name); n++) name = `${wanted} ${n}`
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  useSlicer.setState({ envelopes: [...envelopes, { id, name, points: steps[selected].envelope.points }] })
  toast(`Saved “${name}” with the envelope presets`, 'info')
}

/** Forgets a saved shape. Steps that have it keep it. */
export function removeEnvelope(id: string) {
  const { envelopes } = useSlicer.getState()
  const at = envelopes.findIndex((e) => e.id === id)
  if (at < 0) return
  const gone = envelopes[at]
  useSlicer.setState({ envelopes: envelopes.filter((e) => e.id !== id) })
  const undo = () => useSlicer.setState((s) => ({ envelopes: [...s.envelopes.slice(0, at), gone, ...s.envelopes.slice(at)] }))
  toast(`Deleted “${gone.name}”`, 'info', { label: 'Undo', run: undo })
}

// ---- the whole pattern ----

/** Plays the pattern at the project's tempo, the sample's, or its own, which begins as the one that's heard. */
export function setTempoFrom(tempoFrom: TempoFrom) {
  const { ownBpm } = useSlicer.getState()
  const sound = soundNow()
  if (tempoFrom === sound?.tempoFrom) return
  change({ tempoFrom, ...(tempoFrom === 'custom' && ownBpm == null && sound && { ownBpm: clampBpm(sound.tempo) }) })
}

/** Gives the pattern a tempo of its own. */
export const setOwnBpm = (bpm: number) => change({ tempoFrom: 'custom', ownBpm: clampBpm(bpm) })

/** Settings of the whole pattern, each one step of undo. */
export function setPattern(patch: Partial<Pick<Snapshot, 'fill' | 'gainDb'>>) {
  change(patch)
}

/** How long steps last: so many beats, as long as their own cells, or by themselves. */
export function setStepLength(length: number | 'cell' | 'auto') {
  const s = useSlicer.getState()
  const next = { stepBeats: typeof length === 'number' ? length : null, byCell: length === 'cell' }
  if (next.stepBeats !== s.stepBeats || next.byCell !== s.byCell) change(next)
}

// ---- the waveform's view ----

/** Zooms by `factor` (below 1 is closer), keeping `at` where it is on screen. */
export function zoomView(factor: number, at: number) {
  const [from, to] = useSlicer.getState().view
  const width = Math.max(MIN_VIEW, Math.min(1, (to - from) * factor))
  const left = Math.max(0, Math.min(1 - width, at - ((at - from) / (to - from)) * width))
  useSlicer.setState({ view: [left, left + width] })
}

/** Moves the view along by `by` of its own width. */
export function panView(by: number) {
  const [from, to] = useSlicer.getState().view
  const width = to - from
  const left = Math.max(0, Math.min(1 - width, from + by * width))
  if (left !== from) useSlicer.setState({ view: [left, left + width] })
}

export const showAll = () => useSlicer.setState({ view: EVERYTHING })
