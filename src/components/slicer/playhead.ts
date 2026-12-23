import { useEffect } from 'react'
import { readingAt } from '../../lib/cells'
import { timingOf, useSlicer, type SlicedSound } from '../../store/slicer'
import { playingNow, usePatternPlay } from '../../store/slicerPlay'

/** What's heard at a moment: the step, how far into it (0–1), which of its grains, and the place in the sample it reads, if any. */
export interface Heard {
  step: number
  at: number
  grain: number
  place: number | null
}

/** What's heard now, or null when nothing plays. */
export function heardNow(sound: SlicedSound): Heard | null {
  const now = playingNow()
  const s = useSlicer.getState()
  if (!now || !s.steps[now.step]) return null
  return { ...now, ...readingAt(s, now.step, now.at, timingOf(s, sound)) }
}

/** Calls `draw` with what's heard on every frame while the pattern plays, and once with null when it stops. */
export function usePlayhead(sound: SlicedSound, draw: (heard: Heard | null) => void) {
  const playing = usePatternPlay((s) => s.status === 'playing')
  useEffect(() => {
    if (!playing) {
      draw(null)
      return
    }
    let raf = 0
    const loop = () => {
      draw(heardNow(sound))
      raf = requestAnimationFrame(loop)
    }
    loop()
    return () => cancelAnimationFrame(raf)
  }, [playing, sound, draw])
}

/** The step that's heard, for what only changes from step to step. -1 when none is. */
export const useLiveStep = () => usePatternPlay((s) => (s.status === 'playing' ? s.step : -1))

/** The line on a waveform where it's being read. It starts out `hidden`, until `placeLine` puts it somewhere. */
export const playheadClass = 'pointer-events-none absolute inset-y-0 z-1 w-0.5 -translate-x-1/2 bg-text'

/** Moves a playhead's line to `at` (0–1 across), or hides it when that's null or out of view. */
export function placeLine(line: HTMLSpanElement | null, at: number | null) {
  if (!line) return
  line.hidden = at == null || at < 0 || at > 1
  if (!line.hidden) line.style.left = `${at! * 100}%`
}
