import { X } from 'lucide-react'
import type { MouseEvent, ReactNode } from 'react'
import { cx } from './cx'

/** A group's heading in the sidebar, a menu or a panel. Uppercase is for these labels only, never a page heading. */
export function SectionLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('text-micro font-semibold tracking-[0.06em] text-text4 uppercase', className)}>{children}</div>
}

export function Divider({ className }: { className?: string }) {
  return <div className={cx('h-5 w-px shrink-0 bg-line', className)} />
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd className={cx('rounded border border-line2 px-1.5 py-px font-mono text-micro font-medium text-text3', className)}>{children}</kbd>
  )
}

const BADGE_TONES = {
  neutral: 'bg-raised2 text-text3',
  accent: 'bg-accent-soft text-accent-ink',
  /** Waiting for something, such as the DAW's clock. */
  outline: 'text-text3 ring-1 ring-line2 ring-inset'
}

/**
 * A kind (MIDI, LOOP) or a short mark (DAW, 2 COPIES). `onClick` opens what the mark is about, for the mouse only: it's for a badge
 * inside something that's a button itself, so the same has to be reachable from the keyboard elsewhere.
 */
export function Badge({
  tone = 'neutral',
  title,
  onClick,
  children,
  className
}: {
  tone?: keyof typeof BADGE_TONES
  title?: string
  onClick?: (e: MouseEvent<HTMLElement>) => void
  children: ReactNode
  className?: string
}) {
  return (
    <span
      title={title}
      onClick={onClick}
      className={cx(
        'inline-flex shrink-0 items-center rounded px-1.5 text-micro font-semibold tracking-[0.06em] uppercase',
        BADGE_TONES[tone],
        onClick && 'ring-inset hover:text-text hover:ring-1 hover:ring-line3',
        className
      )}
    >
      {children}
    </span>
  )
}

/**
 * A tag. Neutral, because tags are data, not status. With `onRemove` it gets a ×; `excluded` is a tag being filtered
 * out. A long tag shortens with an ellipsis.
 */
export function Tag({
  children,
  onRemove,
  removeLabel,
  excluded,
  className
}: {
  children: ReactNode
  onRemove?: () => void
  /** Read out for the ×, such as "Remove tag dusty". */
  removeLabel?: string
  excluded?: boolean
  className?: string
}) {
  return (
    <span
      className={cx(
        'inline-flex h-5.5 min-w-0 items-center rounded text-small',
        excluded ? 'text-text3 ring-1 ring-line2 ring-inset' : 'bg-raised2 text-text2',
        onRemove ? 'pr-0.5 pl-2' : 'px-1.5',
        className
      )}
    >
      <span className={cx('truncate', excluded && 'line-through')}>{children}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={removeLabel}
          onClick={onRemove}
          className="ml-0.5 grid h-4.5 w-4.5 shrink-0 place-items-center rounded text-text3 hover:text-text"
        >
          <X size={10} strokeWidth={2.5} />
        </button>
      )}
    </span>
  )
}

export type Tone = 'neutral' | 'accent' | 'success' | 'info' | 'warning' | 'danger' | 'rec'

const TONES: Record<Tone, string> = {
  neutral: 'bg-raised2 text-text3',
  accent: 'bg-accent-soft text-accent-ink',
  success: 'bg-success-soft text-success',
  info: 'bg-info-soft text-info',
  warning: 'bg-warning-soft text-warning',
  danger: 'bg-danger-soft font-semibold text-danger',
  rec: 'bg-rec-soft font-semibold text-rec'
}

/** A state, as a tinted pill with an optional 12 px icon first. */
export function Pill({ tone = 'neutral', children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span
      className={cx(
        'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-small font-medium whitespace-nowrap [&_svg]:size-3 [&_svg]:shrink-0',
        TONES[tone],
        className
      )}
    >
      {children}
    </span>
  )
}
