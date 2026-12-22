import { create } from 'zustand'
import { api, errorMessage } from '../lib/api'
import { useBrowse } from './browse'
import { useEditor } from './editor'
import { stopNotes, stopProgression } from './lab'
import { usePlayer } from './player'
import { usePrefs } from './prefs'
import { useSimilar } from './similar'
import { toast } from './toasts'

export type MainView = 'list' | 'map' | 'lab'

interface UiState {
  /** The browser shows samples as a list or as the sound map, or the Lab is open. */
  view: MainView
  /** The window is the compact mini player. */
  mini: boolean
  setView: (view: MainView) => void
  toggleView: () => void
  toggleLab: () => void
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
}

export const useUi = create<UiState>((set, get) => ({
  view: 'list',
  mini: false,
  setView: (view) => {
    if (view !== get().view) leaveView(get().view)
    useEditor.getState().close()
    // The sound map is made of sounds; MIDI files aren't on it, so it opens on all samples.
    if (view === 'map' && useBrowse.getState().kind === 'midi') useBrowse.getState().setKind('all')
    set({ view })
  },
  toggleView: () => get().setView(get().view === 'map' ? 'list' : 'map'),
  toggleLab: () => get().setView(get().view === 'lab' ? 'list' : 'lab'),
  setMini: (mini) => {
    if (mini) {
      useEditor.getState().close()
      // The preview carries on into the mini player, which has a player but no Lab.
      if (get().view === 'lab') stopLab()
    }
    set({ mini })
    api.setWindowMode(mini, usePrefs.getState().miniOnTop).catch((e) => toast(errorMessage(e)))
  },
  setOnTop: (onTop) => {
    usePrefs.getState().set({ miniOnTop: onTop })
    if (get().mini) api.setWindowMode(true, onTop).catch((e) => toast(errorMessage(e)))
  }
}))
