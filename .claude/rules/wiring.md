---
paths:
  - "src/**"
  - "src-tauri/src/**"
  - "src-tauri/capabilities/**"
---

# How Saga's parts connect

When you change something in the left column, check everything it points to. Keyboard shortcuts
have their own map in [keyboard-shortcuts.md](keyboard-shortcuts.md).

## 1. Frontend → backend calls (IPC)

```
component / store
  → api.* in src/lib/api.ts                  (the only place invoke() is called)
  → #[tauri::command] in src-tauri/src/commands.rs
  → registered in with_commands() in src-tauri/src/lib.rs (generate_handler!)
  ↳ exercised by ipc_tests::frontend_calls_round_trip in lib.rs (the exact JSON the UI sends)
  ↳ faked by src/dev/mockBackend.ts for `npm run dev` in a browser
```

- Today there are 118 commands, and `api.ts` and `generate_handler!` match one to one. Keep it
  that way. Steps for adding a command are in [ipc-contract.md](ipc-contract.md).
- Argument names: Tauri turns camelCase JS keys into snake_case Rust parameters
  (`sourceId` → `source_id`). Struct payloads use `#[serde(rename_all = "camelCase")]`.
- Plugin calls go through their JS packages: dialog, opener (`revealItemInDir`, `openUrl`), drag
  (`startDrag` in `lib/actions.tsx`), process (restart), updater. Each needs a permission in
  `src-tauri/capabilities/default.json`, and the mock handles `plugin:*|*` commands separately.
- Dialogs that choose where Saga **writes** run in Rust, inside the command (`export_sample`,
  `pick_saved_sounds_dir`), so a destination path never comes over IPC. The webview may only
  open folder pickers for reading (`dialog:allow-open`). Don't add `dialog:allow-save` or pass
  a write path from the UI. Moving samples names its destination as a `Place` (a library folder's id and a `dir` inside it), which
  `relocate.rs` checks against the library.

## 2. Backend → frontend events

| Event | Emitted by | Payload | Handled in | Effect |
| --- | --- | --- | --- | --- |
| `index-progress` | `indexer.rs` via the `Emit` callback | `IndexProgress` | `App.tsx` → `useLibrary.setProgress` | sidebar "Listening to your samples"; `slowDrives` in it shows the slow drive card and a line for each under the progress (`SlowDrive.tsx`, `Sidebar.tsx`) |
| `library-changed` | `indexer.rs` (also when it has found copies) | none | `App.tsx` | `useLibrary.refresh()` + `useBrowse.refresh()` + `useSimilar.refreshIfWaiting()`, and `useDuplicates.load()` while that view is open |
| `playback` | `audio.rs` engine → `lib.rs` | `PlaybackEvent` | `usePlayer.handleEvent`, then `playNextAfter` (lib/actions) on `ended` | position anchor, ended, errors, Play next |
| `record-level` | `commands.rs` (`start_recording`) | `RecordLevel` | `useSimilar.onLevel` | Find by recording meter |
| `lab-transport` | `audio.rs`/`sequence.rs` → `lib.rs` | `TransportEvent` | `onTransport` in `store/lab.ts` | progression playhead |
| `slicer-transport` | `live_cells.rs` (the `saga-cells` thread, when a step is heard to begin or changes length) and `audio.rs` (stopped, or couldn't play) → `lib.rs` | `PatternEvent` | `onPattern` in `store/slicerPlay.ts` | the Slicer's playheads, the pad and strip that light up, Follow, a toast with `message` |
| `take-status` | `capture.rs` (the `saga-capture` thread, ~30/s while a source is open, and once on closing) | `TakeStatus` | `useRecord.onStatus` | the Record panel's live waveform, timer and state |
| `slicer-take` | `slicer_takes.rs` (a live take waits for its bar, starts, or is over) → `lib.rs` | `LiveTakeEvent` | `onLiveTake` in `store/slicerPlay.ts` | the Slicer's Record button and timer |
| `take-landed` | `capture.rs` `store` (after trimming and indexing a take) and `slicer_takes.rs` `land` (a render or a live take) | `TakeLanded` | `useRecord.onLanded` | the take joins the tray; one from the Slicer opens the Slicer's |
| `take-notice` | `capture.rs`, `slicer_takes.rs` | `TakeNotice` | `useRecord.onNotice` | a toast, with Open settings for a missing permission |
| `record-shortcut` | `lib.rs` global shortcut handler | none | `stepRecording(true)` (store/record) | the shortcut from anywhere steps arm → record → stop |
| `quit-requested` | `lib.rs` (`CloseRequested` / `ExitRequested` with unsaved takes set to go on quit) | count | `askAboutTakes` in `App.tsx` → `api.quitApp` | asks before unsaved takes go to the Trash |
| `daw-tempo` | `midi_clock.rs` (the `saga-midi-clock` thread, through `OnTempo` from `lib.rs`), only while following and only when the fitted tempo settles on a new one | `DawTempo` | `followDawTempo` (store/midiClock) | `useProject.bpm` (clamped; dropped when following is off, skipped when equal), which `startParamsSync` sends on |
| `daw-clock` | `midi_clock.rs` (the same thread, through `OnStatus`), when what's heard changes: listening starts or stops, clock comes in, stops (`0xFC`) or goes quiet for `QUIET`, or a new tempo is passed on | `ClockStatus` | `useMidiClock.onStatus` | the status line in Settings › MIDI out (and its setup steps opening while waiting), the DAW mark on `TempoControl`. `midi_inputs` carries the status as it is when Settings or App loads |

The listeners are set up once in `App.tsx` (`events.*` from `api.ts`) and removed on unmount. A
new event needs an `events.onX` wrapper in `api.ts`, a payload type that mirrors the Rust one, and
a subscription in `App.tsx`.

## 3. Frontend-only signals

- DOM event `saga:open-filters`: dispatched by `useHotkeys` (⌘⇧F), listened to by
  `FilterBar.tsx`. FilterBar is only mounted in the full window's list view without the editor,
  so the hotkey switches there first and dispatches on the next tick.
- DOM event `saga:open-project-key` (`OPEN_PROJECT_KEY`): dispatched by `askProjectKey()` (lib/actions) when a Match
  switch is turned on with no project key (PreviewPanel, Editor). `KeyControl` opens its popover on it through
  `Popover`'s `openOn` prop. Only one KeyControl is mounted at a time (title bar or mini player).
- DOM event `saga:open-slicer-takes` (`OPEN_SLICER_TAKES`): dispatched by `useRecord.onLanded` for a take made in the Slicer. The
  Slicer's Takes button opens its tray on it. `Popover` cancels the event to say it was there; when nobody does (the Slicer was
  left meanwhile), a toast says the take was kept.
- Global hotkey gate: `useHotkeys` does nothing (except interface zoom) while `useMenu` has a menu
  open or any `[role="dialog"]` or `[role="alertdialog"]` exists. `SettingsDialog`, `Popover`, `Prompt`, `FilterPanel`,
  `Rename`, `MoveFiles`, `AddFolders`, `ExcludeFolders` and `ExcludedSamples` set the first, and confirmations the second. Any new
  modal, popover or panel that takes keys **must** set one of them. `Popover`'s `passive` leaves it out, for a panel that opens by
  itself (the Slicer's takes): the shortcuts go on, and Esc only closes the panel.
- `MenuHost` catches Escape in the capture phase and stops it from propagating, so Esc closes a
  menu and nothing else.

## 4. The processing pipeline (preview = render)

```
useProject (bpm, key, sync, matchKey, scaleLock, mode, formants)   persisted "saga-project"
useEdits   (per-sample Edit, this session only; its cuts are changed through store/cuts.ts, which keeps their undo steps)
SampleRow  (bpm, keyPc/keyMode, kind)
   └─► computeProcessing()  src/lib/processing.ts  ─► ProcessParams (mirrors dsp.rs)
          ├─ usePlayer.play → api.play(id, start, looping, params)
          ├─ startParamsSync(): project/edit changes → api.setParams (25 ms debounce), click → api.setClick
          ├─ renders.ts useRender / fileFor → api.renderSample(keep=false scratch | true on drag)
          ├─ actions.tsx dragSample(s) → fileFor(..., keep=true) → startDrag
          └─ Editor export / Save variation → api.exportSample / api.saveVariation
Rust: audio.rs (live voices) and render.rs (offline), both on dsp.rs
```

Changing `ProcessParams` means changing processing.ts, dsp.rs, the `ipc_tests` bodies and the
mock, all together. A new field also changes `render::render_key`, which hashes the JSON: leave it out
when it's at its default (as `cuts` is), or every render made before is made again.

Cuts (`ProcessParams.cuts`) are in seconds of the original. `shape` takes them out or mutes them inside the
region, so the timeline no longer runs straight through the file: `Shaped.kept` lists the parts that are left, and
`PlaybackEvent.kept` sends them to `usePlayer`, whose `playerPosition` maps the playhead through them. Never add a
timeline position to a region start; go through `sourceTime` / `heardTime` (lib/cuts.ts).

The Slicer's pattern goes on top of this path and never around it:

```
useSlicer (cells, steps, knobs, envelopes, tempo)  +  slicedSound(): computeProcessing(row, project at that tempo, edit)   = played() in store/slicerPlay.ts
   ├─ playPattern / playStep → api.playPattern(id, params, pattern, step | null)
   ├─ startPatternSync(): pattern, sample, project or edit changes → api.changePattern (at most every 25 ms, not debounced)
   ├─ toggleTake → api.recordPattern(…, label) / finishPatternTake
   └─ renderPattern → api.renderPattern(…, passes, label)
Rust: dsp::shape(params) → cells::Player (grains, then each step's envelope) → live_cells.rs ring → the mixer in audio.rs
                                                     └─ slicer_takes::LiveTake (what was heard, read back from the ring)
      dsp::shape(params) → cells::render_loop → slicer_takes::render
      both → Takes/Slicer → take-landed
```

`changePattern` keeps the place: a turned knob is heard at once, another tempo or sample goes on from the same beat.
The pattern has its own tempo (`tempoFrom`: the project's, the sample's or `ownBpm`), so `slicedSound` puts that tempo and its
own `sync` in the project it hands to `computeProcessing`; the title bar's Sync doesn't reach the Slicer.
`PlayedPattern.bpm` is `SlicedSound.tempo`, `Step.grains` is in beats (one of `GRAINS`), and `stepBeats` is sent as
`stepBeatsFor` works it out: a note value, `null` for as long as each cell (also for untouched equal cells, which come to the same),
or on Auto the sample's length over `parts`, the count it was last cut into (1/16 for a sample with no tempo). So moving a line never
changes how long a step lasts, unless the length was set to follow the cells. Only one of the preview, a progression, MIDI out and the pattern sounds at a time; the engine stops the others and says so.
A take is named after the sample plus `takeLabel` ("chopped, 120 BPM, Dm"), and its tempo and key are read back from that name
(`meta::parse_name`: a tempo in brackets wins over one before them).

MIDI files take the same path with their own branch: `computeProcessing` → `midiProcessing` (whole
semitones, the project tempo in beats, no half/double time). `api.play` makes `commands::play` add
the kit (`kit::sounds`) and the row's category, and audio.rs `midi_current` renders the file to
audio with `midi_audio::render` at `midi_setup`'s tempo and pitch; the voice reports positions in
seconds at the file's own tempo (`Voice::time_scale`). `render_sample` on a MIDI row writes a `.mid`
through `render::render_midi_to` → `midi::rewrite`, keyed by `midi_render_key`.

With MIDI out on (`Cmd::SetMidiOutput`), audio.rs `send_midi` takes the place of `midi_current`: the
same `midi_setup` tempo and semitones build a `midi_out::Part` (drums never moved, all on the chosen
channel), and the `saga-midi-out` thread sends it on a `Transport` (beats against an `Instant`). The
engine keeps a `Sending` instead of `current`, answers pause, seek, loop and `set_params` itself, and
reports positions the way a voice would. The thread says `Ended` / `Failed` back over `OutEvent`. No
audio device is opened for it. Dragging is unchanged: the same `.mid` as heard.

Following the DAW's tempo only ever sets `useProject.bpm` (the `daw-tempo` event), so it reaches
preview, MIDI out and renders the way a typed tempo does. Each change re-renders a playing MIDI file
(audio.rs `refresh_midi`), which is why `midi_clock::TempoFinder` passes a tempo on only once it
settles and has really moved.

## 5. Store → side-effect links

| Action | Also does |
| --- | --- |
| `useUi.setView(v)` | when the view changes, stops the preview, the Lab's notes and progression (leaving the Lab) and Find by recording (leaving the map); closes the editor (`useEditor.close`); leaving the Slicer stops its pattern (a live take is kept) and drops a half-made choice of cell; opening the map from the MIDI tab goes back to All (MIDI files aren't on it) |
| `useBrowse.setKind(k)` | crossing between MIDI and the audio tabs clears the category chips; into MIDI it also clears the channels, format and sample-rate filters |
| `setMidiVoice(p)` (actions) | writes `prefs.midiVoice`, then `api.setMidiVoice` (a playing MIDI file renders again); also sent once at startup in `App.tsx` |
| `setMidiKit(role, id)` (actions) | `api.setMidiKit`, then plays a playing MIDI file again from where it is, so it picks up the new one-shot |
| `setMidiOutput(change)` (actions) | merges into `useMidiOut.output`, `api.setMidiOutput` (reverted with a toast if refused); turning MIDI out on or off plays a playing MIDI file again from where it is, the new way (the engine stopped it if it was going out) |
| `useMidiOut.load()` | on App mount, when Settings opens and when the Port list is focused; `api.midiOutputs`. An answer that left before a `setOutput` updates only the ports |
| `setMidiClock(change)` (actions) | merges into `useMidiClock.clock`, `api.setMidiClock` (reverted with a toast if refused). The tempo itself arrives as `daw-tempo` |
| `useMidiClock.load()` | on App mount, when Settings opens and when the Clock from list is focused; `api.midiInputs`. An answer that left before a `setClock` updates only the ports |
| `cutSelection`, `restoreCut`, `resizeCut`, `trimSilence`, `undoCut` (store/cuts) | write `cuts` into `useEdits` as one undo step each; a region made into a cut is cleared; the selected cut is `useEditor.cut` |
| `revertEdits(row)` (store/cuts) | `useEdits.reset`, plus the sample's cut undo steps and the selected cut. Use it instead of `reset` |
| `useUi.toggleView` / `toggleLab` / `toggleSlicer` | `setView` between list and map, list and lab, or list and Slicer |
| `useBrowse.selected` changing | `useSlicer.row` follows it (`store/slicer.ts` subscribes), except to a MIDI file, which leaves the last sample in place. The pattern stays, and the zoom goes back to the whole sample |
| `playPattern`, `playStep` (store/slicerPlay) | stop the preview. `playStep` does nothing while the whole pattern plays |
| `toggleTake` (store/slicerPlay) | starts the pattern if it isn't playing. Whatever stops the pattern ends the take and keeps it |
| `useRecord.select` in the Slicer | only plays the take. It isn't selected in the library, so the sample being sliced stays |
| opening the editor, taking out the last step, a sample whose drive is offline | stop the pattern (`startPatternSync`) |
| a line moved, added or removed by hand (store/slicer) | remembers the sample in `cutOn`. The first other sample the Slicer then shows gets one toast with Cut equally (`offerEqualCut`) |
| `setStretchMode(mode)` (store/slicer) | sets `useProject.mode`, and clears the sample's own mode in `useEdits`, which would win over it |
| `useUi.setMini(true)` | closes the editor and silences the Lab and the Slicer (the preview carries on), then `api.setWindowMode(mini, prefs.miniOnTop)` |
| `useUi.setOnTop` | writes `prefs.miniOnTop`, then calls `setWindowMode` if mini |
| `prefs.uiScale` | `useThemeSync` → `api.setUiScale` (window zoom) → `measurePixelRatio` |
| `prefs.theme` / `accent` | `applyPalette` writes CSS variables on `:root` (first by `applyThemeAtStart` in `main.tsx`, before the first render, so nothing paints in the fallback colors), `usePalette()` serves canvas drawing |
| `prefs.sansFont` / `monoFont` | `applyFonts` sets `--sans` / `--mono` |
| `prefs.volume` (`VolumeControl`, in the title bar and the mini player) | `api.setVolume` (also sent once at startup in `App.tsx`) |
| `prefs.playNext` (via `setPlayNext`) | goes on through the list, or Similar sounds on the map, and not at all in Duplicates (`duplicatesOnScreen`). `shouldLoop` returns false for everything, and a repeating sample is told to stop looping. `toggleLoop` turning looping on turns it off |
| `findSimilar(row)` (actions) | leaves the mini player, `setView("map")`, `useSimilar.find(row)` |
| `openInLab(row, …)` (actions) | selects the row, leaves the mini player, sets the Lab tool, `setView("lab")` |
| `applyValues` (key/tempo by hand) | `api.setSampleValues` → `useBrowse.replaceRows` + `refresh()` (facets count keys) |
| `startBrowsing()` (App mount) | opens the "all samples" view, which runs the first query |
| `startUpdateChecks()` (App mount) | updater schedule (launch + every 12 h, off in dev) |
| `excludeSamples(ids)` / `includeSamples(ids)` (actions) | `api.excludeSamples` sets `samples.excluded`, which `db::VISIBLE` leaves out everywhere; the row keeps its favorite, tags and collections. Then `showLibrary(gone)`: `useBrowse.settle`, `useSimilar.drop`, `useLibrary.refresh()`. Undo toast |
| `askToTrash(ids)` (actions) | `api.removalInfo` → a confirmation → `api.holdForTrash` (hidden, still on disk) → Undo toast; after 10 s `api.trashSamples` (OS Trash). Ones that couldn't go come back with an error toast. An unsaved take goes to `useRecord.remove` instead |
| `askToMove(ids, to?)` (actions) | opens the Move dialog (`useMove`, components/MoveFiles) → `api.moveTargets`, `api.planMove` as the choice changes → `moveFiles` (store/move): `api.moveSamples`, `prefs.moveFolders`, then rows, picks, takes, folders and the list are shown as they are now (`useBrowse.settle` with the list from before, since the folder watcher can refresh it first). Undo toast → `api.undoMove`. Dropping samples on a sidebar folder (`data-folder`, a `dirKey`) opens it with that folder chosen |
| `changeLocation(source, show?)` (actions; the folder menu, Settings, the slow drive dialog) | folder picker → `api.changeSourceLocation`. With samples missing in the new place nothing has changed yet: a confirmation, then again with `acceptMissing`. Then `useLibrary.refresh()` and `useBrowse.refresh()`. The dialog passes `show` and has no toasts |
| `askToRemoveSource(source)` (actions; the folder menu, Settings) | a confirmation, since the samples' rows go for good and there's no Undo → `useLibrary.removeSource`. Then All samples if the folder (or one inside it) was on show, or else `useBrowse.refresh()` |
| `useUi.openSlowDrive(drive)` | the dialog on moving samples off it. It keeps the `SlowDrive` it was opened with, since a drive leaves `progress.slowDrives` once nothing on it is waiting |
| `setFoldCopies(on)` (actions) | `prefs.foldCopies`, which `backendFilters()` sends with every query, so it reaches the list, its counts and `matching_ids`; clears the picks, then `useBrowse.settle`. Similar sounds always fold, and the map never does (`map_matches` turns it off) |
| `showCopies(row, …)` (actions) | `api.sampleCopies` → a menu that shows each copy in its folder. `copiesNote` words what `api.copiesLeft` says for the Move and Trash dialogs and the Exclude toast |
| `useDuplicates.load()` | on opening the view, and through `showLibrary`, `showMoved` (store/move) and `library-changed` while it's open. Choices stay, except where a copy has turned up that wasn't part of one, or the kept one's drive has gone |
| `removeCopies(trash)`, `askToTrashCopies()` (actions) | the choices in the Duplicates view → `api.keepCopies`: the kept copies take over what the others were marked with, and the others are excluded, or held for the Trash like `askToTrash`. Undo toast → `api.undoKeepCopies`, and the choices are made again |
| `playAsFiles(which)` (store/player) | set to `isCompared` (store/duplicates) while `DuplicatesView` is mounted. For the copies listed there, `paramsFor` hands `computeProcessing` the project without sync and key match, and no edits, so two copies only sound different if their files do. A take in the Record panel beside it isn't one, or it would sound different from what you drag. The Reverse and pitch keys skip these samples (`heardAsFile`). Setting it re-sends the params of whatever is playing |
| `showInDuplicates(row)` (actions, in the copies menu) | leaves the mini player and the editor, opens the view on that sound |
| typing in the title bar's search in Duplicates | goes to the list, where the results are |
| `removeFromCollection(id, ids)`, `moveToCollection(from, to, ids)` (actions) | take along the copies in that collection that share a row with these (`withCopiesIn`, from `api.sharedRows`), or a copy would take the row's place. Then `useBrowse.settle`. Undo puts back exactly what left |
| `useBrowse.pickAll()` | `api.queryIds` for the rows and `api.sharedRows` for the copies behind them, kept in `pickedCopies`. `targetIds` adds them, so every action takes them along, except dragging (`dragPicked`), which takes each row once. `copiesBehind` gives just those copies, for the Trash dialog to count |
| `toast(message, tone, action)` | at most four at once, but one with an `action` always stays its whole time (`UNDO_FOR`): a file may be on its way to the Trash behind it |
| `useRecord.save(id)` / `dragSample(take)` | `api.saveTake` → the row moves to Recordings, or to Variations when it's from the Slicer (`takes.rs`), `useBrowse.replaceRows` + `refresh()`, `useLibrary.refresh()` (that may be a new folder). Dragging an unsaved take saves it first, quietly |
| `useRecord.remove(ids)` | hides the takes, Undo toast; after 10 s `api.trashTakes` (OS Trash) |
| `prefs.record*` (take options) | `useRecord.optionsChanged()` → `api.setTakeOptions` (25 ms debounce) when a source is open |
| `startWhatsNew()` (App mount) | compares the running version with `prefs.lastSeenVersion`; after an update (or, with no value yet, when the library has folders) shows the What's new card. `show()` / `later()` write `lastSeenVersion` |

`useBrowse.selected` is the sample you're hearing and `picked` is the set an action applies to; neither follows the other.
`selectRow` never touches the picks, so whatever should clear them says so (`clearPicked`; a new query does it in `run`), and an action
that takes samples out of the list calls `settle(gone)`, which unpicks them, refetches the list, and keeps the selection on its sample
or moves it to the next one. Picks belong to the list: they're kept behind the editor, the map, the Lab,
the Slicer and the mini player, where nothing may act on them.

Shared helpers that many components depend on: `targetIds` / `targetRows` (browse.ts) decide
whether an action in the list applies to the picked set or the selected row. A key that also works elsewhere uses `keyTargets`
(lib/actions), which counts the picks only while the list is on screen (`listOnScreen`, ui.ts). `editFor` / `useEdit`
(project.ts) return per-sample edits with a default.

## 6. Logic that exists on both sides (keep them identical)

| Frontend | Backend | What |
| --- | --- | --- |
| `src/lib/types.ts` | `src-tauri/src/model.rs` | every type exchanged, plus `BPM_HIST_*` / `DUR_HIST_*` constants |
| `api.ts` `NoteEvent`, `TransportEvent`, `Sequence` | `synth.rs`, `sequence.rs` | Lab audio payloads |
| `processing.ts` `ProcessParams` | `dsp.rs` `ProcessParams` | the processing contract |
| `lib/cuts.ts` `Cut`, `keptSpans`, `sourceTime`, `heardTime` | `dsp.rs` `Cut`, `kept_ranges`, `Shaped::original_time`, `Shaped::frame_for` | what's left of a sample with cuts, and where the playhead is in the file |
| `lib/cells.ts` `MAX_CELLS`, `SILENT_DB`, `Fill`, `Step`, `Pattern` | `cells.rs` | the Slicer's pattern and what its values mean |
| `lib/envelope.ts` `EnvelopeTarget`, `EnvelopePoint`, `Envelope`, `MAX_POINTS`, `SHARPEST`, `CUTOFFS`, `levelAt` | `envelope.rs` `Target`, `Point`, `Envelope`, `MAX_POINTS`, `SHARPEST`, `LOWPASS`, `HIGHPASS`, `Shape::level` | a step's envelope: what it moves, its curve, and the cutoffs its levels stand for. Only Rust takes a moment over vertical edges, so they don't click |
| `lib/cells.ts` `grainsOf`, `readingAt`, `LEAST_GRAIN` | `cells.rs` `Player::grain_at`, `Player::part`, `LEAST_GRAIN` | when a step's grains start, how much of the part they play and the place they read, for the lit parts and the playheads |
| `api.ts` `PlayedPattern`, `PatternEvent`, `LiveTakeEvent` | `cells.rs` `Pattern`, `live_cells.rs` `PatternEvent`, `slicer_takes.rs` `LiveTakeEvent` | the pattern with its tempo, where it is, and its live take |
| `store/record.ts` `fromSlicer`, `savedIn` | `slicer_takes.rs` `SLICER_DIR`, `takes.rs` `Takes::home` | which takes are the Slicer's, and where one is saved |
| `spectrumGl.ts` `COLUMNS`, `BANDS` | `spectrum.rs` `MAX_COLUMNS`, `MAX_BANDS` | what `cell_spectrum` may be asked for |
| `theory.ts` `scaleFit`, `fittingKeys`, key profiles | `keys.rs` `scale_fit`, `fitting_keys`, `detect.rs` profiles | scale fit, key finding |
| `mockBackend.ts` `MIN_SCALE_FIT` | `keys.rs` `MIN_SCALE_FIT` | the threshold for notes that fit |
| `soundmap.ts` group order | `sounds.rs` `group_of`, `OTHER_GROUP` | map color groups |
| `rename.ts` `nameProblem` | `rename.rs` `valid_name` | allowed file names |
| `keys.ts` names, Camelot, compatibility | `keys.rs` | key spelling and Camelot codes |
| `browse.ts` `backendFilters()` | `lib.rs` `ipc_tests::ui_filters` | the filters JSON shape |
| `types.ts` `SampleRow.copies`, `CopiesLeft`; `mockBackend.ts` `copyOrder`, `fold` | `model.rs`, `db.rs` `COPY_ORDER`, `fold_copies`, `shared_rows` | how many *other* samples have the same audio (the UI shows one more), and which copy a row stands for |
| `types.ts` `CopySet`, `CopyFolder`, `KeepCopy`, `KeptCopies`, `Given`…; `mockBackend.ts` `copySets`, `handOver` | `model.rs`; `copies.rs` `by_folder`, `keep`; `db.rs` `keep_copies`, `undo_keep_copies` | the Duplicates view: copies by the folders they're in, and what a kept copy takes over |
| `types.ts` `SlowDrive`, `NewLocation` | `model.rs`; `drives.rs`, `indexer.rs` `note_speed`; `relink.rs` | a drive that holds up a scan, and what changing a folder's location did |
| `progressions.ts` | `sequence.rs`, `midi.rs` | a progression as played and as a MIDI clip |
| `changelog.ts` `parseChangelog`, `isKeys` | `scripts/changelog.mjs` `section`, `isKeys` | CHANGELOG.md headings and key spelling (Node, not Rust) |
| `types.ts` `RecordSource`, `TakeOptions`, `TakeStatus`, `RecordSources`… | `capture.rs`, `takes.rs`, `commands.rs` `RecordSettings` | the Record panel's sources, options, live status and settings |
| `processing.ts` `midiProcessing` | `render.rs` `midi_change`, `audio.rs` `midi_setup` | how a MIDI file is heard and written: whole semitones, `beat`/`rate` → the tempo |
| `lib/midi.ts` `parseRoll`, `DRUM_ROLES`; `mockMidi.ts` `encodeRoll` | `midi.rs` `roll`, `DrumRole::ALL` | the list's piano roll bytes and the drum order they count in |
| `types.ts` `ClipView`, `ClipNote`, `DrumRole`, `KitSlot`, `KitSample` | `midi.rs`, `kit.rs`, `model.rs` | a MIDI file's notes and the drum kit |
| `types.ts` `MidiOutput`, `MidiPorts`; `store/midiOut.ts` `OWN_PORT_NAME`; `mockBackend.ts` `set_midi_output` checks | `midi_out.rs` `MidiOutput`, `PORT_NAME`, `check`; `commands.rs` `MidiPorts` | MIDI out's choice, Saga's port name and what makes a choice valid |
| `types.ts` `MidiClock`, `MidiInputs`, `DawTempo`, `ClockState`, `ClockStatus`; `mockBackend.ts` `set_midi_clock` checks | `midi_clock.rs` `MidiClock`, `DawTempo`, `ClockState`, `ClockStatus`, `check`; `commands.rs` `MidiInputs` | following the DAW's tempo: the choice, the events, what's heard and what makes a choice valid |
| `TypeBar.tsx` `MIDI_ORDER` | `midi.rs` `NAME_CATEGORIES`, `notes_category`; `meta.rs` `Chords`, `Arp` | the categories MIDI files get |

Each pair carries a `Mirrors …` comment. Add one to any new pair, and list it here.

## 7. Where state lives

| Store | Where | Notes |
| --- | --- | --- |
| `saga-prefs` | localStorage (`store/prefs.ts`) | `DEFAULT_PREFS`. New fields fall back to defaults through the shallow merge. `lastSeenVersion` (What's new) and `slowDrivesSeen` (`SlowDrive.path`s) aren't in Settings' reset list |
| `CHANGELOG.md` | repo root, bundled with `?raw` (`lib/changelog.ts`) | What's new in the app and the GitHub release (`release-notes.mjs`); `set-version` dates it, `version.mjs --check` requires the version's notes |
| `saga-project` | localStorage (`store/project.ts`) | project tempo/key/sync |
| `saga-lab` | localStorage (`store/lab.ts`, `partialize` whitelist) | Lab tool, scale, sketch, ideas |
| `saga-slicer` | localStorage (`store/slicer.ts`, `partialize` whitelist, `version` 4: 2 made grains beats, 3 put steps on Auto and added `parts`, 4 gave steps an envelope) | the Slicer's pattern, tempo, cutting, linked knobs, how many passes Render writes, what the step display shows and the envelope presets you saved. Its undo steps are memory only |
| per-sample edits | memory only (`useEdits`) | gone on restart, by design |
| `library.db` | `app_data_dir` (SQLite + FTS5, `db.rs`) | schema in `SCHEMA`, new `samples` columns in `ADDED_COLUMNS` |
| DB `settings` table | `output_device`, `saved_sounds_dir` (`SAVED_SOUNDS_SETTING`), `excluded_folder_names` (`EXCLUDED_NAMES_SETTING`, JSON), `take_format`, `takes_retention`, `record_shortcut` (`capture.rs` constants), `midi_kit` (`kit::MIDI_KIT_SETTING`, JSON drum sound → sample id), `midi_output` (`midi_out::MIDI_OUTPUT_SETTING`, JSON `MidiOutput`; read at startup to make Saga's port), `midi_clock` (`midi_clock::MIDI_CLOCK_SETTING`, JSON `MidiClock`; read at startup to listen again) | backend-owned settings |
| MIDI preview voice | `saga-prefs` `midiVoice`, sent to the engine (`set_midi_voice`) | a UI preference the engine needs for rendering |
| unsaved takes | `app_data_dir/Takes` (a hidden source, `sources.hidden = 1`, kept out of every browse query by `db::VISIBLE`), the Slicer's in `Takes/Slicer`; `Takes/.incoming` while recording | cleared only as Settings › Recording says, always to the Trash |
| saved takes | `<saved root>/Recordings`, a library folder like Variations. The Slicer's go to Variations | never auto-deleted |
| scratch renders | `app_cache_dir/renders` | pruned (`SCRATCH_MAX_AGE` 7 days, `SCRATCH_MAX_BYTES` 500 MB) |
| kept renders / variations | `<saved root>/Renders`, `<saved root>/Variations` (default `~/Music/Saga`) | never auto-deleted |
| take options, record source, hidden apps | `saga-prefs` (`recordSource`, `recordStartOnSound`, `recordStopAfter`, `recordKeepGoing`, `recordThresholdDb`, `recordHiddenApps` by app name) | UI preferences |

Rule of thumb: UI-only preferences go in `usePrefs`. Anything the backend needs before the UI
loads, or across windows, goes in the DB `settings` table, with a `pub const …_SETTING` name.

## 8. Lifetimes and threads (backend)

`lib.rs::run` builds `AppState`: `Db` (separate read and write connections behind `parking_lot`
mutexes), `Indexer` (watcher plus analysis threads that emit through `Emit`), `Engine` (CPAL
mixer thread, `crossbeam` command channel, emits `playback` / `lab-transport` / `slicer-transport`), the recorder, a
cached `SoundIndex` and map `Layouts` (rebuilt when `Db::changes()` moves). Commands borrow
`State<'_, AppState>` and are all `async`. Blocking file or decode work goes in
`tauri::async_runtime::spawn_blocking`.

MIDI out runs on its own `saga-midi-out` thread (not lowered: it keeps time), started with the engine
(`MidiOut`, reachable as `Engine::midi_out()`). It touches MIDI only once MIDI out is on: Saga's own
port is made then and kept while it's on; a picked port opens on first send and closes after
`RELEASE_PORT_AFTER`. It waits on `recv_deadline` for the next message, asks Windows for a 1 ms timer
only while a part plays, and `quit()` (from `RunEvent::Exit`) lets go of every note before Saga exits.

The Slicer's pattern runs on a `saga-cells` thread (not lowered: it has to stay ahead of the device), one per pattern, started by
`live_cells::Live::start` and joined when it's dropped. It makes grains `AHEAD` (50 ms) before they're heard into a lock-free
ring, and the audio callback only copies them out through a `Tap`, fading it over 8 ms on stop. Changes go to the thread, never to
the callback. Playheads are reported when a step is heard, not when it's made. A live take is written by a `saga-slicer-take`
thread, fed by `saga-cells` with exactly what was heard, from the first frame of a bar. On `RunEvent::Exit` the pattern is stopped and
Saga waits up to 5 s for that file; what a crash leaves in `Takes/.incoming/Slicer` is brought back by `tidy_takes`.

Following the DAW's tempo runs on a `saga-midi-clock` thread (lowered: timing comes from the port's
timestamps, not from when the thread wakes; `Stamps` checks them against arrival over the first
`CHECK_OVER` and times ticks by arrival instead when they're in the wrong units, as FL Studio's are on a Mac), started in `lib.rs::run` as `AppState.clock`
(`midi_clock::ClockIn`). It touches MIDI only while following is on, and then listens the whole time:
on macOS Saga's own destination "Saga" (named like MIDI out's source, which `midi_out::ports` and
`midi_clock::ports` leave out of each other's lists), on Windows the picked port. midir calls back on
its own thread; the callback only forwards clock bytes (`Feed`, tagged with the listening's serial so a
port that was closed can't mix in) to the thread, which owns the `TempoFinder` and emits `daw-tempo`. It also
keeps the `ClockStatus` (shared with `ClockIn::status` for `midi_inputs`) and emits `daw-clock` when it changes; while
clock runs it waits with `recv_timeout(QUIET)`, so a DAW that stops without sending stop still shows as stopped.

The Record panel's source runs on its own `saga-capture` thread (not lowered: it has to keep up with
the device), fed by the audio callback through recycled buffers (`capture::Sink`, no allocation).
Windows' process loopback runs on a `saga-loopback` thread; macOS taps call back on Core Audio's IO
thread. A stopped take is trimmed and stored before `Capture::stop` returns, so quitting keeps it;
with Keep going, storing happens on a `saga-take` thread beside the armed source.

Copies are found on a `saga-copies` thread (lowered), started with the `Indexer`. Every `COPIES_EVERY` it checks whether
`Db::changes()` has moved, and only while nothing is being analyzed does it read the audio of samples that could be copies
(`Db::possible_copies`), storing a hash in `samples.audio_id`. A file that changes loses its hash and is read again. It doesn't
depend on `analysis::VERSION`: change what `copies::audio_id` hashes and every stored hash has to be cleared.

`rename_samples` holds `Indexer::hold_rescans()` while it moves files (old name → temporary name →
new name, then one DB transaction). The scan thread waits on it, so the folder watcher never rescans
a file halfway and drops its row. Anything else that moves a user's files must do the same, and
`relocate::run` and `takes::save` do. So does `relink::run`, which moves no files but changes the paths of a whole library folder.

A library folder that isn't there any more is only ever marked not connected (`Indexer::disconnect`), whichever scan finds out. Never
delete its samples for that.

A drive's speed is checked on a `saga-drive-check` thread, once for each drive while Saga runs, when a scan leaves at least
`drives::FEWEST_WAITING` files to analyze. It's the one background thread that isn't lowered: macOS holds back the reads of lowered
threads while other apps use the drive, so a fast one would look slow. `Indexer::slow_drives` holds the ones worth mentioning. The
`saga-ticker` thread takes one off once nothing on it is waiting, and the end of the scan clears the rest.
