import { fmtClock } from './format'

export interface RulerMark {
  /** Pixels from the left. */
  x: number
  label: string
}

/**
 * The marks above a waveform that shows `start` to `end` seconds over `width` pixels: bars and beats with a tempo (`beat`
 * is seconds per beat), seconds without. They thin out as they get closer.
 */
export function rulerMarks(start: number, end: number, width: number, beat: number | null): RulerMark[] {
  const span = end - start
  if (!width || span <= 0) return []
  const xOf = (t: number) => ((t - start) / span) * width
  const marks: RulerMark[] = []
  if (beat) {
    const bar = beat * 4
    const pxPerBar = (bar / span) * width
    const every = pxPerBar > 60 ? 1 : pxPerBar > 30 ? 2 : pxPerBar > 12 ? 4 : 8
    const showBeats = (beat / span) * width > 48
    for (let b = Math.ceil(start / beat); b * beat <= end; b++) {
      const isBar = b % 4 === 0
      if (isBar ? (b / 4) % every !== 0 : !showBeats) continue
      marks.push({ x: xOf(b * beat), label: isBar ? String(b / 4 + 1) : `${Math.floor(b / 4) + 1}.${(b % 4) + 1}` })
    }
  } else {
    const target = span / Math.max(1, width / 90)
    const unit = [0.001, 0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60].find((u) => u >= target) ?? 60
    for (let t = Math.ceil(start / unit) * unit; t <= end; t += unit) {
      marks.push({ x: xOf(t), label: unit < 1 ? `${t.toFixed(unit < 0.01 ? 3 : 2)} s` : fmtClock(t) })
    }
  }
  return marks
}
