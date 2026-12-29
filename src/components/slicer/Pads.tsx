import { ChevronLeft, ChevronRight, VolumeX } from 'lucide-react'
import { useCallback, useEffect, useRef } from 'react'
import { useElementSize } from '../../hooks/useElementSize'
import { usePalette } from '../../hooks/useTheme'
import { grainsOf, lengthText, PAGE, playedPart, type Grains, type Step } from '../../lib/cells'
import { isShaped, targetName } from '../../lib/envelope'
import { usePixelRatio } from '../../lib/scale'
import { setupCanvas } from '../../lib/waveform'
import { selectStep, turnPage, useSlicer, useTiming, type SlicedSound } from '../../store/slicer'
import { playStep, usePatternPlay } from '../../store/slicerPlay'
import { openContextMenu } from '../Menu'
import { Chip, cx, ReverseIcon } from '../ui'
import { stepMenu } from './menus'
import { drawPeaks, type Peaks } from './peaks'
import { useLiveStep, usePlayhead, type Heard } from './playhead'
import { ShapeIcon } from './ShapeIcon'

/** The width of the arrows beside the pads and the space between pads, in pixels. `Threads` finds the pads by them. */
export const ARROW = 28
export const PAD_GAP = 8

function Arrow({ by, disabled }: { by: 1 | -1; disabled: boolean }) {
  const Icon = by < 0 ? ChevronLeft : ChevronRight
  const label = by < 0 ? 'Previous eight steps' : 'Next eight steps'
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => {
        // Following would turn it straight back.
        if (usePatternPlay.getState().status !== 'idle') useSlicer.setState({ follow: false })
        turnPage(by)
      }}
      className="grid shrink-0 place-items-center rounded-lg text-text3 transition-colors enabled:hover:bg-raised enabled:hover:text-text disabled:opacity-30"
      style={{ width: ARROW }}
    >
      <Icon size={16} />
    </button>
  )
}

/** Eight steps of the pattern, with arrows to the ones before and after. */
export function Pads({ sound, overview }: { sound: SlicedSound; overview: Peaks | null }) {
  const steps = useSlicer((s) => s.steps)
  const page = useSlicer((s) => s.page)
  const pages = Math.ceil(steps.length / PAGE)
  return (
    <div className="flex max-h-34 min-h-17 items-stretch" style={{ flex: '104 1 0', gap: PAD_GAP }}>
      <Arrow by={-1} disabled={page === 0} />
      <div className="grid min-w-0 flex-1" style={{ gridTemplateColumns: `repeat(${PAGE}, minmax(0, 1fr))`, gap: PAD_GAP }}>
        {Array.from({ length: PAGE }, (_, k) => page * PAGE + k).map((i) =>
          steps[i] ? (
            <Pad key={i} index={i} step={steps[i]} sound={sound} overview={overview} />
          ) : (
            <span key={i} aria-hidden="true" className="rounded-xl border border-dashed border-line2" />
          )
        )}
      </div>
      <Arrow by={1} disabled={page >= pages - 1} />
    </div>
  )
}

/** How far the step has played, along the bottom of its pad. */
function PadProgress({ sound }: { sound: SlicedSound }) {
  const bar = useRef<HTMLSpanElement>(null)
  const draw = useCallback((heard: Heard | null) => {
    if (bar.current) bar.current.style.transform = `scaleX(${heard?.at ?? 0})`
  }, [])
  usePlayhead(sound, draw)
  return (
    <span
      ref={bar}
      aria-hidden="true"
      className="absolute inset-x-0 bottom-0 h-0.75 origin-left bg-accent"
      style={{ transform: 'scaleX(0)' }}
    />
  )
}

function Pad({ index, step, sound, overview }: { index: number; step: Step; sound: SlicedSound; overview: Peaks | null }) {
  const selected = useSlicer((s) => s.selected === index)
  const lines = useSlicer((s) => s.lines)
  const steps = useSlicer((s) => s.steps)
  const timing = useTiming(sound)
  const grains = grainsOf({ lines, steps }, index, timing)
  const live = useLiveStep() === index
  const { cell, mute, reverse, skip, envelope } = step
  const shaped = isShaped(envelope)
  const quiet = mute || skip
  const moved = cell !== index
  const states = [
    shaped && `${targetName(envelope.target).toLowerCase()} envelope`,
    mute && 'muted',
    reverse && 'reversed',
    skip && 'out of the sequence'
  ].filter(Boolean)
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={[`Step ${index + 1}, plays cell ${cell + 1}`, ...states].join(', ')}
      title={`Click to hear it (${(index % PAGE) + 1}), right-click for more`}
      onClick={() => {
        selectStep(index)
        playStep(index)
      }}
      onContextMenu={(e) => openContextMenu(e, stepMenu(index))}
      className={cx(
        'relative flex min-w-0 flex-col overflow-hidden rounded-xl border bg-panel px-2 py-1.5 text-left transition-colors',
        selected ? 'border-accent ring-1 ring-accent ring-inset' : 'border-line2 hover:border-line3'
      )}
    >
      {selected && <span aria-hidden="true" className="absolute inset-0 bg-accent-soft" />}
      {/* Only behind the waveform, so the number and "Skipped" stay easy to read. */}
      {skip && <span aria-hidden="true" className="wave-removed absolute inset-x-0 top-6.5 bottom-6.5" />}
      <span className="relative flex h-4.5 shrink-0 items-center gap-1.5 px-0.5 text-text2">
        <span
          className={cx('flex-1 font-mono text-body font-medium tabular', live ? 'text-accent-ink' : quiet ? 'text-text4' : 'text-text')}
        >
          {index + 1}
        </span>
        {shaped && (
          // A narrow pad has no room for all three, and these two say more.
          <span className={cx('shrink-0', (reverse || mute) && '@max-[900px]:hidden')}>
            <ShapeIcon points={envelope.points} />
          </span>
        )}
        {reverse && <ReverseIcon size={14} />}
        {mute && <VolumeX size={14} />}
      </span>
      <PadWave step={step} lines={lines} heard={grains} overview={overview} hot={selected && !quiet} />
      <span className="relative flex h-4 shrink-0 items-baseline justify-between gap-1 px-0.5 whitespace-nowrap">
        <span className="truncate text-small text-text">{skip ? 'Skipped' : moved ? `Cell ${cell + 1}` : ''}</span>
        <span className="font-mono text-micro text-text4 tabular">
          {lengthText(grains.lasts, timing.stepBeats != null ? sound.tempo : sound.bpm)}
        </span>
      </span>
      {live && <PadProgress sound={sound} />}
    </button>
  )
}

/** The step's cell, with the part that sounds lit. */
function PadWave({
  step,
  lines,
  heard: { from, to },
  overview,
  hot
}: {
  step: Step
  lines: number[]
  heard: Grains
  overview: Peaks | null
  hot: boolean
}) {
  const [box, { width, height }] = useElementSize<HTMLSpanElement>()
  const canvas = useRef<HTMLCanvasElement>(null)
  const colors = usePalette()
  const ratio = usePixelRatio()
  const { start, end } = playedPart(lines, step)
  const { mute, skip, reverse } = step

  useEffect(() => {
    const ctx = canvas.current && width && height ? setupCanvas(canvas.current, width, height) : null
    if (!ctx) return
    const lit = mute || skip ? colors.wave : hot ? colors.accentWave : colors.wave2
    drawPeaks(ctx, width, height, {
      peaks: overview,
      from: start,
      to: end,
      color: (at) => (at >= from && at < to ? lit : colors.wave),
      backwards: reverse
    })
    if (mute) {
      ctx.fillStyle = colors.text3
      ctx.fillRect(0, height / 2 - 1, width, 2)
    }
  }, [overview, width, height, colors, ratio, start, end, from, to, mute, skip, reverse, hot])

  return (
    <span ref={box} aria-hidden="true" className="relative min-h-0 flex-1">
      <canvas ref={canvas} style={{ width: width || '100%', height: height || '100%' }} className="absolute inset-0 block" />
    </span>
  )
}

/** Every step at once: which are showing, which plays now, which play another cell, and which are taken out. */
export function PatternStrip() {
  const steps = useSlicer((s) => s.steps)
  const selected = useSlicer((s) => s.selected)
  const page = useSlicer((s) => s.page)
  const follow = useSlicer((s) => s.follow)
  const live = useLiveStep()
  const first = page * PAGE + 1
  return (
    <div className="flex h-6.5 shrink-0 items-center gap-3" style={{ paddingInline: ARROW + PAD_GAP }}>
      <span className="w-21 font-mono text-small whitespace-nowrap text-text3 tabular">
        {first}–{Math.min(steps.length, first + PAGE - 1)} of {steps.length}
      </span>
      <div className="flex h-2.5 min-w-0 flex-1 gap-0.5">
        {steps.map((step, i) => (
          <button
            key={i}
            type="button"
            // The pads and the arrow keys reach every step; 64 more stops would only be in the way.
            tabIndex={-1}
            aria-label={`Step ${i + 1}`}
            onClick={() => selectStep(i)}
            className={cx(
              'relative min-w-0 flex-1 rounded-xs',
              i === selected
                ? 'bg-accent'
                : step.skip
                  ? 'ring-1 ring-line3 ring-inset'
                  : Math.floor(i / PAGE) === page
                    ? 'bg-text4'
                    : 'bg-raised2 hover:bg-line3',
              i === live && 'outline-2 outline-offset-1 outline-text'
            )}
          >
            {step.cell !== i && <span className="absolute inset-x-0 -top-1 h-0.5 rounded-xs bg-text3" />}
          </button>
        ))}
      </div>
      {steps.length > PAGE && (
        <Chip on={follow} title="Show the pads of the step that's playing" onClick={() => useSlicer.setState({ follow: !follow })}>
          Follow
        </Chip>
      )}
    </div>
  )
}
