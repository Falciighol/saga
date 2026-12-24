import { Volume2 } from 'lucide-react'
import { api } from '../lib/api'
import { usePrefs } from '../store/prefs'
import { Popover } from './Popover'
import { cx, IconButton } from './ui'

function VolumeSlider({ className }: { className: string }) {
  const volume = usePrefs((s) => s.volume)
  return (
    <input
      type="range"
      min={0}
      max={1}
      step={0.01}
      value={volume}
      aria-label="Volume"
      onChange={(e) => {
        const v = Number(e.target.value)
        usePrefs.getState().set({ volume: v })
        void api.setVolume(v)
      }}
      className={className}
    />
  )
}

/**
 * How loud Saga plays, in every view. It's a slider in the title bar, and a button that opens one below it when the
 * window is narrow or in the mini player (`compact`). The breakpoint is the window's own width because a container on
 * the title bar could keep the panels that open from it behind the view.
 */
export function VolumeControl({ compact }: { compact?: boolean }) {
  return (
    <>
      {!compact && (
        <label className="mr-1 flex shrink-0 items-center gap-2 text-text3 max-[1200px]:hidden" title="Volume">
          <Volume2 size={16} strokeWidth={1.75} aria-hidden="true" />
          <VolumeSlider className="w-20" />
        </label>
      )}
      <div className={cx('shrink-0', !compact && 'hidden max-[1200px]:block')}>
        <Popover
          align="right"
          className="flex items-center px-3 py-2.5"
          trigger={({ open, toggle }) => (
            <IconButton label="Volume" size={compact ? 'sm' : 'md'} active={open} aria-expanded={open} onClick={toggle}>
              <Volume2 strokeWidth={1.75} />
            </IconButton>
          )}
        >
          {() => <VolumeSlider className="w-32" />}
        </Popover>
      </div>
    </>
  )
}
