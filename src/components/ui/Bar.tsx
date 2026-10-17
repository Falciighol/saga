import { cx } from './cx'

/** A thin bar for progress or a score, from 0 to 1. `null` shows something is under way without saying how far. */
export function Bar({ value, className }: { value: number | null; className?: string }) {
  return (
    <span aria-hidden="true" className={cx('block h-1 shrink-0 overflow-hidden rounded-full bg-raised2', className)}>
      <span
        className={cx('block h-full rounded-full bg-accent', value == null ? 'animate-soft-pulse' : 'transition-[width] duration-300')}
        style={{ width: value == null ? '100%' : `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%` }}
      />
    </span>
  )
}
