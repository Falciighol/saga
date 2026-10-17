import { Pause, Play, Star } from 'lucide-react'
import type { ButtonHTMLAttributes, Ref } from 'react'
import { cx } from './cx'

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { ref?: Ref<HTMLButtonElement> }

export type ButtonVariant = 'primary' | 'ghost' | 'subtle' | 'soft' | 'danger' | 'link'

const VARIANTS: Record<ButtonVariant, string> = {
  /** The one main action in a region. */
  primary: 'bg-accent font-semibold text-on-accent enabled:hover:bg-accent-hover',
  /** The default for everything else. Shows the accent edge while the popover it opens is open. */
  ghost:
    'border border-line2 text-text2 enabled:hover:border-line3 enabled:hover:bg-raised enabled:hover:text-text aria-expanded:border-accent aria-expanded:text-text',
  /** Toolbar and quiet actions. Shows the accent while `aria-pressed`. */
  subtle: 'text-text2 enabled:hover:bg-raised enabled:hover:text-text aria-pressed:bg-accent-soft aria-pressed:text-accent-ink',
  /** A secondary action tied to the accent, such as "Use as its key". */
  soft: 'bg-accent-soft text-accent-ink ring-1 ring-accent/30 ring-inset enabled:hover:ring-accent/60',
  /** Takes something away. Never the main action of a region. */
  danger: 'bg-danger-fill font-semibold text-on-accent enabled:hover:opacity-90',
  link: 'text-accent-ink underline-offset-2 enabled:hover:underline'
}

const SIZES = {
  md: 'h-8 gap-1.5 px-3 text-body [&_svg]:size-4',
  sm: 'h-6.5 gap-1 px-2.5 text-small [&_svg]:size-3.5'
}

/** A text button, optionally with an icon before the text. Icons are sized by the button. */
export function Button({
  variant = 'ghost',
  size = 'md',
  className,
  type = 'button',
  ...rest
}: ButtonProps & { variant?: ButtonVariant; size?: keyof typeof SIZES }) {
  return (
    <button
      type={type}
      {...rest}
      className={cx(
        'inline-flex shrink-0 items-center justify-center rounded-lg font-medium whitespace-nowrap transition-colors disabled:opacity-45 [&_svg]:shrink-0',
        variant === 'link' ? cx('gap-1', size === 'sm' ? 'text-small' : 'text-body') : SIZES[size],
        VARIANTS[variant],
        className
      )}
    />
  )
}

const ICON_SIZES = {
  md: 'h-8 w-8 [&_svg]:size-4',
  sm: 'h-6.5 w-6.5 [&_svg]:size-3.5',
  xs: 'h-5.5 w-5.5 [&_svg]:size-3.5'
}

/**
 * An icon-only button. `label` is read out and shown as its tooltip. `ghost` gives it an edge, for a row of ghost
 * buttons; `active` shows a toggle that's on.
 */
export function IconButton({
  label,
  active,
  variant = 'subtle',
  size = 'md',
  className,
  ...rest
}: ButtonProps & { label: string; active?: boolean; variant?: 'subtle' | 'ghost'; size?: keyof typeof ICON_SIZES }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      className={cx(
        'grid shrink-0 place-items-center rounded-lg transition-colors disabled:opacity-40 [&_svg]:shrink-0',
        ICON_SIZES[size],
        variant === 'ghost' && 'border border-line2 enabled:hover:border-line3',
        active ? 'bg-accent-soft text-accent-ink' : 'text-text3 enabled:hover:bg-raised enabled:hover:text-text',
        className
      )}
    />
  )
}

/** A value you can click to change, such as a tempo or a key: mono, and quiet until hovered. */
export function ValueButton({ className, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      className={cx(
        'flex h-7 shrink-0 items-center gap-2 rounded-md px-1.5 font-mono text-body whitespace-nowrap text-text tabular transition-colors',
        'enabled:hover:bg-raised aria-expanded:bg-raised disabled:opacity-45',
        className
      )}
    />
  )
}

const PLAY_SIZES = {
  lg: 'h-9 w-9 [&_svg]:size-3.5',
  md: 'h-8 w-8 [&_svg]:size-3.5',
  sm: 'h-6 w-6 [&_svg]:size-3'
}

/**
 * The round play/pause button. In a list it fills with the accent while its sound plays; `transport` is a player's
 * main button, always filled. `name` finishes its label ("Play Kick 01").
 */
export function PlayButton({
  playing,
  name,
  transport,
  size = 'md',
  className,
  ...rest
}: ButtonProps & { playing: boolean; name?: string; transport?: boolean; size?: keyof typeof PLAY_SIZES }) {
  const Icon = playing ? Pause : Play
  return (
    <button
      type="button"
      aria-label={[playing ? 'Pause' : 'Play', name].filter(Boolean).join(' ')}
      {...rest}
      className={cx(
        'grid shrink-0 place-items-center rounded-full transition-colors disabled:opacity-40',
        PLAY_SIZES[size],
        playing || transport
          ? 'bg-accent text-on-accent enabled:hover:bg-accent-hover'
          : 'text-text3 enabled:hover:bg-raised enabled:hover:text-text',
        className
      )}
    >
      {/* The triangle's weight sits left of its box; a pixel right centres it in the circle. */}
      <Icon fill="currentColor" strokeWidth={0} className={playing ? undefined : 'translate-x-px'} />
    </button>
  )
}

/** The star that keeps a sample in Favorites. `name` finishes its label where the sample isn't obvious (a list row). */
export function FavoriteButton({
  on,
  name,
  size = 'md',
  className,
  ...rest
}: ButtonProps & { on: boolean; name?: string; size?: 'md' | 'sm' }) {
  const what = name ? `${name} ` : ''
  return (
    <button
      type="button"
      aria-label={on ? `Remove ${what}from favorites` : `Add ${what}to favorites`}
      aria-pressed={on}
      {...rest}
      className={cx(
        'grid shrink-0 place-items-center rounded-md transition-colors',
        size === 'md' ? 'h-7 w-7 [&_svg]:size-3.75' : 'h-6 w-6 [&_svg]:size-3.5',
        on ? 'text-accent-ink' : 'text-text4 hover:text-text',
        className
      )}
    >
      <Star strokeWidth={1.75} fill={on ? 'currentColor' : 'none'} />
    </button>
  )
}
