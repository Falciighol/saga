import { useEffect, useMemo, useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { decodeBytes, decodePeaks } from '../../lib/waveform'
import type { SlicedSound } from '../../store/slicer'
import { BANDS, COLUMNS } from './spectrumGl'

/** How loud a part of the sample is, evenly spaced from `from` to `to` (fractions of what plays), a byte each. */
export interface Peaks {
  from: number
  to: number
  /** One list per channel. */
  channels: Uint8Array[]
}

/** Enough for every cell and pad at once; only a waveform zoomed in further needs more. The most the backend gives. */
const OVERVIEW = 8192
/** Waits this long for a drag or a zoom to settle, in milliseconds. */
const SETTLE = 40

/** What decides a sample's waveform, as text, so an effect can depend on it. */
const sourceOf = ({ row, kept, silences, reverse, length }: SlicedSound) => JSON.stringify({ id: row.id, kept, silences, reverse, length })

/** Where in the file a part of the sample is, in seconds and in the file's own direction, and what decides how it plays. */
function partOf(source: string, from: number, to: number) {
  const { id, kept, silences, reverse, length } = JSON.parse(source) as Pick<SlicedSound, 'kept' | 'silences' | 'reverse' | 'length'> & {
    id: number
  }
  // The kept parts lie end to end; find the stretch of the file behind each one that's in view.
  const [a, b] = reverse ? [(1 - to) * length, (1 - from) * length] : [from * length, to * length]
  let before = 0
  const spans: [number, number][] = []
  for (const [start, end] of kept) {
    const s = Math.max(start, start + a - before)
    const e = Math.min(end, start + b - before)
    if (e > s) spans.push([s, e])
    before += end - start
  }
  return { id, spans, silences, reverse, seconds: b - a }
}

/** Peaks of a part of the sample as it plays: what the editor cut out is gone, and reversed runs backwards. */
async function fetchPeaks(source: string, from: number, to: number, count: number): Promise<Peaks> {
  const { id, spans, silences, reverse, seconds } = partOf(source, from, to)
  const parts = await Promise.all(
    spans.map(async ([s, e]) => {
      const { channels } = await api.waveformDetail(id, s, e, Math.max(1, Math.round((count * (e - s)) / seconds)))
      return channels.map((c) => {
        const peaks = decodeBytes(c)
        for (const cut of silences) {
          const at = (t: number) => Math.max(0, Math.min(peaks.length, Math.round(((t - s) / (e - s)) * peaks.length)))
          peaks.fill(0, at(cut.start), at(cut.end))
        }
        return peaks
      })
    })
  )
  const channels = (parts[0] ?? []).map((_, c) => {
    const whole = new Uint8Array(parts.reduce((n, p) => n + p[c].length, 0))
    let at = 0
    for (const p of parts) {
      whole.set(p[c], at)
      at += p[c].length
    }
    return reverse ? whole.reverse() : whole
  })
  return { from, to, channels }
}

/** The whole sample's peaks. The list's coarse ones stand in until they're read, and when the file can't be. */
export function useOverview(sound: SlicedSound): { peaks: Peaks | null; error: string | null } {
  const { row } = sound
  const source = sourceOf(sound)
  const [read, setRead] = useState<{ source: string; peaks: Peaks | null; error: string | null } | null>(null)

  useEffect(() => {
    if (!row.online) return
    let live = true
    const done = (peaks: Peaks | null, error: string | null) => live && setRead({ source, peaks, error })
    fetchPeaks(source, 0, 1, OVERVIEW)
      .then((peaks) => done(peaks, null))
      .catch((e) => done(null, errorMessage(e)))
    return () => {
      live = false
    }
  }, [source, row.online])

  const whole = sound.kept.length === 1 && !sound.silences.length && !sound.reverse && sound.length === row.duration
  const listed = whole ? row.peaks : null
  const coarse = useMemo(() => {
    const peaks = decodePeaks(listed)
    return peaks && { from: 0, to: 1, channels: [peaks] }
  }, [listed])
  const mine = read?.source === source ? read : null
  return { peaks: mine?.peaks ?? coarse, error: mine?.error ?? null }
}

/** Peaks fine enough to draw `bars` bars between two places: the overview while it is, or its own once they're read. */
export function useDetail(sound: SlicedSound, overview: Peaks | null, from: number, to: number, bars: number): Peaks | null {
  const source = sourceOf(sound)
  const { online } = sound.row
  const [read, setRead] = useState<{ source: string; peaks: Peaks } | null>(null)
  const enough = (to - from) * OVERVIEW >= bars

  useEffect(() => {
    if (enough || !online || !bars) return
    let live = true
    const timer = window.setTimeout(() => {
      fetchPeaks(source, from, to, bars * 2)
        .then((peaks) => live && setRead({ source, peaks }))
        // The overview is still drawn, and it says so when the file can't be read.
        .catch(() => {})
    }, SETTLE)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [source, online, enough, from, to, bars])

  const covers = read && read.source === source && read.peaks.from <= from + 1e-9 && read.peaks.to >= to - 1e-9
  return !enough && covers ? read.peaks : overview
}

// ---- a cell's spectrum ----

/** Spectrums worked out before, by what they're of. A few pages of 64 cells, under 2 MB. */
const spectrums = new Map<string, Uint8Array>()
const MAX_SPECTRUMS = 200

/** How loud each band is across a part of the sample, as it plays: `BANDS` rows from low to high, `COLUMNS` bytes each. */
async function fetchSpectrum(source: string, from: number, to: number): Promise<Uint8Array> {
  const { id, spans, silences, reverse, seconds } = partOf(source, from, to)
  const picture = decodeBytes(await api.cellSpectrum(id, spans, COLUMNS, BANDS))
  // The file is as it was; what the editor silenced is taken out here.
  if (silences.length) {
    for (let column = 0; column < COLUMNS; column++) {
      let at = ((column + 0.5) / COLUMNS) * seconds
      const span = spans.find(([s, e]) => at < e - s || ((at -= e - s), false))
      const time = span && span[0] + at
      if (time == null || !silences.some((cut) => time >= cut.start && time < cut.end)) continue
      for (let band = 0; band < BANDS; band++) picture[band * COLUMNS + column] = 0
    }
  }
  if (reverse) for (let band = 0; band < BANDS; band++) picture.subarray(band * COLUMNS, (band + 1) * COLUMNS).reverse()
  return picture
}

/** The spectrum of a part of the sample: null while it's being read, and `failed` when it can't be. */
export function useSpectrum(sound: SlicedSound, from: number, to: number): { picture: Uint8Array | null; failed: boolean } {
  const source = sourceOf(sound)
  const { online } = sound.row
  const key = `${source} ${from} ${to}`
  const [read, setRead] = useState<{ key: string; picture: Uint8Array | null } | null>(null)
  const known = spectrums.get(key)

  useEffect(() => {
    if (known || !online) return
    let live = true
    const timer = window.setTimeout(() => {
      fetchSpectrum(source, from, to)
        .then((picture) => {
          if (spectrums.size >= MAX_SPECTRUMS) spectrums.delete(spectrums.keys().next().value!)
          spectrums.set(key, picture)
          if (live) setRead({ key, picture })
        })
        // The waveform above says why the file can't be read.
        .catch(() => live && setRead({ key, picture: null }))
    }, SETTLE)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [known, online, source, from, to, key])

  const mine = read?.key === key ? read : null
  return { picture: known ?? mine?.picture ?? null, failed: !online || (!known && mine != null && !mine.picture) }
}

/** The loudest a channel gets between two places, 0–1. A mono sample's one channel stands in for both. */
function loudest({ from, to, channels }: Peaks, channel: number, a: number, b: number): number {
  const peaks = channels[channel] ?? channels[0]
  if (!peaks) return 0
  const scale = peaks.length / (to - from)
  const first = Math.max(0, Math.floor((a - from) * scale + 1e-6))
  const last = Math.min(peaks.length, Math.max(first + 1, Math.ceil((b - from) * scale - 1e-6)))
  let most = 0
  for (let i = first; i < last; i++) if (peaks[i] > most) most = peaks[i]
  return most / 255
}

/** Pixels from one bar of a waveform to the next, and how wide each is. */
const BAR = 3
const THICK = 1.75
export const barsIn = (width: number) => Math.max(0, Math.floor(width / BAR))
/** The height of a bar on one side of the line, with a gentle curve so quiet parts stay visible. */
const tallOf = (loud: number, mid: number) => Math.max(0.5, Math.pow(loud, 0.85) * (mid - 3))

/** Draws a part of the sample as bars, the left channel above the line and the right below it. `color` gets each bar's place. */
export function drawPeaks(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  {
    peaks,
    from,
    to,
    color,
    backwards
  }: { peaks: Peaks | null; from: number; to: number; color: (at: number) => string; backwards?: boolean }
) {
  ctx.clearRect(0, 0, width, height)
  const mid = height / 2
  const bars = barsIn(width)
  const each = (to - from) / Math.max(1, bars)
  const step = width / Math.max(1, bars)
  const paths = new Map<string, Path2D>()
  const tall = (channel: number, a: number) => (peaks ? tallOf(loudest(peaks, channel, a, a + each), mid) : 0.5)
  for (let i = 0; i < bars; i++) {
    const a = from + i * each
    const x = (backwards ? bars - 1 - i : i) * step + step / 2
    const c = color(a + each / 2)
    let path = paths.get(c)
    if (!path) paths.set(c, (path = new Path2D()))
    path.moveTo(x, mid - tall(0, a))
    path.lineTo(x, mid + tall(1, a))
  }
  ctx.lineCap = 'round'
  ctx.lineWidth = THICK
  paths.forEach((path, c) => {
    ctx.strokeStyle = c
    ctx.stroke(path)
  })
}

/**
 * Draws a step in time as bars like those of `drawPeaks`: what it reads of the sample at each moment, turned down by `level` in front
 * of what it would be without.
 */
export function drawInTime(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  {
    peaks,
    reads,
    each,
    level,
    color,
    behind
  }: {
    peaks: Peaks | null
    /** The place in the sample that's read so far (0–1) into the step, or null when nothing is. */
    reads: (at: number) => number | null
    /** How much of the sample is read in the whole step. */
    each: number
    /** 0–1. */
    level: (at: number) => number
    color: string
    behind: string
  }
) {
  ctx.clearRect(0, 0, width, height)
  const mid = height / 2
  const bars = barsIn(width)
  const [front, back] = [new Path2D(), new Path2D()]
  for (let i = 0; i < bars; i++) {
    const at = (i + 0.5) / bars
    const x = at * width
    const place = reads(at)
    const half = each / bars / 2
    const tall = (channel: number, by: number) =>
      peaks && place != null ? tallOf(by * loudest(peaks, channel, place - half, place + half), mid) : 0.5
    for (const [path, by] of [
      [back, 1],
      [front, level(at)]
    ] as const) {
      path.moveTo(x, mid - tall(0, by))
      path.lineTo(x, mid + tall(1, by))
    }
  }
  ctx.lineCap = 'round'
  ctx.lineWidth = THICK
  ctx.strokeStyle = behind
  ctx.stroke(back)
  ctx.strokeStyle = color
  ctx.stroke(front)
}
