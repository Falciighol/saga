import { useEffect, useRef, useState } from 'react'
import { count, includeSamples } from '../lib/actions'
import { api, errorMessage } from '../lib/api'
import type { SampleRow } from '../lib/types'
import { useLibrary } from '../store/library'
import { usePlayer } from '../store/player'
import { toast } from '../store/toasts'
import { useUi } from '../store/ui'
import { Button, Loading, Modal, ModalFooter, ModalHeader, PlayButton } from './ui'

/** Rows shown at a time. There can be thousands, and Include all takes care of those. */
const PAGE = 200

/** The dialog that brings back samples left out of a library folder one by one (`useUi.openExcluded`). */
export function ExcludedSamplesHost() {
  const sourceId = useUi((s) => s.excludedOf)
  const source = useLibrary((s) => s.sources.find((x) => x.id === sourceId))
  if (!source) return null
  return <ExcludedSamples key={source.id} sourceId={source.id} name={source.name} />
}

function ExcludedSamples({ sourceId, name }: { sourceId: number; name: string }) {
  const openExcluded = useUi((s) => s.openExcluded)
  const close = () => openExcluded(null)
  const [rows, setRows] = useState<SampleRow[] | null>(null)
  const [shown, setShown] = useState(PAGE)
  /** What's being brought back: one sample, by its id, or all of them. */
  const [busy, setBusy] = useState<number | 'all' | null>(null)
  const panel = useRef<HTMLElement>(null)
  const playingId = usePlayer((s) => (s.status === 'playing' || s.status === 'loading' ? s.id : null))

  useEffect(() => {
    // Focus lands in the dialog, so Escape closes it.
    panel.current?.focus()
    let live = true
    api
      .excludedSamples(sourceId)
      .then((list) => live && setRows(list))
      .catch((e) => {
        toast(errorMessage(e))
        openExcluded(null)
      })
    return () => {
      live = false
    }
  }, [sourceId, openExcluded])

  const include = async (which: number | 'all') => {
    if (busy != null || !rows) return
    const ids = which === 'all' ? rows.map((r) => r.id) : [which]
    setBusy(which)
    const done = await includeSamples(ids)
    setBusy(null)
    if (!done) return
    const left = rows.filter((r) => !ids.includes(r.id))
    if (left.length) {
      setRows(left)
      // The button that was pressed went with its row, and Escape should go on closing the dialog.
      panel.current?.focus()
      return
    }
    toast(rows.length === 1 ? `“${rows[0].name}” is back in your library` : `${count(ids.length, 'sample')} back in your library`, 'info')
    close()
  }

  return (
    <Modal ref={panel} tabIndex={-1} label={`Excluded samples in ${name}`} onClose={close} className="w-[520px] p-5">
      <ModalHeader title={`Excluded samples in “${name}”`}>
        Saga leaves these out of your library. Their files are where they were, and their favorites, tags and collections come back with
        them.
      </ModalHeader>
      <ul className="mt-4 -mx-2 max-h-[352px] min-h-11 overflow-y-auto">
        {rows == null && (
          <li>
            <Loading variant="line" className="h-11 px-2">
              Loading samples…
            </Loading>
          </li>
        )}
        {rows?.slice(0, shown).map((row) => (
          <li key={row.id} className="flex h-11 items-center gap-2.5 rounded-lg px-2 hover:bg-raised">
            <PlayButton
              size="sm"
              playing={playingId === row.id}
              name={row.name}
              disabled={!row.online}
              onClick={() => usePlayer.getState().toggle(row)}
            />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-body">{row.name}</span>
              <span className="truncate text-small text-text3">{row.dir || name}</span>
            </div>
            <Button
              variant="subtle"
              size="sm"
              disabled={busy != null}
              aria-label={`Include ${row.name}`}
              onClick={() => void include(row.id)}
            >
              {busy === row.id ? 'Including…' : 'Include'}
            </Button>
          </li>
        ))}
        {rows && rows.length > shown && (
          <li className="flex h-11 items-center justify-center">
            <Button variant="subtle" size="sm" onClick={() => setShown(shown + PAGE)}>
              Show {Math.min(PAGE, rows.length - shown)} more
            </Button>
          </li>
        )}
      </ul>
      <ModalFooter className="mt-4">
        <Button variant="subtle" onClick={close}>
          Close
        </Button>
        <Button variant="primary" disabled={busy != null || !rows?.length} onClick={() => void include('all')}>
          {busy === 'all' ? 'Including…' : 'Include all'}
        </Button>
      </ModalFooter>
    </Modal>
  )
}
