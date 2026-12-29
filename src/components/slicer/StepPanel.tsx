import { ListX, Spline, VolumeX } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { useElementSize } from '../../hooks/useElementSize'
import { usePalette } from '../../hooks/useTheme'
import { grainsOf, KNOB_STOPS, KNOBS, knobText, knobTurn, nearest, playedPart, reachedTurn, type KnobKey } from '../../lib/cells'
import { isSecondPress, trackDrag } from '../../lib/drag'
import { fmtSeconds } from '../../lib/format'
import { altKey, hasMod } from '../../lib/platform'
import { usePixelRatio } from '../../lib/scale'
import { setupCanvas } from '../../lib/waveform'
import {
  enterKnob,
  grabKnob,
  playCell,
  resetKnob,
  scrollKnob,
  stepKnob,
  toggleLinked,
  toggleStep,
  unitsOf,
  useSlicer,
  useTiming,
  type SlicedSound
} from '../../store/slicer'
import { openContextMenu } from '../Menu'
import { Button, Chip, cx, IconButton, Knob, ReverseIcon, Segmented } from '../ui'
import { knobMenu } from './menus'
import { barsIn, drawPeaks, useDetail, useSpectrum, type Peaks } from './peaks'
import { placeLine, playheadClass, usePlayhead, type Heard } from './playhead'
import { Spectrum } from './Spectrum'
import { EnvelopeControls, StepEnvelope } from './StepEnvelope'

const FINE = 0.15
/** A display shorter than this draws its waveform below the title row, which would cover it; a taller one has room for both. */
const SHORT = 150
const TITLE = 34
/** The height of the grains under the step's cell. */
const LANE = 15

/** The selected step: the part of its cell that plays, and its knobs. */
export function StepPanel({ sound, overview, hits }: { sound: SlicedSound; overview: Peaks | null; hits: number[] }) {
  const selected = useSlicer((s) => s.selected)
  return (
    // Two rows of the view's own column, so the display can give way to the knobs in a short window.
    <section aria-label={`Step ${selected + 1}`} className="contents">
      <StepDisplay sound={sound} overview={overview} hits={hits} />
      <div className="grid shrink-0 grid-cols-7 rounded-b-xl border border-t-0 border-line2 bg-panel pt-2 pb-2">
        {KNOBS.map((k) => (
          <StepKnob key={k.key} knob={k} />
        ))}
      </div>
    </section>
  )
}

function StepKnob({ knob: { key, name, hint, leads } }: { knob: (typeof KNOBS)[number] }) {
  const step = useSlicer((s) => s.steps[s.selected])
  const selected = useSlicer((s) => s.selected)
  const linked = useSlicer((s) => s.linked[key])
  const cents = useSlicer((s) => s.cents)
  const gainDb = useSlicer((s) => s.gainDb)
  return (
    <Knob
      name={name}
      hint={hint}
      turn={reachedTurn(key, step)}
      asked={knobTurn(key, step[key])}
      from={key === 'tune' ? 0.5 : 0}
      stops={KNOB_STOPS[key]}
      value={knobText(key, step, unitsOf({ cents, gainDb }))}
      linked={linked}
      linkHint={
        linked
          ? 'Linked: turns every step. Click to set each step by itself'
          : `Turns step ${selected + 1} only. Click to turn every step together`
      }
      onGrab={() => grabKnob(key)}
      onScroll={(dir) => scrollKnob(key, dir)}
      onStep={(dir, big) => stepKnob(key, dir, big)}
      onReset={() => resetKnob(key)}
      onEnter={(text) => enterKnob(key, text)}
      onLink={() => toggleLinked(key)}
      onContextMenu={(e) => openContextMenu(e, () => knobMenu(key))}
      className={cx(leads && 'border-l border-line')}
    />
  )
}

/** The selected step: its cell, or its envelope in time. */
function StepDisplay({ sound, overview, hits }: { sound: SlicedSound; overview: Peaks | null; hits: number[] }) {
  const [box, { width, height }] = useElementSize<HTMLDivElement>()
  const display = useSlicer((s) => s.display)
  return (
    <div
      ref={box}
      className={cx(
        'relative mt-2 overflow-hidden rounded-t-xl border border-line2 border-b-line bg-bg',
        // What the envelope takes here in a short window, `CellWave` gives.
        display === 'envelope' ? 'min-h-28' : 'min-h-20'
      )}
      style={{ flex: '206 1 0' }}
    >
      <StepHeader sound={sound} />
      {display === 'envelope' ? (
        // Points can be all the way up, so this one is always below the title row.
        <div className="absolute inset-x-0 bottom-0" style={{ top: TITLE }}>
          <StepEnvelope sound={sound} overview={overview} width={width} height={height - TITLE} />
        </div>
      ) : (
        <StepCell sound={sound} overview={overview} hits={hits} width={width} whole={height} />
      )}
    </div>
  )
}

/** The step's cell, wide. The lit part is what plays: its left edge is Position and its right edge is Size. */
function StepCell({
  sound,
  overview,
  hits,
  width,
  whole
}: {
  sound: SlicedSound
  overview: Peaks | null
  hits: number[]
  width: number
  whole: number
}) {
  const top = whole < SHORT ? TITLE : 0
  const height = whole - top - LANE
  const lines = useSlicer((s) => s.lines)
  const step = useSlicer((s) => s.steps[s.selected])
  const selected = useSlicer((s) => s.selected)
  const { start, end, from, to } = playedPart(lines, step)
  const { picture, failed } = useSpectrum(sound, start, end)
  // Without WebGL, or without the file, the step is a plain waveform.
  const [noGl, setNoGl] = useState(false)
  const onLost = useCallback(() => setNoGl(true), [])
  const plain = noGl || failed

  /** Drags an edge of the lit part, which turns its knob: the whole display is the cell, 0–1. */
  const press = (key: Extract<KnobKey, 'position' | 'size'>) => (e: ReactMouseEvent) => {
    if (e.button !== 0) return
    if (isSecondPress(e) || e.altKey) {
      e.preventDefault()
      resetKnob(key)
      return
    }
    const turn = grabKnob(key)
    const cell = end - start
    const inside = [0, ...hits.filter((h) => h > start && h < end).map((h) => (h - start) / cell), 1]
    const grabbed = ((key === 'size' ? to : from) - start) / cell
    let at = grabbed
    let last = e.clientX
    trackDrag(e, (ev) => {
      at += ((ev.clientX - last) / width) * (ev.shiftKey ? FINE : 1)
      last = ev.clientX
      // Both knobs run over 98% of the cell, which makes a drag here and a turn the same distance.
      turn(((hasMod(ev) ? nearest(inside, at) : at) - grabbed) / 0.98, true)
    })
  }

  const percent = (at: number) => `${((at - start) / (end - start)) * 100}%`
  return (
    <>
      <div className="absolute inset-x-0" style={{ top, bottom: LANE }}>
        {plain ? (
          <PlainStep sound={sound} overview={overview} width={width} height={height} />
        ) : (
          <Spectrum sound={sound} picture={picture} width={width} height={height} onLost={onLost} />
        )}
        <div
          title="Drag to move Position"
          onMouseDown={press('position')}
          // The spectrum lights the part itself, and a tint behind it would only dull its colors.
          className={cx('absolute inset-y-0 cursor-grab active:cursor-grabbing', plain && 'bg-accent-soft')}
          style={{ left: percent(from), width: `${((to - from) / (end - start)) * 100}%` }}
        />
        <Edge label="Position" left={percent(from)} onMouseDown={press('position')} />
        <Edge label="Size" left={percent(to)} onMouseDown={press('size')} />
        <StepPlayhead sound={sound} step={selected} start={start} end={end} />
      </div>
      <GrainLane sound={sound} />
    </>
  )
}

/** The step in time, under its cell: a block for each grain, as long as it sounds. */
function GrainLane({ sound }: { sound: SlicedSound }) {
  const lines = useSlicer((s) => s.lines)
  const steps = useSlicer((s) => s.steps)
  const selected = useSlicer((s) => s.selected)
  const timing = useTiming(sound)
  const { count, every, sounds, lasts } = grainsOf({ lines, steps }, selected, timing)
  const line = useRef<HTMLSpanElement>(null)
  const draw = useCallback((heard: Heard | null) => placeLine(line.current, heard?.step === selected ? heard.at : null), [selected])
  usePlayhead(sound, draw)
  const { mute, skip } = steps[selected]
  const share = (seconds: number) => `${(seconds / lasts) * 100}%`
  const gap = count > 1 ? share(every) : '100%'
  // A pixel or two short, so grains that run into each other can still be counted.
  const block = `max(1px, calc(${share(sounds)} - 2px))`
  return (
    <div
      title={`Step ${selected + 1} in time: a block for each grain`}
      className="absolute inset-x-0 bottom-0 z-1 px-px"
      style={{ height: LANE }}
    >
      <div className="relative mt-1 h-1.5 bg-raised2">
        <div
          className="absolute inset-0"
          style={{
            background: `repeating-linear-gradient(to right, var(${mute || skip ? '--wave2' : '--accent'}) 0 ${block}, transparent ${block} ${gap})`
          }}
        />
        <span ref={line} hidden aria-hidden="true" className={playheadClass} />
      </div>
    </div>
  )
}

/** Where the step is being read, while it's the one that plays. */
function StepPlayhead({ sound, step, start, end }: { sound: SlicedSound; step: number; start: number; end: number }) {
  const line = useRef<HTMLSpanElement>(null)
  const draw = useCallback(
    (heard: Heard | null) =>
      placeLine(line.current, heard?.step === step && heard.place != null ? (heard.place - start) / (end - start) : null),
    [step, start, end]
  )
  usePlayhead(sound, draw)
  return <span ref={line} hidden aria-hidden="true" className={playheadClass} />
}

/** The step's cell as a plain waveform, for when its spectrum can't be drawn. */
function PlainStep({ sound, overview, width, height }: { sound: SlicedSound; overview: Peaks | null; width: number; height: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const colors = usePalette()
  const ratio = usePixelRatio()
  const lines = useSlicer((s) => s.lines)
  const step = useSlicer((s) => s.steps[s.selected])
  const steps = useSlicer((s) => s.steps)
  const selected = useSlicer((s) => s.selected)
  const { start, end } = playedPart(lines, step)
  const { from, to } = grainsOf({ lines, steps }, selected, useTiming(sound))
  const peaks = useDetail(sound, overview, start, end, barsIn(width))
  const quiet = step.mute || step.skip

  useEffect(() => {
    const ctx = canvas.current && width && height > 0 ? setupCanvas(canvas.current, width, height) : null
    if (!ctx) return
    const lit = quiet ? colors.wave2 : colors.accentWave
    drawPeaks(ctx, width, height, {
      peaks,
      from: start,
      to: end,
      color: (at) => (at >= from && at < to ? lit : colors.wave)
    })
  }, [peaks, width, height, colors, ratio, start, end, from, to, quiet])

  return <canvas ref={canvas} style={{ width: width || '100%', height: height > 0 ? height : '100%' }} className="absolute inset-0 block" />
}

/** An edge of the lit part. Its grip stays inside the display, so it can be caught when the edge is at the very end. */
function Edge({ label, left, onMouseDown }: { label: string; left: string; onMouseDown: (e: ReactMouseEvent) => void }) {
  return (
    <>
      <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-px -translate-x-1/2 bg-accent" style={{ left }} />
      <span
        aria-hidden="true"
        title={`${label}. Drag to change, double-click to reset`}
        onMouseDown={onMouseDown}
        className="group absolute inset-y-0 grid w-4 -translate-x-1/2 cursor-ew-resize place-items-center"
        style={{ left: `clamp(5px, ${left}, calc(100% - 5px))` }}
      >
        <span className="h-8.5 w-1.5 rounded-full bg-accent group-hover:bg-accent-hover" />
      </span>
    </>
  )
}

/** Which step it is, what its display shows, and what can be done to it. */
function StepHeader({ sound }: { sound: SlicedSound }) {
  const selected = useSlicer((s) => s.selected)
  const { cell, reverse, mute, skip } = useSlicer((s) => s.steps[s.selected])
  const picking = useSlicer((s) => s.picking)
  const display = useSlicer((s) => s.display)
  const inTime = display === 'envelope'
  return (
    <div
      className={cx(
        'pointer-events-none absolute inset-x-0 top-0 z-2 flex items-center gap-2.5 py-2 pr-2.5 pl-3.5 pb-3.5 [&>*]:pointer-events-auto',
        // The cell can reach behind the title row. An envelope never does, and its highest points would only look faint.
        !inTime && 'bg-gradient-to-b from-bg from-45% to-transparent'
      )}
    >
      <h2 className="m-0 text-title font-semibold whitespace-nowrap">Step {selected + 1}</h2>
      <Segmented
        size="sm"
        label="What the step shows"
        value={display}
        onChange={(display) => useSlicer.setState({ display })}
        options={[
          { value: 'sound', label: 'Sound', title: 'The cell the step plays' },
          { value: 'envelope', label: 'Envelope', title: 'How the step changes while it lasts' }
        ]}
      />
      {(picking || !inTime) && (
        <Chip
          on={picking}
          title={`Choose the cell this step plays (${altKey}← ${altKey}→)`}
          onClick={() => useSlicer.setState({ picking: !picking, pointing: null })}
        >
          <Spline />
          {picking ? 'Click a cell above' : `Plays cell ${cell + 1}`}
        </Chip>
      )}
      {cell !== selected && !picking && !inTime && (
        <Button variant="subtle" size="sm" onClick={() => playCell(selected, selected)}>
          Back to cell {selected + 1}
        </Button>
      )}
      {inTime ? <EnvelopeControls /> : <Lengths sound={sound} />}
      <span className="flex-1" />
      <IconButton label="Reverse" size="sm" active={reverse} aria-pressed={reverse} onClick={() => toggleStep(selected, 'reverse')}>
        <ReverseIcon />
      </IconButton>
      <IconButton label="Mute" size="sm" active={mute} aria-pressed={mute} onClick={() => toggleStep(selected, 'mute')}>
        <VolumeX />
      </IconButton>
      <IconButton
        label="Take out of the sequence (⌫)"
        size="sm"
        active={skip}
        aria-pressed={skip}
        onClick={() => toggleStep(selected, 'skip')}
      >
        <ListX />
      </IconButton>
    </div>
  )
}

/** How much of its cell the step plays, and in how many grains. */
function Lengths({ sound }: { sound: SlicedSound }) {
  const lines = useSlicer((s) => s.lines)
  const steps = useSlicer((s) => s.steps)
  const selected = useSlicer((s) => s.selected)
  const { start, end, from, to } = playedPart(lines, steps[selected])
  const [part, whole] = [fmtSeconds((to - from) * sound.seconds), fmtSeconds((end - start) * sound.seconds)]
  const { count } = grainsOf({ lines, steps }, selected, useTiming(sound))
  return (
    <span className="font-mono text-small whitespace-nowrap text-text3 tabular">
      {part !== whole && (
        <>
          <span className="text-text">{part}</span> <span className="font-sans">of</span>{' '}
        </>
      )}
      {whole}
      {count > 1 && <span className="ml-2.5 font-sans">{count} grains</span>}
    </span>
  )
}
