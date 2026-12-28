import { useVirtualizer } from '@tanstack/react-virtual'
import { Check } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { count, dragPicked, dragSample, pickedMenu, sampleMenu } from '../lib/actions'
import { hasMod } from '../lib/platform'
import { columnLayout, NAME_MIN, type ColumnDef } from '../lib/listColumns'
import type { SampleRow } from '../lib/types'
import { activeFilterCount, targetIds, useBrowse } from '../store/browse'
import { usePlayer } from '../store/player'
import { usePrefs } from '../store/prefs'
import { CopiesMark } from './CopiesMark'
import { openContextMenu } from './Menu'
import { Button, card, cx, EmptyState, FavoriteButton, GripIcon, Loading, PlayButton } from './ui'
import { ColumnCell, ListHeader, useKeyFit, useVisibleColumns, type CellContext, type KeyFit } from './ListColumns'

const ROW_H = 44
/** The sticky header's height (h-8) plus the gap under it, which is where the first row starts. */
const LIST_TOP = 32 + 4
/** The sideways scrollbar's height (`::-webkit-scrollbar` in index.css). */
const SCROLLBAR = 10
/** What the selection bar covers at the foot of the list, and a little air above it. */
const BAR_ROOM = 50

const SampleRowView = memo(function SampleRowView({
  row,
  index,
  keyFit,
  columns
}: {
  row: SampleRow
  index: number
  keyFit: KeyFit | null
  columns: ColumnDef[]
}) {
  const selected = useBrowse((s) => s.selected?.id === row.id)
  const picked = useBrowse((s) => s.picked.has(row.id))
  // Once anything is picked the tint means "picked", so the row you're hearing keeps only its ring.
  const tinted = useBrowse((s) => (s.picked.size > 0 ? s.picked.has(row.id) : s.selected?.id === row.id))
  const bpmFixed = usePrefs((s) => s.bpmFixed)
  const status = usePlayer((s) => (s.id === row.id ? s.status : 'idle'))
  const playing = status === 'playing' || status === 'loading'
  const segments = row.dir.split('/').filter(Boolean)
  const where = segments.length > 1 ? `${segments[0]}  ›  ${segments[segments.length - 1]}` : row.pack
  // The waveform column says when a file can't be read. Without it, the name's second line says so instead.
  const unreadable = row.status === 2 && !columns.some((c) => c.id === 'waveform')

  const select = (play?: boolean) => useBrowse.getState().selectRow(row, index, play === undefined ? undefined : { play })
  // Acting on a row that's among the picked ones acts on all of them.
  const inPicked = () => useBrowse.getState().picked.has(row.id)
  const ctx: CellContext = { selected, keyFit, bpmFixed }

  return (
    <div
      draggable={row.online}
      onDragStart={(e) => {
        e.preventDefault()
        if (inPicked()) {
          void dragPicked()
          return
        }
        select(false)
        dragSample(row)
      }}
      onContextMenu={(e) => {
        // One pick gets the full menu of a single sample; it's the same one.
        if (inPicked() && targetIds().length > 1) {
          openContextMenu(e, pickedMenu())
          return
        }
        select(false)
        openContextMenu(e, sampleMenu(row, index))
      }}
      aria-selected={tinted}
      className={cx(
        'group relative flex h-11 items-center gap-1 px-4',
        tinted ? 'bg-accent-soft' : 'hover:bg-raised',
        selected && 'ring-1 ring-accent/50 ring-inset',
        !row.online && 'opacity-45'
      )}
      title={row.online ? undefined : "This sample's drive isn't connected"}
    >
      {picked && (
        <Check size={12} strokeWidth={3} role="img" aria-label="Picked" className="absolute inset-y-0 left-0.5 my-auto text-accent-ink" />
      )}
      <PlayButton
        playing={playing}
        name={row.name}
        onClick={() => {
          select(false)
          usePlayer.getState().toggle(row)
        }}
      />
      <FavoriteButton
        on={row.favorite}
        name={row.name}
        onClick={() => useBrowse.getState().toggleFavorite(row)}
        className={cx(!row.favorite && !selected && 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100')}
      />
      <button
        type="button"
        onClick={(e) => {
          const browse = useBrowse.getState()
          if (e.shiftKey) void browse.pickRange(index, hasMod(e))
          else if (hasMod(e)) browse.togglePick(row, index)
          else {
            // A plain click starts over, except on a picked sample, which it only plays.
            if (!inPicked()) browse.clearPicked()
            select()
          }
        }}
        onDoubleClick={(e) => !e.shiftKey && !hasMod(e) && usePlayer.getState().play(row)}
        className="flex h-11 min-w-0 flex-1 items-center gap-4 pl-1 text-left"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5" style={{ minWidth: NAME_MIN }}>
          <span className="truncate text-body font-medium text-text">
            {row.name}
            <span className="font-normal text-text4">.{row.ext}</span>
          </span>
          <span className="flex min-w-0 items-center gap-2 text-small text-text3">
            <span className="truncate">{unreadable ? `Can't read this file · ${where}` : where}</span>
            <CopiesMark row={row} />
          </span>
        </span>
        {columns.map((c) => (
          <ColumnCell key={c.id} column={c} row={row} ctx={ctx} />
        ))}
      </button>
      <span
        aria-hidden="true"
        title="Drag into your DAW"
        className="grid h-8 w-7 shrink-0 cursor-grab place-items-center rounded-md text-text4 opacity-0 group-hover:opacity-100"
      >
        <GripIcon />
      </span>
    </div>
  )
})

function NoSamples() {
  const view = useBrowse((s) => s.view)
  const text = useBrowse((s) => s.text)
  const filters = useBrowse((s) => s.filters)
  const categories = useBrowse((s) => s.categories)
  const kind = useBrowse((s) => s.kind)
  const clearAll = useBrowse((s) => s.clearAll)
  const setText = useBrowse((s) => s.setText)
  // "All" leaves MIDI files to their own tab; when they're all there is here, say so rather than "nothing".
  const midi = useBrowse((s) => (s.kind === 'all' ? (s.facets?.midi ?? 0) : 0))
  const narrowed = text.trim() !== '' || activeFilterCount(filters) > 0 || categories.length > 0 || kind !== 'all'

  if (midi > 0) {
    const files = count(midi, 'MIDI file')
    return (
      <EmptyState
        title={view.type === 'folder' && !narrowed ? `This folder has ${files}` : `${files} ${midi === 1 ? 'matches' : 'match'}`}
        action={<Button onClick={() => useBrowse.getState().setKind('midi')}>Show MIDI files</Button>}
      >
        MIDI files have a tab of their own, so they stay out of your samples.
      </EmptyState>
    )
  }

  let title = 'Nothing matches'
  let body = 'Try fewer words, or clear the filters to widen the search.'
  if (!narrowed) {
    switch (view.type) {
      case 'favorites':
        title = 'No favorites yet'
        body = 'Press F or click the star on any sample to keep it here.'
        break
      case 'collection':
        title = 'This collection is empty'
        body = 'Right-click a sample and choose Add to collection, or drag samples onto the collection.'
        break
      case 'recent-played':
        title = 'Nothing played yet'
        body = 'Samples you preview show up here, newest first.'
        break
      case 'recent-added':
        title = 'Nothing new this week'
        body = 'Samples added to your folders in the last 7 days show up here.'
        break
      default:
        title = 'No samples here yet'
        body = "Samples appear as soon as they're indexed."
    }
  }
  return (
    <EmptyState
      title={title}
      action={
        narrowed && (
          <Button
            onClick={() => {
              setText('')
              clearAll()
            }}
          >
            Clear search and filters
          </Button>
        )
      }
    >
      {body}
    </EmptyState>
  )
}

export function SampleList() {
  const total = useBrowse((s) => s.total)
  const error = useBrowse((s) => s.error)
  const queryKey = useBrowse((s) => s.queryKey)
  const version = useBrowse((s) => s.version)
  const pages = useBrowse((s) => s.pages)
  const selectedIndex = useBrowse((s) => s.selectedIndex)
  const picking = useBrowse((s) => s.picked.size > 0)
  const ensureRange = useBrowse((s) => s.ensureRange)
  const rowAt = useBrowse((s) => s.rowAt)
  const keyFitFor = useKeyFit()
  const parentRef = useRef<HTMLDivElement>(null)
  const visible = useVisibleColumns()
  const [width, setWidth] = useState(0)
  const layout = useMemo(() => columnLayout(visible, width, keyFitFor != null), [visible, width, keyFitFor])
  const overflowing = width > 0 && layout.minWidth > width

  // The waveform gives way as the list narrows, so measure before the first paint to avoid a jump.
  useLayoutEffect(() => {
    const el = parentRef.current
    if (!el) return
    const measure = () => setWidth(el.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const virtualizer = useVirtualizer({
    count: total ?? 0,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_H,
    overscan: 12,
    // The header shares the scroll area: rows start under it, and a row scrolled into view stops below it.
    scrollMargin: LIST_TOP,
    scrollPaddingStart: LIST_TOP - 4,
    // The virtualizer measures the list with its sideways scrollbar, so a row scrolled into view at the bottom
    // would end up under it. The selection bar covers more than that, and the last row needs room to clear it.
    scrollPaddingEnd: picking ? BAR_ROOM : overflowing ? SCROLLBAR : 0,
    paddingEnd: picking ? BAR_ROOM : 0
  })
  const items = virtualizer.getVirtualItems()
  const first = items[0]?.index ?? 0
  const last = items[items.length - 1]?.index ?? 0

  useEffect(() => {
    if (total) ensureRange(first, last)
  }, [first, last, total, pages, version, queryKey, ensureRange])

  useEffect(() => {
    parentRef.current?.scrollTo({ top: 0 })
  }, [queryKey])

  useEffect(() => {
    if (selectedIndex >= 0) virtualizer.scrollToIndex(selectedIndex, { align: 'auto' })
  }, [selectedIndex, virtualizer])

  // The selection bar comes up with the first pick: bring the row you're hearing out from under it. One scrolled out of
  // sight stays there, so picking everything doesn't lose your place.
  useEffect(() => {
    const at = useBrowse.getState().selectedIndex
    const range = virtualizer.range
    if (picking && range && at >= range.startIndex && at <= range.endIndex) virtualizer.scrollToIndex(at, { align: 'auto' })
  }, [picking, virtualizer])

  return (
    // The scrollbar's room is kept even when the rows fit, so the measured width doesn't change as results load.
    <div ref={parentRef} className={cx(card, 'mx-4 mb-3 min-h-0 flex-1 overflow-auto pb-1 [scrollbar-gutter:stable]')} aria-label="Samples">
      <ListHeader columns={layout.columns} minWidth={layout.minWidth} overflowing={overflowing} />
      {total == null ? (
        error ? (
          <EmptyState title="Couldn't load your samples" action={<Button onClick={() => useBrowse.getState().refresh()}>Try again</Button>}>
            {error}
          </EmptyState>
        ) : (
          <Loading>Loading samples…</Loading>
        )
      ) : total === 0 ? (
        <NoSamples />
      ) : (
        <div className="relative mt-1" style={{ height: virtualizer.getTotalSize(), minWidth: layout.minWidth }}>
          {items.map((vi) => {
            const row = rowAt(vi.index)
            return (
              <div
                key={vi.key}
                className="absolute top-0 left-0 w-full"
                style={{ height: ROW_H, transform: `translateY(${vi.start - LIST_TOP}px)` }}
              >
                {row ? (
                  <SampleRowView row={row} index={vi.index} keyFit={keyFitFor ? keyFitFor(row) : null} columns={layout.columns} />
                ) : (
                  <div className="flex h-11 items-center gap-4 px-[88px]">
                    <span className="h-2.5 w-56 rounded bg-raised2" />
                    <span className="h-2.5 w-40 rounded bg-raised2" />
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
