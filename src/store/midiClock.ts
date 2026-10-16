import { create } from 'zustand'
import { api } from '../lib/api'
import { fmtBpm } from '../lib/format'
import type { ClockStatus, DawTempo, MidiClock } from '../lib/types'
import { clampBpm, useProject } from './project'

// Following your DAW's tempo: Saga listens to the MIDI clock a DAW sends, and the project tempo follows it. The choice
// belongs to the backend (the `midi_clock` setting, so Saga listens from startup); this keeps a copy for the UI.

interface MidiClockState {
  /** Null until loaded. */
  clock: MidiClock | null
  /** The ports clock can come in on, by name. */
  ports: string[]
  /** Saga can make its own port (macOS). */
  ownPort: boolean
  /** Whether the DAW's clock is coming in, for Settings and the mark on the project tempo. */
  status: ClockStatus
  /** Asks the backend again, which also finds ports plugged in or apps opened since. */
  load: () => Promise<void>
  /** Only for `setMidiClock` in lib/actions, which also tells the backend. */
  setClock: (clock: MidiClock) => void
  /** The `daw-clock` event. */
  onStatus: (status: ClockStatus) => void
}

/** Counts changes, so an answer that left before one doesn't undo it. */
let changes = 0
/** The same for the status, which events keep current. */
let heard = 0

export const useMidiClock = create<MidiClockState>((set) => ({
  clock: null,
  ports: [],
  ownPort: false,
  status: { state: 'off', bpm: null },

  load: async () => {
    const [asked, askedHeard] = [changes, heard]
    try {
      const r = await api.midiInputs()
      set({
        ports: r.ports,
        ownPort: r.ownPort,
        ...(asked === changes && { clock: r.current }),
        ...(askedHeard === heard && { status: r.status })
      })
    } catch {
      // Harmless: following stays as it was in the UI, and the next look asks again.
    }
  },

  setClock: (clock) => {
    changes++
    set({ clock })
  },

  onStatus: (status) => {
    heard++
    set({ status })
  }
}))

/** The `daw-tempo` event: the project tempo follows the DAW's, while that's on. */
export function followDawTempo({ bpm }: DawTempo) {
  // Before Settings has loaded the choice, the backend's word goes: it only sends while following. After it's turned
  // off, a tempo that was already on its way is dropped.
  if (useMidiClock.getState().clock?.follow === false) return
  const next = clampBpm(bpm)
  // The same tempo again (the DAW started over) changes nothing, so nothing playing renders again.
  if (useProject.getState().bpm !== next) useProject.getState().set({ bpm: next })
}

/** What's heard of the DAW's clock, in a sentence, for Settings and the mark on the project tempo. */
export function clockSummary({ state, bpm }: ClockStatus): string {
  const tempo = bpm != null ? `${fmtBpm(bpm)} BPM` : null
  switch (state) {
    case 'off':
      return "Saga can't listen for clock on this port. Is it connected?"
    case 'waiting':
      return "Waiting for your DAW's clock. Your DAW sends it only while it plays, and only once it's set up to."
    case 'running':
      return tempo ? `Following your DAW at ${tempo}.` : "Hearing your DAW's clock. Its tempo comes through in a couple of beats."
    case 'stopped':
      return tempo
        ? `Your DAW stopped at ${tempo}. Saga follows it again when it plays.`
        : 'Your DAW stopped before its tempo was clear. Let it play for a couple of beats.'
  }
}
