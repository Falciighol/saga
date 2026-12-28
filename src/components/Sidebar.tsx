import { open } from '@tauri-apps/plugin-dialog'
import {
  AudioLines,
  ChevronsDownUp,
  Clock,
  Files,
  Folder,
  FolderMinus,
  FolderPen,
  FolderPlus,
  HardDrive,
  ListPlus,
  Plus,
  RefreshCw,
  Sparkle,
  Star,
  Trash2
} from 'lucide-react'
import { changeLocation, newCollection, reveal } from '../lib/actions'
import { api, errorMessage } from '../lib/api'
import { fmtCount, slowDriveTitle } from '../lib/format'
import { altKey, revealLabel } from '../lib/platform'
import { COLLECTION_COLORS } from '../lib/theme'
import type { DirNode, SourceInfo } from '../lib/types'
import { useBrowse, type View } from '../store/browse'
import { dirKey, isBelow, useLibrary } from '../store/library'
import { DEFAULT_PREFS, usePrefs } from '../store/prefs'
import { toast } from '../store/toasts'
import { useUi } from '../store/ui'
import { reviewFolders } from './AddFolders'
import { openContextMenu } from './Menu'
import { useConfirm, usePrompt } from './Prompt'
import { Bar, Button, ExpandArrow, IconButton, Loading, NavItem, SectionLabel } from './ui'

function sameView(a: View | null, b: View): boolean {
  if (a?.type !== b.type) return false
  if (a.type === 'collection' && b.type === 'collection') return a.id === b.id
  if (a.type === 'folder' && b.type === 'folder') return a.sourceId === b.sourceId && a.dir === b.dir
  return true
}

/** The part of the library on show, or null while the Duplicates view is open: that one is about all of it. */
function useShown(): View | null {
  const duplicates = useUi((s) => s.view === 'duplicates')
  const view = useBrowse((s) => s.view)
  return duplicates ? null : view
}

/** Shows a part of the library, on the map if that's open. */
function go(view: View) {
  if (useUi.getState().view === 'duplicates') useUi.getState().setView('list')
  useBrowse.getState().setView(view)
}

/** Lists all samples again when what the list was about is gone, whatever is on screen. */
function forget(gone: (view: View) => boolean) {
  const browse = useBrowse.getState()
  if (gone(browse.view)) browse.setView({ type: 'all' })
}

/** After folders have left the library: if one is on show (or one inside it), step out to its parent; otherwise refresh the list. */
export function afterExcluded(sourceId: number, dirs: string[]) {
  const browse = useBrowse.getState()
  const v = browse.view
  const hit = v.type === 'folder' && v.sourceId === sourceId ? dirs.find((d) => v.dir === d || v.dir.startsWith(`${d}/`)) : undefined
  if (hit !== undefined) browse.setView({ type: 'folder', sourceId, dir: hit.split('/').slice(0, -1).join('/') })
  else browse.refresh()
}

/** Leaves a subfolder out of the library, after saying what that takes with it. */
function excludeFolder(source: SourceInfo, node: DirNode) {
  useConfirm.getState().ask({
    title: `Exclude “${node.name}”?`,
    body: (
      <>
        Its {fmtCount(node.count)} {node.count === 1 ? 'sample leaves' : 'samples leave'} your library, along with any favorites, tags and
        places in collections. The files stay where they are, and Saga skips this folder until you include it again.
      </>
    ),
    confirm: 'Exclude',
    danger: true,
    onConfirm: async () => {
      if (!(await useLibrary.getState().setExcluded(source.id, node.dir, true))) return
      afterExcluded(source.id, [node.dir])
      toast(`“${node.name}” is excluded. Right-click “${source.name}” to include it again.`, 'info')
    }
  })
}

async function includeFolder(source: SourceInfo, dir: string) {
  if (!(await useLibrary.getState().setExcluded(source.id, dir, false))) return
  toast(`Indexing “${dir.split('/').pop()}” again`, 'info')
}

/** A folder's arrow was clicked. ⌥/Alt-click also closes every folder inside, the way Ableton folds all its tracks. */
function toggleFolder(e: React.MouseEvent, sourceId: number, dir: string) {
  const library = useLibrary.getState()
  if (e.altKey) library.collapseAll(sourceId, dir)
  library.toggleExpanded(sourceId, dir)
}

/** The right-click menu item that closes every folder inside this one. */
function collapseItem(sourceId: number, dir: string) {
  const { expanded, collapseAll } = useLibrary.getState()
  const anyOpen = Object.keys(expanded).some((k) => expanded[k] && isBelow(k, sourceId, dir))
  return {
    label: 'Collapse subfolders',
    icon: <ChevronsDownUp size={14} />,
    disabled: !anyOpen,
    onSelect: () => collapseAll(sourceId, dir)
  }
}

function FolderTree({ source, dir, depth }: { source: SourceInfo; dir: string; depth: number }) {
  const nodes = useLibrary((s) => s.dirs[dirKey(source.id, dir)])
  const expanded = useLibrary((s) => s.expanded)
  const toggle = useLibrary((s) => s.toggleExpanded)
  const view = useShown()
  if (!nodes)
    return (
      <div style={{ paddingLeft: 24 + depth * 14 }}>
        <Loading variant="line" className="h-8">
          Loading folders…
        </Loading>
      </div>
    )
  return (
    <div className="flex flex-col gap-px">
      {nodes.map((n) => {
        const key = dirKey(source.id, n.dir)
        const open = !!expanded[key]
        const active = sameView(view, { type: 'folder', sourceId: source.id, dir: n.dir })
        return (
          <div key={n.dir}>
            <div className="group relative">
              {n.hasChildren && (
                <ExpandArrow
                  open={open}
                  name={n.name}
                  title={`${altKey}-click to close everything inside too`}
                  onClick={(e) => toggleFolder(e, source.id, n.dir)}
                  className="absolute top-[7px] z-10"
                  style={{ left: 6 + depth * 14 }}
                />
              )}
              <NavItem
                data-folder={key}
                count={n.count}
                active={active}
                indent={14 + depth * 14}
                onClick={() => {
                  go({ type: 'folder', sourceId: source.id, dir: n.dir })
                  if (n.hasChildren && !open) toggle(source.id, n.dir)
                }}
                onContextMenu={(e) =>
                  openContextMenu(e, [
                    { label: revealLabel(), onSelect: () => void reveal(`${source.path}/${n.dir}`) },
                    ...(n.hasChildren ? [collapseItem(source.id, n.dir)] : []),
                    'separator',
                    {
                      label: 'Exclude from library',
                      danger: true,
                      icon: <FolderMinus size={14} />,
                      onSelect: () => excludeFolder(source, n)
                    }
                  ])
                }
              >
                {n.name}
              </NavItem>
            </div>
            {open && <FolderTree source={source} dir={n.dir} depth={depth + 1} />}
          </div>
        )
      })}
    </div>
  )
}

function IndexStatus() {
  const progress = useLibrary((s) => s.progress)
  const stats = useLibrary((s) => s.stats)
  const sources = useLibrary((s) => s.sources)
  const offline = sources.filter((s) => !s.online).length
  const analyzing = progress.total > 0 && progress.done < progress.total
  const slow = analyzing ? progress.slowDrives : []

  return (
    <div className="flex shrink-0 flex-col gap-2 border-t border-line px-5 pt-3 pb-3.5">
      {analyzing ? (
        <>
          <div className="flex items-baseline justify-between gap-2">
            <span
              className="text-small text-text2"
              title={
                progress.refreshing
                  ? "Listening to each sample once, for Find similar, the sound map, and tempo and key where names don't say"
                  : undefined
              }
            >
              {progress.scanning ? 'Scanning and analyzing' : progress.refreshing ? 'Listening to your samples' : 'Analyzing new files'}
            </span>
            <span className="font-mono text-micro whitespace-nowrap text-text3 tabular">
              {fmtCount(progress.done)} / {fmtCount(progress.total)}
            </span>
          </div>
          <Bar value={progress.done / progress.total} />
        </>
      ) : progress.scanning ? (
        <div className="flex items-baseline justify-between gap-2">
          <span className="animate-soft-pulse text-small text-text2">Scanning folders…</span>
          <span className="font-mono text-micro text-text3 tabular">{fmtCount(progress.found)}</span>
        </div>
      ) : (
        <span className="text-small text-text2">{fmtCount(stats?.total)} samples</span>
      )}
      {slow.length > 0 ? (
        // Why this takes long, for as long as it does, with a line for each drive. The card says it only once.
        slow.map((drive) => (
          <Button
            key={drive.path}
            variant="link"
            size="sm"
            className="max-w-full self-start"
            onClick={() => useUi.getState().openSlowDrive(drive)}
          >
            <span className="truncate">{slowDriveTitle(drive)}</span>
          </Button>
        ))
      ) : (
        <span className="text-micro text-text4">
          {offline > 0
            ? `${offline} ${offline === 1 ? 'drive' : 'drives'} not connected`
            : progress.watching > 0
              ? `Watching ${progress.watching} ${progress.watching === 1 ? 'folder' : 'folders'} for changes`
              : 'Not watching any folders'}
        </span>
      )}
    </div>
  )
}

export async function chooseFolders() {
  const picked = await open({ directory: true, multiple: true, title: 'Add sample folders' })
  const paths = picked == null ? [] : Array.isArray(picked) ? picked : [picked]
  await reviewFolders(paths)
}

const SIDEBAR_MIN = 180
const SIDEBAR_MAX = 520
const clampSidebar = (w: number) => Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, w)))

/** The sidebar's right edge: drag to resize, arrow keys to nudge, double-click to go back to the default width. */
function ResizeHandle({ width }: { width: number }) {
  const set = usePrefs((s) => s.set)

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const target = e.currentTarget
    target.setPointerCapture(e.pointerId)
    const startX = e.clientX
    const start = width
    const move = (ev: PointerEvent) => set({ sidebarWidth: clampSidebar(start + ev.clientX - startX) })
    const end = () => {
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', end)
      target.removeEventListener('pointercancel', end)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', end)
    target.addEventListener('pointercancel', end)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 40 : 10
    const current = usePrefs.getState().sidebarWidth
    if (e.key === 'ArrowLeft') set({ sidebarWidth: clampSidebar(current - step) })
    else if (e.key === 'ArrowRight') set({ sidebarWidth: clampSidebar(current + step) })
    else return
    e.preventDefault()
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuenow={width}
      aria-valuemin={SIDEBAR_MIN}
      aria-valuemax={SIDEBAR_MAX}
      tabIndex={0}
      title="Drag to resize, double-click to reset"
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => set({ sidebarWidth: DEFAULT_PREFS.sidebarWidth })}
      className="group absolute inset-y-0 -right-[3px] z-20 w-[6px] cursor-col-resize touch-none outline-none"
    >
      <span className="absolute inset-y-0 left-[2px] w-px bg-accent opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 group-active:opacity-100" />
    </div>
  )
}

export function Sidebar() {
  const width = clampSidebar(usePrefs((s) => s.sidebarWidth))
  const stats = useLibrary((s) => s.stats)
  const collections = useLibrary((s) => s.collections)
  const sources = useLibrary((s) => s.sources)
  const expanded = useLibrary((s) => s.expanded)
  const toggle = useLibrary((s) => s.toggleExpanded)
  const collapseAll = useLibrary((s) => s.collapseAll)
  const dirs = useLibrary((s) => s.dirs)
  // A folder with nothing inside has no arrow, so it can't count as something to collapse.
  const anyOpen = Object.entries(expanded).some(([k, open]) => open && (dirs[k]?.length ?? 0) > 0)
  const view = useShown()
  const duplicates = useUi((s) => s.view === 'duplicates')

  const collectionMenu = (e: React.MouseEvent, id: number, name: string) =>
    openContextMenu(e, [
      {
        label: 'Rename…',
        onSelect: () =>
          usePrompt.getState().ask({
            title: 'Rename collection',
            initial: name,
            confirm: 'Rename',
            onSubmit: async (n) => {
              await api.updateCollection(id, { name: n })
              await useLibrary.getState().refreshCollections()
            }
          })
      },
      {
        label: 'Color',
        submenu: COLLECTION_COLORS.map((c) => ({
          label: c.name,
          icon: <span className="block h-2.5 w-2.5 rounded-full" style={{ background: c.hex }} />,
          onSelect: async () => {
            await api.updateCollection(id, { color: c.hex })
            await useLibrary.getState().refreshCollections()
          }
        }))
      },
      'separator',
      {
        label: 'Delete collection',
        danger: true,
        icon: <Trash2 size={14} />,
        onSelect: async () => {
          try {
            await api.deleteCollection(id)
            await useLibrary.getState().refreshCollections()
            forget((v) => v.type === 'collection' && v.id === id)
          } catch (err) {
            toast(errorMessage(err))
          }
        }
      }
    ])

  const sourceMenu = (e: React.MouseEvent, s: SourceInfo, hasChildren: boolean) =>
    openContextMenu(e, [
      { label: 'Rescan', icon: <RefreshCw size={14} />, onSelect: () => void useLibrary.getState().rescan(s.id) },
      { label: revealLabel(), onSelect: () => void reveal(s.path) },
      { label: 'Change location…', icon: <FolderPen size={14} />, onSelect: () => void changeLocation(s) },
      ...(hasChildren ? [collapseItem(s.id, '')] : []),
      ...(s.excluded.length
        ? [
            {
              label: 'Include excluded folder',
              icon: <FolderPlus size={14} />,
              submenu: s.excluded.map((dir) => ({ label: dir, onSelect: () => void includeFolder(s, dir) }))
            }
          ]
        : []),
      ...(s.excludedSamples
        ? [
            {
              label: 'Include excluded samples…',
              icon: <ListPlus size={14} />,
              hint: fmtCount(s.excludedSamples),
              onSelect: () => useUi.getState().openExcluded(s.id)
            }
          ]
        : []),
      'separator',
      {
        label: 'Remove from library',
        danger: true,
        icon: <Trash2 size={14} />,
        onSelect: async () => {
          await useLibrary.getState().removeSource(s.id)
          forget((v) => v.type === 'folder' && v.sourceId === s.id)
          useBrowse.getState().refresh()
        }
      }
    ])

  return (
    <nav aria-label="Library" style={{ width }} className="relative flex shrink-0 flex-col border-r border-line bg-chrome">
      <ResizeHandle width={width} />
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-2.5 py-3.5">
        <div className="flex flex-col gap-px">
          <SectionLabel className="px-2.5 pb-1.5">Library</SectionLabel>
          <NavItem
            icon={<AudioLines strokeWidth={1.75} />}
            count={stats?.total}
            active={view?.type === 'all'}
            onClick={() => go({ type: 'all' })}
          >
            All samples
          </NavItem>
          <NavItem
            icon={<Star strokeWidth={1.75} />}
            count={stats?.favorites}
            active={view?.type === 'favorites'}
            onClick={() => go({ type: 'favorites' })}
          >
            Favorites
          </NavItem>
          <NavItem
            icon={<Clock strokeWidth={1.75} />}
            active={view?.type === 'recent-played'}
            onClick={() => go({ type: 'recent-played' })}
          >
            Recently played
          </NavItem>
          <NavItem
            icon={<Sparkle strokeWidth={1.75} />}
            count={stats?.recentlyAdded || null}
            countAccent
            active={view?.type === 'recent-added'}
            onClick={() => go({ type: 'recent-added' })}
          >
            Recently added
          </NavItem>
          {(duplicates || !!stats?.copies) && (
            <NavItem
              icon={<Files strokeWidth={1.75} />}
              count={stats?.copies}
              active={duplicates}
              title="Sounds that are in your library more than once"
              onClick={() => useUi.getState().setView('duplicates')}
            >
              Duplicates
            </NavItem>
          )}
        </div>

        <div className="flex flex-col gap-px">
          <SectionLabel className="px-2.5 pb-1.5">Collections</SectionLabel>
          {collections.map((c) => (
            <NavItem
              key={c.id}
              data-collection-id={c.id}
              icon={<span className="block h-2 w-2 rounded-full" style={{ background: c.color }} />}
              count={c.count}
              active={sameView(view, { type: 'collection', id: c.id })}
              onClick={() => go({ type: 'collection', id: c.id })}
              onContextMenu={(e) => collectionMenu(e, c.id, c.name)}
            >
              {c.name}
            </NavItem>
          ))}
          <NavItem icon={<Plus strokeWidth={1.75} />} onClick={() => newCollection()}>
            New collection…
          </NavItem>
        </div>

        <div className="flex flex-col gap-px">
          <div className="flex items-center justify-between pr-1.5 pb-1.5 pl-2.5">
            <SectionLabel>Folders</SectionLabel>
            {anyOpen && (
              <IconButton label="Collapse all folders" size="xs" onClick={() => collapseAll()}>
                <ChevronsDownUp />
              </IconButton>
            )}
          </div>
          {sources.map((s) => {
            const key = dirKey(s.id, '')
            const hasChildren = (dirs[key]?.length ?? 0) > 0
            const open = hasChildren && !!expanded[key]
            return (
              <div key={s.id}>
                <div className="relative">
                  {hasChildren && (
                    <ExpandArrow
                      open={open}
                      name={s.name}
                      title={`${altKey}-click to close everything inside too`}
                      onClick={(e) => toggleFolder(e, s.id, '')}
                      className="absolute top-[7px] left-1 z-10"
                    />
                  )}
                  <NavItem
                    data-folder={key}
                    icon={s.online ? <Folder strokeWidth={1.75} /> : <HardDrive strokeWidth={1.75} />}
                    count={s.count}
                    indent={12}
                    muted={!s.online}
                    active={sameView(view, { type: 'folder', sourceId: s.id, dir: '' })}
                    onClick={() => {
                      go({ type: 'folder', sourceId: s.id, dir: '' })
                      if (hasChildren && !open) toggle(s.id, '')
                    }}
                    onContextMenu={(e) => sourceMenu(e, s, hasChildren)}
                  >
                    {s.name}
                  </NavItem>
                </div>
                {open && <FolderTree source={s} dir="" depth={1} />}
              </div>
            )
          })}
          <NavItem icon={<Plus strokeWidth={1.75} />} onClick={() => void chooseFolders()}>
            Add folder…
          </NavItem>
        </div>
      </div>
      <IndexStatus />
    </nav>
  )
}
