import { useCallback, useEffect, useMemo, useRef, type MouseEvent as ReactMouseEvent } from 'react'
import { useElementSize } from '../../hooks/useElementSize'
import { usePalette } from '../../hooks/useTheme'
import { cellAt, cellEnd, grainsOf, nearest, playedPart } from '../../lib/cells'
import { isSecondPress, trackDrag } from '../../lib/drag'
import { hasMod } from '../../lib/platform'
import { rulerMarks } from '../../lib/ruler'
import { usePixelRatio } from '../../lib/scale'
import { setupCanvas } from '../../lib/waveform'
import {
  addCell,
  grabLine,
  panView,
  playCell,
  removeLine,
  selectStep,
  useSlicer,
  useTiming,
  zoomView,
  type SlicedSound
} from '../../store/slicer'
import { cx, floating, Loading } from '../ui'
import { barsIn, drawPeaks, useDetail, type Peaks } from './peaks'
import { placeLine, playheadClass, usePlayhead, type Heard } from './playhead'

/** ⇧ moves a line this much slower. */
const FINE = 0.12
/** Pixels a cell's number needs before the next one can show. */
const NUMBER_ROOM = 18
/** The ruler's right end belongs to the zoom buttons, and the last label needs room to end before them. */
const RULER_ROOM = 116

/** The bars and beats of the sample, or its seconds, over the waveform. */
export function CellRuler({ sound, width }: { sound: SlicedSound; width: number }) {
  const [from, to] = useSlicer((s) => s.view)
  const { length, beat } = sound
  const marks = useMemo(() => rulerMarks(from * length, to * length, width, beat), [from, to, length, width, beat])
  return (
    <div className="relative h-5 shrink-0">
      {marks.map(
        (m) =>
          m.x < width - RULER_ROOM && (
            <span
              key={`${m.label}-${m.x}`}
              className="absolute top-0 h-4 border-l border-line2 pl-1 font-mono text-micro leading-3 whitespace-nowrap text-text2"
              style={{ left: m.x }}
            >
              {m.label}
            </span>
          )
      )}
    </div>
  )
}

/** The cells whose numbers have room at these places. The selected step's cell, `always`, keeps its own. */
function numbersThatFit(places: number[], always: number): Set<number> {
  const shown = new Set([always])
  let last = -Infinity
  places.forEach((px, cell) => {
    if (px - last < NUMBER_ROOM || Math.abs(px - places[always]) < NUMBER_ROOM) return
    shown.add(cell)
    last = px
  })
  return shown
}

/** Where in the sample the pattern is being read. */
function WavePlayhead({ sound }: { sound: SlicedSound }) {
  const line = useRef<HTMLSpanElement>(null)
  const draw = useCallback((heard: Heard | null) => {
    const [from, to] = useSlicer.getState().view
    placeLine(line.current, heard?.place != null ? (heard.place - from) / (to - from) : null)
  }, [])
  usePlayhead(sound, draw)
  return <span ref={line} hidden aria-hidden="true" className={playheadClass} />
}

/** The sample, cut into cells. Its lines can be dragged, added and taken away, and a cell clicked. */
export function CellWave({
  sound,
  overview,
  hits,
  error
}: {
  sound: SlicedSound
  overview: Peaks | null
  /** Where hits begin, as fractions of the sample. */
  hits: number[]
  error: string | null
}) {
  const [box, { width, height }] = useElementSize<HTMLDivElement>()
  const canvas = useRef<HTMLCanvasElement>(null)
  const colors = usePalette()
  const ratio = usePixelRatio()
  const lines = useSlicer((s) => s.lines)
  const steps = useSlicer((s) => s.steps)
  const selected = useSlicer((s) => s.selected)
  const view = useSlicer((s) => s.view)
  const picking = useSlicer((s) => s.picking)
  const shaping = useSlicer((s) => s.display === 'envelope')
  const pointing = useSlicer((s) => s.pointing)
  const timing = useTiming(sound)
  const [from, to] = view
  const peaks = useDetail(sound, overview, from, to, barsIn(width))
  const part = playedPart(lines, steps[selected])

  useEffect(() => {
    const ctx = canvas.current && width ? setupCanvas(canvas.current, width, height) : null
    if (!ctx) return
    const heard = steps.map((_, i) => grainsOf({ lines, steps }, i, timing))
    const own = heard[selected]
    const used = heard.filter((_, i) => !steps[i].skip && !steps[i].mute)
    const inside = (p: { from: number; to: number }, at: number) => at >= p.from && at < p.to
    drawPeaks(ctx, width, height, {
      peaks,
      from,
      to,
      color: (at) => (inside(own, at) ? colors.accentWave : used.some((p) => inside(p, at)) ? colors.wave2 : colors.wave)
    })
  }, [peaks, width, height, colors, ratio, from, to, lines, steps, selected, timing])

  /** The place in the sample under the pointer. */
  const place = (clientX: number) => {
    const r = box.current!.getBoundingClientRect()
    const [a, b] = useSlicer.getState().view
    return Math.max(0, Math.min(0.9999, a + ((clientX - r.left) / r.width) * (b - a)))
  }

  // Zoom with ⌘/Ctrl and the wheel, which is also how a pinch arrives; scroll sideways to move along. React's own wheel
  // handlers can't stop the page from zooming as well.
  useEffect(() => {
    const el = box.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      const r = el.getBoundingClientRect()
      const [a, b] = useSlicer.getState().view
      const sideways = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.shiftKey ? e.deltaY : 0
      if (e.ctrlKey || e.metaKey) zoomView(Math.exp(e.deltaY * 0.01), a + ((e.clientX - r.left) / r.width) * (b - a))
      else if (sideways) panView(sideways / r.width)
      else return
      e.preventDefault()
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [box])

  const pressLine = (cell: number) => (e: ReactMouseEvent) => {
    if (e.button !== 0 || picking) return
    e.stopPropagation()
    if (isSecondPress(e)) {
      e.preventDefault()
      removeLine(cell)
      return
    }
    const move = grabLine(cell)
    let at = lines[cell]
    let last = place(e.clientX)
    trackDrag(e, (ev) => {
      const now = place(ev.clientX)
      at += (now - last) * (ev.shiftKey ? FINE : 1)
      last = now
      move(hasMod(ev) ? nearest(hits, at) : at)
    })
  }

  const x = (at: number) => (at - from) / (to - from)
  const percent = (at: number) => `${x(at) * 100}%`
  const span = (a: number, b: number) => ({ left: percent(a), width: `${(x(b) - x(a)) * 100}%` })
  const inView = (at: number) => at >= from - 1e-6 && at <= to + 1e-6
  const playing = steps[selected].cell

  const numbered = numbersThatFit(
    lines.map((at) => x(at) * width),
    playing
  )

  return (
    <div
      ref={box}
      role="group"
      aria-label={picking ? `Click the cell step ${selected + 1} should play` : 'The sample, cut into cells'}
      // In a short window an envelope needs the height more, to be drawn by hand.
      className={cx('relative mt-5.5', shaping ? 'min-h-10' : 'min-h-18', picking && 'cursor-pointer')}
      style={{ flex: '146 1 0' }}
      onMouseDown={(e) => {
        if (e.button === 0 && !picking && isSecondPress(e)) addCell(place(e.clientX))
      }}
      onClick={(e) => {
        if (e.detail > 1) return
        const cell = cellAt(lines, place(e.clientX))
        if (picking) {
          playCell(selected, cell)
          useSlicer.setState({ picking: false, pointing: null })
        } else {
          selectStep(cell)
        }
      }}
      onMouseMove={(e) => {
        if (!picking) return
        const cell = cellAt(lines, place(e.clientX))
        if (pointing?.cell !== cell) useSlicer.setState({ pointing: { step: selected, cell } })
      }}
      onMouseLeave={() => picking && useSlicer.setState({ pointing: null })}
    >
      <canvas
        ref={canvas}
        style={{ width: width || '100%', height: height || '100%' }}
        className="pointer-events-none absolute inset-0 block"
      />
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute inset-y-0 bg-accent-soft" style={span(part.start, part.end)} />
        <div className="absolute inset-y-0 border-x border-accent bg-accent-soft" style={span(part.from, part.to)} />
        {pointing && (
          <div
            className="absolute inset-y-0 bg-accent-soft ring-1 ring-accent ring-inset"
            style={span(lines[pointing.cell], cellEnd(lines, pointing.cell))}
          />
        )}
        <WavePlayhead sound={sound} />
      </div>
      {lines.map(
        (at, cell) =>
          inView(at) && (
            <div key={cell}>
              {numbered.has(cell) && (
                <span
                  className={cx(
                    'pointer-events-none absolute -top-4.25 pl-1.25 font-mono text-micro',
                    cell === playing ? 'font-medium text-accent-ink' : 'text-text3'
                  )}
                  style={{ left: percent(at) }}
                >
                  {cell + 1}
                </span>
              )}
              {cell > 0 && (
                <span
                  title={picking ? undefined : 'Drag to move, double-click to remove'}
                  onMouseDown={pressLine(cell)}
                  className={cx(
                    'group absolute -top-4.5 bottom-0 flex w-2.75 -translate-x-1/2 justify-center',
                    !picking && 'cursor-ew-resize'
                  )}
                  style={{ left: percent(at) }}
                >
                  <span className="h-full w-px bg-line3 group-hover:w-0.5 group-hover:bg-accent" />
                </span>
              )}
            </div>
          )
      )}
      {pointing && (
        <span
          className={cx(floating, 'pointer-events-none absolute top-2.5 z-10 -translate-x-1/2 px-2.5 py-1 text-small whitespace-nowrap')}
          style={{ left: `clamp(70px, ${percent((lines[pointing.cell] + cellEnd(lines, pointing.cell)) / 2)}, calc(100% - 70px))` }}
        >
          Step {pointing.step + 1} plays cell {pointing.cell + 1}
        </span>
      )}
      {!overview && !error && sound.row.online && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <Loading variant="floating">Reading the waveform…</Loading>
        </div>
      )}
      {error && <span className="pointer-events-none absolute inset-x-0 bottom-2 text-center text-small text-text2">{error}</span>}
    </div>
  )
}
