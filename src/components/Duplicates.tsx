import { useVirtualizer } from '@tanstack/react-virtual'
import { FolderMinus, FolderSearch, List, Star, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, type MouseEvent } from 'react'
import { askToTrashCopies, count, countCopies, removeCopies, reveal, sampleMenu } from '../lib/actions'
import { placePath, tellApart } from '../lib/folders'
import { fmtCount } from '../lib/format'
import { revealLabel } from '../lib/platform'
import { toastFloor } from '../lib/toastPlace'
import type { CopiedSound, CopyFolder, CopySet } from '../lib/types'
import { useBrowse } from '../store/browse'
import { duplicateItems, goingCount, isCompared, keptCopy, useDuplicates, type DuplicateItem } from '../store/duplicates'
import { useLibrary } from '../store/library'
import { playAsFiles, usePlayer } from '../store/player'
import { useUi } from '../store/ui'
import { openContextMenu } from './Menu'
import { Button, card, Choice, cx, DisclosureIcon, Divider, EmptyState, floating, IconButton, Loading, PlayButton, Spinner } from './ui'
import { ViewToggle } from './ViewToggle'

/** What the action bar covers at the foot of the list, and a little air above it. */
const BAR_ROOM = 56
/** As many columns as there are choices, wrapping where they'd get too narrow for a folder's name. A set's folders and the
 *  copies listed under them share it, so each copy is under its folder. */
const COLUMNS = { gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))' }

/** How much of a folder the copies are, which says whether anything else is in it. */
function folderNotes({ files, copies, favorites, inCollections, online }: CopyFolder): string {
  const all = copies === files
  return [
    all
      ? copies === 1
        ? 'Its only sample'
        : `All ${fmtCount(copies)} of its samples`
      : `${fmtCount(copies)} of its ${fmtCount(files)} samples`,
    favorites && count(favorites, 'favorite'),
    inCollections && `${fmtCount(inCollections)} in collections`,
    !online && 'Not connected'
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Keeps the copies in one of a set's folders. */
function FolderChoice({ set, index, on, aside }: { set: CopySet; index: number; on: boolean; aside: boolean }) {
  const folder = set.folders[index]
  const sources = useLibrary((s) => s.sources)
  const { name, within } = tellApart(set.folders, sources)[index]
  const alone = set.folders.length === 1
  const menu = (e: MouseEvent) => {
    const source = useLibrary.getState().sources.find((s) => s.id === folder.sourceId)
    openContextMenu(e, [
      {
        label: 'Show its samples',
        icon: <List size={14} />,
        onSelect: () => {
          useUi.getState().setView('list')
          useBrowse.getState().setView({ type: 'folder', sourceId: folder.sourceId, dir: folder.dir })
        }
      },
      {
        label: revealLabel(),
        icon: <FolderSearch size={14} />,
        disabled: !folder.online,
        onSelect: () => source && void reveal([source.path, folder.dir].filter(Boolean).join('/'))
      }
    ])
  }
  return (
    <Choice
      on={on}
      aside={aside}
      disabled={!folder.online}
      title={
        folder.online
          ? on
            ? 'Keep every copy again'
            : alone
              ? 'Keep one copy of each'
              : 'Keep the copies in this folder'
          : "Its drive isn't connected"
      }
      onClick={() => useDuplicates.getState().keepIn(set, on ? null : index)}
      onContextMenu={menu}
    >
      <span className="line-clamp-2 font-medium break-words">{name}</span>
      <span className={cx('block truncate text-small', !on && 'text-text3')}>{within || 'The whole library folder'}</span>
      <span className={cx('mt-1 block text-small text-pretty tabular', !on && 'text-text3')}>
        {alone ? 'Keep one of each · ' : ''}
        {folderNotes(folder)}
      </span>
    </Choice>
  )
}

/** Plays this one copy, so you can compare it with the others by ear. */
function PlayCopy({ id, name, online, large }: { id: number; name: string; online: boolean; large?: boolean }) {
  const playing = usePlayer((s) => s.id === id && (s.status === 'playing' || s.status === 'loading'))
  return (
    <PlayButton
      size={large ? 'md' : 'sm'}
      playing={playing}
      name={name}
      disabled={!online}
      title={!online ? "Its drive isn't connected" : playing ? 'Pause' : 'Play this copy as it is, without Sync, Match key or edits'}
      onClick={async () => {
        const row = await useDuplicates.getState().select(id, { play: false })
        if (row) usePlayer.getState().toggle(row)
      }}
    />
  )
}

/** Keeps one copy of a sound. `large` stands on its own, with the folder it's in. Otherwise it's a line under that folder. */
function CopyChoice({
  sound,
  id,
  folder,
  kept,
  large
}: {
  sound: CopiedSound
  id: number
  folder: CopyFolder
  kept: number | undefined
  large?: boolean
}) {
  const row = useDuplicates((s) => s.rows.get(id))
  const sources = useLibrary((s) => s.sources)
  const on = kept === id
  // From the set's folder down to the one it's in.
  const inside = row ? row.dir.slice(folder.dir.length).split('/').filter(Boolean).join(' › ') : ''
  const file = row ? (
    <>
      {row.name}
      <span className={cx('font-normal', !on && 'text-text4')}>.{row.ext}</span>
    </>
  ) : (
    sound.name
  )
  const star = row?.favorite && (
    <Star
      role="img"
      aria-label="Favorite"
      fill="currentColor"
      strokeWidth={0}
      className="ml-1.5 inline size-3 align-baseline text-accent-ink"
    />
  )
  return (
    <Choice
      size={large ? 'md' : 'sm'}
      on={on}
      aside={kept != null}
      lead={<PlayCopy id={id} name={row ? `${row.name} in ${placePath(row, sources)}` : sound.name} online={folder.online} large={large} />}
      disabled={!folder.online}
      title={folder.online ? (on ? 'Keep every copy again' : 'Keep this copy') : "Its drive isn't connected"}
      onClick={() => {
        useDuplicates.getState().keep(sound, id)
        // It's the one you're on now, so the keys follow. Nothing plays: it sounds like the others.
        void useDuplicates.getState().select(id, { play: false })
      }}
      onContextMenu={(e) => {
        if (!row) return
        void useDuplicates.getState().select(id, { play: false })
        openContextMenu(e, sampleMenu(row, -1))
      }}
    >
      {large ? (
        <>
          <span className="block truncate font-medium">
            {file}
            {star}
          </span>
          <span className={cx('block truncate text-small', !on && 'text-text3')}>{row ? placePath(row, sources) : ' '}</span>
          {!folder.online && <span className="mt-1 block text-small">Not connected</span>}
        </>
      ) : (
        <>
          <span className="truncate font-medium">
            {file}
            {star}
          </span>
          {inside && <span className={cx('min-w-0 shrink-[2] truncate', !on && 'text-text4')}>{inside}</span>}
        </>
      )}
    </Choice>
  )
}

/** What happens to a set of `copies`, on the right of its title. */
function Outcome({ copies, going, onKeepAll }: { copies: number; going: number; onKeepAll: () => void }) {
  if (!going) return <span className="shrink-0 text-small text-text4">{copies === 2 ? 'Keeping both' : 'Keeping all'}</span>
  return (
    <span className="flex shrink-0 items-center gap-2.5 text-small">
      <span className="text-text2 tabular">{going === 1 ? '1 copy goes' : `${countCopies(going)} go`}</span>
      <Button variant="link" size="sm" onClick={onKeepAll}>
        {copies === 2 ? 'Keep both' : 'Keep all'}
      </Button>
    </span>
  )
}

/** A set of several sounds: which folder to keep them in. */
function SetHead({ set, open }: { set: CopySet; open: boolean }) {
  const choices = useDuplicates((s) => s.choices)
  const { sounds, folders } = set
  const kept = sounds.map((sound) => keptCopy(sound, choices))
  const going = sounds.reduce((n, sound, i) => n + (kept[i] ? sound.copies.length - 1 : 0), 0)
  const all = kept.every((c) => c != null)
  const where =
    folders.length === 1 ? 'more than once in one folder' : folders.length === 2 ? 'in both folders' : `in all ${folders.length} folders`
  return (
    <div className="flex flex-col gap-2 py-3">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <button
          type="button"
          aria-expanded={open}
          title={open ? 'Hide the sounds' : 'Show the sounds, to listen or choose one by one'}
          onClick={() => useDuplicates.getState().toggleOpen(set)}
          className="group flex h-7 min-w-0 items-center gap-2 rounded-md text-left text-body font-semibold"
        >
          <span className="grid w-8 shrink-0 place-items-center text-text3 group-hover:text-text">
            <DisclosureIcon open={open} />
          </span>
          <span className="truncate pr-1.5">
            {count(sounds.length, 'sound')} {where}
          </span>
        </button>
        <Outcome
          copies={folders.length === 1 ? 0 : folders.length}
          going={going}
          onKeepAll={() => useDuplicates.getState().keepIn(set, null)}
        />
      </div>
      <div className="grid gap-2 pl-10" style={COLUMNS}>
        {folders.map((f, i) => (
          <FolderChoice
            key={`${f.sourceId}:${f.dir}`}
            set={set}
            index={i}
            on={all && kept.every((c) => folders.length === 1 || c!.folder === i)}
            aside={going > 0}
          />
        ))}
      </div>
    </div>
  )
}

function SoundLine({ item }: { item: DuplicateItem }) {
  const sound = item.sound!
  const { folders } = item.set
  const kept = useDuplicates((s) => keptCopy(sound, s.choices)?.id)
  const selected = useBrowse((s) => sound.copies.some((c) => c.id === s.selected?.id))
  const choice = (id: number, folder: number, large?: boolean) => (
    <CopyChoice key={id} sound={sound} id={id} folder={folders[folder]} kept={kept} large={large} />
  )
  const ring = selected && 'ring-1 ring-accent/50 ring-inset'
  // By itself, a sound shows each copy with the folder it's in.
  if (item.first)
    return (
      <div className={cx('-mx-2 flex flex-col gap-2 rounded-lg px-2 py-3', ring)}>
        <div className="flex min-w-0 items-center justify-between gap-3">
          <span className="truncate pl-10 text-body leading-7 font-semibold">{sound.name}</span>
          <Outcome
            copies={sound.copies.length}
            going={kept == null ? 0 : sound.copies.length - 1}
            onKeepAll={() => useDuplicates.getState().keepIn(item.set, null)}
          />
        </div>
        <div className="grid gap-2 pl-10" style={COLUMNS}>
          {sound.copies.map((c) => choice(c.id, c.folder, true))}
        </div>
      </div>
    )
  return (
    <div className={cx('-mx-2 rounded-lg px-2 py-1', ring)}>
      <div className="grid gap-2 pl-10" style={COLUMNS}>
        {folders.length === 1
          ? sound.copies.map((c) => choice(c.id, c.folder))
          : folders.map((f, i) => (
              <div key={`${f.sourceId}:${f.dir}`} className="flex min-w-0 flex-col gap-1">
                {sound.copies.filter((c) => c.folder === i).map((c) => choice(c.id, i))}
              </div>
            ))}
      </div>
    </div>
  )
}

function DuplicatesBar() {
  const going = useDuplicates((s) => goingCount(s.choices))
  const removing = useDuplicates((s) => s.removing)
  if (!going) return null
  return (
    <div ref={toastFloor} className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center px-4">
      <div
        role="toolbar"
        aria-label={`${countCopies(going)} to remove`}
        className={cx(floating, 'animate-pop pointer-events-auto flex items-center gap-1 p-1 pl-3.5')}
      >
        <span role="status" className="flex items-center gap-2 pr-1.5 text-body font-semibold whitespace-nowrap tabular">
          {removing && <Spinner className="size-3.5 text-accent-ink" />}
          {removing ? `Removing ${countCopies(going)}…` : `${countCopies(going)} to remove`}
        </span>
        <Divider />
        <Button
          variant="subtle"
          disabled={removing}
          title="Leave them out of your library. The files stay where they are"
          onClick={() => void removeCopies(false)}
        >
          <FolderMinus />
          Exclude
        </Button>
        <Button variant="subtle" disabled={removing} title="Move the files to the Trash" onClick={() => void askToTrashCopies()}>
          <Trash2 />
          Move to Trash…
        </Button>
        <IconButton label="Keep every copy again" disabled={removing} onClick={() => useDuplicates.getState().clear()}>
          <X />
        </IconButton>
      </div>
    </div>
  )
}

function NoDuplicates() {
  const listening = useLibrary((s) => s.progress.scanning || s.progress.done < s.progress.total)
  return (
    <EmptyState
      title="No duplicates"
      action={
        <Button
          onClick={() => {
            useUi.getState().setView('list')
            useBrowse.getState().setView({ type: 'all' })
          }}
        >
          All samples
        </Button>
      }
    >
      {listening
        ? 'Saga is still going through your samples. Sounds that are in your library more than once show up here.'
        : 'Every sound is in your library once. If the same audio turns up again, you can compare the copies here.'}
    </EmptyState>
  )
}

/** Sounds that are in the library more than once, by the folders they're in: listen, choose which copies to keep, and take the
 *  others out of the library or move them to the Trash. */
export function DuplicatesView() {
  const sets = useDuplicates((s) => s.sets)
  const error = useDuplicates((s) => s.error)
  const open = useDuplicates((s) => s.open)
  const goTo = useDuplicates((s) => s.goTo)
  const choosing = useDuplicates((s) => s.choices.size > 0)
  const ensureRows = useDuplicates((s) => s.ensureRows)
  const parentRef = useRef<HTMLDivElement>(null)
  const items = useMemo(() => duplicateItems(sets ?? [], open), [sets, open])
  const sounds = sets?.flatMap((s) => s.sounds) ?? []
  const extra = sounds.reduce((n, s) => n + s.copies.length - 1, 0)

  useEffect(() => {
    void useDuplicates.getState().load()
    playAsFiles(isCompared)
    return () => playAsFiles(null)
  }, [])

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (i) => (items[i].sound && !items[i].first ? 40 : 134),
    getItemKey: (i) => items[i].key,
    overscan: 6,
    paddingStart: 4,
    paddingEnd: choosing ? BAR_ROOM : 8,
    scrollPaddingEnd: choosing ? BAR_ROOM : 8
  })
  const visible = virtualizer.getVirtualItems()

  // The copies on screen, for their names and folders.
  const wanted = visible.flatMap((v) => items[v.index]?.sound?.copies.map((c) => c.id) ?? [])
  const wantedKey = wanted.join()
  useEffect(() => {
    if (wantedKey) void ensureRows(wantedKey.split(',').map(Number))
  }, [wantedKey, sets, ensureRows])

  useEffect(() => {
    if (goTo == null) return
    const index = items.findIndex((i) => i.sound?.copies.some((c) => c.id === goTo))
    if (index < 0) return
    virtualizer.scrollToIndex(index, { align: 'auto' })
    useDuplicates.setState({ goTo: null })
  }, [goTo, items, virtualizer])

  return (
    <>
      <div className="flex min-h-11 shrink-0 items-center gap-3 px-4 py-2">
        <div className="min-w-0 flex-1">
          {sets && sets.length > 0 && (
            <>
              <h1 className="text-body font-semibold tabular">
                {fmtCount(extra)} extra {extra === 1 ? 'copy' : 'copies'} of {count(sounds.length, 'sound')}
              </h1>
              <p className="text-small text-pretty text-text3">
                Each has exactly the same audio. Play them to compare, choose which to keep, then exclude or trash the others.
              </p>
            </>
          )}
        </div>
        <ViewToggle />
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={parentRef}
          aria-label="Duplicates"
          className={cx(card, 'mx-4 mb-3 min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]')}
        >
          {sets == null ? (
            error ? (
              <EmptyState
                title="Couldn't load your duplicates"
                action={<Button onClick={() => void useDuplicates.getState().load()}>Try again</Button>}
              >
                {error}
              </EmptyState>
            ) : (
              <Loading>Looking for duplicates…</Loading>
            )
          ) : sets.length === 0 ? (
            <NoDuplicates />
          ) : (
            <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
              {visible.map((v) => {
                const item = items[v.index]
                return (
                  <div
                    key={v.key}
                    ref={virtualizer.measureElement}
                    data-index={v.index}
                    className={cx(
                      'absolute top-0 left-0 w-full px-4',
                      item.first && v.index > 0 && 'border-t border-line',
                      item.last && 'pb-3'
                    )}
                    style={{ transform: `translateY(${v.start}px)` }}
                  >
                    {item.sound ? <SoundLine item={item} /> : <SetHead set={item.set} open={open.has(item.key)} />}
                  </div>
                )
              })}
            </div>
          )}
        </div>
        <DuplicatesBar />
      </div>
    </>
  )
}
