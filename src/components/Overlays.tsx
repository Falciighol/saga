import { getCurrentWebview } from '@tauri-apps/api/webview'
import { Download, X, XCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { addToCollection, askToMove, useDragState } from '../lib/actions'
import { api } from '../lib/api'
import { dropPoint } from '../lib/scale'
import { useToastPlace } from '../lib/toastPlace'
import type { Place } from '../lib/types'
import { useSimilar } from '../store/similar'
import { useToasts } from '../store/toasts'
import { useUpdates } from '../store/updates'
import { reviewFolders } from './AddFolders'
import { Button, cx, floating, IconButton, Notice } from './ui'

export function Toasts() {
  const toasts = useToasts((s) => s.toasts)
  const dismiss = useToasts((s) => s.dismiss)
  const { left, width, bottom } = useToastPlace()
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed z-50 flex flex-col items-center gap-2 px-4 pb-3"
      style={{ left, width, bottom }}
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className={cx(
            floating,
            'animate-pop pointer-events-auto flex max-w-xl items-center gap-2.5 py-1.5 pr-1.5 pl-3.5 text-body',
            t.tone === 'error' && 'ring-1 ring-danger/40'
          )}
        >
          {t.tone === 'error' && <XCircle size={16} aria-hidden="true" className="shrink-0 text-danger" />}
          <span className="min-w-0 wrap-anywhere">{t.message}</span>
          {t.action && (
            <Button
              variant="link"
              onClick={() => {
                t.action!.run()
                dismiss(t.id)
              }}
              className="px-1"
            >
              {t.action.label}
            </Button>
          )}
          <IconButton size="xs" label="Dismiss" onClick={() => dismiss(t.id)}>
            <X />
          </IconButton>
        </div>
      ))}
    </div>
  )
}

/** Offers a downloaded update. Nothing restarts until asked, so a session next to the DAW isn't cut short. */
export function UpdateNotice() {
  const { status, version, dismissed, restart, dismiss } = useUpdates()
  if (dismissed || (status !== 'ready' && status !== 'installing')) return null
  return (
    <Notice
      icon={<Download />}
      title={`Saga ${version} is ready`}
      label={`Saga ${version} is ready`}
      actions={
        <>
          <Button variant="subtle" size="sm" onClick={dismiss} disabled={status === 'installing'}>
            Later
          </Button>
          <Button variant="primary" size="sm" onClick={() => void restart()} disabled={status === 'installing'}>
            {status === 'installing' ? 'Restarting…' : 'Restart'}
          </Button>
        </>
      }
    >
      <span className="text-small text-text3">Restart to start using it. Your library and settings stay as they are.</span>
    </Notice>
  )
}

function collectionAt(x: number, y: number): number | null {
  const el = document.elementFromPoint(x, y)?.closest('[data-collection-id]')
  return el ? Number(el.getAttribute('data-collection-id')) : null
}

/** The sidebar folder at a point (its `data-folder` is a `dirKey`), for moving Saga's own samples there. */
function folderAt(x: number, y: number): { el: Element; place: Place } | null {
  const el = document.elementFromPoint(x, y)?.closest('[data-folder]')
  if (!el) return null
  const [id, ...dir] = el.getAttribute('data-folder')!.split(':')
  return { el, place: { sourceId: Number(id), dir: dir.join(':') } }
}

function similarPanelAt(x: number, y: number): Element | null {
  return document.elementFromPoint(x, y)?.closest('[data-similar-drop]') ?? null
}

const AUDIO = /\.(wav|wave|aif|aiff|aifc|flac|mp3|ogg|oga|m4a|caf)$/i

/**
 * Handles files dragged onto the window: folders from Finder become library folders,
 * samples dropped on a collection are added to it, and a sound dropped on the Similar
 * sounds panel finds samples like it. Saga's own samples dropped on a folder open the Move
 * dialog on it: the sidebar is on the way to a DAW, so a drop there never moves them by itself.
 */
export function DropTarget() {
  const [over, setOver] = useState(false)
  const internal = useDragState((s) => s.internal)
  const samples = useDragState((s) => s.ids.length)

  useEffect(() => {
    let highlighted: Element | null = null
    const highlightEl = (el: Element | null) => {
      if (el === highlighted) return
      highlighted?.removeAttribute('data-drop-target')
      highlighted = el
      highlighted?.setAttribute('data-drop-target', 'true')
    }
    const highlight = (id: number | null) => highlightEl(id == null ? null : document.querySelector(`[data-collection-id="${id}"]`))
    /** The folder under a drag of samples from the library. */
    const movingTo = (x: number, y: number) => {
      const { internal, ids } = useDragState.getState()
      return internal && ids.length ? folderAt(x, y) : null
    }
    const unlisten = getCurrentWebview().onDragDropEvent(async (event) => {
      const p = event.payload
      if (p.type === 'enter' || p.type === 'over') {
        setOver(true)
        const [x, y] = dropPoint(p.position)
        const panel = useDragState.getState().internal ? null : similarPanelAt(x, y)
        const folder = movingTo(x, y)
        if (panel) highlightEl(panel)
        else if (folder) highlightEl(folder.el)
        else highlight(collectionAt(x, y))
      } else if (p.type === 'leave') {
        setOver(false)
        highlight(null)
      } else if (p.type === 'drop') {
        setOver(false)
        highlight(null)
        const [x, y] = dropPoint(p.position)
        const sound = p.paths.find((path) => AUDIO.test(path))
        if (!useDragState.getState().internal && sound && similarPanelAt(x, y)) {
          useSimilar.getState().fromFile(sound)
          return
        }
        const folder = movingTo(x, y)
        if (folder) {
          await askToMove(useDragState.getState().ids, folder.place)
          return
        }
        const target = collectionAt(x, y)
        if (target != null) {
          const drag = useDragState.getState()
          const ids = drag.internal && drag.ids.length ? drag.ids : await api.idsForPaths(p.paths)
          if (ids.length) await addToCollection(target, ids)
          return
        }
        if (!useDragState.getState().internal) await reviewFolders(p.paths)
      }
    })
    return () => {
      void unlisten.then((f) => f())
    }
  }, [])

  if (!over) return null
  const similar = !internal && document.querySelector('[data-similar-drop]') != null
  return (
    <div className="pointer-events-none fixed inset-0 z-30 grid place-items-center">
      <div className="absolute inset-2 rounded-xl border-2 border-dashed border-accent opacity-60" />
      <span className={cx(floating, 'px-4 py-2 text-body')}>
        {internal
          ? samples
            ? `Drop on a collection to add ${samples === 1 ? 'it' : 'them'} there, or on a folder to move the ${samples === 1 ? 'file' : 'files'}`
            : 'Drop on a collection to add it there'
          : similar
            ? 'Drop folders to add them, or a sound on Similar sounds to find samples like it'
            : 'Drop folders to add them to your library'}
      </span>
    </div>
  )
}
