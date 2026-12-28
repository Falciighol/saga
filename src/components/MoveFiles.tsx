import { useVirtualizer } from '@tanstack/react-virtual'
import { Folder, FolderPlus, TriangleAlert, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { copiesNote, count } from '../lib/actions'
import { api, errorMessage } from '../lib/api'
import { folderOptions, matchFolders, placeName, samePlace, type FolderOption } from '../lib/folders'
import type { CopiesLeft, MoveTarget, Place, PlannedMove } from '../lib/types'
import { useLibrary } from '../store/library'
import { moveFiles, useMove } from '../store/move'
import { usePrefs } from '../store/prefs'
import { toast } from '../store/toasts'
import { Button, cx, IconButton, Loading, Modal, ModalFooter, ModalHeader, NavItem, SearchField, SectionLabel, TextInput } from './ui'

/** Most files listed that don't simply move; the rest are counted. */
const SHOWN = 200
/** A `NavItem`'s height, and so a line's in the list. */
const LINE_H = 30
const LIST_ID = 'move-folders'

/** A line in the folder list: a heading, or a folder with the folders around it spelled out or shown by its indent. */
type Line = { heading: string } | { option: FolderOption; tree: boolean }

/** Where one choice in the dialog leads, to match a plan with the choice it was made for. */
interface Choice {
  to: Place
  newFolder: string | null
  number: boolean
}

const sameChoice = (a: Choice, b: Choice) => samePlace(a.to, b.to) && a.newFolder === b.newFolder && a.number === b.number

const canGo = (line: Line | undefined): line is { option: FolderOption; tree: boolean } =>
  line != null && 'option' in line && !line.option.unavailable

export function MoveHost() {
  const ids = useMove((s) => s.ids)
  const name = useMove((s) => s.name)
  const to = useMove((s) => s.to)
  if (!ids) return null
  return <MoveDialog key={`${ids.join(',')}>${to?.sourceId}:${to?.dir}`} ids={ids} name={name} start={to} />
}

function MoveDialog({ ids, name, start }: { ids: number[]; name: string | null; start: Place | null }) {
  const close = useMove((s) => s.close)
  const sources = useLibrary((s) => s.sources)
  const recent = usePrefs((s) => s.moveFolders)
  const [targets, setTargets] = useState<MoveTarget[] | null>(null)
  /** Copies of these that don't move along. */
  const [left, setLeft] = useState<CopiesLeft>({ samples: 0, place: null })
  const [text, setText] = useState('')
  const [to, setTo] = useState<Place | null>(start)
  /** The name of the folder to make inside the chosen one, or null for that one itself. */
  const [newFolder, setNewFolder] = useState<string | null>(null)
  const [number, setNumber] = useState(false)
  const [plan, setPlan] = useState<{ for: Choice; moves: PlannedMove[]; error: string | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  const newName = useRef<HTMLInputElement>(null)
  const scroller = useRef<HTMLDivElement>(null)

  useEffect(() => {
    search.current?.focus()
    let live = true
    Promise.all([api.moveTargets(ids), api.copiesLeft(ids)])
      .then(([list, copies]) => {
        if (!live) return
        setTargets(list)
        setLeft(copies)
      })
      .catch((e) => {
        toast(errorMessage(e))
        close()
      })
    return () => {
      live = false
    }
  }, [ids, close])

  const options = useMemo(() => folderOptions(targets ?? []), [targets])
  const lines = useMemo<Line[]>(() => {
    if (text.trim()) return matchFolders(options, text).map((option) => ({ option, tree: false }))
    // A folder that's gone, or on a drive these can't move to, isn't worth a place on top.
    const last = recent.flatMap((p) => options.find((o) => samePlace(o.place, p) && !o.unavailable) ?? [])
    const all = options.map((option) => ({ option, tree: true }))
    return last.length
      ? [{ heading: 'Recent' }, ...last.map((option) => ({ option, tree: false })), { heading: 'All folders' }, ...all]
      : all
  }, [options, recent, text])
  /** The line the keyboard is on: the chosen folder's, which can be listed twice. */
  const [line, setLine] = useState(-1)
  const at = canGo(lines[line]) && samePlace(lines[line].option.place, to) ? line : findLine(lines, to)

  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => LINE_H,
    overscan: 8,
    paddingStart: 4,
    paddingEnd: 4,
    scrollPaddingStart: 4,
    scrollPaddingEnd: 4
  })

  const choose = (index: number) => {
    const next = lines[index]
    if (!canGo(next)) return
    setLine(index)
    setTo(next.option.place)
  }

  // The chosen folder comes into view when the list changes around it: once it's read, and as a filter comes and goes.
  useEffect(() => {
    if (at >= 0) virtualizer.scrollToIndex(at, { align: 'auto' })
    else virtualizer.scrollToOffset(0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, lines])

  const filter = (value: string) => {
    setText(value)
    if (!value.trim()) return
    // Typing chooses the closest folder, so Enter moves there.
    const best = matchFolders(options, value).find((o) => !o.unavailable)
    setLine(-1)
    setTo(best?.place ?? null)
  }

  const step = (delta: 1 | -1, times: number) => {
    let index = at
    for (let n = 0; n < times; n++) {
      let next = index < 0 && delta < 0 ? lines.length - 1 : index + delta
      while (lines[next] && !canGo(lines[next])) next += delta
      if (!lines[next]) break
      index = next
    }
    choose(index)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    const delta = e.key === 'ArrowDown' || e.key === 'PageDown' ? 1 : e.key === 'ArrowUp' || e.key === 'PageUp' ? -1 : null
    if (!delta) return
    e.preventDefault()
    step(delta, e.key.startsWith('Page') ? 8 : 1)
  }

  const choice = useMemo<Choice | null>(
    () => (to && newFolder?.trim() !== '' ? { to, newFolder: newFolder?.trim() ?? null, number } : null),
    [to, newFolder, number]
  )
  const ready = plan && choice && sameChoice(plan.for, choice) ? plan : null

  const makePlan = async (c: Choice) => {
    try {
      return { for: c, moves: await api.planMove(ids, c.to, c.newFolder, c.number), error: null }
    } catch (e) {
      return { for: c, moves: [], error: errorMessage(e) }
    }
  }

  useEffect(() => {
    if (!choice) return
    let live = true
    // Held arrow keys run through folders faster than each is worth a look.
    const timer = window.setTimeout(() => void makePlan(choice).then((p) => live && setPlan(p)), 60)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [choice, ids])

  const going = ready?.moves.filter((m) => !m.problem && !m.here) ?? []
  const here = ready?.moves.filter((m) => m.here).length ?? 0
  const notes = ready?.moves.filter((m) => m.problem || m.to !== m.from) ?? []
  const stuck = notes.filter((m) => m.problem).length
  const clashes = ready?.moves.some((m) => m.taken) ?? false
  const summary = [
    here > 0 && (here === ids.length ? `Already in this folder` : `${here.toLocaleString('en-US')} already there`),
    stuck > 0 && `${count(stuck, 'file')} can't move`
  ]
    .filter(Boolean)
    .join(' · ')

  const submit = async () => {
    if (!choice || busy) return
    setBusy(true)
    try {
      // Enter can come before the look at the folder does. Anything to know about it is shown before moving.
      const known = ready ?? (await makePlan(choice))
      const moves = known.moves.filter((m) => !m.problem && !m.here)
      if (!moves.length || (!ready && moves.length < known.moves.length)) {
        setPlan(known)
        setBusy(false)
        return
      }
      const dir = choice.newFolder == null ? choice.to.dir : [choice.to.dir, choice.newFolder].filter(Boolean).join('/')
      const place = { sourceId: choice.to.sourceId, dir }
      await moveFiles(
        moves.map((m) => ({ id: m.id, ...place, name: m.to })),
        place,
        choice.newFolder != null
      )
      close()
    } catch (e) {
      toast(errorMessage(e))
      setBusy(false)
    }
  }

  const copies = copiesNote(left, ids.length, newFolder == null ? to : null)
  const title = `Move ${name ? `“${name}”` : count(ids.length, 'file')}`
  return (
    <Modal
      as="form"
      label={title}
      onClose={busy ? undefined : close}
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
      className="w-[520px] gap-3 p-5"
    >
      <ModalHeader title={title} />
      <div className="flex min-h-0 flex-col gap-2" onKeyDown={onKeyDown}>
        <SearchField
          ref={search}
          value={text}
          onChange={filter}
          label="Find a folder"
          placeholder="Find a folder"
          list={{ id: LIST_ID, active: at >= 0 ? `${LIST_ID}-${at}` : undefined }}
          className="shrink-0"
        />
        <div
          ref={scroller}
          id={LIST_ID}
          role="listbox"
          aria-label="Folders"
          className="h-[272px] min-h-[104px] shrink overflow-y-auto rounded-xl border border-line px-1"
        >
          {targets == null ? (
            <Loading variant="line" className="px-2.5 py-3">
              Reading folders…
            </Loading>
          ) : lines.length === 0 ? (
            <p className="px-2.5 py-3 text-body text-text3">No folder in your library matches “{text.trim()}”.</p>
          ) : (
            <div role="presentation" className="relative" style={{ height: virtualizer.getTotalSize() }}>
              {virtualizer.getVirtualItems().map((item) => (
                <div
                  key={item.key}
                  role="presentation"
                  className="absolute inset-x-0 top-0"
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  <FolderLine
                    line={lines[item.index]}
                    index={item.index}
                    total={lines.length}
                    active={item.index === at}
                    choose={choose}
                    submit={submit}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {newFolder == null ? (
        <Button
          variant="subtle"
          size="sm"
          disabled={!to}
          title={to ? undefined : 'Choose the folder it goes in first'}
          onClick={() => {
            setNewFolder('')
            requestAnimationFrame(() => newName.current?.focus())
          }}
          className="-ml-2.5 self-start"
        >
          <FolderPlus /> {to ? `New folder in “${placeName(to, sources)}”…` : 'New folder…'}
        </Button>
      ) : (
        <div className="flex shrink-0 items-center gap-2">
          <label className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="max-w-[45%] shrink-0 truncate text-small text-text3">New folder in “{to ? placeName(to, sources) : '…'}”</span>
            <TextInput
              ref={newName}
              value={newFolder}
              onChange={(e) => setNewFolder(e.target.value)}
              placeholder="e.g. Go-to kicks"
              spellCheck={false}
              invalid={ready?.error != null}
              className="min-w-0 flex-1"
            />
          </label>
          <IconButton
            label="Don't make a new folder"
            onClick={() => {
              setNewFolder(null)
              search.current?.focus()
            }}
          >
            <X />
          </IconButton>
        </div>
      )}

      <div aria-live="polite" className="flex shrink-0 flex-col gap-2 empty:hidden">
        {ready?.error && <p className="text-small text-pretty text-danger">{ready.error}</p>}
        {(summary || clashes) && (
          <div className="flex items-baseline justify-between gap-3 text-small text-text3">
            <span>{summary || 'Numbers added to names that were taken'}</span>
            {clashes && (
              <Button variant="link" size="sm" onClick={() => setNumber(!number)}>
                {number ? 'Leave those where they are' : 'Add a number to tell them apart'}
              </Button>
            )}
          </div>
        )}
        {notes.length > 0 && (
          <ul className="flex max-h-[104px] flex-col overflow-y-auto rounded-xl border border-line">
            {notes.slice(0, SHOWN).map((m) => (
              <li key={m.id} className="flex items-baseline gap-3 border-b border-line px-3 py-1.5 last:border-b-0">
                <span className="max-w-[50%] shrink-0 truncate font-mono text-small text-text3">
                  {m.from}.{m.ext}
                </span>
                <span className={cx('min-w-0 flex-1 text-small text-pretty', m.problem ? 'text-danger' : 'truncate font-mono text-text')}>
                  {m.problem ?? `${m.to}.${m.ext}`}
                </span>
              </li>
            ))}
            {notes.length > SHOWN && (
              <li className="px-3 py-2 text-small text-text3">and {(notes.length - SHOWN).toLocaleString('en-US')} more</li>
            )}
          </ul>
        )}
      </div>

      <p className="flex shrink-0 gap-2 text-small text-pretty text-text3">
        <TriangleAlert size={14} className="mt-px shrink-0" />
        <span>
          This moves the {ids.length === 1 ? 'file' : 'files'} on your drive. Favorites, tags and collections stay, and you can undo
          straight after. DAW projects that already use{' '}
          {ids.length === 1 ? 'it will look for it where it was' : 'them will look for them where they were'}.{copies && ` ${copies}`}
        </span>
      </p>

      <ModalFooter className="shrink-0">
        <Button variant="subtle" onClick={close} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!choice || busy || (ready != null && !going.length)}>
          {busy ? 'Moving…' : going.length ? `Move ${count(going.length, 'file')}` : 'Move'}
        </Button>
      </ModalFooter>
    </Modal>
  )
}

/** The line of the chosen folder, preferring where it sits among all the folders. */
function findLine(lines: Line[], to: Place | null): number {
  if (!to) return -1
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]
    if ('option' in l && samePlace(l.option.place, to)) return i
  }
  return -1
}

function FolderLine({
  line,
  index,
  total,
  active,
  choose,
  submit
}: {
  line: Line
  index: number
  total: number
  active: boolean
  choose: (index: number) => void
  submit: () => Promise<void>
}) {
  if ('heading' in line) {
    return (
      <div role="presentation" className="flex h-7.5 items-end px-2.5 pb-1.5">
        <SectionLabel>{line.heading}</SectionLabel>
      </div>
    )
  }
  const { option, tree } = line
  const beside = option.unavailable ?? (tree ? '' : option.within)
  return (
    <NavItem
      id={`${LIST_ID}-${index}`}
      role="option"
      aria-selected={active}
      aria-setsize={total}
      aria-posinset={index + 1}
      tabIndex={-1}
      icon={<Folder strokeWidth={1.75} />}
      active={active}
      muted={option.unavailable != null}
      disabled={option.unavailable != null}
      indent={tree ? option.depth * 14 : 0}
      // The keyboard stays in the search field.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => choose(index)}
      onDoubleClick={() => void submit()}
    >
      {option.name}
      {beside && <span className={cx('ml-2 text-small', active ? 'text-accent-ink' : 'text-text4')}>{beside}</span>}
    </NavItem>
  )
}
