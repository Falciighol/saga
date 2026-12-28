import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../lib/api'
import type { SourceInfo, Subfolder } from '../lib/types'
import { useLibrary } from '../store/library'
import { FolderChecklist, keyOf, offIn } from './FolderChecklist'
import { afterExcluded } from './Sidebar'
import { Button, Loading, Modal, ModalFooter, ModalHeader } from './ui'

/** Picks which folders inside a library folder Saga leaves out. Unticking takes their samples out of the library. */
export function ExcludeFoldersDialog({ source, onClose }: { source: SourceInfo; onClose: () => void }) {
  const initial = useMemo(() => new Set(source.excluded.map((d) => keyOf(0, d))), [source.excluded])
  const [off, setOff] = useState<Set<string>>(initial)
  const [subfolders, setSubfolders] = useState<Subfolder[] | null>(null)
  const [saving, setSaving] = useState(false)
  const form = useRef<HTMLFormElement>(null)

  useEffect(() => {
    let live = true
    api
      .listSubfolders(source.path)
      .then((list) => live && setSubfolders(list))
      .catch(() => live && setSubfolders([]))
    return () => {
      live = false
    }
  }, [source.path])

  // Focus lands in the dialog, so Escape closes it. Save starts disabled.
  useEffect(() => {
    form.current?.focus()
  }, [])

  const now = offIn(off, 0)
  const before = offIn(initial, 0)
  const added = now.filter((d) => !before.includes(d))
  // Ticked again, unless the folder around it was just unticked: that already covers it.
  const removed = before.filter((d) => !now.includes(d) && !added.some((a) => d.startsWith(`${a}/`)))
  const changed = added.length + removed.length > 0

  const submit = async () => {
    if (!changed || saving) return
    setSaving(true)
    const { setExcluded } = useLibrary.getState()
    for (const dir of added) if (!(await setExcluded(source.id, dir, true))) break
    for (const dir of removed) if (!(await setExcluded(source.id, dir, false))) break
    if (added.length) afterExcluded(source.id, added)
    onClose()
  }

  return (
    <Modal
      as="form"
      ref={form}
      tabIndex={-1}
      label={`Exclude folders in ${source.name}`}
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
      className="w-[520px] p-5"
    >
      <ModalHeader title={`Folders in “${source.name}”`}>
        Untick any folders you'd rather leave out. Saga skips them, and everything inside them, until you tick them again.
      </ModalHeader>
      <div className="mt-4 -mx-1.5 flex min-h-[64px] flex-col overflow-y-auto">
        {subfolders == null ? (
          <Loading variant="line" className="px-1.5">
            Reading folders…
          </Loading>
        ) : subfolders.length === 0 && source.excluded.length === 0 ? (
          <span className="px-1.5 text-body text-text3">There are no folders inside this one.</span>
        ) : (
          <FolderChecklist
            roots={[{ name: source.name, path: source.path, subfolders }]}
            off={off}
            setOff={setOff}
            rootsCheckable={false}
          />
        )}
      </div>
      {added.length > 0 && (
        <p className="mt-3 text-small text-pretty text-text3">
          Samples in the folders you've unticked leave your library, along with their favorites, tags and places in collections. The files
          stay where they are.
        </p>
      )}
      <ModalFooter className="mt-4">
        <Button variant="subtle" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!changed || saving}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </ModalFooter>
    </Modal>
  )
}
