import { getCurrentWebview } from '@tauri-apps/api/webview'
import { Download, X, XCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { addToCollection, useDragState } from '../lib/actions'
import { api } from '../lib/api'
import { dropPoint } from '../lib/scale'
import { useSimilar } from '../store/similar'
import { useBrowse } from '../store/browse'
import { useToasts } from '../store/toasts'
import { useUpdates } from '../store/updates'
import { reviewFolders } from './AddFolders'
import { Button, cx, floating, IconButton, Notice } from './ui'

export function Toasts() {
  const toasts = useToasts((s) => s.toasts)
  const dismiss = useToasts((s) => s.dismiss)
  // Above the selection bar while it shows.
  const raised = useBrowse((s) => s.picked.size > 1)
  return (
    <div
      aria-live="polite"
      className={cx(
        'pointer-events-none fixed left-1/2 z-50 flex -translate-x-1/2 flex-col items-center gap-2',
        raised ? 'bottom-[336px]' : 'bottom-[280px]'
      )}
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className={cx(
            floating,
            'animate-pop pointer-events-auto flex items-center gap-2.5 py-1.5 pr-1.5 pl-3.5 text-body',
            t.tone === 'error' && 'ring-1 ring-danger/40'
          )}
        >
          {t.tone === 'error' && <XCircle size={16} aria-hidden="true" className="shrink-0 text-danger" />}
          <span>{t.message}</span>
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

function similarPanelAt(x: number, y: number): Element | null {
  return document.elementFromPoint(x, y)?.closest('[data-similar-drop]') ?? null
}

const AUDIO = /\.(wav|wave|aif|aiff|aifc|flac|mp3|ogg|oga|m4a|caf)$/i

/**
 * Handles files dragged onto the window: folders from Finder become library folders,
 * samples dropped on a collection are added to it, and a sound dropped on the Similar
 * sounds panel finds samples like it.
 */
export function DropTarget() {
  const [over, setOver] = useState(false)
  const internal = useDragState((s) => s.internal)

  useEffect(() => {
    let highlighted: Element | null = null
    const highlightEl = (el: Element | null) => {
      if (el === highlighted) return
      highlighted?.removeAttribute('data-drop-target')
      highlighted = el
      highlighted?.setAttribute('data-drop-target', 'true')
    }
    const highlight = (id: number | null) => highlightEl(id == null ? null : document.querySelector(`[data-collection-id="${id}"]`))
    const unlisten = getCurrentWebview().onDragDropEvent(async (event) => {
      const p = event.payload
      if (p.type === 'enter' || p.type === 'over') {
        setOver(true)
        const [x, y] = dropPoint(p.position)
        const panel = useDragState.getState().internal ? null : similarPanelAt(x, y)
        if (panel) highlightEl(panel)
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
          ? 'Drop on a collection to add it there'
          : similar
            ? 'Drop folders to add them, or a sound on Similar sounds to find samples like it'
            : 'Drop folders to add them to your library'}
      </span>
    </div>
  )
}
