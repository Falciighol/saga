import { useCallback, useEffect, useRef, useState } from 'react'
import { AddFoldersHost } from './components/AddFolders'
import { DuplicatesView } from './components/Duplicates'
import { FilterBar } from './components/FilterBar'
import { MenuHost } from './components/Menu'
import { Editor } from './components/Editor'
import { LabView } from './components/lab/LabView'
import { SlicerView } from './components/slicer/SlicerView'
import { onTransport } from './store/lab'
import { MiniPlayer } from './components/MiniPlayer'
import { MoveHost } from './components/MoveFiles'
import { DropTarget, Toasts, UpdateNotice } from './components/Overlays'
import { PreviewPanel } from './components/PreviewPanel'
import { ConfirmHost, PromptHost, useConfirm } from './components/Prompt'
import { RecordPanel } from './components/record/RecordPanel'
import { ExcludedSamplesHost } from './components/ExcludedSamples'
import { RenameHost } from './components/Rename'
import { SampleList } from './components/SampleList'
import { SlowDriveHost, SlowDriveNotice } from './components/SlowDrive'
import { SelectionBar } from './components/SelectionBar'
import { SettingsDialog } from './components/SettingsDialog'
import { Sidebar } from './components/Sidebar'
import { SoundMapView } from './components/SoundMap'
import { TitleBar } from './components/TitleBar'
import { TypeBar } from './components/TypeBar'
import { Welcome } from './components/Welcome'
import { WhatsNewHost, WhatsNewNotice } from './components/WhatsNew'
import { useHotkeys } from './hooks/useHotkeys'
import { useThemeSync } from './hooks/useTheme'
import { initDragIcon, playNextAfter } from './lib/actions'
import { api, errorMessage, events } from './lib/api'
import { isTextInput } from './lib/platform'
import { toastArea } from './lib/toastPlace'
import { startBrowsing, useBrowse } from './store/browse'
import { useDuplicates } from './store/duplicates'
import { useLibrary } from './store/library'
import { followDawTempo, useMidiClock } from './store/midiClock'
import { useMidiOut } from './store/midiOut'
import { useEditor } from './store/editor'
import { startParamsSync, usePlayer } from './store/player'
import { usePrefs } from './store/prefs'
import { stepRecording, useRecord } from './store/record'
import { useSimilar } from './store/similar'
import { onLiveTake, onPattern, startPatternSync } from './store/slicerPlay'
import { useUi } from './store/ui'
import { startUpdateChecks } from './store/updates'
import { toast } from './store/toasts'
import { startWhatsNew } from './store/whatsNew'

/** Quitting with unsaved takes, when they go to the Trash on quit: say so before they do. */
function askAboutTakes(unsaved: number) {
  const takes = unsaved === 1 ? '1 unsaved take' : `${unsaved} unsaved takes`
  useConfirm.getState().ask({
    title: `Move ${takes} to the Trash?`,
    body: 'Saga moves unsaved takes to the Trash when it quits, as set in Settings › Recording. Takes you saved or dragged out stay in your library.',
    confirm: 'Move to Trash and quit',
    danger: true,
    onConfirm: () => void api.quitApp(true).catch((e) => toast(errorMessage(e))),
    alternative: { label: 'Keep them and quit', onSelect: () => void api.quitApp(false).catch((e) => toast(errorMessage(e))) }
  })
}

export default function App() {
  useThemeSync()
  const search = useRef<HTMLInputElement>(null)
  const [settings, setSettings] = useState(false)
  const openSettings = useCallback(() => setSettings(true), [])
  useHotkeys(search, openSettings)
  const loaded = useLibrary((s) => s.loaded)
  const hasSources = useLibrary((s) => s.sources.length > 0)
  const editing = useEditor((s) => s.openId != null)
  const view = useUi((s) => s.view)
  const mini = useUi((s) => s.mini)
  const recordOpen = useRecord((s) => s.open)

  useEffect(() => {
    void useLibrary.getState().refresh()
    api
      .progress()
      .then((p) => useLibrary.getState().setProgress(p))
      .catch(() => {})
    void initDragIcon()
    void api.setVolume(usePrefs.getState().volume)
    void api.setMidiVoice(usePrefs.getState().midiVoice)
    void useMidiOut.getState().load()
    void useMidiClock.getState().load()
    startBrowsing()
    const stopParamsSync = startParamsSync()
    const stopPatternSync = startPatternSync()
    const stopUpdateChecks = startUpdateChecks()
    void startWhatsNew()
    // Takes are known from the start, so a take previewed anywhere gets its Save and Delete.
    void useRecord.getState().loadTakes()
    void useRecord.getState().loadSettings()

    const subs = [
      events.onProgress((p) => useLibrary.getState().setProgress(p)),
      events.onLibraryChanged(() => {
        void useLibrary.getState().refresh()
        useBrowse.getState().refresh()
        useSimilar.getState().refreshIfWaiting()
        useRecord.getState().refreshRows()
        if (useUi.getState().view === 'duplicates') void useDuplicates.getState().load()
      }),
      events.onPlayback((e) => {
        usePlayer.getState().handleEvent(e)
        if (e.state === 'ended') void playNextAfter(e.id)
      }),
      events.onRecordLevel((e) => useSimilar.getState().onLevel(e)),
      events.onTransport(onTransport),
      events.onPattern(onPattern),
      events.onLiveTake(onLiveTake),
      events.onTakeStatus((e) => useRecord.getState().onStatus(e)),
      events.onTakeLanded((e) => useRecord.getState().onLanded(e)),
      events.onTakeNotice((e) => useRecord.getState().onNotice(e)),
      events.onRecordShortcut(() => stepRecording(true)),
      events.onQuitRequested(askAboutTakes),
      events.onDawTempo(followDawTempo),
      events.onDawClock((e) => useMidiClock.getState().onStatus(e))
    ]

    // A desktop app shouldn't offer the web view's Reload/Inspect menu.
    const noMenu = (e: MouseEvent) => {
      if (import.meta.env.PROD && !isTextInput(e.target)) e.preventDefault()
    }
    window.addEventListener('contextmenu', noMenu)
    return () => {
      subs.forEach((p) => void p.then((unlisten) => unlisten()))
      window.removeEventListener('contextmenu', noMenu)
      stopParamsSync()
      stopPatternSync()
      stopUpdateChecks()
    }
  }, [])

  const overlays = (
    <>
      {/* First, so dialogs opened from Settings (confirmations, adding folders) stack above it. */}
      {settings && <SettingsDialog onClose={() => setSettings(false)} />}
      <WhatsNewHost />
      <MenuHost />
      <RenameHost />
      <MoveHost />
      <AddFoldersHost />
      <ExcludedSamplesHost />
      <SlowDriveHost />
      {/* After the dialogs, so a name asked for inside one (Save as preset…) shows above it. */}
      <PromptHost />
      <ConfirmHost />
      <Toasts />
      <UpdateNotice />
      <WhatsNewNotice />
      <SlowDriveNotice />
      <DropTarget />
    </>
  )

  if (mini) {
    return (
      <>
        <MiniPlayer ref={search} />
        {overlays}
      </>
    )
  }

  return (
    <div className="flex h-full flex-col bg-bg text-text">
      <TitleBar ref={search} onOpenSettings={openSettings} />
      <div className="relative flex min-h-0 flex-1">
        {editing ? (
          <main ref={toastArea} className="@container flex min-w-0 flex-1 flex-col">
            <Editor />
          </main>
        ) : view === 'lab' ? (
          <LabView />
        ) : view === 'slicer' ? (
          <SlicerView />
        ) : (
          <>
            <Sidebar />
            <main ref={toastArea} className="@container flex min-w-0 flex-1 flex-col">
              {loaded && !hasSources ? (
                <Welcome />
              ) : view === 'map' ? (
                <SoundMapView />
              ) : view === 'duplicates' ? (
                <DuplicatesView />
              ) : (
                <>
                  <TypeBar />
                  <FilterBar />
                  <div className="relative flex min-h-0 flex-1 flex-col">
                    <SampleList />
                    <SelectionBar />
                  </div>
                  <PreviewPanel />
                </>
              )}
            </main>
            {recordOpen && <RecordPanel />}
          </>
        )}
      </div>
      {overlays}
    </div>
  )
}
