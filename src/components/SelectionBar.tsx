import { ChevronDown, FolderPlus, PenLine, Star, X } from 'lucide-react'
import { collectionSubmenu, dragSamples, keySubmenu, renameTargets, tempoSubmenu } from '../lib/actions'
import { api, errorMessage } from '../lib/api'
import { modKey } from '../lib/platform'
import { toastFloor } from '../lib/toastPlace'
import { targetIds, targetRows, useBrowse } from '../store/browse'
import { useLibrary } from '../store/library'
import { toast } from '../store/toasts'
import { openMenuBelow, type MenuItem } from './Menu'
import { Button, cx, Divider, floating, GripIcon, IconButton } from './ui'

/** Shown while several samples are picked: what can be done to all of them at once. */
export function SelectionBar() {
  const count = useBrowse((s) => s.picked.size)
  if (count < 2) return null

  const menu = (items: () => MenuItem[]) => (e: React.MouseEvent<HTMLButtonElement>) => openMenuBelow(e.currentTarget, items())
  const ids = () => targetIds()

  return (
    <div ref={toastFloor} className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center px-4">
      <div
        role="toolbar"
        aria-label={`${count} samples selected`}
        className={cx(floating, 'animate-pop pointer-events-auto flex items-center gap-1 p-1 pl-3.5')}
      >
        <span
          className="pr-1.5 text-body font-semibold whitespace-nowrap tabular"
          title={`${modKey}-click or Shift-click rows to change the selection`}
        >
          {count.toLocaleString('en-US')} selected
        </span>
        <Divider />
        <Button variant="subtle" aria-haspopup="menu" onClick={menu(() => keySubmenu(ids()))}>
          Key <ChevronDown className="text-text3" />
        </Button>
        <Button variant="subtle" aria-haspopup="menu" onClick={menu(() => tempoSubmenu(ids()))}>
          Tempo <ChevronDown className="text-text3" />
        </Button>
        <Button variant="subtle" title={`Rename (${modKey}R)`} onClick={() => void renameTargets()}>
          <PenLine /> Rename…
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
        <div
          draggable
          role="button"
          tabIndex={-1}
          aria-label={`Drag ${count} samples into your DAW`}
          title="Drag into your DAW: each as you hear it"
          onDragStart={(e) => {
            e.preventDefault()
            void targetRows().then(dragSamples)
          }}
          className="ml-1 flex h-8 shrink-0 cursor-grab items-center gap-2 rounded-lg border border-line2 pr-3 pl-2 text-body font-semibold transition-colors hover:border-line3 active:cursor-grabbing"
        >
          <GripIcon className="fill-text4" />
          Drag {count.toLocaleString('en-US')}
        </div>
        <IconButton label="Clear selection (Esc)" onClick={() => useBrowse.getState().clearPicked()}>
          <X />
        </IconButton>
      </div>
    </div>
  )
}
