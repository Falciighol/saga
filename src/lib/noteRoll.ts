// Drawing a MIDI file's notes: the list's mini piano roll and the preview's note view share this, the way waveforms
// share lib/waveform.ts. Notes on top, on a pitch axis fitted to the clip; drums below, one lane per drum sound.

import { DRUM_ROLES, type RollNote } from "./midi";
import type { DrumRole } from "./types";

/** Where everything goes in a box `height` tall. */
export interface RollLayout {
  /** Lowest and highest note shown. */
  lo: number;
  hi: number;
  /** Height of the notes area, from the top. */
  notesHeight: number;
  /** Drum sounds with hits, top to bottom, under the notes. */
  lanes: DrumRole[];
  laneHeight: number;
}

/** Fits the notes in: at least an octave of pitch, and the drum lanes taking up to `drumShare` of the height (all of it
 *  when there are no notes). */
export function rollLayout(notes: RollNote[], height: number, drumShare = 0.4): RollLayout {
  let lo = 127;
  let hi = 0;
  const used = new Set<DrumRole>();
  for (const n of notes) {
    if (n.drum) used.add(n.drum);
    else {
      lo = Math.min(lo, n.key);
      hi = Math.max(hi, n.key);
    }
  }
  const melodic = hi >= lo;
  if (melodic) {
    // A little room around the notes, and never less than an octave, so a few notes don't fill the box.
    lo -= 1;
    hi += 1;
    const short = 12 - (hi - lo);
    if (short > 0) {
      lo -= Math.floor(short / 2);
      hi += Math.ceil(short / 2);
    }
  }
  const lanes = DRUM_ROLES.filter((r) => used.has(r));
  const drumHeight = lanes.length ? (melodic ? height * drumShare : height) : 0;
  return { lo, hi, notesHeight: height - drumHeight, lanes, laneHeight: lanes.length ? drumHeight / lanes.length : 0 };
}

export interface RollStyle {
  width: number;
  color: string;
  playedColor: string;
  /** Fraction of the clip played; notes starting before it take `playedColor`. */
  progress?: number;
  /** Space between notes and lanes, in pixels. */
  gap: number;
  /** Width of a drum hit, in pixels. */
  hitWidth: number;
  /** The thinnest a note gets, in pixels, however wide the clip's range. */
  minNote?: number;
  /** Velocity fades quiet notes a little. */
  velocity?: boolean;
}

/** Draws `notes` (placed in fractions of the clip) into `ctx`. */
export function drawRoll(ctx: CanvasRenderingContext2D, notes: RollNote[], layout: RollLayout, s: RollStyle) {
  const rowH = layout.hi >= layout.lo ? layout.notesHeight / (layout.hi - layout.lo + 1) : 0;
  const laneIndex = new Map(layout.lanes.map((r, i) => [r, i]));
  const played = s.progress ?? -1;
  for (const n of notes) {
    const x = n.start * s.width;
    ctx.globalAlpha = s.velocity ? 0.55 + (0.45 * n.velocity) / 127 : 1;
    ctx.fillStyle = n.start < played ? s.playedColor : s.color;
    if (n.drum) {
      const lane = laneIndex.get(n.drum) ?? 0;
      const y = layout.notesHeight + lane * layout.laneHeight + s.gap / 2;
      ctx.fillRect(x, y, s.hitWidth, Math.max(1, layout.laneHeight - s.gap));
    } else {
      const h = Math.max(s.minNote ?? 1.5, rowH - s.gap / 2);
      // Centred on its row, so a note thicker than the row still sits on its pitch.
      const y = (layout.hi - n.key + 0.5) * rowH - h / 2;
      ctx.fillRect(x, y, Math.max(1.5, n.length * s.width - s.gap), h);
    }
  }
  ctx.globalAlpha = 1;
}
