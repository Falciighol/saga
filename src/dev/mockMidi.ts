// Dev-only MIDI files for the mock backend: chords, melodies, bass lines, arps and drum patterns, each with the
// notes `midi_clip` returns and the list roll the real backend stores. Never bundled into the app.

import { DRUM_ROLES } from "../lib/midi";
import { keyName } from "../lib/keys";
import type { ClipNote, ClipView, DrumRole, KitSlot, SampleRow } from "../lib/types";

type Part = "Chords" | "Melody" | "Bass" | "Arp" | "Drums";

const PACK = "Cinematic MIDI Vol.1";
const PATH = "/Users/me/Splice/sounds";
/** Root and mode of the keys the files are in. */
const KEYS: [number, 0 | 1][] = [
  [9, 1],
  [0, 0],
  [2, 1],
  [7, 0],
  [4, 1],
  [5, 0],
];
const MINOR = [0, 2, 3, 5, 7, 8, 10];
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
/** General MIDI drum notes for each drum sound. Mirrors `DrumRole::of` in midi.rs. */
const GM: Record<DrumRole, number> = { kick: 36, snare: 38, clap: 39, hat: 42, openHat: 46, perc: 45, cymbal: 49 };

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function note(start: number, length: number, key: number, velocity: number, drum: DrumRole | null = null): ClipNote {
  return { start, length, key, velocity: Math.round(velocity), drum };
}

/** Notes for one part over `bars` bars of 4/4, in `pc`'s key. */
function notesFor(part: Part, pc: number, mode: 0 | 1, bars: number, r: () => number): ClipNote[] {
  const steps = mode === 1 ? MINOR : MAJOR;
  const degree = (d: number, octave: number) => 12 * (octave + 1) + pc + steps[((d % 7) + 7) % 7] + 12 * Math.floor(d / 7);
  const prog = mode === 1 ? [0, 5, 2, 6] : [0, 4, 5, 3];
  const out: ClipNote[] = [];
  for (let bar = 0; bar < bars; bar++) {
    const root = prog[bar % 4];
    const t = bar * 4;
    switch (part) {
      case "Chords":
        for (const d of [0, 2, 4]) out.push(note(t, 3.9, degree(root + d, 3), 80 + r() * 20));
        out.push(note(t, 3.9, degree(root, 2), 90));
        break;
      case "Arp":
        for (let i = 0; i < 16; i++) out.push(note(t + i / 4, 0.22, degree(root + [0, 2, 4, 7][i % 4], 4), 70 + r() * 30));
        break;
      case "Bass":
        for (const at of [0, 1.5, 2.5, 3])
          out.push(note(t + at, at === 0 ? 1.4 : 0.45, degree(root, 1) + (at === 2.5 ? 12 : 0), 95 + r() * 20));
        break;
      case "Melody": {
        let d = root + 7;
        for (let at = 0; at < 4;) {
          const len = [0.5, 0.5, 1, 0.25, 1.5][Math.floor(r() * 5)];
          out.push(note(t + at, Math.min(len, 4 - at) * 0.9, degree(d, 4), 70 + r() * 40));
          d += [-1, 1, 2, -2, 0][Math.floor(r() * 5)];
          at += len;
        }
        break;
      }
      case "Drums":
        for (let i = 0; i < 8; i++) {
          const at = t + i / 2;
          out.push(note(at, 0.1, GM.hat, i % 2 ? 70 : 100, "hat"));
          if (i === 0 || i === 5) out.push(note(at, 0.1, GM.kick, 120, "kick"));
          if (i === 2 || i === 6) out.push(note(at, 0.1, GM.snare, 110, "snare"));
        }
        if (bar === bars - 1) out.push(note(t + 3.5, 0.4, GM.openHat, 90, "openHat"), note(t, 0.5, GM.cymbal, 100, "cymbal"));
        break;
    }
  }
  return out.sort((a, b) => a.start - b.start || a.key - b.key);
}

/** The list roll for `notes`. Mirrors `roll` in src-tauri/src/midi.rs. */
function encodeRoll(notes: ClipNote[], beats: number): string {
  let s = "";
  for (const n of notes.slice(0, 256)) {
    const start = Math.min(254, Math.floor((n.start / beats) * 255));
    const len = Math.max(1, Math.min(255, Math.round((n.length / beats) * 255)));
    const what = n.drum ? 0x80 | DRUM_ROLES.indexOf(n.drum) : n.key;
    s += String.fromCharCode(start, len, what, n.velocity);
  }
  return btoa(s);
}

/** About 40 MIDI files with their notes, ids from `firstId`. */
export function buildMidi(
  firstId: number,
  dates: (id: number) => Pick<SampleRow, "created" | "added">,
): { rows: SampleRow[]; clips: Map<number, ClipView> } {
  const r = rng(7);
  const rows: SampleRow[] = [];
  const clips = new Map<number, ClipView>();
  let id = firstId;
  const parts: Part[] = ["Chords", "Chords", "Melody", "Bass", "Arp", "Drums"];
  for (let i = 0; i < 40; i++) {
    const part = parts[i % parts.length];
    const [pc, mode] = KEYS[Math.floor(r() * KEYS.length)];
    const bpm = [90, 100, 120, 124, 140][Math.floor(r() * 5)];
    const bars = [2, 4, 4, 8][Math.floor(r() * 4)];
    const beats = bars * 4;
    const notes = notesFor(part, pc, mode, bars, r);
    const drums = part === "Drums";
    const key = drums ? null : keyName(pc, mode);
    // Most packs name the key and tempo; a few leave them to be worked out from the file.
    const named = i % 5 !== 4;
    const word = { Chords: "Chord_Prog", Melody: "Lead_Melody", Bass: "Bassline", Arp: "Arp", Drums: "Drum_Groove" }[part];
    const name = `CM1_${word}${named ? `_${bpm}` : ""}${named && key ? `_${key}` : ""}_${String(i + 1).padStart(2, "0")}`;
    rows.push({
      id,
      sourceId: 2,
      path: `${PATH}/${PACK}/MIDI/${name}.mid`,
      name,
      ext: "mid",
      dir: `${PACK}/MIDI`,
      pack: PACK,
      duration: (beats * 60) / bpm,
      sampleRate: null,
      channels: null,
      bitDepth: null,
      bpm,
      bpmSource: named ? "name" : "metadata",
      key,
      keySource: key ? (named ? "name" : "audio") : null,
      keyPc: drums ? null : pc,
      keyMode: drums ? null : mode,
      camelot: null,
      kind: "midi",
      category: part,
      tags: part === "Chords" ? ["cinematic", "dark"] : ["cinematic"],
      userTags: [],
      peakDb: null,
      loudness: null,
      peaks: null,
      status: 1,
      favorite: i === 3,
      online: true,
      playCount: 0,
      ...dates(id),
      beats,
      barBeats: 4,
      roll: encodeRoll(notes, beats),
    });
    clips.set(id, { notes, beats, barBeats: 4, tracks: 1, channels: 1 });
    id++;
  }
  return { rows, clips };
}

/** What plays each drum sound: the user's pick, or the first one-shot in its category. Mirrors `slots` in kit.rs. */
export function mockKit(rows: SampleRow[], picks: Map<DrumRole, number>): KitSlot[] {
  const shots = rows.filter((r) => r.kind === "oneshot");
  const source: Record<DrumRole, (r: SampleRow) => boolean> = {
    kick: (r) => r.category === "Kick",
    snare: (r) => r.category === "Snare",
    clap: (r) => r.category === "Clap",
    hat: (r) => r.category === "Hat" && !/open|ride|crash|cym/i.test(r.name),
    openHat: (r) => r.category === "Hat" && /open/i.test(r.name),
    perc: (r) => r.category === "Perc",
    // The mock library has no crash or ride one-shots, so the cymbal stays silent, as it would.
    cymbal: (r) => r.category === "Hat" && /crash|cym/i.test(r.name),
  };
  // A rim shot plays the snare only when there's no snare.
  const avoid: Partial<Record<DrumRole, RegExp>> = { snare: /rim|side/i, clap: /snap/i };
  const last = (role: DrumRole, r: SampleRow) => Number(avoid[role]?.test(r.name) ?? false);
  const sample = (r: SampleRow) => ({ id: r.id, name: r.name, ext: r.ext, path: r.path });
  return DRUM_ROLES.map((role) => {
    const candidates = shots
      .filter(source[role])
      .sort(
        (a, b) =>
          last(role, a) - last(role, b) ||
          Number(b.favorite) - Number(a.favorite) ||
          b.playCount - a.playCount ||
          a.name.localeCompare(b.name, undefined, { numeric: true }),
      )
      .slice(0, 8)
      .map(sample);
    const picked = picks.has(role) ? shots.find((r) => r.id === picks.get(role)) : undefined;
    return { role, sample: picked ? sample(picked) : (candidates[0] ?? null), chosen: picked != null, candidates };
  });
}
