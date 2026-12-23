export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

/** Anything that floats above the window: popovers, menus, toasts, the selection bar. */
export const floating = 'rounded-xl border border-line2 bg-panel shadow-pop'

/** A panel on the window: the sample list, the preview, the editor's cards. */
export const card = 'rounded-xl border border-line bg-panel'

/**
 * The look every text field shares. Also for a wrapper around an input and its icon or unit (the tempo box), which
 * wears the focus ring while the input inside has focus. The ring is the one index.css gives buttons and chips. A button
 * inside the wrapper, like a search field's clear button, rings itself instead.
 */
export function fieldClass(size: 'md' | 'sm' = 'md', invalid = false) {
  return cx(
    'rounded-lg border bg-transparent text-text placeholder:text-text4 transition-[border-color] disabled:opacity-45',
    'focus-visible:outline-2 focus-visible:outline-offset-2 has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2',
    size === 'md' ? 'h-8 px-2.5 text-body' : 'h-6.5 px-2 text-small',
    invalid
      ? 'border-danger focus-visible:outline-danger has-[input:focus-visible]:outline-danger'
      : 'border-line2 hover:border-line3 focus-visible:outline-accent has-[input:focus-visible]:outline-accent'
  )
}

/** The track a set of segments sits in, and one segment's look, for a control that mixes segments with a field. */
export const segmentTrack = 'flex shrink-0 gap-0.5 rounded-lg bg-raised2 p-0.75'
export function segmentClass(on: boolean, size: 'sm' | 'md' = 'md'): string {
  return cx(
    'relative flex items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors [&_svg]:size-3.5',
    size === 'sm' ? 'h-5.5 px-1.5 text-small' : 'h-6.5 px-3 text-body',
    on ? 'bg-seg text-text shadow-[0_1px_2px_rgb(0_0_0/0.12)]' : 'text-text3 enabled:hover:text-text disabled:opacity-45'
  )
}
