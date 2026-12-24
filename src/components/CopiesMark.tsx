import { copiesText, showCopies } from '../lib/actions'
import type { SampleRow } from '../lib/types'
import { Badge } from './ui'

/** Says in a list that other samples have exactly this one's audio, and opens a menu of where they are. From the keyboard, the
 *  row's menu and the preview panel open the same one. `short` ("×2") is for a narrow list, where the folder needs the room. */
export function CopiesMark({ row, short }: { row: SampleRow; short?: boolean }) {
  if (!row.copies) return null
  return (
    <Badge
      title={`${copiesText(row)} with exactly the same audio. Click to see where they are.`}
      onClick={(e) => {
        // The row under it isn't meant.
        e.stopPropagation()
        const r = e.currentTarget.getBoundingClientRect()
        void showCopies(row, { x: r.left, y: r.bottom + 4 })
      }}
    >
      {short ? `×${(row.copies + 1).toLocaleString('en-US')}` : copiesText(row)}
    </Badge>
  )
}
