import { create } from 'zustand'
import { api } from '../lib/api'
import type { MidiOutput } from '../lib/types'

// MIDI out: whether MIDI files go to another app (your DAW) instead of playing on Saga's sounds. The choice belongs to
// the backend (the `midi_output` setting, so Saga's own port is there from startup); this keeps a copy for the UI.

interface MidiOutState {
  /** Null until loaded. */
  output: MidiOutput | null
  /** The ports MIDI can go out to, by name. */
  ports: string[]
  /** Saga can make its own port (macOS). */
  ownPort: boolean
  /** Asks the backend again, which also finds ports plugged in or apps opened since. */
  load: () => Promise<void>
  /** Only for `setMidiOutput` in lib/actions, which also tells the backend. */
  setOutput: (output: MidiOutput) => void
}

/** Counts changes, so an answer that left before one doesn't undo it. */
let changes = 0

export const useMidiOut = create<MidiOutState>((set) => ({
  output: null,
  ports: [],
  ownPort: false,

  load: async () => {
    const asked = changes
    try {
      const r = await api.midiOutputs()
      set(asked === changes ? { output: r.current, ports: r.ports, ownPort: r.ownPort } : { ports: r.ports, ownPort: r.ownPort })
    } catch {
      // Harmless: MIDI out stays as it was in the UI, and the next look asks again.
    }
  },

  setOutput: (output) => {
    changes++
    set({ output })
  }
}))

/** The name of the port Saga makes, as DAWs list it. Mirrors `PORT_NAME` in midi_out.rs. */
export const OWN_PORT_NAME = 'Saga'

/** "Channel 1", or what keeping the file's own channels is called. */
export function channelLabel(channel: number | null): string {
  return channel == null ? "The file's own channels" : `Channel ${channel}`
}

/** Whether turning MIDI out on needs a port picked first: Windows can't make one for Saga. */
export function needsPort(s: Pick<MidiOutState, 'output' | 'ownPort'>): boolean {
  return !s.ownPort && s.output?.port == null
}
