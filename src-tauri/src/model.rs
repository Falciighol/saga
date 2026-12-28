//! Types exchanged with the frontend.

use crate::midi::DrumRole;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceInfo {
    pub id: i64,
    pub path: String,
    pub name: String,
    pub online: bool,
    pub count: i64,
    /// Subfolders left out of the library, relative to `path` and `/`-separated.
    pub excluded: Vec<String>,
    /// How many of its samples were left out one by one.
    pub excluded_samples: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirNode {
    pub name: String,
    /// Path relative to the source root, `/`-separated.
    pub dir: String,
    pub count: i64,
    pub has_children: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SampleRow {
    pub id: i64,
    pub source_id: i64,
    pub path: String,
    pub name: String,
    pub ext: String,
    pub dir: String,
    pub pack: String,
    pub duration: Option<f64>,
    pub sample_rate: Option<i64>,
    pub channels: Option<i64>,
    pub bit_depth: Option<i64>,
    pub bpm: Option<f64>,
    /// "name", "metadata", "audio" (detected, so an estimate), "user" (set by hand) or null.
    pub bpm_source: Option<&'static str>,
    pub key: Option<String>,
    /// Like `bpm_source`.
    pub key_source: Option<&'static str>,
    pub key_pc: Option<i64>,
    pub key_mode: Option<i64>,
    pub camelot: Option<String>,
    pub kind: &'static str,
    pub category: Option<String>,
    pub tags: Vec<String>,
    pub user_tags: Vec<String>,
    pub peak_db: Option<f64>,
    pub loudness: Option<f64>,
    /// Base64 of the 512-byte waveform envelope, or null until analyzed.
    pub peaks: Option<String>,
    /// 0 pending analysis, 1 analyzed, 2 failed.
    pub status: i64,
    pub favorite: bool,
    pub online: bool,
    pub play_count: i64,
    /// When the file was created, in seconds since 1970 (its last change where the drive doesn't
    /// keep a created time); null until a scan has read it.
    pub created: Option<i64>,
    /// When Saga first indexed it, in seconds since 1970.
    pub added: i64,
    /// Other samples in the library with exactly the same audio (see `copies`).
    pub copies: i64,
    /// MIDI files: length in beats (whole bars), or null.
    pub beats: Option<f64>,
    /// MIDI files: beats in a bar, from the time signature.
    pub bar_beats: Option<f64>,
    /// MIDI files: base64 of the list's piano roll (see `midi::roll`), or null until read.
    pub roll: Option<String>,
}

/// A one-shot that plays a drum sound in MIDI previews.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KitSample {
    pub id: i64,
    pub name: String,
    pub ext: String,
    pub path: String,
}

/// A tempo set by hand: `{ "to": "bpm", "bpm": 124 }`, `{ "to": "noTempo" }`, or back to what
/// Saga found with `{ "to": "detected" }`.
#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", tag = "to")]
pub enum TempoChange {
    Bpm { bpm: f64 },
    NoTempo,
    Detected,
}

/// A key set by hand: `{ "to": "key", "pc": 9, "mode": 1 }` (mode 0 major, 1 minor, 2 a single
/// note), `{ "to": "noKey" }`, or back to what Saga found with `{ "to": "detected" }`.
#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", tag = "to")]
pub enum KeyChange {
    Key { pc: u8, mode: u8 },
    NoKey,
    Detected,
}

/// What moving samples' files to the Trash would take with it, for the dialog that asks.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovalInfo {
    /// Files that would go. The other counts are of these.
    pub files: i64,
    pub bytes: i64,
    pub favorites: i64,
    pub in_collections: i64,
    /// Samples on drives that aren't connected. Their files stay where they are.
    pub offline: i64,
}

/// Which of some samples have a copy (exactly the same audio) that isn't one of them, for the dialogs that take samples away.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopiesLeft {
    /// How many of the samples have one.
    pub samples: i64,
    /// The folder all those copies are in; null when they're in several.
    pub place: Option<Place>,
}

/// Folders with some of the same sounds in them, for the Duplicates view. One folder alone has them more than once itself.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopySet {
    pub folders: Vec<CopyFolder>,
    pub sounds: Vec<CopiedSound>,
}

/// One of the folders of a `CopySet`, and what would help choose between them.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyFolder {
    pub source_id: i64,
    pub dir: String,
    /// All the samples in it, copies or not.
    pub files: i64,
    /// How many of the set's copies are in it. The next two are of these.
    pub copies: i64,
    pub favorites: i64,
    pub in_collections: i64,
    /// Whether its drive is connected.
    pub online: bool,
}

/// A sound that's in the library more than once.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopiedSound {
    /// The name of its first copy.
    pub name: String,
    /// The one that would stand for them first (see `COPY_ORDER` in db.rs).
    pub copies: Vec<CopyIn>,
}

/// A copy, and which folder of the set it's in.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyIn {
    pub id: i64,
    pub folder: usize,
}

/// The copy of a sound to keep, and the ones to take out of the library.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeepCopy {
    pub keep: i64,
    pub gone: Vec<i64>,
}

/// What came of keeping one copy of each sound. Undo needs it back.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeptCopies {
    /// The copies that left.
    pub gone: Vec<i64>,
    /// How many stayed because taking them away wouldn't have been safe.
    pub stayed: i64,
    /// What the kept ones took over from them.
    pub given: Vec<Given>,
}

/// What a kept copy took over from the ones that left: only what it didn't have itself.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Given {
    pub id: i64,
    pub favorite: bool,
    pub tags: Vec<String>,
    pub collections: Vec<i64>,
    pub tempo: Option<GivenTempo>,
    pub key: Option<GivenKey>,
    /// Drum sounds it plays in MIDI previews now.
    pub drums: Vec<GivenDrum>,
}

/// A drum sound picked by hand that was taken over, and the copy that played it before.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GivenDrum {
    pub role: DrumRole,
    pub from: i64,
}

/// A tempo set by hand that was taken over (0 for "no tempo"), and what the sample had before.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GivenTempo {
    pub set: f64,
    pub before: Option<f64>,
    pub before_source: i64,
}

/// A key set by hand that was taken over (-1 for "no key"), and what the sample had before.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GivenKey {
    pub pc: i64,
    pub mode: Option<i64>,
    pub before_pc: Option<i64>,
    pub before_mode: Option<i64>,
    pub before_source: i64,
}

/// A folder of the library: a library folder, and the folder inside it (`/`-separated, empty for the library folder itself).
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub source_id: i64,
    pub dir: String,
}

/// A library folder samples' files could move to.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveTarget {
    pub source_id: i64,
    pub name: String,
    /// The folders inside it, in a file manager's order, each one after the folder it's in.
    pub dirs: Vec<String>,
    /// Why none of the samples can move there; null when they can.
    pub unavailable: Option<String>,
}

/// What a move would do to one sample's file.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedMove {
    pub id: i64,
    /// Its name now, and the one it would get (without the extension).
    pub from: String,
    pub to: String,
    pub ext: String,
    /// Why it would stay where it is; null when it would move.
    pub problem: Option<String>,
    /// Its name is taken in the new folder, so it only moves with a number after it.
    pub taken: bool,
    /// It's in that folder already.
    pub here: bool,
}

/// Where a sample's file goes, and its name there (without the extension).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveRequest {
    pub id: i64,
    pub source_id: i64,
    pub dir: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveOutcome {
    pub id: i64,
    /// Where it was and what it was called, to undo with.
    pub source_id: i64,
    pub dir: String,
    pub name: String,
    /// Why it didn't move; null when it did.
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveResult {
    /// One per file, in the order they were asked for.
    pub outcomes: Vec<MoveOutcome>,
    /// The new folder, if it was made, so Undo can take it away again. Its name is the way the drive spells it.
    pub made_folder: Option<Place>,
}

/// What renaming needs to know about a sample's file.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDates {
    pub id: i64,
    /// Seconds since 1970; the modified time where the file system doesn't keep a created time.
    pub created: Option<i64>,
    pub modified: Option<i64>,
}

/// A new name (without the extension) for a sample's file.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameRequest {
    pub id: i64,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameOutcome {
    pub id: i64,
    /// The name before, to undo with.
    pub from: String,
    pub to: String,
    /// Why it wasn't renamed; null when it was.
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Filters {
    pub text: String,
    /// "loop", "oneshot" or "midi". None lists every sample but leaves MIDI files to their own tab.
    pub kind: Option<String>,
    pub categories: Vec<String>,
    pub bpm_min: Option<f64>,
    pub bpm_max: Option<f64>,
    /// Also match half and double the tempo range.
    pub half_double: bool,
    pub key: Option<KeyFilter>,
    pub dur_min: Option<f64>,
    pub dur_max: Option<f64>,
    pub formats: Vec<String>,
    /// 1 = mono, 2 = stereo.
    pub channels: Option<i64>,
    pub sample_rates: Vec<i64>,
    pub tags: Vec<String>,
    pub exclude_tags: Vec<String>,
    /// Files created at or after this time, in seconds since 1970.
    pub created_from: Option<i64>,
    /// Files created before this time (the end of the range, not included).
    pub created_to: Option<i64>,
    pub favorites: bool,
    pub collection_id: Option<i64>,
    pub source_id: Option<i64>,
    pub dir: Option<String>,
    /// "added" or "played".
    pub recent: Option<String>,
    /// Lists samples with exactly the same audio once.
    pub fold_copies: bool,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KeyFilter {
    pub pc: u8,
    /// 0 major, 1 minor.
    pub mode: u8,
    #[serde(default = "yes")]
    pub compatible: bool,
    #[serde(default = "yes")]
    pub include_unpitched: bool,
    #[serde(default = "yes")]
    pub root_in_scale: bool,
    /// A scale from the Lab, as semitones above `pc` (Dorian is `[0, 2, 3, 5, 7, 9, 10]`).
    /// "Compatible" then means keys that share the scale's notes, and one-shot roots are
    /// checked against the scale instead of the plain major or minor one.
    #[serde(default)]
    pub scale: Option<Vec<u8>>,
    /// Samples with no key pass when the notes in their stored pitch profile fit the scale
    /// (see `keys::scale_fit`). Moot while `include_unpitched` lets every one of them through.
    #[serde(default)]
    pub by_notes: bool,
}

/// What a sample's stored description says about its notes, for the Lab's key finder and tuning.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PitchProfile {
    /// Share of the pitched energy on each note, C first; all zero when nothing tonal was found.
    pub chroma: [f32; 12],
    /// 0 for an even spread over the twelve notes, 1 for a single note.
    pub tonality: f32,
    /// The fundamental of a clearly pitched sound, in Hz.
    pub hz: Option<f32>,
    /// 0–1: how clearly periodic the sound is.
    pub clarity: f32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryRequest {
    #[serde(default)]
    pub filters: Filters,
    #[serde(default)]
    pub sort: String,
    #[serde(default)]
    pub desc: bool,
    #[serde(default)]
    pub offset: i64,
    #[serde(default = "default_limit")]
    pub limit: i64,
    #[serde(default)]
    pub seed: i64,
}

fn default_limit() -> i64 {
    100
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryResult {
    pub total: i64,
    /// Matches left out because a copy of them is listed (with `Filters::fold_copies`).
    pub folded: i64,
    pub offset: i64,
    pub rows: Vec<SampleRow>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Facets {
    pub total: i64,
    pub loops: i64,
    pub oneshots: i64,
    pub midi: i64,
    pub categories: Vec<(String, i64)>,
    /// Counts per 2.5 BPM bin from `BPM_HIST_MIN`.
    pub bpm_hist: Vec<i64>,
    /// Counts per logarithmic duration bin between `DUR_HIST_MIN` and `DUR_HIST_MAX`.
    pub dur_hist: Vec<i64>,
    /// Counts per key, indexed `pc * 2 + mode`.
    pub keys: Vec<i64>,
    pub tags: Vec<(String, i64)>,
}

pub const BPM_HIST_MIN: f64 = 40.0;
pub const BPM_HIST_STEP: f64 = 2.5;
pub const BPM_HIST_BINS: usize = 72;
pub const DUR_HIST_MIN: f64 = 0.05;
pub const DUR_HIST_MAX: f64 = 120.0;
pub const DUR_HIST_BINS: usize = 48;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryStats {
    pub total: i64,
    pub favorites: i64,
    pub loops: i64,
    pub oneshots: i64,
    pub recently_added: i64,
    pub played: i64,
    /// MIDI files, which the other counts leave out.
    pub midi: i64,
    /// Samples whose audio is in the library already, in another file: every copy of a sound but one.
    pub copies: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub id: i64,
    pub name: String,
    pub color: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct IndexProgress {
    pub scanning: bool,
    /// Files discovered by the scan in progress.
    pub found: u64,
    /// Files analyzed in the current batch.
    pub done: u64,
    /// Files queued for analysis in the current batch.
    pub total: u64,
    pub watching: usize,
    /// Everything left in the batch was analyzed before and is being described again
    /// for Find similar and the sound map.
    pub refreshing: bool,
    /// Slow drives this scan spends a while waiting for.
    pub slow_drives: Vec<SlowDrive>,
}

/// A drive that holds up a scan (see `drives.rs`).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SlowDrive {
    /// Where the drive is, the same each time it's connected: `/Volumes/Backup`, `E:`, or `/` for the drive macOS runs from.
    pub path: String,
    /// None for the drive macOS runs from.
    pub name: Option<String>,
    /// The library folders on it.
    pub source_ids: Vec<i64>,
}

/// What pointing a library folder at another place did, or would do (see `relink.rs`).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NewLocation {
    /// False when some samples aren't in the new place, and leaving them behind wasn't agreed to. Nothing has changed then.
    pub changed: bool,
    /// The folder's samples that are in the new place.
    pub found: usize,
    /// The ones that aren't, which leave the library.
    pub missing: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimilarItem {
    pub row: SampleRow,
    /// 1 for an identical sound, 0 for a typical unrelated pair.
    pub score: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimilarResult {
    pub target: Option<SampleRow>,
    pub items: Vec<SimilarItem>,
    /// Samples with a sound description.
    pub described: i64,
    /// Samples still waiting to be described.
    pub pending: i64,
    /// Why there are no results, when it isn't simply that nothing is close.
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapLabel {
    pub group: u8,
    pub x: f32,
    pub y: f32,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapLayout {
    /// Identifies this arrangement; pass it back to `map_matches`.
    pub key: String,
    pub count: usize,
    /// Base64, 12 bytes per point: id (i32 LE), x and y (u16 LE, 0–65535), color group,
    /// brightness and level (u8 each), and a spare byte.
    pub points: String,
    pub labels: Vec<MapLabel>,
    pub described: i64,
    pub pending: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapMatches {
    /// Base64 bitset over the layout's points, or null when every point matches.
    pub bits: Option<String>,
    pub matched: usize,
}
