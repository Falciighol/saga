import { ChevronDown, FileAudio, Mic } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { dragSample, sampleMenu } from '../lib/actions'
import { fmtCount, soundSummary } from '../lib/format'
import type { Aspect, SampleRow, SimilarItem } from '../lib/types'
import { useLibrary } from '../store/library'
import { usePlayer } from '../store/player'
import { usePrefs } from '../store/prefs'
import { useSimilar } from '../store/similar'
import { useSoundMap } from '../store/soundmap'
import { CopiesMark } from './CopiesMark'
import { openContextMenu, openMenuBelow } from './Menu'
import { Bar, Button, cx, floating, GripIcon, IconButton, Loading, PlayButton, SectionLabel, Segmented, SimilarIcon } from './ui'
import { MiniWave } from './Waveforms'

/** Room for a waveform inside the panel's padding. */
const WAVE_WIDTH = 288

function where(row: SampleRow): string {
  const segs = row.dir.split('/').filter(Boolean)
  return segs.length > 1 ? `${segs[0]}  ›  ${segs[segs.length - 1]}` : row.pack
}

function Target() {
  const target = useSimilar((s) => s.target)
  const status = usePlayer((s) => (target?.kind === 'sample' && s.id === target.row.id ? s.status : 'idle'))
  if (!target) {
    return (
      <p className="m-0 text-body leading-snug text-text3">
        Click a sound on the map, choose Find similar on any sample, or hum, beatbox or play something into the mic.
      </p>
    )
  }
  if (target.kind !== 'sample') {
    const recording = target.kind === 'recording'
    return (
      <div className="flex items-center gap-2.5">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-raised2 text-text2">
          {recording ? <Mic size={15} /> : <FileAudio size={15} />}
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-body font-semibold">{recording ? 'Your recording' : target.name}</span>
          <span className="truncate text-small text-text3">{recording ? 'From the microphone' : (target.what ?? 'Dropped file')}</span>
        </div>
      </div>
    )
  }
  const row = target.row
  const playing = status === 'playing' || status === 'loading'
  return (
    <div
      className="flex flex-col gap-2.5"
      draggable={row.online}
      onDragStart={(e) => {
        e.preventDefault()
        dragSample(row)
      }}
      onContextMenu={(e) => openContextMenu(e, sampleMenu(row, -1))}
    >
      <div className="flex items-center gap-2.5">
        <PlayButton transport playing={playing} name={row.name} onClick={() => usePlayer.getState().toggle(row)} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-body font-semibold" title={row.name}>
            {row.name}
          </span>
          <span className="truncate text-small text-text3">{where(row)}</span>
        </div>
        <span title="Drag into your DAW" className="grid h-8 w-6 shrink-0 cursor-grab place-items-center">
          <GripIcon className="fill-text4" />
        </span>
      </div>
      <div className="flex flex-col gap-1.5">
        <MiniWave peaks={row.peaks} width={WAVE_WIDTH} height={26} sampleId={row.id} emphasized />
        <span className="truncate font-mono text-micro text-text3">{soundSummary(row)}</span>
      </div>
    </div>
  )
}

/**
 * The sound under the pointer on the map. It sits over the foot of the list rather than
 * beside the pointer, so it never covers the sounds around the one being looked at.
 */
function Hovered() {
  const hovered = useSoundMap((s) => s.hovered)
  if (!hovered) return null
  const { row, color } = hovered
  return (
    <div className={cx(floating, 'pointer-events-none absolute inset-x-2 bottom-2 z-10 flex flex-col gap-2 p-3')}>
      <div className="flex flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5 text-body font-semibold">
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: color }} />
          <span className="truncate">
            {row.name}
            <span className="font-normal text-text4">.{row.ext}</span>
          </span>
        </span>
        <span className="truncate text-small text-text3">{where(row)}</span>
      </div>
      <MiniWave peaks={row.peaks} width={WAVE_WIDTH - 10} height={26} sampleId={row.id} emphasized />
      <span className="truncate font-mono text-micro text-text3">{soundSummary(row)}</span>
    </div>
  )
}

function Result({ item, index, active }: { item: SimilarItem; index: number; active: boolean }) {
  const row = item.row
  const status = usePlayer((s) => (s.id === row.id ? s.status : 'idle'))
  const playing = status === 'playing' || status === 'loading'
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [active])
  return (
    <div
      ref={ref}
      role="option"
      aria-selected={active}
      draggable={row.online}
      onDragStart={(e) => {
        e.preventDefault()
        useSimilar.getState().select(index, { play: false })
        dragSample(row)
      }}
      onContextMenu={(e) => {
        useSimilar.getState().select(index, { play: false })
        openContextMenu(e, sampleMenu(row, -1))
      }}
      onClick={() => useSimilar.getState().select(index, { play: true })}
      className={cx(
        'group flex h-12 items-center gap-2 pr-3 pl-2.5',
        active ? 'bg-accent-soft ring-1 ring-accent/50 ring-inset' : 'hover:bg-raised',
        !row.online && 'opacity-45'
      )}
    >
      <PlayButton
        size="sm"
        playing={playing}
        name={row.name}
        onClick={(e) => {
          e.stopPropagation()
          useSimilar.getState().select(index, { play: false })
          usePlayer.getState().toggle(row)
        }}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-body" title={row.name}>
          {row.name}
        </span>
        <span className="flex min-w-0 items-center gap-2 text-small text-text3">
          <span className="truncate">{where(row)}</span>
          <CopiesMark row={row} short />
        </span>
      </div>
      <IconButton
        size="sm"
        label={`Find sounds similar to ${row.name}`}
        title="Find sounds like this one"
        onClick={(e) => {
          e.stopPropagation()
          useSimilar.getState().find(row)
        }}
        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
      >
        <SimilarIcon />
      </IconButton>
      <Bar value={item.score} className="w-11" />
      <span
        className="w-[30px] shrink-0 text-right font-mono text-small text-text2 tabular"
        title="Similarity: 1 is identical, 0 is as different as two random samples"
      >
        {item.score.toFixed(2)}
      </span>
    </div>
  )
}

function RecordButton() {
  const recording = useSimilar((s) => s.recording)
  if (recording) {
    return (
      <Button variant="soft" onClick={() => void useSimilar.getState().stopRecording()} title="Stop and search" className="min-w-0 flex-1">
        <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-[2px] bg-current" />
        Listening… {recording.seconds.toFixed(1)} s
        <Bar value={Math.sqrt(recording.level) * 1.8} className="w-10" />
      </Button>
    )
  }
  return (
    <Button
      onClick={() => void useSimilar.getState().startRecording()}
      title="Hum, beatbox or play a sound, then click again to find samples like it"
      className="min-w-0 flex-1"
    >
      <Mic strokeWidth={1.75} />
      <span className="truncate">Find by recording</span>
    </Button>
  )
}

function ScopeButton() {
  const sourceId = useSimilar((s) => s.sourceId)
  const sources = useLibrary((s) => s.sources)
  const current = sources.find((s) => s.id === sourceId)
  return (
    <Button
      aria-haspopup="menu"
      className="max-w-[132px]"
      onClick={(e) =>
        openMenuBelow(
          e.currentTarget,
          [
            { label: 'All sources', checked: sourceId == null, onSelect: () => useSimilar.getState().setScope(null) },
            'separator',
            ...sources.map((s) => ({ label: s.name, checked: s.id === sourceId, onSelect: () => useSimilar.getState().setScope(s.id) }))
          ],
          'right'
        )
      }
    >
      <span className="truncate">{current?.name ?? 'All sources'}</span>
      <ChevronDown strokeWidth={2.25} className="text-text3" />
    </Button>
  )
}

/** Samples that sound like the selected one, a recording, or a dropped file. */
export function SimilarPanel() {
  const target = useSimilar((s) => s.target)
  const items = useSimilar((s) => s.items)
  const loading = useSimilar((s) => s.loading)
  const message = useSimilar((s) => s.message)
  const pending = useSimilar((s) => s.pending)
  const index = useSimilar((s) => s.index)
  const aspect = usePrefs((s) => s.similarAspect)

  return (
    <aside aria-label="Similar sounds" data-similar-drop="true" className="flex w-[320px] shrink-0 flex-col border-l border-line bg-chrome">
      <div className="flex flex-col gap-3 border-b border-line px-4 pt-4 pb-3">
        <SectionLabel>Similar to</SectionLabel>
        <Target />
        <Segmented<Aspect>
          label="Compare by"
          size="sm"
          value={aspect}
          onChange={(a) => useSimilar.getState().setAspect(a)}
          className="self-stretch [&>button]:flex-1"
          options={[
            { value: 'overall', label: 'Overall' },
            { value: 'timbre', label: 'Timbre', title: 'Tone color: dark or bright, clean or noisy' },
            { value: 'pitch', label: 'Pitch', title: 'Which notes, and how high' },
            { value: 'envelope', label: 'Envelope', title: 'Attack, length and decay' }
          ]}
        />
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <Hovered />
        {loading && items.length > 0 && (
          <div className="pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-center">
            <Loading variant="floating">Finding similar sounds…</Loading>
          </div>
        )}
        <div
          role="listbox"
          aria-label="Similar sounds"
          className={cx('min-h-0 flex-1 overflow-y-auto py-1.5', loading && items.length > 0 && 'opacity-60')}
        >
          {items.map((item, i) => (
            <Result key={item.row.id} item={item} index={i} active={i === index} />
          ))}
          {!items.length && target && loading && <Loading>Finding similar sounds…</Loading>}
          {!items.length && target && !loading && (
            <p className="m-0 px-6 py-10 text-center text-body text-text3">{message ?? 'Nothing sounds much like this yet.'}</p>
          )}
          {!target && (
            <div className="flex flex-col items-center gap-1 px-6 py-10 text-center text-body text-text3">
              <span>You can also drop any audio file here to find samples that sound like it.</span>
            </div>
          )}
          {items.length > 0 && pending > 0 && (
            <p className="m-0 px-4 pt-2 pb-3 text-small text-text3">
              Saga is still listening to {fmtCount(pending)} samples; results get better as it goes.
            </p>
          )}
        </div>
      </div>
      <div className="flex shrink-0 gap-2 border-t border-line px-4 py-3">
        <RecordButton />
        <ScopeButton />
      </div>
    </aside>
  )
}
