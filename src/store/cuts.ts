import { api, errorMessage } from '../lib/api'
import { addCut, cutAt, leavesSound, MIN_CUT, type Cut } from '../lib/cuts'
import type { Edit } from '../lib/processing'
import type { SampleRow } from '../lib/types'
import { useEditor } from './editor'
import { editFor, useEdits } from './project'
import { toast } from './toasts'

/** What a cut changes: the cuts, and the region it was made from. */
type Snapshot = Pick<Edit, 'cuts' | 'regionStart' | 'regionEnd'>

/** Steps back and forward through each sample's cuts. For this session, like the edits themselves. */
const history = new Map<number, { past: Snapshot[]; future: Snapshot[] }>()

function snapshot(id: number): Snapshot {
  const { cuts, regionStart, regionEnd } = editFor(id)
  return { cuts, regionStart, regionEnd }
}

/** Notes how things are, so the change about to happen can be undone. */
function remember(id: number) {
  const past = history.get(id)?.past ?? []
  history.set(id, { past: [...past, snapshot(id)], future: [] })
}

/** Applies new cuts as one undo step. False, with a toast, when nothing would be left of the sample. */
function commit(row: SampleRow, cuts: Cut[], region?: Pick<Edit, 'regionStart' | 'regionEnd'>): boolean {
  if (!leavesSound(cuts, row.duration ?? 0)) {
    toast("Couldn't cut that out: nothing would be left of the sample")
    return false
  }
  remember(row.id)
  useEdits.getState().update(row.id, { cuts, ...region })
  return true
}

/** The cut selected in the editor, if there is one. */
function selectedCut(row: SampleRow): { cut: Cut; index: number } | null {
  const index = useEditor.getState().cut
  const cut = index == null ? undefined : editFor(row.id).cuts[index]
  return cut ? { cut, index: index! } : null
}

const middle = (c: Cut) => (c.start + c.end) / 2

/**
 * `⌫` and `⇧⌫`: cuts out or silences the selected region, or turns the selected cut into the other kind. A region made
 * into a cut goes away, so what plays next is the whole sample with the change in it.
 */
export function cutSelection(row: SampleRow, silence: boolean) {
  const edit = editFor(row.id)
  const picked = selectedCut(row)
  if (picked?.cut.silence === silence) return
  if (!picked && edit.regionStart == null && edit.regionEnd == null) {
    toast('Drag across the waveform to select a part first', 'info')
    return
  }
  const duration = row.duration ?? 0
  const cut = picked ? { ...picked.cut, silence } : { start: edit.regionStart ?? 0, end: edit.regionEnd ?? duration, silence }
  const cuts = addCut(edit.cuts, cut)
  if (commit(row, cuts, picked ? undefined : { regionStart: null, regionEnd: null })) useEditor.getState().setCut(cutAt(cuts, middle(cut)))
}

/** Puts back what a cut took away. */
export function restoreCut(row: SampleRow, index: number) {
  commit(
    row,
    editFor(row.id).cuts.filter((_, i) => i !== index)
  )
  useEditor.getState().setCut(null)
}

/** Starts dragging one end of a cut. Call what it returns with each new time; the whole drag is one undo step. */
export function resizeCut(row: SampleRow, index: number, edge: 'start' | 'end'): (seconds: number) => void {
  const before = editFor(row.id).cuts
  const cut = before[index]
  // Others it's dragged over come back when it's dragged away again, so every step starts from how it was.
  const others = before.filter((_, i) => i !== index)
  let remembered = false
  return (seconds) => {
    const t = Math.max(0, Math.min(row.duration ?? 0, seconds))
    const next = edge === 'start' ? { ...cut, start: Math.min(t, cut.end - MIN_CUT) } : { ...cut, end: Math.max(t, cut.start + MIN_CUT) }
    const cuts = addCut(others, next)
    if (!leavesSound(cuts, row.duration ?? 0)) return
    if (!remembered) remember(row.id)
    remembered = true
    useEdits.getState().update(row.id, { cuts })
    useEditor.getState().setCut(cutAt(cuts, middle(next)))
  }
}

/** Cuts out the dead air before and after the sound. They're ordinary cuts: resize or restore them like any other. */
export async function trimSilence(row: SampleRow) {
  try {
    const bounds = await api.soundBounds(row.id)
    if (useEditor.getState().openId !== row.id) return
    if (!bounds) {
      toast('This sample is silent all the way through', 'info')
      return
    }
    const duration = row.duration ?? 0
    const before = editFor(row.id).cuts
    let cuts = before
    if (bounds.start >= MIN_CUT) cuts = addCut(cuts, { start: 0, end: bounds.start, silence: false })
    // The end of a file too long to listen to all of isn't known.
    const heardAll = bounds.heard > duration - 0.05
    if (heardAll && duration - bounds.end >= MIN_CUT) cuts = addCut(cuts, { start: bounds.end, end: duration, silence: false })
    if (JSON.stringify(cuts) === JSON.stringify(before)) {
      toast('No silence to trim at the start or end', 'info')
      return
    }
    commit(row, cuts)
  } catch (e) {
    toast(errorMessage(e))
  }
}

/** Steps back through cuts, silences, resizes and restores (`forward` steps on again). Other edits stay as they are. */
export function undoCut(row: SampleRow, forward = false) {
  const steps = history.get(row.id)
  const from = forward ? steps?.future : steps?.past
  const to = from?.[from.length - 1]
  if (!steps || !from || !to) return
  const rest = from.slice(0, -1)
  const now = snapshot(row.id)
  history.set(row.id, forward ? { past: [...steps.past, now], future: rest } : { past: rest, future: [...steps.future, now] })
  useEditor.getState().setCut(null)
  useEdits.getState().update(row.id, to)
}

/** Drops every edit to a sample, its cuts and their undo steps included. */
export function revertEdits(row: SampleRow) {
  history.delete(row.id)
  useEditor.getState().setCut(null)
  useEdits.getState().reset(row.id)
}
