import { create } from 'zustand'
import { api, errorMessage } from '../lib/api'
import type { CopiedSound, CopyIn, CopySet, KeepCopy, SampleRow } from '../lib/types'
import { rowPatchListeners, useBrowse } from './browse'
import { dirKey } from './library'
import { useRecord } from './record'
import { toast } from './toasts'

/** The copy to keep of a sound, and the others, which go. A sound without one keeps them all. */
type Choices = ReadonlyMap<number, number[]>

/** A line of the Duplicates view: a set of folders, or under an open one, a sound that's in them. */
export interface DuplicateItem {
  key: string
  set: CopySet
  /** The sound the line is about; null for a set of several. */
  sound: CopiedSound | null
  /** Whether the line starts a set. */
  first: boolean
  /** Whether it's the last of an open set. */
  last: boolean
}

interface DuplicatesState {
  /** Null until they've loaded. */
  sets: CopySet[] | null
  /** Why they couldn't be loaded, while there are none to show. */
  error: string | null
  /** The copies that weren't chosen are on their way out. */
  removing: boolean
  /** The full rows of copies that have been on screen. */
  rows: ReadonlyMap<number, SampleRow>
  choices: Choices
  /** The sets whose sounds are listed, by `setKey`. */
  open: ReadonlySet<string>
  /** A sample to scroll to once its sound is listed. */
  goTo: number | null

  load: () => Promise<void>
  /** Fetches the rows of these copies, except the ones that are here already, and waits until they all are. */
  ensureRows: (ids: number[]) => Promise<void>
  toggleOpen: (set: CopySet) => void
  /** Keeps the copy of each of the set's sounds that's in this folder, or with null, every copy again. */
  keepIn: (set: CopySet, folder: number | null) => void
  /** Keeps this copy of a sound and lets the others go. Chosen already, every copy stays again. */
  keep: (sound: CopiedSound, id: number) => void
  clear: () => void
  /** Makes choices again that were taken back with Undo. */
  restore: (choices: KeepCopy[]) => void
  /** Selects a copy, as clicking a row in the list does, and returns its row. */
  select: (id: number, opts?: { play?: boolean }) => Promise<SampleRow | undefined>
  /** Goes to the next or previous sound that's listed. */
  move: (delta: number) => void
  /** Shows the sound a sample is a copy of. */
  showSound: (id: number) => Promise<void>
}

/** What tells a set apart from the others, also after the library has changed. */
export const setKey = (set: CopySet) => set.folders.map((f) => dirKey(f.sourceId, f.dir)).join('|')

/** The lines of the view, from top to bottom. A set of one sound is that sound's line. */
export function duplicateItems(sets: CopySet[], open: ReadonlySet<string>): DuplicateItem[] {
  return sets.flatMap((set) => {
    const key = setKey(set)
    if (set.sounds.length === 1) return [{ key, set, sound: set.sounds[0], first: true, last: false }]
    const head = { key, set, sound: null, first: true, last: false }
    return open.has(key)
      ? [
          head,
          ...set.sounds.map((sound, i) => ({
            key: `${key}#${sound.copies[0].id}`,
            set,
            sound,
            first: false,
            last: i === set.sounds.length - 1
          }))
        ]
      : [head]
  })
}

/** The copy of a sound that was chosen to stay, if one was. */
export const keptCopy = (sound: CopiedSound, choices: Choices): CopyIn | undefined => sound.copies.find((c) => choices.has(c.id))

/** The copy to play and show for a sound: the one that stays, or else the one that would stand for it in the list. */
export const mainCopy = (sound: CopiedSound, choices: Choices): CopyIn => keptCopy(sound, choices) ?? sound.copies[0]

/** How many copies would go. */
export const goingCount = (choices: Choices) => [...choices.values()].reduce((n, gone) => n + gone.length, 0)

const has = (sound: CopiedSound, id: number | null | undefined) => sound.copies.some((c) => c.id === id)

function choose(choices: Map<number, number[]>, sound: CopiedSound, id: number | undefined) {
  for (const c of sound.copies) choices.delete(c.id)
  if (id == null) return
  choices.set(
    id,
    sound.copies.filter((c) => c.id !== id).map((c) => c.id)
  )
}

/** The choices that still hold. A copy that has turned up since wasn't part of one, so it can't go because of it, and a copy on a
 *  drive that's no longer connected can't be the only one left. */
function stillMeant(sets: CopySet[], choices: Choices): Choices {
  const left = new Map<number, number[]>()
  if (!choices.size) return left
  for (const { sounds, folders } of sets)
    for (const sound of sounds) {
      const kept = keptCopy(sound, choices)
      if (!kept || !folders[kept.folder].online) continue
      const going = choices.get(kept.id)!
      if (sound.copies.every((c) => c === kept || going.includes(c.id))) choose(left, sound, kept.id)
    }
  return left
}

/** The open sets, with the one that has this sample's sound opened too. */
function openFor(sets: CopySet[], open: ReadonlySet<string>, id: number | null): ReadonlySet<string> {
  const set = id == null ? undefined : sets.find((s) => s.sounds.some((sound) => has(sound, id)))
  return set && set.sounds.length > 1 ? new Set(open).add(setKey(set)) : open
}

/** The sounds that have a line, from top to bottom. */
const listed = ({ sets, open }: Pick<DuplicatesState, 'sets' | 'open'>) => duplicateItems(sets ?? [], open).flatMap((i) => i.sound ?? [])

/** Whether a sample is one of the copies to compare. A take you're on in the Record panel isn't, even when it has copies here: it
 *  has to sound the way it drags. */
export const isCompared = (id: number): boolean =>
  id !== useRecord.getState().selectedId && !!useDuplicates.getState().sets?.some((s) => s.sounds.some((sound) => has(sound, id)))

let loading = 0
/** The sample that was asked for and is waiting for its row: the selection only follows once that's here. */
let asked: number | null = null
/** Where the selected sound was among the ones listed. Once it's gone, `↑ ↓` go on from there instead of from the top. */
let place: number | null = null
/** Rows on their way, so nothing is fetched twice and whoever needs one can wait for it. */
const fetching = new Map<number, Promise<void>>()

export const useDuplicates = create<DuplicatesState>((set, get) => ({
  sets: null,
  error: null,
  removing: false,
  rows: new Map(),
  choices: new Map(),
  open: new Set(),
  goTo: null,

  load: async () => {
    const turn = ++loading
    set({ error: null })
    try {
      const sets = await api.listCopies()
      const ids = new Set(sets.flatMap((s) => s.sounds.flatMap((sound) => sound.copies.map((c) => c.id))))
      const shown = [...get().rows.keys()].filter((id) => ids.has(id))
      const fresh = shown.length ? await api.samples(shown) : []
      if (turn !== loading) return
      set((s) => ({
        sets,
        rows: new Map([...[...s.rows].filter(([id]) => ids.has(id)), ...fresh.map((r) => [r.id, r] as const)]),
        choices: stillMeant(sets, s.choices),
        open: openFor(sets, s.open, s.goTo),
        goTo: s.goTo != null && ids.has(s.goTo) ? s.goTo : null
      }))
    } catch (e) {
      if (turn !== loading) return
      // The view says so itself when it has nothing else to show.
      if (get().sets) toast(errorMessage(e))
      else set({ error: errorMessage(e) })
    }
  },

  ensureRows: async (ids) => {
    const missing = ids.filter((id) => !get().rows.has(id))
    const wanted = missing.filter((id) => !fetching.has(id))
    if (wanted.length) {
      const fetch = api
        .samples(wanted)
        .then((rows) => set((s) => ({ rows: new Map([...s.rows, ...rows.map((r) => [r.id, r] as const)]) })))
        .catch((e) => toast(errorMessage(e)))
        .finally(() => wanted.forEach((id) => fetching.delete(id)))
      wanted.forEach((id) => fetching.set(id, fetch))
    }
    await Promise.all(missing.map((id) => fetching.get(id)))
  },

  toggleOpen: (copies) =>
    set((s) => {
      const open = new Set(s.open)
      if (!open.delete(setKey(copies))) open.add(setKey(copies))
      return { open }
    }),

  keepIn: (copies, folder) =>
    set((s) => {
      const choices = new Map(s.choices)
      for (const sound of copies.sounds) choose(choices, sound, sound.copies.find((c) => c.folder === folder)?.id)
      return { choices }
    }),

  keep: (sound, id) =>
    set((s) => {
      const choices = new Map(s.choices)
      choose(choices, sound, s.choices.has(id) ? undefined : id)
      return { choices }
    }),

  clear: () => set({ choices: new Map() }),
  restore: (again) => set((s) => ({ choices: new Map([...s.choices, ...again.map((c) => [c.keep, c.gone] as const)]) })),

  select: async (id, opts) => {
    asked = id
    await get().ensureRows([id])
    // Something else was asked for while the row loaded.
    if (asked !== id) return undefined
    asked = null
    const row = get().rows.get(id)
    if (!row) return undefined
    // From here on it's the copy you're on, not the take, should it be one.
    if (useRecord.getState().selectedId === id) useRecord.setState({ selectedId: null })
    const at = listed(get()).findIndex((s) => has(s, id))
    place = at < 0 ? null : at
    useBrowse.getState().selectRow(row, -1, opts)
    return row
  },

  move: (delta) => {
    const { choices } = get()
    const sounds = listed(get())
    if (!sounds.length) return
    const on = asked ?? useBrowse.getState().selected?.id
    const at = sounds.findIndex((s) => has(s, on))
    // The next sound has moved up to where the one that's gone was.
    const from = at >= 0 ? at : on == null && place != null ? place - (delta > 0 ? 1 : 0) : delta > 0 ? -1 : sounds.length
    const to = Math.max(0, Math.min(sounds.length - 1, from + delta))
    if (to === at) return
    const { id } = mainCopy(sounds[to], choices)
    set({ goTo: id })
    void get().select(id)
  },

  showSound: async (id) => {
    set((s) => ({ goTo: id, open: openFor(s.sets ?? [], s.open, id) }))
    await get().select(id, { play: false })
  }
}))

rowPatchListeners.add((id, patch) => {
  const { rows, sets } = useDuplicates.getState()
  const row = rows.get(id)
  if (!row) return
  const change = Number(patch.favorite ?? row.favorite) - Number(row.favorite)
  useDuplicates.setState({
    rows: new Map(rows).set(id, { ...row, ...patch }),
    // The folders say how many favorites they have.
    ...(change && sets
      ? {
          sets: sets.map((s) => {
            const copy = s.sounds.flatMap((sound) => sound.copies).find((c) => c.id === id)
            if (!copy) return s
            return { ...s, folders: s.folders.map((f, i) => (i === copy.folder ? { ...f, favorites: f.favorites + change } : f)) }
          })
        }
      : {})
  })
})
