import { startDrag } from '@crabnebula/tauri-plugin-drag'
import { open } from '@tauri-apps/plugin-dialog'
import { openUrl, revealItemInDir } from '@tauri-apps/plugin-opener'
import {
  AudioLines,
  Copy,
  Drum,
  Files,
  FolderInput,
  FolderMinus,
  FolderOutput,
  FolderSearch,
  FolderPlus,
  Gauge,
  KeyRound,
  ListMinus,
  Music2,
  Pause,
  PenLine,
  Play,
  Plus,
  Star,
  Trash2,
  X
} from 'lucide-react'
import { create } from 'zustand'
import { useMenu, type MenuItem } from '../components/Menu'
import { useConfirm, usePrompt } from '../components/Prompt'
import { SimilarIcon } from '../components/ui'
import { backendFilters, copiesBehind, EMPTY_FILTERS, targetIds, targetRows, useBrowse } from '../store/browse'
import { useDuplicates } from '../store/duplicates'
import { useLab } from '../store/lab'
import { useLibrary } from '../store/library'
import { useMidiClock } from '../store/midiClock'
import { useMidiOut } from '../store/midiOut'
import { useMove } from '../store/move'
import { useEditor } from '../store/editor'
import { playerPosition, shouldLoop, usePlayer } from '../store/player'
import { usePrefs } from '../store/prefs'
import { isTake, useRecord } from '../store/record'
import { useSimilar } from '../store/similar'
import { useSoundMap } from '../store/soundmap'
import { duplicatesOnScreen, listOnScreen, useUi } from '../store/ui'
import { toast, UNDO_FOR, useToasts } from '../store/toasts'
import { api, errorMessage, type SynthPreset } from './api'
import { fmtBytes } from './format'
import { placePath, samePlace } from './folders'
import { DRUM_LABELS, DRUM_ROLES } from './midi'
import { computeProcessing } from './processing'
import { fileFor } from './renders'
import { editFor, useProject } from '../store/project'
import { modKey, revealLabel } from './platform'
import { keyName } from './keys'
import { useRename } from '../components/Rename'
import { COLLECTION_COLORS } from './theme'
import type {
  CopiesLeft,
  DrumRole,
  KeepCopy,
  KeptCopies,
  KeyChange,
  KitSlot,
  MidiClock,
  MidiOutput,
  Place,
  RemovalInfo,
  SampleRow,
  SourceInfo,
  TempoChange
} from './types'
import { whenSlow } from './wait'

// ---- dragging samples out to a DAW or Finder ----

let dragIconPath: string | null = null

export async function initDragIcon() {
  try {
    dragIconPath = await api.dragIcon()
  } catch {
    dragIconPath = null
  }
}

/**
 * True while one of our own files is being dragged, so drops back onto the window aren't mistaken
 * for new folders. `ids` are the samples behind it: a render's path isn't in the library, so a drop
 * on a collection adds these instead of looking the paths up. `rendering`: several samples are being rendered before their
 * drag can start.
 */
export const useDragState = create<{ internal: boolean; ids: number[]; rendering: boolean }>(() => ({
  internal: false,
  ids: [],
  rendering: false
}))

export function dragOut(paths: string[], ids: number[] = []) {
  if (!dragIconPath || paths.length === 0) return
  useDragState.setState({ internal: true, ids })
  startDrag({ item: paths, icon: dragIconPath }, () => useDragState.setState({ internal: false, ids: [] })).catch((e) => {
    useDragState.setState({ internal: false, ids: [] })
    toast(`Couldn't start the drag: ${errorMessage(e)}`)
  })
}

/** Drags what you hear: the original, or (with sync, key matching or edits) a render of it. An unsaved take is
 *  saved first, while the mouse is held, because the DAW project will refer to its file. */
export function dragSample(row: SampleRow) {
  if (isTake(row)) {
    void useRecord
      .getState()
      .save(row.id, { quiet: true })
      .then((saved) => saved && !isTake(saved) && dragSample(saved))
    return
  }
  const p = computeProcessing(row, useProject.getState(), editFor(row.id))
  if (!p.processed) {
    dragOut([row.path], [row.id])
    return
  }
  // Renders are cached, so this is usually instant; a fresh one takes a moment while the mouse is held.
  fileFor(row, p, true)
    .then((path) => dragOut([path], [row.id]))
    .catch((e) => toast(`Couldn't render: ${errorMessage(e)}`))
}

/** Drags several samples at once, each as you'd hear it. Renders are made first, while the mouse is held. */
export function dragSamples(rows: SampleRow[]) {
  const online = rows.filter((r) => r.online)
  if (online.length <= 1) {
    if (online[0]) dragSample(online[0])
    return
  }
  const project = useProject.getState()
  const files = online.map((row) => {
    const p = computeProcessing(row, project, editFor(row.id))
    return p.processed ? fileFor(row, p, true) : Promise.resolve(row.path)
  })
  whenSlow(Promise.all(files), (rendering) => useDragState.setState({ rendering }))
    .then((paths) =>
      dragOut(
        paths,
        online.map((r) => r.id)
      )
    )
    .catch((e) => toast(`Couldn't render: ${errorMessage(e)}`))
}

/** Drags the picked samples. Copies of the same sound would only land on top of each other, so each row goes once, unlike in the
 *  other things done to what select all picked. */
export async function dragPicked() {
  try {
    dragSamples(await targetRows([...useBrowse.getState().picked]))
  } catch (e) {
    toast(errorMessage(e))
  }
}

// ---- tempo and key set by hand ----

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

/** "1 sample", "1,204 samples". */
export function count(n: number, one: string): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : `${one}s`}`
}

/** Asks where a library folder is now, after the user copied or moved it themselves, and points Saga at it. Saga moves nothing.
 *  A place that shows the wait and the outcome itself passes `show`; elsewhere, toasts do. */
export async function changeLocation(source: SourceInfo, show?: (busy: boolean) => void) {
  const picked = await open({ directory: true, title: `Where is “${source.name}” now?` })
  if (typeof picked === 'string') await pointAt(source, picked, false, show)
}

async function pointAt(source: SourceInfo, path: string, acceptMissing: boolean, show?: (busy: boolean) => void) {
  const looking = `Looking for the samples of “${source.name}” in the new place. Saga says when it's done.`
  const showLooking = (waiting: boolean) => {
    if (waiting) return toast(looking, 'info')
    const { toasts, dismiss } = useToasts.getState()
    toasts.filter((t) => t.message === looking).forEach((t) => dismiss(t.id))
  }
  show?.(true)
  try {
    // A scan that's under way goes first, which can take a while on the slow drive someone is moving away from.
    const { changed, found, missing } = await whenSlow(
      api.changeSourceLocation(source.id, path, acceptMissing),
      show ? () => {} : showLooking
    )
    if (!changed) {
      useConfirm.getState().ask({
        title: `${missing.toLocaleString('en-US')} of ${count(found + missing, 'sample')} ${missing === 1 ? "isn't" : "aren't"} in that folder`,
        body: `If you go on, ${missing === 1 ? 'it leaves' : 'they leave'} your library, along with any favorites, tags and places in collections. If the folder is still being copied, wait until that's done and try again.`,
        confirm: 'Change location',
        danger: true,
        onConfirm: () => void pointAt(source, path, true, show)
      })
      return
    }
    await useLibrary.getState().refresh()
    useBrowse.getState().refresh()
    if (!show) toast(`Saga now finds “${source.name}” in ${path}`, 'info')
  } catch (e) {
    toast(errorMessage(e))
  } finally {
    show?.(false)
  }
}

/** Takes a library folder out of Saga, after saying what goes with it. There's no Undo: a folder that's added again starts from nothing. */
export function askToRemoveSource(source: SourceInfo) {
  const samples = source.count && `Its ${count(source.count, 'sample')} ${source.count === 1 ? 'leaves' : 'leave'}`
  useConfirm.getState().ask({
    title: `Remove “${source.name}” from your library?`,
    body: (
      <div className="flex flex-col gap-2">
        <p>
          {samples || 'It leaves'} your library, along with any favorites, tags, places in collections, and tempos or keys you set. Adding
          the folder again won't bring those back.
        </p>
        <p>The files stay where they are. If you only moved the folder, use Change location… instead.</p>
      </div>
    ),
    confirm: 'Remove',
    danger: true,
    onConfirm: async () => {
      if (!(await useLibrary.getState().removeSource(source.id))) return
      const { view, setView, refresh } = useBrowse.getState()
      if (view.type === 'folder' && view.sourceId === source.id) setView({ type: 'all' })
      else refresh()
    }
  })
}

/** "1 copy", "9 copies". */
export const countCopies = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'copy' : 'copies'}`

/**
 * Clears the filters, the one-shot/loop switch and the categories, but not the search text, with Undo. The filter bar
 * and the filter panel both call it, so "Clear filters" means the same thing in both.
 */
export function clearFilters() {
  const { filters, kind, categories, clearAll, restoreFilters } = useBrowse.getState()
  clearAll()
  toast('Filters cleared', 'info', { label: 'Undo', run: () => restoreFilters({ filters, kind, categories }) })
}

/** Sets tempo and/or key on these samples and shows the change everywhere they're listed. */
export async function applyValues(ids: number[], change: { tempo?: TempoChange; key?: KeyChange }) {
  if (!ids.length) return
  try {
    const rows = await api.setSampleValues(ids, change)
    useBrowse.getState().replaceRows(rows)
    // Filters and facets count keys and tempos.
    useBrowse.getState().refresh()
    if (ids.length > 1) toast(`Updated ${count(rows.length, 'sample')}`, 'info')
  } catch (e) {
    toast(errorMessage(e))
  }
}

/** Key choices for these samples: any major or minor key, a root note, none, or back to what Saga found. */
export function keySubmenu(ids: number[], rows: SampleRow[] = []): MenuItem[] {
  const one = rows.length === 1 ? rows[0] : null
  const is = (pc: number, mode: number) => one != null && one.keyPc === pc && one.keyMode === mode
  const set = (pc: number, mode: 0 | 1 | 2) => () => void applyValues(ids, { key: { to: 'key', pc, mode } })
  const anyByHand = rows.length === 0 || rows.some((r) => r.keySource === 'user')
  return [
    {
      label: 'Major',
      submenu: Array.from({ length: 12 }, (_, pc) => ({ label: keyName(pc, 0), checked: is(pc, 0), onSelect: set(pc, 0) }))
    },
    {
      label: 'Minor',
      submenu: Array.from({ length: 12 }, (_, pc) => ({ label: keyName(pc, 1), checked: is(pc, 1), onSelect: set(pc, 1) }))
    },
    {
      label: 'Root note',
      submenu: Array.from({ length: 12 }, (_, pc) => ({ label: NOTE_NAMES[pc], checked: is(pc, 2), onSelect: set(pc, 2) }))
    },
    'separator',
    {
      label: 'No key',
      checked: one?.keySource === 'user' && one.keyPc == null,
      onSelect: () => void applyValues(ids, { key: { to: 'noKey' } })
    },
    { label: 'Use what Saga found', disabled: !anyByHand, onSelect: () => void applyValues(ids, { key: { to: 'detected' } }) }
  ]
}

/** Asks for a tempo to give these samples. */
export function askTempo(ids: number[], initial?: number | null) {
  usePrompt.getState().ask({
    title: ids.length > 1 ? `Tempo for ${count(ids.length, 'sample')}` : 'Tempo',
    placeholder: 'e.g. 124 or 123.45',
    initial: initial ? String(Math.round(initial * 100) / 100) : '',
    confirm: 'Set tempo',
    onSubmit: (value) => {
      const bpm = Number(value.replace(',', '.').replace(/\s*bpm$/i, ''))
      if (!Number.isFinite(bpm) || bpm < 20 || bpm > 999) {
        toast('Enter a tempo between 20 and 999 BPM')
        return
      }
      void applyValues(ids, { tempo: { to: 'bpm', bpm } })
    }
  })
}

export function tempoSubmenu(ids: number[], rows: SampleRow[] = []): MenuItem[] {
  const one = rows.length === 1 ? rows[0] : null
  const anyByHand = rows.length === 0 || rows.some((r) => r.bpmSource === 'user')
  const items: MenuItem[] = [{ label: 'Set tempo…', onSelect: () => askTempo(ids, one?.bpm) }]
  if (one?.bpm) {
    const bpm = one.bpm
    items.push(
      // "Set to", because unlike the preview's "Play at half time" these change the tempo Saga keeps for the sample.
      {
        label: `Set to half (${Math.round(bpm * 50) / 100})`,
        onSelect: () => void applyValues(ids, { tempo: { to: 'bpm', bpm: bpm / 2 } })
      },
      {
        label: `Set to double (${Math.round(bpm * 200) / 100})`,
        onSelect: () => void applyValues(ids, { tempo: { to: 'bpm', bpm: bpm * 2 } })
      }
    )
  }
  items.push(
    'separator',
    {
      label: 'No tempo',
      checked: one?.bpmSource === 'user' && one.bpm == null,
      onSelect: () => void applyValues(ids, { tempo: { to: 'noTempo' } })
    },
    { label: 'Use what Saga found', disabled: !anyByHand, onSelect: () => void applyValues(ids, { tempo: { to: 'detected' } }) }
  )
  return items
}

/** Opens the project key picker in the title bar, for controls that need a project key and don't have one yet. */
export function askProjectKey() {
  window.dispatchEvent(new Event(OPEN_PROJECT_KEY))
}

/** The window event `askProjectKey` sends; the title bar's KeyControl opens on it. */
export const OPEN_PROJECT_KEY = 'saga:open-project-key'

/** The samples ⌘R, ⌫ and ⌘⌫ apply to: the picked ones while the list shows them, or else the selected one. */
export function keyTargets(): number[] {
  if (listOnScreen()) return targetIds()
  const { selected } = useBrowse.getState()
  return selected ? [selected.id] : []
}

/** Opens the rename dialog for the picked samples, or the selected one. */
export async function renameTargets() {
  try {
    const rows = await targetRows(keyTargets())
    if (rows.length) await useRename.getState().open(rows)
  } catch (e) {
    toast(errorMessage(e))
  }
}

/** Favorites every picked sample. */
async function favoriteAll(ids: number[]) {
  try {
    await api.setFavorite(ids, true)
    void useLibrary.getState().refreshStats()
    useBrowse.getState().refresh()
  } catch (e) {
    toast(errorMessage(e))
  }
}

/** The right-click menu when several samples are picked: what applies to all of them. */
export function pickedMenu(): MenuItem[] {
  const browse = useBrowse.getState()
  const ids = targetIds(browse)
  const view = browse.view
  return [
    { label: 'Key', icon: <KeyRound size={14} />, submenu: keySubmenu(ids) },
    { label: 'Tempo', icon: <Gauge size={14} />, submenu: tempoSubmenu(ids) },
    {
      label: `Rename ${count(ids.length, 'file')}…`,
      icon: <PenLine size={14} />,
      hint: `${modKey}R`,
      onSelect: () => void renameTargets()
    },
    'separator',
    { label: 'Add to favorites', icon: <Star size={14} />, onSelect: () => void favoriteAll(ids) },
    { label: 'Add to collection', icon: <FolderPlus size={14} />, submenu: collectionSubmenu(ids) },
    ...(view.type === 'collection' ? inCollectionItems(view.id, ids) : []),
    'separator',
    { label: 'Clear picks', icon: <X size={14} />, hint: 'Esc', onSelect: () => browse.clearPicked() },
    'separator',
    ...leaveItems(ids)
  ]
}

/** The selection bar's ⋯ menu: what takes the picked samples out of the open collection, the library or their folder. */
export function moreMenu(): MenuItem[] {
  const { view } = useBrowse.getState()
  const ids = targetIds()
  return [...(view.type === 'collection' ? [...inCollectionItems(view.id, ids), 'separator' as const] : []), ...leaveItems(ids)]
}

/** For samples in the open collection: into another one, or out of this one. */
function inCollectionItems(collectionId: number, ids: number[]): MenuItem[] {
  return [
    { label: 'Move to collection', icon: <FolderInput size={14} />, submenu: moveSubmenu(collectionId, ids) },
    {
      label: 'Remove from this collection',
      icon: <ListMinus size={14} />,
      hint: '⌫',
      onSelect: () => void removeFromCollection(collectionId, ids)
    }
  ]
}

/** Out of the library or its folder: left out of Saga with the file where it is, or the file itself to another folder or the Trash. */
function leaveItems(ids: number[], online = true): MenuItem[] {
  return [
    { label: 'Exclude from library', icon: <FolderMinus size={14} />, onSelect: () => void excludeSamples(ids) },
    {
      label: 'Move to folder…',
      icon: <FolderOutput size={14} />,
      hint: `${modKey}⇧M`,
      disabled: !online,
      onSelect: () => void askToMove(ids)
    },
    {
      label: 'Move to Trash…',
      danger: true,
      icon: <Trash2 size={14} />,
      hint: `${modKey}⌫`,
      disabled: !online,
      onSelect: () => void askToTrash(ids)
    }
  ]
}

// ---- common sample actions ----

/** Turns looping on or off for this kind of sample (loops or one-shots). Turning it on stops Play next,
 *  which would otherwise keep the sample from repeating. */
export function toggleLoop(row: SampleRow) {
  const next = !shouldLoop(row)
  usePrefs.getState().set({ ...(row.kind === 'oneshot' ? { loopShots: next } : { loopLoops: next }), ...(next ? { playNext: false } : {}) })
  const player = usePlayer.getState()
  if (player.id === row.id) player.setLooping(next)
}

/** Turns Play next on or off. A loop that's repeating now plays to its end and moves on. */
export function setPlayNext(on: boolean) {
  usePrefs.getState().set({ playNext: on })
  const player = usePlayer.getState()
  if (player.row && player.status !== 'idle') player.setLooping(shouldLoop(player.row))
}

/** Rows to look past for one whose drive is connected before giving up. */
const NEXT_LOOKAHEAD = 200

/** With Play next on, plays the sample after the one that just ended: the next row of the list, or of
 *  Similar sounds on the map. Does nothing when you've since selected another sample or opened the editor. */
export async function playNextAfter(id: number | null) {
  if (!usePrefs.getState().playNext || id == null || usePlayer.getState().id !== id || useEditor.getState().openId != null) return
  const ui = useUi.getState()
  if (ui.view === 'map' && !ui.mini) {
    const similar = useSimilar.getState()
    if (similar.items[similar.index]?.row.id !== id) return
    const next = similar.items.findIndex((x, i) => i > similar.index && x.row.online)
    if (next >= 0) similar.select(next, { play: true })
    return
  }
  // There you compare one sound with its copies, and the list behind it has nothing to do with that.
  if (duplicatesOnScreen()) return
  const browse = useBrowse.getState()
  // A take previewed from the Record panel isn't in the list, so there's no next one.
  if (browse.selected?.id !== id || browse.total == null || browse.selectedIndex < 0) return
  const from = browse.selectedIndex
  for (let i = from + 1; i < Math.min(browse.total, from + 1 + NEXT_LOOKAHEAD); i++) {
    const row = await browse.loadRow(i)
    // Something else was played or selected while the next page loaded.
    if (useBrowse.getState().selected?.id !== id || usePlayer.getState().id !== id) return
    if (!row) return
    if (row.online) {
      useBrowse.getState().selectRow(row, i, { play: true })
      return
    }
  }
}

/** What Find similar, the editor and the key finder say about a MIDI file: they work from the sound. */
export const NOT_FOR_MIDI = 'Not for MIDI files yet'

/** Opens the editor on a sample; a MIDI file has nothing for it to edit yet. */
export function openEditor(row: SampleRow) {
  if (row.kind === 'midi') toast(NOT_FOR_MIDI, 'info')
  else useEditor.getState().open(row.id)
}

/** The voice MIDI files' notes play on; one that's playing changes at once. */
export function setMidiVoice(preset: SynthPreset) {
  usePrefs.getState().set({ midiVoice: preset })
  // Harmless if it fails: the next MIDI file played takes the setting anyway.
  api.setMidiVoice(preset).catch(() => {})
}

/** Plays the sample again from where it is, so a MIDI file picks up a new drum kit. */
function replayIfPlaying(row: SampleRow) {
  const s = usePlayer.getState()
  if (s.id === row.id && s.status === 'playing') s.play(row, playerPosition(s))
}

/** Sets the one-shot a drum sound plays in MIDI previews (null: Saga's choice). Returns the kit as it is now. */
export async function setMidiKit(role: DrumRole, sampleId: number | null): Promise<KitSlot[] | null> {
  try {
    const slots = await api.setMidiKit(role, sampleId)
    const playing = usePlayer.getState().row
    if (playing?.kind === 'midi') replayIfPlaying(playing)
    return slots
  } catch (e) {
    toast(errorMessage(e))
    return null
  }
}

/**
 * Sends MIDI files to another app (your DAW) instead of playing them on Saga's sounds, or back, or changes the port or
 * channel. A MIDI file that's playing carries on from where it is, the new way. Returns whether it was taken up.
 */
export async function setMidiOutput(change: Partial<MidiOutput>): Promise<boolean> {
  const before = useMidiOut.getState().output ?? { enabled: false, port: null, channel: 1 }
  const next = { ...before, ...change }
  // Read before the change: switching over stops the file in the engine, and the player hears of that soon after.
  const player = usePlayer.getState()
  const switching = next.enabled !== before.enabled && player.row?.kind === 'midi' && player.status === 'playing'
  useMidiOut.getState().setOutput(next)
  try {
    await api.setMidiOutput(next)
  } catch (e) {
    useMidiOut.getState().setOutput(before)
    toast(errorMessage(e))
    return false
  }
  if (switching && player.row) player.play(player.row, playerPosition(player))
  return true
}

/**
 * Makes the project tempo follow your DAW's MIDI clock, or stop, or listens on another port. The tempo itself arrives
 * as `daw-tempo` events (`followDawTempo`). Returns whether it was taken up.
 */
export async function setMidiClock(change: Partial<MidiClock>): Promise<boolean> {
  const before = useMidiClock.getState().clock ?? { follow: false, port: null }
  const next = { ...before, ...change }
  useMidiClock.getState().setClock(next)
  try {
    await api.setMidiClock(next)
  } catch (e) {
    useMidiClock.getState().setClock(before)
    toast(errorMessage(e))
    return false
  }
  return true
}

/** "Use for MIDI drums ›" on a one-shot: the drum sound it plays when MIDI files preview. */
export function midiDrumsSubmenu(row: SampleRow): MenuItem[] {
  return DRUM_ROLES.map((role) => ({
    label: DRUM_LABELS[role],
    onSelect: () =>
      void setMidiKit(role, row.id).then(
        (slots) => slots && toast(`${row.name} plays the ${DRUM_LABELS[role].toLowerCase()} in MIDI files`, 'info')
      )
  }))
}

/** Opens a Lab tool on this sample: the key finder, or the tuner for a one-shot. */
export function openInLab(row: SampleRow, index: number, tool: 'finder' | 'tempo') {
  useBrowse.getState().selectRow(row, index, { play: false })
  if (useUi.getState().mini) useUi.getState().setMini(false)
  useLab.getState().set(tool === 'finder' ? { tool, finderSource: 'sample' } : { tool })
  useUi.getState().setView('lab')
}

/** Shows the sound map with the samples that sound most like this one. An unsaved take isn't on the map, so it's
 *  compared the way a dropped file is. */
export function findSimilar(row: SampleRow) {
  if (row.kind === 'midi') {
    toast(NOT_FOR_MIDI, 'info')
    return
  }
  if (useUi.getState().mini) useUi.getState().setMini(false)
  useUi.getState().setView('map')
  if (isTake(row)) useSimilar.getState().fromFile(row.path, 'Unsaved take')
  else useSimilar.getState().find(row)
}

export async function reveal(path: string) {
  try {
    await revealItemInDir(path)
  } catch (e) {
    toast(errorMessage(e))
  }
}

/** Opens a web page in the default browser. */
export async function openLink(url: string) {
  try {
    await openUrl(url)
  } catch (e) {
    toast(errorMessage(e))
  }
}

export async function copyText(text: string, what = 'Path') {
  try {
    await navigator.clipboard.writeText(text)
    toast(`${what} copied`, 'info')
  } catch {
    toast("Couldn't copy to the clipboard")
  }
}

export async function addToCollection(collectionId: number, ids: number[]) {
  try {
    await api.addToCollection(collectionId, ids)
    await useLibrary.getState().refreshCollections()
    const name = useLibrary.getState().collections.find((c) => c.id === collectionId)?.name
    toast(`Added to ${name ?? 'collection'}`, 'info')
  } catch (e) {
    toast(errorMessage(e))
  }
}

/** Shows a collection as it is after samples left it (`gone`) or came back. */
async function showCollection(collectionId: number, gone: number[] = []) {
  const browse = useBrowse.getState()
  const open = browse.view.type === 'collection' && browse.view.id === collectionId
  await Promise.all([useLibrary.getState().refreshCollections(), browse.settle(open ? gone : [])])
}

/** These samples and their copies in the same collection, which share their rows while the list folds copies: left behind, a copy
 *  would take the row's place, as if nothing had happened. */
async function withCopiesIn(collectionId: number, ids: number[]): Promise<number[]> {
  // The whole collection, whatever the search and filters leave of it.
  const all = {
    view: { type: 'collection' as const, id: collectionId },
    text: '',
    kind: 'all' as const,
    categories: [],
    filters: EMPTY_FILTERS
  }
  const rows = await api.sharedRows(backendFilters(all))
  const going = new Set(ids)
  for (const row of rows) if (row.some((id) => going.has(id))) row.forEach((id) => going.add(id))
  return [...going]
}

/** "3 samples", or "1 sample and a copy" when copies went along. */
function withCopies(n: number, copies: number): string {
  return `${count(n, 'sample')}${copies ? ` and ${copies === 1 ? 'a copy' : `${copies.toLocaleString('en-US')} copies`}` : ''}`
}

/** Takes samples out of a collection (the files and the rest of the library aren't touched), with Undo. */
export async function removeFromCollection(collectionId: number, ids: number[]) {
  if (!ids.length) return
  try {
    const going = await withCopiesIn(collectionId, ids)
    await api.removeFromCollection(collectionId, going)
    await showCollection(collectionId, going)
    const name = useLibrary.getState().collections.find((c) => c.id === collectionId)?.name
    toast(`Removed ${withCopies(ids.length, going.length - ids.length)} from ${name ?? 'the collection'}`, 'info', {
      label: 'Undo',
      run: () =>
        void api
          .addToCollection(collectionId, going)
          .then(() => showCollection(collectionId))
          .catch((e) => toast(errorMessage(e)))
    })
  } catch (e) {
    toast(errorMessage(e))
  }
}

/** Moves samples from one collection to another, with Undo. */
async function moveToCollection(from: number, to: number, ids: number[]) {
  if (!ids.length) return
  try {
    const going = await withCopiesIn(from, ids)
    const added = await api.moveToCollection(from, to, going)
    await showCollection(from, going)
    const name = useLibrary.getState().collections.find((c) => c.id === to)?.name
    toast(`Moved ${withCopies(ids.length, going.length - ids.length)} to ${name ?? 'the collection'}`, 'info', {
      label: 'Undo',
      // Back in first, so a sample is never in neither. Ones that were in the other collection before stay there.
      run: () =>
        void api
          .addToCollection(from, going)
          .then(() => api.removeFromCollection(to, added))
          .then(() => showCollection(to, added))
          .catch((e) => toast(errorMessage(e)))
    })
  } catch (e) {
    toast(errorMessage(e))
  }
}

/** The other collections, for moving samples out of this one. */
function moveSubmenu(from: number, ids: number[]): MenuItem[] {
  const others = useLibrary.getState().collections.filter((c) => c.id !== from)
  return [
    ...others.map<MenuItem>((c) => ({
      label: c.name,
      icon: <span className="block h-2 w-2 rounded-full" style={{ background: c.color }} />,
      onSelect: () => void moveToCollection(from, c.id, ids)
    })),
    ...(others.length ? (['separator'] as MenuItem[]) : []),
    { label: 'New collection…', icon: <Plus size={14} />, onSelect: () => newCollection([], (id) => moveToCollection(from, id, ids)) }
  ]
}

// ---- taking samples out of the library ----

/** Shows the library as it is after samples left it (`gone`) or came back, everywhere they're listed. */
export async function showLibrary(gone: number[] = []) {
  const player = usePlayer.getState()
  if (player.id != null && gone.includes(player.id)) player.stop()
  const { view, mini } = useUi.getState()
  if (gone.length) useSimilar.getState().drop(gone)
  else useSimilar.getState().refresh()
  if (view === 'map' && !mini) void useSoundMap.getState().load()
  if (view === 'duplicates') void useDuplicates.getState().load()
  await Promise.all([useLibrary.getState().refresh(), useBrowse.getState().settle(gone)])
}

/** "2 copies": how many samples have this one's audio, itself included. */
export const copiesText = (row: SampleRow) => `${(row.copies + 1).toLocaleString('en-US')} copies`

/** A menu of where a sample's copies are. Choosing one shows its file in Finder or Explorer. `keyboard` puts focus in the menu. */
export async function showCopies(row: SampleRow, at: { x: number; y: number }, keyboard = false) {
  try {
    const copies = await api.sampleCopies(row.id)
    const others = copies.filter((c) => c.id !== row.id)
    if (!others.length) {
      toast(`“${row.name}” is the only one left`, 'info')
      useBrowse.getState().refresh()
      return
    }
    const { sources } = useLibrary.getState()
    // The names only matter when they aren't all the same.
    const renamed = copies.some((c) => c.name !== row.name || c.ext !== row.ext)
    const item = (c: SampleRow): MenuItem => ({
      label: placePath(c, sources),
      icon: <FolderSearch size={14} />,
      hint: c.online ? (renamed ? `${c.name}.${c.ext}` : undefined) : 'Not connected',
      disabled: !c.online,
      onSelect: () => void reveal(c.path)
    })
    const items: MenuItem[] = [
      { label: 'This one', heading: true },
      item(row),
      { label: others.length === 1 ? 'Its copy' : 'Its copies', heading: true },
      ...others.map(item),
      // Nothing to go to from there.
      ...(useUi.getState().view === 'duplicates' && !useUi.getState().mini
        ? []
        : (['separator', { label: 'See in Duplicates', icon: <Files size={14} />, onSelect: () => showInDuplicates(row) }] as MenuItem[]))
    ]
    useMenu.getState().open(at.x, at.y, items, undefined, keyboard)
  } catch (e) {
    toast(errorMessage(e))
  }
}

/** Opens the Duplicates view at the sound this sample is a copy of. */
function showInDuplicates(row: SampleRow) {
  const ui = useUi.getState()
  if (ui.mini) ui.setMini(false)
  ui.setView('duplicates')
  void useDuplicates.getState().showSound(row.id)
}

/** Says that copies stay when these samples go (to the folder `to`, if they move), or null when none of them has one. */
export function copiesNote({ samples, place }: CopiesLeft, of: number, to: Place | null = null): string | null {
  if (!samples) return null
  const where = place ? `in ${placePath(place, useLibrary.getState().sources)}` : 'elsewhere in your library'
  const there = samePlace(place, to)
  if (of === 1) return place ? `A copy of it ${there ? 'is already' : 'stays'} ${where}.` : `Copies of it stay ${where}.`
  const who = samples === of ? 'Each of them' : `${samples.toLocaleString('en-US')} of them`
  return samples === 1 || samples === of
    ? `${who} has a copy that ${there ? 'is already' : 'stays'} ${where}.`
    : `${who} have copies that ${there ? 'are already' : 'stay'} ${where}.`
}

/** Lists samples with the same audio as one row, or each on its own. The picks go, since some may be on rows that aren't there now. */
export function setFoldCopies(foldCopies: boolean) {
  usePrefs.getState().set({ foldCopies })
  useBrowse.getState().clearPicked()
  void useBrowse.getState().settle()
}

/** Leaves samples out of the library, with Undo. Their files stay where they are, and so does everything Saga knows about them. */
export async function excludeSamples(ids: number[]) {
  if (!ids.length) return
  try {
    const [first] = ids.length === 1 ? await targetRows(ids) : []
    const left = await api.copiesLeft(ids)
    await api.excludeSamples(ids, true)
    await showLibrary(ids)
    // A copy takes its place in the list, which would look as if nothing happened.
    const next = copiesNote(left, ids.length) ?? `Bring ${first ? 'it' : 'them'} back from the library folder's menu.`
    toast(`Excluded ${first ? `“${first.name}”` : count(ids.length, 'sample')}. ${next}`, 'info', {
      label: 'Undo',
      run: () => void includeSamples(ids)
    })
  } catch (e) {
    toast(errorMessage(e))
  }
}

/** Lets excluded samples back into the library. Returns whether it worked. */
export async function includeSamples(ids: number[]): Promise<boolean> {
  try {
    await api.excludeSamples(ids, false)
    await showLibrary()
    return true
  } catch (e) {
    toast(errorMessage(e))
    return false
  }
}

/** Opens the Move dialog for these samples' files, on the folder they were dropped on if there is one. */
export async function askToMove(ids: number[], to: Place | null = null) {
  if (!ids.length) return
  try {
    const [first] = ids.length === 1 ? await targetRows(ids) : []
    if (isTake(first)) toast('Save this take first. Then you can move it.', 'info')
    else if (first && !first.online) toast("Its drive isn't connected, so it can't move")
    else useMove.getState().open(ids, first ? `${first.name}.${first.ext}` : null, to)
  } catch (e) {
    toast(errorMessage(e))
  }
}

/** How big the files are, and what trashing them means for projects that use them. */
const sizeNote = ({ files, bytes }: RemovalInfo) =>
  files === 1
    ? `It's ${fmtBytes(bytes)}. A DAW project that uses it will show it as missing until you put it back from the Trash.`
    : `That's ${fmtBytes(bytes)}. A DAW project that uses one of them will show it as missing until you put it back from the Trash.`

const offlineNote = (offline: number) =>
  `${offline.toLocaleString('en-US')} more ${offline === 1 ? "is on a drive that isn't connected and stays" : "are on drives that aren't connected and stay"} put.`

/** What the dialog says goes with the files, of which `copies` can't be seen in the list. */
function trashNotes(info: RemovalInfo, copies: number): string[] {
  const { files, favorites, inCollections, offline } = info
  const one = files === 1
  const marks = one
    ? [favorites && 'one of your favorites', inCollections && 'in a collection']
    : [
        favorites && `${favorites.toLocaleString('en-US')} ${favorites === 1 ? 'is a favorite' : 'are favorites'}`,
        inCollections && `${inCollections.toLocaleString('en-US')} ${inCollections === 1 ? 'is' : 'are'} in collections`
      ]
  const marked = marks.filter(Boolean).join(' and ')
  return [
    sizeNote(info),
    ...(copies
      ? [
          `${copies.toLocaleString('en-US')} of these files ${copies === 1 ? 'is a copy that shares' : 'are copies that share'} a row with another one in the list.`
        ]
      : []),
    ...(marked ? [`${one ? "It's " : ''}${marked}. Saga won't remember that if you put ${one ? 'it' : 'them'} back later.`] : []),
    ...(offline ? [offlineNote(offline)] : [])
  ]
}

/** Asks before moving these samples' files to the Trash, and says what goes with them. An unsaved take goes the way it
 *  does from the Record panel, without asking. */
export async function askToTrash(ids: number[]) {
  if (!ids.length) return
  const behind = copiesBehind(ids)
  try {
    const [first] = ids.length === 1 ? await targetRows(ids) : []
    if (isTake(first)) {
      useRecord.getState().remove(ids)
      return
    }
    const [info, left] = await Promise.all([api.removalInfo(ids), api.copiesLeft(ids)])
    if (!info.files) {
      if (info.offline) toast(`${info.offline === 1 ? "Its drive isn't" : "Their drives aren't"} connected, so nothing was moved`)
      return
    }
    // Like the other counts, only of the files that would go.
    const copies = info.offline && behind.length ? (await api.samples(behind)).filter((r) => r.online).length : behind.length
    const what = first ? `“${first.name}.${first.ext}”` : count(info.files, 'file')
    useConfirm.getState().ask({
      title: `Move ${what} to the Trash?`,
      body: (
        <div className="flex flex-col gap-2">
          {[...trashNotes(info, copies), copiesNote(left, ids.length)].filter(Boolean).map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
      ),
      confirm: 'Move to Trash',
      danger: true,
      onConfirm: () => void moveToTrash(ids, first?.name)
    })
  } catch (e) {
    toast(errorMessage(e))
  }
}

/** Hides the samples now and moves their files once the time for Undo is up. Quitting before that leaves them in the library. */
async function moveToTrash(ids: number[], name?: string) {
  try {
    const held = await api.holdForTrash(ids)
    if (!held.length) return
    const timer = window.setTimeout(() => void finishTrash(held), UNDO_FOR)
    toast(`Moved ${name ? `“${name}”` : count(held.length, 'file')} to the Trash`, 'info', {
      label: 'Undo',
      run: () => {
        window.clearTimeout(timer)
        void api
          .releaseFromTrash(held)
          .then(() => showLibrary())
          .catch((e) => toast(errorMessage(e)))
      }
    })
    await showLibrary(held)
  } catch (e) {
    toast(errorMessage(e))
  }
}

async function finishTrash(held: number[]) {
  try {
    const { failed } = await api.trashSamples(held)
    // A take saved to the library shows in the Record panel too.
    useRecord.getState().refreshRows()
    if (!failed.length) return
    const what = failed.length === 1 ? `“${failed[0]}”` : count(failed.length, 'file')
    toast(`Couldn't move ${what} to the Trash, so ${failed.length === 1 ? "it's" : "they're"} back in your library`)
    await showLibrary()
  } catch (e) {
    toast(errorMessage(e))
  }
}

// ---- the Duplicates view ----

/** Asks before the copies that weren't chosen in the Duplicates view go to the Trash. */
export async function askToTrashCopies() {
  const going = [...useDuplicates.getState().choices.values()].flat()
  if (!going.length) return
  try {
    const info = await api.removalInfo(going)
    if (!info.files) {
      toast("The drives they are on aren't connected, so nothing was moved")
      return
    }
    const notes = [
      `${info.files === 1 ? 'The copy you keep stays' : 'The copies you keep stay'} where ${info.files === 1 ? 'it is, and takes' : 'they are, and take'} over the favorites, tags, collections, and any tempo or key you set.`,
      sizeNote(info),
      ...(info.offline ? [offlineNote(info.offline)] : [])
    ]
    useConfirm.getState().ask({
      title: `Move ${countCopies(info.files)} to the Trash?`,
      body: (
        <div className="flex flex-col gap-2">
          {notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
      ),
      confirm: 'Move to Trash',
      danger: true,
      onConfirm: () => void removeCopies(true)
    })
  } catch (e) {
    toast(errorMessage(e))
  }
}

/** Takes the copies that weren't chosen in the Duplicates view out of the library, or with `trash` hides them now and moves their
 *  files once the time for Undo is up. The kept ones take over what they were marked with. */
export async function removeCopies(trash: boolean) {
  const choices = [...useDuplicates.getState().choices].map(([keep, gone]) => ({ keep, gone }))
  if (!choices.length || useDuplicates.getState().removing) return
  // Every file is checked before it goes, which takes a while for many of them on a slow drive.
  useDuplicates.setState({ removing: true })
  try {
    const kept = await api.keepCopies(choices, trash)
    const { gone, stayed } = kept
    const why = `because ${stayed === 1 ? 'its file, or the one you keep,' : 'their files, or the ones you keep,'} changed or can't be reached`
    if (!gone.length) {
      toast(`${stayed === 1 ? 'The copy' : 'The copies'} stayed, ${why}`)
      return
    }
    const timer = trash ? window.setTimeout(() => void finishTrash(gone), UNDO_FOR) : undefined
    const done = trash
      ? `Moved ${countCopies(gone.length)} to the Trash`
      : `Excluded ${countCopies(gone.length)}. Bring ${gone.length === 1 ? 'it' : 'them'} back from the library folder's menu`
    toast(stayed ? `${done}. ${stayed.toLocaleString('en-US')} stayed, ${why}` : done, 'info', {
      label: 'Undo',
      run: () => {
        window.clearTimeout(timer)
        void undoRemoveCopies(kept, choices, trash).catch((e) => toast(errorMessage(e)))
      }
    })
    // The preview goes on with the copy that's still there.
    const selected = useBrowse.getState().selected?.id
    const instead = selected != null && gone.includes(selected) ? choices.find((c) => c.gone.includes(selected))?.keep : undefined
    if (instead != null) await useDuplicates.getState().select(instead, { play: false })
    await showGiven(kept)
    await showLibrary(gone)
  } catch (e) {
    toast(errorMessage(e))
  } finally {
    useDuplicates.setState({ removing: false })
  }
}

async function undoRemoveCopies(kept: KeptCopies, choices: KeepCopy[], trash: boolean) {
  await api.undoKeepCopies(kept, trash)
  useDuplicates.getState().restore(choices)
  await showGiven(kept)
  await showLibrary()
}

/** Shows what the kept copies took over, or lost again, wherever they're listed. */
async function showGiven({ given }: KeptCopies) {
  if (given.length) useBrowse.getState().replaceRows(await api.samples(given.map((g) => g.id)))
}

/** Asks for a name and makes a collection, with these samples in it. `then` does something else with it instead. */
export function newCollection(withIds: number[] = [], then?: (id: number) => Promise<void>) {
  usePrompt.getState().ask({
    title: 'New collection',
    placeholder: 'e.g. Go-to kicks',
    confirm: 'Create',
    onSubmit: async (name) => {
      try {
        const existing = useLibrary.getState().collections.length
        const id = await api.createCollection(name, COLLECTION_COLORS[existing % COLLECTION_COLORS.length].hex)
        if (withIds.length) await api.addToCollection(id, withIds)
        await useLibrary.getState().refreshCollections()
        await then?.(id)
      } catch (e) {
        toast(errorMessage(e))
      }
    }
  })
}

export function collectionSubmenu(ids: number[], memberOf: number[] = []): MenuItem[] {
  const collections = useLibrary.getState().collections
  return [
    ...collections.map<MenuItem>((c) => ({
      label: c.name,
      checked: memberOf.includes(c.id),
      icon: <span className="block h-2 w-2 rounded-full" style={{ background: c.color }} />,
      onSelect: () => void addToCollection(c.id, ids)
    })),
    ...(collections.length ? (['separator'] as MenuItem[]) : []),
    { label: 'New collection…', icon: <Plus size={14} />, onSelect: () => newCollection(ids) }
  ]
}

export function sampleMenu(row: SampleRow, index: number): MenuItem[] {
  const browse = useBrowse.getState()
  const player = usePlayer.getState()
  const playing = player.id === row.id && player.status === 'playing'
  const view = browse.view
  const midi = row.kind === 'midi'
  return [
    {
      label: playing ? 'Pause' : 'Play',
      icon: playing ? <Pause size={14} /> : <Play size={14} />,
      hint: 'Space',
      onSelect: () => {
        browse.selectRow(row, index, { play: false })
        player.toggle(row)
      }
    },
    {
      label: row.favorite ? 'Remove from favorites' : 'Add to favorites',
      icon: <Star size={14} />,
      hint: 'F',
      onSelect: () => browse.toggleFavorite(row)
    },
    // Both listen to the sound, which a MIDI file doesn't have.
    { label: 'Find similar sounds', icon: <SimilarIcon size={14} />, hint: 'G', disabled: midi, onSelect: () => findSimilar(row) },
    { label: 'Find its key', icon: <Music2 size={14} />, disabled: midi, onSelect: () => openInLab(row, index, 'finder') },
    ...(row.kind === 'oneshot'
      ? [
          { label: 'Tune it to the key', icon: <AudioLines size={14} />, onSelect: () => openInLab(row, index, 'tempo') } as MenuItem,
          { label: 'Use for MIDI drums', icon: <Drum size={14} />, submenu: midiDrumsSubmenu(row) } as MenuItem
        ]
      : []),
    { label: 'Add to collection', icon: <FolderPlus size={14} />, submenu: collectionSubmenu([row.id]) },
    'separator',
    { label: 'Key', icon: <KeyRound size={14} />, submenu: keySubmenu([row.id], [row]) },
    { label: 'Tempo', icon: <Gauge size={14} />, submenu: tempoSubmenu([row.id], [row]) },
    { label: 'Rename…', icon: <PenLine size={14} />, hint: `${modKey}R`, onSelect: () => useRename.getState().open([row]) },
    // Duplicates is about the whole library, whichever collection the list behind it shows.
    ...(view.type === 'collection' && !duplicatesOnScreen() ? inCollectionItems(view.id, [row.id]) : []),
    'separator',
    { label: revealLabel(), icon: <FolderSearch size={14} />, hint: `${modKey}⇧R`, onSelect: () => void reveal(row.path) },
    ...(row.copies
      ? [
          {
            label: `Show ${copiesText(row)}`,
            icon: <Files size={14} />,
            // The menu is still open here, so this one takes its place.
            onSelect: () => {
              const { x, y } = useMenu.getState().menu!
              void showCopies(row, { x, y }, document.activeElement?.matches(':focus-visible'))
            }
          } as MenuItem
        ]
      : []),
    { label: 'Copy path', icon: <Copy size={14} />, onSelect: () => void copyText(row.path) },
    // An unsaved take isn't in the library yet, and has its own Delete.
    ...(isTake(row) ? [] : (['separator', ...leaveItems([row.id], row.online)] as MenuItem[]))
  ]
}
