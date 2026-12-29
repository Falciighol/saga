import { ChevronDown } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { usePalette } from '../../hooks/useTheme'
import { grainsOf, nearest, playedPart, readingAt } from '../../lib/cells'
import { isSecondPress, trackDrag } from '../../lib/drag'
import {
  addPoint,
  dragLine,
  ENVELOPE_PRESETS,
  isShaped,
  levelAt,
  levelText,
  lineKind,
  linePath,
  movePoint,
  pointsOf,
  presetOf,
  removePoint,
  shapePath,
  straighten,
  TARGETS,
  targetName,
  type EnvelopePoint
} from '../../lib/envelope'
import { fmtSeconds } from '../../lib/format'
import { altKey, hasMod } from '../../lib/platform'
import { usePixelRatio } from '../../lib/scale'
import { setupCanvas } from '../../lib/waveform'
import { grabEnvelope, setEnvelope, setEnvelopeTarget, toggleLinked, useSlicer, useTiming, type SlicedSound } from '../../store/slicer'
import { openContextMenu, openMenuBelow } from '../Menu'
import { Button, cx, LinkToggle, Segmented } from '../ui'
import { envelopeMenu, targetMenu } from './menus'
import { barsIn, drawInTime, useDetail, type Peaks } from './peaks'
import { placeLine, playheadClass, usePlayhead, type Heard } from './playhead'
import { ShapeIcon } from './ShapeIcon'

const FINE = 0.15
/**
 * Room around the shape, in pixels: for what both ends of the level come to on the left, and for points on the others. Below, it's all of
 * what can be pressed of one, or focusing it would scroll the display.
 */
const LEFT = 56
const RIGHT = 14
const ABOVE = 8
const BELOW = 12
/** Where a drag with ⌘ or Ctrl lands, besides where grains start. */
const EIGHTHS = Array.from({ length: 9 }, (_, i) => i / 8)
const QUARTERS = [0, 0.25, 0.5, 0.75, 1]

const CURSORS = { level: 'cursor-ns-resize', edge: 'cursor-ew-resize', slope: 'cursor-ns-resize' }

/** The selected step in time, as its envelope shapes it. The points and the lines between them can be dragged. */
export function StepEnvelope({
  sound,
  overview,
  width: whole,
  height: tall
}: {
  sound: SlicedSound
  overview: Peaks | null
  width: number
  height: number
}) {
  const [width, height] = [Math.max(0, whole - LEFT - RIGHT), Math.max(0, tall - ABOVE - BELOW)]
  const box = useRef<HTMLDivElement>(null)
  const lines = useSlicer((s) => s.lines)
  const steps = useSlicer((s) => s.steps)
  const selected = useSlicer((s) => s.selected)
  const timing = useTiming(sound)
  const { envelope, ambient, mute, skip } = steps[selected]
  const { count, every, lasts } = grainsOf({ lines, steps }, selected, timing)
  const points = pointsOf(envelope)
  const shaped = isShaped(envelope)
  /** The points that are dragged, and pointed at or focused. The value of one shows beside it. */
  const [dragged, setDragged] = useState<number | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const starts = useMemo(() => Array.from({ length: count }, (_, i) => (i * every) / lasts), [count, every, lasts])
  const stops = [...EIGHTHS, ...starts]

  const line = useRef<HTMLSpanElement>(null)
  const draw = useCallback((heard: Heard | null) => placeLine(line.current, heard?.step === selected ? heard.at : null), [selected])
  usePlayhead(sound, draw)

  /** Where the mouse is over the step: how far into it, and at what level. */
  const placeOf = (e: ReactMouseEvent) => {
    const r = box.current!.getBoundingClientRect()
    return { at: (e.clientX - r.left) / r.width, level: 1 - (e.clientY - r.top) / r.height }
  }

  /** Follows the mouse, saying how far it has gone in shares of the step and of the level. */
  const follow = (e: ReactMouseEvent, move: (along: number, up: number, ev: MouseEvent) => void, end?: () => void) => {
    const r = box.current!.getBoundingClientRect()
    let [along, up] = [0, 0]
    let [x, y] = [e.clientX, e.clientY]
    trackDrag(
      e,
      (ev) => {
        const slow = ev.shiftKey ? FINE : 1
        along += ((ev.clientX - x) / r.width) * slow
        up -= ((ev.clientY - y) / r.height) * slow
        ;[x, y] = [ev.clientX, ev.clientY]
        move(along, up, ev)
      },
      end
    )
    // As with a knob, the mouse leaves the arrow keys to the screen.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  }

  const dragPoint = (e: ReactMouseEvent, index: number, from: EnvelopePoint[], move = grabEnvelope()) => {
    const { at, level } = from[index]
    setDragged(index)
    follow(
      e,
      (along, up, ev) => {
        const [x, y] = [at + along, level + up]
        move(hasMod(ev) ? movePoint(from, index, nearest(stops, x), nearest(QUARTERS, y)) : movePoint(from, index, x, y))
      },
      () => setDragged(null)
    )
  }

  /** Takes a point away. The ends can't go, so they go back up. */
  const remove = (index: number) => {
    setEnvelope(removePoint(points, index) ?? movePoint(points, index, 0, 1))
    setOver(null)
  }

  const pressPoint = (index: number) => (e: ReactMouseEvent) => {
    if (e.button !== 0) return
    e.stopPropagation()
    if (isSecondPress(e) || e.altKey) {
      e.preventDefault()
      remove(index)
    } else dragPoint(e, index, points)
  }

  /** A second press adds a point, which the mouse then has hold of. On a line the shape stays as it was. */
  const add = (e: ReactMouseEvent, onLine: boolean) => {
    const { at, level } = placeOf(e)
    const next = addPoint(points, at, onLine ? levelAt(points, at) : level)
    e.preventDefault()
    if (!next) return
    const move = grabEnvelope()
    move(next.points)
    dragPoint(e, next.added, next.points, move)
  }

  const pressLine = (index: number) => (e: ReactMouseEvent) => {
    if (e.button !== 0) return
    e.stopPropagation()
    if (e.altKey) {
      e.preventDefault()
      setEnvelope(straighten(points, index))
    } else if (isSecondPress(e)) add(e, true)
    else {
      const move = grabEnvelope()
      follow(e, (along, up) => move(dragLine(points, index, along, up)))
    }
  }

  const key = (index: number) => (e: KeyboardEvent<HTMLElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    const by = e.shiftKey ? 0.1 : 0.01
    const { at, level } = points[index]
    if (e.key === 'ArrowLeft') setEnvelope(movePoint(points, index, at - by, level))
    else if (e.key === 'ArrowRight') setEnvelope(movePoint(points, index, at + by, level))
    else if (e.key === 'ArrowUp') setEnvelope(movePoint(points, index, at, level + by))
    else if (e.key === 'ArrowDown') setEnvelope(movePoint(points, index, at, level - by))
    else if (e.key === 'Backspace' || e.key === 'Delete') remove(index)
    // Gives the arrow keys back to the steps.
    else if (e.key === 'Escape') e.currentTarget.blur()
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  const quiet = mute || skip
  const lit = shaped && !quiet
  const stroke = lit ? 'stroke-accent' : 'stroke-text3'
  const dot = lit ? 'bg-accent group-hover:bg-accent-hover' : 'bg-text3 group-hover:bg-text'
  const hint =
    envelope.target === 'ambient' && ambient === 0 ? 'Turn up Ambient to hear this' : shaped ? null : 'Drag the line, or pick a preset'
  const shown = dragged ?? over
  const about = shown != null ? points[shown] : undefined

  return (
    <div
      className="absolute inset-0"
      onMouseDown={(e) => e.button === 0 && isSecondPress(e) && add(e, false)}
      onContextMenu={(e) => openContextMenu(e, envelopeMenu())}
    >
      <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 font-mono text-micro text-text4 tabular">
        {[1, 0].map((level) => (
          <span
            key={level}
            className="absolute -translate-y-1/2 text-right whitespace-nowrap"
            style={{ top: ABOVE + (1 - level) * height, width: LEFT - 12 }}
          >
            {levelText(envelope.target, level, ambient)}
          </span>
        ))}
      </span>
      <div ref={box} className="absolute" style={{ left: LEFT, top: ABOVE, width, height }}>
        <Wave sound={sound} overview={overview} width={width} height={height} />
        <svg width={width} height={height} className="absolute inset-0 overflow-visible" fill="none">
          {starts.slice(1).map((at) => (
            <path key={at} d={`M${at * width} 0V${height}`} className="stroke-line2" />
          ))}
          <path d={`M0 0H${width}M0 ${height}H${width}`} className="stroke-line" />
          {lit && <path d={`${shapePath(points, width, height)}V${height}H0Z`} className="fill-accent-soft" />}
          <path d={shapePath(points, width, height)} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" className={stroke} />
          {points.slice(1).map((_, i) => (
            <path
              key={i}
              d={linePath(points, i, width, height)}
              stroke="transparent"
              strokeWidth="16"
              pointerEvents="stroke"
              className={CURSORS[lineKind(points, i)]}
              onMouseDown={pressLine(i)}
            />
          ))}
        </svg>
        <span ref={line} hidden aria-hidden="true" className={playheadClass} />
        {hint && (
          <span className="pointer-events-none absolute inset-x-0 bottom-1.5 text-center text-small text-text3">
            <span className="rounded-md bg-bg px-2 py-0.5">{hint}</span>
          </span>
        )}
        {points.map(({ at, level }, i) => (
          <span
            key={i}
            role="slider"
            tabIndex={0}
            aria-label={`Envelope point ${i + 1} of ${points.length}`}
            aria-orientation="vertical"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(level * 100)}
            aria-valuetext={`${levelText(envelope.target, level, ambient)}, ${Math.round(at * 100)}% into the step`}
            title={`Drag to move it, double-click or ${altKey}-click to ${i > 0 && i < points.length - 1 ? 'remove it' : 'reset it'}`}
            onMouseDown={pressPoint(i)}
            onMouseEnter={() => setOver(i)}
            onMouseLeave={() => setOver(null)}
            onFocus={() => setOver(i)}
            onBlur={() => setOver(null)}
            onKeyDown={key(i)}
            onContextMenu={(e) => {
              e.stopPropagation()
              openContextMenu(e, envelopeMenu(i))
            }}
            className="group absolute grid size-6 -translate-1/2 cursor-grab place-items-center rounded-full active:cursor-grabbing"
            style={{ left: at * width, top: (1 - level) * height }}
          >
            <span className={cx('size-2.5 rounded-full ring-2 ring-bg', dot)} />
          </span>
        ))}
        {about && (
          <span
            aria-hidden="true"
            className={cx(
              'pointer-events-none absolute z-1 rounded-md border border-line2 bg-panel px-1.5 py-0.5 font-mono text-micro whitespace-nowrap text-text tabular',
              about.at > 0.8 ? '-translate-x-full' : ''
            )}
            style={{
              left: about.at * width + (about.at > 0.8 ? -14 : 14),
              // Beside the point, and always inside the display.
              top: Math.max(0, Math.min(height - 20, (1 - about.level) * height - 10))
            }}
          >
            {levelText(envelope.target, about.level, ambient)}
            <span className="ml-2 text-text3">{fmtSeconds(about.at * lasts)}</span>
          </span>
        )}
      </div>
    </div>
  )
}

/** What the step plays from moment to moment, its grains one after another. A Volume envelope shows in how tall it is. */
function Wave({ sound, overview, width, height }: { sound: SlicedSound; overview: Peaks | null; width: number; height: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const colors = usePalette()
  const ratio = usePixelRatio()
  const lines = useSlicer((s) => s.lines)
  const steps = useSlicer((s) => s.steps)
  const selected = useSlicer((s) => s.selected)
  const timing = useTiming(sound)
  const { start, end } = playedPart(lines, steps[selected])
  const peaks = useDetail(sound, overview, start, end, barsIn(width))

  useEffect(() => {
    const ctx = canvas.current && width && height ? setupCanvas(canvas.current, width, height) : null
    if (!ctx) return
    const step = steps[selected]
    const { envelope, mute, skip } = step
    // A muted step reads nothing, but its shape can still be worked on.
    const cells = { lines, steps: steps.map((s, i) => (i === selected ? { ...s, mute: false } : s)) }
    const { speed, lasts } = grainsOf(cells, selected, timing)
    const points = pointsOf(envelope)
    drawInTime(ctx, width, height, {
      peaks,
      reads: (at) => readingAt(cells, selected, at, timing).place,
      each: speed * lasts,
      level: (at) => (envelope.target === 'volume' ? levelAt(points, at) : 1),
      color: mute || skip ? colors.wave2 : colors.accentWave,
      behind: colors.wave
    })
  }, [peaks, width, height, colors, ratio, lines, steps, selected, timing])

  return <canvas ref={canvas} aria-hidden="true" style={{ width, height }} className="absolute inset-0 block" />
}

/** Which shape the envelope has, what it moves, and whether it's the same for every step. */
export function EnvelopeControls() {
  const selected = useSlicer((s) => s.selected)
  const envelope = useSlicer((s) => s.steps[s.selected].envelope)
  const envelopes = useSlicer((s) => s.envelopes)
  const linked = useSlicer((s) => s.linked.envelope)
  const { target } = envelope
  const name = isShaped(envelope) ? (presetOf(envelope, [...ENVELOPE_PRESETS, ...envelopes])?.name ?? 'Custom') : 'None'
  return (
    <>
      <Button
        size="sm"
        aria-haspopup="menu"
        title="The envelope's shape: how the step changes while it lasts"
        onClick={(e) => openMenuBelow(e.currentTarget, envelopeMenu())}
      >
        <ShapeIcon points={pointsOf(envelope)} />
        <span className="max-w-32 truncate">{name}</span>
        <ChevronDown />
      </Button>
      <Segmented
        size="sm"
        label="What the envelope changes"
        value={target}
        onChange={setEnvelopeTarget}
        options={TARGETS.map((t) => ({ value: t.target, label: t.name, title: t.hint }))}
        className="@max-[900px]:hidden"
      />
      <Button
        size="sm"
        aria-haspopup="menu"
        title="What the envelope changes"
        onClick={(e) => openMenuBelow(e.currentTarget, targetMenu())}
        className="@min-[900px]:hidden"
      >
        {targetName(target)}
        <ChevronDown />
      </Button>
      <LinkToggle
        name="Envelope"
        linked={linked}
        hint={
          linked
            ? 'Linked: every step gets the same envelope. Click to shape each step by itself'
            : `Shapes step ${selected + 1} only. Click to give every step the same envelope`
        }
        onClick={() => toggleLinked('envelope')}
      />
    </>
  )
}
