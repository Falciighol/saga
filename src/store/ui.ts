import { create } from 'zustand'
import { api, errorMessage } from '../lib/api'
import type { SlowDrive } from '../lib/types'
import { useBrowse } from './browse'
import { useEditor } from './editor'
import { stopNotes, stopProgression } from './lab'
import { usePlayer } from './player'
import { usePrefs } from './prefs'
import { useSimilar } from './similar'
import { useSlicer } from './slicer'
import { stopPattern } from './slicerPlay'
import { toast } from './toasts'

export type MainView = 'list' | 'map' | 'lab' | 'slicer' | 'duplicates'

interface UiState {
  /** The browser shows samples as a list, as the sound map or by their duplicates, or the Lab or the Slicer is open. */
  view: MainView
  /** The window is the compact mini player. */
  mini: boolean
  /** The library folder whose excluded samples a dialog offers to bring back, or null. */
  excludedOf: number | null
  openExcluded: (sourceId: number | null) => void
  /** The slow drive a dialog says how to move samples off, or null. */
  slowDrive: SlowDrive | null
  openSlowDrive: (drive: SlowDrive | null) => void
  setView: (view: MainView) => void
  toggleView: () => void
  toggleLab: () => void
  toggleSlicer: () => void
  setMini: (mini: boolean) => void
  setOnTop: (onTop: boolean) => void
}

/** Silences the Lab. Its chords and progression have no controls outside it. */
function stopLab() {
  stopProgression()
  stopNotes()
}

/** Ends what the view being left was doing, so it doesn't carry on unseen or sound over the next one. */
function leaveView(view: MainView) {
  usePlayer.getState().stop()
  if (view === 'lab') stopLab()
  // Find by recording lives on the map.
  if (view === 'map' && useSimilar.getState().recording) useSimilar.getState().cancelRecording()
  if (view === 'slicer') {
    stopPattern()
    useSlicer.setState({ picking: false, pointing: null })
  }
}

/** Whether the list is on screen, and the picked samples with it. Anywhere else, keys act on the sample on show, never on
 *  picks nobody can see. */
export function listOnScreen(): boolean {
  const { view, mini } = useUi.getState()
  return view === 'list' && !mini && useEditor.getState().openId == null
}

/** Whether the Duplicates view is on screen. The list behind it keeps its folder or collection, which nothing there is about. */
export function duplicatesOnScreen(): boolean {
  const { view, mini } = useUi.getState()
  return view === 'duplicates' && !mini && useEditor.getState().openId == null
}

export const useUi = create<UiState>((set, get) => ({
  view: 'list',
  mini: false,
  excludedOf: null,
  openExcluded: (excludedOf) => set({ excludedOf }),
  slowDrive: null,
  openSlowDrive: (slowDrive) => set({ slowDrive }),
  setView: (view) => {
    if (view !== get().view) leaveView(get().view)
    useEditor.getState().close()
    // The sound map is made of sounds; MIDI files aren't on it, so it opens on all samples.
    if (view === 'map' && useBrowse.getState().kind === 'midi') useBrowse.getState().setKind('all')
    set({ view })
  },
  toggleView: () => get().setView(get().view === 'map' ? 'list' : 'map'),
  toggleLab: () => get().setView(get().view === 'lab' ? 'list' : 'lab'),
  toggleSlicer: () => get().setView(get().view === 'slicer' ? 'list' : 'slicer'),
  setMini: (mini) => {
    if (mini) {
      useEditor.getState().close()
      // The preview carries on into the mini player, which has a player but no Lab or Slicer.
      if (get().view === 'lab') stopLab()
      stopPattern()
    }
    set({ mini })
    api.setWindowMode(mini, usePrefs.getState().miniOnTop).catch((e) => toast(errorMessage(e)))
  },
  setOnTop: (onTop) => {
    usePrefs.getState().set({ miniOnTop: onTop })
    if (get().mini) api.setWindowMode(true, onTop).catch((e) => toast(errorMessage(e)))
  }
}))
