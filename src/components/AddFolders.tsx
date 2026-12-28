import { useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { api } from '../lib/api'
import type { FolderCandidate } from '../lib/types'
import { whenSlow } from '../lib/wait'
import { useLibrary } from '../store/library'
import { FolderChecklist, keyOf, offIn } from './FolderChecklist'
import { Button, Loading, Modal, ModalFooter, ModalHeader } from './ui'

interface AddFoldersState {
  candidates: FolderCandidate[] | null
  /** Reading what's in the folders is taking a while, such as on an external drive. */
  reading: boolean
  open: (candidates: FolderCandidate[]) => void
  close: () => void
  /** Gives up on the folders that are still being read. */
  cancel: () => void
}

/** How often reading was cancelled. What was being read then isn't added any more. */
let cancelled = 0

const useAddFolders = create<AddFoldersState>((set) => ({
  candidates: null,
  reading: false,
  open: (candidates) => set({ candidates }),
  close: () => set({ candidates: null }),
  cancel: () => {
    cancelled++
    set({ reading: false })
  }
}))

/**
 * Adds folders to the library. When they have folders inside, a checklist comes first,
 * so some can be left out before anything is indexed.
 */
export async function reviewFolders(paths: string[]) {
  if (paths.length === 0) return
  let candidates: FolderCandidate[] = []
  const before = cancelled
  try {
    candidates = await whenSlow(api.folderCandidates(paths), (reading) => useAddFolders.setState({ reading }))
  } catch {
    // Without the list there's nothing to choose from; add them as they are.
  }
  if (cancelled !== before) return
  if (candidates.some((c) => c.subfolders.length > 0)) useAddFolders.getState().open(candidates)
  else await useLibrary.getState().addFolders(paths)
}

function AddFoldersDialog({ candidates, onClose }: { candidates: FolderCandidate[]; onClose: () => void }) {
  /** Unticked folders. One covers everything inside it. */
  const [off, setOff] = useState<Set<string>>(new Set())
  const add = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    add.current?.focus()
  }, [])

  const chosen = candidates.map((c, i) => ({ path: c.path, index: i })).filter((c) => !off.has(keyOf(c.index, '')))
  const submit = () => {
    const exclude: Record<string, string[]> = {}
    for (const c of chosen) exclude[c.path] = offIn(off, c.index)
    void useLibrary.getState().addFolders(
      chosen.map((c) => c.path),
      exclude
    )
    onClose()
  }

  return (
    <Modal
      as="form"
      label="Add to your library"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        if (chosen.length) submit()
      }}
      className="w-[520px] p-5"
    >
      <ModalHeader title="Add to your library">
        Untick any folders you'd rather leave out. You can change this later from the sidebar or Settings.
      </ModalHeader>
      <div className="mt-4 -mx-1.5 flex min-h-0 flex-col overflow-y-auto">
        <FolderChecklist roots={candidates} off={off} setOff={setOff} />
      </div>
      <ModalFooter className="mt-4">
        <Button variant="subtle" onClick={onClose}>
          Cancel
        </Button>
        <Button ref={add} type="submit" variant="primary" disabled={chosen.length === 0}>
          Add {chosen.length === 1 ? 'folder' : `${chosen.length} folders`}
        </Button>
      </ModalFooter>
    </Modal>
  )
}

/** Stands in for the checklist while the folders are read. */
function ReadingFolders({ onClose }: { onClose: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null)
  // Focus lands in the dialog, so Escape closes it.
  useEffect(() => {
    cancel.current?.focus()
  }, [])
  return (
    <Modal label="Add to your library" onClose={onClose} className="w-[520px] p-5">
      <ModalHeader title="Add to your library" />
      <Loading variant="line" className="mt-4 min-h-8">
        Reading folders…
      </Loading>
      <ModalFooter className="mt-4">
        <Button ref={cancel} variant="subtle" onClick={onClose}>
          Cancel
        </Button>
      </ModalFooter>
    </Modal>
  )
}

export function AddFoldersHost() {
  const candidates = useAddFolders((s) => s.candidates)
  const reading = useAddFolders((s) => s.reading)
  const close = useAddFolders((s) => s.close)
  const cancel = useAddFolders((s) => s.cancel)
  if (!candidates && reading) return <ReadingFolders onClose={cancel} />
  // Keyed, so each batch of folders starts from a fresh checklist.
  return candidates ? <AddFoldersDialog key={candidates.map((c) => c.path).join('\n')} candidates={candidates} onClose={close} /> : null
}
