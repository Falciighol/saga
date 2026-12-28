import { ChevronDown, FolderPlus, MoreHorizontal, PenLine, Star, X } from 'lucide-react'
import {
  collectionSubmenu,
  count as plural,
  countCopies,
  dragPicked,
  keySubmenu,
  moreMenu,
  renameTargets,
  tempoSubmenu,
  useDragState
} from '../lib/actions'
import { api, errorMessage } from '../lib/api'
import { modKey } from '../lib/platform'
import { toastFloor } from '../lib/toastPlace'
import { targetIds, useBrowse } from '../store/browse'
import { useLibrary } from '../store/library'
import { toast } from '../store/toasts'
import { openMenuBelow, type MenuItem } from './Menu'
import { Button, cx, Divider, floating, GripIcon, IconButton, Spinner } from './ui'

/** Shown while samples are picked: what can be done to all of them at once. The list keeps `BAR_ROOM` clear for it. */
export function SelectionBar() {
  const count = useBrowse((s) => s.picked.size)
  const copies = useBrowse((s) => (s.picked.size && s.pickedCopies.size ? targetIds(s).length - s.picked.size : 0))
  const rendering = useDragState((s) => s.rendering)
  if (count === 0) return null

  const menu = (items: () => MenuItem[]) => (e: React.MouseEvent<HTMLButtonElement>) => openMenuBelow(e.currentTarget, items())
  const ids = () => targetIds()

  return (
    <div ref={toastFloor} className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center px-4">
      <div
        role="toolbar"
        aria-label={`${plural(count, 'sample')} picked${copies ? `, and ${countCopies(copies)} of them` : ''}`}
        className={cx(floating, 'animate-pop pointer-events-auto flex items-center gap-1 p-1 pl-3.5')}
      >
        <span
          className="pr-1.5 text-body font-semibold whitespace-nowrap tabular"
          title={`X picks or unpicks the sample you're hearing (${modKey} Enter while you search). ${modKey}-click or Shift-click rows to pick them too`}
        >
          {count.toLocaleString('en-US')} picked
        </span>
        {copies > 0 && (
          <span
            className="pr-1.5 text-body whitespace-nowrap text-text3 tabular @max-[660px]:sr-only"
            title="Samples with the same audio share a row, and picking everything picks them all. What you do here is done to the copies too, except dragging, which takes each sound once"
          >
            + {copies.toLocaleString('en-US')}
            {/* Only the number where the list is narrow, and beside a very wide sidebar not even that. */}
            <span className="@max-[740px]:sr-only"> {copies === 1 ? 'copy' : 'copies'}</span>
          </span>
        )}
        <Divider />
        <Button variant="subtle" aria-haspopup="menu" onClick={menu(() => keySubmenu(ids()))}>
          Key <ChevronDown className="text-text3" />
        </Button>
        <Button variant="subtle" aria-haspopup="menu" onClick={menu(() => tempoSubmenu(ids()))}>
          Tempo <ChevronDown className="text-text3" />
        </Button>
        <Button variant="subtle" title={`Rename (${modKey}R)`} onClick={() => void renameTargets()}>
          <PenLine />
          {/* Only its icon where the list is narrow, such as beside a wide sidebar. The copies need some of its room. */}
          <span className={copies ? '@max-[800px]:sr-only' : '@max-[640px]:sr-only'}>Rename…</span>
        </Button>
        <Divider />
        <IconButton
          label="Add to favorites"
          onClick={async () => {
            try {
              await api.setFavorite(ids(), true)
              void useLibrary.getState().refreshStats()
              useBrowse.getState().refresh()
            } catch (e) {
              toast(errorMessage(e))
            }
          }}
        >
          <Star strokeWidth={1.75} />
        </IconButton>
        <IconButton label="Add to collection" onClick={menu(() => collectionSubmenu(ids()))}>
          <FolderPlus strokeWidth={1.75} />
        </IconButton>
        <IconButton label="More: exclude, or move to a folder or the Trash" aria-haspopup="menu" onClick={menu(moreMenu)}>
          <MoreHorizontal strokeWidth={1.75} />
        </IconButton>
        <div
          draggable
          role="button"
          tabIndex={-1}
          aria-label={`Drag ${plural(count, 'sample')} into your DAW`}
          title="Drag into your DAW: each as you hear it"
          onDragStart={(e) => {
            e.preventDefault()
            void dragPicked()
          }}
          className="ml-1 flex h-8 shrink-0 cursor-grab items-center gap-2 rounded-lg border border-line2 pr-3 pl-2 text-body font-semibold transition-colors hover:border-line3 active:cursor-grabbing"
        >
          {/* The drag starts once they're all rendered, while the mouse is held. */}
          {rendering ? <Spinner className="size-4 text-accent-ink" /> : <GripIcon className="fill-text4" />}
          {rendering ? 'Rendering…' : `Drag ${count.toLocaleString('en-US')}`}
        </div>
        <IconButton label="Clear picks (Esc)" onClick={() => useBrowse.getState().clearPicked()}>
          <X />
        </IconButton>
      </div>
    </div>
  )
}
