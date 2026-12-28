import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import type {
  Aspect,
  ClipView,
  Collection,
  CopiesLeft,
  CopySet,
  DirNode,
  DrumRole,
  Facets,
  FileDates,
  FolderCandidate,
  Filters,
  IndexProgress,
  InstalledFont,
  KeepCopy,
  KeptCopies,
  KeyChange,
  Kind,
  KitSlot,
  LibraryStats,
  ClockStatus,
  DawTempo,
  MidiClock,
  MidiInputs,
  MidiOutput,
  MidiPorts,
  MapLayout,
  MapMatches,
  NewLocation,
  PitchProfile,
  PlaybackEvent,
  QueryRequest,
  QueryResult,
  ClearedRenders,
  RecordLevel,
  RecordProblem,
  RecordSettings,
  RecordSource,
  RecordSources,
  RemovalInfo,
  RendersUsage,
  Place,
  PlannedMove,
  MoveRequest,
  MoveResult,
  MoveTarget,
  RenameOutcome,
  SampleRow,
  SavedSounds,
  SimilarResult,
  SortKey,
  SourceInfo,
  Subfolder,
  SuggestedFolder,
  TakeLanded,
  TakeList,
  TakeNotice,
  TakeOptions,
  TakeStatus,
  TakeFormat,
  TakesRetention,
  TempoChange,
  TrashResult,
  SoundBounds,
  WaveformDetail
} from './types'
import type { Pattern } from './cells'
import type { ProcessParams } from './processing'

export type SynthPreset = 'keys' | 'pad' | 'pluck'

/** Mirrors `NoteEvent` in src-tauri/src/synth.rs. */
export interface NoteEvent {
  /** MIDI note, 60 = middle C. */
  note: number
  /** Seconds from now. */
  at?: number
  /** Seconds held. */
  length: number
  velocity?: number
}

/** Mirrors `TransportEvent` in src-tauri/src/sequence.rs. */
export interface TransportEvent {
  playing: boolean
  /** Beats since the progression started; negative while it waits for a loop's next bar. */
  beat: number
  bpm: number
}

/** Mirrors `Sequence` in src-tauri/src/sequence.rs; notes are timed in beats. */
export interface Sequence {
  notes: { note: number; start: number; length: number; velocity: number }[]
  beats: number
  bpm: number
  preset: SynthPreset
}

/** The Slicer's pattern as it's played, with the tempo its steps and grains count in. Mirrors `Pattern` in src-tauri/src/cells.rs. */
export interface PlayedPattern extends Pattern {
  bpm: number
}

/** Mirrors `PatternEvent` in src-tauri/src/live_cells.rs. */
export interface PatternEvent {
  playing: boolean
  /** The step that's playing, counted from 0. */
  step: number
  /** How far into the step it is, 0–1. */
  at: number
  /** How long the step lasts. */
  seconds: number
  /** Only this step plays, and only once: a click on its pad. */
  once: boolean
  /** Why it couldn't play. */
  message: string | null
}

/** Mirrors `LiveTakeEvent` in src-tauri/src/slicer_takes.rs. */
export interface LiveTakeEvent {
  /** Waiting for the pattern's next bar, recording, or idle once it's over. */
  state: 'waiting' | 'recording' | 'idle'
  /** How much of it has been recorded. */
  seconds: number
}

export const api = {
  listSources: () => invoke<SourceInfo[]>('list_sources'),
  /** `exclude`: subfolders to leave out, by the path they belong to (relative to it, `/`-separated). */
  addSources: (paths: string[], exclude: Record<string, string[]> = {}) => invoke<number[]>('add_sources', { paths, exclude }),
  /** The paths that are folders not yet in the library, each with its subfolders. */
  folderCandidates: (paths: string[]) => invoke<FolderCandidate[]>('folder_candidates', { paths }),
  listSubfolders: (path: string) => invoke<Subfolder[]>('list_subfolders', { path }),
  setDirExcluded: (sourceId: number, dir: string, excluded: boolean) => invoke<void>('set_dir_excluded', { sourceId, dir, excluded }),
  removeSource: (id: number) => invoke<void>('remove_source', { id }),
  /** Points a library folder at where the user has put it. With samples missing there, nothing changes until `acceptMissing`. */
  changeSourceLocation: (id: number, path: string, acceptMissing: boolean) =>
    invoke<NewLocation>('change_source_location', { id, path, acceptMissing }),
  rescanSource: (id: number) => invoke<void>('rescan_source', { id }),
  listDirs: (sourceId: number, dir: string) => invoke<DirNode[]>('list_dirs', { sourceId, dir }),

  query: (request: QueryRequest) => invoke<QueryResult>('query_samples', { request }),
  facets: (filters: Filters) => invoke<Facets>('get_facets', { filters }),
  sample: (id: number) => invoke<SampleRow | null>('get_sample', { id }),
  /** Rows for these ids, in the same order; ones no longer in the library are left out. */
  samples: (ids: number[]) => invoke<SampleRow[]>('get_samples', { ids }),
  /** Ids of every sample the filters match; given the list's sort, in the order the list shows them. */
  queryIds: (filters: Filters, order?: { sort: SortKey; desc: boolean; seed: number }) =>
    invoke<number[]>('query_ids', { filters, ...order }),
  /** The samples the filters match that share a row because their audio is the same: a group for each row, the one it shows first. */
  sharedRows: (filters: Filters) => invoke<number[][]>('shared_rows', { filters }),
  stats: () => invoke<LibraryStats>('library_stats'),
  progress: () => invoke<IndexProgress>('index_progress'),

  setFavorite: (ids: number[], favorite: boolean) => invoke<void>('set_favorite', { ids, favorite }),
  setUserTags: (id: number, tags: string[]) => invoke<SampleRow | null>('set_user_tags', { id, tags }),
  /** Sets tempo and/or key by hand (or back to what Saga found); returns the samples as they are now. */
  setSampleValues: (ids: number[], change: { tempo?: TempoChange; key?: KeyChange }) =>
    invoke<SampleRow[]>('set_sample_values', { ids, tempo: change.tempo ?? null, key: change.key ?? null }),
  /** Folder names left out of every library folder. */
  excludedNames: () => invoke<string[]>('excluded_names'),
  setExcludedNames: (names: string[]) => invoke<string[]>('set_excluded_names', { names }),
  fileDates: (ids: number[]) => invoke<FileDates[]>('file_dates', { ids }),
  /** Renames sample files where they are; `name` has no extension. */
  renameSamples: (renames: { id: number; name: string }[]) => invoke<RenameOutcome[]>('rename_samples', { renames }),
  /** The library folders these samples' files can move to, with the folders inside them, read from the drive. */
  moveTargets: (ids: number[]) => invoke<MoveTarget[]>('move_targets', { ids }),
  /** What moving these samples to a folder would do; nothing moves. `newFolder` is the name of a folder to make inside it, and
   *  `number` puts a number after names that are taken. Fails when nothing can go there. */
  planMove: (ids: number[], to: Place, newFolder: string | null, number: boolean) =>
    invoke<PlannedMove[]>('plan_move', { ids, to, newFolder, number }),
  /** Moves samples' files to other folders of the library, making `newFolder` first. */
  moveSamples: (moves: MoveRequest[], newFolder: Place | null) => invoke<MoveResult>('move_samples', { moves, newFolder }),
  /** Moves files back where they were, and takes away the folder made for them if it's empty. */
  undoMove: (moves: MoveRequest[], made: Place | null) => invoke<MoveResult>('undo_move', { moves, made }),

  /** Leaves samples out of the library, or lets them back in. Their files aren't touched. */
  excludeSamples: (ids: number[], excluded: boolean) => invoke<void>('exclude_samples', { ids, excluded }),
  /** The samples of a library folder that were left out one by one. */
  excludedSamples: (sourceId: number) => invoke<SampleRow[]>('excluded_samples', { sourceId }),
  /** The samples with exactly the same audio as this one, itself among them. Empty when it's the only one. */
  sampleCopies: (id: number) => invoke<SampleRow[]>('sample_copies', { id }),
  /** Which of these samples have a copy that isn't one of them, so it stays when they go. */
  copiesLeft: (ids: number[]) => invoke<CopiesLeft>('copies_left', { ids }),
  /** The sounds that are in the library more than once, by the folders their copies are in. */
  listCopies: () => invoke<CopySet[]>('list_copies'),
  /** Keeps one copy of each sound, which takes over what the others were marked with. The others leave the library, or with `trash`
   *  they're hidden like `holdForTrash` does. */
  keepCopies: (choices: KeepCopy[], trash: boolean) => invoke<KeptCopies>('keep_copies', { choices, trash }),
  /** Undoes `keepCopies`, given what it returned. */
  undoKeepCopies: (kept: KeptCopies, trash: boolean) => invoke<void>('undo_keep_copies', { kept, trash }),
  removalInfo: (ids: number[]) => invoke<RemovalInfo>('removal_info', { ids }),
  /** Hides samples whose files are about to go to the Trash, and returns the ones it hid. */
  holdForTrash: (ids: number[]) => invoke<number[]>('hold_for_trash', { ids }),
  /** Brings back samples hidden by `holdForTrash`. */
  releaseFromTrash: (ids: number[]) => invoke<void>('release_from_trash', { ids }),
  /** Moves the files of samples hidden by `holdForTrash` to the Trash; others are left alone. */
  trashSamples: (ids: number[]) => invoke<TrashResult>('trash_samples', { ids }),

  collections: () => invoke<Collection[]>('list_collections'),
  createCollection: (name: string, color: string) => invoke<number>('create_collection', { name, color }),
  updateCollection: (id: number, patch: { name?: string; color?: string }) =>
    invoke<void>('update_collection', { id, name: patch.name ?? null, color: patch.color ?? null }),
  deleteCollection: (id: number) => invoke<void>('delete_collection', { id }),
  addToCollection: (collectionId: number, ids: number[]) => invoke<void>('add_to_collection', { collectionId, ids }),
  removeFromCollection: (collectionId: number, ids: number[]) => invoke<void>('remove_from_collection', { collectionId, ids }),
  /** Moves samples from one collection to another. Returns the ones that weren't in the other yet, for Undo. */
  moveToCollection: (from: number, to: number, ids: number[]) => invoke<number[]>('move_to_collection', { from, to, ids }),
  sampleCollections: (id: number) => invoke<number[]>('sample_collections', { id }),
  idsForPaths: (paths: string[]) => invoke<number[]>('ids_for_paths', { paths }),

  /** `start`: seconds in the original file, or null for the start of the (possibly reversed) region. */
  play: (id: number, start: number | null, looping: boolean, params: ProcessParams) => invoke<void>('play', { id, start, looping, params }),
  setParams: (params: ProcessParams) => invoke<void>('set_params', { params }),
  setClick: (on: boolean) => invoke<void>('set_click', { on }),
  /** Lab notes, mixed over the preview on the chosen output device. */
  playNotes: (notes: NoteEvent[], preset: SynthPreset) => invoke<void>('play_notes', { notes, preset }),
  stopNotes: () => invoke<void>('stop_notes'),
  /** Loops a Lab progression, or updates the playing one in place. */
  playSequence: (sequence: Sequence) => invoke<void>('play_sequence', { sequence }),
  stopSequence: () => invoke<void>('stop_sequence'),
  /** Loops the Slicer's pattern on a sample from its first step, or plays only `step`, once. */
  playPattern: (id: number, params: ProcessParams, pattern: PlayedPattern, step: number | null) =>
    invoke<void>('play_pattern', { id, params, pattern, step }),
  /** Carries on with another pattern, tempo or sample from the same place. Starts nothing when none is playing. */
  changePattern: (id: number, params: ProcessParams, pattern: PlayedPattern) => invoke<void>('change_pattern', { id, params, pattern }),
  stopPattern: () => invoke<void>('stop_pattern'),
  /** Records what's heard from the pattern's next bar, or from its first step when it isn't playing. `label` goes after the
   *  sample's name in the take's. */
  recordPattern: (id: number, params: ProcessParams, pattern: PlayedPattern, label: string) =>
    invoke<void>('record_pattern', { id, params, pattern, label }),
  /** Ends that take and keeps it. The pattern plays on. */
  finishPatternTake: () => invoke<void>('finish_pattern_take'),
  /** Writes the pattern `passes` times to a new unsaved take, and returns its id. */
  renderPattern: (id: number, params: ProcessParams, pattern: PlayedPattern, passes: number, label: string) =>
    invoke<number>('render_pattern', { id, params, pattern, passes, label }),
  /** Writes a progression as a MIDI clip for dragging out; returns its path. */
  saveMidi: (notes: Sequence['notes'], beats: number, bpm: number, name: string, label: string) =>
    invoke<string>('save_midi', { notes, beats, bpm, name, label }),
  /** A MIDI file's notes and drum hits, for the preview's note view. */
  midiClip: (id: number) => invoke<ClipView>('midi_clip', { id }),
  /** The one-shot each drum sound plays in MIDI previews, and the others that could. */
  midiKit: () => invoke<KitSlot[]>('midi_kit'),
  /** Picks the one-shot a drum sound plays (null: Saga's choice); returns the kit as it is now. */
  setMidiKit: (role: DrumRole, sampleId: number | null) => invoke<KitSlot[]>('set_midi_kit', { role, sampleId }),
  /** The voice MIDI files' notes play on. */
  setMidiVoice: (preset: SynthPreset) => invoke<void>('set_midi_voice', { preset }),
  /** The ports MIDI files can go out to, and the choice in Settings. */
  midiOutputs: () => invoke<MidiPorts>('midi_outputs'),
  /** Sends MIDI files to another app (a DAW) instead of playing them on Saga's sounds, or back. */
  setMidiOutput: (output: MidiOutput) => invoke<void>('set_midi_output', { output }),
  /** A short chord through MIDI out, to check the DAW hears it. */
  testMidiOutput: () => invoke<void>('test_midi_output'),
  /** The ports a DAW's MIDI clock can come in on, and whether the project tempo follows it. */
  midiInputs: () => invoke<MidiInputs>('midi_inputs'),
  /** Makes the project tempo follow a DAW's MIDI clock, or stop, or listens on another port. */
  setMidiClock: (clock: MidiClock) => invoke<void>('set_midi_clock', { clock }),
  /** A render of the processed sample. Made ahead of time it waits in Saga's cache; `keep` puts it in the saved sounds folder. */
  renderSample: (id: number, params: ProcessParams, label: string, keep: boolean) =>
    invoke<string>('render_sample', { id, params, label, keep }),
  rendersUsage: () => invoke<RendersUsage>('renders_usage'),
  /** Moves renders older than this many days (all of them for null) to the Trash. */
  clearRenders: (olderThanDays: number | null) => invoke<ClearedRenders>('clear_renders', { olderThanDays }),
  /** Asks where to save in a native dialog (fileName is its suggestion), then writes the WAV there. Null when cancelled. */
  exportSample: (id: number, params: ProcessParams, fileName: string) => invoke<string | null>('export_sample', { id, params, fileName }),
  saveVariation: (id: number, params: ProcessParams, label: string) => invoke<string>('save_variation', { id, params, label }),
  waveformDetail: (id: number, start: number, end: number, buckets: number) =>
    invoke<WaveformDetail>('waveform_detail', { id, start, end, buckets }),
  /** How loud each band is over time, for parts of the file in seconds: base64 of `bands` rows from low to high, `columns` bytes each. */
  cellSpectrum: (id: number, spans: [number, number][], columns: number, bands: number) =>
    invoke<string>('cell_spectrum', { id, spans, columns, bands }),
  /** Where the sound starts and ends, without the dead air around it. Null when the sample is silent throughout. */
  soundBounds: (id: number) => invoke<SoundBounds | null>('sound_bounds', { id }),
  pause: () => invoke<void>('pause'),
  resume: () => invoke<void>('resume'),
  stop: () => invoke<void>('stop'),
  seek: (position: number) => invoke<void>('seek', { position }),
  setLoop: (looping: boolean) => invoke<void>('set_loop', { looping }),
  setVolume: (volume: number) => invoke<void>('set_volume', { volume }),
  outputDevices: () => invoke<{ devices: string[]; current: string | null }>('list_output_devices'),
  installedFonts: () => invoke<InstalledFont[]>('list_installed_fonts'),
  setOutputDevice: (name: string | null) => invoke<void>('set_output_device', { name }),

  dragIcon: () => invoke<string>('drag_icon'),
  savedSounds: () => invoke<SavedSounds>('saved_sounds_dir'),
  /** Asks for a new saved sounds folder in a native picker and moves there; null when cancelled. Files already saved stay put. */
  pickSavedSoundsDir: () => invoke<SavedSounds | null>('pick_saved_sounds_dir'),
  /** Saves new renders and variations in the default folder again. */
  resetSavedSoundsDir: () => invoke<SavedSounds>('reset_saved_sounds_dir'),
  suggestedFolders: () => invoke<SuggestedFolder[]>('suggested_folders'),

  /** The notes in a sample's stored description; null until it has one. */
  pitchProfile: (id: number) => invoke<PitchProfile | null>('pitch_profile', { id }),
  findSimilar: (id: number, aspect: Aspect, sourceId: number | null, limit = 40) =>
    invoke<SimilarResult>('find_similar', { id, aspect, sourceId, limit }),
  similarToFile: (path: string, aspect: Aspect, sourceId: number | null, limit = 40) =>
    invoke<SimilarResult>('similar_to_file', { path, aspect, sourceId, limit }),
  startRecording: () => invoke<void>('start_recording'),
  stopRecording: (aspect: Aspect, sourceId: number | null, limit = 40) =>
    invoke<SimilarResult>('stop_recording', { aspect, sourceId, limit }),
  cancelRecording: () => invoke<void>('cancel_recording'),
  similarToRecording: (aspect: Aspect, sourceId: number | null, limit = 40) =>
    invoke<SimilarResult>('similar_to_recording', { aspect, sourceId, limit }),

  /** The inputs, the apps with sound and whether everything you hear can be recorded here. */
  recordSources: () => invoke<RecordSources>('record_sources'),
  /** Opens a source and arms a take (or starts one at once without start on sound). Resolves to what's in the
   *  way when it can't open, or null once it's armed. Arming the open source again only changes its options. */
  armTake: (source: RecordSource, options: TakeOptions) => invoke<RecordProblem | null>('arm_take', { source, options }),
  setTakeOptions: (options: TakeOptions) => invoke<void>('set_take_options', { options }),
  /** Starts recording now, without waiting for a sound. */
  recordTakeNow: () => invoke<void>('record_take_now'),
  /** Keeps the take being recorded, if any, and closes the source. */
  stopTake: () => invoke<void>('stop_take'),
  listTakes: () => invoke<TakeList>('list_takes'),
  /** Moves a take into the saved sounds folder's Recordings (Variations for one from the Slicer), which is in the library;
   *  returns it as it is now. */
  saveTake: (id: number) => invoke<SampleRow>('save_take', { id }),
  /** Moves takes (unsaved, or saved and still in Recordings or Variations) to the Trash; returns how many went. */
  trashTakes: (ids: number[]) => invoke<number>('trash_takes', { ids }),
  clearUnsavedTakes: () => invoke<number>('clear_unsaved_takes'),
  recordSettings: () => invoke<RecordSettings>('record_settings'),
  setRecordSettings: (patch: { format?: TakeFormat; retention?: TakesRetention }) =>
    invoke<RecordSettings>('set_record_settings', { format: patch.format ?? null, retention: patch.retention ?? null }),
  /** Keys as Tauri spells them ("CommandOrControl+Shift+R"), or null to clear. Fails when another app holds them. */
  setRecordShortcut: (shortcut: string | null) => invoke<RecordSettings>('set_record_shortcut', { shortcut }),
  openPrivacySettings: (what: 'microphone' | 'systemAudio') => invoke<void>('open_privacy_settings', { what }),
  /** Quits after asking about unsaved takes; with `trashTakes`, they go to the Trash first. */
  quitApp: (trashTakes: boolean) => invoke<void>('quit_app', { trashTakes }),

  soundMap: (kind: Kind | null, aspect: Aspect) => invoke<MapLayout>('sound_map', { kind, aspect }),
  mapMatches: (key: string, filters: Filters) => invoke<MapMatches>('map_matches', { key, filters }),
  setWindowMode: (mini: boolean, onTop: boolean) => invoke<void>('set_window_mode', { mini, onTop }),
  setUiScale: (scale: number) => invoke<void>('set_ui_scale', { scale })
}

export const events = {
  onProgress: (cb: (p: IndexProgress) => void): Promise<UnlistenFn> => listen<IndexProgress>('index-progress', (e) => cb(e.payload)),
  onLibraryChanged: (cb: () => void): Promise<UnlistenFn> => listen('library-changed', () => cb()),
  onPlayback: (cb: (e: PlaybackEvent) => void): Promise<UnlistenFn> => listen<PlaybackEvent>('playback', (e) => cb(e.payload)),
  onRecordLevel: (cb: (e: RecordLevel) => void): Promise<UnlistenFn> => listen<RecordLevel>('record-level', (e) => cb(e.payload)),
  onTransport: (cb: (e: TransportEvent) => void): Promise<UnlistenFn> => listen<TransportEvent>('lab-transport', (e) => cb(e.payload)),
  /** Where the Slicer's pattern is: on start, on stop and at every step. */
  onPattern: (cb: (e: PatternEvent) => void): Promise<UnlistenFn> => listen<PatternEvent>('slicer-transport', (e) => cb(e.payload)),
  /** A live take in the Slicer waits, records or is over. It lands as any take does. */
  onLiveTake: (cb: (e: LiveTakeEvent) => void): Promise<UnlistenFn> => listen<LiveTakeEvent>('slicer-take', (e) => cb(e.payload)),
  onTakeStatus: (cb: (e: TakeStatus) => void): Promise<UnlistenFn> => listen<TakeStatus>('take-status', (e) => cb(e.payload)),
  onTakeLanded: (cb: (e: TakeLanded) => void): Promise<UnlistenFn> => listen<TakeLanded>('take-landed', (e) => cb(e.payload)),
  onTakeNotice: (cb: (e: TakeNotice) => void): Promise<UnlistenFn> => listen<TakeNotice>('take-notice', (e) => cb(e.payload)),
  /** The global record shortcut was pressed, wherever focus was. */
  onRecordShortcut: (cb: () => void): Promise<UnlistenFn> => listen('record-shortcut', () => cb()),
  /** The window is closing with unsaved takes that go to the Trash on quit: ask first. The payload is how many. */
  onQuitRequested: (cb: (unsaved: number) => void): Promise<UnlistenFn> => listen<number>('quit-requested', (e) => cb(e.payload)),
  /** A DAW's MIDI clock settled on a new tempo; only sent while the project tempo follows it. */
  onDawTempo: (cb: (e: DawTempo) => void): Promise<UnlistenFn> => listen<DawTempo>('daw-tempo', (e) => cb(e.payload)),
  /** Clock from the DAW started or stopped coming in, or its tempo changed; also when Saga starts or stops listening. */
  onDawClock: (cb: (e: ClockStatus) => void): Promise<UnlistenFn> => listen<ClockStatus>('daw-clock', (e) => cb(e.payload))
}

export function errorMessage(e: unknown): string {
  if (typeof e === 'string') return e
  if (e instanceof Error) return e.message
  return 'Something went wrong'
}
