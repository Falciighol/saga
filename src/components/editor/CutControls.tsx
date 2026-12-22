import { Scissors, VolumeX } from 'lucide-react'
import { useState } from 'react'
import type { Cut } from '../../lib/cuts'
import type { SampleRow } from '../../lib/types'
import { cutSelection, restoreCut, trimSilence } from '../../store/cuts'
import { Button, Segmented } from '../ui'

/** What can be done with a selected region: take it out, or mute it. */
export function CutButtons({ row }: { row: SampleRow }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <Button size="sm" onClick={() => cutSelection(row, false)} title="Remove this part and join up what's around it (⌫)">
        <Scissors /> Cut out
      </Button>
      <Button size="sm" onClick={() => cutSelection(row, true)} title="Mute this part and keep the length (⇧⌫)">
        <VolumeX /> Silence
      </Button>
    </div>
  )
}

/** A selected cut: which kind it is, and the way back. */
export function CutSettings({ row, cut, index }: { row: SampleRow; cut: Cut; index: number }) {
  return (
    <>
      <Segmented
        label="What happens to this part"
        value={cut.silence ? 'silence' : 'out'}
        onChange={(v) => cutSelection(row, v === 'silence')}
        options={[
          { value: 'out', label: 'Cut out', title: "Skip this part and join up what's around it (⌫)" },
          { value: 'silence', label: 'Silence', title: 'Mute this part and keep the length (⇧⌫)' }
        ]}
        className="self-stretch [&>button]:flex-1"
      />
      <p className="m-0 text-small leading-snug text-text3">Drag its ends on the waveform to adjust it.</p>
      <Button size="sm" onClick={() => restoreCut(row, index)}>
        Restore
      </Button>
    </>
  )
}

/** Cuts the dead air at both ends in one go. */
export function TrimSilenceButton({ row }: { row: SampleRow }) {
  const [busy, setBusy] = useState(false)
  const trim = async () => {
    setBusy(true)
    await trimSilence(row)
    setBusy(false)
  }
  return (
    <Button size="sm" disabled={busy || !row.online} onClick={trim} title="Cut out the quiet before and after the sound">
      <Scissors /> {busy ? 'Listening…' : 'Trim silence'}
    </Button>
  )
}
