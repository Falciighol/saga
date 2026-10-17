import type { ReactNode } from 'react'
import { cx, floating } from './cx'

/** A card at the window's top right that tells you something happened, with what you can do about it. */
export function Notice({
  icon,
  title,
  label,
  children,
  actions
}: {
  icon: ReactNode
  title: ReactNode
  /** Read out for the card. */
  label: string
  children?: ReactNode
  actions: ReactNode
}) {
  return (
    <div
      role="status"
      aria-label={label}
      className={cx(floating, 'animate-pop fixed top-16 right-4 z-40 flex w-[300px] items-start gap-3 p-3.5')}
    >
      <span className="mt-0.5 shrink-0 text-accent-ink [&_svg]:size-4" aria-hidden="true">
        {icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <div className="flex flex-col gap-1">
          <span className="text-body font-semibold">{title}</span>
          {children}
        </div>
        <div className="flex justify-end gap-2">{actions}</div>
      </div>
    </div>
  )
}
