import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { cx, floating } from './ui'

/** A trigger with a panel that opens below it (nudged sideways to stay in the window) and closes on outside click or Escape. */
export function Popover({
  trigger,
  children,
  align = 'left',
  side = 'below',
  openOn,
  passive,
  className
}: {
  trigger: (props: { open: boolean; toggle: () => void }) => ReactNode
  children: (close: () => void) => ReactNode
  align?: 'left' | 'right' | 'center'
  /** "above" is for triggers near the bottom of the window, such as the preview panel's. */
  side?: 'below' | 'above'
  /** A window event that opens it from elsewhere, such as Match asking for a project key. */
  openOn?: string
  /** Leaves the window's shortcuts working while it's open, for a panel that opens by itself. */
  passive?: boolean
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)

  // In a narrow window (the mini player) a panel aligned to its trigger can hang off an edge.
  useLayoutEffect(() => {
    if (!open) return
    const fit = () => {
      const el = panel.current
      const anchor = box.current
      if (!el || !anchor) return
      el.style.left = el.style.right = el.style.translate = ''
      const r = el.getBoundingClientRect()
      const width = el.offsetWidth
      // The pop-in animation scales from the center; use the unscaled edges.
      const left = r.left + (r.width - width) / 2
      const m = 8
      const fitted = Math.max(m, Math.min(left, window.innerWidth - m - width))
      if (fitted === left) return
      el.style.left = `${fitted - anchor.getBoundingClientRect().left}px`
      el.style.right = 'auto'
      el.style.translate = 'none'
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [open])

  useEffect(() => {
    if (!openOn) return
    const onOpen = (e: Event) => {
      // Tells whoever sent it that there was a panel to open.
      e.preventDefault()
      setOpen(true)
    }
    window.addEventListener(openOn, onOpen)
    return () => window.removeEventListener(openOn, onOpen)
  }, [openOn])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      // Esc closes the panel and nothing else. Around a dialog, the shortcuts see to that themselves.
      if (passive) e.stopPropagation()
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, passive)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, passive)
    }
  }, [open, passive])

  return (
    <div ref={box} className="relative">
      {trigger({ open, toggle: () => setOpen((o) => !o) })}
      {open && (
        <div
          ref={panel}
          role={passive ? 'group' : 'dialog'}
          className={cx(
            floating,
            'animate-pop absolute z-40',
            side === 'below' ? 'top-full mt-1.5' : 'bottom-full mb-1.5',
            align === 'left' && 'left-0',
            align === 'right' && 'right-0',
            align === 'center' && 'left-1/2 -translate-x-1/2',
            className
          )}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  )
}
