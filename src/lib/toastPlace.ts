import { create } from 'zustand'

interface ToastPlace {
  /** The view's left edge and width, which toasts are centered in. */
  left: number
  width: number | string
  /** From the bottom of the window up to where the lowest toast can sit. */
  bottom: number
}

/** Where toasts go, kept up to date with the view on screen. The whole window until a view says otherwise. */
export const useToastPlace = create<ToastPlace>(() => ({ left: 0, width: '100%', bottom: 0 }))

const areas = new Set<HTMLElement>()
const floors = new Set<HTMLElement>()

function measure() {
  const area = [...areas].at(-1)
  if (!area) return
  const { left, width, bottom: areaBottom } = area.getBoundingClientRect()
  const floor = Math.min(areaBottom, ...[...floors].map((el) => el.getBoundingClientRect().top))
  const bottom = window.innerHeight - floor
  const now = useToastPlace.getState()
  if (now.left !== left || now.width !== width || now.bottom !== bottom) useToastPlace.setState({ left, width, bottom })
}

// Everything that moves an area or a floor also resizes one of them, except a floor coming or going, which
// `track` measures for. The microtask lets React finish swapping one view for another first.
const observer = new ResizeObserver(measure)

function track(set: Set<HTMLElement>, el: HTMLElement | null) {
  if (!el) return
  set.add(el)
  observer.observe(el)
  queueMicrotask(measure)
  return () => {
    set.delete(el)
    observer.unobserve(el)
    queueMicrotask(measure)
  }
}

/** A `ref` for the view beside the sidebar: toasts are centered in it, at its bottom. */
export const toastArea = (el: HTMLElement | null) => track(areas, el)

/** A `ref` for a bar or panel at the bottom of the view that toasts sit above, such as the preview. */
export const toastFloor = (el: HTMLElement | null) => track(floors, el)
