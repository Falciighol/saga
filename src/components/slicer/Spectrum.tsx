import { useEffect, useRef } from 'react'
import { usePalette } from '../../hooks/useTheme'
import { grainsOf, knobTurn, playedPart } from '../../lib/cells'
import type { Palette } from '../../lib/theme'
import { usePixelRatio } from '../../lib/scale'
import { useSlicer, useTiming, type SlicedSound } from '../../store/slicer'
import { usePatternPlay } from '../../store/slicerPlay'
import { heardNow } from './playhead'
import { SpectrumGl, type Shape } from './spectrumGl'

/** What the animation needs to know between frames. */
interface Scene {
  shape: Shape
  playing: boolean
  /** The grain that plays and the spot it reads in the cell, 0–1. Null when it's another step's turn. */
  now: () => { grain: number; place: number | null } | null
}

interface Show {
  set: (scene: Scene) => void
  picture: (picture: Uint8Array) => void
  poke: SpectrumGl['poke']
  recolor: (colors: Palette) => void
  resize: (width: number, height: number, ratio: number) => void
  end: () => void
}

/** Starts drawing in `parent`. It only draws while something moves. Null where WebGL2 isn't available. */
function start(parent: HTMLElement, onLost: () => void): Show | null {
  // Made here and thrown away with the effect: a web view allows only so many of these, and frees them late by itself.
  const canvas = document.createElement('canvas')
  canvas.className = 'absolute inset-0 block size-full'
  const drawn = SpectrumGl.on(canvas)
  if (!drawn) return null
  parent.append(canvas)
  const lost = () => onLost()
  canvas.addEventListener('webglcontextlost', lost)
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)')

  let scene: Scene | null = null
  let raf = 0
  let last = 0
  let grain: number | undefined
  const tick = (now: number) => {
    raf = 0
    if (!scene) return
    const { shape, playing } = scene
    const heard = playing ? scene.now() : null
    if (heard && heard.place != null && heard.grain !== grain) drawn.kick()
    grain = heard?.grain
    const seconds = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60
    const moving = drawn.frame(shape, seconds, { head: heard?.place ?? null, playing, calm: calm.matches })
    last = moving || playing ? now : 0
    if (moving || playing) wake()
  }
  const wake = () => {
    raf ||= requestAnimationFrame(tick)
  }
  return {
    set: (next) => {
      scene = next
      wake()
    },
    picture: (picture) => {
      drawn.show(picture)
      wake()
    },
    poke: (knob, by) => {
      drawn.poke(knob, by)
      wake()
    },
    recolor: (colors) => {
      drawn.recolor(colors)
      wake()
    },
    resize: (width, height, ratio) => {
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
      drawn.resize(canvas.width, canvas.height)
      wake()
    },
    end: () => {
      cancelAnimationFrame(raf)
      canvas.removeEventListener('webglcontextlost', lost)
      drawn.end()
      canvas.remove()
    }
  }
}

/** The knobs that shake the picture as they turn. */
const SHAKERS = ['grains', 'size', 'space', 'ambient'] as const

/**
 * The selected step's cell as bars of sound, low to high, which its knobs take apart. What a grain plays is lit: as much as Size
 * says, or as there's time for before the next one. Space fans it out and Ambient leaves echoes. `onLost` when it can't be drawn, so something else can be.
 */
export function Spectrum({
  sound,
  picture,
  width,
  height,
  onLost
}: {
  sound: SlicedSound
  picture: Uint8Array | null
  width: number
  height: number
  /** Doesn't change while this is shown. */
  onLost: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const show = useRef<Show | null>(null)
  const colors = usePalette()
  const ratio = usePixelRatio()
  const lines = useSlicer((s) => s.lines)
  const steps = useSlicer((s) => s.steps)
  const selected = useSlicer((s) => s.selected)
  const timing = useTiming(sound)
  const playing = usePatternPlay((s) => s.status === 'playing')

  useEffect(() => {
    show.current = start(box.current!, onLost)
    if (!show.current) onLost()
    const unsubscribe = useSlicer.subscribe((s, was) => {
      if (s.steps === was.steps || s.selected !== was.selected) return
      const [now, before] = [s.steps[s.selected], was.steps[was.selected]]
      for (const key of SHAKERS) {
        const by = Math.abs(knobTurn(key, now[key]) - knobTurn(key, before[key]))
        if (by > 0) show.current?.poke(key, by)
      }
    })
    return () => {
      unsubscribe()
      show.current?.end()
      show.current = null
    }
  }, [onLost])

  useEffect(() => show.current?.recolor(colors), [colors])

  useEffect(() => {
    if (width && height > 0) show.current?.resize(width, height, ratio)
  }, [width, height, ratio])

  // The last one stays until the next is read.
  useEffect(() => {
    if (picture) show.current?.picture(picture)
  }, [picture])

  useEffect(() => {
    const step = steps[selected]
    const { start, end } = playedPart(lines, step)
    const { from, to } = grainsOf({ lines, steps }, selected, timing)
    const cell = end - start
    show.current?.set({
      shape: {
        from: (from - start) / cell,
        size: (to - from) / cell,
        space: step.space,
        ambient: step.ambient,
        quiet: step.mute || step.skip ? 1 : 0
      },
      playing,
      now: () => {
        const heard = heardNow(sound)
        return heard?.step === selected ? { grain: heard.grain, place: heard.place != null ? (heard.place - start) / cell : null } : null
      }
    })
  }, [lines, steps, selected, timing, sound, playing])

  return <div ref={box} aria-hidden="true" className="absolute inset-0" />
}
