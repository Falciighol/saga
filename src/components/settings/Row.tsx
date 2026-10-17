import type { ReactNode } from 'react'
import { cx } from '../ui'

/** A setting: its name and what it does, with the control beside it (or under it, with `block`). */
export function Row({ label, hint, block, children }: { label: string; hint?: ReactNode; block?: boolean; children: ReactNode }) {
  return (
    <div className={cx('flex py-2.5', block ? 'flex-col gap-2' : 'items-center justify-between gap-6')}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-body">{label}</span>
        {hint && <span className="text-small text-pretty text-text3">{hint}</span>}
      </div>
      {block ? children : <div className="shrink-0">{children}</div>}
    </div>
  )
}
