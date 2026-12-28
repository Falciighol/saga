import { Check, FolderPen, HardDrive } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { changeLocation } from '../lib/actions'
import { fmtNames, slowDriveTitle } from '../lib/format'
import { isMac } from '../lib/platform'
import type { SlowDrive, SourceInfo } from '../lib/types'
import { useLibrary } from '../store/library'
import { usePrefs } from '../store/prefs'
import { useUi } from '../store/ui'
import { useUpdates } from '../store/updates'
import { useWhatsNew } from '../store/whatsNew'
import { Button, Modal, ModalFooter, ModalHeader, Notice } from './ui'

/**
 * The card that says a scan is slow because of the drive, once for each drive. Saga never moves the files itself, so it only
 * suggests it. The line in the sidebar goes on saying it.
 */
export function SlowDriveNotice() {
  const seen = usePrefs((s) => s.slowDrivesSeen)
  const drive = useLibrary((s) => s.progress.slowDrives.find((d) => !seen.includes(d.path)))
  const sources = useLibrary((s) => s.sources)
  const mini = useUi((s) => s.mini)
  // The restart notice and What's new take this spot first.
  const updateShowing = useUpdates((s) => !s.dismissed && (s.status === 'ready' || s.status === 'installing'))
  const newsShowing = useWhatsNew((s) => s.notice)
  if (!drive || mini || updateShowing || newsShowing) return null

  const folders = sources.filter((s) => drive.sourceIds.includes(s.id)).map((s) => s.name)
  // A whole drive in the library goes by the drive's name, which the title already says.
  const listed = folders.length > 0 && !(folders.length === 1 && folders[0] === drive.name)
  const done = () => usePrefs.getState().set({ slowDrivesSeen: [...seen, drive.path] })
  return (
    <Notice
      icon={<HardDrive />}
      title={slowDriveTitle(drive)}
      label={slowDriveTitle(drive)}
      actions={
        <>
          <Button variant="subtle" size="sm" onClick={done}>
            Got it
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              done()
              useUi.getState().openSlowDrive(drive)
            }}
          >
            How to move them…
          </Button>
        </>
      }
    >
      <span className="text-small text-pretty text-text3">
        It's holding up this scan. On a faster drive, like an SSD, your samples would scan and load sooner.
      </span>
      {listed && <span className="text-small text-pretty text-text2">On this drive: {fmtNames(folders)}</span>}
    </Notice>
  )
}

/** The dialog with how to move samples to a faster drive by hand (`useUi.openSlowDrive`). */
export function SlowDriveHost() {
  const drive = useUi((s) => s.slowDrive)
  return drive ? <SlowDriveDialog key={drive.path} drive={drive} /> : null
}

function SlowDriveDialog({ drive }: { drive: SlowDrive }) {
  const close = () => useUi.getState().openSlowDrive(null)
  const sources = useLibrary((s) => s.sources)
  const folders = sources.filter((s) => drive.sourceIds.includes(s.id))
  /** Where the folders were when the dialog opened, to show which ones have a new place since. */
  const [before] = useState(() => new Map(folders.map((s) => [s.id, s.path])))
  const panel = useRef<HTMLElement>(null)

  useEffect(() => {
    // Focus lands in the dialog, so Escape closes it.
    panel.current?.focus()
  }, [])

  return (
    <Modal ref={panel} label="Move samples to a faster drive" tabIndex={-1} onClose={close} className="w-[480px]">
      <ModalHeader title="Move samples to a faster drive" className="px-5 pt-5">
        Saga never moves your folders by itself. This way your favorites, tags and collections come along.
      </ModalHeader>
      <ol className="m-0 flex min-h-0 list-none flex-col gap-4 overflow-y-auto p-5">
        <Step n={1} title={`Copy the folder in ${isMac ? 'Finder' : 'File Explorer'}`}>
          Any SSD is a good place, inside your computer or connected to it. Copy the folder rather than moving it, so nothing goes missing
          before Saga knows the new place.
        </Step>
        <Step n={2} title="Tell Saga where it is now">
          <div className="mt-1.5 flex flex-col divide-y divide-line rounded-xl border border-line">
            {folders.length === 0 && <span className="px-3 py-2.5">These folders are no longer in your library.</span>}
            {folders.map((s) => (
              <FolderRow key={s.id} source={s} moved={before.get(s.id) !== s.path} />
            ))}
          </div>
        </Step>
        <Step n={3} title="Delete the old folder when you're ready">
          Check your projects first: they look for samples in the old place, so they may ask where the files are.
        </Step>
      </ol>
      <ModalFooter className="px-5 pb-5">
        <Button variant="primary" onClick={close}>
          Done
        </Button>
      </ModalFooter>
    </Modal>
  )
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="w-3 shrink-0 text-right font-mono text-body text-text3 tabular" aria-hidden="true">
        {n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-body font-medium text-text">{title}</span>
        <div className="text-small text-pretty text-text3">{children}</div>
      </div>
    </li>
  )
}

function FolderRow({ source, moved }: { source: SourceInfo; moved: boolean }) {
  const [busy, setBusy] = useState(false)
  return (
    <div className="flex items-center gap-3 px-3 py-2">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-body text-text">{source.name}</span>
        <span className="truncate font-mono text-micro text-text3">{source.path}</span>
      </div>
      {moved ? (
        <span className="flex shrink-0 items-center gap-1.5 text-small text-success">
          <Check size={14} aria-hidden="true" /> New place set
        </span>
      ) : (
        <Button size="sm" disabled={busy} onClick={() => void changeLocation(source, setBusy)}>
          <FolderPen /> {busy ? 'Looking for your samples…' : 'Change location…'}
        </Button>
      )}
    </div>
  )
}
