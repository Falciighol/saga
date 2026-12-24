import type { MoveTarget, Place } from './types'

/** A folder to choose from, as the Move dialog lists it. */
export interface FolderOption {
  place: Place
  name: string
  /** The folders it's in, from the library folder down: "User Packs / Splice". Empty for a library folder. */
  within: string
  /** How deep it sits: 0 for a library folder. */
  depth: number
  /** Why nothing can move there; null when it can. */
  unavailable: string | null
}

export const samePlace = (a: Place | null, b: Place | null) => a != null && b != null && a.sourceId === b.sourceId && a.dir === b.dir

/** A folder's name for messages: its own, or the library folder's. */
export function placeName(place: Place, sources: { id: number; name: string }[]): string {
  return place.dir.split('/').pop() || (sources.find((s) => s.id === place.sourceId)?.name ?? 'the folder')
}

/** A folder as a path to read, from the library folder down: "Splice › Kicks". */
export function placePath(place: Place, sources: { id: number; name: string }[]): string {
  return [sources.find((s) => s.id === place.sourceId)?.name, ...place.dir.split('/')].filter(Boolean).join(' › ')
}

/** Names for folders side by side. Ones that end the same way ("Stems" in two packs) start from where they differ: "Pack A › Stems".
 *  `within` is the path down to there, empty for a library folder itself. */
export function tellApart(places: Place[], sources: { id: number; name: string }[]): { name: string; within: string }[] {
  const paths = places.map((p) => [sources.find((s) => s.id === p.sourceId)?.name ?? '', ...p.dir.split('/')].filter(Boolean))
  let same = 0
  const alike = () => paths.every((p) => p.length > same + 1 && p[p.length - 1 - same] === paths[0][paths[0].length - 1 - same])
  while (paths.length > 1 && alike()) same++
  return paths.map((p) => ({ name: p.slice(p.length - 1 - same).join(' › '), within: p.slice(0, p.length - 1 - same).join(' › ') }))
}

/** Every folder of the library, each one after the folder it's in. */
export function folderOptions(targets: MoveTarget[]): FolderOption[] {
  return targets.flatMap((t) => [
    { place: { sourceId: t.sourceId, dir: '' }, name: t.name, within: '', depth: 0, unavailable: t.unavailable },
    ...t.dirs.map((dir) => {
      const segs = dir.split('/')
      return {
        place: { sourceId: t.sourceId, dir },
        name: segs[segs.length - 1],
        within: [t.name, ...segs.slice(0, -1)].join(' / '),
        depth: segs.length,
        unavailable: t.unavailable
      }
    })
  ])
}

/**
 * The folders whose name or path has every word that was typed, closest first: names that start with it, then names that have it
 * all, then ones where a folder around it has some of it. Among equals, the order of the list stays.
 */
export function matchFolders(options: FolderOption[], text: string): FolderOption[] {
  const typed = text.trim().toLowerCase()
  const words = typed.split(/[\s/\\]+/).filter(Boolean)
  if (!words.length) return options
  const ranked: { option: FolderOption; rank: number }[] = []
  for (const option of options) {
    const name = option.name.toLowerCase()
    const path = `${option.within} / ${option.name}`.toLowerCase()
    if (!words.every((w) => path.includes(w))) continue
    const rank = name.startsWith(typed) ? 0 : words.every((w) => name.includes(w)) ? 1 : words.some((w) => name.includes(w)) ? 2 : 3
    ranked.push({ option, rank: option.unavailable ? 4 : rank })
  }
  return ranked.sort((a, b) => a.rank - b.rank).map((r) => r.option)
}
