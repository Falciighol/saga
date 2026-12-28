import { Link2, Link2Off } from 'lucide-react'
import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { isSecondPress, trackDrag } from '../../lib/drag'
import { altKey } from '../../lib/platform'
import { cx } from './cx'

/** Where the dial's centre sits in its 72 px square: a little low, to leave room for the marks above it. */
const CX = 36
const CY = 37
/** The dial runs from seven o'clock round to five. */
const SWEEP = 270
const degrees = (turn: number) => -SWEEP / 2 + SWEEP * turn

function point(turn: number, radius: number): string {
  const a = ((degrees(turn) - 90) * Math.PI) / 180
  return `${(CX + radius * Math.cos(a)).toFixed(2)} ${(CY + radius * Math.sin(a)).toFixed(2)}`
}

function arc(from: number, to: number, radius = 26): string {
  const [a, b] = from < to ? [from, to] : [to, from]
  return `M${point(a, radius)}A${radius} ${radius} 0 ${(b - a) * SWEEP > 180 ? 1 : 0} 1 ${point(b, radius)}`
}

/** Pixels of dragging for the whole way round, and how much slower ⇧ makes it. */
const TRAVEL = 170
const FINE = 0.15

/** Pixels of trackpad scrolling from one stop to the next. */
const SCROLL_TRAVEL = 40
/** Wheel events further apart than this, in milliseconds, are notches of a mouse wheel. A trackpad sends them in a stream. */
const NOTCH_APART = 80
/** The least a notch scrolls, in pixels: on a Mac, a slow one is about 4. A trackpad's stream begins with less. */
const LEAST_NOTCH = 3

/**
 * A knob, as on an audio plugin, for a panel of values that are turned by ear (the Slicer's). It's flat, and shows where
 * it is by its arc, its pointer and its value. Drag up or down to turn it, with ⇧ for fine moves; scroll to go from one of the
 * marks around it to the next; double-click or ⌥-click to reset it; click the value to type one. It keeps no value of its own: turns are 0–1, and what they mean is up to you.
 */
export function Knob({
  name,
  hint,
  turn,
  asked = turn,
  from = 0,
  stops,
  value,
  linked,
  linkHint,
  onGrab,
  onScroll,
  onStep,
  onReset,
  onEnter,
  onLink,
  onContextMenu,
  className
}: {
  name: string
  /** What it does, for its tooltip. */
  hint: string
  /** How far round it is, 0–1. */
  turn: number
  /** How far round it was asked to be, when something holds it back. The part it can't reach is drawn faintly. */
  asked?: number
  /** Where its arc starts: 0.5 for a value that goes both ways. */
  from?: number
  /** The turns scrolling stops at, as small marks around it. */
  stops: number[]
  /** The value as text. */
  value: string
  /** Turns everything together, rather than only what's selected. */
  linked: boolean
  linkHint: string
  /** Called when a turn begins. Returns what to call with how far it has been turned since, and whether ⇧ is down. */
  onGrab: () => (delta: number, fine: boolean) => void
  /** Scrolled to the next stop. */
  onScroll: (dir: 1 | -1) => void
  /** An arrow key, with ⇧ for a big step. */
  onStep: (dir: 1 | -1, big: boolean) => void
  onReset: () => void
  /** A value was typed. */
  onEnter: (text: string) => void
  onLink: () => void
  onContextMenu?: (e: ReactMouseEvent) => void
  className?: string
}) {
  const dial = useRef<HTMLDivElement>(null)
  const [typing, setTyping] = useState(false)
  const [turningIt, setTurningIt] = useState(false)

  const press = (e: ReactMouseEvent) => {
    if (e.button !== 0) return
    if (isSecondPress(e) || e.altKey) {
      e.preventDefault()
      onReset()
    } else {
      const move = onGrab()
      let delta = 0
      // Up and right both turn it up, so it doesn't matter which way the hand goes.
      let last = e.clientY - e.clientX
      setTurningIt(true)
      trackDrag(
        e,
        (ev) => {
          const now = ev.clientY - ev.clientX
          // Kept within one full turn, so coming back from the end responds at once.
          delta = Math.max(-1, Math.min(1, delta + ((last - now) / TRAVEL) * (ev.shiftKey ? FINE : 1)))
          last = now
          move(delta, ev.shiftKey)
        },
        () => setTurningIt(false)
      )
    }
    // Turning one with the mouse doesn't give it the arrow keys, which the screen it's on has its own use for. Tab does.
    // Whatever had them lets go, and a value being typed is entered.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  }

  const key = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') onStep(1, e.shiftKey)
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') onStep(-1, e.shiftKey)
    else if (e.key === 'Enter') setTyping(true)
    // Gives the arrow keys back to the screen the knob is on.
    else if (e.key === 'Escape') dial.current?.blur()
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  const scrolled = useRef({ by: 0, at: 0 })
  const scroll = useEffectEvent((e: WheelEvent) => {
    // A pinch or a zoom, or scrolling sideways, isn't meant for the knob.
    if (e.ctrlKey || e.metaKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return
    e.preventDefault()
    if (e.buttons) return
    // Fingers or wheel going up turn it up, as dragging does, also where natural scrolling reverses the page. Only WebKit says so.
    const reversed = (e as WheelEvent & { webkitDirectionInvertedFromDevice?: boolean }).webkitDirectionInvertedFromDevice
    const up = reversed ? e.deltaY : -e.deltaY
    const run = scrolled.current
    const notch = e.timeStamp - run.at > NOTCH_APART
    // Turning back starts afresh, so it responds as soon as going on would.
    run.by = notch || run.by * up < 0 ? up : run.by + up
    run.at = e.timeStamp
    if (Math.abs(run.by) < (notch ? LEAST_NOTCH : SCROLL_TRAVEL)) return
    // One stop at most for each event: how far a notch scrolls differs from mouse to mouse.
    run.by = 0
    onScroll(up > 0 ? 1 : -1)
  })
  // React's own wheel handlers can't stop the page from scrolling as well.
  useEffect(() => {
    const el = dial.current
    if (!el) return
    const onWheel = (e: WheelEvent) => scroll(e)
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const Link = linked ? Link2 : Link2Off
  return (
    <div onContextMenu={onContextMenu} className={cx('flex min-w-0 flex-col items-center', className)}>
      {/* The padding matches the link button, so the name stays centred over the dial. */}
      <div className="flex h-5.5 items-center gap-0.5 pl-6.5 text-body font-medium text-text">
        <span>{name}</span>
        <button
          type="button"
          aria-label={`${name}: linked`}
          aria-pressed={linked}
          title={linkHint}
          onClick={onLink}
          className={cx(
            'grid h-5.5 w-6 shrink-0 place-items-center rounded-md transition-colors',
            linked ? 'bg-accent-soft text-accent-ink' : 'text-text4 hover:bg-raised hover:text-text'
          )}
        >
          <Link size={14} />
        </button>
      </div>
      <div
        ref={dial}
        role="slider"
        tabIndex={0}
        aria-label={name}
        aria-orientation="vertical"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(turn * 100)}
        aria-valuetext={value}
        title={`${hint}. Drag or scroll to turn it, double-click or ${altKey}-click to reset`}
        onMouseDown={press}
        onKeyDown={key}
        className="group h-16.5 w-18 cursor-ns-resize rounded-xl"
      >
        <svg viewBox="0 0 72 72" aria-hidden="true" fill="none" strokeLinecap="round" className="size-18 overflow-visible">
          <path d={arc(0, 1)} strokeWidth="4" className="stroke-raised2" />
          {asked > turn + 0.005 && <path d={arc(turn, asked)} strokeWidth="4" className="stroke-line3" />}
          {Math.abs(turn - from) > 0.004 && <path d={arc(from, turn)} strokeWidth="4" className="stroke-accent" />}
          <circle
            cx={CX}
            cy={CY}
            r="18.5"
            className={cx('fill-panel transition-[stroke] group-hover:stroke-text4', turningIt ? 'stroke-text4' : 'stroke-line3')}
          />
          <path d={`M${point(turn, 9)}L${point(turn, 15.5)}`} strokeWidth="2.5" className="stroke-text" />
          <path d={stops.map((s) => `M${point(s, 31)}L${point(s, 34)}`).join('')} strokeWidth="1.25" className="stroke-text4" />
        </svg>
      </div>
      {typing ? (
        <ValueInput
          label={`${name} value`}
          initial={value}
          onDone={(text) => {
            setTyping(false)
            if (text != null) onEnter(text)
          }}
        />
      ) : (
        <button
          type="button"
          title="Click to type a value"
          onClick={() => setTyping(true)}
          className="h-5 min-w-16 cursor-text rounded px-2 text-center font-mono text-body font-medium whitespace-nowrap text-text tabular hover:bg-raised2"
        >
          {value}
        </button>
      )}
    </div>
  )
}

/** The value while it's being typed. Enter or leaving it keeps it, and Escape doesn't. */
function ValueInput({ label, initial, onDone }: { label: string; initial: string; onDone: (text: string | null) => void }) {
  const cancelled = useRef(false)
  return (
    <input
      autoFocus
      aria-label={label}
      // Without its unit, so typing a number is all it takes.
      defaultValue={initial.replace(/\s?(%|\/s|st|ct|dB)$/, '')}
      onFocus={(e) => e.currentTarget.select()}
      // Left as it was, it isn't a change: Size shows what plays, which can be less than it's set to.
      onBlur={(e) => onDone(cancelled.current || e.currentTarget.value === e.currentTarget.defaultValue ? null : e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' && e.key !== 'Enter') return
        e.stopPropagation()
        cancelled.current = e.key === 'Escape'
        e.currentTarget.blur()
      }}
      className="h-5 w-18 rounded bg-raised2 text-center font-mono text-body font-medium text-text tabular focus-visible:outline-2 focus-visible:outline-accent"
    />
  )
}
