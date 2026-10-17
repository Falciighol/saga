import { X } from 'lucide-react'
import type { ReactNode } from 'react'

/**
 * A filter that's on, with an × that removes it. With `onOpen`, its name and value open the filter panel at its
 * section (the full window); without, it's just the value (the mini player).
 */
export function FilterPill({
  label,
  value,
  removeLabel = label ? `Remove ${label.toLowerCase()} filter` : 'Remove this filter',
  mono,
  onOpen,
  onRemove
}: {
  label?: string
  value: ReactNode
  removeLabel?: string
  mono?: boolean
  onOpen?: () => void
  onRemove: () => void
}) {
  const text = (
    <>
      {label && <span className="text-text3">{label}</span>}
      {/* A long tag or a list of every format stops at a readable width; the full value shows on hover. */}
      <span
        className={
          mono ? 'max-w-48 truncate font-mono font-medium text-accent-ink tabular' : 'max-w-48 truncate font-medium text-accent-ink'
        }
      >
        {value}
      </span>
    </>
  )
  return (
    <span className="flex h-6.5 shrink-0 items-center rounded-md bg-accent-soft text-small ring-1 ring-accent/40 ring-inset">
      {onOpen ? (
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={onOpen}
          className="flex h-full items-center gap-1.5 rounded-l-md pr-1.5 pl-2.5 hover:bg-accent-soft"
        >
          {text}
        </button>
      ) : (
        <span className="flex h-full items-center gap-1.5 pr-1 pl-2.5">{text}</span>
      )}
      <button
        type="button"
        data-remove
        aria-label={removeLabel}
        onClick={onRemove}
        className="grid h-full w-6 place-items-center rounded-r-md text-accent-ink hover:bg-accent-soft"
      >
        <X size={12} strokeWidth={2.25} />
      </button>
    </span>
  )
}
