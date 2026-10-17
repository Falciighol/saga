import { ChevronRight } from 'lucide-react'
import type { CSSProperties, MouseEvent } from 'react'
import { cx } from './cx'

/** The chevron that turns down when a section or a folder is open. */
export function DisclosureIcon({ open, size = 14 }: { open: boolean; size?: 12 | 14 }) {
  return (
    <ChevronRight
      size={size}
      strokeWidth={size === 12 ? 2.25 : 2}
      aria-hidden="true"
      className={cx('shrink-0 transition-transform duration-150', open && 'rotate-90')}
    />
  )
}

/** Opens or closes one folder in a tree, beside the row that names it. */
export function ExpandArrow({
  open,
  name,
  onClick,
  title,
  className,
  style
}: {
  open: boolean
  /** The folder's name, for the label: "Expand Drums". */
  name: string
  onClick: (e: MouseEvent<HTMLButtonElement>) => void
  title?: string
  className?: string
  style?: CSSProperties
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={open ? `Collapse ${name}` : `Expand ${name}`}
      title={title}
      onClick={onClick}
      style={style}
      className={cx('grid size-4 shrink-0 place-items-center rounded text-text4 hover:text-text', className)}
    >
      <DisclosureIcon open={open} size={12} />
    </button>
  )
}
