//! Keeps the index in sync with the library folders: scanning, parallel analysis,
//! batched writes and file watching.

use crate::analysis::{self, Analyzed};
use crate::chunks::read_chunk_meta;
use crate::copies;
use crate::db::{fts_text, natural_cmp, AnalysisOutcome, Db, PendingFile, ScannedFile};
use crate::decode::is_audio_path;
use crate::detect;
use crate::drives::{self, Drive, DriveId, Speed};
use crate::meta;
use crate::midi;
use crate::model::{IndexProgress, SlowDrive, SourceInfo};
use crossbeam_channel::{unbounded, RecvTimeoutError, Sender};
use notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{new_debouncer, DebounceEventResult, Debouncer};
use parking_lot::{Condvar, Mutex};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};
use walkdir::WalkDir;

/// Sends an event to the UI; a no-op in tests.
pub type Emit = Arc<dyn Fn(&str, serde_json::Value) + Send + Sync>;

enum ScanJob {
    Source(i64),
    Paths(i64, Vec<PathBuf>),
    /// Drops whatever is indexed under a source's excluded folders.
    Prune(i64),
}

#[derive(Default)]
struct Counters {
    scanning: AtomicUsize,
    found: AtomicU64,
    done: AtomicU64,
    total: AtomicU64,
    /// Queued files that were analyzed before, by an older version.
    refresh_left: AtomicU64,
    library_dirty: AtomicBool,
    /// Something the user is waiting for was stored: tell the UI on the next tick.
    library_now: AtomicBool,
    progress_dirty: AtomicBool,
}

pub struct Indexer {
    db: Arc<Db>,
    scan_tx: Sender<ScanJob>,
    /// Scan jobs sent but not finished (including queueing their files for analysis).
    jobs: Arc<AtomicUsize>,
    /// Ids waiting for analysis. The files themselves wait in `queued`.
    analyze_tx: Sender<i64>,
    /// The sample to analyze ahead of the queue (see `prioritize`).
    urgent: LatestSlot,
    queued: Mutex<HashMap<i64, Queued>>,
    counters: Counters,
    watchers: Mutex<HashMap<i64, Debouncer<RecommendedWatcher>>>,
    /// Held while Saga renames files itself; scans wait for it (see `hold_rescans`).
    renaming: Mutex<()>,
    /// How fast the connected drives are, for the ones that had a lot to read. None while one is being checked.
    drives: Mutex<HashMap<DriveId, Option<Speed>>>,
    /// The slow ones that hold up the scan under way.
    slow_drives: Mutex<Vec<SlowDrive>>,
}

/// A file waiting for analysis, until its result is stored.
struct Queued {
    /// Analyzed before, by an older version.
    refresh: bool,
    /// Taken by whoever analyzes it first (a worker, or `prioritize`), so it's analyzed once.
    job: Option<PendingFile>,
}

/// One waiting id, where a newer one replaces it. Browsing fast through a list analyzes the row
/// you stop on, not every row you passed.
#[derive(Default)]
struct LatestSlot {
    id: Mutex<Option<i64>>,
    ready: Condvar,
}

impl LatestSlot {
    fn put(&self, id: i64) {
        *self.id.lock() = Some(id);
        self.ready.notify_one();
    }

    /// Waits for an id and takes it.
    fn take(&self) -> i64 {
        let mut slot = self.id.lock();
        loop {
            if let Some(id) = slot.take() {
                return id;
            }
            self.ready.wait(&mut slot);
        }
    }
}

/// Sets the calling thread's macOS quality of service class.
#[cfg(target_os = "macos")]
fn set_thread_qos(qos_class: u32) {
    extern "C" {
        fn pthread_set_qos_class_self_np(qos_class: u32, relative_priority: i32) -> i32;
    }
    // SAFETY: only changes the scheduling class of the calling thread.
    unsafe {
        pthread_set_qos_class_self_np(qos_class, 0);
    }
}

/// Background work should never compete with the DAW for CPU: on macOS, run it at
/// "utility" quality of service so the scheduler favors efficiency cores and real-time threads.
pub(crate) fn lower_thread_priority() {
    #[cfg(target_os = "macos")]
    set_thread_qos(0x11); // QOS_CLASS_UTILITY
}

/// Says out loud that a background thread runs at the usual priority. Only `drives::measure` needs to, and it says why.
pub(crate) fn normal_thread_priority() {
    #[cfg(target_os = "macos")]
    set_thread_qos(0x15); // QOS_CLASS_DEFAULT
}

/// Analysis someone is waiting for (the sample they just played): on macOS, "user initiated"
/// quality of service, which Apple gives to work a user waits on. It's above the background
/// workers and the default class, but only one thread runs at it, and the DAW's real-time audio
/// threads still come first.
fn waited_on_thread_priority() {
    #[cfg(target_os = "macos")]
    set_thread_qos(0x19); // QOS_CLASS_USER_INITIATED
}

const WRITE_BATCH: usize = 64;
const SCAN_BATCH: usize = 500;
/// How often to see whether the library changed, and look for samples with the same audio if it did.
const COPIES_EVERY: Duration = Duration::from_secs(2);

/// Hidden files and folders, archive leftovers and app bundles are never part of a library.
pub fn skip_name(name: &str, is_dir: bool) -> bool {
    name.starts_with('.') || name == "__MACOSX" || (is_dir && name.ends_with(".app"))
}

/// The setting that holds folder names left out of every library folder, as a JSON list.
pub const EXCLUDED_NAMES_SETTING: &str = "excluded_folder_names";

/// True when a folder's name matches one of the names left out everywhere: case doesn't matter,
/// and `*` stands for any run of characters ("Vocal*" matches "Vocals" and "Vocal Stems").
pub fn name_excluded(name: &str, names: &[String]) -> bool {
    let name = name.to_lowercase();
    names.iter().any(|p| glob(&p.to_lowercase(), &name))
}

fn glob(pattern: &str, s: &str) -> bool {
    let mut parts = pattern.split('*');
    let first = parts.next().unwrap_or_default();
    let Some(mut rest) = s.strip_prefix(first) else { return false };
    let parts: Vec<&str> = parts.collect();
    let Some((last, middle)) = parts.split_last() else { return rest.is_empty() };
    for part in middle {
        match rest.find(part) {
            Some(i) => rest = &rest[i + part.len()..],
            None => return false,
        }
    }
    rest.len() >= last.len() && rest.ends_with(last)
}

/// True when any folder along `rel` (relative, `/`-separated, all folders) is left out by name.
fn dirs_excluded(rel: &str, names: &[String]) -> bool {
    !names.is_empty() && rel.split('/').any(|seg| !seg.is_empty() && name_excluded(seg, names))
}

/// Cleans up names typed in Settings: trimmed, no paths, no repeats (ignoring case).
pub fn clean_names(names: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for n in names {
        let n = n.trim();
        if n.is_empty() || n.contains(['/', '\\']) || n.chars().all(|c| c == '*') || out.iter().any(|o| o.eq_ignore_ascii_case(n)) {
            continue;
        }
        out.push(n.to_string());
    }
    out
}

fn skip_entry(e: &walkdir::DirEntry, root: &Path, excluded: &[String], names: &[String]) -> bool {
    if e.depth() == 0 {
        return false;
    }
    let is_dir = e.file_type().is_dir();
    let name = e.file_name().to_string_lossy();
    skip_name(&name, is_dir)
        || (is_dir && name_excluded(&name, names))
        || (is_dir && !excluded.is_empty() && rel_path(root, e.path()).is_some_and(|rel| is_excluded(&rel, excluded)))
}

/// `path` relative to `root`, `/`-separated; None when it isn't inside it.
pub(crate) fn rel_path(root: &Path, path: &Path) -> Option<String> {
    path.strip_prefix(root).ok().map(|p| p.components().map(|c| c.as_os_str().to_string_lossy().to_string()).collect::<Vec<_>>().join("/"))
}

/// True for an excluded folder and for anything inside one.
fn is_excluded(rel: &str, excluded: &[String]) -> bool {
    excluded.iter().any(|e| rel.strip_prefix(e.as_str()).is_some_and(|rest| rest.is_empty() || rest.starts_with('/')))
}

/// A folder relative to its source, as stored: `/`-separated, without leading or trailing slashes.
fn clean_dir(dir: &str) -> Result<String, String> {
    let segs: Vec<&str> = dir.split('/').filter(|s| !s.is_empty()).collect();
    if segs.is_empty() || segs.iter().any(|s| *s == "." || *s == "..") {
        return Err("Choose a folder inside a library folder".into());
    }
    Ok(segs.join("/"))
}

/// The folders inside a library folder that a scan reads, relative to it, in the order a file manager lists them.
pub(crate) fn readable_dirs(root: &Path, excluded: &[String], names: &[String]) -> Vec<String> {
    WalkDir::new(root)
        .follow_links(true)
        .sort_by(|a, b| natural_cmp(&a.file_name().to_string_lossy(), &b.file_name().to_string_lossy()))
        .into_iter()
        .filter_entry(|e| !skip_entry(e, root, excluded, names))
        .flatten()
        .filter(|e| e.depth() > 0 && e.file_type().is_dir())
        .filter_map(|e| rel_path(root, e.path()))
        .collect()
}

/// A folder inside a library folder ("" for the library folder itself) as stored, or why files can't go there: a scan
/// has to read it, or the samples in it would leave the library.
pub(crate) fn readable_dir(dir: &str, excluded: &[String], names: &[String]) -> Result<String, String> {
    if dir.is_empty() {
        return Ok(String::new());
    }
    let dir = clean_dir(dir)?;
    // One plain folder name each: on Windows, `\` and drive letters would lead out of the library folder.
    let plain = |seg: &str| matches!(Path::new(seg).components().collect::<Vec<_>>()[..], [std::path::Component::Normal(n)] if n == seg);
    if !dir.split('/').all(plain) {
        return Err("Choose a folder inside a library folder".into());
    }
    if dir.split('/').any(|seg| skip_name(seg, true)) || is_excluded(&dir, excluded) || dirs_excluded(&dir, names) {
        return Err("Saga leaves that folder out of the library, so the samples would go missing from it".into());
    }
    Ok(dir)
}

/// The files a scan of `root` finds, each with its details. What can't be read is passed over.
pub(crate) fn library_files<'a>(root: &'a Path, excluded: &'a [String], names: &'a [String]) -> impl Iterator<Item = (PathBuf, std::fs::Metadata)> + 'a {
    WalkDir::new(root)
        .follow_links(true)
        .into_iter()
        .filter_entry(move |e| !skip_entry(e, root, excluded, names))
        .flatten()
        .filter(|e| e.file_type().is_file() && is_library_path(e.path()))
        .filter_map(|e| Some((e.path().to_path_buf(), e.metadata().ok()?)))
}

/// When the file was created, or last changed where the drive doesn't keep a created time.
/// Matches what `file_dates` reports for the rename dialog.
fn created_secs(m: &std::fs::Metadata) -> i64 {
    m.created().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64).unwrap_or_else(|| mtime_secs(m))
}

pub(crate) fn mtime_secs(m: &std::fs::Metadata) -> i64 {
    m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64).unwrap_or(0)
}

pub(crate) fn rel_dir(root: &Path, file: &Path) -> String {
    file.parent().and_then(|p| rel_path(root, p)).unwrap_or_default()
}

fn send_job(tx: &Sender<ScanJob>, jobs: &AtomicUsize, job: ScanJob) {
    jobs.fetch_add(1, Ordering::Relaxed);
    if tx.send(job).is_err() {
        jobs.fetch_sub(1, Ordering::Relaxed);
    }
}

fn analyze_one(job: &PendingFile) -> AnalysisOutcome {
    let path = Path::new(&job.path);
    let dirs: Vec<&str> = job.dir.split('/').filter(|s| !s.is_empty()).collect();
    let name = meta::parse_name(&job.name, &dirs);
    let result = if midi::is_midi_path(path) {
        midi::analyze(path, &name).map(|(info, resolved)| (Analyzed::Midi(info), resolved))
    } else {
        analysis::analyze(path).map(|info| {
            let chunk = read_chunk_meta(path);
            let mut resolved = meta::resolve(&name, &chunk, Some(info.duration));
            if let Some(sound) = &info.sound {
                detect::apply(&mut resolved, &name, sound, info.duration);
            }
            (Analyzed::Audio(Box::new(info)), resolved)
        })
    };
    let result = result.map(|(info, resolved)| {
        let text = fts_text(&job.source_name, &job.dir, &job.name, &job.ext, &resolved);
        (info, resolved, text)
    });
    AnalysisOutcome { id: job.id, path: job.path.clone(), result }
}

/// Files the library indexes: audio, and MIDI files.
fn is_library_path(p: &Path) -> bool {
    is_audio_path(p) || midi::is_midi_path(p)
}

impl Indexer {
    pub fn start(db: Arc<Db>, emit: Emit) -> Arc<Indexer> {
        let (scan_tx, scan_rx) = unbounded::<ScanJob>();
        let (analyze_tx, analyze_rx) = unbounded::<i64>();
        // Finished analyses on their way to the writer, and whether someone is waiting for each.
        let (result_tx, result_rx) = unbounded::<(AnalysisOutcome, bool)>();
        let indexer = Arc::new(Indexer {
            db,
            scan_tx,
            jobs: Arc::new(AtomicUsize::new(0)),
            analyze_tx,
            urgent: LatestSlot::default(),
            queued: Mutex::new(HashMap::new()),
            counters: Counters::default(),
            watchers: Mutex::new(HashMap::new()),
            renaming: Mutex::new(()),
            drives: Mutex::new(HashMap::new()),
            slow_drives: Mutex::new(Vec::new()),
        });

        let me = indexer.clone();
        std::thread::Builder::new()
            .name("saga-scan".into())
            .spawn(move || {
                lower_thread_priority();
                for job in scan_rx {
                    let held = me.renaming.lock();
                    let source = match job {
                        ScanJob::Source(id) => {
                            me.scan_source(id);
                            id
                        }
                        ScanJob::Paths(id, paths) => {
                            me.scan_paths(id, paths);
                            id
                        }
                        ScanJob::Prune(id) => {
                            me.prune(id);
                            id
                        }
                    };
                    drop(held);
                    let waiting = me.enqueue_pending(Some(source));
                    if waiting >= drives::FEWEST_WAITING {
                        me.check_drive(source);
                    }
                    me.jobs.fetch_sub(1, Ordering::Relaxed);
                }
            })
            .expect("spawn scan thread");

        // Half the cores at most: indexing a big library shouldn't make the DAW stutter.
        let workers = std::thread::available_parallelism().map(|n| n.get() / 2).unwrap_or(2).clamp(1, 6);
        for i in 0..workers {
            let rx = analyze_rx.clone();
            let tx = result_tx.clone();
            let me = indexer.clone();
            std::thread::Builder::new()
                .name(format!("saga-analyze-{i}"))
                .spawn(move || {
                    lower_thread_priority();
                    for id in rx {
                        // Already analyzed ahead of the queue (see `prioritize`).
                        let Some(job) = me.take_job(id) else { continue };
                        if tx.send((me.analyze_claimed(job), false)).is_err() {
                            break;
                        }
                    }
                })
                .expect("spawn analysis worker");
        }

        // One thread for samples someone is waiting for, so playing through a list never runs
        // more than one of these analyses at a time.
        let me = indexer.clone();
        let tx = result_tx.clone();
        std::thread::Builder::new()
            .name("saga-analyze-now".into())
            .spawn(move || {
                waited_on_thread_priority();
                loop {
                    let id = me.urgent.take();
                    let Some(job) = me.take_job(id) else { continue };
                    if tx.send((me.analyze_claimed(job), true)).is_err() {
                        break;
                    }
                }
            })
            .expect("spawn priority analysis thread");

        let me = indexer.clone();
        std::thread::Builder::new()
            .name("saga-write".into())
            .spawn(move || {
                let mut batch: Vec<AnalysisOutcome> = Vec::new();
                let mut waited_on = false;
                loop {
                    match result_rx.recv_timeout(Duration::from_millis(300)) {
                        Ok((o, urgent)) => {
                            batch.push(o);
                            waited_on |= urgent;
                            // Someone is waiting for this one: store it now, not with a full batch.
                            if !urgent && batch.len() < WRITE_BATCH {
                                continue;
                            }
                        }
                        Err(RecvTimeoutError::Timeout) => {}
                        Err(RecvTimeoutError::Disconnected) => break,
                    }
                    if batch.is_empty() {
                        continue;
                    }
                    let moved = me.db.apply_analysis(&batch).unwrap_or_else(|e| {
                        eprintln!("saga: failed to store analysis: {e}");
                        Vec::new()
                    });
                    let mut q = me.queued.lock();
                    for o in &batch {
                        if q.remove(&o.id).is_some_and(|e| e.refresh) {
                            me.counters.refresh_left.fetch_sub(1, Ordering::Relaxed);
                        }
                    }
                    drop(q);
                    // Moved while they were read: analyzed again where they are now.
                    if !moved.is_empty() {
                        me.queue(moved.iter().filter_map(|&id| me.db.pending_file(id).ok().flatten()).collect());
                    }
                    me.counters.done.fetch_add(batch.len() as u64, Ordering::Relaxed);
                    me.counters.library_dirty.store(true, Ordering::Relaxed);
                    if std::mem::take(&mut waited_on) {
                        me.counters.library_now.store(true, Ordering::Relaxed);
                    }
                    me.counters.progress_dirty.store(true, Ordering::Relaxed);
                    batch.clear();
                }
            })
            .expect("spawn writer thread");

        let me = indexer.clone();
        std::thread::Builder::new()
            .name("saga-copies".into())
            .spawn(move || {
                lower_thread_priority();
                let mut unreadable = HashSet::new();
                let mut searched = None;
                loop {
                    std::thread::sleep(COPIES_EVERY);
                    // One file at a time, and only once everything is scanned and listened to.
                    let now = me.db.changes();
                    if searched == Some(now) || !me.is_idle() {
                        continue;
                    }
                    match copies::search(&me.db, &mut unreadable, || me.is_idle()) {
                        Ok(search) => {
                            if search.found {
                                me.counters.library_dirty.store(true, Ordering::Relaxed);
                            }
                            if search.finished {
                                searched = Some(now);
                            }
                        }
                        Err(e) => {
                            eprintln!("saga: couldn't look for copies: {e}");
                            searched = Some(now);
                        }
                    }
                }
            })
            .expect("spawn copies thread");

        let me = indexer.clone();
        std::thread::Builder::new()
            .name("saga-ticker".into())
            .spawn(move || {
                let mut tick: u64 = 0;
                loop {
                    std::thread::sleep(Duration::from_millis(250));
                    tick += 1;
                    me.reset_if_idle();
                    if tick.is_multiple_of(8) {
                        me.drop_finished_drives();
                    }
                    if me.counters.progress_dirty.swap(false, Ordering::Relaxed) {
                        emit("index-progress", serde_json::to_value(me.progress()).unwrap_or_default());
                    }
                    // About once a second, or on the next tick when someone is waiting.
                    let now = me.counters.library_now.swap(false, Ordering::Relaxed);
                    if (now || tick.is_multiple_of(4)) && me.counters.library_dirty.swap(false, Ordering::Relaxed) {
                        emit("library-changed", serde_json::Value::Null);
                    }
                    if tick.is_multiple_of(80) {
                        me.check_sources();
                    }
                }
            })
            .expect("spawn ticker thread");

        indexer
    }

    pub fn progress(&self) -> IndexProgress {
        let c = &self.counters;
        let (done, total) = (c.done.load(Ordering::Relaxed), c.total.load(Ordering::Relaxed));
        let refresh_left = c.refresh_left.load(Ordering::Relaxed);
        IndexProgress {
            scanning: c.scanning.load(Ordering::Relaxed) > 0,
            found: c.found.load(Ordering::Relaxed),
            done,
            total,
            watching: self.watchers.lock().len(),
            refreshing: refresh_left > 0 && refresh_left >= total.saturating_sub(done),
            slow_drives: self.slow_drives.lock().clone(),
        }
    }

    /// True once nothing is waiting to be scanned or analyzed.
    pub fn is_idle(&self) -> bool {
        self.jobs.load(Ordering::Relaxed) == 0 && self.counters.scanning.load(Ordering::Relaxed) == 0 && self.queued.lock().is_empty()
    }

    fn send(&self, job: ScanJob) {
        send_job(&self.scan_tx, &self.jobs, job);
    }

    fn reset_if_idle(&self) {
        let c = &self.counters;
        if c.total.load(Ordering::Relaxed) > 0 && self.is_idle() {
            c.total.store(0, Ordering::Relaxed);
            c.done.store(0, Ordering::Relaxed);
            c.found.store(0, Ordering::Relaxed);
            self.slow_drives.lock().clear();
            c.progress_dirty.store(true, Ordering::Relaxed);
        }
    }

    /// Adds a library folder, leaving out the `excluded` subfolders (relative to it).
    pub fn add_source(&self, path: &str, excluded: &[String]) -> Result<i64, String> {
        let p = Path::new(path);
        if !p.is_dir() {
            return Err(format!("{path} is not a folder"));
        }
        let id = self.db.add_source(path).map_err(|e| e.to_string())?;
        for dir in excluded {
            let Ok(dir) = clean_dir(dir) else { continue };
            self.db.set_excluded(id, &dir, true).map_err(|e| e.to_string())?;
            self.db.delete_dir(id, &dir).map_err(|e| e.to_string())?;
        }
        self.send(ScanJob::Source(id));
        Ok(id)
    }

    /// Leaves a subfolder out of the library: its samples go (with their favorites, tags and
    /// places in collections), and scans and the watcher pass over it from now on.
    pub fn exclude_dir(&self, source_id: i64, dir: &str) -> Result<(), String> {
        let dir = clean_dir(dir)?;
        let src = self.db.source(source_id).map_err(|e| e.to_string())?.ok_or("That folder is no longer in the library")?;
        if is_excluded(&dir, &src.excluded) {
            return Ok(());
        }
        self.db.set_excluded(source_id, &dir, true).map_err(|e| e.to_string())?;
        self.db.delete_dir(source_id, &dir).map_err(|e| e.to_string())?;
        // A scan that's already walking the folder may still add files from it; clear those once it's done.
        self.send(ScanJob::Prune(source_id));
        self.counters.library_dirty.store(true, Ordering::Relaxed);
        self.counters.progress_dirty.store(true, Ordering::Relaxed);
        Ok(())
    }

    /// Lets an excluded subfolder back in and indexes it.
    pub fn include_dir(&self, source_id: i64, dir: &str) -> Result<(), String> {
        let dir = clean_dir(dir)?;
        let src = self.db.source(source_id).map_err(|e| e.to_string())?.ok_or("That folder is no longer in the library")?;
        self.db.set_excluded(source_id, &dir, false).map_err(|e| e.to_string())?;
        // Segment by segment, so the paths match the ones a full scan stores on every platform.
        let start = dir.split('/').fold(PathBuf::from(&src.path), |p, seg| p.join(seg));
        self.send(ScanJob::Paths(source_id, vec![start]));
        Ok(())
    }

    /// Folder names left out of every library folder.
    pub fn excluded_names(&self) -> Vec<String> {
        self.db.get_setting(EXCLUDED_NAMES_SETTING).and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
    }

    /// Leaves folders with these names out of every library folder. Samples in folders that now
    /// match go; folders that no longer match are scanned again. Returns the names as stored.
    pub fn set_excluded_names(&self, names: &[String]) -> Result<Vec<String>, String> {
        let names = clean_names(names);
        let before = self.excluded_names();
        let value = serde_json::to_string(&names).map_err(|e| e.to_string())?;
        self.db.set_setting(EXCLUDED_NAMES_SETTING, (!names.is_empty()).then_some(value.as_str())).map_err(|e| e.to_string())?;
        let has = |list: &[String], n: &String| list.iter().any(|x| x.eq_ignore_ascii_case(n));
        let added = names.iter().any(|n| !has(&before, n));
        let removed = before.iter().any(|n| !has(&names, n));
        // A rescan also drops what it no longer walks into, so it covers newly matching folders too.
        for s in self.db.sources().map_err(|e| e.to_string())?.iter().filter(|s| s.online) {
            if removed {
                self.send(ScanJob::Source(s.id));
            } else if added {
                self.send(ScanJob::Prune(s.id));
            }
        }
        self.counters.library_dirty.store(true, Ordering::Relaxed);
        Ok(names)
    }

    pub fn remove_source(&self, id: i64) -> Result<(), String> {
        self.watchers.lock().remove(&id);
        self.db.remove_source(id).map_err(|e| e.to_string())?;
        self.left_drive(id);
        self.counters.library_dirty.store(true, Ordering::Relaxed);
        self.counters.progress_dirty.store(true, Ordering::Relaxed);
        Ok(())
    }

    pub fn rescan(&self, id: i64) {
        self.send(ScanJob::Source(id));
    }

    /// Catches up with changes made while the app was closed.
    pub fn resume_all(&self) {
        if let Ok(sources) = self.db.sources() {
            for s in sources {
                self.send(ScanJob::Source(s.id));
            }
        }
    }

    fn check_sources(&self) {
        let Ok(sources) = self.db.sources() else { return };
        for s in sources {
            let exists = Path::new(&s.path).is_dir();
            if s.online && !exists {
                self.disconnect(s.id);
            } else if !s.online && exists {
                self.send(ScanJob::Source(s.id));
            }
        }
    }

    /// A library folder that isn't there: its drive was unplugged, or the whole folder was moved. The samples stay with their
    /// favorites and tags, and are just marked unavailable.
    fn disconnect(&self, id: i64) {
        let _ = self.db.set_source_online(id, false);
        self.watchers.lock().remove(&id);
        self.left_drive(id);
        // Another drive can get the same number once this one is gone, so all of them are checked again when it matters.
        self.drives.lock().clear();
        self.counters.library_dirty.store(true, Ordering::Relaxed);
    }

    /// The library folder isn't on the drive it was on any more, so it isn't held up by that one.
    fn left_drive(&self, id: i64) {
        self.slow_drives.lock().retain_mut(|d| {
            d.source_ids.retain(|s| *s != id);
            !d.source_ids.is_empty()
        });
        self.counters.progress_dirty.store(true, Ordering::Relaxed);
    }

    /// Takes the slow drives off show that nothing is waiting on any more, while the scan goes on with another one.
    fn drop_finished_drives(&self) {
        let mut on_show = self.slow_drives.lock();
        let before = on_show.len();
        on_show.retain(|d| d.source_ids.iter().any(|&id| self.db.has_pending(id).unwrap_or(true)));
        if on_show.len() != before {
            self.counters.progress_dirty.store(true, Ordering::Relaxed);
        }
    }

    /// The library folder's path has changed (see `relink`): scans and watches the new place instead of the old one.
    pub fn source_moved(&self, id: i64) {
        self.watchers.lock().remove(&id);
        self.left_drive(id);
        self.counters.library_dirty.store(true, Ordering::Relaxed);
        self.send(ScanJob::Source(id));
    }

    /// Finds out whether a library folder with a lot of files waiting is on a slow drive, to say so while it's being scanned.
    /// Returns at once: a drive that hasn't been checked yet is read on a thread of its own.
    fn check_drive(self: &Arc<Self>, source_id: i64) {
        // Not for Saga's own hidden folder of takes, which `source` leaves out.
        let Ok(Some(src)) = self.db.source(source_id) else { return };
        let Some(drive) = drives::drive_at(Path::new(&src.path)) else { return };
        let known = self.drives.lock().get(&drive.id).copied();
        match known {
            Some(Some(speed)) => self.note_speed(&drive, speed),
            // Being checked for another folder on it; what's waiting here is counted once that's done.
            Some(None) => {}
            None => {
                self.drives.lock().insert(drive.id.clone(), None);
                let me = self.clone();
                let spawned = std::thread::Builder::new().name("saga-drive-check".into()).spawn(move || {
                    let files: Vec<String> = me.db.pending(Some(source_id)).unwrap_or_default().into_iter().map(|p| p.path).collect();
                    match drives::measure(&files) {
                        Some(speed) => {
                            me.drives.lock().insert(drive.id.clone(), Some(speed));
                            me.note_speed(&drive, speed);
                        }
                        // Nothing to go by this time.
                        None => {
                            me.drives.lock().remove(&drive.id);
                        }
                    }
                });
                if let Err(e) = spawned {
                    eprintln!("saga: couldn't check a drive's speed: {e}");
                }
            }
        }
    }

    /// Adds a drive to the slow ones on show, when everything waiting on it will keep the scan busy for a while.
    fn note_speed(&self, drive: &Drive, speed: Speed) {
        if !speed.slow {
            return;
        }
        let sources = self.db.sources().unwrap_or_default();
        let on_it = |s: &&SourceInfo| s.online && drives::drive_of(Path::new(&s.path)).as_ref() == Some(&drive.id);
        let source_ids: Vec<i64> = sources.iter().filter(on_it).map(|s| s.id).collect();
        let waiting: usize = source_ids.iter().map(|&id| self.db.pending(Some(id)).map_or(0, |p| p.len())).sum();
        if !speed.holds_up(waiting) {
            return;
        }
        let slow = SlowDrive { path: drive.path.clone(), name: drive.name.clone(), source_ids };
        let mut on_show = self.slow_drives.lock();
        on_show.retain(|d| d.path != slow.path);
        on_show.push(slow);
        drop(on_show);
        self.counters.progress_dirty.store(true, Ordering::Relaxed);
    }

    fn scan_source(&self, id: i64) {
        let Ok(Some(src)) = self.db.source(id) else { return };
        let root = PathBuf::from(&src.path);
        if !root.is_dir() {
            self.disconnect(id);
            return;
        }
        if !src.online {
            let _ = self.db.set_source_online(id, true);
        }
        self.scan_tree(&src, &root, &root, "");
        self.watch(id, &root);
    }

    fn prune(&self, id: i64) {
        let Ok(Some(src)) = self.db.source(id) else { return };
        let mut gone: Vec<String> = src.excluded.clone();
        // Folders left out by name, wherever they are: the shallowest one covers the rest.
        let names = self.excluded_names();
        if !names.is_empty() {
            for dir in self.db.source_dirs(id).unwrap_or_default() {
                let segs: Vec<&str> = dir.split('/').collect();
                if let Some(i) = segs.iter().position(|seg| name_excluded(seg, &names)) {
                    gone.push(segs[..=i].join("/"));
                }
            }
        }
        gone.sort();
        gone.dedup();
        for dir in &gone {
            if self.db.delete_dir(id, dir).is_ok_and(|n| n > 0) {
                self.counters.library_dirty.store(true, Ordering::Relaxed);
            }
        }
    }

    fn scan_paths(&self, id: i64, mut paths: Vec<PathBuf>) {
        let Ok(Some(src)) = self.db.source(id) else { return };
        let root = PathBuf::from(&src.path);
        // The whole folder is gone, not just what's in it. Taking its samples out here would lose their favorites and tags, when
        // the drive may come back or the user may be about to say where the folder is now.
        if !root.is_dir() {
            self.disconnect(id);
            return;
        }
        paths.sort();
        paths.dedup();
        // A changed folder covers everything inside it.
        let mut roots: Vec<PathBuf> = Vec::new();
        for p in paths {
            if !roots.iter().any(|r| p.starts_with(r)) {
                roots.push(p);
            }
        }
        let names = self.excluded_names();
        for p in roots {
            let Some(rel) = rel_path(&root, &p) else { continue };
            // Only the folders along the path count for names; a file can be called anything.
            // (A deleted file still has its audio or MIDI extension, so its name doesn't keep its row from going.)
            let dirs = if p.is_file() || is_library_path(&p) { rel.rsplit_once('/').map(|(d, _)| d).unwrap_or("") } else { rel.as_str() };
            if rel.split('/').any(|seg| seg.starts_with('.')) || is_excluded(&rel, &src.excluded) || dirs_excluded(dirs, &names) {
                continue;
            }
            if p.exists() {
                if p.is_dir() || is_library_path(&p) {
                    self.scan_tree(&src, &root, &p, &rel);
                }
            } else if let Ok(n) = self.db.delete_under(id, &p.to_string_lossy(), &rel) {
                if n > 0 {
                    self.counters.library_dirty.store(true, Ordering::Relaxed);
                }
            }
        }
    }

    /// Syncs everything under `start` (a folder or a single file) with the index. `rel` is `start`
    /// relative to `root`, empty for the root itself.
    fn scan_tree(&self, src: &SourceInfo, root: &Path, start: &Path, rel: &str) {
        let (source_id, source_name) = (src.id, src.name.as_str());
        let c = &self.counters;
        c.scanning.fetch_add(1, Ordering::Relaxed);
        c.progress_dirty.store(true, Ordering::Relaxed);
        let start_path = start.to_string_lossy();
        let under = (!rel.is_empty()).then(|| (start_path.as_ref(), rel));
        let mut existing = self.db.files_under(source_id, under).unwrap_or_default();
        let mut batch: Vec<ScannedFile> = Vec::new();
        let mut undated: Vec<(i64, i64)> = Vec::new();
        let flush = |batch: &mut Vec<ScannedFile>| {
            if batch.is_empty() {
                return;
            }
            if let Err(e) = self.db.upsert_files(source_id, source_name, batch) {
                eprintln!("saga: failed to index files: {e}");
            }
            batch.clear();
            c.library_dirty.store(true, Ordering::Relaxed);
            c.progress_dirty.store(true, Ordering::Relaxed);
        };

        let names = self.excluded_names();
        for entry in WalkDir::new(start).follow_links(true).into_iter().filter_entry(|e| !skip_entry(e, root, &src.excluded, &names)) {
            let Ok(entry) = entry else { continue };
            if !entry.file_type().is_file() || !is_library_path(entry.path()) {
                continue;
            }
            let Ok(md) = entry.metadata() else { continue };
            let path = entry.path().to_string_lossy().to_string();
            let (size, mtime) = (md.len() as i64, mtime_secs(&md));
            let existing_id = match existing.remove(&path) {
                Some((id, s, m, dated)) if s == size && m == mtime => {
                    // Unchanged, but indexed before Saga kept created times.
                    if !dated {
                        undated.push((id, created_secs(&md)));
                    }
                    continue;
                }
                Some((id, ..)) => Some(id),
                None => None,
            };
            let file = entry.path();
            batch.push(ScannedFile {
                dir: rel_dir(root, file),
                name: file.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default(),
                ext: file.extension().map(|s| s.to_string_lossy().to_ascii_lowercase()).unwrap_or_default(),
                path,
                size,
                mtime,
                created: Some(created_secs(&md)),
                existing: existing_id,
            });
            c.found.fetch_add(1, Ordering::Relaxed);
            if batch.len() >= SCAN_BATCH {
                flush(&mut batch);
            }
        }
        flush(&mut batch);
        if !undated.is_empty() {
            match self.db.set_created(&undated) {
                Ok(()) => c.library_dirty.store(true, Ordering::Relaxed),
                Err(e) => eprintln!("saga: failed to store created times: {e}"),
            }
        }

        let gone: Vec<i64> = existing.values().map(|v| v.0).collect();
        if !gone.is_empty() {
            let _ = self.db.delete_ids(&gone);
            c.library_dirty.store(true, Ordering::Relaxed);
        }
        c.scanning.fetch_sub(1, Ordering::Relaxed);
        c.progress_dirty.store(true, Ordering::Relaxed);
    }

    /// Queues whatever is waiting for analysis, such as samples whose tempo or key went back to
    /// what Saga finds.
    pub fn queue_pending(&self) {
        self.enqueue_pending(None);
    }

    /// Returns how many files are waiting, queued just now or before.
    fn enqueue_pending(&self, source_id: Option<i64>) -> usize {
        let pending = self.db.pending(source_id).unwrap_or_default();
        let waiting = pending.len();
        self.queue(pending);
        waiting
    }

    /// Hands files to the analysis workers, skipping any that are queued already.
    fn queue(&self, pending: Vec<PendingFile>) {
        let mut q = self.queued.lock();
        for p in pending {
            if let std::collections::hash_map::Entry::Vacant(e) = q.entry(p.id) {
                let id = p.id;
                self.counters.total.fetch_add(1, Ordering::Relaxed);
                if p.refresh {
                    self.counters.refresh_left.fetch_add(1, Ordering::Relaxed);
                }
                e.insert(Queued { refresh: p.refresh, job: Some(p) });
                let _ = self.analyze_tx.send(id);
            }
        }
        self.counters.progress_dirty.store(true, Ordering::Relaxed);
    }

    /// Claims a queued file for analysis. None when it isn't queued, or someone already took it.
    fn take_job(&self, id: i64) -> Option<PendingFile> {
        self.queued.lock().get_mut(&id).and_then(|q| q.job.take())
    }

    /// Analyzes a claimed file where it is now, not where it was when it was queued: a take saved
    /// into Recordings or a renamed sample has moved, and reading the old path would fail for good.
    fn analyze_claimed(&self, job: PendingFile) -> AnalysisOutcome {
        match self.db.pending_file(job.id) {
            Ok(Some(now)) => analyze_one(&now),
            // Queued, then removed or excluded: there's nothing left to describe.
            _ => AnalysisOutcome { id: job.id, path: job.path, result: Err("No longer in the library".into()) },
        }
    }

    /// Indexes one new file of a source right away, without waiting for scans already queued, and
    /// has it analyzed ahead of the queue: a take someone just recorded. Returns its id.
    pub fn add_file_now(&self, source_id: i64, source_name: &str, root: &Path, file: &Path) -> Result<i64, String> {
        let md = std::fs::metadata(file).map_err(|e| e.to_string())?;
        let path = file.to_string_lossy().to_string();
        let existing = self.db.id_for_path(&path).map_err(|e| e.to_string())?;
        let scanned = ScannedFile {
            dir: rel_dir(root, file),
            name: file.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default(),
            ext: file.extension().map(|s| s.to_string_lossy().to_ascii_lowercase()).unwrap_or_default(),
            path: path.clone(),
            size: md.len() as i64,
            mtime: mtime_secs(&md),
            created: Some(created_secs(&md)),
            existing,
        };
        self.db.upsert_files(source_id, source_name, std::slice::from_ref(&scanned)).map_err(|e| e.to_string())?;
        let id = self.db.id_for_path(&path).map_err(|e| e.to_string())?.ok_or("The take wasn't stored")?;
        self.enqueue_pending(Some(source_id));
        self.prioritize(id);
        self.counters.library_now.store(true, Ordering::Relaxed);
        self.counters.library_dirty.store(true, Ordering::Relaxed);
        Ok(id)
    }

    /// Has a queued sample analyzed next, ahead of everything else waiting, because someone is
    /// listening to it. Returns at once. One sample at a time: a newer call replaces one that
    /// hasn't started yet, which then waits in the queue as before. Samples that aren't waiting
    /// are skipped.
    pub fn prioritize(&self, id: i64) {
        self.urgent.put(id);
    }

    /// Holds back scans while Saga renames files itself, so the folder watcher never looks at a
    /// file between its old name and its new one, when the library still has the old path and
    /// would drop the sample (and its favorite, tags and collections). Scans run once it's dropped.
    pub fn hold_rescans(&self) -> parking_lot::MutexGuard<'_, ()> {
        self.renaming.lock()
    }

    fn watch(&self, id: i64, root: &Path) {
        let mut watchers = self.watchers.lock();
        if watchers.contains_key(&id) {
            return;
        }
        let (tx, jobs) = (self.scan_tx.clone(), self.jobs.clone());
        let debouncer = new_debouncer(Duration::from_millis(800), move |res: DebounceEventResult| {
            if let Ok(events) = res {
                let paths: Vec<PathBuf> = events.into_iter().map(|e| e.path).collect();
                if !paths.is_empty() {
                    send_job(&tx, &jobs, ScanJob::Paths(id, paths));
                }
            }
        });
        match debouncer {
            Ok(mut d) => match d.watcher().watch(root, RecursiveMode::Recursive) {
                Ok(()) => {
                    watchers.insert(id, d);
                }
                Err(e) => eprintln!("saga: cannot watch {}: {e}", root.display()),
            },
            Err(e) => eprintln!("saga: cannot create watcher: {e}"),
        }
        self.counters.progress_dirty.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Filters, QueryRequest};
    use std::time::Instant;

    fn write_wav(path: &Path, seconds: f32) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let spec = hound::WavSpec { channels: 2, sample_rate: 44100, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let mut w = hound::WavWriter::create(path, spec).unwrap();
        for i in 0..(44100.0 * seconds) as usize {
            let v = ((i as f32 / 44100.0 * 220.0 * std::f32::consts::TAU).sin() * 12000.0) as i16;
            w.write_sample(v).unwrap();
            w.write_sample(v).unwrap();
        }
        w.finalize().unwrap();
    }

    fn wait_idle(ix: &Indexer) {
        let start = Instant::now();
        std::thread::sleep(Duration::from_millis(100));
        while !ix.is_idle() {
            assert!(start.elapsed() < Duration::from_secs(20), "indexing did not finish");
            std::thread::sleep(Duration::from_millis(50));
        }
        // The writer commits on a short timer after the queue drains.
        std::thread::sleep(Duration::from_millis(400));
    }

    fn all(db: &Db) -> Vec<crate::model::SampleRow> {
        db.query(&QueryRequest { filters: Filters::default(), sort: "name".into(), desc: false, offset: 0, limit: 100, seed: 0 }).unwrap().rows
    }

    #[test]
    fn indexes_analyzes_and_follows_changes() {
        let lib = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        write_wav(&lib.path().join("Pack/Loops/Bass_Loop_120_Am.wav"), 4.0);
        write_wav(&lib.path().join("Pack/One Shots/Kick_Punchy.wav"), 0.3);
        write_wav(&lib.path().join(".hidden/ignored.wav"), 0.3);
        std::fs::write(lib.path().join("Pack/readme.txt"), "not audio").unwrap();

        let db = Arc::new(Db::open(&data.path().join("t.db")).unwrap());
        let ix = Indexer::start(db.clone(), Arc::new(|_, _| {}));
        let src = ix.add_source(&lib.path().to_string_lossy(), &[]).unwrap();
        wait_idle(&ix);

        let rows = all(&db);
        assert_eq!(rows.len(), 2, "{rows:?}");
        let bass = rows.iter().find(|r| r.name.starts_with("Bass")).unwrap();
        assert_eq!(bass.status, 1);
        assert_eq!(bass.kind, "loop");
        assert_eq!(bass.bpm, Some(120.0));
        assert_eq!(bass.key.as_deref(), Some("Am"));
        assert_eq!(bass.pack, "Pack");
        assert!((bass.duration.unwrap() - 4.0).abs() < 0.01);
        assert!(bass.peaks.is_some());
        let kick = rows.iter().find(|r| r.name.starts_with("Kick")).unwrap();
        assert_eq!(kick.kind, "oneshot");
        assert_eq!(kick.category.as_deref(), Some("Kick"));
        assert!(kick.tags.contains(&"punchy".to_string()));

        // Favorites survive a rescan; deleted files disappear; new files appear.
        db.set_favorite(&[kick.id], true).unwrap();
        std::fs::remove_file(lib.path().join("Pack/Loops/Bass_Loop_120_Am.wav")).unwrap();
        write_wav(&lib.path().join("Pack/Loops/Pad_Drone_Em.wav"), 3.5);
        ix.rescan(src);
        wait_idle(&ix);
        let rows = all(&db);
        let names: Vec<_> = rows.iter().map(|r| r.name.as_str()).collect();
        assert_eq!(names, vec!["Kick_Punchy", "Pad_Drone_Em"]);
        assert!(rows[0].favorite);
        assert_eq!(rows[1].category.as_deref(), Some("Pad"));
        assert_eq!(rows[1].kind, "loop");

        ix.remove_source(src).unwrap();
        assert!(all(&db).is_empty());
    }

    #[test]
    fn finds_samples_with_the_same_audio_by_itself() {
        let lib = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        let at = |name: &str| lib.path().join(name);
        write_wav(&at("Pack/Kick.wav"), 0.5);
        write_wav(&at("Pack/Longer.wav"), 0.6);
        std::fs::create_dir_all(at("Best of")).unwrap();
        std::fs::copy(at("Pack/Kick.wav"), at("Best of/My kick.wav")).unwrap();
        let db = Arc::new(Db::open(&data.path().join("t.db")).unwrap());
        let src = db.add_source(&lib.path().to_string_lossy()).unwrap();
        let told = Arc::new(AtomicUsize::new(0));
        let count = told.clone();
        let ix = Indexer::start(
            db.clone(),
            Arc::new(move |event, _| {
                if event == "library-changed" {
                    count.fetch_add(1, Ordering::Relaxed);
                }
            }),
        );
        ix.rescan(src);
        wait_idle(&ix);
        let copies = || all(&db).iter().map(|r| (r.name.clone(), r.copies)).collect::<Vec<_>>();
        let before = told.load(Ordering::Relaxed);
        let start = Instant::now();
        while copies()[0].1 == 0 {
            assert!(start.elapsed() < Duration::from_secs(20), "the copy wasn't found");
            std::thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(copies(), [("Kick".into(), 1), ("Longer".into(), 0), ("My kick".into(), 1)]);
        std::thread::sleep(Duration::from_millis(600));
        assert!(told.load(Ordering::Relaxed) > before, "the list is told to show them as one");
    }

    #[test]
    fn created_times_are_kept_and_filled_in() {
        let lib = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        write_wav(&lib.path().join("Pack/Kick_Punchy.wav"), 0.3);
        let db = Arc::new(Db::open(&data.path().join("t.db")).unwrap());
        let ix = Indexer::start(db.clone(), Arc::new(|_, _| {}));
        let src = ix.add_source(&lib.path().to_string_lossy(), &[]).unwrap();
        wait_idle(&ix);
        let created = || all(&db)[0].created;
        let first = created().expect("indexing stores the created time");
        let md = std::fs::metadata(lib.path().join("Pack/Kick_Punchy.wav")).unwrap();
        assert_eq!(first, created_secs(&md));

        // A library indexed before Saga kept created times gets them on the next scan, without
        // the unchanged file being indexed (or analyzed) again.
        db.forget_created();
        assert_eq!(created(), None);
        ix.rescan(src);
        wait_idle(&ix);
        assert_eq!(created(), Some(first));
        assert_eq!(all(&db)[0].status, 1);
    }

    #[test]
    fn excluded_folders_stay_out() {
        let lib = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        write_wav(&lib.path().join("Pack/Loops/Bass_Loop_120_Am.wav"), 1.0);
        write_wav(&lib.path().join("Pack/One Shots/Kick_Punchy.wav"), 0.3);
        write_wav(&lib.path().join("Pack/One Shots/Old/Kick_Flat.wav"), 0.3);
        write_wav(&lib.path().join("Pack 2/Snare_Crack.wav"), 0.3);
        write_wav(&lib.path().join("Demos/Full_Mix_120.wav"), 1.0);

        let db = Arc::new(Db::open(&data.path().join("t.db")).unwrap());
        let ix = Indexer::start(db.clone(), Arc::new(|_, _| {}));
        // Left out from the start: the scan never reads the folder.
        let src = ix.add_source(&lib.path().to_string_lossy(), &["Demos".into()]).unwrap();
        wait_idle(&ix);
        let names = |db: &Db| all(db).into_iter().map(|r| r.name).collect::<Vec<_>>();
        assert_eq!(names(&db), vec!["Bass_Loop_120_Am", "Kick_Flat", "Kick_Punchy", "Snare_Crack"]);

        // Excluded later: its samples (and the folders inside it) go, and a rescan doesn't bring them
        // back. "Pack 2" only shares a prefix with "Pack", so it stays.
        ix.exclude_dir(src, "/Pack/One Shots/").unwrap();
        ix.exclude_dir(src, "Pack/One Shots/Old").unwrap();
        ix.rescan(src);
        wait_idle(&ix);
        assert_eq!(names(&db), vec!["Bass_Loop_120_Am", "Snare_Crack"]);
        assert_eq!(db.source(src).unwrap().unwrap().excluded, vec!["Demos", "Pack/One Shots"]);
        assert!(ix.exclude_dir(src, "").is_err());
        assert!(ix.exclude_dir(src, "../elsewhere").is_err());

        // Changes inside an excluded folder are passed over too.
        write_wav(&lib.path().join("Pack/One Shots/Kick_New.wav"), 0.3);
        ix.send(ScanJob::Paths(src, vec![lib.path().join("Pack/One Shots/Kick_New.wav"), lib.path().join("Pack/One Shots")]));
        wait_idle(&ix);
        assert_eq!(names(&db), vec!["Bass_Loop_120_Am", "Snare_Crack"]);

        // Included again: everything in it is indexed, nested folders too.
        ix.include_dir(src, "Pack/One Shots").unwrap();
        wait_idle(&ix);
        assert_eq!(names(&db), vec!["Bass_Loop_120_Am", "Kick_Flat", "Kick_New", "Kick_Punchy", "Snare_Crack"]);
        assert_eq!(db.source(src).unwrap().unwrap().excluded, vec!["Demos"]);
        assert!(all(&db).iter().all(|r| r.status == 1), "included samples are analyzed");
    }

    #[test]
    fn folder_names_match_ignoring_case_with_wildcards() {
        let names = clean_names(&["  Vocals ".into(), "vocals".into(), "Stem*".into(), "a/b".into(), "*".into(), "".into()]);
        assert_eq!(names, vec!["Vocals", "Stem*"]);
        assert!(name_excluded("VOCALS", &names));
        assert!(!name_excluded("Vocals 2", &names));
        assert!(name_excluded("Stems", &names) && name_excluded("stem", &names));
        assert!(!name_excluded("My Stems", &names));
        let mid = vec!["*vox*".to_string(), "Old*Takes".to_string()];
        assert!(name_excluded("Lead Vox Dry", &mid) && name_excluded("vox", &mid));
        assert!(name_excluded("Old Takes", &mid) && name_excluded("OldTakes", &mid) && !name_excluded("Old Takes 2", &mid));
        assert!(dirs_excluded("Pack/Vocals/Dry", &names) && !dirs_excluded("Pack/Drums", &names) && !dirs_excluded("", &names));
    }

    #[test]
    fn folders_left_out_by_name_everywhere() {
        let lib = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        write_wav(&lib.path().join("Pack A/Vocals/Vox_Hey.wav"), 0.3);
        write_wav(&lib.path().join("Pack A/Drums/Kick.wav"), 0.3);
        write_wav(&lib.path().join("Pack B/Loops/vocals/Dry/Vox_Ooh.wav"), 0.3);
        write_wav(&lib.path().join("Pack B/Loops/Bass.wav"), 0.3);
        // A file can be called anything: names only match folders.
        write_wav(&lib.path().join("Pack B/Vocals.wav"), 0.3);

        let db = Arc::new(Db::open(&data.path().join("t.db")).unwrap());
        let ix = Indexer::start(db.clone(), Arc::new(|_, _| {}));
        ix.set_excluded_names(&["Vocals".into()]).unwrap();
        ix.add_source(&lib.path().to_string_lossy(), &[]).unwrap();
        wait_idle(&ix);
        let names = |db: &Db| all(db).into_iter().map(|r| r.name).collect::<Vec<_>>();
        assert_eq!(names(&db), vec!["Bass", "Kick", "Vocals"]);

        // Changes inside a matching folder are passed over too.
        write_wav(&lib.path().join("Pack A/Vocals/Vox_New.wav"), 0.3);
        let src = db.sources().unwrap()[0].id;
        ix.send(ScanJob::Paths(src, vec![lib.path().join("Pack A/Vocals/Vox_New.wav")]));
        wait_idle(&ix);
        assert_eq!(names(&db), vec!["Bass", "Kick", "Vocals"]);

        // Taking the name away brings the folders back; adding another takes its folders out.
        assert_eq!(ix.set_excluded_names(&[]).unwrap(), Vec::<String>::new());
        wait_idle(&ix);
        assert_eq!(names(&db), vec!["Bass", "Kick", "Vocals", "Vox_Hey", "Vox_New", "Vox_Ooh"]);
        ix.set_excluded_names(&["dr*".into()]).unwrap();
        wait_idle(&ix);
        assert_eq!(names(&db), vec!["Bass", "Vocals", "Vox_Hey", "Vox_New"]);
        assert_eq!(ix.excluded_names(), vec!["dr*"]);
    }

    #[test]
    fn samples_stay_when_their_whole_library_folder_vanishes() {
        let lib = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        let (packs, away) = (lib.path().join("Packs"), lib.path().join("Away"));
        write_wav(&packs.join("Drums/Kick.wav"), 0.3);
        write_wav(&packs.join("Drums/Snare.wav"), 0.2);
        let db = Arc::new(Db::open(&data.path().join("t.db")).unwrap());
        let ix = Indexer::start(db.clone(), Arc::new(|_, _| {}));
        let src = ix.add_source(&packs.to_string_lossy(), &[]).unwrap();
        wait_idle(&ix);
        let kick = all(&db)[0].id;
        db.set_favorite(&[kick], true).unwrap();

        // Moved away with Saga open: the watcher reports the files, and the folder itself, as gone.
        std::fs::rename(&packs, &away).unwrap();
        for gone in [vec![packs.join("Drums/Kick.wav"), packs.join("Drums")], vec![packs.clone()]] {
            ix.send(ScanJob::Paths(src, gone));
        }
        wait_idle(&ix);
        let rows = all(&db);
        assert!(rows.len() == 2 && rows[0].id == kick && rows[0].favorite, "{rows:?}");
        assert!(!db.source(src).unwrap().unwrap().online);

        // Back again, one file short: only that one goes.
        std::fs::rename(&away, &packs).unwrap();
        std::fs::remove_file(packs.join("Drums/Snare.wav")).unwrap();
        ix.rescan(src);
        wait_idle(&ix);
        assert_eq!(all(&db).iter().map(|r| (r.id, r.favorite, r.online)).collect::<Vec<_>>(), [(kick, true, true)]);
    }

    #[test]
    fn slow_drives_show_while_they_hold_up_a_scan() {
        let (lib, _data, db, ix, id) = one_waiting_sample();
        let src = all(&db)[0].source_id;
        let drive = drives::drive_at(lib.path()).unwrap();
        let shown = || ix.progress().slow_drives;
        // One file waits, so it takes a drive this slow to matter.
        let speed = |slow, secs| Speed { slow, per_file: Duration::from_secs(secs) };
        ix.note_speed(&drive, speed(true, 59));
        ix.note_speed(&drive, speed(false, 90));
        assert_eq!(shown(), []);
        ix.note_speed(&drive, speed(true, 90));
        ix.note_speed(&drive, speed(true, 90));
        let slow = SlowDrive { path: drive.path.clone(), name: drive.name.clone(), source_ids: vec![src] };
        assert_eq!(shown(), [slow.clone()]);

        // Of two, the one that's done goes while the other still holds up the scan.
        ix.slow_drives.lock().insert(0, SlowDrive { path: "/Volumes/Done".into(), name: Some("Done".into()), source_ids: vec![src + 1] });
        ix.drop_finished_drives();
        assert_eq!(shown(), [slow]);
        db.exclude_samples(&[id], true).unwrap();
        ix.drop_finished_drives();
        assert_eq!(shown(), [], "nothing on it is waiting");
        db.exclude_samples(&[id], false).unwrap();
        ix.note_speed(&drive, speed(true, 90));

        // It goes with the scan, and with the folder.
        ix.counters.total.store(1, Ordering::Relaxed);
        ix.reset_if_idle();
        assert_eq!(shown().len(), 1, "still scanning");
        ix.left_drive(src + 1);
        assert_eq!(shown().len(), 1, "another folder left");
        ix.left_drive(src);
        assert_eq!(shown(), []);
        ix.note_speed(&drive, speed(true, 90));
        ix.queued.lock().remove(&id);
        ix.reset_if_idle();
        assert_eq!(shown(), []);
    }

    /// A library with one analyzed sample, set back to "waiting for analysis" and queued without
    /// telling the workers, so only `prioritize` or the test itself can pick it up.
    fn one_waiting_sample() -> (tempfile::TempDir, tempfile::TempDir, Arc<Db>, Arc<Indexer>, i64) {
        use crate::model::{KeyChange, TempoChange};
        let lib = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        write_wav(&lib.path().join("Pack/Bass_Loop_120_Am.wav"), 2.0);
        let db = Arc::new(Db::open(&data.path().join("t.db")).unwrap());
        let ix = Indexer::start(db.clone(), Arc::new(|_, _| {}));
        ix.add_source(&lib.path().to_string_lossy(), &[]).unwrap();
        wait_idle(&ix);
        let id = all(&db)[0].id;
        db.set_user_values(&[id], Some(&TempoChange::Bpm { bpm: 90.0 }), Some(&KeyChange::NoKey)).unwrap();
        assert!(db.set_user_values(&[id], Some(&TempoChange::Detected), Some(&KeyChange::Detected)).unwrap());
        assert_eq!(all(&db)[0].status, 0);
        let job = db.pending(None).unwrap().into_iter().find(|p| p.id == id).unwrap();
        ix.queued.lock().insert(id, Queued { refresh: false, job: Some(job) });
        (lib, data, db, ix, id)
    }

    #[test]
    fn a_queued_file_is_handed_out_once() {
        let (_lib, _data, _db, ix, id) = one_waiting_sample();
        assert!(ix.take_job(id).is_some());
        // Whoever comes second (a worker, or the priority thread) finds nothing to analyze.
        assert!(ix.take_job(id).is_none());
        // It stays queued until its result is stored.
        assert!(ix.queued.lock().contains_key(&id));
    }

    #[test]
    fn the_latest_waiting_sample_replaces_an_older_one() {
        let slot = Arc::new(LatestSlot::default());
        slot.put(1);
        slot.put(2);
        assert_eq!(slot.take(), 2);
        // Taking waits for the next one.
        let later = slot.clone();
        let putter = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            later.put(3);
        });
        assert_eq!(slot.take(), 3);
        putter.join().unwrap();
    }

    #[test]
    fn a_sample_being_played_is_analyzed_ahead_of_the_queue_and_only_once() {
        // `total` stays 0, so the idle reset leaves `done` alone and it counts every result stored.
        let (_lib, _data, db, ix, id) = one_waiting_sample();
        assert_eq!(ix.counters.done.load(Ordering::Relaxed), 0);
        ix.prioritize(id);
        wait_idle(&ix);
        assert_eq!(all(&db)[0].status, 1);
        assert_eq!(ix.counters.done.load(Ordering::Relaxed), 1, "analyzed and stored once");
        // Nothing waiting any more: playing it again does nothing.
        ix.prioritize(id);
        wait_idle(&ix);
        assert_eq!(ix.counters.done.load(Ordering::Relaxed), 1);
    }

    #[test]
    fn a_sample_that_moves_while_it_waits_is_analyzed_where_it_is_now() {
        // Like a take saved into Recordings before its analysis ran.
        let (lib, _data, db, ix, id) = one_waiting_sample();
        let row = all(&db)[0].clone();
        let dest = lib.path().join("Pack/Saved/Bass_Loop_120_Am.wav");
        {
            let _hold = ix.hold_rescans();
            std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
            std::fs::rename(&row.path, &dest).unwrap();
            let md = std::fs::metadata(&dest).unwrap();
            db.move_sample(id, row.source_id, &dest.to_string_lossy(), &rel_dir(lib.path(), &dest), &row.name, md.len() as i64, mtime_secs(&md)).unwrap();
        }
        ix.prioritize(id);
        wait_idle(&ix);
        let r = &all(&db)[0];
        assert_eq!((r.id, r.status, Path::new(&r.path)), (id, 1, dest.as_path()));
        assert!(r.duration.is_some());
    }
}
