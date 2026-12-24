import { create } from 'zustand'
import { api, errorMessage } from '../lib/api'
import { placeName, samePlace } from '../lib/folders'
import type { MoveRequest, MoveResult, Place } from '../lib/types'
import { backendFilters, useBrowse } from './browse'
import { useDuplicates } from './duplicates'
import { useLibrary } from './library'
import { usePrefs } from './prefs'
import { useRecord } from './record'
import { toast } from './toasts'
import { useUi } from './ui'

interface MoveState {
  /** The samples the Move dialog is about, or null when it's closed. */
  ids: number[] | null
  /** The file's name when there's only one, for the title. */
  name: string | null
  /** The folder it opens on: the one the samples were dropped on. */
  to: Place | null
  open: (ids: number[], name: string | null, to: Place | null) => void
  close: () => void
}

export const useMove = create<MoveState>((set) => ({
  ids: null,
  name: null,
  to: null,
  open: (ids, name, to) => set({ ids, name, to }),
  close: () => set({ ids: null, name: null, to: null })
}))

/** Folders the dialog remembers. */
const RECENT = 5

const files = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'file' : 'files'}`

/** Shows samples where they are now. In a folder's list, or a search that found them by their folder, they may be gone; the next
 *  one is then the next in the list as it was `before`. */
async function showMoved(ids: number[], before: ReturnType<typeof useBrowse.getState>) {
  const browse = useBrowse.getState()
  const [rows, listed] = await Promise.all([api.samples(ids), api.queryIds(backendFilters(browse))])
  const shown = new Set(listed)
  browse.replaceRows(rows)
  browse.unpick(ids)
  // A take saved to the library shows in the Record panel too.
  useRecord.getState().refreshRows()
  // Its sets go by the folders the copies are in. The folder watcher won't say so: the library already knows the new place.
  if (useUi.getState().view === 'duplicates') void useDuplicates.getState().load()
  await Promise.all([
    useLibrary.getState().refresh(),
    browse.settle(
      ids.filter((id) => !shown.has(id)),
      before
    )
  ])
}

const moved = (result: MoveResult) => result.outcomes.filter((o) => !o.error)

function reportFailed(result: MoveResult) {
  const failed = result.outcomes.filter((o) => o.error)
  if (failed.length) toast(`Couldn't move ${failed.length === 1 ? `“${failed[0].name}”` : files(failed.length)}: ${failed[0].error}`)
}

/** Moves files to a folder of the library (made first with `isNew`), with Undo. */
export async function moveFiles(moves: MoveRequest[], to: Place, isNew: boolean) {
  const before = useBrowse.getState()
  const result = await api.moveSamples(moves, isNew ? to : null)
  const done = moved(result)
  reportFailed(result)
  if (!done.length) return
  // A new folder by the name the drive gave it, which is the one the folder list has.
  const place = result.madeFolder ?? to
  const prefs = usePrefs.getState()
  prefs.set({ moveFolders: [place, ...prefs.moveFolders.filter((p) => !samePlace(p, place))].slice(0, RECENT) })
  const what = done.length === 1 ? `“${done[0].name}”` : files(done.length)
  toast(`Moved ${what} to “${placeName(place, useLibrary.getState().sources)}”`, 'info', {
    label: 'Undo',
    run: () => void undoMove(result).catch((e) => toast(errorMessage(e)))
  })
  await showMoved(
    done.map((o) => o.id),
    before
  )
}

async function undoMove(result: MoveResult) {
  const before = useBrowse.getState()
  const back = moved(result).map(({ id, sourceId, dir, name }) => ({ id, sourceId, dir, name }))
  const undone = await api.undoMove(back, result.madeFolder)
  const done = moved(undone)
  reportFailed(undone)
  if (done.length) toast(`Put ${done.length === 1 ? `“${done[0].name}”` : files(done.length)} back`, 'info')
  await showMoved(
    back.map((m) => m.id),
    before
  )
}
