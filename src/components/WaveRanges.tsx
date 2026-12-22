import { Scissors, VolumeX } from 'lucide-react'
import { cx } from './ui'

/** A stretch of a waveform that's marked, in the unit the waveform's `toX` takes. */
export interface WaveRange {
  start: number
  end: number
  /** `removed` is hatched: it's skipped. `muted` has a line through it: it's there, but silent. */
  look: 'removed' | 'muted'
  /** Read out, and shown as its tooltip. */
  label: string
}

const LOOKS = { removed: Scissors, muted: VolumeX }
/** Narrower ranges are still this wide to click, in pixels. */
const MIN_TARGET = 10
/** The icon only shows where it has room. */
const ICON_ROOM = 30
/** Half a handle's width, in pixels. */
const HANDLE = 3

/** An end that's in view keeps its whole handle in view; one that's scrolled away stays away. */
const keepIn = (x: number, width: number) => (x < -1 || x > width + 1 ? x : Math.max(HANDLE, Math.min(width - HANDLE, x)))

/**
 * Marks ranges over a waveform. Lay it over the canvas, in a box of the same size. By itself it only shows them; with
 * `onSelect` they can be clicked, and with `onResize` the selected one's ends can be dragged. It keeps no state and
 * knows nothing about what the ranges are for.
 */
export function WaveRanges({
  ranges,
  toX,
  width,
  lanes = 1,
  selected = null,
  onSelect,
  onResize
}: {
  ranges: WaveRange[]
  /** Pixels from the left for a range's `start` or `end`. */
  toX: (at: number) => number
  width: number
  /** Channels drawn one above the other, with the gap `gap-2.5` between them. */
  lanes?: number
  selected?: number | null
  onSelect?: (index: number) => void
  /** Called when a drag on an end begins. Returns what to call with the pointer's x as it moves. */
  onResize?: (index: number, edge: 'start' | 'end') => (x: number) => void
}) {
  const drag = (index: number, edge: 'start' | 'end') => (e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const left = e.currentTarget.parentElement!.getBoundingClientRect().left
    const move = onResize!(index, edge)
    const onMove = (ev: MouseEvent) => move(ev.clientX - left)
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      {ranges.map((r, i) => {
        // A reversed waveform runs right to left.
        const [a, b] = [toX(r.start), toX(r.end)].sort((x, y) => x - y)
        if (b < 0 || a > width) return null
        const on = i === selected
        const Icon = LOOKS[r.look]
        const look = cx(
          'absolute inset-y-0 border-x',
          on ? 'border-accent bg-accent-soft' : 'border-line3',
          r.look === 'removed' && 'wave-removed'
        )
        const inside = (
          <>
            {r.look === 'muted' && (
              <span aria-hidden="true" className="absolute inset-0 flex flex-col gap-2.5">
                {Array.from({ length: lanes }, (_, lane) => (
                  <span key={lane} className="flex flex-1 items-center">
                    <span className="h-0.5 w-full bg-text3" />
                  </span>
                ))}
              </span>
            )}
            {b - a >= ICON_ROOM && (
              <Icon aria-hidden="true" className={cx('absolute top-1.5 left-1.5 size-3.5', on ? 'text-accent-ink' : 'text-text3')} />
            )}
          </>
        )
        if (!onSelect)
          return (
            <div key={i} className={look} style={{ left: a, width: b - a }}>
              {inside}
            </div>
          )
        const target = Math.max(MIN_TARGET, b - a)
        return (
          <button
            key={i}
            type="button"
            data-wave-range
            aria-label={r.label}
            aria-pressed={on}
            title={r.label}
            onClick={() => onSelect(i)}
            className="pointer-events-auto absolute inset-y-0 -outline-offset-2"
            style={{ left: (a + b - target) / 2, width: target }}
          >
            <span className={look} style={{ left: (target - (b - a)) / 2, width: b - a }}>
              {inside}
            </span>
          </button>
        )
      })}
      {onResize &&
        selected != null &&
        ranges[selected] &&
        (['start', 'end'] as const).map((edge) => (
          <span
            key={edge}
            aria-hidden="true"
            onMouseDown={drag(selected, edge)}
            className="pointer-events-auto absolute inset-y-0 grid w-3 -translate-x-1/2 cursor-ew-resize place-items-center"
            // Kept inside at the waveform's own ends, where half of it would be cut off.
            style={{ left: keepIn(toX(ranges[selected][edge]), width) }}
          >
            <span className="h-8 w-1.5 rounded-full bg-accent" />
          </span>
        ))}
    </div>
  )
}
