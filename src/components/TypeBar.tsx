import { fmtCount } from '../lib/format'
import { hasMod, modKey } from '../lib/platform'
import { useBrowse } from '../store/browse'
import { useLibrary } from '../store/library'
import { Chip, Divider, Tabs } from './ui'

const ORDER = [
  'Kick',
  'Snare',
  'Clap',
  'Hat',
  'Perc',
  'Drums',
  'Bass',
  'Synth',
  'Keys',
  'Pad',
  'Melody',
  'Vocal',
  'Guitar',
  'Strings',
  'Brass',
  'FX'
]
/** What MIDI files play (see `midi::category` in midi.rs). */
const MIDI_ORDER = ['Chords', 'Melody', 'Bass', 'Drums', 'Arp']

export function TypeBar() {
  const kind = useBrowse((s) => s.kind)
  const setKind = useBrowse((s) => s.setKind)
  const categories = useBrowse((s) => s.categories)
  const toggleCategory = useBrowse((s) => s.toggleCategory)
  const facets = useBrowse((s) => s.facets)
  // With no MIDI files in the library the tab still shows, without a count.
  const hasMidi = useLibrary((s) => (s.stats?.midi ?? 0) > 0)

  const counts = new Map(facets?.categories ?? [])
  const shown = (kind === 'midi' ? MIDI_ORDER : ORDER).filter((c) => (counts.get(c) ?? 0) > 0 || categories.includes(c))
  const noun = kind === 'midi' ? 'MIDI files' : 'samples'

  const count = (n: number | undefined) => (n == null ? undefined : fmtCount(n))

  return (
    <div className="flex h-11 shrink-0 items-center gap-4 border-b border-line px-4">
      <Tabs
        label="Sample type"
        value={kind}
        onChange={setKind}
        tabs={[
          { value: 'all', label: 'All' },
          { value: 'oneshot', label: 'One-shots', count: count(facets?.oneshots) },
          { value: 'loop', label: 'Loops', count: count(facets?.loops) },
          {
            value: 'midi',
            label: 'MIDI',
            count: hasMidi ? count(facets?.midi) : undefined,
            title: 'MIDI files, kept apart from your samples'
          }
        ]}
      />
      {shown.length > 0 && <Divider />}
      {/* The padding gives the focus ring room inside the scroll box, and the negative margin keeps the chips in place. */}
      <div role="group" aria-label="Category" className="no-scrollbar -m-1 flex min-w-0 scroll-px-1 gap-1 overflow-x-auto p-1">
        {shown.map((c) => {
          const on = categories.includes(c)
          return (
            <Chip
              key={c}
              on={on}
              title={`${fmtCount(counts.get(c) ?? 0)} ${noun}${on ? '' : ` — hold ${modKey} to combine`}`}
              onClick={(e) => toggleCategory(c, hasMod(e) || e.shiftKey)}
            >
              {c}
            </Chip>
          )
        })}
      </div>
    </div>
  )
}
