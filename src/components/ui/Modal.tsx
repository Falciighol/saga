import type { FormEvent, KeyboardEvent, MouseEvent, ReactNode, Ref } from 'react'
import { cx } from './cx'

/**
 * A dialog over a dimmed window. Clicking outside and Escape close it, unless `onClose` is left out while it's busy.
 * `as="form"` makes the panel the form, so Enter submits. Size and layout go in `className`.
 */
export function Modal({
  label,
  alert,
  as = 'div',
  onClose,
  onSubmit,
  ref,
  tabIndex,
  className,
  children
}: {
  label: string
  /** Asks before something happens (`alertdialog`). */
  alert?: boolean
  as?: 'div' | 'form'
  onClose?: () => void
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void
  ref?: Ref<HTMLElement>
  tabIndex?: number
  className?: string
  children: ReactNode
}) {
  const panel = {
    role: alert ? 'alertdialog' : 'dialog',
    'aria-label': label,
    tabIndex,
    className: cx(
      'animate-pop flex max-h-[84vh] max-w-[calc(100vw-32px)] flex-col rounded-xl border border-line2 bg-panel shadow-pop outline-none',
      className
    ),
    onMouseDown: (e: MouseEvent) => e.stopPropagation(),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === 'Escape' && onClose) {
        e.stopPropagation()
        onClose()
      }
    },
    children
  }
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-(--overlay)" onMouseDown={onClose}>
      {as === 'form' ? (
        <form ref={ref as Ref<HTMLFormElement>} onSubmit={onSubmit} {...panel} />
      ) : (
        <div ref={ref as Ref<HTMLDivElement>} {...panel} />
      )}
    </div>
  )
}

/** A dialog's title, with what it's for underneath. */
export function ModalHeader({ title, children, className }: { title: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      {/* File names are one long word, so they break anywhere rather than run out of the dialog. */}
      <h2 className="text-title font-semibold wrap-anywhere text-text">{title}</h2>
      {children && <div className="text-body text-pretty text-text3">{children}</div>}
    </div>
  )
}

/** The row of actions at a dialog's foot: Cancel first, the main action last. */
export function ModalFooter({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('flex justify-end gap-2', className)}>{children}</div>
}
