import { Cable, Drum } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useElementSize } from '../hooks/useElementSize'
import { useMidiClip } from '../hooks/useMidiClip'
import { usePalette } from '../hooks/useTheme'
import { setMidiKit, setMidiOutput, setMidiVoice } from '../lib/actions'
import { api } from '../lib/api'
import { DRUM_INITIALS, DRUM_LABELS, drumsIn, parseRoll, secondsPerBeat, type RollNote } from '../lib/midi'
import { drawRoll, rollLayout } from '../lib/noteRoll'
import type { Processing } from '../lib/processing'
import type { RenderState } from '../lib/renders'
import { usePixelRatio } from '../lib/scale'
import type { ClipView, DrumRole, KitSlot, SampleRow } from '../lib/types'
import { setupCanvas } from '../lib/waveform'
import { channelLabel, needsPort, OWN_PORT_NAME, useMidiOut } from '../store/midiOut'
import { playerPosition, useLoopOn, usePlayer } from '../store/player'
import { usePrefs } from '../store/prefs'
import { openMenuBelow, type MenuItem } from './Menu'
import { Popover } from './Popover'
import { useSeekOrDrag } from './PreviewPanel'
import { cx, Segmented, SectionLabel } from './ui'

// The preview of a MIDI file: its notes where a sample shows its waveform, the voice they play on, and the drum kit.

/** The notes to draw, placed in fractions of the clip: all of them once read, the list's roll until then. */
function clipNotes(clip: ClipView | null, row: SampleRow): RollNote[] {
  if (!clip) return parseRoll(row.roll)
  const beats = clip.beats || 1
  return clip.notes.map((n) => ({ start: n.start / beats, length: n.length / beats, key: n.key, drum: n.drum, velocity: n.velocity }))
}

/** Bar and beat for a time in the file: "Bar 2 · beat 3". */
function barBeat(seconds: number, spb: number, barBeats: number): string {
  const beat = Math.floor(seconds / spb + 1e-6)
  return `Bar ${Math.floor(beat / barBeats) + 1} · beat ${(beat % barBeats) + 1}`
}

/**
 * The notes as you hear them, where samples show their waveform: melodic notes on a pitch axis fitted to the clip,
 * drums in labelled lanes below. Played notes take the accent, like played audio. Click to play from a bar, use the
 * arrow keys to move by beats, or drag it into your DAW as you hear it.
 */
export function NoteView({
  row,
  processing,
  state,
  ruler: showRuler = true
}: {
  row: SampleRow
  processing: Processing
  state: RenderState
  ruler?: boolean
}) {
  const [box, { width, height }] = useElementSize<HTMLDivElement>()
  const canvas = useRef<HTMLCanvasElement>(null)
  const hoverRef = useRef<HTMLDivElement>(null)
  const hoverLabel = useRef<HTMLSpanElement>(null)
  const hoverText = useRef<HTMLSpanElement>(null)
  const colors = usePalette()
  const ratio = usePixelRatio()
  const status = usePlayer((s) => (s.id === row.id ? s.status : 'idle'))
  const looping = useLoopOn(row)
  const clip = useMidiClip(row)
  const notes = useMemo(() => clipNotes(clip, row), [clip, row])
  const beats = clip?.beats ?? row.beats ?? 4
  const barBeats = clip?.barBeats ?? row.barBeats ?? 4
  const bars = beats / barBeats
  // Playback positions count in seconds at the file's own tempo (see `secondsPerBeat`).
  const spb = secondsPerBeat(row)
  const duration = beats * spb
  const timed = useMemo(() => ({ ...row, duration }), [row, duration])
  const layout = useMemo(() => rollLayout(notes, height || 96, 0.45), [notes, height])
  const narrow = width > 0 && width < 480

  const ruler = useMemo(() => {
    const every = bars > 16 ? 4 : bars > 8 ? 2 : 1
    return Array.from({ length: Math.ceil(bars / every) }, (_, i) => ({ x: (i * every) / bars, label: String(i * every + 1) }))
  }, [bars])

  useEffect(() => {
    const c = canvas.current
    if (!c || !width || !height) return
    const draw = () => {
      const ctx = setupCanvas(c, width, height)
      if (!ctx) return
      ctx.clearRect(0, 0, width, height)
      // Beats, with the bar lines stronger; past 64 beats only the bars.
      for (let b = 1; b < beats; b++) {
        const bar = b % barBeats === 0
        if (!bar && beats > 64) continue
        ctx.fillStyle = bar ? colors.line2 : colors.line
        ctx.fillRect(Math.round((b / beats) * width), 0, 1, height)
      }
      // A faint line under each C, so you can read the register.
      if (layout.hi >= layout.lo) {
        const rowH = layout.notesHeight / (layout.hi - layout.lo + 1)
        ctx.fillStyle = colors.line
        for (let k = layout.lo; k <= layout.hi; k++) if (k % 12 === 0) ctx.fillRect(0, Math.round((layout.hi - k + 1) * rowH), width, 1)
      }
      if (layout.lanes.length && layout.notesHeight > 0) {
        ctx.fillStyle = colors.line2
        ctx.fillRect(0, Math.round(layout.notesHeight), width, 1)
      }
      const s = usePlayer.getState()
      const active = s.id === row.id && s.status !== 'idle'
      const pos = active ? Math.min(1, playerPosition(s) / duration) : null
      drawRoll(ctx, notes, layout, {
        width,
        color: colors.wave2,
        playedColor: colors.accentWave,
        progress: pos ?? undefined,
        gap: 2,
        hitWidth: 3,
        velocity: true,
        minNote: 3
      })
      if (pos != null) {
        ctx.fillStyle = colors.text
        ctx.fillRect(Math.round(pos * width) - 1, 0, 2, height)
      }
    }
    if (status !== 'playing') {
      draw()
      return
    }
    let raf = 0
    const loop = () => {
      draw()
      raf = requestAnimationFrame(loop)
    }
    loop()
    return () => cancelAnimationFrame(raf)
  }, [notes, layout, width, height, colors, ratio, status, beats, barBeats, duration, row.id])

  const timeAt = (clientX: number) => {
    const r = box.current!.getBoundingClientRect()
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * duration
  }
  const grab = useSeekOrDrag(timed, state, timeAt, { reverse: false, beat: spb })
  const empty = clip != null && clip.notes.length === 0

  return (
    <div className="relative flex min-h-0 flex-col">
      {showRuler && (
        <>
          <div className="relative h-4 shrink-0">
            {ruler.map((m) => (
              <span
                key={m.label}
                className="absolute top-0 h-3.5 border-l border-line2 pl-1 font-mono text-micro leading-3.5 text-text3"
                style={{ left: `${m.x * 100}%` }}
              >
                {m.label}
              </span>
            ))}
          </div>
          <div className="relative mt-1 h-[3px] shrink-0">
            {looping && <div className="absolute inset-x-0 top-0 h-[3px] rounded-full bg-accent-wave" />}
          </div>
        </>
      )}
      <div
        ref={box}
        className={cx(
          'relative h-24 min-h-6 rounded-sm',
          showRuler && 'mt-1.5',
          grab.canDrag && 'cursor-grab active:cursor-grabbing',
          !row.online && 'opacity-50'
        )}
        role="slider"
        tabIndex={0}
        aria-label={`Notes of ${row.name}${processing.label ? `, heard at ${processing.label}` : ''}. Click or use the arrow keys to play from a position${grab.canDrag ? ', or drag it into your DAW' : ''}.`}
        aria-valuemin={0}
        aria-valuemax={Math.round(duration * 100) / 100}
        {...grab.aria}
        {...grab.handlers}
        onMouseMove={(e) => {
          const t = timeAt(e.clientX)
          const x = duration ? t / duration : 0
          if (hoverRef.current) {
            hoverRef.current.style.opacity = '1'
            hoverRef.current.style.left = `${x * 100}%`
          }
          if (hoverLabel.current) {
            hoverLabel.current.style.left = x > 0.7 ? 'auto' : ''
            hoverLabel.current.style.right = x > 0.7 ? '6px' : ''
          }
          if (hoverText.current) {
            const hint = !row.online
              ? ' · drive not connected'
              : !grab.canDrag
                ? ''
                : state.kind === 'rendering'
                  ? ' · Rendering…'
                  : ' · drag into your DAW'
            hoverText.current.textContent = `${barBeat(t, spb, barBeats)}${hint}`
          }
        }}
        onMouseLeave={() => {
          grab.cancel()
          if (hoverRef.current) hoverRef.current.style.opacity = '0'
        }}
      >
        <canvas ref={canvas} style={{ width: width || '100%', height: height || '100%' }} className="absolute inset-0 block" />
        {empty && <span className="absolute inset-0 grid place-items-center text-ui text-text3">This MIDI file has no notes</span>}
        {layout.laneHeight >= 11 &&
          layout.lanes.map((r, i) => (
            <span
              key={r}
              className="pointer-events-none absolute left-1 -translate-y-1/2 rounded-sm bg-panel/85 px-1 font-mono text-micro leading-none text-text3"
              style={{ top: layout.notesHeight + (i + 0.5) * layout.laneHeight }}
            >
              {narrow ? DRUM_INITIALS[r] : DRUM_LABELS[r]}
            </span>
          ))}
        <div ref={hoverRef} className="pointer-events-none absolute top-0 bottom-0 w-px bg-text3 opacity-0" style={{ left: 0 }}>
          <span
            ref={hoverLabel}
            className={cx('absolute left-1.5 rounded bg-raised2 px-1 text-micro whitespace-nowrap', showRuler ? '-top-5' : 'top-1')}
          >
            <span ref={hoverText} className="font-mono text-text2 tabular" />
          </span>
        </div>
      </div>
    </div>
  )
}

/** The voice MIDI notes play on: the Lab's three. */
export function MidiSound() {
  const voice = usePrefs((s) => s.midiVoice)
  return (
    <Segmented
      size="sm"
      label="Sound MIDI notes play on"
      value={voice}
      onChange={setMidiVoice}
      options={[
        { value: 'keys', label: 'Keys', title: 'Electric piano' },
        { value: 'pad', label: 'Pad', title: 'Slow, soft, wide' },
        { value: 'pluck', label: 'Pluck', title: 'Plucked string' }
      ]}
    />
  )
}

/**
 * Sends a MIDI file's notes to your DAW, to hear them on the instrument of its selected track, or back to Saga's
 * sounds. With no port to send to yet (Windows can't make one for Saga), it asks which first.
 */
export function DawButton() {
  const output = useMidiOut((s) => s.output)
  if (!output) return null
  const on = output.enabled

  const pickPort = async (el: HTMLElement) => {
    await useMidiOut.getState().load()
    const { ports } = useMidiOut.getState()
    openMenuBelow(
      el,
      ports.length
        ? ports.map((port) => ({ label: port, onSelect: () => void setMidiOutput({ enabled: true, port }) }))
        : [{ label: 'No MIDI ports. Make one with loopMIDI, then pick it here.', disabled: true }]
    )
  }

  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={(e) => {
        if (!on && needsPort(useMidiOut.getState())) void pickPort(e.currentTarget)
        else void setMidiOutput({ enabled: !on })
      }}
      title={
        on
          ? `The notes go to your DAW through “${output.port ?? OWN_PORT_NAME}” on ${channelLabel(output.channel).toLowerCase()}. Click to hear them on Saga's sounds.`
          : 'Send the notes to your DAW, to hear them on the instrument of its selected track'
      }
      className={cx(
        'flex h-7 items-center gap-1.5 rounded-md border px-2 text-small',
        on ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line2 text-text2 hover:bg-raised hover:text-text'
      )}
    >
      <Cable size={14} strokeWidth={1.75} aria-hidden="true" />
      DAW
    </button>
  )
}

/**
 * The drum kit a MIDI file plays: the one-shot from your library for each drum sound it uses. Click one to pick
 * another; a dot on the button says something has nothing to play.
 */
export function KitButton({ row }: { row: SampleRow }) {
  const clip = useMidiClip(row)
  const used = useMemo(() => drumsIn(clip?.notes ?? parseRoll(row.roll)), [clip, row.roll])
  const [slots, setSlots] = useState<KitSlot[] | null>(null)
  // Loaded for each file (for the dot) and again on opening, since the library may have changed. A kit that can't be
  // loaded shows every drum as silent, which is what you'd hear.
  const load = () => api.midiKit().then(setSlots, () => setSlots([]))
  useEffect(() => {
    api.midiKit().then(setSlots, () => setSlots([]))
  }, [row.id])
  const slot = (r: DrumRole) => slots?.find((s) => s.role === r)
  const missing = used.filter((r) => slots != null && !slot(r)?.sample)

  const choose = (el: HTMLElement, s: KitSlot) => {
    const pick = async (id: number | null) => {
      const next = await setMidiKit(s.role, id)
      if (next) setSlots(next)
    }
    const items: MenuItem[] = s.candidates.map((c) => ({ label: c.name, checked: c.id === s.sample?.id, onSelect: () => void pick(c.id) }))
    if (s.chosen) items.push('separator', { label: 'Let Saga choose', onSelect: () => void pick(null) })
    openMenuBelow(
      el,
      items.length ? items : [{ label: `No ${DRUM_LABELS[s.role].toLowerCase()} one-shots in your library`, disabled: true }]
    )
  }

  return (
    <Popover
      side="above"
      align="right"
      trigger={({ open, toggle }) => (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            if (!open) void load()
            toggle()
          }}
          title={
            missing.length
              ? `Nothing in your library plays the ${missing.map((r) => DRUM_LABELS[r].toLowerCase()).join(', ')}`
              : 'The one-shots that play the drums'
          }
          className="relative flex h-7 items-center gap-1.5 rounded-md border border-line2 px-2 text-small text-text2 hover:bg-raised hover:text-text"
        >
          <Drum size={14} strokeWidth={1.75} aria-hidden="true" />
          Kit
          {missing.length > 0 && <span aria-label="Some drums are silent" className="h-1.5 w-1.5 rounded-full bg-accent" />}
        </button>
      )}
    >
      {() => (
        <div className="flex w-72 flex-col gap-2.5 p-3 text-left">
          <SectionLabel>Drum kit</SectionLabel>
          {slots && used.length > 0 && missing.length === used.length ? (
            <p className="m-0 text-ui text-text2">Add a folder with drum one-shots to hear drum MIDI.</p>
          ) : (
            <p className="m-0 text-small text-text3">
              One-shots from your library play the drums. Right-click any one-shot to use it here.
            </p>
          )}
          {slots == null ? (
            <p className="m-0 text-small text-text3">Loading…</p>
          ) : (
            <div className="flex flex-col gap-0.5">
              {used.map((r) => {
                const s = slot(r)
                return (
                  <div key={r} className="flex items-center gap-2">
                    <span className="w-[4.5rem] shrink-0 text-ui text-text2">{DRUM_LABELS[r]}</span>
                    {s?.sample ? (
                      <button
                        type="button"
                        onClick={(e) => choose(e.currentTarget, s)}
                        title={s.chosen ? 'Picked by you. Click to pick another.' : 'Click to pick another'}
                        className="flex h-7 min-w-0 flex-1 items-center rounded-md px-1.5 text-left text-ui hover:bg-raised"
                      >
                        <span className="truncate">{s.sample.name}</span>
                        {s.chosen && <span className="ml-1.5 shrink-0 text-micro text-accent-ink">yours</span>}
                      </button>
                    ) : (
                      <span className="flex-1 px-1.5 py-1 text-small leading-snug text-text3">
                        No {DRUM_LABELS[r].toLowerCase()} in your library, so those hits are silent
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
    </Popover>
  )
}
