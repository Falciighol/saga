import { ChevronDown } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { fmtClock, fmtTake } from '../../lib/format'
import { OPEN_SLICER_TAKES } from '../../store/record'
import { usePlayer } from '../../store/player'
import { useSlicer } from '../../store/slicer'
import { renderPattern, toggleTake, usePatternPlay } from '../../store/slicerPlay'
import { openMenuBelow } from '../Menu'
import { Popover } from '../Popover'
import { RecordDot } from '../record/controls'
import { RetentionNote, TakeList, useVisibleTakes } from '../record/Takes'
import { Button, Pill } from '../ui'

/** Records what's heard of the pattern, from its next bar until it's pressed again. `why` says what's in the way. */
export function TakeButton({ why }: { why: string | null }) {
  const take = usePatternPlay((s) => s.take)
  const playing = usePatternPlay((s) => s.status !== 'idle' && !s.once)
  const label =
    take === 'recording'
      ? 'Stop and keep the take (R)'
      : take === 'waiting'
        ? "Don't record after all (R)"
        : (why ?? (playing ? 'Record a live take from the next bar (R)' : 'Play the pattern and record a live take (R)'))
  return (
    <RecordDot
      phase={take === 'waiting' ? 'armed' : take}
      label={label}
      disabled={take === 'idle' && why != null}
      onClick={toggleTake}
      size={32}
    />
  )
}

/** Live takes stop at 15 minutes (`MAX_SECONDS` in src-tauri/src/capture.rs). The timer says so for the last one. */
const WARN_AT = 14 * 60

/** Says that a live take waits for its bar, or how long it is so far. */
export function TakeTimer() {
  const recording = usePatternPlay((s) => s.take === 'recording')
  const timer = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!recording) return
    let raf = 0
    const loop = () => {
      const seconds = (performance.now() - usePatternPlay.getState().takeSince) / 1000
      if (timer.current) timer.current.textContent = fmtTake(seconds) + (seconds >= WARN_AT ? ' of 15:00' : '')
      raf = requestAnimationFrame(loop)
    }
    loop()
    return () => cancelAnimationFrame(raf)
  }, [recording])
  return (
    <Pill tone="rec">
      <span aria-hidden="true" className="mr-0.5 h-2 w-2 animate-rec-blink rounded-full bg-rec" />
      <span role="status">{recording ? 'Recording' : 'Records from the next bar'}</span>
      {recording && <span ref={timer} className="ml-0.5 font-mono tabular" />}
    </Pill>
  )
}

const PASSES = [1, 2, 4]
const passesText = (n: number) => (n === 1 ? '1 pass' : `${n} passes`)

/** Writes the pattern to a file, and shows the takes made here. `seconds` is how long one pass lasts. */
export function RenderButtons({ why, seconds }: { why: string | null; seconds: number }) {
  const passes = useSlicer((s) => s.passes)
  const rendering = usePatternPlay((s) => s.rendering)
  return (
    <>
      <Button
        variant="subtle"
        aria-haspopup="menu"
        aria-label={`Render ${passesText(passes)}. Change`}
        title="How many times Render writes the pattern"
        onClick={(e) =>
          openMenuBelow(
            e.currentTarget,
            PASSES.map((n) => ({
              label: passesText(n),
              hint: fmtClock(seconds * n),
              radio: true,
              checked: n === passes,
              onSelect: () => useSlicer.setState({ passes: n })
            }))
          )
        }
      >
        <span className="@max-[1180px]:hidden">{passesText(passes)}</span>
        <span className="hidden font-mono @max-[1180px]:inline">{passes}×</span>
        <ChevronDown />
      </Button>
      <Button
        variant="soft"
        disabled={rendering || why != null}
        title={why ?? 'Write the pattern to a new sample, exactly as it plays'}
        onClick={() => void renderPattern()}
        className="min-w-[82px]"
      >
        {rendering ? 'Rendering…' : 'Render'}
      </Button>
      <SlicerTakes />
    </>
  )
}

const ROW = 56
/** Takes shown before the tray scrolls. */
const ROWS = 5

/** The tray of takes made in the Slicer. It opens by itself when one lands. */
function SlicerTakes() {
  const count = useVisibleTakes(true).length
  return (
    <Popover
      passive
      side="above"
      align="right"
      openOn={OPEN_SLICER_TAKES}
      className="w-[400px] overflow-hidden"
      trigger={({ open, toggle }) => (
        <Button aria-expanded={open} title="The takes you made in the Slicer" onClick={toggle}>
          Takes
          {count > 0 && <span className="font-mono text-small text-text3 tabular">{count}</span>}
        </Button>
      )}
    >
      {() => <Tray count={count} />}
    </Popover>
  )
}

function Tray({ count }: { count: number }) {
  // A take plays only while its tray is open, since that's where it's stopped.
  useEffect(
    () => () => {
      if (usePlayer.getState().status !== 'idle') usePlayer.getState().stop()
    },
    []
  )
  return (
    <div aria-label="Takes from the Slicer" className="flex flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 px-4">
        <span className="text-body font-semibold">Takes</span>
        {count > 0 && <span className="truncate text-small text-text3">Drag one into your DAW, or save it to Variations</span>}
      </div>
      <div className="flex flex-col" style={{ height: count ? Math.min(count, ROWS) * ROW : undefined }}>
        <TakeList slicer />
      </div>
      <RetentionNote />
    </div>
  )
}
