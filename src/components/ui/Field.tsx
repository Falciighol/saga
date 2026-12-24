import { ChevronDown, Search, X } from 'lucide-react'
import type { InputHTMLAttributes, ReactNode, Ref, SelectHTMLAttributes } from 'react'
import { IconButton } from './Button'
import { cx, fieldClass } from './cx'
import { Kbd } from './Text'

export function TextInput({
  size = 'md',
  invalid,
  className,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> & { size?: 'md' | 'sm'; invalid?: boolean; ref?: Ref<HTMLInputElement> }) {
  return <input aria-invalid={invalid || undefined} {...rest} className={cx(fieldClass(size, invalid), className)} />
}

/** A search box: an icon, the text, and a clear button once there's text (until then, an optional shortcut hint). */
export function SearchField({
  value,
  onChange,
  label,
  placeholder,
  shortcut,
  list,
  size = 'md',
  className,
  ref
}: {
  value: string
  onChange: (value: string) => void
  /** Read out for the field, such as "Search samples". */
  label: string
  placeholder?: string
  shortcut?: ReactNode
  /** The list it filters while the keyboard stays in the field: that list's id, and its highlighted option's. */
  list?: { id: string; active?: string }
  size?: 'md' | 'sm'
  className?: string
  ref?: Ref<HTMLInputElement>
}) {
  return (
    <label className={cx(fieldClass(size), 'flex items-center gap-2 pr-1 text-text4', className)}>
      <Search size={size === 'md' ? 15 : 13} className="shrink-0" aria-hidden="true" />
      <input
        ref={ref}
        type="text"
        spellCheck={false}
        autoCorrect="off"
        aria-label={label}
        {...(list && {
          role: 'combobox',
          'aria-expanded': true,
          'aria-autocomplete': 'list' as const,
          'aria-controls': list.id,
          'aria-activedescendant': list.active
        })}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-text4"
      />
      {value ? (
        <IconButton size="xs" label="Clear search" onClick={() => onChange('')}>
          <X />
        </IconButton>
      ) : (
        shortcut != null && <Kbd className="mr-1">{shortcut}</Kbd>
      )}
    </label>
  )
}

/** A native select with the field look. Native, so the keyboard, screen readers and the system's own list all work. */
export function Select({
  size = 'md',
  className,
  children,
  ...rest
}: Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> & { size?: 'md' | 'sm'; ref?: Ref<HTMLSelectElement> }) {
  return (
    <span className={cx('relative inline-flex min-w-0', className)}>
      <select {...rest} className={cx(fieldClass(size), 'w-full min-w-0 appearance-none truncate pr-7')}>
        {children}
      </select>
      <ChevronDown size={14} aria-hidden="true" className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-text3" />
    </span>
  )
}
