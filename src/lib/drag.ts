/**
 * Follows the mouse from a press until it's let go, wherever it goes. `move` is called once it has really moved, so a plain
 * click never counts as a drag; and letting go after a drag doesn't also click whatever is under the pointer.
 */
export function trackDrag(
  press: { clientX: number; clientY: number; preventDefault: () => void },
  move: (e: MouseEvent) => void,
  end?: () => void
) {
  // Keeps the press from selecting text or moving focus. Callers that want focus take it themselves.
  press.preventDefault()
  let moved = false
  const onMove = (e: MouseEvent) => {
    if (!moved && e.clientX === press.clientX && e.clientY === press.clientY) return
    moved = true
    move(e)
  }
  const onUp = () => {
    window.removeEventListener('mousemove', onMove)
    window.removeEventListener('mouseup', onUp)
    if (moved) {
      const swallow = (e: MouseEvent) => e.stopPropagation()
      window.addEventListener('click', swallow, { capture: true, once: true })
      window.setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0)
    }
    end?.()
  }
  window.addEventListener('mousemove', onMove)
  window.addEventListener('mouseup', onUp)
}

/** Whether a mouse press is the second of a double-click. Unlike `dblclick`, it's known before a drag could start. */
export const isSecondPress = (e: { detail: number }) => e.detail > 1 && e.detail % 2 === 0
