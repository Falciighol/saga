import { Check, Link2, Link2Off } from 'lucide-react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { cx, segmentClass, segmentTrack } from './cx'

/**
 * An on/off setting. `lg` is a standalone toggle in a toolbar (Sync): 32px tall like the buttons beside it, with the
 * label inside the track on the side the knob isn't on.
 */
export function Switch({
  checked,
  onChange,
  label,
  size = 'md',
  disabled,
  title,
  className
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label?: ReactNode
  size?: 'sm' | 'md' | 'lg'
  disabled?: boolean
  title?: string
  className?: string
}) {
  if (size === 'lg')
    return (
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        title={title}
        onClick={() => onChange(!checked)}
        className={cx(
          'relative inline-flex h-8 shrink-0 items-center rounded-full text-body font-medium whitespace-nowrap transition-colors disabled:opacity-45',
          checked
            ? 'bg-accent text-on-accent enabled:hover:bg-accent-hover'
            : 'bg-raised2 text-text2 ring-1 ring-line2 ring-inset enabled:hover:text-text enabled:hover:ring-line3',
          className
        )}
      >
        <span className={cx('transition-[padding] duration-150', checked ? 'pr-8.5 pl-3' : 'pr-3 pl-8.5')}>{label}</span>
        <span
          aria-hidden="true"
          className={cx(
            'absolute top-1 h-6 w-6 rounded-full shadow-[0_1px_2px_rgb(0_0_0/0.18)] transition-[left,background-color] duration-150',
            checked ? 'left-[calc(100%-1.75rem)] bg-on-accent' : 'left-1 bg-text3'
          )}
        />
      </button>
    )
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      title={title}
      onClick={() => onChange(!checked)}
      className={cx('group flex items-center gap-2 text-text2 disabled:opacity-45', size === 'sm' ? 'text-small' : 'text-body', className)}
    >
      {label != null && <span className="min-w-0 flex-1 text-left">{label}</span>}
      <span
        className={cx(
          'relative shrink-0 rounded-full transition-colors',
          size === 'sm' ? 'h-3.5 w-5.5' : 'h-4 w-6.5',
          checked ? 'bg-accent' : 'bg-raised2 ring-1 ring-line2 ring-inset'
        )}
      >
        <span
          className={cx(
            'absolute top-0.5 left-0.5 rounded-full transition-transform duration-150',
            size === 'sm' ? 'h-2.5 w-2.5' : 'h-3 w-3',
            checked ? cx('bg-on-accent', size === 'sm' ? 'translate-x-2' : 'translate-x-2.5') : 'bg-text3'
          )}
        />
      </span>
    </button>
  )
}

/** Two to four choices side by side: a setting, or a way of looking at the same thing (list, map, Lab). */
export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  size = 'md',
  label,
  className
}: {
  value: T
  /** `ariaLabel` names an option whose label is only an icon. */
  options: { value: T; label: ReactNode; title?: string; ariaLabel?: string; disabled?: boolean }[]
  onChange: (v: T) => void
  size?: 'sm' | 'md'
  label: string
  className?: string
}) {
  return (
    <div role="group" aria-label={label} className={cx(segmentTrack, className)}>
      {options.map((o) => {
        const on = o.value === value
        return (
          <button
            key={String(o.value)}
            type="button"
            title={o.title}
            aria-label={o.ariaLabel}
            aria-pressed={on}
            disabled={o.disabled}
            onClick={() => onChange(o.value)}
            className={segmentClass(on, size)}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

/** Whether a control turns everything together or only what's selected (the Slicer's knobs and envelope). */
export function LinkToggle({ name, linked, hint, onClick }: { name: string; linked: boolean; hint: string; onClick: () => void }) {
  const Icon = linked ? Link2 : Link2Off
  return (
    <button
      type="button"
      aria-label={`${name}: linked`}
      aria-pressed={linked}
      title={hint}
      onClick={onClick}
      className={cx(
        'grid h-5.5 w-6 shrink-0 place-items-center rounded-md transition-colors',
        linked ? 'bg-accent-soft text-accent-ink' : 'text-text4 hover:bg-raised hover:text-text'
      )}
    >
      <Icon size={14} />
    </button>
  )
}

/** A toggle in a row of quick choices: categories, filter presets, values. */
export function Chip({ on, mono, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { on: boolean; mono?: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      {...rest}
      className={cx(
        'inline-flex h-6.5 shrink-0 items-center justify-center gap-1 rounded-md border px-2.5 whitespace-nowrap transition-colors disabled:opacity-45 [&_svg]:size-3',
        mono ? 'font-mono text-small tabular' : 'text-small font-medium',
        on ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line2 text-text2 enabled:hover:border-line3 enabled:hover:text-text',
        className
      )}
    />
  )
}

/**
 * One of the things you can choose between side by side, when each needs more than a word: which folder's copies to keep. The
 * chosen one has the accent and a check. `aside` is for the others once one is chosen. `sm` is a single line, for a list of them.
 * `lead` is a button of its own at the start (play this copy), which can't be inside the choice's.
 */
export function Choice({
  on,
  aside,
  size = 'md',
  lead,
  children,
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { on: boolean; aside?: boolean; size?: 'sm' | 'md'; lead?: ReactNode }) {
  const choice = (
    <button
      type="button"
      aria-pressed={on}
      {...rest}
      className={cx(
        'flex min-w-0 gap-2 rounded-lg border text-left transition-colors',
        size === 'md' ? 'py-2.5 pr-3 text-body' : 'h-8 items-center pr-3 text-small',
        lead ? (size === 'md' ? 'h-full w-full pl-12' : 'w-full pl-9') : 'pl-3',
        on ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line2 enabled:hover:border-line3 enabled:hover:bg-raised',
        !on && (aside ? 'text-text3' : 'text-text'),
        rest.disabled && 'opacity-45',
        !lead && className
      )}
    >
      <span className={cx('min-w-0 flex-1', size === 'sm' && 'flex items-baseline gap-2')}>{children}</span>
      <Check aria-hidden="true" strokeWidth={2.5} className={cx('size-4 shrink-0', !on && 'invisible')} />
    </button>
  )
  if (!lead) return choice
  return (
    <div className={cx('relative min-w-0', className)}>
      {/* Only the button itself takes clicks; around it, they reach the choice. */}
      <span
        className={cx(
          'pointer-events-none absolute inset-y-0 flex items-center *:pointer-events-auto',
          size === 'md' ? 'left-2' : 'left-1'
        )}
      >
        {lead}
      </span>
      {choice}
    </div>
  )
}

/**
 * Splits one list into parts (All, One-shots, Loops, MIDI), each with an optional count. The underline sits on the
 * bottom edge of the bar the tabs are in.
 */
export function Tabs<T extends string>({
  value,
  tabs,
  onChange,
  label,
  className
}: {
  value: T
  tabs: { value: T; label: ReactNode; count?: ReactNode; title?: string }[]
  onChange: (v: T) => void
  label: string
  className?: string
}) {
  return (
    <div role="tablist" aria-label={label} className={cx('-mb-px flex shrink-0 items-stretch gap-1 self-stretch', className)}>
      {tabs.map((t) => {
        const on = t.value === value
        return (
          <button
            key={t.value}
            type="button"
            role="tab"
            aria-selected={on}
            title={t.title}
            onClick={() => onChange(t.value)}
            className={cx(
              'flex items-center gap-1.5 border-b-2 px-2 text-body font-medium whitespace-nowrap transition-colors',
              on ? 'border-accent text-text' : 'border-transparent text-text3 hover:text-text'
            )}
          >
            {t.label}
            {t.count != null && (
              <span className={cx('font-mono text-small tabular', on ? 'text-accent-ink' : 'text-text4')}>{t.count}</span>
            )}
          </button>
        )
      })}
    </div>
  )
}
