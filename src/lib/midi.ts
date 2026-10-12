// MIDI files in the library: the list's piano roll, drum names, lengths in bars, and the facts the preview shows.

import { noteLabel } from "./theory";
import type { ClipView, DrumRole, SampleRow } from "./types";

/** In the order of `DrumRole::ALL` in midi.rs, which the roll's drum bytes count in. */
export const DRUM_ROLES: DrumRole[] = ["kick", "snare", "clap", "hat", "openHat", "perc", "cymbal"];

export const DRUM_LABELS: Record<DrumRole, string> = {
  kick: "Kick",
  snare: "Snare",
  clap: "Clap",
  hat: "Hat",
  openHat: "Open hat",
  perc: "Perc",
  cymbal: "Cymbal",
};

/** Lane labels where there's no room for the names. */
export const DRUM_INITIALS: Record<DrumRole, string> = {
  kick: "K",
  snare: "S",
  clap: "C",
  hat: "H",
  openHat: "OH",
  perc: "P",
  cymbal: "Cy",
};

/** One note of the list's piano roll, placed in fractions of the clip. */
export interface RollNote {
  start: number;
  length: number;
  /** The MIDI note; unused for drums. */
  key: number;
  drum: DrumRole | null;
  velocity: number;
}

/** The list's piano roll from a row's `roll`. Mirrors `roll` in src-tauri/src/midi.rs: four bytes a note (start and
 *  length in 255ths of the clip, the note or 0x80 + the drum, velocity). */
export function parseRoll(b64: string | null): RollNote[] {
  if (!b64) return [];
  let bytes: string;
  try {
    bytes = atob(b64);
  } catch {
    return [];
  }
  const out: RollNote[] = [];
  for (let i = 0; i + 3 < bytes.length; i += 4) {
    const what = bytes.charCodeAt(i + 2);
    const drum = what & 0x80 ? (DRUM_ROLES[what & 0x7f] ?? "perc") : null;
    out.push({
      start: bytes.charCodeAt(i) / 255,
      length: bytes.charCodeAt(i + 1) / 255,
      key: drum ? 0 : what,
      drum,
      velocity: bytes.charCodeAt(i + 3),
    });
  }
  return out;
}

export function isMidi(row: Pick<SampleRow, "kind">): boolean {
  return row.kind === "midi";
}

/** "4 bars", "1 bar", "2.5 bars" for a MIDI file; "" until it's been read. */
export function barsText(row: Pick<SampleRow, "beats" | "barBeats">): string {
  if (row.beats == null) return "";
  const bars = Math.round((row.beats / (row.barBeats || 4)) * 100) / 100;
  return `${bars} ${bars === 1 ? "bar" : "bars"}`;
}

/** Drum sounds a MIDI file plays, in kit order. */
export function drumsIn(notes: { drum: DrumRole | null }[]): DrumRole[] {
  const used = new Set(notes.flatMap((n) => (n.drum ? [n.drum] : [])));
  return DRUM_ROLES.filter((r) => used.has(r));
}

/** The facts line for a MIDI file: "MIDI · 4 bars · 32 notes · C3–G4", "MIDI · 4 bars · 64 hits", and the tracks or
 *  channels when there's more than one. Until the notes are read, just the length. */
export function midiFacts(row: Pick<SampleRow, "beats" | "barBeats">, clip: ClipView | null): string[] {
  const facts = ["MIDI", barsText(row)];
  if (clip) {
    const melodic = clip.notes.filter((n) => !n.drum);
    const hits = clip.notes.length - melodic.length;
    if (melodic.length) {
      facts.push(`${melodic.length.toLocaleString("en-US")} ${melodic.length === 1 ? "note" : "notes"}`);
      const keys = melodic.map((n) => n.key);
      const lo = Math.min(...keys);
      const hi = Math.max(...keys);
      facts.push(lo === hi ? noteLabel(lo) : `${noteLabel(lo)}–${noteLabel(hi)}`);
    }
    if (hits) facts.push(`${hits.toLocaleString("en-US")} ${hits === 1 ? "hit" : "hits"}`);
    if (!clip.notes.length) facts.push("no notes");
    if (clip.tracks > 1) facts.push(`${clip.tracks} tracks`);
    else if (clip.channels > 1) facts.push(`${clip.channels} channels`);
  }
  return facts.filter(Boolean);
}

/** Seconds per beat at the tempo a MIDI file plays at on its own, which is what playback positions count in. */
export function secondsPerBeat(row: Pick<SampleRow, "bpm" | "duration" | "beats">): number {
  if (row.bpm) return 60 / row.bpm;
  if (row.duration && row.beats) return row.duration / row.beats;
  return 0.5;
}
