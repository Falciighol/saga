/** How long a wait lasts before it's worth a sign, in ms. Mirrors the delay of `.animate-late` in index.css. */
export const NOTICEABLE = 250

/** Waits for `work`, and calls `show(true)` only if that takes long enough to notice. `show(false)` always follows. */
export async function whenSlow<T>(work: Promise<T>, show: (waiting: boolean) => void): Promise<T> {
  const timer = window.setTimeout(() => show(true), NOTICEABLE)
  try {
    return await work
  } finally {
    window.clearTimeout(timer)
    show(false)
  }
}
