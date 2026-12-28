import { useVirtualizer } from '@tanstack/react-virtual'
import { ListEnd, Maximize2, Pin, Repeat } from 'lucide-react'
import { forwardRef, memo, useEffect, useMemo, useRef } from 'react'
import { dragSample, sampleMenu, setPlayNext, toggleLoop } from '../lib/actions'
import { bpmText, fmtCount, fmtLength, keyText } from '../lib/format'
import { keyFilterLabel } from '../lib/keys'
import { secondsPerBeat } from '../lib/midi'
import { isMac, isWindows, modKey } from '../lib/platform'
import { useRender, type RenderState } from '../lib/renders'
import { toastArea, toastFloor } from '../lib/toastPlace'
import type { SampleRow } from '../lib/types'
import { useBrowse } from '../store/browse'
import type { Kind } from '../lib/types'
import { useLibrary } from '../store/library'
import { useLoopOn, usePlayer } from '../store/player'
import { usePrefs } from '../store/prefs'
import { useEdit, useEdits } from '../store/project'
import { useRecord } from '../store/record'
import { useUi } from '../store/ui'
import { lengthLabel, tempoLabel } from './FilterPanel'
import { KEY_FIT_TONE, keyFitLabel, keyFitText, useKeyFit, type KeyFit } from './ListColumns'
import { openContextMenu } from './Menu'
import { FilterPill } from './FilterPill'
import { Clock, DragTile, PitchStepper, PLAY_NEXT_LABEL, useSeekOrDrag } from './PlayerControls'
import { KeyControl, SyncSwitch, TempoControl } from './ProjectControls'
import { MiniRoll, MiniWave } from './Waveforms'
import { MiniRecord } from './record/RecordPanel'
import { TakeList } from './record/Takes'
import { VolumeControl } from './VolumeControl'
import { WindowControls } from './WindowControls'
import { useElementWidth } from '../hooks/useElementSize'
import { Button, cx, EmptyState, FavoriteButton, IconButton, Kbd, Loading, PlayButton, ReverseIcon, SearchField, Segmented } from './ui'

const ROW_H = 56

/** One-shots, loops or MIDI files; pressing the active one shows all samples again. */
function KindSwitch() {
  const kind = useBrowse((s) => s.kind)
  const setKind = useBrowse((s) => s.setKind)
  return (
    <Segmented<'all' | Kind>
      label="Sample type"
      size="sm"
      value={kind}
      onChange={(k) => setKind(kind === k ? 'all' : k)}
      options={[
        { value: 'oneshot', label: 'Shots' },
        { value: 'loop', label: 'Loops' },
        { value: 'midi', label: 'MIDI' }
      ]}
    />
  )
}

function FilterChips() {
  const f = useBrowse((s) => s.filters)
  const setFilters = useBrowse((s) => s.setFilters)
  const total = useBrowse((s) => s.total)
  const chip = (key: string, label: string, clear: () => void, mono?: boolean) => (
    <FilterPill key={key} value={label} mono={mono} onRemove={clear} />
  )
  const chips = []
  const tempo = tempoLabel(f)
  if (tempo) chips.push(chip('bpm', tempo, () => setFilters({ bpmMin: null, bpmMax: null, halfDouble: false }), true))
  if (f.key) chips.push(chip('key', keyFilterLabel(f.key).replace(' + compatible', ' +'), () => setFilters({ key: null })))
  const length = lengthLabel(f)
  if (length) chips.push(chip('len', length, () => setFilters({ durMin: null, durMax: null }), true))
  for (const t of f.tags) chips.push(chip(`t-${t}`, t, () => setFilters({ tags: f.tags.filter((x) => x !== t) })))
  return (
    <div className="flex items-center gap-2">
      <KindSwitch />
      <div className="no-scrollbar flex min-w-0 gap-1 overflow-x-auto">{chips}</div>
      <div className="flex-1" />
      <span className="shrink-0 font-mono text-micro text-text3 tabular">{total == null ? '' : fmtCount(total)}</span>
    </div>
  )
}

const MiniRow = memo(function MiniRow({
  row,
  index,
  width,
  keyFit
}: {
  row: SampleRow
  index: number
  width: number
  keyFit: KeyFit | null
}) {
  const selected = useBrowse((s) => s.selected?.id === row.id)
  const status = usePlayer((s) => (s.id === row.id ? s.status : 'idle'))
  const playing = status === 'playing' || status === 'loading'
  const bpmFixed = usePrefs((s) => s.bpmFixed)
  const tempo = bpmText(row, bpmFixed)
  const meta = row.kind === 'oneshot' ? [fmtLength(row.duration), keyText(row)] : [tempo === '—' ? null : tempo, keyText(row)]
  const select = (play?: boolean) => useBrowse.getState().selectRow(row, index, play === undefined ? undefined : { play })
  return (
    <div
      draggable={row.online}
      onDragStart={(e) => {
        e.preventDefault()
        select(false)
        dragSample(row)
      }}
      onContextMenu={(e) => {
        select(false)
        openContextMenu(e, sampleMenu(row, index))
      }}
      onClick={() => select()}
      onDoubleClick={() => usePlayer.getState().play(row)}
      className={cx(
        'flex h-14 items-center gap-1.5 pr-2 pl-1.5',
        selected ? 'bg-accent-soft ring-1 ring-accent/50 ring-inset' : 'hover:bg-raised',
        !row.online && 'opacity-45'
      )}
    >
      <PlayButton
        playing={playing}
        name={row.name}
        onClick={(e) => {
          e.stopPropagation()
          select(false)
          usePlayer.getState().toggle(row)
        }}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-[5px]">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-body font-medium">{row.name}</span>
          <span className="shrink-0 font-mono text-micro text-text3">
            {meta.filter(Boolean).join(' · ')}
            {keyFit && (
              <span className={cx('ml-1.5', KEY_FIT_TONE[keyFit.fit])} title={keyFitText(keyFit)}>
                {keyFitLabel(keyFit)}
              </span>
            )}
          </span>
        </div>
        {row.kind === 'midi' ? (
          <MiniRoll row={row} width={Math.max(40, width)} height={16} emphasized={selected} />
        ) : (
          <MiniWave peaks={row.peaks} width={Math.max(40, width)} height={16} sampleId={row.id} emphasized={selected} />
        )}
      </div>
      <FavoriteButton
        on={row.favorite}
        name={row.name}
        size="sm"
        onClick={(e) => {
          e.stopPropagation()
          useBrowse.getState().toggleFavorite(row)
        }}
      />
    </div>
  )
})

function MiniList() {
  const total = useBrowse((s) => s.total)
  const error = useBrowse((s) => s.error)
  const queryKey = useBrowse((s) => s.queryKey)
  const version = useBrowse((s) => s.version)
  const pages = useBrowse((s) => s.pages)
  const selectedIndex = useBrowse((s) => s.selectedIndex)
  const ensureRange = useBrowse((s) => s.ensureRange)
  const rowAt = useBrowse((s) => s.rowAt)
  const parent = useRef<HTMLDivElement>(null)
  const [measure, width] = useElementWidth<HTMLDivElement>()
  const keyFitFor = useKeyFit()
  const virtualizer = useVirtualizer({
    count: total ?? 0,
    getScrollElement: () => parent.current,
    estimateSize: () => ROW_H,
    overscan: 10
  })
  const items = virtualizer.getVirtualItems()
  const first = items[0]?.index ?? 0
  const last = items[items.length - 1]?.index ?? 0
  useEffect(() => {
    if (total) ensureRange(first, last)
  }, [first, last, total, pages, version, queryKey, ensureRange])
  useEffect(() => {
    parent.current?.scrollTo({ top: 0 })
  }, [queryKey])
  useEffect(() => {
    if (selectedIndex >= 0) virtualizer.scrollToIndex(selectedIndex, { align: 'auto' })
  }, [selectedIndex, virtualizer])
  // Waveforms fill the row between the play button and the star.
  const waveWidth = width - 30 - 26 - 6 * 2 - 14
  return (
    <div ref={parent} className="mt-2 min-h-0 flex-1 overflow-y-auto border-t border-line" aria-label="Samples">
      <div ref={measure} className="w-full" />
      {total == null ? (
        error ? (
          <EmptyState title="Couldn't load your samples" action={<Button onClick={() => useBrowse.getState().refresh()}>Try again</Button>}>
            {error}
          </EmptyState>
        ) : (
          <Loading>Loading samples…</Loading>
        )
      ) : total === 0 ? (
        <p className="m-0 px-6 py-10 text-center text-body text-text3">Nothing matches. Try fewer words.</p>
      ) : (
        <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
          {items.map((vi) => {
            const row = rowAt(vi.index)
            return (
              <div key={vi.key} className="absolute top-0 left-0 w-full" style={{ height: ROW_H, transform: `translateY(${vi.start}px)` }}>
                {row ? (
                  <MiniRow row={row} index={vi.index} width={waveWidth} keyFit={keyFitFor ? keyFitFor(row) : null} />
                ) : (
                  <div className="mx-11 mt-5 h-2.5 w-48 rounded bg-raised" />
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** The selected sample's waveform; click to play from a position, or drag it into your DAW (as in the full window). */
function PreviewWave({ row, reverse, state, beat }: { row: SampleRow; reverse: boolean; state: RenderState; beat: number | null }) {
  const [box, width] = useElementWidth<HTMLDivElement>()
  const midi = row.kind === 'midi'
  // A MIDI file's positions count at its own tempo, over whole bars.
  const timed = useMemo(() => (midi ? { ...row, duration: secondsPerBeat(row) * (row.beats ?? 0) } : row), [row, midi])
  const duration = timed.duration ?? 0
  const grab = useSeekOrDrag(
    timed,
    state,
    (clientX) => {
      const r = box.current!.getBoundingClientRect()
      const f = Math.max(0, Math.min(1, (clientX - r.left) / r.width))
      return (reverse ? 1 - f : f) * duration
    },
    { reverse, beat }
  )
  return (
    <div
      ref={box}
      className={cx('relative h-[52px] rounded-sm', grab.canDrag && 'cursor-grab active:cursor-grabbing', !row.online && 'opacity-50')}
      role="slider"
      tabIndex={0}
      aria-label={`Waveform of ${row.name}. Click or use the arrow keys to play from a position${grab.canDrag ? ', or drag it into your DAW' : ''}.`}
      title={
        !row.online
          ? "This sample's drive isn't connected"
          : grab.canDrag
            ? state.kind === 'rendering'
              ? 'Rendering…'
              : 'Click to play from here, or drag into your DAW'
            : undefined
      }
      aria-valuemin={0}
      aria-valuemax={Math.round(duration * 100) / 100}
      {...grab.aria}
      {...grab.handlers}
      onMouseLeave={grab.cancel}
    >
      {width > 0 &&
        (midi ? (
          <MiniRoll row={row} width={width} height={52} emphasized />
        ) : (
          <MiniWave peaks={row.peaks} width={width} height={52} sampleId={row.id} emphasized />
        ))}
    </div>
  )
}

function MiniPreview() {
  const row = useBrowse((s) => s.selected)
  const status = usePlayer((s) => (row && s.id === row.id ? s.status : 'idle'))
  const loopOn = useLoopOn(row)
  const playNext = usePrefs((s) => s.playNext)
  const edit = useEdit(row?.id)
  const update = useEdits((s) => s.update)
  const { state, processing, retry } = useRender(row)
  if (!row || !processing) {
    return (
      <section
        ref={toastFloor}
        aria-label="Preview"
        className="flex h-[150px] shrink-0 items-center justify-center border-t border-line bg-panel"
      >
        <EmptyState title="Select a sample" className="py-0">
          <Kbd>↑</Kbd> <Kbd>↓</Kbd> to browse · <Kbd>Space</Kbd> to play
        </EmptyState>
      </section>
    )
  }
  const playing = status === 'playing' || status === 'loading'
  return (
    <section ref={toastFloor} aria-label="Preview" className="flex shrink-0 flex-col gap-2.5 border-t border-line bg-panel p-3.5">
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-body font-semibold" title={row.name}>
          {row.name}
        </span>
        <Clock row={row} />
      </div>
      <PreviewWave row={row} reverse={edit.reverse} state={state} beat={processing.params.beat} />
      <div className="flex items-center gap-1.5">
        <PlayButton transport playing={playing} onClick={() => usePlayer.getState().toggle(row)} />
        <IconButton label="Loop (L)" active={loopOn} aria-pressed={loopOn} onClick={() => toggleLoop(row)}>
          <Repeat strokeWidth={1.75} />
        </IconButton>
        <IconButton label={PLAY_NEXT_LABEL} active={playNext} aria-pressed={playNext} onClick={() => setPlayNext(!playNext)}>
          <ListEnd strokeWidth={1.75} />
        </IconButton>
        {row.kind !== 'midi' && (
          <IconButton
            label="Reverse (⇧R)"
            active={edit.reverse}
            aria-pressed={edit.reverse}
            onClick={() => update(row.id, { reverse: !edit.reverse })}
          >
            <ReverseIcon />
          </IconButton>
        )}
        <PitchStepper row={row} processing={processing} compact />
        <div className="flex-1" />
        <DragTile row={row} state={state} processing={processing} onRetry={retry} size="sm" />
      </div>
    </section>
  )
}

/** Search, the project controls and the sample list. */
const MiniBrowse = forwardRef<HTMLInputElement>(function MiniBrowse(_, searchRef) {
  const text = useBrowse((s) => s.text)
  const setText = useBrowse((s) => s.setText)
  return (
    <>
      <div className="flex shrink-0 flex-col gap-2.5 px-3 pt-3">
        <SearchField
          ref={searchRef}
          label="Search samples"
          placeholder="Search samples"
          value={text}
          onChange={setText}
          shortcut={`${modKey}K`}
        />
        <div className="flex items-center gap-1">
          <TempoControl compact />
          <KeyControl compact />
          <SyncSwitch compact />
        </div>
        <FilterChips />
      </div>
      <MiniList />
    </>
  )
})

/** A narrow window that can stay on top next to your DAW: search, list and preview. */
export const MiniPlayer = forwardRef<HTMLInputElement>(function MiniPlayer(_, searchRef) {
  const onTop = usePrefs((s) => s.miniOnTop)
  const hasSources = useLibrary((s) => s.sources.length > 0)
  const recordOpen = useRecord((s) => s.miniOpen)
  const miniTakes = useRecord((s) => s.miniTakes)
  const phase = useRecord((s) => s.phase)
  const { setMini, setOnTop } = useUi.getState()
  return (
    <div ref={toastArea} className="flex h-full flex-col bg-bg text-text">
      <header
        data-tauri-drag-region
        className={cx('flex h-12 shrink-0 items-center gap-1.5 border-b border-line bg-chrome', isWindows ? 'pr-0' : 'pr-2.5')}
        style={{ paddingLeft: isMac ? 84 : 12 }}
      >
        <div data-tauri-drag-region className="h-full flex-1" />
        <VolumeControl compact />
        <IconButton
          label={recordOpen ? 'Hide recording' : 'Record (R)'}
          size="sm"
          active={recordOpen}
          aria-pressed={recordOpen}
          onClick={() => useRecord.getState().setMiniOpen(!recordOpen)}
        >
          <span
            aria-hidden="true"
            className={cx(
              'grid h-[15px] w-[15px] place-items-center rounded-full border-[1.5px]',
              phase === 'idle' || phase === 'opening' ? 'border-current' : 'border-rec'
            )}
          >
            <span
              className={cx(
                'block h-[7px] w-[7px] rounded-full',
                phase === 'armed' ? 'border border-rec' : 'bg-rec',
                phase !== 'idle' && phase !== 'opening' && 'animate-rec-blink'
              )}
            />
          </span>
        </IconButton>
        <Button
          variant="subtle"
          size="sm"
          aria-pressed={onTop}
          title={onTop ? 'Staying on top of other windows' : 'Keep this window on top of other apps'}
          onClick={() => setOnTop(!onTop)}
        >
          <Pin strokeWidth={1.75} />
          On top
        </Button>
        <IconButton label="Back to the full window" size="sm" onClick={() => setMini(false)}>
          <Maximize2 strokeWidth={1.75} />
        </IconButton>
        {isWindows && <div className="w-1.5 shrink-0" />}
        <WindowControls />
      </header>
      {recordOpen && <MiniRecord />}
      {hasSources || recordOpen ? (
        <>
          {miniTakes && recordOpen ? (
            <TakeList compact className="border-b border-line" />
          ) : hasSources ? (
            <MiniBrowse ref={searchRef} />
          ) : (
            <div className="flex-1" />
          )}
          <MiniPreview />
        </>
      ) : (
        <div className="grid flex-1 place-items-center">
          <EmptyState title="No samples yet" action={<Button onClick={() => setMini(false)}>Open the full window</Button>}>
            Add your sample folders in the full window first.
          </EmptyState>
        </div>
      )}
    </div>
  )
})
