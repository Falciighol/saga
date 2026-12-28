// The parts of a player that the preview, the editor and the mini player share: the clock, the drag tile, the pitch
// stepper, and a waveform that seeks or drags.

import { Minus, Plus } from 'lucide-react'
import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent
} from 'react'
import { dragOut, dragSample } from '../lib/actions'
import { heardTime, sourceTime, spansLength } from '../lib/cuts'
import { fmtClock } from '../lib/format'
import { projectKeyLabel } from '../lib/keys'
import { keyLabel, type Processing } from '../lib/processing'
import { type RenderState } from '../lib/renders'
import type { SampleRow } from '../lib/types'
import { isTake } from '../store/record'
import { playerPosition, timelinePosition, usePausedAt, usePlayer } from '../store/player'
import { pitchStep, stepPitch, useEdit, useEdits, useProject } from '../store/project'
import { Popover } from './Popover'
import { Button, cx, GripIcon, IconButton, ValueButton } from './ui'

/** Drags out what you hear: the original file, or the render the preview made of it. An unsaved take goes through
 *  `dragSample`, which saves it first. */
export function dragHeard(row: SampleRow, state: RenderState) {
  if (state.kind === 'original' && !isTake(row)) dragOut([state.path], [row.id])
  else dragSample(row)
}

/**
 * Lets a waveform both seek and drag out, here and in the mini player. A press that doesn't move seeks where it's
 * released; moving past the browser's drag threshold drags out what you hear instead (the same file as the drag tile)
 * and leaves playback where it was. With focus, ← → seek a beat (⇧ a bar), or a twentieth of a one-shot (⇧ a quarter),
 * and Home goes back to the start. The keys work along the display, which is flipped when reversing, so the left edge
 * is always where playback starts and → always moves the playhead right.
 */
export function useSeekOrDrag(
  row: SampleRow,
  state: RenderState,
  timeAt: (clientX: number) => number,
  { reverse, beat }: { reverse: boolean; beat: number | null }
) {
  const pressed = useRef(false)
  // Where the keyboard last put the playhead, as time from the left edge, for screen readers; a live value would
  // re-render every frame.
  const [now, setNow] = useState(0)
  useEffect(() => setNow(0), [row.id])
  const duration = row.duration ?? 0
  const canDrag = row.online && state.kind !== 'error'
  // File time and display time are the same thing read from opposite ends when reversing.
  const flip = (t: number) => (reverse ? duration - t : t)
  const position = () => {
    const s = usePlayer.getState()
    return s.id === row.id && s.status !== 'idle' ? flip(playerPosition(s)) : now
  }
  const seekTo = (p: number) => {
    const to = Math.max(0, Math.min(duration - 0.001, p))
    setNow(to)
    usePlayer.getState().seek(row, flip(to))
  }
  const bar = beat ? `, bar ${Math.floor(now / (beat * 4)) + 1}` : ''
  return {
    canDrag,
    /** Slider values for the waveform element. */
    aria: { 'aria-valuenow': Math.round(now * 100) / 100, 'aria-valuetext': `${fmtClock(now)} of ${fmtClock(duration)}${bar}` },
    /** Forgets a press that left the waveform, so releasing back over it later doesn't seek. */
    cancel: () => {
      pressed.current = false
    },
    handlers: {
      draggable: canDrag,
      onMouseDown: (e: ReactMouseEvent) => {
        pressed.current = e.button === 0
      },
      onMouseUp: (e: ReactMouseEvent) => {
        if (!pressed.current) return
        pressed.current = false
        if (row.duration) usePlayer.getState().seek(row, timeAt(e.clientX))
      },
      onDragStart: (e: DragEvent) => {
        e.preventDefault()
        pressed.current = false
        dragHeard(row, state)
      },
      onFocus: () => setNow(position()),
      onKeyDown: (e: ReactKeyboardEvent) => {
        if (!duration || hasModifier(e)) return
        const step = beat ? beat * (e.shiftKey ? 4 : 1) : duration * (e.shiftKey ? 0.25 : 0.05)
        const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
        if (!dir && e.key !== 'Home') return
        // The app's own ← (back to the start) and ↑ ↓ wait until the waveform lets go of focus.
        e.preventDefault()
        e.stopPropagation()
        const s = usePlayer.getState()
        const from = position()
        if (e.key === 'Home') seekTo(0)
        else if (s.id === row.id && s.status !== 'idle') {
          // Along what's heard, so a step back from the far side of a cut gets past it.
          const by = dir * step * (reverse ? -1 : 1)
          const heard = Math.max(0, Math.min(spansLength(s.kept), heardTime(s.kept, flip(from), false) + by))
          seekTo(flip(sourceTime(s.kept, heard, false)))
        } else seekTo(from + dir * step)
      }
    }
  }
}

const hasModifier = (e: ReactKeyboardEvent) => e.metaKey || e.ctrlKey || e.altKey

/** Label of the Play next buttons here and in the mini player. */
export const PLAY_NEXT_LABEL = 'Play the next sample when one ends'

/** Elapsed / total as heard (after tempo changes). */
export function Clock({ row }: { row: SampleRow }) {
  const ref = useRef<HTMLSpanElement>(null)
  const status = usePlayer((s) => (s.id === row.id ? s.status : 'idle'))
  const pausedAt = usePausedAt(row.id)
  useEffect(() => {
    const set = () => {
      const s = usePlayer.getState()
      const active = s.id === row.id && s.status !== 'idle'
      const rate = active ? s.rate : 1
      const heard = active ? timelinePosition(s) / rate : 0
      const total = active ? s.length / rate : (row.duration ?? 0)
      if (ref.current) ref.current.textContent = `${fmtClock(heard)} / ${fmtClock(total)}`
    }
    set()
    if (status !== 'playing') return
    let raf = 0
    const loop = () => {
      set()
      raf = requestAnimationFrame(loop)
    }
    loop()
    return () => cancelAnimationFrame(raf)
  }, [status, pausedAt, row.id, row.duration])
  return <span ref={ref} className="font-mono text-small whitespace-nowrap text-text2 tabular" />
}

/**
 * Drags what you hear. With sync, key matching or edits it hands over a render. It also says when it can't: the drive
 * isn't connected, or the render failed (click, Enter or Space to try again; the cause is in the tooltip). `lg` is the
 * editor's, `md` the preview's, and `sm` the mini player's, which keeps only "Drag" or "Retry".
 */
export function DragTile({
  row,
  state,
  processing,
  size = 'md',
  onRetry
}: {
  row: SampleRow
  state: RenderState
  processing: Processing | null
  size?: 'lg' | 'md' | 'sm'
  onRetry?: () => void
}) {
  const tall = size === 'lg'
  const offline = !row.online
  const failed = !offline && state.kind === 'error'
  const detail = offline
    ? 'Drive not connected'
    : state.kind === 'original'
      ? 'Original file'
      : state.kind === 'rendering'
        ? 'Rendering…'
        : state.kind === 'error'
          ? onRetry
            ? "Couldn't render · Retry"
            : "Couldn't render"
          : processing?.label || 'Rendered'
  const retry = failed ? onRetry : undefined
  return (
    <div
      draggable={!offline && !failed}
      role="button"
      tabIndex={retry ? 0 : -1}
      aria-label={retry ? "Couldn't render. Try again" : `Drag into your DAW: ${detail}`}
      title={
        offline
          ? "This sample's drive isn't connected. Connect it to play or drag the sample."
          : state.kind === 'error'
            ? `Couldn't render: ${state.message}${retry ? '. Click to try again.' : ''}`
            : state.kind === 'ready'
              ? `${processing?.processed ? `${processing.label}. ` : ''}Saved in the Renders folder of your saved sounds when you drag it out`
              : undefined
      }
      onDragStart={(e) => {
        e.preventDefault()
        dragHeard(row, state)
      }}
      onClick={retry}
      onKeyDown={(e) => {
        if (retry && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          retry()
        }
      }}
      className={cx(
        'flex shrink-0 items-center rounded-lg border transition-colors',
        tall
          ? 'h-[76px] gap-2.5 border-dashed border-accent bg-accent-soft pr-3.5 pl-2.5'
          : size === 'md'
            ? 'h-12 gap-2.5 border-line2 pr-3.5 pl-2.5 hover:border-line3'
            : 'h-8 gap-1.5 border-line2 pr-2.5 pl-2 text-small font-semibold hover:border-line3',
        offline
          ? 'cursor-default opacity-60'
          : retry
            ? 'cursor-pointer hover:bg-raised2'
            : failed
              ? 'cursor-default'
              : 'cursor-grab active:cursor-grabbing',
        state.kind === 'rendering' && !offline && cx('cursor-progress', size === 'sm' && 'animate-soft-pulse')
      )}
    >
      <GripIcon className={tall ? 'fill-accent-ink' : 'fill-text4'} />
      {size === 'sm' ? (
        failed && onRetry ? (
          'Retry'
        ) : (
          'Drag'
        )
      ) : (
        <span className="flex min-w-0 flex-col gap-px">
          <span className="text-body font-semibold">{tall && processing?.processed ? 'Drag processed clip' : 'Drag to DAW'}</span>
          <span
            className={cx(
              'max-w-[190px] truncate font-mono text-micro',
              state.kind === 'rendering' && !offline && 'animate-soft-pulse',
              failed ? 'text-text2' : 'text-text3'
            )}
          >
            {detail}
          </span>
        </span>
      )}
    </div>
  )
}

/** A pitch change in semitones: "+3 st", "−1.5 st", "±0 st". */
const fmtSt = (v: number) => `${v > 0.004 ? '+' : v < -0.004 ? '−' : '±'}${Math.abs(v).toFixed(Math.abs(v % 1) > 0.004 ? 1 : 0)} st`

export function PitchStepper({ row, processing, compact }: { row: SampleRow; processing: Processing; compact?: boolean }) {
  const update = useEdits((s) => s.update)
  const edit = useEdit(row.id)
  const project = useProject()
  const locked = processing.mode === 'repitch' && processing.synced
  const value = processing.semitones
  const label = fmtSt(value)
  const yours = edit.semitones + edit.cents / 100
  const reset = () => update(row.id, { semitones: 0, cents: 0 })
  // With scale lock, the buttons say where they go: "Up to E (+2 st) in A Dorian".
  const scaled = project.scaleLock && project.key != null && row.keyPc != null
  const scaleName = project.key ? projectKeyLabel(project.key) : ''
  const hint = (dir: 1 | -1) => {
    const d = pitchStep(row, dir, project)
    if (!scaled) return dir > 0 ? 'Up one semitone' : 'Down one semitone'
    const to = keyLabel(row.keyPc! + Math.round(value) + d, row.keyMode!)
    return `${dir > 0 ? 'Up' : 'Down'} to ${to} (${d > 0 ? '+' : '−'}${Math.abs(d)} st), in ${scaleName}`
  }
  return (
    <div
      className="flex items-center gap-1.5"
      title={locked ? 'In repitch mode the tempo sets the pitch' : scaled ? `Scale lock: steps through ${scaleName}` : undefined}
    >
      <IconButton variant="ghost" size="xs" disabled={locked} onClick={() => stepPitch(row, -1)} label={hint(-1)}>
        <Minus strokeWidth={2.25} />
      </IconButton>
      {/* The value says where the pitch comes from (the project key, or you) and resets your part; double-click still resets. */}
      <Popover
        side="above"
        align="center"
        trigger={({ open, toggle }) => (
          <ValueButton
            aria-expanded={open}
            aria-label={`Pitch ${label}. Where it comes from, and reset`}
            onClick={toggle}
            onDoubleClick={reset}
            title="Where the pitch comes from (double-click to reset)"
            className={cx('justify-center', compact ? 'w-12' : 'w-14')}
          >
            <span className={cx(Math.abs(value) > 0.004 && 'text-accent-ink')}>{label}</span>
          </ValueButton>
        )}
      >
        {(close) => (
          <div className="flex w-60 flex-col gap-2.5 p-3 text-left">
            {locked ? (
              <p className="m-0 text-body text-text2">In repitch mode the tempo sets the pitch, like speeding up tape.</p>
            ) : (
              <dl className="m-0 flex flex-col gap-1 text-body">
                {processing.keyShift !== 0 && (
                  <div className="flex justify-between gap-3">
                    <dt className="text-text2">To match {project.key ? projectKeyLabel(project.key) : 'the project key'}</dt>
                    <dd className="m-0 font-mono tabular">{fmtSt(processing.keyShift)}</dd>
                  </div>
                )}
                <div className="flex justify-between gap-3">
                  <dt className="text-text2">Set by you</dt>
                  <dd className="m-0 font-mono tabular">{fmtSt(yours)}</dd>
                </div>
              </dl>
            )}
            <Button
              size="sm"
              disabled={locked || Math.abs(yours) < 0.004}
              onClick={() => {
                reset()
                close()
              }}
            >
              {processing.keyShift !== 0 ? 'Reset to the key match' : 'Reset to the original pitch'}
            </Button>
          </div>
        )}
      </Popover>
      <IconButton variant="ghost" size="xs" disabled={locked} onClick={() => stepPitch(row, 1)} label={hint(1)}>
        <Plus strokeWidth={2.25} />
      </IconButton>
    </div>
  )
}
