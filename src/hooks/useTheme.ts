import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { api, errorMessage } from '../lib/api'
import { applyFonts, monoStack, sansStack } from '../lib/fonts'
import { measurePixelRatio } from '../lib/scale'
import { applyPalette, palette, type Accent, type Palette, type ResolvedTheme } from '../lib/theme'
import { usePrefs } from '../store/prefs'
import { toast } from '../store/toasts'

const usePaletteStore = create<{ palette: Palette; theme: ResolvedTheme }>(() => ({
  palette: palette('dark', 'violet'),
  theme: 'dark'
}))

/** Current colors, for canvas drawing. */
export const usePalette = () => usePaletteStore((s) => s.palette)

/** Dark or light, after following the system setting. */
export const useResolvedTheme = () => usePaletteStore((s) => s.theme)

function systemTheme(): ResolvedTheme {
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}

function applyTheme(theme: ResolvedTheme, accent: Accent) {
  const p = palette(theme, accent)
  applyPalette(p, theme)
  usePaletteStore.setState({ palette: p, theme })
}

/**
 * Applies the saved theme and fonts before the first render. Otherwise the first layout pass (lists measure
 * themselves) happens in the fallback colors, and everything with a color transition fades in at launch.
 */
export function applyThemeAtStart() {
  const p = usePrefs.getState()
  applyTheme(p.theme === 'system' ? systemTheme() : p.theme, p.accent)
  applyFonts(sansStack(p.sansFont, p.sansInstalled), monoStack(p.monoFont, p.monoInstalled))
}

/** Applies the theme (following the OS when set to system), font and interface size preferences. */
export function useThemeSync() {
  const pref = usePrefs((s) => s.theme)
  const accent = usePrefs((s) => s.accent)
  const sans = usePrefs((s) => sansStack(s.sansFont, s.sansInstalled))
  const mono = usePrefs((s) => monoStack(s.monoFont, s.monoInstalled))
  const uiScale = usePrefs((s) => s.uiScale)
  const [system, setSystem] = useState<ResolvedTheme>(systemTheme)

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: light)')
    const onChange = () => setSystem(systemTheme())
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  useEffect(() => applyTheme(pref === 'system' ? system : pref, accent), [pref, accent, system])

  useEffect(() => applyFonts(sans, mono), [sans, mono])

  useEffect(() => {
    api
      .setUiScale(uiScale)
      .then(() => measurePixelRatio(uiScale))
      .catch((e) => toast(errorMessage(e)))
    // The zoom lands a moment after the call returns, and moving to another screen changes
    // the ratio too; both resize the page.
    let raf = 0
    const onResize = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => void measurePixelRatio(uiScale))
    }
    window.addEventListener('resize', onResize)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', onResize)
    }
  }, [uiScale])
}
