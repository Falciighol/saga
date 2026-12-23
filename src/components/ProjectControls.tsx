import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { dragOut, OPEN_PROJECT_KEY } from '../lib/actions'
import { api, errorMessage } from '../lib/api'
import { fmtBpm } from '../lib/format'
import { keyClip } from '../lib/keyMidi'
import { camelot, keyLongName, projectKeyLabel } from '../lib/keys'
import type { ProjectKey } from '../lib/processing'
import { isPlain, scaleById } from '../lib/theory'
import { usePrefs } from '../store/prefs'
import { useUi } from '../store/ui'
import { clockSummary, useMidiClock } from '../store/midiClock'
import { clampBpm, useProject } from '../store/project'
import { toast } from '../store/toasts'
import { KeyWheel } from './KeyWheel'
import { Popover } from './Popover'
import { Badge, Button, cx, fieldClass, GripIcon, Kbd, Switch } from './ui'

/** A pause this long between taps starts a new run. */
const TAP_RESET_MS = 2000

// One run of taps for the whole app, so the T key and every Tap button add to the same count.
let taps: number[] = []
let tapCount = 0
let tapReset: ReturnType<typeof setTimeout> | undefined
const tapListeners = new Set<() => void>()
const tapChanged = () => tapListeners.forEach((l) => l())

/**
 * Tap tempo: sets the project tempo from the average of the last few intervals, from the third tap on, and starts over
 * after a 2-second pause.
 */
export function tapTempo() {
  const now = performance.now()
  const last = taps[taps.length - 1]
  if (last && now - last > TAP_RESET_MS) taps = []
  taps = [...taps.slice(-7), now]
  tapCount = last && now - last <= TAP_RESET_MS ? tapCount + 1 : 1
  if (taps.length >= 3) {
    const avg = (taps[taps.length - 1] - taps[0]) / (taps.length - 1)
    useProject.getState().set({ bpm: clampBpm(Math.round((60000 / avg) * 10) / 10) })
  }
  clearTimeout(tapReset)
  tapReset = setTimeout(() => {
    tapCount = 0
    tapChanged()
  }, TAP_RESET_MS)
  tapChanged()
}

/** Where the current run of taps is in a bar of four: 1 to 4, or 0 when nobody is tapping. */
function useTapBeat() {
  const count = useSyncExternalStore(
    (l) => {
      tapListeners.add(l)
      return () => tapListeners.delete(l)
    },
    () => tapCount
  )
  return count === 0 ? 0 : ((count - 1) % 4) + 1
}

/**
 * The Tap button. Four dots under the word count the beats of a bar as you tap, so it reads as something to tap along
 * on rather than press once, and shows the taps are landing (from the T key too).
 */
export function TapButton() {
  const beat = useTapBeat()
  return (
    <Button onClick={tapTempo} title="Tap along to set the tempo (T)" className="active:bg-raised2">
      <span className="flex flex-col items-center gap-1">
        <span className="leading-none">Tap</span>
        <span aria-hidden="true" className="flex gap-[3px]">
          {[1, 2, 3, 4].map((i) => (
            <span key={i} className={cx('size-1 rounded-full transition-colors duration-75', i <= beat ? 'bg-accent' : 'bg-text4/50')} />
          ))}
        </span>
      </span>
    </Button>
  )
}

/** A tempo to type, or to nudge with ↑ ↓ (⇧ by ten). Esc puts back what it was. */
export function BpmField({
  label,
  bpm,
  onChange,
  compact,
  title,
  children
}: {
  label: string
  bpm: number
  onChange: (bpm: number) => void
  compact?: boolean
  title?: string
  /** Goes after the unit. */
  children?: ReactNode
}) {
  const [draft, setDraft] = useState<string | null>(null)

  const commit = () => {
    if (draft == null) return
    const v = Number(draft.replace(',', '.'))
    // Clicking in and out again isn't a change, even when there are more decimals than it shows.
    if (Number.isFinite(v) && v > 0 && v !== Number(bpm.toFixed(2))) onChange(clampBpm(v))
    setDraft(null)
  }

  return (
    <label title={title} className={cx(fieldClass(), 'flex items-center gap-1.5 pr-2 pl-2')}>
      <input
        aria-label={label}
        value={draft ?? bpm.toFixed(2)}
        onFocus={(e) => {
          setDraft(bpm.toFixed(2))
          requestAnimationFrame(() => e.target.select())
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
          if (e.key === 'Escape') {
            setDraft(null)
            ;(e.target as HTMLInputElement).blur()
          }
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            const step = (e.shiftKey ? 10 : 1) * (e.key === 'ArrowUp' ? 1 : -1)
            const v = clampBpm(Math.round(bpm) + step)
            onChange(v)
            setDraft(v.toFixed(2))
          }
        }}
        className={cx(
          'bg-transparent text-right font-mono font-medium tabular text-text outline-none',
          compact ? 'w-[44px] text-small' : 'w-[52px] text-body'
        )}
      />
      <span className="text-micro text-text4">BPM</span>
      {children}
    </label>
  )
}

export function TempoControl({ compact }: { compact?: boolean }) {
  const bpm = useProject((s) => s.bpm)
  const set = useProject((s) => s.set)
  return (
    <div className="flex items-center gap-1.5">
      <BpmField label="Project tempo in BPM" bpm={bpm} onChange={(v) => set({ bpm: v })} compact={compact}>
        <FollowingDaw />
      </BpmField>
      {!compact && <TapButton />}
    </div>
  )
}

/**
 * Says the project tempo follows the DAW while that's on: filled while its clock comes in, outlined while Saga waits for
 * it, so a tempo typed by hand isn't a surprise when the DAW plays again and sets its own.
 */
function FollowingDaw() {
  const follow = useMidiClock((s) => s.clock?.follow ?? false)
  const status = useMidiClock((s) => s.status)
  if (!follow) return null
  const heard = status.state === 'running'
  // Until clock comes in, say where the setup steps are.
  const unheard = status.state === 'waiting' || status.state === 'off'
  const label = `${clockSummary(status)}${unheard ? ' The steps for your DAW are in Settings › MIDI out.' : ''}`
  return (
    <span role="img" aria-label={label} title={label}>
      <Badge tone={heard ? 'accent' : 'outline'}>DAW</Badge>
    </span>
  )
}

/** Drags the project key's scale into a DAW as a MIDI clip: a bar up the scale, then a bar for each related key if asked. */
function KeyMidi({ projectKey }: { projectKey: ProjectKey | null }) {
  const bpm = useProject((s) => s.bpm)
  const related = usePrefs((s) => s.keyMidiRelated)
  const setPrefs = usePrefs((s) => s.set)
  const clip = projectKey ? keyClip(projectKey, related) : null
  const label = `${fmtBpm(bpm)} BPM`
  const file = clip ? `${clip.name} (${label}).mid` : 'Pick a key first'
  return (
    <div className={cx('flex flex-col gap-1.5 self-stretch', !clip && 'pointer-events-none opacity-45')}>
      <div
        draggable={!!clip}
        role="button"
        tabIndex={-1}
        aria-label={`Drag into your DAW as MIDI: ${file}`}
        title={
          clip
            ? `One bar up the scale${clip.related.length ? `, then ${clip.related.join(', ')}` : ''}. The clip is saved in Music › Saga › Renders.`
            : undefined
        }
        onDragStart={(e) => {
          e.preventDefault()
          if (!clip) return
          api
            .saveMidi(clip.notes, clip.beats, bpm, clip.name, label)
            .then((path) => dragOut([path]))
            .catch((err) => toast(`Couldn't write the MIDI clip: ${errorMessage(err)}`))
        }}
        className="flex h-11 cursor-grab items-center gap-2 rounded-lg border border-dashed border-accent bg-accent-soft pr-3 pl-2 active:cursor-grabbing"
      >
        <GripIcon className="shrink-0 fill-accent-ink" />
        <span className="flex min-w-0 flex-col gap-px">
          <span className="text-body font-semibold">Drag scale as MIDI</span>
          <span className="truncate font-mono text-micro text-text3">{file}</span>
        </span>
      </div>
      <Switch checked={related} onChange={(v) => setPrefs({ keyMidiRelated: v })} label="Include related keys" className="h-6" />
    </div>
  )
}

export function KeyControl({ compact }: { compact?: boolean }) {
  const key = useProject((s) => s.key)
  const scaleLock = useProject((s) => s.scaleLock)
  const set = useProject((s) => s.set)
  const scale = scaleById(key?.scale)
  const labScale = scale && !isPlain(scale) ? scale : null
  return (
    <Popover
      align="right"
      openOn={OPEN_PROJECT_KEY}
      trigger={({ open, toggle }) => (
        <Button
          aria-expanded={open}
          aria-label={key ? `Project key, ${labScale ? projectKeyLabel(key) : keyLongName(key.pc, key.mode)}` : 'Set the project key'}
          onClick={toggle}
        >
          {key ? (
            <>
              <span className={cx('text-text', compact && 'text-small')}>{projectKeyLabel(key)}</span>
              {!compact && <span className="font-mono text-micro text-text4">{camelot(key.pc, key.mode)}</span>}
            </>
          ) : (
            'Key'
          )}
          {/* A caret like a select's says this opens a picker, and turns while it's open. */}
          <ChevronDown aria-hidden="true" className={cx('-mr-1 text-text3 transition-transform duration-150', open && 'rotate-180')} />
        </Button>
      )}
    >
      {(close) => (
        <div className="flex w-[272px] flex-col items-center gap-3 p-4">
          <span className="self-start text-small text-text3">
            {labScale
              ? `${projectKeyLabel(key!)}, from the Lab. Samples in the keys marked below fit it; picking a key replaces it.`
              : 'Project key — used to match and highlight compatible samples'}
          </span>
          <KeyWheel
            value={
              key
                ? { pc: key.pc, mode: key.mode, compatible: true, includeUnpitched: true, rootInScale: true, scale: labScale?.steps }
                : null
            }
            counts={undefined}
            onPick={(pc, mode) => {
              // Stays open so Scale lock and the MIDI clip are within reach of the key just picked.
              set({ key: key && key.pc === pc && key.mode === mode ? null : { pc, mode } })
            }}
          />
          <div className={cx('flex flex-col gap-0.5 self-stretch', !key && 'pointer-events-none opacity-45')}>
            <Switch checked={scaleLock} onChange={(v) => set({ scaleLock: v })} label="Scale lock" className="h-6" />
            <span className="text-micro leading-snug text-text3">
              <Kbd>[</Kbd> <Kbd>]</Kbd> and the pitch buttons step a sample through {key ? projectKeyLabel(key) : 'the key'} instead of by
              semitones.
            </span>
          </div>
          <KeyMidi projectKey={key} />
          <div className="flex gap-1 self-stretch">
            <Button
              variant="subtle"
              size="sm"
              className="flex-1"
              onClick={() => {
                set({ key: null })
                close()
              }}
            >
              No project key
            </Button>
            <Button
              variant="subtle"
              size="sm"
              className="flex-1"
              title="Scales, modes and chords (H)"
              onClick={() => {
                useUi.getState().setView('lab')
                close()
              }}
            >
              Open the Lab
            </Button>
          </div>
        </div>
      )}
    </Popover>
  )
}

export function SyncSwitch({ compact }: { compact?: boolean }) {
  const sync = useProject((s) => s.sync)
  const set = useProject((s) => s.set)
  const bpm = useProject((s) => s.bpm)
  return (
    <Switch
      size="lg"
      checked={sync}
      onChange={(v) => set({ sync: v })}
      title={sync ? `Loops play at ${fmtBpm(bpm)} BPM (S)` : 'Play loops at the project tempo (S)'}
      label={compact ? <span className="text-small">Sync</span> : 'Sync'}
    />
  )
}

export function ProjectControls() {
  return (
    <div className="flex items-center gap-1.5">
      <TempoControl />
      <KeyControl />
      <SyncSwitch />
    </div>
  )
}
