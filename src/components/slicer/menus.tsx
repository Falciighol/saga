import { ArrowLeftToLine, ClipboardPaste, Copy, CopyCheck, ListX, RotateCcw, Save, Spline, Trash2, VolumeX, X } from 'lucide-react'
import { GRAINS, knobTurn, lengthText, STEP_NOTES, type Fill, type KnobKey } from '../../lib/cells'
import {
  ENVELOPE_PRESETS,
  isShaped,
  movePoint,
  noEnvelope,
  pointsOf,
  presetOf,
  removePoint,
  TARGETS,
  type EnvelopePreset
} from '../../lib/envelope'
import { modKey } from '../../lib/platform'
import {
  autoBeats,
  BOOST_DB,
  copyStep,
  copyToAll,
  enterKnob,
  pasteStep,
  playCell,
  removeEnvelope,
  resetKnob,
  saveEnvelope,
  selectStep,
  setEnvelope,
  setEnvelopeTarget,
  setPattern,
  setStepLength,
  toggleLinked,
  toggleStep,
  useSlicer,
  type SlicedSound
} from '../../store/slicer'
import type { MenuItem } from '../Menu'
import { usePrompt } from '../Prompt'
import { ReverseIcon } from '../ui'
import { ShapeIcon } from './ShapeIcon'

/** The menu of a step's pad. Opening it selects the step. */
export function stepMenu(step: number): MenuItem[] {
  selectStep(step)
  const { steps, copied } = useSlicer.getState()
  const { cell, mute, reverse, skip } = steps[step]
  return [
    { label: 'Copy step', icon: <Copy size={14} />, hint: `${modKey}C`, onSelect: () => copyStep(step) },
    { label: 'Paste step', icon: <ClipboardPaste size={14} />, hint: `${modKey}V`, disabled: !copied, onSelect: () => pasteStep(step) },
    { label: 'Use its knobs and envelope for every step', icon: <CopyCheck size={14} />, onSelect: () => copyToAll(step) },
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

/** The shapes an envelope can have, and what can be done with the one it has. `point` is the point that was right-clicked. */
export function envelopeMenu(point?: number): MenuItem[] {
  const { steps, selected, envelopes, linked } = useSlicer.getState()
  const { envelope } = steps[selected]
  const shaped = isShaped(envelope)
  const chosen = presetOf<EnvelopePreset>(envelope, [...ENVELOPE_PRESETS, ...envelopes])
  const shape = (preset: EnvelopePreset): MenuItem => ({
    label: preset.name,
    icon: <ShapeIcon points={preset.points} />,
    radio: true,
    checked: shaped && chosen === preset,
    onSelect: () => setEnvelope(preset.points)
  })
  const points = pointsOf(envelope)
  const without = point == null ? null : removePoint(points, point)
  return [
    ...(point == null
      ? []
      : ([
          {
            label: without ? 'Remove this point' : 'Reset this point',
            icon: without ? <X size={14} /> : <RotateCcw size={14} />,
            onSelect: () => setEnvelope(without ?? movePoint(points, point, 0, 1))
          },
          'separator'
        ] satisfies MenuItem[])),
    {
      label: 'None',
      icon: <ShapeIcon points={pointsOf(noEnvelope())} />,
      radio: true,
      checked: !shaped,
      onSelect: () => setEnvelope([])
    },
    ...ENVELOPE_PRESETS.map(shape),
    ...(envelopes.length ? (['separator', { label: 'Your presets', heading: true }, ...envelopes.map(shape)] satisfies MenuItem[]) : []),
    'separator',
    {
      label: 'Save as preset…',
      icon: <Save size={14} />,
      disabled: !shaped,
      onSelect: () =>
        usePrompt
          .getState()
          .ask({ title: 'Save this envelope as a preset', placeholder: 'Preset name', confirm: 'Save preset', onSubmit: saveEnvelope })
    },
    ...(envelopes.length
      ? [
          {
            label: 'Delete preset',
            icon: <Trash2 size={14} />,
            submenu: envelopes.map(({ id, name, points }) => ({
              label: name,
              icon: <ShapeIcon points={points} />,
              onSelect: () => removeEnvelope(id)
            }))
          }
        ]
      : []),
    'separator',
    { label: 'Linked', checked: linked.envelope, onSelect: () => toggleLinked('envelope') }
  ]
}

/** What the envelope changes, for a window too narrow to show the choices side by side. */
export function targetMenu(): MenuItem[] {
  const { steps, selected } = useSlicer.getState()
  return TARGETS.map(({ target, name }) => ({
    label: name,
    radio: true,
    checked: steps[selected].envelope.target === target,
    onSelect: () => setEnvelopeTarget(target)
  }))
}
