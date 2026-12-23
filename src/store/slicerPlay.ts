import { create } from 'zustand'
import { api, errorMessage, type LiveTakeEvent, type PatternEvent, type PlayedPattern } from '../lib/api'
import { PAGE } from '../lib/cells'
import type { ProcessParams } from '../lib/processing'
import { useEditor } from './editor'
import { usePlayer } from './player'
import { useEdits, useProject } from './project'
import { soundNow, stepBeatsFor, takeLabel, useSlicer } from './slicer'
import { toast } from './toasts'

interface PatternPlay {
  /** Loading until the engine says the first step is heard. */
  status: 'idle' | 'loading' | 'playing'
  /** Only this step plays, and only once: a click on its pad. */
  once: boolean
  /** The step that's playing, and how far into it (0–1) it was at `since` (performance.now()); `playingNow` works out the rest. */
  step: number
  at: number
  since: number
  /** How long the step lasts. */
  seconds: number
  /** The live take: waiting for the pattern's next bar, or recording from `takeSince` (performance.now()) on. */
  take: LiveTakeEvent['state']
  takeSince: number
  /** Render is writing the pattern to a file. */
  rendering: boolean
}

/** The Slicer's playback. The engine keeps time and says when each step begins. */
export const usePatternPlay = create<PatternPlay>(() => ({
  status: 'idle',
  once: false,
  step: 0,
  at: 0,
  since: 0,
  seconds: 0,
  take: 'idle',
  takeSince: 0,
  rendering: false
}))

/** The pattern was asked to play and hasn't been stopped since. What the engine said before that is out of date. */
let wanted = false

/** The step that's heard now and how far into it the pattern is, 0–1. Null when none is. */
export function playingNow(): { step: number; at: number } | null {
  const { status, once, step, at, since, seconds } = usePatternPlay.getState()
  if (status !== 'playing') return null
  const now = at + (performance.now() - since) / 1000 / Math.max(0.001, seconds)
  // A step played by itself is over before its Ambient is. In a pattern, the next step is about to be reported.
  return once && now >= 1 ? null : { step, at: Math.min(1, now) }
}

/** Why the pattern can't play, as a sentence, or null when it can. */
export function whyNoPlay({ row, steps }: Pick<ReturnType<typeof useSlicer.getState>, 'row' | 'steps'>): string | null {
  if (!row) return 'Select a sample to slice first'
  if (!row.online) return "This sample's drive isn't connected"
  return steps.every((s) => s.skip) ? 'Every step is taken out of the pattern' : null
}

/** What the engine plays: the pattern as it is, on the sample as it's heard. */
function played(): { id: number; params: ProcessParams; pattern: PlayedPattern; label: string } | null {
  const s = useSlicer.getState()
  const sound = soundNow()
  if (!sound) return null
  const { lines, steps, fill, gainDb } = s
  return {
    id: sound.row.id,
    params: sound.params,
    pattern: { lines, steps, stepBeats: stepBeatsFor(s, sound), fill, gainDb, bpm: sound.tempo },
    label: takeLabel(sound, steps)
  }
}

/** Something about it couldn't be played: say so, and don't leave it going. */
function failed(e: unknown) {
  toast(errorMessage(e))
  stopPattern()
}

/** Gets ready for the engine to start the pattern, or only one step of it. */
function expect(once: boolean) {
  // The engine stops the preview by itself. This is for the preview's own controls, in case it hadn't started yet.
  if (usePlayer.getState().status !== 'idle') usePlayer.getState().stop()
  wanted = true
  usePatternPlay.setState({ status: 'loading', once })
}

function start(step: number | null) {
  const play = played()
  if (!play) return
  expect(step != null)
  api.playPattern(play.id, play.params, play.pattern, step).catch(failed)
}

/** Loops the pattern from its first step. */
export function playPattern() {
  const why = whyNoPlay(useSlicer.getState())
  if (why) toast(why, 'info')
  else start(null)
}

export function stopPattern() {
  if (!wanted && usePatternPlay.getState().status === 'idle') return
  wanted = false
  usePatternPlay.setState({ status: 'idle' })
  void api.stopPattern()
}

export function togglePattern() {
  const { status, once } = usePatternPlay.getState()
  if (status === 'idle' || once) playPattern()
  else stopPattern()
}

/** Plays one step, once, to hear what it does. While the pattern plays it's heard there, so nothing interrupts it. */
export function playStep(step: number) {
  const { status, once } = usePatternPlay.getState()
  const { row, steps } = useSlicer.getState()
  if ((status !== 'idle' && !once) || !row?.online || !steps[step]) return
  start(step)
}

/** Records what's heard from the pattern's next bar, starting the pattern if it isn't playing. Pressed again, it ends the take, which
 *  is kept, or takes back the wait for the bar. */
export function toggleTake() {
  const { take, status, once } = usePatternPlay.getState()
  if (take !== 'idle') {
    api.finishPatternTake().catch((e) => toast(errorMessage(e)))
    return
  }
  const why = whyNoPlay(useSlicer.getState())
  if (why) return toast(why, 'info')
  const play = played()
  if (!play) return
  if (status === 'idle' || once) expect(false)
  api.recordPattern(play.id, play.params, play.pattern, play.label).catch(failed)
}

/** How the live take is going. Stopping the pattern ends it too, whatever stopped it, and it's kept. */
export function onLiveTake({ state, seconds }: LiveTakeEvent) {
  usePatternPlay.setState({ take: state, takeSince: performance.now() - seconds * 1000 })
}

/** Writes the pattern to a new take, as it is now. It plays on meanwhile. */
export async function renderPattern() {
  const why = whyNoPlay(useSlicer.getState())
  if (why) return toast(why, 'info')
  const play = played()
  if (!play || usePatternPlay.getState().rendering) return
  usePatternPlay.setState({ rendering: true })
  try {
    await api.renderPattern(play.id, play.params, play.pattern, useSlicer.getState().passes, play.label)
  } catch (e) {
    toast(errorMessage(e))
  } finally {
    usePatternPlay.setState({ rendering: false })
  }
}

/** Where the engine says the pattern is. It also stops it when a preview starts or the output device changes. */
export function onPattern(e: PatternEvent) {
  if (!e.playing) {
    usePatternPlay.setState({ status: 'idle' })
    if (e.message) toast(e.message)
    return
  }
  if (!wanted) return
  const { step, at, seconds, once } = e
  usePatternPlay.setState({ status: 'playing', step, at, seconds, once, since: performance.now() })
  const { follow, page } = useSlicer.getState()
  const turned = Math.floor(step / PAGE)
  if (follow && !once && page !== turned) useSlicer.setState({ page: turned })
}

/** How often the engine hears of changes while a knob or a line is dragged, in milliseconds. */
const EVERY = 25

/** Keeps the playing pattern up to date with the knobs, the cells, the sample and the project. Returns what to call to stop. */
export function startPatternSync() {
  let timer: number | undefined
  const push = () => {
    if (usePatternPlay.getState().status === 'idle') return
    // Not put off by the next change, so a knob is heard while it turns.
    timer ??= window.setTimeout(() => {
      timer = undefined
      if (usePatternPlay.getState().status === 'idle') return
      // The view says what's in the way: the drive's gone, or every step is taken out.
      const play = whyNoPlay(useSlicer.getState()) ? null : played()
      if (play) api.changePattern(play.id, play.params, play.pattern).catch(failed)
      else stopPattern()
    }, EVERY)
  }
  const unsubSlicer = useSlicer.subscribe((s, was) => {
    const keys = ['row', 'lines', 'steps', 'stepBeats', 'byCell', 'parts', 'cut', 'tempoFrom', 'ownBpm', 'fill', 'gainDb'] as const
    if (keys.some((k) => s[k] !== was[k])) push()
  })
  const unsubProject = useProject.subscribe(push)
  const unsubEdits = useEdits.subscribe((e, was) => {
    const id = useSlicer.getState().row?.id
    if (id != null && e.edits[id] !== was.edits[id]) push()
  })
  // The editor covers the Slicer and its Play button.
  const unsubEditor = useEditor.subscribe((s) => s.openId != null && stopPattern())
  return () => {
    unsubEditor()
    unsubSlicer()
    unsubProject()
    unsubEdits()
    window.clearTimeout(timer)
  }
}
