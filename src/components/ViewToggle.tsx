import { List, SquareSplitHorizontal } from 'lucide-react'
import { useLab } from '../store/lab'
import { useUi, type MainView } from '../store/ui'
import { MapIcon, ScaleIcon, Segmented } from './ui'

/** Switches between the list, the sound map, the Lab and the Slicer. */
export function ViewToggle() {
  const view = useUi((s) => s.view)
  const setView = useUi((s) => s.setView)
  // A progression keeps looping while you browse, so the Lab button shows it's the source.
  const looping = useLab((s) => s.transport.playing)
  const lab = looping ? 'Lab: a progression is playing' : 'Lab: scales and progressions'
  return (
    <Segmented<MainView>
      label="View"
      size="sm"
      value={view}
      onChange={setView}
      options={[
        { value: 'list', label: <List />, ariaLabel: 'List view', title: 'List view (M)' },
        { value: 'map', label: <MapIcon />, ariaLabel: 'Sound map', title: 'Sound map (M)' },
        {
          value: 'lab',
          ariaLabel: lab,
          title: `${lab} (H)`,
          label: (
            <>
              <ScaleIcon />
              {looping && (
                <span aria-hidden="true" className="animate-soft-pulse absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full bg-accent" />
              )}
            </>
          )
        },
        {
          value: 'slicer',
          label: <SquareSplitHorizontal />,
          ariaLabel: 'Slicer: cut a sample into a pattern',
          title: 'Slicer: cut a sample into a pattern (C)'
        }
      ]}
    />
  )
}
