import { useEffect, useMemo, useRef } from 'react'
import { usePalette } from '../hooks/useTheme'
import { parseRoll, secondsPerBeat } from '../lib/midi'
import { drawRoll, rollLayout } from '../lib/noteRoll'
import { usePixelRatio } from '../lib/scale'
import type { SampleRow } from '../lib/types'
import { decodePeaks, drawBars, setupCanvas, toBars } from '../lib/waveform'
import { playerPosition, usePausedAt, usePlayer } from '../store/player'

/** Fraction of a MIDI file played, for drawing its notes. Past the end (the last notes ringing out) counts as the end. */
function midiProgress(row: Pick<SampleRow, 'bpm' | 'duration' | 'beats'>): number {
  const clip = secondsPerBeat(row) * (row.beats ?? 0)
  return clip > 0 ? Math.min(1, playerPosition(usePlayer.getState()) / clip) : 0
}

/**
 * Small piano roll for a MIDI file's list row, drawn and animated like `MiniWave`.
 */
export function MiniRoll({ row, width, height, emphasized }: { row: SampleRow; width: number; height: number; emphasized: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const colors = usePalette()
  const ratio = usePixelRatio()
  const status = usePlayer((s) => (s.id === row.id ? s.status : 'idle'))
  const pausedAt = usePausedAt(row.id)
  const notes = useMemo(() => parseRoll(row.roll), [row.roll])

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const layout = rollLayout(notes, height, 0.45)
    const draw = (progress?: number) => {
      const ctx = setupCanvas(canvas, width, height)
      if (!ctx) return
      ctx.clearRect(0, 0, width, height)
      drawRoll(ctx, notes, layout, {
        width,
        color: emphasized ? colors.wave2 : colors.wave,
        playedColor: colors.accentWave,
        progress,
        gap: 1,
        hitWidth: 2
      })
    }
    if (status === 'idle') {
      draw()
      return
    }
    if (status !== 'playing') {
      draw(midiProgress(row))
      return
    }
    let raf = 0
    const loop = () => {
      draw(midiProgress(row))
      raf = requestAnimationFrame(loop)
    }
    loop()
    return () => cancelAnimationFrame(raf)
  }, [notes, row, width, height, emphasized, colors, ratio, status, pausedAt])

  return <canvas ref={ref} style={{ width, height }} aria-hidden="true" className="block shrink-0" />
}

/**
 * Small waveform for list rows. When `sampleId` is the one playing, it shows progress
 * and animates without re-rendering React.
 */
export function MiniWave({
  peaks,
  width,
  height,
  sampleId,
  emphasized
}: {
  peaks: string | null
  width: number
  height: number
  sampleId: number
  emphasized: boolean
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const colors = usePalette()
  const ratio = usePixelRatio()
  const status = usePlayer((s) => (s.id === sampleId ? s.status : 'idle'))
  const pausedAt = usePausedAt(sampleId)
  const step = 3
  const bars = useMemo(() => {
    const p = decodePeaks(peaks)
    return p ? toBars(p, Math.floor(width / step)) : null
  }, [peaks, width])

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const draw = (progress?: number) => {
      const ctx = setupCanvas(canvas, width, height)
      if (!ctx) return
      drawBars(ctx, bars, {
        width,
        height,
        step,
        barWidth: 1.6,
        color: emphasized ? colors.wave2 : colors.wave,
        playedColor: colors.accentWave,
        progress,
        reverse: progress != null && usePlayer.getState().reverse
      })
    }
    const progress = () => {
      const s = usePlayer.getState()
      const duration = s.row?.duration ?? 0
      return duration > 0 ? playerPosition(s) / duration : 0
    }
    if (status === 'idle') {
      draw()
      return
    }
    if (status !== 'playing') {
      draw(progress())
      return
    }
    let raf = 0
    const loop = () => {
      draw(progress())
      raf = requestAnimationFrame(loop)
    }
    loop()
    return () => cancelAnimationFrame(raf)
  }, [bars, width, height, emphasized, colors, ratio, status, pausedAt])

  return <canvas ref={ref} style={{ width, height }} aria-hidden="true" className="block shrink-0" />
}
