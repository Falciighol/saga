import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { fmtCount } from '../../lib/format'
import { cx } from './cx'

/**
 * A row in a list you pick from: the sidebar, the Lab's tools and scales. `active` marks the one on show. Rows with
 * their own layout pass it as children; the usual ones give an icon, a label and a count.
 */
export function NavItem({
  icon,
  count,
  countAccent,
  active,
  indent = 0,
  muted,
  className,
  style,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: ReactNode
  count?: number | null
  /** The count is news, such as how many samples arrived recently. */
  countAccent?: boolean
  active?: boolean
  /** Extra left padding, for nested rows. */
  indent?: number
  /** Something that's there but out of reach, such as a drive that's unplugged. */
  muted?: boolean
}) {
  return (
    <button
      type="button"
      {...rest}
      style={{ paddingLeft: 10 + indent, ...style }}
      className={cx(
        'flex h-7.5 w-full items-center gap-2.5 rounded-lg pr-2.5 text-left text-body transition-colors [&_svg]:shrink-0',
        active ? 'bg-accent-soft text-accent-ink' : 'text-text2 hover:bg-raised hover:text-text',
        muted && 'opacity-60',
        className
      )}
    >
      {icon && (
        <span className={cx('grid w-4 shrink-0 place-items-center [&_svg]:size-4', active ? 'text-accent-ink' : 'text-text3')}>{icon}</span>
      )}
      {icon || count !== undefined ? <span className="min-w-0 flex-1 truncate">{children}</span> : children}
      {count != null && (
        <span className={cx('font-mono text-small tabular', countAccent || active ? 'text-accent-ink' : 'text-text4')}>
          {fmtCount(count)}
        </span>
      )}
    </button>
  )
}
