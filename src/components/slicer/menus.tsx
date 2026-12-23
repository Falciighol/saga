import { ArrowLeftToLine, ClipboardPaste, Copy, CopyCheck, ListX, RotateCcw, Spline, VolumeX } from 'lucide-react'
import { GRAINS, knobTurn, lengthText, STEP_NOTES, type Fill, type KnobKey } from '../../lib/cells'
import { modKey } from '../../lib/platform'
import {
  autoBeats,
  BOOST_DB,
  copyStep,
  copyToAll,
  enterKnob,
  pasteStep,
  playCell,
  resetKnob,
  selectStep,
  setPattern,
  setStepLength,
  toggleLinked,
  toggleStep,
  useSlicer,
  type SlicedSound
} from '../../store/slicer'
import type { MenuItem } from '../Menu'
import { ReverseIcon } from '../ui'

/** The menu of a step's pad. Opening it selects the step. */
export function stepMenu(step: number): MenuItem[] {
  selectStep(step)
  const { steps, copied } = useSlicer.getState()
  const { cell, mute, reverse, skip } = steps[step]
  return [
    { label: 'Copy step', icon: <Copy size={14} />, hint: `${modKey}C`, onSelect: () => copyStep(step) },
    { label: 'Paste step', icon: <ClipboardPaste size={14} />, hint: `${modKey}V`, disabled: !copied, onSelect: () => pasteStep(step) },
    { label: 'Use its knobs for every step', icon: <CopyCheck size={14} />, onSelect: () => copyToAll(step) },
    'separator',
    { label: 'Mute', icon: <VolumeX size={14} />, checked: mute, onSelect: () => toggleStep(step, 'mute') },
    { label: 'Reverse', icon: <ReverseIcon size={14} />, checked: reverse, onSelect: () => toggleStep(step, 'reverse') },
    { label: 'Take out of the sequence', icon: <ListX size={14} />, hint: '⌫', checked: skip, onSelect: () => toggleStep(step, 'skip') },
    'separator',
    { label: 'Play another cell…', icon: <Spline size={14} />, onSelect: () => useSlicer.setState({ picking: true }) },
    {
      label: `Back to cell ${step + 1}`,
      icon: <ArrowLeftToLine size={14} />,
      disabled: cell === step,
      onSelect: () => playCell(step, step)
    }
  ]
}

/** How long steps last when nobody said: "1/8", or "236 ms" for a loop that isn't cut into notes. */
export function autoText(parts: number, sound: SlicedSound): string {
  return lengthText((autoBeats({ parts }, sound) * 60) / sound.tempo, sound.tempo)
}

/** How long each step can last. */
export function stepLengthMenu(sound: SlicedSound): MenuItem[] {
  const { stepBeats, byCell, parts } = useSlicer.getState()
  return [
    {
      label: 'Auto',
      hint: autoText(parts, sound),
      radio: true,
      checked: stepBeats == null && !byCell,
      onSelect: () => setStepLength('auto')
    },
    { label: 'As long as its cell', radio: true, checked: stepBeats == null && byCell, onSelect: () => setStepLength('cell') },
    'separator',
    ...STEP_NOTES.map(([label, beats]) => ({
      label,
      hint: beats === 4 ? '1 bar' : beats === 8 ? '2 bars' : undefined,
      radio: true,
      checked: stepBeats === beats,
      onSelect: () => setStepLength(beats)
    }))
  ]
}

const FILLS: [Fill, string][] = [
  ['stop', 'Stop, and leave a gap'],
  ['repeat', 'Repeat until the next grain'],
  ['stretch', 'Stretch to the next grain']
]

/** What a knob's own menu adds: how it's counted, or what happens around it. */
function knobChoices(key: KnobKey): MenuItem[] {
  const { steps, selected, fill, cents, gainDb } = useSlicer.getState()
  switch (key) {
    case 'size':
      return [
        { label: 'When it ends before the next grain', heading: true },
        ...FILLS.map(([value, label]) => ({
          label,
          radio: true,
          checked: fill === value,
          onSelect: () => fill !== value && setPattern({ fill: value })
        })),
        'separator'
      ]
    case 'grains':
      return [
        ...GRAINS.map(([label, beats]) => ({
          label,
          radio: true,
          checked: knobTurn(key, beats) === knobTurn(key, steps[selected].grains),
          onSelect: () => enterKnob(key, label)
        })),
        'separator'
      ]
    case 'tune':
      return [
        { label: 'Semitones', radio: true, checked: !cents, onSelect: () => useSlicer.setState({ cents: false }) },
        { label: 'Cents', radio: true, checked: cents, onSelect: () => useSlicer.setState({ cents: true }) },
        'separator'
      ]
    case 'level':
      return [
        { label: `+${BOOST_DB} dB output`, checked: gainDb > 0, onSelect: () => setPattern({ gainDb: gainDb > 0 ? 0 : BOOST_DB }) },
        'separator'
      ]
    default:
      return []
  }
}

export function knobMenu(key: KnobKey): MenuItem[] {
  const { linked, selected } = useSlicer.getState()
  return [
    ...knobChoices(key),
    { label: 'Linked', checked: linked[key], onSelect: () => toggleLinked(key) },
    {
      label: linked[key] ? 'Reset every step' : `Reset step ${selected + 1}`,
      icon: <RotateCcw size={14} />,
      onSelect: () => resetKnob(key)
    }
  ]
}
