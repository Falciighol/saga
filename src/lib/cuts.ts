// Parts of a sample cut out or silenced in the editor, in seconds of the original file, and the way between a time in
// that file and a time along what's left of it. The audio itself is cut in src-tauri/src/dsp.rs.

/** A part of a sample taken out, or muted in place. Mirrors `Cut` in src-tauri/src/dsp.rs. */
export interface Cut {
  start: number
  end: number
  /** Keep its length and play silence, instead of joining up what's around it. */
  silence: boolean
}

/** From and to, in seconds of the original. */
export type Span = [number, number]

/** The shortest cut, and the least that has to be left of a sample. */
export const MIN_CUT = 0.01
/** Shorter leftovers than this are rounding, not audio someone meant to keep. */
const SLIVER = 0.001

/**
 * `cuts` with one more. Where it overlaps another, the new one wins; it joins up with any of its kind that it touches.
 * The result is in order and never overlaps.
 */
export function addCut(cuts: Cut[], cut: Cut): Cut[] {
  const others = cuts
    .flatMap((c) => [
      { ...c, end: Math.min(c.end, cut.start) },
      { ...c, start: Math.max(c.start, cut.end) }
    ])
    .filter((c) => c.end - c.start > SLIVER)
  const out: Cut[] = []
  for (const c of [...others, cut].sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1]
    if (last && last.silence === c.silence && c.start - last.end <= SLIVER) last.end = Math.max(last.end, c.end)
    else out.push({ ...c })
  }
  return out
}

/** Which cut covers a time, or -1. */
export function cutAt(cuts: Cut[], t: number): number {
  return cuts.findIndex((c) => t >= c.start && t <= c.end)
}

/** Whether there's anything left to play once everything cut out is gone. */
export function leavesSound(cuts: Cut[], duration: number): boolean {
  const gone = cuts.reduce((sum, c) => (c.silence ? sum : sum + c.end - c.start), 0)
  return duration - gone >= MIN_CUT
}

/**
 * What's left of `start` to `end` without the parts cut out; silences count as left. A region that lies entirely in what
 * was cut out plays as it was, so you can hear what you took away. Mirrors `kept_ranges` in src-tauri/src/dsp.rs.
 */
export function keptSpans(cuts: Cut[], start: number, end: number): Span[] {
  const kept: Span[] = []
  let from = start
  for (const c of cuts) {
    if (c.silence || c.end <= from || c.start >= end) continue
    if (c.start > from) kept.push([from, c.start])
    from = c.end
  }
  if (from < end) kept.push([from, end])
  return kept.length ? kept : [[start, end]]
}

export function spansLength(spans: Span[]): number {
  return spans.reduce((sum, [a, b]) => sum + b - a, 0)
}

/** The time in the original for a time along `spans` (from their end when reversed). Mirrors `Shaped::original_time`. */
export function sourceTime(spans: Span[], t: number, reverse: boolean): number {
  let left = reverse ? spansLength(spans) - t : t
  for (const [i, [a, b]] of spans.entries()) {
    const length = b - a
    if (left < length || i === spans.length - 1 || (reverse && left === length)) return a + left
    left -= length
  }
  return left
}

/** The time along `spans` for a time in the original. One that was cut out lands on the join. Mirrors `Shaped::frame_for`. */
export function heardTime(spans: Span[], seconds: number, reverse: boolean): number {
  const before = spans.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(seconds, b) - a), 0)
  return reverse ? spansLength(spans) - before : before
}

/** What the cuts did, for file names: "trimmed", "cut", "silenced". */
export function describeCuts(cuts: Cut[], duration: number): string[] {
  const atAnEnd = (c: Cut) => c.start < MIN_CUT || c.end > duration - MIN_CUT
  const out = cuts.filter((c) => !c.silence)
  const parts: string[] = []
  if (out.some(atAnEnd)) parts.push('trimmed')
  if (out.some((c) => !atAnEnd(c))) parts.push('cut')
  if (out.length < cuts.length) parts.push('silenced')
  return parts
}
