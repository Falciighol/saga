import type { MouseEvent as ReactMouseEvent } from 'react'
import { useElementSize } from '../../hooks/useElementSize'
import { cellAt, grainsOf, PAGE, playedPart, type Step } from '../../lib/cells'
import { isSecondPress, trackDrag } from '../../lib/drag'
import { grabThread, playCell, selectStep, useSlicer, useTiming, type SlicedSound } from '../../store/slicer'
import { cx } from '../ui'
import { ARROW, PAD_GAP } from './Pads'
import { useLiveStep } from './playhead'

/** The bracket under the waveform sits this far down. */
const TOP = 7
/** How far past the edges a thread goes when its cell is scrolled out of view. */
const BEYOND = 16

/**
 * A thread from each pad to the cell it plays. Its thick end is the part of the cell that sounds; drag it to another cell, or
 * double-click it to go back to the step's own. The pads and the step panel do the same from the keyboard.
 */
export function Threads({ sound, width }: { sound: SlicedSound; width: number }) {
  const timing = useTiming(sound)
  const [box, { height }] = useElementSize<HTMLDivElement>()
  const lines = useSlicer((s) => s.lines)
  const steps = useSlicer((s) => s.steps)
  const selected = useSlicer((s) => s.selected)
  const page = useSlicer((s) => s.page)
  const live = useLiveStep()
  const [from, to] = useSlicer((s) => s.view)

  const padWidth = (width - 2 * (ARROW + PAD_GAP) - (PAGE - 1) * PAD_GAP) / PAGE
  const padMiddle = (i: number) => ARROW + PAD_GAP + (i % PAGE) * (padWidth + PAD_GAP) + padWidth / 2
  const x = (at: number) => ((at - from) / (to - from)) * width
  const keep = (px: number) => Math.max(-BEYOND, Math.min(width + BEYOND, px))

  const press = (step: number) => (e: ReactMouseEvent) => {
    if (e.button !== 0) return
    selectStep(step)
    useSlicer.setState({ picking: false, pointing: null })
    if (isSecondPress(e)) {
      e.preventDefault()
      playCell(step, step)
      return
    }
    const over = grabThread(step)
    const left = box.current!.getBoundingClientRect().left
    trackDrag(
      e,
      (ev) => over(cellAt(lines, Math.max(from, Math.min(to, from + ((ev.clientX - left) / width) * (to - from))))),
      () => useSlicer.setState({ pointing: null })
    )
  }

  // The selected step's thread and the playing one's go last, over the others.
  const hot = (i: number) => i === selected || i === live
  const shown = steps
    .map((step, i) => ({ step, i }))
    .slice(page * PAGE, (page + 1) * PAGE)
    .sort((a, b) => Number(hot(a.i)) - Number(hot(b.i)))

  return (
    <div ref={box} className="relative max-h-20 min-h-9" style={{ flex: '62 1 0' }}>
      {width > 0 && height > 0 && (
        <svg
          width={width}
          height={height}
          aria-hidden="true"
          fill="none"
          strokeLinecap="round"
          className="absolute inset-0 overflow-visible"
        >
          {shown.map(({ step, i }) => (
            <Thread
              key={i}
              step={step}
              own={i}
              hot={hot(i)}
              part={{ ...playedPart(lines, step), ...pick(grainsOf({ lines, steps }, i, timing)) }}
              x={x}
              keep={keep}
              pad={padMiddle(i)}
              height={height}
              onMouseDown={press(i)}
            />
          ))}
        </svg>
      )}
    </div>
  )
}

/** The part that's heard, without the rest. */
const pick = ({ from, to }: { from: number; to: number }) => ({ from, to })

function Thread({
  step,
  own,
  hot,
  part,
  x,
  keep,
  pad,
  height,
  onMouseDown
}: {
  step: Step
  own: number
  hot: boolean
  part: ReturnType<typeof playedPart>
  x: (at: number) => number
  keep: (px: number) => number
  pad: number
  height: number
  onMouseDown: (e: ReactMouseEvent) => void
}) {
  const end = keep(x((part.from + part.to) / 2))
  const seen = end > -BEYOND && end < keep(Infinity)
  const thread = `M${end} ${TOP + 1}C${end} ${height * 0.6} ${pad} ${height * 0.4} ${pad} ${height}`
  const bar = (a: number, b: number, inset: number) => {
    const left = keep(x(a)) + inset
    return `M${left} ${TOP}H${Math.max(left + 0.1, keep(x(b)) - inset)}`
  }
  return (
    <g
      onMouseDown={onMouseDown}
      className={cx(
        'cursor-grab active:cursor-grabbing',
        hot
          ? 'fill-accent stroke-accent'
          : step.cell !== own
            ? 'fill-text3 stroke-text3'
            : 'fill-line3 stroke-line3 hover:fill-text4 hover:stroke-text4'
      )}
    >
      <title>{`Step ${own + 1} plays cell ${step.cell + 1}. Drag to another cell, double-click for its own.`}</title>
      <path d={bar(part.start, part.end, 1.5)} strokeWidth="1.5" />
      <path d={bar(part.from, part.to, 2)} strokeWidth="4" />
      <path d={thread} fill="none" strokeWidth={hot ? 2 : 1.5} strokeDasharray={step.mute || step.skip ? '2 5' : undefined} />
      {/* Wide and unseen, so a thread is easy to catch. */}
      <path d={thread} fill="none" stroke="transparent" strokeWidth="12" />
      <path d={`M${keep(x(part.start))} ${TOP + 1}H${keep(x(part.end))}`} stroke="transparent" strokeWidth="18" />
      {seen && <circle cx={end} cy={TOP} r={hot ? 6.5 : 4.5} strokeWidth="2" className="stroke-bg" />}
    </g>
  )
}
