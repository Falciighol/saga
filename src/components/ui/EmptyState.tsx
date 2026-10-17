import type { ReactNode } from 'react'
import { cx } from './cx'

/** What a list or panel says when there's nothing to show: a title, a line on why, and what to do about it. */
export function EmptyState({
  icon,
  title,
  children,
  action,
  className
}: {
  icon?: ReactNode
  title: ReactNode
  children?: ReactNode
  action?: ReactNode
  className?: string
}) {
  return (
    <div className={cx('flex flex-col items-center gap-2 px-6 py-12 text-center', className)}>
      {icon && <span className="mb-1 text-text4 [&_svg]:size-8">{icon}</span>}
      <span className="text-title font-semibold text-text">{title}</span>
      {children && <div className="max-w-[400px] text-body text-pretty text-text3">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}
