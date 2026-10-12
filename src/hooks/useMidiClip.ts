import { useEffect, useState } from "react";
import { api } from "../lib/api";
import type { ClipView, SampleRow } from "../lib/types";

/** Notes read lately, by sample and its list roll (which changes when the file does). */
const clips = new Map<string, Promise<ClipView>>();

/** A MIDI file's notes, read once and kept while it's previewed; null until they arrive, or when the file can't be
 *  read (the list roll stands in, and the row already says it can't be read). */
export function useMidiClip(row: SampleRow): ClipView | null {
  const [clip, setClip] = useState<{ key: string; clip: ClipView } | null>(null);
  const key = `${row.id}:${row.roll ?? ""}`;
  useEffect(() => {
    if (row.kind !== "midi" || !row.online) return;
    let live = true;
    let request = clips.get(key);
    if (!request) {
      request = api.midiClip(row.id);
      clips.set(key, request);
      // A handful is plenty: they're for the selected row.
      if (clips.size > 24) clips.delete(clips.keys().next().value!);
      request.catch(() => clips.delete(key));
    }
    request.then((c) => live && setClip({ key, clip: c })).catch(() => {});
    return () => {
      live = false;
    };
  }, [key, row.id, row.kind, row.online]);
  return clip?.key === key ? clip.clip : null;
}
