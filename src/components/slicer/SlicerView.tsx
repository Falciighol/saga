import { ChevronDown, ChevronLeft, ChevronRight, Maximize2, Minus, Play, Plus, Redo2, SquareSplitHorizontal, Undo2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useElementWidth } from '../../hooks/useElementSize'
import { CELL_COUNTS, findHits, playedPart, STEP_NOTES, stepStarts } from '../../lib/cells'
import { barsCount, bpmText, fmtBpm, fmtClock, hasTempo, keyText } from '../../lib/format'
import { modKey } from '../../lib/platform'
import { toastArea, toastFloor } from '../../lib/toastPlace'
import type { SampleRow } from '../../lib/types'
import { useBrowse } from '../../store/browse'
import { useEdit, useProject } from '../../store/project'
import {
  cutEqually,
  offerEqualCut,
  setCutBy,
  setOwnBpm,
  setStretchMode,
  setTempoFrom,
  showAll,
  slicedSound,
  undoSlice,
  useSlicer,
  useTiming,
  zoomView,
  type SlicedSound
} from '../../store/slicer'
import { togglePattern, usePatternPlay, whyNoPlay } from '../../store/slicerPlay'
import { useUi } from '../../store/ui'
import { openMenuBelow } from '../Menu'
import { BpmField } from '../ProjectControls'
import { Button, Divider, EmptyState, IconButton, Kbd, MetronomeIcon, Pill, Segmented } from '../ui'
import { ViewToggle } from '../ViewToggle'
import { CellRuler, CellWave } from './CellWave'
import { autoText, stepLengthMenu } from './menus'
import { Pads, PatternStrip } from './Pads'
import { useOverview } from './peaks'
import { useLiveStep, usePlayhead, type Heard } from './playhead'
import { RenderButtons, TakeButton, TakeTimer } from './SlicerTakes'
import { StepPanel } from './StepPanel'
import { Threads } from './Threads'

/** Cuts a sample into cells and plays them as a pattern of steps, each with its own part of a cell and its own grains. */
export function SlicerView() {
  const row = useSlicer((s) => s.row)
  return (
    <main ref={toastArea} className="@container flex min-w-0 flex-1 flex-col">
      {row ? <Slicer row={row} /> : <NothingToSlice />}
    </main>
  )
}

function NothingToSlice() {
  const midi = useBrowse((s) => s.selected?.kind === 'midi')
  return (
    <>
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line pr-4 pl-6">
        <h1 className="m-0 flex-1 text-title font-semibold">Slicer</h1>
        <ViewToggle />
      </div>
      <EmptyState
        icon={<SquareSplitHorizontal strokeWidth={1.5} />}
        title={midi ? "A MIDI file can't be sliced" : 'Select a sample to slice'}
        action={<Button onClick={() => useUi.getState().setView('list')}>Show the list</Button>}
        className="m-auto"
      >
        {midi ? 'It has notes, but no sound to cut. ' : null}
        Pick a loop or a one-shot in the list, then press <Kbd>C</Kbd>.
      </EmptyState>
    </>
  )
}

function Slicer({ row }: { row: SampleRow }) {
  const project = useProject()
  const edit = useEdit(row.id)
  const tempoFrom = useSlicer((s) => s.tempoFrom)
  const ownBpm = useSlicer((s) => s.ownBpm)
  const sound = useMemo(() => slicedSound(row, project, edit, { tempoFrom, ownBpm }), [row, project, edit, tempoFrom, ownBpm])
  const { peaks: overview, error } = useOverview(sound)
  const hits = useMemo(() => {
    const [left, right] = overview?.channels ?? []
    if (!left) return []
    return findHits(right ? left.map((v, i) => Math.max(v, right[i])) : left, sound.length)
  }, [overview, sound.length])
  const [column, width] = useElementWidth<HTMLDivElement>()
  useEffect(offerEqualCut, [row.id])

  return (
    <>
      <SlicerBar sound={sound} />
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-8 pt-2.5 pb-3">
        {/* The waveform, threads, pads and step share out the height, each down to the least it can be used at. */}
        <div ref={column} className="flex min-h-full flex-col" style={{ height: '100%' }}>
          <div className="relative shrink-0">
            <CellRuler sound={sound} width={width} />
            <Zoom />
          </div>
          <CellWave sound={sound} overview={overview} hits={hits} error={error} />
          <Threads sound={sound} width={width} />
          <Pads sound={sound} overview={overview} />
          <PatternStrip />
          <StepPanel sound={sound} overview={overview} hits={hits} />
        </div>
      </div>
      <SlicerFoot sound={sound} />
    </>
  )
}

function SlicerBar({ sound }: { sound: SlicedSound }) {
  const { row, mode, beat } = sound
  const midi = useBrowse((s) => s.selected?.kind === 'midi')
  const count = useSlicer((s) => s.steps.length)
  const cut = useSlicer((s) => s.cut)
  const canUndo = useSlicer((s) => s.undo.length > 0)
  const canRedo = useSlicer((s) => s.redo.length > 0)
  // The file's own tempo, marked when its beats are counted at half or double time, the way the preview does it.
  const counted = beat && 60 / beat
  const times = counted && row.bpm ? counted / row.bpm : 1
  const [mark, half] = times < 0.75 ? [' ½×', 'half'] : times > 1.5 ? [' 2×', 'double'] : ['', null]
  const bars = barsCount(row.duration, counted)
  const facts = [
    hasTempo(row) && `${bpmText(row)}${mark} BPM`,
    keyText(row),
    hasTempo(row) && bars && `${bars} ${bars === 1 ? 'bar' : 'bars'}`
  ]
  // The pattern stays while the sample changes. It doesn't play the new one by itself, the way the list does.
  const move = (by: 1 | -1) => useBrowse.getState().move(by, { play: false })

  return (
    <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-line pr-4 pl-6">
      <div className="flex shrink-0">
        <IconButton label="Previous sample, same pattern (↑)" size="sm" onClick={() => move(-1)}>
          <ChevronLeft />
        </IconButton>
        <IconButton label="Next sample, same pattern (↓)" size="sm" onClick={() => move(1)}>
          <ChevronRight />
        </IconButton>
      </div>
      <h1 className="m-0 min-w-20 truncate text-title font-semibold">
        {row.name}
        <span className="font-normal text-text4">.{row.ext}</span>
      </h1>
      <span
        title={half ? `Counted at ${half} time (${fmtBpm(counted)} BPM)` : undefined}
        className="font-mono text-small whitespace-nowrap text-text3 tabular @max-[1180px]:hidden"
      >
        {facts.filter(Boolean).join(' · ')}
      </span>
      {!row.online && <Pill>Drive offline</Pill>}
      {midi && <Pill>MIDI files can't be sliced</Pill>}
      <span className="flex-1" />
      <span className="text-text2 @max-[1180px]:hidden">Cells</span>
      <Button
        aria-haspopup="menu"
        title="How many cells to cut the sample into"
        onClick={(e) =>
          openMenuBelow(
            e.currentTarget,
            CELL_COUNTS.map((n) => ({
              label: `${n} equal cells`,
              radio: true,
              checked: cut === 'equal' && count === n,
              onSelect: () => cutEqually(n)
            }))
          )
        }
      >
        <span className="font-mono tabular">{count}</span>
        <ChevronDown />
      </Button>
      <Segmented
        label="How the cells are cut"
        value={cut}
        onChange={setCutBy}
        options={[
          { value: 'equal', label: 'Equal', title: 'Equal parts' },
          { value: 'manual', label: 'Manual', title: 'Where you put the lines. Moving one switches to this' }
        ]}
      />
      <Divider />
      <span className="text-text2 @max-[1180px]:hidden">Step</span>
      <StepLength sound={sound} />
      <Segmented
        label="Time"
        value={mode}
        onChange={setStretchMode}
        options={[
          { value: 'stretch', label: 'Stretch', title: 'Change tempo and pitch independently' },
          { value: 'repitch', label: 'Repitch', title: 'Speed and pitch move together, like tape' }
        ]}
      />
      <Divider />
      <div className="flex shrink-0">
        <IconButton label={`Undo (${modKey}Z)`} size="sm" disabled={!canUndo} onClick={() => undoSlice()}>
          <Undo2 />
        </IconButton>
        <IconButton label={`Redo (⇧${modKey}Z)`} size="sm" disabled={!canRedo} onClick={() => undoSlice(true)}>
          <Redo2 />
        </IconButton>
      </div>
      <ViewToggle />
    </div>
  )
}

/** How long each step lasts, which is its own thing: moving a cell's lines changes what plays, not for how long. */
function StepLength({ sound }: { sound: SlicedSound }) {
  const stepBeats = useSlicer((s) => s.stepBeats)
  const byCell = useSlicer((s) => s.byCell)
  const parts = useSlicer((s) => s.parts)
  const note = STEP_NOTES.find(([, beats]) => beats === stepBeats)?.[0]
  return (
    <Button
      aria-haspopup="menu"
      title={
        byCell && !note
          ? 'How long each step lasts. Now moving a line changes it'
          : 'How long each step lasts, wherever you move the lines of its cell'
      }
      onClick={(e) => openMenuBelow(e.currentTarget, stepLengthMenu(sound))}
    >
      {note ?? (byCell ? 'As long as its cell' : 'Auto')}
      {!note && !byCell && <span className="font-mono text-small text-text3 tabular">{autoText(parts, sound)}</span>}
      <ChevronDown />
    </Button>
  )
}

/** Whose tempo the pattern plays at. Typing one gives the pattern its own. */
function PatternTempo({ sound: { row, tempo, tempoFrom } }: { sound: SlicedSound }) {
  const own = hasTempo(row)
  return (
    <>
      <span className="text-text2 @max-[1180px]:hidden">Tempo</span>
      <Segmented
        label="Whose tempo the pattern plays at"
        value={tempoFrom}
        onChange={setTempoFrom}
        options={[
          { value: 'project', label: 'Project', title: "The project's tempo, in the title bar" },
          {
            value: 'sample',
            label: 'Sample',
            title: own ? `The sample's own tempo, ${bpmText(row)} BPM` : 'This sample has no tempo of its own',
            disabled: !own
          },
          { value: 'custom', label: 'Custom', title: 'A tempo for this pattern alone' }
        ]}
      />
      <BpmField
        label="Pattern tempo in BPM"
        title={tempoFrom === 'custom' ? undefined : 'Type a tempo to give the pattern its own'}
        bpm={tempo}
        onChange={setOwnBpm}
      />
    </>
  )
}

/** The waveform's zoom, at the end of its ruler. */
function Zoom() {
  const whole = useSlicer((s) => s.view[1] - s.view[0] >= 1)
  const zoom = (factor: number) => {
    // Towards the cell being worked on, not the middle of nowhere.
    const s = useSlicer.getState()
    const { start, end } = playedPart(s.lines, s.steps[s.selected])
    zoomView(factor, (start + end) / 2)
  }
  return (
    <div className="absolute -top-1 right-0 flex">
      <IconButton label="Zoom out" size="xs" disabled={whole} onClick={() => zoom(1 / 0.6)}>
        <Minus />
      </IconButton>
      <IconButton label="Show the whole sample" size="xs" disabled={whole} onClick={showAll}>
        <Maximize2 />
      </IconButton>
      <IconButton label={`Zoom in (${modKey} and the mouse wheel)`} size="xs" onClick={() => zoom(0.6)}>
        <Plus />
      </IconButton>
    </div>
  )
}

/** Plays the pattern and says where it is, and makes samples of it at the other end. */
function SlicerFoot({ sound }: { sound: SlicedSound }) {
  const lines = useSlicer((s) => s.lines)
  const steps = useSlicer((s) => s.steps)
  const timing = useTiming(sound)
  const click = useProject((s) => s.click)
  const playing = usePatternPlay((s) => s.status !== 'idle' && !s.once)
  const live = useLiveStep()
  const why = whyNoPlay({ row: sound.row, steps })
  const starts = useMemo(() => stepStarts({ lines, steps }, timing), [lines, steps, timing])
  const clock = useRef<HTMLSpanElement>(null)
  const draw = useCallback(
    (heard: Heard | null) => {
      if (!clock.current) return
      const { once } = usePatternPlay.getState()
      const at = heard && !once ? starts[heard.step] + heard.at * (starts[heard.step + 1] - starts[heard.step]) : 0
      clock.current.textContent = fmtClock(at)
    },
    [starts]
  )
  usePlayhead(sound, draw)
  const recording = usePatternPlay((s) => s.take !== 'idle')
  const left = steps.filter((s) => !s.skip).length
  return (
    <footer ref={toastFloor} className="flex h-13 shrink-0 items-center gap-2.5 border-t border-line bg-chrome px-8">
      <Button
        variant="primary"
        onClick={togglePattern}
        disabled={!playing && why != null}
        title={(!playing && why) || 'Play or stop the pattern (Space)'}
        className="min-w-[84px]"
      >
        {playing ? (
          <span aria-hidden="true" className="h-2.5 w-2.5 rounded-[2px] bg-current" />
        ) : (
          <Play fill="currentColor" strokeWidth={0} />
        )}
        {playing ? 'Stop' : 'Play'}
      </Button>
      <TakeButton why={why} />
      <IconButton label="Metronome click" active={click} aria-pressed={click} onClick={() => useProject.getState().set({ click: !click })}>
        <MetronomeIcon />
      </IconButton>
      <Divider />
      <PatternTempo sound={sound} />
      <Divider />
      <span className="min-w-0 flex-1 truncate text-small whitespace-nowrap text-text3">
        {recording ? (
          <TakeTimer />
        ) : left ? (
          <>
            <span className="font-mono tabular">
              <span ref={clock} className="text-text">
                {fmtClock(0)}
              </span>{' '}
              / {fmtClock(starts[steps.length])}
            </span>
            <span className="ml-3 @max-[1180px]:hidden">
              {playing && live >= 0
                ? `Step ${live + 1} of ${steps.length}`
                : left === steps.length
                  ? `${left} steps`
                  : `${left} of ${steps.length} steps`}
            </span>
          </>
        ) : (
          'Every step is taken out. Press ⌫ to put this one back.'
        )}
      </span>
      <RenderButtons why={why} seconds={starts[steps.length]} />
    </footer>
  )
}
