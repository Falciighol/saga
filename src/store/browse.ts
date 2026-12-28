import { create } from 'zustand'
import { api, errorMessage } from '../lib/api'
import type { Facets, Filters, KeyFilter, Kind, SampleRow, SortKey } from '../lib/types'
import { useLibrary } from './library'
import { usePlayer } from './player'
import { usePrefs } from './prefs'
import { toast } from './toasts'

export type View =
  | { type: 'all' }
  | { type: 'favorites' }
  | { type: 'recent-added' }
  | { type: 'recent-played' }
  | { type: 'collection'; id: number }
  | { type: 'folder'; sourceId: number; dir: string }

export interface AdvancedFilters {
  bpmMin: number | null
  bpmMax: number | null
  halfDouble: boolean
  key: KeyFilter | null
  durMin: number | null
  durMax: number | null
  formats: string[]
  channels: 1 | 2 | null
  sampleRates: number[]
  tags: string[]
  excludeTags: string[]
  /** Created from this time (seconds, included) to that one (not included). */
  createdFrom: number | null
  createdTo: number | null
}

export const EMPTY_FILTERS: AdvancedFilters = {
  bpmMin: null,
  bpmMax: null,
  halfDouble: false,
  key: null,
  durMin: null,
  durMax: null,
  formats: [],
  channels: null,
  sampleRates: [],
  tags: [],
  excludeTags: [],
  createdFrom: null,
  createdTo: null
}

export const PAGE_SIZE = 100

interface Page {
  version: number
  rows: SampleRow[]
}

interface BrowseState {
  view: View
  text: string
  kind: 'all' | Kind
  categories: string[]
  filters: AdvancedFilters
  sort: SortKey
  desc: boolean
  seed: number

  /** Changes whenever the set of results is redefined; stale responses are dropped. */
  queryKey: number
  /** Changes when the underlying data changed; loaded pages get refetched. */
  version: number
  total: number | null
  /** Why the results couldn't be loaded, while there are none to show. */
  error: string | null
  /** Copies the list leaves out because they share a row with one it shows. */
  folded: number
  pages: Record<number, Page>
  facets: Facets | null

  selectedIndex: number
  selected: SampleRow | null
  /** Samples picked (X, ⌘/Ctrl-click, Shift-click, select all) to act on together. The selected row is the one you're
   *  hearing, picked or not: browsing and playing leave the picks alone, and a new search clears them. */
  picked: Set<number>
  /** The copies that select all picked along with the rows they share, by the row's sample. They count for as long as that one is
   *  picked, so unpicking a row leaves none of its copies behind unseen. */
  pickedCopies: ReadonlyMap<number, number[]>
  /** Where Shift-click ranges start. */
  anchor: number

  setView: (view: View) => void
  setText: (text: string) => void
  setKind: (kind: 'all' | Kind) => void
  toggleCategory: (category: string, additive: boolean) => void
  setFilters: (patch: Partial<AdvancedFilters>) => void
  resetFilters: () => void
  /** Clears filters, categories and the one-shot/loop switch in one query. */
  clearAll: () => void
  /** Puts back filters, categories and the one-shot/loop switch saved before a clear, for Undo. */
  restoreFilters: (saved: Pick<BrowseState, 'filters' | 'kind' | 'categories'>) => void
  setSort: (sort: SortKey, desc?: boolean) => void
  shuffle: () => void

  ensureRange: (start: number, end: number) => void
  refresh: () => void
  /** Loads the list again after samples left it (`gone`) or came back. The ones that left are unpicked, and the selection
   *  stays where it was: on the same sample, or on the next one when that's gone. The next one is found in the list as it was
   *  `before` they left, for when something else may have loaded it again meanwhile. */
  settle: (gone?: number[], before?: BrowseState) => Promise<void>
  selectIndex: (index: number, opts?: { play?: boolean }) => Promise<void>
  selectRow: (row: SampleRow, index: number, opts?: { play?: boolean }) => void
  move: (delta: number, opts?: { play?: boolean }) => void
  /** The row at an index, fetching its page when it isn't loaded yet. */
  loadRow: (index: number) => Promise<SampleRow | undefined>
  rowAt: (index: number) => SampleRow | undefined
  patchRow: (id: number, patch: Partial<SampleRow>) => void
  /** Swaps in fresh copies of these rows wherever they're shown. */
  replaceRows: (rows: SampleRow[]) => void
  toggleFavorite: (row: SampleRow) => void

  /** ⌘/Ctrl-click: adds a row to the picked samples, or takes it out. The first pick brings the selected row along. */
  togglePick: (row: SampleRow, index: number) => void
  /** X, or ⌘/Ctrl+Enter from the search box too: picks the selected row alone, or takes it out. Does nothing for a sample the list doesn't show. */
  togglePickSelected: () => void
  /** Shift-click: picks every row from the anchor to this one; with `add` (⌘/Ctrl too), on top of what's picked. */
  pickRange: (index: number, add?: boolean) => Promise<void>
  /** Picks everything the search and filters match, with the copies that share a row. */
  pickAll: () => Promise<void>
  /** Takes these samples out of the picks, once an action has taken them out of the list. */
  unpick: (ids: number[]) => void
  clearPicked: () => void
}

/** Most rows a Shift-click range reaches; select all has no limit. */
const MAX_RANGE = 5000

const NO_COPIES: ReadonlyMap<number, number[]> = new Map()

/** The samples an action in the list applies to: the picked ones (with their copies after select all), or else the selected
 *  one. For keys that also work where the picks can't be seen, use `keyTargets` (lib/actions). */
export function targetIds(s: Pick<BrowseState, 'picked' | 'pickedCopies' | 'selected'> = useBrowse.getState()): number[] {
  // Once each: a copy can also have been picked by itself, after it took over the row.
  if (s.picked.size > 0) return [...new Set([...s.picked].flatMap((id) => [id, ...(s.pickedCopies.get(id) ?? [])]))]
  return s.selected ? [s.selected.id] : []
}

/** The ones among these samples that select all picked as copies behind another of them, so the list doesn't show them. */
export function copiesBehind(ids: number[], s: Pick<BrowseState, 'picked' | 'pickedCopies'> = useBrowse.getState()): number[] {
  const among = new Set(ids)
  const copies = ids.flatMap((id) => (s.picked.has(id) ? (s.pickedCopies.get(id) ?? []) : []))
  return [...new Set(copies)].filter((id) => among.has(id) && !s.picked.has(id))
}

/** Puts the picks in place. The copies go with the last of them, so picking a row again later is only about that one. */
const withPicks = (picked: Set<number>, pickedCopies: ReadonlyMap<number, number[]>) => ({
  picked,
  pickedCopies: picked.size ? pickedCopies : NO_COPIES
})

/** Rows for these samples (the ones `targetIds` gives), from the pages already loaded where possible. */
export async function targetRows(ids: number[] = targetIds()): Promise<SampleRow[]> {
  const s = useBrowse.getState()
  const wanted = new Set(ids)
  const known = new Map<number, SampleRow>()
  if (s.selected && wanted.has(s.selected.id)) known.set(s.selected.id, s.selected)
  for (const p of Object.values(s.pages)) for (const r of p.rows) if (wanted.has(r.id)) known.set(r.id, r)
  const missing = ids.filter((id) => !known.has(id))
  if (missing.length) for (const r of await api.samples(missing)) known.set(r.id, r)
  return ids.map((id) => known.get(id)).filter((r): r is SampleRow => r != null)
}

export function backendFilters(s: Pick<BrowseState, 'view' | 'text' | 'kind' | 'categories' | 'filters'>): Filters {
  const f: Filters = {
    text: s.text,
    kind: s.kind === 'all' ? null : s.kind,
    categories: s.categories,
    ...s.filters,
    foldCopies: usePrefs.getState().foldCopies
  }
  switch (s.view.type) {
    case 'favorites':
      f.favorites = true
      break
    case 'recent-added':
      f.recent = 'added'
      break
    case 'recent-played':
      f.recent = 'played'
      break
    case 'collection':
      f.collectionId = s.view.id
      break
    case 'folder':
      f.sourceId = s.view.sourceId
      f.dir = s.view.dir
      break
  }
  return f
}

/** Which way a sort starts: dates newest first, everything else A to Z, low to high. */
export function firstDesc(sort: SortKey): boolean {
  return sort === 'added' || sort === 'created'
}

/** The sort the list shows: the recent views put the newest first until another sort is picked. */
function listOrder(s: Pick<BrowseState, 'sort' | 'view' | 'desc' | 'seed'>): { sort: SortKey; desc: boolean; seed: number } {
  if (s.sort === 'relevance' && s.view.type === 'recent-played') return { sort: 'played', desc: false, seed: s.seed }
  if (s.sort === 'relevance' && s.view.type === 'recent-added') return { sort: 'added', desc: true, seed: s.seed }
  return { sort: s.sort, desc: s.desc, seed: s.seed }
}

/** These rows in the order the list shows them (rows it doesn't show go last, as they were), so
 *  actions on several samples, like numbering them, follow what's on screen. */
export async function inListOrder(rows: SampleRow[]): Promise<SampleRow[]> {
  if (rows.length < 2) return rows
  const s = useBrowse.getState()
  // Copies that share a row too: select all picks them along with it.
  const ids = await api.queryIds({ ...backendFilters(s), foldCopies: false }, listOrder(s))
  const at = new Map(ids.map((id, i) => [id, i]))
  return rows
    .map((row, i) => ({ row, i, at: at.get(row.id) ?? ids.length + i }))
    .sort((a, b) => a.at - b.at)
    .map((x) => x.row)
}

export function activeFilterCount(f: AdvancedFilters): number {
  let n = 0
  if (f.bpmMin != null || f.bpmMax != null) n++
  if (f.key) n++
  if (f.durMin != null || f.durMax != null) n++
  if (f.formats.length) n++
  if (f.channels) n++
  if (f.sampleRates.length) n++
  if (f.createdFrom != null || f.createdTo != null) n++
  n += f.tags.length + f.excludeTags.length
  return n
}

const inflight = new Map<string, Promise<void>>()
/** The version from which rows are where they're loaded. Older pages show samples that have since left the list or moved up. */
let settledAt = 0

/** Other views that show sample rows and want favorite/tag changes too. */
export const rowPatchListeners = new Set<(id: number, patch: Partial<SampleRow>) => void>()
let textTimer: number | undefined
let facetsTimer: number | undefined

export const useBrowse = create<BrowseState>((set, get) => {
  const fetchPage = (page: number): Promise<void> => {
    const s = get()
    const key = `${s.queryKey}:${s.version}:${page}`
    const running = inflight.get(key)
    if (running) return running
    const request = loadPage(s, page).finally(() => inflight.delete(key))
    inflight.set(key, request)
    return request
  }

  const loadPage = async (s: BrowseState, page: number) => {
    const { queryKey, version } = s
    try {
      const res = await api.query({ filters: backendFilters(s), ...listOrder(s), offset: page * PAGE_SIZE, limit: PAGE_SIZE })
      if (get().queryKey !== queryKey) return
      set((cur) => {
        const selected = cur.selected ? (res.rows.find((r) => r.id === cur.selected!.id) ?? cur.selected) : null
        return { pages: { ...cur.pages, [page]: { version, rows: res.rows } }, total: res.total, error: null, folded: res.folded, selected }
      })
    } catch (e) {
      if (get().queryKey !== queryKey) return
      // The list says so itself when it has nothing else to show.
      if (get().total == null) set({ error: errorMessage(e) })
      else toast(errorMessage(e))
    }
  }

  const scheduleFacets = () => {
    window.clearTimeout(facetsTimer)
    facetsTimer = window.setTimeout(async () => {
      const s = get()
      const { queryKey } = s
      try {
        const facets = await api.facets(backendFilters(s))
        if (get().queryKey === queryKey) set({ facets })
      } catch {
        /* facets are advisory */
      }
    }, 180)
  }

  const run = () => {
    set((s) => ({
      queryKey: s.queryKey + 1,
      total: null,
      error: null,
      pages: {},
      selectedIndex: -1,
      picked: new Set<number>(),
      pickedCopies: NO_COPIES,
      anchor: -1
    }))
    void fetchPage(0)
    scheduleFacets()
  }

  return {
    view: { type: 'all' },
    text: '',
    kind: 'all',
    categories: [],
    filters: EMPTY_FILTERS,
    sort: 'relevance',
    desc: false,
    seed: 1,

    queryKey: 0,
    version: 0,
    total: null,
    error: null,
    folded: 0,
    pages: {},
    facets: null,

    selectedIndex: -1,
    selected: null,
    picked: new Set<number>(),
    pickedCopies: NO_COPIES,
    anchor: -1,

    setView: (view) => {
      set({ view })
      run()
    },
    setText: (text) => {
      set({ text })
      window.clearTimeout(textTimer)
      textTimer = window.setTimeout(run, 140)
    },
    setKind: (kind) => {
      // MIDI files and samples have categories of their own, so a chip picked on one side goes when crossing over.
      // MIDI files have no channels, format or sample rate either, so those filters would hide every one.
      const crossing = (kind === 'midi') !== (get().kind === 'midi')
      if (!crossing) set({ kind })
      else if (kind !== 'midi') set({ kind, categories: [] })
      else set((s) => ({ kind, categories: [], filters: { ...s.filters, channels: null, formats: [], sampleRates: [] } }))
      run()
    },
    toggleCategory: (category, additive) => {
      const cur = get().categories
      let next: string[]
      if (additive) next = cur.includes(category) ? cur.filter((c) => c !== category) : [...cur, category]
      else next = cur.length === 1 && cur[0] === category ? [] : [category]
      set({ categories: next })
      run()
    },
    setFilters: (patch) => {
      set((s) => ({ filters: { ...s.filters, ...patch } }))
      run()
    },
    resetFilters: () => {
      set({ filters: EMPTY_FILTERS })
      run()
    },
    clearAll: () => {
      set({ filters: EMPTY_FILTERS, categories: [], kind: 'all' })
      run()
    },
    restoreFilters: ({ filters, kind, categories }) => {
      set({ filters, kind, categories })
      run()
    },
    setSort: (sort, desc) => {
      set({ sort, desc: desc ?? false })
      run()
    },
    shuffle: () => {
      set({ sort: 'random', seed: Math.floor(Math.random() * 2 ** 30) })
      run()
    },

    ensureRange: (start, end) => {
      const s = get()
      const last = s.total == null ? start : Math.max(0, s.total - 1)
      for (let p = Math.floor(start / PAGE_SIZE); p <= Math.floor(Math.min(end, last) / PAGE_SIZE); p++) {
        const page = s.pages[p]
        if (!page || page.version !== s.version) void fetchPage(p)
      }
    },

    refresh: () => {
      set((s) => ({ version: s.version + 1, error: null }))
      void fetchPage(0)
      scheduleFacets()
      const sel = get().selected
      if (sel) {
        api.sample(sel.id).then((row) => {
          if (get().selected?.id === sel.id) set({ selected: row })
        })
      }
    },

    settle: async (gone = [], before = get()) => {
      const s = get()
      const left = new Set(gone)
      const was = s.selected
      const list = before.queryKey === s.queryKey && before.selected?.id === was?.id ? before : s
      const keep = was && left.has(was.id) ? neighbour(list, left) : was
      s.unpick(gone)
      settledAt = s.version + 1
      s.refresh()
      if (!was) return
      const place = (index: number) => {
        // A new search, or another sample picked out meanwhile, has its own place.
        const cur = get()
        if (cur.queryKey === s.queryKey && cur.selected?.id === was.id) set({ selected: keep, selectedIndex: index, anchor: index })
      }
      if (!keep) return place(-1)
      try {
        place((await api.queryIds(backendFilters(s), listOrder(s))).indexOf(keep.id))
      } catch (e) {
        toast(errorMessage(e))
      }
    },

    rowAt: (index) => get().pages[Math.floor(index / PAGE_SIZE)]?.rows[index % PAGE_SIZE],

    selectRow: (row, index, opts) => {
      set({ selected: row, selectedIndex: index, anchor: index })
      const play = opts?.play ?? usePrefs.getState().autoplay
      if (play) usePlayer.getState().play(row)
    },

    loadRow: async (index) => {
      const s = get()
      if (s.total == null || index < 0 || index >= s.total) return undefined
      const page = Math.floor(index / PAGE_SIZE)
      const row = s.rowAt(index)
      if (row && s.pages[page].version >= settledAt) return row
      await fetchPage(page)
      return get().rowAt(index)
    },

    selectIndex: async (index, opts) => {
      const row = await get().loadRow(index)
      if (row) get().selectRow(row, index, opts)
    },

    move: (delta, opts) => {
      const s = get()
      if (!s.total) return
      const from = s.selectedIndex < 0 ? (delta > 0 ? -1 : s.total) : s.selectedIndex
      const to = Math.max(0, Math.min(s.total - 1, from + delta))
      if (to !== s.selectedIndex) void s.selectIndex(to, opts)
    },

    patchRow: (id, patch) => {
      rowPatchListeners.forEach((l) => l(id, patch))
      set((s) => {
        const pages: Record<number, Page> = {}
        for (const [k, p] of Object.entries(s.pages)) {
          pages[Number(k)] = p.rows.some((r) => r.id === id) ? { ...p, rows: p.rows.map((r) => (r.id === id ? { ...r, ...patch } : r)) } : p
        }
        return { pages, selected: s.selected?.id === id ? { ...s.selected, ...patch } : s.selected }
      })
    },

    togglePick: (row, index) => {
      const s = get()
      const picked = new Set(s.picked)
      if (picked.delete(row.id)) {
        set({ ...withPicks(picked, s.pickedCopies), anchor: index })
        return
      }
      // A sample selected before the search changed may not be in the list any more; it isn't picked unseen.
      if (picked.size === 0 && s.selected && findLoaded(s, s.selected.id) >= 0) picked.add(s.selected.id)
      picked.add(row.id)
      set({ picked, selected: row, selectedIndex: index, anchor: index })
    },

    togglePickSelected: () => {
      const s = get()
      const at = s.selected ? findLoaded(s, s.selected.id) : -1
      if (!s.selected || at < 0) return
      const picked = new Set(s.picked)
      if (!picked.delete(s.selected.id)) picked.add(s.selected.id)
      set({ ...withPicks(picked, s.pickedCopies), anchor: at })
    },

    pickRange: async (index, add) => {
      const s = get()
      if (s.anchor < 0 || s.total == null) {
        const row = s.rowAt(index)
        if (!add) s.clearPicked()
        if (row) s.selectRow(row, index, { play: false })
        return
      }
      const from = Math.max(0, Math.min(s.anchor, index, s.total - 1))
      const to = Math.min(s.total - 1, Math.max(s.anchor, index), from + MAX_RANGE - 1)
      const { queryKey } = s
      for (let p = Math.floor(from / PAGE_SIZE); p <= Math.floor(to / PAGE_SIZE); p++) {
        const page = get().pages[p]
        if (!page || page.version !== get().version) await fetchPage(p)
      }
      if (get().queryKey !== queryKey) return
      const cur = get()
      const picked = new Set<number>(add ? cur.picked : [])
      for (let i = from; i <= to; i++) {
        const r = get().rowAt(i)
        if (r) picked.add(r.id)
      }
      const row = get().rowAt(index)
      set({ ...withPicks(picked, add ? cur.pickedCopies : NO_COPIES), ...(row ? { selected: row, selectedIndex: index } : {}) })
    },

    pickAll: async () => {
      const s = get()
      const { queryKey } = s
      try {
        const filters = backendFilters(s)
        const [ids, rows] = await Promise.all([api.queryIds(filters, listOrder(s)), api.sharedRows(filters)])
        if (get().queryKey !== queryKey) return
        set(withPicks(new Set(ids), new Map(rows.map(([shown, ...copies]) => [shown, copies]))))
        if (!get().selected && ids.length) void get().selectIndex(0, { play: false })
      } catch (e) {
        toast(errorMessage(e))
      }
    },

    unpick: (ids) => {
      const { picked, pickedCopies } = get()
      const gone = new Set(ids)
      const left = new Set([...picked].filter((id) => !gone.has(id)))
      const copies = new Map([...pickedCopies].map(([id, list]) => [id, list.filter((c) => !gone.has(c))]))
      if (picked.size) set(withPicks(left, copies))
    },

    clearPicked: () => set({ picked: new Set<number>(), pickedCopies: NO_COPIES }),

    replaceRows: (rows) => {
      const fresh = new Map(rows.map((r) => [r.id, r]))
      rows.forEach((r) => rowPatchListeners.forEach((l) => l(r.id, r)))
      set((s) => {
        const pages: Record<number, Page> = {}
        for (const [k, p] of Object.entries(s.pages)) {
          pages[Number(k)] = p.rows.some((r) => fresh.has(r.id)) ? { ...p, rows: p.rows.map((r) => fresh.get(r.id) ?? r) } : p
        }
        return { pages, selected: s.selected ? (fresh.get(s.selected.id) ?? s.selected) : null }
      })
    },

    toggleFavorite: (row) => {
      const favorite = !row.favorite
      get().patchRow(row.id, { favorite })
      api
        .setFavorite([row.id], favorite)
        .then(() => {
          void useLibrary.getState().refreshStats()
          if (get().view.type === 'favorites') get().refresh()
        })
        .catch((e) => {
          get().patchRow(row.id, { favorite: !favorite })
          toast(errorMessage(e))
        })
    }
  }
})

/** Where a sample sits among the loaded rows, or -1. */
function findLoaded(s: BrowseState, id: number): number {
  for (const [k, p] of Object.entries(s.pages)) {
    const i = p.rows.findIndex((r) => r.id === id)
    if (i >= 0) return Number(k) * PAGE_SIZE + i
  }
  return -1
}

/** The first loaded row after the selected one that isn't among `gone`, or else the last one before it. */
function neighbour(s: BrowseState, gone: Set<number>): SampleRow | null {
  if (s.selectedIndex < 0) return null
  // The rows this state had: `rowAt` gives the ones on screen now.
  const rowAt = (index: number) => s.pages[Math.floor(index / PAGE_SIZE)]?.rows[index % PAGE_SIZE]
  for (const step of [1, -1]) {
    let i = s.selectedIndex + step
    let row = rowAt(i)
    while (row && gone.has(row.id)) row = rowAt((i += step))
    if (row) return row
  }
  return null
}

/** Kick off the first query. */
export function startBrowsing() {
  useBrowse.getState().setView({ type: 'all' })
}
