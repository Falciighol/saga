import { Download, FolderPlus, FolderSearch, HardDrive, ListEnd, Plus, Repeat, SlidersHorizontal, Trash2, Volume2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useElementSize, useElementWidth } from '../hooks/useElementSize'
import { useMidiClip } from '../hooks/useMidiClip'
import { usePalette } from '../hooks/useTheme'
import {
  askProjectKey,
  collectionSubmenu,
  findSimilar,
  keySubmenu,
  NOT_FOR_MIDI,
  openEditor,
  reveal,
  setPlayNext,
  tempoSubmenu,
  toggleLoop
} from '../lib/actions'
import { api, errorMessage } from '../lib/api'
import { barsCount, ESTIMATE, fmtBpm, fmtChannels, fmtClock, fmtDb, fmtRate, hasTempo, sourceHint } from '../lib/format'
import { midiFacts, parseRoll } from '../lib/midi'
import { modKey, revealLabel } from '../lib/platform'
import { DEFAULT_EDIT, type Processing } from '../lib/processing'
import { useRender, type RenderState } from '../lib/renders'
import { usePixelRatio } from '../lib/scale'
import { toastFloor } from '../lib/toastPlace'
import type { SampleRow } from '../lib/types'
import { decodePeaks, setupCanvas, toBars } from '../lib/waveform'
import { useBrowse } from '../store/browse'
import { revertEdits } from '../store/cuts'
import { useMidiOut } from '../store/midiOut'
import { savedIn, useIsTake, useRecord } from '../store/record'
import { playerPosition, useLoopOn, usePlayer } from '../store/player'
import { usePrefs } from '../store/prefs'
import { useEdit, useEdits, useProject } from '../store/project'
import { toast } from '../store/toasts'
import { openMenuBelow, type MenuItem } from './Menu'
import { DawButton, KitButton, MidiSound, NoteView } from './NoteView'
import { Popover } from './Popover'
import {
  Button,
  card,
  cx,
  Divider,
  EmptyState,
  FavoriteButton,
  IconButton,
  Kbd,
  MetronomeIcon,
  Pill,
  PlayButton,
  ReverseIcon,
  SectionLabel,
  SimilarIcon,
  Switch,
  Tag,
  ValueButton
} from './ui'
import { WaveRanges } from './WaveRanges'
import { Clock, DragTile, PitchStepper, PLAY_NEXT_LABEL, useSeekOrDrag } from './PlayerControls'

/** The waveform as you hear it: reversed when reversing, with the loop region highlighted and the editor's cuts marked. */
function BigWaveform({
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
  // The box is 96px tall when the panel has room, and shrinks first when the window is short or zoomed in.
  const [box, { width, height }] = useElementSize<HTMLDivElement>()
  const canvas = useRef<HTMLCanvasElement>(null)
  const hoverRef = useRef<HTMLDivElement>(null)
  const hoverLabel = useRef<HTMLSpanElement>(null)
  const hoverTime = useRef<HTMLSpanElement>(null)
  const hoverHint = useRef<HTMLSpanElement>(null)
  const colors = usePalette()
  const ratio = usePixelRatio()
  const status = usePlayer((s) => (s.id === row.id ? s.status : 'idle'))
  const looping = useLoopOn(row)
  const step = 3
  const duration = row.duration ?? 0
  const reverse = processing.params.reverse
  const bars = barsCount(duration, processing.sourceBpm)
  const toX = (t: number) => (duration ? (reverse ? duration - t : t) / duration : 0)

  const values = useMemo(() => {
    const p = decodePeaks(row.peaks)
    if (!p || !width) return null
    const v = toBars(p, Math.floor(width / step))
    return reverse ? v.slice().reverse() : v
  }, [row.peaks, width, reverse])

  const ruler = useMemo(() => {
    if (!width || !duration) return []
    if (bars) {
      const every = bars > 16 ? 4 : bars > 8 ? 2 : 1
      return Array.from({ length: Math.ceil(bars / every) }, (_, i) => ({
        x: toX((i * every * duration) / bars),
        label: String(i * every + 1)
      }))
    }
    return [0, 0.25, 0.5, 0.75].map((f) => ({ x: f, label: `${(duration * (reverse ? 1 - f : f)).toFixed(duration < 2 ? 2 : 1)} s` }))
  }, [width, duration, bars, reverse])

  const rs = toX(processing.regionStart)
  const re = toX(processing.regionEnd)
  const regionLeft = Math.min(rs, re)
  const regionRight = Math.max(rs, re)
  const partial = processing.params.regionStart != null
  const cuts = processing.params.cuts

  useEffect(() => {
    const c = canvas.current
    if (!c || !width || !height) return
    const draw = () => {
      const ctx = setupCanvas(c, width, height)
      if (!ctx) return
      ctx.clearRect(0, 0, width, height)
      if (bars) {
        const beats = bars * 4
        for (let b = 1; b < beats; b++) {
          const x = Math.round((b / beats) * width) + 0.5
          ctx.fillStyle = b % 4 === 0 ? colors.line2 : colors.line
          if (b % 4 === 0 || beats <= 32) ctx.fillRect(x, 0, 1, height)
        }
      }
      const s = usePlayer.getState()
      const active = s.id === row.id && s.status !== 'idle'
      const pos = active ? toX(playerPosition(s)) : null
      const count = Math.floor(width / step)
      const mid = height / 2
      ctx.lineCap = 'round'
      ctx.lineWidth = 2
      if (!values) {
        ctx.fillStyle = colors.wave
        for (let i = 0; i < count; i += 2) ctx.fillRect(i * step, mid - 0.5, 2, 1)
      } else {
        const lo = Math.round(regionLeft * count)
        const hi = Math.round(regionRight * count)
        const cut = pos == null ? -1 : Math.round(pos * count)
        const edges = cuts.map((c) => [toX(c.start) * count, toX(c.end) * count].sort((a, b) => a - b))
        const isCut = (i: number) => edges.some(([a, b]) => i + 0.5 >= a && i + 0.5 <= b)
        const pass = (from: number, to: number, color: string, ghost = false) => {
          if (to <= from) return
          ctx.strokeStyle = color
          ctx.beginPath()
          for (let i = from; i < to; i++) {
            if (isCut(i) !== ghost) continue
            const a = Math.max(0.5, values[i] * (mid - 2))
            const x = i * step + step / 2
            ctx.moveTo(x, mid - a)
            ctx.lineTo(x, mid + a)
          }
          ctx.stroke()
        }
        // What's cut out or silenced is a ghost. Outside the loop region is dimmed; inside, played audio is in the accent color.
        ctx.globalAlpha = 0.55
        pass(0, count, colors.wave, true)
        ctx.globalAlpha = 1
        pass(0, lo, colors.wave)
        pass(hi, count, colors.wave)
        // The display is flipped when reversing, so playback always moves left to right.
        if (cut >= 0) {
          const c = Math.min(hi, Math.max(lo, cut))
          pass(lo, c, colors.accentWave)
          pass(c, hi, colors.wave2)
        } else pass(lo, hi, colors.wave2)
      }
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
  }, [values, width, height, colors, ratio, status, bars, row.id, regionLeft, regionRight, reverse, cuts])

  const timeAt = (clientX: number) => {
    const r = box.current!.getBoundingClientRect()
    const f = Math.max(0, Math.min(1, (clientX - r.left) / r.width))
    return (reverse ? 1 - f : f) * duration
  }
  const grab = useSeekOrDrag(row, state, timeAt, { reverse, beat: processing.params.beat })

  return (
    <div className="relative flex min-h-0 flex-col">
      {showRuler && (
        <>
          <div className="relative h-4 shrink-0">
            {ruler.map((m) => (
              <span
                key={m.label}
                // Reversed bars run leftwards from where they start, so their labels hang left of the line. Seconds are
                // points in time, not spans, and keep to the right.
                className={cx(
                  'absolute top-0 h-3.5 font-mono text-micro leading-3.5 text-text3',
                  reverse && bars ? '-translate-x-full border-r border-line2 pr-1' : 'border-l border-line2 pl-1'
                )}
                style={{ left: `${m.x * 100}%` }}
              >
                {m.label}
              </span>
            ))}
          </div>
          <div className="relative mt-1 h-[3px] shrink-0">
            {looping && (
              <div
                className="absolute top-0 h-[3px] rounded-full bg-accent-wave"
                style={{ left: `${regionLeft * 100}%`, width: `${(regionRight - regionLeft) * 100}%` }}
              />
            )}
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
        aria-label={`Waveform of ${row.name}. Click or use the arrow keys to play from a position${grab.canDrag ? ', or drag it into your DAW' : ''}.`}
        aria-valuemin={0}
        aria-valuemax={Math.round(duration * 100) / 100}
        {...grab.aria}
        {...grab.handlers}
        onMouseMove={(e) => {
          const t = timeAt(e.clientX)
          const x = toX(t)
          if (hoverRef.current) {
            hoverRef.current.style.opacity = '1'
            hoverRef.current.style.left = `${x * 100}%`
          }
          // The readout sits right of the line, and flips to its left near the end so it stays in the panel.
          if (hoverLabel.current) {
            hoverLabel.current.style.left = x > 0.7 ? 'auto' : ''
            hoverLabel.current.style.right = x > 0.7 ? '6px' : ''
          }
          if (hoverTime.current) hoverTime.current.textContent = fmtClock(t)
          if (hoverHint.current) {
            hoverHint.current.textContent = !row.online
              ? ' · drive not connected'
              : !grab.canDrag
                ? ''
                : state.kind === 'rendering'
                  ? ' · Rendering…'
                  : ' · drag into your DAW'
          }
        }}
        onMouseLeave={() => {
          grab.cancel()
          if (hoverRef.current) hoverRef.current.style.opacity = '0'
        }}
      >
        {partial && (
          <div
            className="pointer-events-none absolute top-0 bottom-0 bg-accent-soft"
            style={{ left: `${regionLeft * 100}%`, width: `${(regionRight - regionLeft) * 100}%` }}
          />
        )}
        <canvas ref={canvas} style={{ width: width || '100%', height: height || '100%' }} className="absolute inset-0 block" />
        <WaveRanges
          ranges={cuts.map((c) => ({
            start: c.start,
            end: c.end,
            look: c.silence ? 'muted' : 'removed',
            label: c.silence ? 'Silenced' : 'Cut out'
          }))}
          toX={(t) => toX(t) * width}
          width={width}
        />
        <div ref={hoverRef} className="pointer-events-none absolute top-0 bottom-0 w-px bg-text3 opacity-0" style={{ left: 0 }}>
          <span
            ref={hoverLabel}
            className={cx(
              'absolute left-1.5 rounded bg-panel px-1 text-micro whitespace-nowrap ring-1 ring-line2',
              showRuler ? '-top-5' : 'top-1'
            )}
          >
            <span ref={hoverTime} className="font-mono text-text2 tabular" />
            <span ref={hoverHint} className="text-text2" />
          </span>
        </div>
      </div>
    </div>
  )
}

/** Shows the first `limit` tags as chips and the rest behind a "+N" button, so the file name keeps its room. */
function TagEditor({ row, limit }: { row: SampleRow; limit: number }) {
  const [adding, setAdding] = useState(false)
  const [value, setValue] = useState('')
  // Set once Enter or Escape has dealt with the input, so the blur that follows doesn't add the tag again.
  const finished = useRef(false)
  const patchRow = useBrowse((s) => s.patchRow)
  const rest = row.tags.slice(limit)

  const save = async (tags: string[]) => {
    try {
      const updated = await api.setUserTags(row.id, tags)
      if (updated) patchRow(row.id, { tags: updated.tags, userTags: updated.userTags })
    } catch (e) {
      toast(errorMessage(e))
    }
  }

  // Tags Saga found are listed for reference; the ones you added can be removed from here too.
  const showRest = (el: HTMLElement) => {
    const found = rest.filter((t) => !row.userTags.includes(t))
    const mine = rest.filter((t) => row.userTags.includes(t))
    const items: MenuItem[] = found.map((t) => ({ label: t, disabled: true }))
    if (found.length && mine.length) items.push('separator')
    for (const t of mine) items.push({ label: `Remove tag “${t}”`, onSelect: () => void save(row.userTags.filter((x) => x !== t)) })
    openMenuBelow(el, items)
  }

  return (
    <div className="flex shrink-0 items-center gap-1">
      {row.tags.slice(0, limit).map((t) => (
        <Tag
          key={t}
          className="shrink-0"
          removeLabel={`Remove tag ${t}`}
          onRemove={row.userTags.includes(t) ? () => void save(row.userTags.filter((x) => x !== t)) : undefined}
        >
          {t}
        </Tag>
      ))}
      {rest.length > 0 && (
        <button
          type="button"
          onClick={(e) => showRest(e.currentTarget)}
          title={rest.join(', ')}
          aria-label={`${rest.length} more ${rest.length === 1 ? 'tag' : 'tags'}: ${rest.join(', ')}`}
          className="shrink-0 rounded"
        >
          <Tag className="font-mono tabular">+{rest.length}</Tag>
        </button>
      )}
      {adding ? (
        <input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => {
            // Clicking away keeps what you typed, like pressing Enter.
            if (!finished.current && value.trim()) void save([...row.userTags, value.trim()])
            setValue('')
            setAdding(false)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && value.trim()) {
              finished.current = true
              void save([...row.userTags, value.trim()])
              setValue('')
              setAdding(false)
            }
            if (e.key === 'Escape') {
              e.stopPropagation()
              finished.current = true
              setValue('')
              setAdding(false)
            }
          }}
          placeholder="tag"
          aria-label="New tag"
          className="h-5.5 w-24 rounded border border-accent bg-transparent px-1.5 text-small text-text outline-none"
        />
      ) : (
        <button
          type="button"
          onClick={() => {
            finished.current = false
            setAdding(true)
          }}
          className="flex h-5.5 items-center gap-0.5 rounded border border-dashed border-line2 px-2 text-small text-text3 hover:border-line3 hover:text-text"
        >
          <Plus size={11} strokeWidth={2.5} /> Tag
        </button>
      )}
    </div>
  )
}

function TempoReadout({ row, processing }: { row: SampleRow; processing: Processing }) {
  const edit = useEdit(row.id)
  const update = useEdits((s) => s.update)
  const project = useProject()
  const fixed = usePrefs((s) => s.bpmFixed)
  // Changing the tempo Saga keeps for the sample is in the same menu as the ways of playing it, under its own name,
  // so "Play at half time" (this session) and "Set to half" (kept) can't be mistaken for each other.
  const byHand: MenuItem = { label: "Change the sample's tempo", submenu: tempoSubmenu([row.id], [row]) }
  if (!hasTempo(row)) {
    return (
      <ValueButton
        onClick={(e) => openMenuBelow(e.currentTarget, tempoSubmenu([row.id], [row]))}
        title={row.bpmSource === 'user' ? 'No tempo, set by you' : 'Give it a tempo'}
      >
        <span className="text-text2">{row.kind === 'oneshot' && row.bpmSource !== 'user' ? 'One-shot' : 'No tempo'}</span>
      </ValueButton>
    )
  }
  const menu = (el: HTMLElement) => {
    // A MIDI file plays its beats at the project tempo, so half time and stretching don't come into it.
    if (row.kind === 'midi') {
      openMenuBelow(el, tempoSubmenu([row.id], [row]))
      return
    }
    const items: MenuItem[] = [
      {
        label: 'Half or double time, whichever fits the project',
        checked: edit.multiplier === 'auto',
        onSelect: () => update(row.id, { multiplier: 'auto' })
      },
      {
        label: `Play at half time (${fmtBpm(row.bpm! / 2)})`,
        checked: edit.multiplier === 0.5,
        onSelect: () => update(row.id, { multiplier: 0.5 })
      },
      { label: `Play as tagged (${fmtBpm(row.bpm!)})`, checked: edit.multiplier === 1, onSelect: () => update(row.id, { multiplier: 1 }) },
      {
        label: `Play at double time (${fmtBpm(row.bpm! * 2)})`,
        checked: edit.multiplier === 2,
        onSelect: () => update(row.id, { multiplier: 2 })
      },
      'separator',
      { label: 'Stretch — keep the pitch', checked: processing.mode === 'stretch', onSelect: () => update(row.id, { mode: 'stretch' }) },
      { label: 'Repitch — like tape', checked: processing.mode === 'repitch', onSelect: () => update(row.id, { mode: 'repitch' }) },
      'separator',
      byHand
    ]
    openMenuBelow(el, items)
  }
  const changed = Math.abs(processing.rate - 1) > 1e-4
  const est = row.bpmSource === 'audio' ? ESTIMATE : ''
  // The readout starts from the file's own tempo, the one the list shows, and marks half or double time after it:
  // "174 ½× → 120" rather than "87 → 120".
  const counted = processing.multiplier === 0.5 ? '½×' : processing.multiplier === 2 ? '2×' : ''
  const file = `${est}${fmtBpm(row.bpm!, fixed)}`
  // The speed is hidden next to the tempo when the panel is narrow, so the tooltip always carries it.
  const speed = changed ? `Playing at ×${processing.rate.toFixed(3)}${processing.mode === 'repitch' ? ', like tape' : ''}. ` : ''
  const half = counted
    ? `Counted at ${processing.multiplier === 0.5 ? 'half' : 'double'} time (${fmtBpm(processing.sourceBpm!, fixed)} BPM). `
    : ''
  const about =
    row.kind === 'midi'
      ? `${sourceHint('Tempo', row.bpmSource, true) ?? 'Tempo'}. Click to set it yourself.`
      : row.bpmSource === 'audio'
        ? `${sourceHint('Tempo', 'audio')}. Half and double time, and setting it yourself, are in this menu.`
        : row.bpmSource === 'user'
          ? `${sourceHint('Tempo', 'user')}. Tempo options`
          : 'Tempo options'
  return (
    <ValueButton onClick={(e) => menu(e.currentTarget)} title={half + speed + about}>
      <span>
        {file}
        {counted && <span className="text-accent-ink"> {counted}</span>}
        {changed ? ` → ${fmtBpm(Math.round(processing.targetBpm! * 100) / 100, fixed)}` : ' BPM'}
      </span>
      <span className="text-small text-text3 @max-[1000px]/preview:hidden">
        {changed ? `×${processing.rate.toFixed(3)}${processing.mode === 'repitch' ? ' tape' : ''}` : project.sync ? 'in sync' : 'original'}
      </span>
    </ValueButton>
  )
}

/** The preview volume: a slider when the panel has room, a button that opens one above it when it doesn't. */
function VolumeControl() {
  const volume = usePrefs((s) => s.volume)
  const slider = (className: string) => (
    <input
      type="range"
      min={0}
      max={1}
      step={0.01}
      value={volume}
      aria-label="Preview volume"
      onChange={(e) => {
        const v = Number(e.target.value)
        usePrefs.getState().set({ volume: v })
        void api.setVolume(v)
      }}
      className={className}
    />
  )
  return (
    <>
      <label className="flex items-center gap-2 text-text3 @max-[1100px]/preview:hidden" title="Preview volume">
        <Volume2 size={16} strokeWidth={1.75} aria-hidden="true" />
        {slider('w-20')}
      </label>
      <div className="hidden @max-[1100px]/preview:block">
        <Popover
          side="above"
          align="right"
          className="flex items-center px-3 py-2.5"
          trigger={({ open, toggle }) => (
            <IconButton label="Preview volume" active={open} aria-expanded={open} onClick={toggle}>
              <Volume2 strokeWidth={1.75} />
            </IconButton>
          )}
        >
          {() => slider('w-32')}
        </Popover>
      </div>
    </>
  )
}

/**
 * How many tags fit beside the file name at a panel width. Everything else in the panel steps down
 * with container queries on `/preview`; tags need a count for their "+N" button, so they use the measured width.
 */
const tagLimit = (width: number) => (width === 0 || width >= 960 ? 3 : width >= 600 ? 1 : 0)

/** Below this height of the list area (a small window or a large interface size), the panel goes compact. */
const SHORT_AREA = 560

export function PreviewPanel() {
  const row = useBrowse((s) => s.selected)
  const { state, processing, retry } = useRender(row)
  const [panel, width] = useElementWidth<HTMLElement>()
  const [short, setShort] = useState(false)
  const ready = row != null && processing != null

  useEffect(() => {
    const area = panel.current?.parentElement
    if (!area) return
    const ro = new ResizeObserver(([e]) => setShort(e.contentRect.height < SHORT_AREA))
    ro.observe(area)
    return () => ro.disconnect()
  }, [panel])

  useEffect(() => toastFloor(panel.current), [panel])

  // One section for both states, so the width measurement survives selecting and clearing a sample. Its height is
  // what the content needs (264px in a roomy window), capped at half the list area so the list keeps its rows; the
  // waveform gives way first. When even a compact panel doesn't fit, it scrolls rather than cutting controls off.
  return (
    <section
      ref={panel}
      aria-label="Preview"
      className={cx(
        card,
        '@container/preview mx-4 mb-4 flex max-h-[50%] min-h-0 shrink-0 flex-col',
        !ready ? 'h-[264px] justify-center' : short ? 'gap-2 overflow-y-auto px-4 pt-3 pb-2.5' : 'gap-3 px-4 pt-4 pb-3.5'
      )}
    >
      {ready ? (
        <PreviewBody row={row} state={state} processing={processing} retry={retry} tags={tagLimit(width)} short={short} />
      ) : (
        <EmptyState title="Select a sample to preview it">
          <span className="flex flex-wrap justify-center gap-x-3.5 gap-y-1">
            <span>
              <Kbd>↑</Kbd> <Kbd>↓</Kbd> to browse
            </span>
            <span>
              <Kbd>Space</Kbd> to play
            </span>
            <span>
              <Kbd>F</Kbd> to favorite
            </span>
            <span>drag any row into your DAW</span>
          </span>
        </EmptyState>
      )}
    </section>
  )
}

function PreviewBody({
  row,
  state,
  processing,
  retry,
  tags,
  short
}: {
  row: SampleRow
  state: RenderState
  processing: Processing
  retry: () => void
  tags: number
  short: boolean
}) {
  const selectedIndex = useBrowse((s) => s.selectedIndex)
  const toggleFavorite = useBrowse((s) => s.toggleFavorite)
  const status = usePlayer((s) => (s.id === row.id ? s.status : 'idle'))
  const playNext = usePrefs((s) => s.playNext)
  const project = useProject()
  const edit = useEdit(row.id)
  const update = useEdits((s) => s.update)
  const take = useIsTake(row)

  const playing = status === 'playing' || status === 'loading'
  const loopOn = useLoopOn(row)
  const segments = row.dir.split('/').filter(Boolean)
  const midi = row.kind === 'midi'
  const clip = useMidiClip(row)
  const midiNotes = clip?.notes ?? parseRoll(row.roll)
  const sendingOut = useMidiOut((s) => s.output?.enabled ?? false)
  // Counted at the tempo the ruler and beat grid use, so half time reads the same in both places.
  const bars = barsCount(row.duration, processing.sourceBpm)
  const edited = edit !== DEFAULT_EDIT
  // Length and loudness come before the format details, so a cut-off line loses the least useful part, and the
  // format details are hidden first when the panel narrows.
  const meta = midi
    ? midiFacts(row, clip).map((text) => ({ text, detail: false }))
    : [
        { text: row.ext.toUpperCase() },
        { text: bars ? `${bars} ${bars === 1 ? 'bar' : 'bars'}` : '' },
        { text: fmtDb(row.loudness, 'LUFS') || fmtDb(row.peakDb, 'dB peak') },
        { text: fmtRate(row.sampleRate), detail: true },
        { text: row.bitDepth ? `${row.bitDepth}-bit` : '', detail: true },
        { text: fmtChannels(row.channels), detail: true }
      ].filter((m) => m.text)
  // The tempo, pitch and key labels and dividers, which come back when that group has a line to itself (see below).
  const fitLabel = '@max-[1000px]/preview:hidden @max-[820px]/preview:block @max-[560px]/preview:hidden'
  // Below these widths a labelled button keeps only its icon; the label stays for screen readers.
  const iconOnly = '@max-[860px]/preview:w-8 @max-[860px]/preview:px-0'

  return (
    <>
      {/* The name and its details take the line; when the actions no longer fit beside a 20rem name, they wrap below it. */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-2.5">
        <div className="flex min-w-0 flex-1 basis-80 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="min-w-0 truncate text-title font-semibold tracking-[-0.01em]">
              {row.name}
              <span className="font-normal text-text4">.{row.ext}</span>
            </span>
            <FavoriteButton on={row.favorite} size="sm" onClick={() => toggleFavorite(row)} />
            <TagEditor row={row} limit={tags} />
          </div>
          <div className="flex min-w-0 gap-3.5 text-small whitespace-nowrap text-text3">
            {!row.online && (
              <Pill>
                <HardDrive />
                Drive not connected
              </Pill>
            )}
            <span className="min-w-[6ch] truncate">{segments.length ? segments.join('  ›  ') : row.pack}</span>
            <span className="min-w-0 truncate font-mono">
              {meta.map((m, i) => (
                <span key={i} className={cx(m.detail && '@max-[980px]/preview:hidden')}>
                  {i > 0 && ' · '}
                  {m.text}
                </span>
              ))}
            </span>
          </div>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {edited && (
            <Button variant="subtle" onClick={() => revertEdits(row)}>
              Revert edits
            </Button>
          )}
          {/* Both work from the sound, which a MIDI file doesn't have yet. */}
          <Button
            disabled={midi}
            onClick={() => findSimilar(row)}
            title={midi ? NOT_FOR_MIDI : 'Find samples that sound like this one (G)'}
            className="@max-[980px]/preview:w-8 @max-[980px]/preview:px-0"
          >
            <SimilarIcon />
            <span className="@max-[980px]/preview:sr-only">Find similar</span>
          </Button>
          <Button disabled={midi} onClick={() => openEditor(row)} title={midi ? NOT_FOR_MIDI : 'Edit and sync (E)'} className={iconOnly}>
            <SlidersHorizontal strokeWidth={1.75} />
            <span className="@max-[860px]/preview:sr-only">Edit</span>
          </Button>
          {take ? (
            <>
              <Button
                onClick={() => void useRecord.getState().save(row.id)}
                title={`Save this take to ${savedIn(row)}, in your library. Dragging it out saves it too.`}
                className={iconOnly}
              >
                <Download strokeWidth={1.75} />
                <span className="@max-[860px]/preview:sr-only">Save</span>
              </Button>
              <IconButton variant="ghost" label="Move this take to the Trash" onClick={() => useRecord.getState().remove([row.id])}>
                <Trash2 strokeWidth={1.75} />
              </IconButton>
            </>
          ) : (
            <>
              <Button
                title="Add to a collection"
                onClick={async (e) => {
                  const el = e.currentTarget
                  try {
                    const member = await api.sampleCollections(row.id)
                    openMenuBelow(el, collectionSubmenu([row.id], member), 'right')
                  } catch (err) {
                    toast(`Couldn't load your collections: ${errorMessage(err)}`)
                  }
                }}
                className={iconOnly}
              >
                <FolderPlus strokeWidth={1.75} />
                <span className="@max-[860px]/preview:sr-only">Collect</span>
              </Button>
              <IconButton variant="ghost" label={`${revealLabel()} (${modKey}⇧R)`} onClick={() => void reveal(row.path)}>
                <FolderSearch strokeWidth={1.75} />
              </IconButton>
            </>
          )}
          <DragTile row={row} state={state} processing={processing} onRetry={retry} />
        </div>
      </div>

      {midi ? (
        <NoteView row={row} processing={processing} state={state} ruler={!short} />
      ) : (
        <BigWaveform row={row} processing={processing} state={state} ruler={!short} />
      )}

      {/* Steps down as the panel narrows: the volume slider becomes a button below 1100px, the section labels and
          the speed go below 1000px, and below 820px tempo, pitch and key move to a line of their own, where the
          labels fit again until 560px. */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2.5">
        <div className="flex items-center gap-3">
          <PlayButton
            transport
            size="lg"
            playing={playing}
            title={playing ? 'Pause (Space)' : 'Play (Space)'}
            aria-label={playing ? 'Pause (Space)' : 'Play (Space)'}
            onClick={() => {
              if (selectedIndex >= 0) useBrowse.getState().selectRow(row, selectedIndex, { play: false })
              usePlayer.getState().toggle(row)
            }}
          />
          <div className="flex gap-1">
            <IconButton label="Loop (L)" active={loopOn} aria-pressed={loopOn} onClick={() => toggleLoop(row)}>
              <Repeat strokeWidth={1.75} />
            </IconButton>
            <IconButton label={PLAY_NEXT_LABEL} active={playNext} aria-pressed={playNext} onClick={() => setPlayNext(!playNext)}>
              <ListEnd strokeWidth={1.75} />
            </IconButton>
            {/* A MIDI file plays forwards only. */}
            {!midi && (
              <IconButton
                label="Reverse (⇧R)"
                active={edit.reverse}
                aria-pressed={edit.reverse}
                onClick={() => update(row.id, { reverse: !edit.reverse })}
              >
                <ReverseIcon />
              </IconButton>
            )}
          </div>
        </div>
        <Divider className="@max-[820px]/preview:hidden" />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 @max-[820px]/preview:order-last @max-[820px]/preview:basis-full">
          <div className="flex items-center gap-1.5">
            <SectionLabel className={fitLabel}>Tempo</SectionLabel>
            <TempoReadout row={row} processing={processing} />
          </div>
          <Divider className={fitLabel} />
          <div className="flex items-center gap-2">
            <SectionLabel className={fitLabel}>Pitch</SectionLabel>
            <PitchStepper row={row} processing={processing} compact />
          </div>
          <Divider className={fitLabel} />
          <div className="flex items-center gap-2.5">
            <SectionLabel className={fitLabel}>Key</SectionLabel>
            <ValueButton
              onClick={(e) => openMenuBelow(e.currentTarget, keySubmenu([row.id], [row]))}
              title={[sourceHint('Key', row.keySource, row.kind === 'midi'), 'Click to set the key yourself'].filter(Boolean).join('. ')}
            >
              {processing.keyFrom
                ? `${row.keySource === 'audio' ? ESTIMATE : ''}${processing.keyTo && processing.keyTo !== processing.keyFrom ? `${processing.keyFrom} → ${processing.keyTo}` : processing.keyFrom}`
                : '—'}
            </ValueButton>
            <span title={project.key ? 'Transpose pitched samples to the project key (K)' : 'Pick a project key to match'}>
              <Switch
                size="sm"
                checked={project.matchKey && project.key != null}
                onChange={(v) => (project.key ? project.set({ matchKey: v }) : askProjectKey())}
                label="Match"
                className="whitespace-nowrap"
              />
            </span>
          </div>
          {midi && midiNotes.length > 0 && (
            <>
              <Divider className={fitLabel} />
              <div className="flex items-center gap-2">
                <SectionLabel className={fitLabel}>Sound</SectionLabel>
                {!sendingOut && midiNotes.some((n) => !n.drum) && <MidiSound />}
                {!sendingOut && midiNotes.some((n) => n.drum) && <KitButton row={row} />}
                <DawButton />
              </div>
            </>
          )}
        </div>
        <div className="flex flex-1 items-center justify-end gap-3">
          <Clock row={row} />
          <IconButton
            label="Metronome click"
            active={project.click}
            aria-pressed={project.click}
            onClick={() => project.set({ click: !project.click })}
            disabled={!processing.sourceBpm}
            title={processing.sourceBpm ? 'Metronome click' : 'Needs a sample with a tempo'}
          >
            <MetronomeIcon />
          </IconButton>
          <VolumeControl />
        </div>
      </div>
    </>
  )
}
