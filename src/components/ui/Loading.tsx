import { LoaderCircle } from 'lucide-react'
import type { ReactNode } from 'react'
import { cx, floating } from './cx'

/** A turning ring: something is under way. Buttons and pills size it like any icon; `Loading` puts words beside it. */
export function Spinner({ className }: { className?: string }) {
  return <LoaderCircle aria-hidden="true" strokeWidth={2} className={cx('shrink-0 animate-spin', className)} />
}

const VARIANTS = {
  /** In the middle of a list or panel that has nothing to show yet. */
  panel: 'justify-center px-6 py-12 text-body text-text3',
  /** Where the first line will be, in a short list or a dialog. */
  line: 'text-body text-text3',
  /** Over what was there before, which stays until the new results are in. */
  floating: cx(floating, 'px-3 py-1.5 text-small text-text2')
}

/** Says what's being waited for ("Loading samples…"). It fades in only once the wait is long enough to notice, so quick loads don't flash. */
export function Loading({
  variant = 'panel',
  className,
  children
}: {
  variant?: keyof typeof VARIANTS
  className?: string
  children: ReactNode
}) {
  return (
    <div role="status" className={cx('animate-late flex items-center gap-2', VARIANTS[variant], className)}>
      <Spinner className="size-3.5 text-accent-ink" />
      <span className="min-w-0 truncate">{children}</span>
    </div>
  )
}
