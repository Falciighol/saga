import { useEffect, type RefObject } from 'react'
import { hasMod, isTextInput } from '../lib/platform'
import { useMenu } from '../components/Menu'
import { useBrowse } from '../store/browse'
import { cutSelection, undoCut } from '../store/cuts'
import { useDuplicates } from '../store/duplicates'
import { useEditor } from '../store/editor'
import { heardAsFile, usePlayer } from '../store/player'
import { usePrefs } from '../store/prefs'
import { editFor, stepPitch, useEdits, useProject } from '../store/project'
import { tapTempo } from '../components/ProjectControls'
import {
  askToMove,
  askToTrash,
  findSimilar,
  keyTargets,
  openEditor,
  removeFromCollection,
  renameTargets,
  reveal,
  toggleLoop
} from '../lib/actions'
import { PAGE } from '../lib/cells'
import { stepScale } from '../lib/scale'
import {
  auditionChord,
  chordNotes,
  labScale,
  playChord,
  playScale,
  stopNotes,
  stopProgression,
  toggleProgression,
  useLab
} from '../store/lab'
import { scaleChords } from '../lib/theory'
import { sameChord, sketchScale } from '../lib/progressions'
import { stepRecording, useRecord } from '../store/record'
import { useSimilar } from '../store/similar'
import { copyStep, pasteStep, selectStep, stepCell, toggleStep, undoSlice, useSlicer } from '../store/slicer'
import { playStep, togglePattern, toggleTake, usePatternPlay } from '../store/slicerPlay'
import { useSoundMap } from '../store/soundmap'
import { listOnScreen, useUi } from '../store/ui'

/**
 * The element the keyboard last moved focus to. A control you clicked keeps focus too, but never counts, even after
 * later key presses (unlike :focus-visible in Chromium), so Space after clicking Reverse still plays the sample.
 */
let keyboardFocus: EventTarget | null = null
let pointerDown = false
const onPointerDown = () => {
  pointerDown = true
}
const onFocusIn = (e: FocusEvent) => {
  keyboardFocus = pointerDown ? null : e.target
  pointerDown = false
}

/** A button, switch or menu item you tabbed to: Enter and Space press it, as everywhere else, instead of playing. */
function keyboardFocusedControl(target: EventTarget | null): boolean {
  if (target !== keyboardFocus || !(target instanceof Element)) return false
  return target.matches('button, a[href], summary, [role="button"], [role="switch"], [role="checkbox"], [role="menuitem"], [role="tab"]')
}

/** Keyboard-first browsing. Arrow keys keep working while the search box has focus. */
export function useHotkeys(search: RefObject<HTMLInputElement | null>, openSettings: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      pointerDown = false
      // Interface size works everywhere, Settings included.
      if (hasMod(e) && !e.altKey && ['=', '+', '-', '_', '0'].includes(e.key)) {
        e.preventDefault()
        const prefs = usePrefs.getState()
        const uiScale = e.key === '0' ? 1 : stepScale(prefs.uiScale, e.key === '-' || e.key === '_' ? -1 : 1)
        prefs.set({ uiScale })
        return
      }
      // Menus and dialogs (filters, settings, prompts) handle their own keys, Escape included.
      if (useMenu.getState().menu || document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      if (e.target instanceof HTMLInputElement && e.target.type === 'range' && e.key.startsWith('Arrow')) return
      if ((e.key === 'Enter' || e.key === ' ') && !hasMod(e) && keyboardFocusedControl(e.target)) return
      const browse = useBrowse.getState()
      const player = usePlayer.getState()
      const typing = isTextInput(e.target)
      const inSearch = e.target === search.current
      const row = browse.selected
      const editing = useEditor.getState().openId != null
      const ui = useUi.getState()
      const onMap = ui.view === 'map' && !ui.mini && !editing
      const inLab = ui.view === 'lab' && !ui.mini && !editing
      const inSlicer = ui.view === 'slicer' && !ui.mini && !editing
      const inDuplicates = ui.view === 'duplicates' && !ui.mini && !editing
      const similar = useSimilar.getState()

      if (hasMod(e) && (e.key === 'k' || e.key === 'f') && !e.shiftKey) {
        e.preventDefault()
        search.current?.focus()
        search.current?.select()
        return
      }
      if (hasMod(e) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        // The filters live above the list, so leave the mini player, map, Lab or editor for it.
        if (ui.mini) ui.setMini(false)
        if (ui.view !== 'list' || editing) ui.setView('list')
        window.setTimeout(() => window.dispatchEvent(new Event('saga:open-filters')), 0)
        return
      }
      // Select every sample the search and filters match.
      if (hasMod(e) && !e.shiftKey && e.key.toLowerCase() === 'a' && !typing && listOnScreen()) {
        e.preventDefault()
        void browse.pickAll()
        return
      }
      // Rename the picked samples (or the selected one), and with Shift show the selected file in Finder or Explorer.
      // The web view would reload on Mod+R, so the key is always swallowed, even while typing in another field.
      if (hasMod(e) && !e.altKey && e.key.toLowerCase() === 'r') {
        e.preventDefault()
        if (typing && !inSearch) return
        if (e.shiftKey) {
          if (row) void reveal(row.path)
        } else {
          void renameTargets()
        }
        return
      }
      if (hasMod(e) && e.key === ',') {
        e.preventDefault()
        openSettings()
        return
      }
      // In the editor: steps back through cuts, and on again with Shift. Text fields keep their own undo.
      if (hasMod(e) && !e.altKey && e.key.toLowerCase() === 'z' && editing && !typing) {
        e.preventDefault()
        if (row) undoCut(row, e.shiftKey)
        return
      }
      // In the Lab: in Scales, arrows walk scales and roots and Space plays the scale; in
      // Progressions, arrows pick a bar and step its chord, and Space plays the progression.
      // The key finder and tuning work on the selected sample, so there the list's keys apply.
      if (inLab && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const lab = useLab.getState()
        if (lab.tool === 'progressions') {
          if (progressionKey(e)) {
            e.preventDefault()
            return
          }
        } else if (lab.tool === 'scales') {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            lab.stepScale(e.key === 'ArrowDown' ? 1 : -1)
            playScale(lab.pc, labScale())
            return
          }
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault()
            lab.stepRoot(e.key === 'ArrowRight' ? 1 : -1)
            const pc = useLab.getState().pc
            const tonic = scaleChords(pc, labScale(), false)[0]
            if (tonic) playChord(chordNotes(pc, tonic))
            return
          }
          if (e.key === ' ') {
            e.preventDefault()
            playScale(lab.pc, labScale())
            return
          }
        }
        if (e.key === 'Escape') {
          stopNotes()
          stopProgression()
          if (player.status !== 'idle') player.stop()
          return
        }
      }
      if (inSlicer && !typing && slicerKey(e)) {
        e.preventDefault()
        return
      }
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !editing) {
        if (typing && !inSearch) return
        e.preventDefault()
        const delta = e.key === 'ArrowDown' ? (e.shiftKey ? 10 : 1) : e.shiftKey ? -10 : -1
        // On the map, arrows walk the Similar sounds list.
        if (onMap) similar.move(delta)
        // And in the Duplicates view, the sounds it lists.
        else if (inDuplicates) useDuplicates.getState().move(delta)
        // In the Slicer the pattern stays and the sample changes, without playing the way it does in the list.
        else browse.move(delta, inSlicer ? { play: false } : undefined)
        return
      }
      // Picks the sample you're hearing, as X does, but also from the search box, where X is a letter.
      if (e.key === 'Enter' && hasMod(e) && (inSearch || !typing) && listOnScreen()) {
        e.preventDefault()
        if (!e.repeat) browse.togglePickSelected()
        return
      }
      if (e.key === 'Enter' && (inSearch || !typing) && row && !inSlicer) {
        e.preventDefault()
        player.play(row)
        return
      }
      if (e.key === 'Escape') {
        const record = useRecord.getState()
        if (similar.recording) {
          similar.cancelRecording()
        } else if ((record.phase === 'armed' || record.phase === 'recording') && !typing) {
          // Disarms, or stops and keeps the take.
          void record.stop()
        } else if (browse.picked.size > 0 && (inSearch || !typing) && listOnScreen()) {
          // Before the search text: clearing that starts a new search, which would take the picks along.
          browse.clearPicked()
        } else if (editing && !typing) {
          // A selected cut first, then the editor.
          if (useEditor.getState().cut != null) useEditor.getState().setCut(null)
          else useEditor.getState().close()
        } else if (inSearch && browse.text) {
          browse.setText('')
        } else if (typing) {
          ;(e.target as HTMLElement).blur()
        } else if (onMap && useSoundMap.getState().selection.length) {
          useSoundMap.getState().setSelection([])
        } else if (player.status !== 'idle') {
          player.stop()
        } else if (record.open && !ui.mini) {
          record.setOpen(false)
        }
        return
      }
      // Asks to move the picked samples' files (or the selected one's) to the Trash. In a text field it deletes text.
      if (
        (e.key === 'Backspace' || e.key === 'Delete') &&
        hasMod(e) &&
        !e.shiftKey &&
        !e.altKey &&
        !typing &&
        !editing &&
        !inLab &&
        !inSlicer
      ) {
        e.preventDefault()
        if (!e.repeat) void askToTrash(keyTargets())
        return
      }
      // Asks where to move the picked samples' files (or the selected one's), from the search box too.
      if (hasMod(e) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'm') {
        e.preventDefault()
        if (!e.repeat && (inSearch || !typing) && !editing && !inLab && !inSlicer) void askToMove(keyTargets())
        return
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return

      // In the editor, ⌫ cuts out the selected part and ⇧⌫ silences it.
      if ((e.key === 'Backspace' || e.key === 'Delete') && editing && row) {
        e.preventDefault()
        if (!e.repeat) cutSelection(row, e.shiftKey)
        return
      }
      // In a collection's list, ⌫ (Delete on a Mac keyboard) takes the selected or picked samples out of it.
      if (
        (e.key === 'Backspace' || e.key === 'Delete') &&
        browse.view.type === 'collection' &&
        (ui.view === 'list' || ui.mini) &&
        !editing
      ) {
        e.preventDefault()
        void removeFromCollection(browse.view.id, keyTargets())
        return
      }
      if (e.key === ' ') {
        e.preventDefault()
        player.toggle(row)
      } else if (e.key === 'ArrowLeft' && row) {
        e.preventDefault()
        player.seekToStart(row)
      } else if ((e.key === 'f' || e.key === 'F') && row) {
        browse.toggleFavorite(row)
      } else if ((e.key === 'x' || e.key === 'X') && listOnScreen()) {
        if (!e.repeat) browse.togglePickSelected()
      } else if ((e.key === 'e' || e.key === 'E') && row && !ui.mini) {
        if (editing) useEditor.getState().close()
        else openEditor(row)
      } else if ((e.key === 'm' || e.key === 'M') && !ui.mini && !editing) {
        ui.toggleView()
      } else if ((e.key === 'h' || e.key === 'H') && !ui.mini) {
        ui.toggleLab()
      } else if ((e.key === 'c' || e.key === 'C') && !ui.mini) {
        ui.toggleSlicer()
      } else if ((e.key === 'g' || e.key === 'G') && row && !ui.mini) {
        findSimilar(row)
      } else if ((e.key === 'r' || e.key === 'R') && e.shiftKey) {
        // A MIDI file plays forwards only, and a copy you're comparing the way its file is.
        if (row && row.kind !== 'midi' && !heardAsFile(row.id)) useEdits.getState().update(row.id, { reverse: !editFor(row.id).reverse })
      } else if (e.key === 'r' || e.key === 'R') {
        stepRecording()
      } else if (e.key === '[' || e.key === ']') {
        if (row && !heardAsFile(row.id)) stepPitch(row, e.key === ']' ? 1 : -1)
      } else if (e.key === 's' || e.key === 'S') {
        useProject.getState().set({ sync: !useProject.getState().sync })
      } else if (e.key === 'k' || e.key === 'K') {
        const p = useProject.getState()
        if (p.key) p.set({ matchKey: !p.matchKey })
      } else if (e.key === 't' || e.key === 'T') {
        tapTempo()
      } else if ((e.key === 'l' || e.key === 'L') && row) {
        toggleLoop(row)
      } else if (e.key === '/') {
        e.preventDefault()
        search.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('focusin', onFocusIn, true)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('focusin', onFocusIn, true)
    }
  }, [search, openSettings])
}

/** Slicer keys: ← → pick a step (⇧ eight at a time) and ⌥← ⌥→ the cell it plays, 1 to 8 pick a pad, ⌫ takes the step out. */
function slicerKey(e: KeyboardEvent): boolean {
  const { row, selected, page, steps, picking } = useSlicer.getState()
  if (!row) return false
  const key = e.key.toLowerCase()
  if (hasMod(e)) {
    if (e.altKey) return false
    if (key === 'z') undoSlice(e.shiftKey)
    else if (key === 'c' && !e.shiftKey) copyStep(selected)
    else if (key === 'v' && !e.shiftKey) pasteStep(selected)
    else return false
    return true
  }
  if (e.metaKey || e.ctrlKey) return false
  if (key === 'arrowleft' || key === 'arrowright') {
    const dir = key === 'arrowright' ? 1 : -1
    if (e.altKey) stepCell(dir)
    else selectStep(selected + dir * (e.shiftKey ? PAGE : 1))
    return true
  }
  if (e.altKey) return false
  if (key === 'escape' && picking) {
    useSlicer.setState({ picking: false, pointing: null })
    return true
  }
  // Takes back the wait for the bar, or stops and keeps the take, as in the Record panel.
  if (key === 'escape' && usePatternPlay.getState().take !== 'idle') {
    if (!e.repeat) toggleTake()
    return true
  }
  if (key === 'r' && !e.shiftKey) {
    if (!e.repeat) toggleTake()
    return true
  }
  if (key === 'backspace' || key === 'delete') {
    if (!e.repeat) toggleStep(selected, 'skip')
    return true
  }
  if (/^[1-8]$/.test(key)) {
    const step = page * PAGE + Number(key) - 1
    if (step < steps.length) {
      selectStep(step)
      if (!e.repeat) playStep(step)
    }
    return true
  }
  if (key !== ' ') return false
  if (!e.repeat) togglePattern()
  return true
}

/** Progressions keys: Space plays, ← → pick a bar, ↑ ↓ step its chord through the scale, ⌫ clears it. */
function progressionKey(e: KeyboardEvent): boolean {
  const lab = useLab.getState()
  const { sketch, bar } = lab
  if (e.key === ' ') {
    toggleProgression()
    return true
  }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const next = (bar + (e.key === 'ArrowRight' ? 1 : -1) + sketch.length) % sketch.length
    lab.selectBar(next)
    const ch = sketch.bars[next]
    if (ch) auditionChord(sketch.pc, ch)
    return true
  }
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    const palette = scaleChords(sketch.pc, sketchScale(sketch), lab.sevenths)
    if (!palette.length) return true
    const i = palette.findIndex((c) => sameChord(c, sketch.bars[bar]))
    const step = e.key === 'ArrowUp' ? 1 : -1
    const c = palette[i < 0 ? 0 : (i + step + palette.length) % palette.length]
    lab.setChord(bar, { iv: c.iv, quality: c.quality })
    auditionChord(sketch.pc, c)
    return true
  }
  if (e.key === 'Backspace' || e.key === 'Delete') {
    lab.setChord(bar, null)
    return true
  }
  return false
}
