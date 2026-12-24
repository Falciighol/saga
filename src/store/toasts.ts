import { create } from 'zustand'

export interface Toast {
  id: number
  message: string
  tone: 'error' | 'info'
  /** A button on the toast, such as Undo. */
  action?: { label: string; run: () => void }
}

/** How long a toast with a button stays, and so how long there is to undo: files wait this long before they go to the Trash. */
export const UNDO_FOR = 10_000

/** Most messages shown at once, unless more than that have a button. */
const MOST = 4

/** Makes room for one more message by taking out the oldest. One with a button stays for its whole time, however many come after
 *  it: its file is on the way to the Trash, and this is the only way to stop it. */
function makeRoom(toasts: Toast[]): Toast[] {
  let extra = toasts.length + 1 - MOST
  return toasts.filter((t) => t.action != null || extra-- <= 0)
}

interface ToastState {
  toasts: Toast[]
  push: (message: string, tone?: Toast['tone'], action?: Toast['action']) => void
  dismiss: (id: number) => void
}

let next = 1

export const useToasts = create<ToastState>((set, get) => ({
  toasts: [],
  push: (message, tone = 'error', action) => {
    // Repeating the same message (e.g. holding an arrow over broken files) shouldn't stack. One with a button always shows:
    // its Undo is for this time, not the time before.
    if (!action && get().toasts.some((t) => t.message === message)) return
    const id = next++
    set((s) => ({ toasts: [...makeRoom(s.toasts), { id, message, tone, action }] }))
    // Longer when there's something to do about it.
    window.setTimeout(() => get().dismiss(id), action ? UNDO_FOR : 4500)
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
}))

export const toast = (message: string, tone?: Toast['tone'], action?: Toast['action']) => useToasts.getState().push(message, tone, action)
