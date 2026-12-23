//! Samples made in the Slicer: a pattern rendered to a file, or a live take, which is what's heard while it plays.
//! Both wait with the unsaved takes, in a folder of their own, so saving one puts it in Variations rather than
//! Recordings. A live take is written to disk while it records, so a crash keeps it.

use crate::audio::{load_stereo, PatternPlay};
use crate::capture::{repair_wav, Ctx, TakeLanded, INCOMING_DIR, MAX_SECONDS};
use crate::cells::render_loop;
use crate::dsp::{shape, write_wav, WAV_SCALE};
use crate::render::{free_path, keep};
use crossbeam_channel::{unbounded, Receiver, Sender};
use parking_lot::Mutex;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// Inside the takes folder, and inside its `INCOMING_DIR` while a live take records.
pub const SLICER_DIR: &str = "Slicer";
/// A live take ends wherever it's stopped, so it's faded out over this long.
const FADE_OUT: f64 = 0.01;
/// The file's header is brought up to date this often, so a crash loses at most this much.
const FLUSH_EVERY: Duration = Duration::from_secs(1);

/// One file at a time picks its name and takes it.
static NAMING: Mutex<()> = Mutex::new(());

/// Writes the pattern `passes` times to a new unsaved take called `name`, which loops cleanly. Returns its id.
pub fn render(ctx: &Ctx, play: &PatternPlay, passes: u32, name: &str) -> Result<i64, String> {
    let (data, rate, _) = load_stereo(&play.path, None)?;
    let src = Arc::new(shape(&data, rate, &play.params));
    drop(data);
    let out = render_loop(src, &play.params, &play.pattern, passes)?;
    let dir = ctx.takes_dir.join(SLICER_DIR);
    let one = NAMING.lock();
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't write the take: {e}"))?;
    let dest = free_path(&dir, &format!("{name}.wav"));
    write_wav(&dest, &out, rate, false).map_err(|e| format!("Couldn't write the take: {e}"))?;
    drop(one);
    land(ctx, &dest, false)
}

/// Adds a finished file to the unsaved takes and tells the window.
fn land(ctx: &Ctx, path: &Path, recovered: bool) -> Result<i64, String> {
    let id = ctx.indexer.add_file_now(ctx.takes_source, "Takes", &ctx.takes_dir, path).map_err(|e| format!("Couldn't add the take: {e}"))?;
    (ctx.emit)("take-landed", serde_json::to_value(TakeLanded { id, recovered }).unwrap_or_default());
    Ok(id)
}

/// Live takes left behind by a crash or a forced quit: repaired and added as they are.
pub fn recover(ctx: &Ctx) {
    let Ok(entries) = std::fs::read_dir(ctx.takes_dir.join(INCOMING_DIR).join(SLICER_DIR)) else { return };
    for path in entries.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("wav"))) {
        let name = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        let kept = repair_wav(&path)
            .map_err(|e| e.to_string())
            .and_then(|()| finish(ctx, &path, &format!("{name} (recovered)")))
            .and_then(|kept| kept.map_or(Ok(0), |p| land(ctx, &p, true)));
        if let Err(e) = kept {
            eprintln!("saga: couldn't recover a take from the Slicer: {e}");
        }
    }
}

/// Moves a recorded file to the unsaved takes. One with nothing in it goes away, and `None` comes back.
fn finish(ctx: &Ctx, raw: &Path, name: &str) -> Result<Option<PathBuf>, String> {
    let frames = hound::WavReader::open(raw).map_err(|e| e.to_string())?.duration();
    if frames == 0 {
        let _ = std::fs::remove_file(raw);
        return Ok(None);
    }
    let _one = NAMING.lock();
    keep(raw, &ctx.takes_dir.join(SLICER_DIR), &format!("{name}.wav")).map(Some)
}

/// Where a live take is, for the Slicer's Record button and its timer.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LiveTakeEvent {
    /// "waiting" for the next bar, "recording", or "idle" once it's over.
    pub state: &'static str,
    /// How much of it has been recorded.
    pub seconds: f64,
}

/// The live takes that aren't in the tray yet, so quitting can wait for them.
#[derive(Clone, Default)]
pub struct Unfinished(Arc<()>);

impl Unfinished {
    /// Waits until every take is stored, but not for longer than `most`. What's left is recovered on the next launch.
    pub fn wait(&self, most: Duration) {
        let until = Instant::now() + most;
        while Arc::strong_count(&self.0) > 1 && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

/// A live take that was asked for, on its way to the pattern's thread.
pub struct NewTake {
    ctx: Ctx,
    name: String,
    unfinished: Unfinished,
}

impl NewTake {
    pub fn new(ctx: Ctx, name: String, unfinished: &Unfinished) -> NewTake {
        NewTake { ctx, name, unfinished: unfinished.clone() }
    }
}

/// A live take in the hands of the pattern's thread: it waits for a bar, then gets every frame that's heard.
pub struct LiveTake {
    new: NewTake,
    rate: u32,
    /// The next frame it's to get, once there's a bar to start on.
    pub next: Option<u64>,
    frames: u64,
    writer: Option<Sender<Vec<f32>>>,
}

impl LiveTake {
    pub fn waiting(new: NewTake, rate: u32) -> LiveTake {
        let take = LiveTake { new, rate, next: None, frames: 0, writer: None };
        take.say("waiting");
        take
    }

    fn say(&self, state: &'static str) {
        let e = LiveTakeEvent { state, seconds: self.frames as f64 / self.rate as f64 };
        (self.new.ctx.emit)("slicer-take", serde_json::to_value(e).unwrap_or_default());
    }

    /// Takes the next sound that was heard. Returns false when that's all it takes: it's as long as takes get.
    pub fn add(&mut self, mut sound: Vec<f32>) -> bool {
        let room = (MAX_SECONDS as f64 * self.rate as f64) as u64 - self.frames;
        sound.truncate(room as usize * 2);
        let first = self.writer.is_none();
        let writer = self.writer.get_or_insert_with(|| {
            // Writing waits on the disk now and then, which the grains can't.
            let (tx, rx) = unbounded();
            let (ctx, name, unfinished, rate) = (self.new.ctx.clone(), self.new.name.clone(), self.new.unfinished.clone(), self.rate);
            let writing = std::thread::Builder::new().name("saga-slicer-take".into()).spawn(move || {
                store(&ctx, &name, rate, rx);
                drop(unfinished);
            });
            if let Err(e) = writing {
                self.new.ctx.notice(format!("Couldn't record the take: {e}"), "error", None);
            }
            tx
        });
        self.frames += sound.len() as u64 / 2;
        // Nothing takes it when the file couldn't be written, which its thread has said.
        let written = writer.send(sound).is_ok();
        if first {
            (self.new.ctx.on_recording)(true);
            self.say("recording");
        }
        let full = self.frames >= (MAX_SECONDS as f64 * self.rate as f64) as u64;
        if full {
            self.new.ctx.notice("The take reached 15 minutes, so it was stopped and kept.", "info", None);
        }
        written && !full
    }
}

impl Drop for LiveTake {
    /// Over, however that came about. Its writer finishes the file by itself.
    fn drop(&mut self) {
        if self.writer.take().is_some() {
            (self.new.ctx.on_recording)(false);
        }
        self.frames = 0;
        self.say("idle");
    }
}

/// Writes a live take as it comes in, and puts it with the unsaved takes once it's over.
fn store(ctx: &Ctx, name: &str, rate: u32, sound: Receiver<Vec<f32>>) {
    let raw = match write(ctx, name, rate, sound) {
        Ok(raw) => raw,
        Err((raw, e)) => {
            ctx.notice(format!("Couldn't record the whole take: {e}"), "error", None);
            // What was written until then is still a take.
            match raw.filter(|p| repair_wav(p).is_ok()) {
                Some(raw) => raw,
                None => return,
            }
        }
    };
    match finish(ctx, &raw, name) {
        Ok(Some(path)) => {
            if let Err(e) = land(ctx, &path, false) {
                ctx.notice(e, "error", None);
            }
        }
        Ok(None) => {}
        Err(e) => ctx.notice(format!("Couldn't finish the take: {e}"), "error", None),
    }
}

/// Returns the file, or what went wrong and the file as far as it got.
fn write(ctx: &Ctx, name: &str, rate: u32, sound: Receiver<Vec<f32>>) -> Result<PathBuf, (Option<PathBuf>, String)> {
    let dir = ctx.takes_dir.join(INCOMING_DIR).join(SLICER_DIR);
    std::fs::create_dir_all(&dir).map_err(|e| (None, e.to_string()))?;
    // The same format as a render, so a take and a render of the same bars are the same file.
    let spec = hound::WavSpec { channels: 2, sample_rate: rate, bits_per_sample: 24, sample_format: hound::SampleFormat::Int };
    let (raw, mut file) = {
        let _one = NAMING.lock();
        let raw = free_path(&dir, &format!("{name}.wav"));
        let file = hound::WavWriter::create(&raw, spec).map_err(|e| (None, e.to_string()))?;
        (raw, file)
    };
    let put = |file: &mut hound::WavWriter<_>, s: f32| file.write_sample((s.clamp(-1.0, 1.0) * WAV_SCALE) as i32);
    let wrong = |e: hound::Error| (Some(raw.clone()), e.to_string());
    let fade = (FADE_OUT * rate as f64) as usize * 2;
    // The end isn't known until it's there, so as much as the fade takes is always held back.
    let mut held: Vec<f32> = Vec::new();
    let mut flushed = Instant::now();
    for more in sound {
        held.extend(more);
        for s in held.drain(..held.len().saturating_sub(fade)) {
            put(&mut file, s).map_err(wrong)?;
        }
        if flushed.elapsed() > FLUSH_EVERY {
            file.flush().map_err(wrong)?;
            flushed = Instant::now();
        }
    }
    let left = held.len() / 2;
    for (i, frame) in held.chunks_exact(2).enumerate() {
        for s in frame {
            put(&mut file, s * (left - i) as f32 / left as f32).map_err(wrong)?;
        }
    }
    file.finalize().map_err(wrong)?;
    Ok(raw)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cells::{Pattern, Player, Step};
    use crate::db::Db;
    use crate::dsp::ProcessParams;
    use crate::indexer::Indexer;
    use crate::live_cells::{Live, Tap};
    use crate::model::SampleRow;
    use serde_json::Value;

    const RATE: u32 = 48_000;
    /// A bar at 120 BPM.
    const BAR: usize = 96_000;

    struct Saga {
        folder: tempfile::TempDir,
        ctx: Ctx,
        said: Receiver<(String, Value)>,
        unfinished: Unfinished,
    }

    impl Saga {
        fn new() -> Saga {
            let folder = tempfile::tempdir().unwrap();
            let db = Arc::new(Db::open(&folder.path().join("t.db")).unwrap());
            let indexer = Indexer::start(db.clone(), Arc::new(|_, _| {}));
            let takes_dir = folder.path().join("Takes");
            std::fs::create_dir_all(&takes_dir).unwrap();
            let takes_source = db.takes_source(&takes_dir.to_string_lossy()).unwrap();
            let (tx, said) = unbounded();
            let emit = Arc::new(move |name: &str, v| drop(tx.send((name.to_string(), v))));
            let ctx = Ctx { db, indexer, takes_dir, takes_source, emit, on_recording: Arc::new(|_| {}) };
            Saga { folder, ctx, said, unfinished: Unfinished::default() }
        }

        fn take(&self, name: &str) -> NewTake {
            NewTake::new(self.ctx.clone(), name.into(), &self.unfinished)
        }

        /// Waits until `name` is said, and returns what was said with it.
        fn hears(&self, name: &str, right: impl Fn(&Value) -> bool) -> Value {
            loop {
                let (n, v) = self.said.recv_timeout(Duration::from_secs(20)).unwrap_or_else(|_| panic!("no {name}"));
                if n == name && right(&v) {
                    return v;
                }
            }
        }

        fn state(&self, state: &str) {
            self.hears("slicer-take", |v| v["state"] == state);
        }

        fn landed(&self) -> SampleRow {
            let id = self.hears("take-landed", |_| true)["id"].as_i64().unwrap();
            self.ctx.db.sample(id).unwrap().unwrap()
        }

        /// Files of takes that aren't finished.
        fn left_over(&self) -> usize {
            std::fs::read_dir(self.ctx.takes_dir.join(INCOMING_DIR).join(SLICER_DIR)).map_or(0, |d| d.count())
        }
    }

    /// A bar of notes that differ from beat to beat, with a wash that rings from each into the next.
    fn pattern() -> Pattern {
        let steps = (0..8).map(|cell| Step { cell, ambient: 0.3, ..Step::default() }).collect();
        Pattern { lines: (0..8).map(|i| i as f64 / 8.0).collect(), steps, ..Pattern::default() }
    }

    fn sweep() -> Vec<f32> {
        (0..BAR).flat_map(|i| [(i as f32 * i as f32 * 1e-6).sin() * 0.4, (i as f32 * 0.03).sin() * 0.4]).collect()
    }

    /// Plays the pattern the way the audio callback does, as fast as it's made.
    struct Listening {
        live: Live,
        tap: Tap,
        heard: Vec<f32>,
    }

    impl Listening {
        fn start(take: Option<NewTake>) -> Listening {
            let params = ProcessParams::default();
            let player = Player::new(Arc::new(shape(&sweep(), RATE, &params)), &params, &pattern());
            let (live, tap) = Live::start(player, RATE, 1, false, take, Arc::new(|_| {})).unwrap();
            Listening { live, tap, heard: Vec::new() }
        }

        /// Hears it up to frame `to`.
        fn until(&mut self, to: usize) {
            let mut clicks = Vec::with_capacity(64);
            while self.heard.len() / 2 < to {
                let n = (to - self.heard.len() / 2).min(441);
                let deadline = Instant::now() + Duration::from_secs(20);
                while !self.tap.ready(n) {
                    assert!(Instant::now() < deadline, "the pattern stopped coming");
                    std::thread::sleep(Duration::from_millis(1));
                }
                let mut block = vec![0f32; n * 2];
                self.tap.render(&mut block, n, 1.0, &mut clicks);
                self.heard.extend(block);
                clicks.clear();
            }
        }
    }

    fn samples(path: &str) -> Vec<i32> {
        hound::WavReader::open(path).unwrap().samples::<i32>().map(|s| s.unwrap()).collect()
    }

    fn as_written(sound: &[f32]) -> Vec<i32> {
        sound.iter().map(|s| (s * WAV_SCALE) as i32).collect()
    }

    /// The take is `heard` to the last bit, apart from the fade at its end.
    fn assert_is_what_was_heard(take: &SampleRow, heard: &[f32]) {
        let (got, want) = (samples(&take.path), as_written(heard));
        assert_eq!(got.len(), want.len());
        let steady = got.len() - (FADE_OUT * RATE as f64) as usize * 2;
        assert!(got[..steady] == want[..steady], "not what was heard");
        assert!(want[steady..].iter().any(|s| s.abs() > 100_000) && got[got.len() - 2..].iter().all(|s| s.abs() < 40_000), "the end isn't faded");
    }

    #[test]
    fn a_render_lands_with_the_takes_and_knows_its_tempo() {
        let saga = Saga::new();
        let source = saga.folder.path().join("Break_174_Am.wav");
        write_wav(&source, &sweep(), RATE, false).unwrap();
        let play = PatternPlay { path: source, params: ProcessParams::default(), pattern: pattern() };
        let id = render(&saga.ctx, &play, 2, "Break_174_Am (chopped, 120 BPM, Am)").unwrap();
        let take = saga.landed();
        assert_eq!((take.id, take.source_id, take.dir.as_str()), (id, saga.ctx.takes_source, SLICER_DIR));
        assert_eq!(samples(&take.path).len(), 2 * BAR * 2);
        // The same pattern again is another file.
        render(&saga.ctx, &play, 1, "Break_174_Am (chopped, 120 BPM, Am)").unwrap();
        assert_eq!(saga.landed().name, "Break_174_Am (chopped, 120 BPM, Am) 2");

        let start = Instant::now();
        let take = loop {
            let take = saga.ctx.db.sample(id).unwrap().unwrap();
            if take.status == 1 {
                break take;
            }
            assert!(start.elapsed() < Duration::from_secs(20), "the take wasn't analyzed");
            std::thread::sleep(Duration::from_millis(20));
        };
        assert_eq!((take.bpm, take.key.as_deref()), (Some(120.0), Some("Am")));
        assert!(take.tags.iter().any(|t| t == "chopped"), "{:?}", take.tags);

        let nothing = PatternPlay { pattern: Pattern { steps: vec![Step { skip: true, ..Step::default() }; 8], ..pattern() }, ..play.clone() };
        assert!(render(&saga.ctx, &nothing, 1, "Nothing").unwrap_err().contains("taken out"));
        assert!(render(&saga.ctx, &play, 1000, "Too long").unwrap_err().contains("15 minutes"));
    }

    #[test]
    fn a_live_take_is_what_was_heard() {
        let saga = Saga::new();
        let mut l = Listening::start(Some(saga.take("Break (chopped, 120 BPM)")));
        l.until(BAR + 5000);
        saga.state("recording");
        l.live.finish_take();
        saga.state("idle");
        let take = saga.landed();
        assert_eq!((take.name.as_str(), take.dir.as_str()), ("Break (chopped, 120 BPM)", SLICER_DIR));
        assert_is_what_was_heard(&take, &l.heard);
        assert_eq!(saga.left_over(), 0);
        // The pattern plays on, and can be recorded again.
        let from = l.heard.len();
        l.live.record(saga.take("Again"));
        saga.state("waiting");
        l.until(2 * BAR + 9000);
        assert!(l.heard[from..].iter().any(|s| s.abs() > 0.05));
        l.live.finish_take();
        assert_is_what_was_heard(&saga.landed(), &l.heard[2 * BAR * 2..]);
    }

    #[test]
    fn a_live_take_starts_on_the_next_bar() {
        // Well before it, when it's already made but not heard yet, and just as it begins.
        for asked in [30_000, BAR - 1000, BAR] {
            let saga = Saga::new();
            let mut l = Listening::start(None);
            l.until(asked);
            // Asked again while it waits, it doesn't start another.
            l.live.record(saga.take("Take"));
            l.live.record(saga.take("Another"));
            saga.state("waiting");
            l.until(BAR + 20_000);
            saga.state("recording");
            l.live.finish_take();
            let take = saga.landed();
            assert_eq!(take.name, "Take");
            assert_is_what_was_heard(&take, &l.heard[BAR * 2..]);
        }
    }

    #[test]
    fn a_take_stopped_before_its_bar_leaves_nothing() {
        let saga = Saga::new();
        let mut l = Listening::start(None);
        l.until(1000);
        l.live.record(saga.take("Take"));
        saga.state("waiting");
        l.live.finish_take();
        saga.state("idle");
        l.until(BAR + 1000);
        drop(l);
        saga.unfinished.wait(Duration::from_secs(20));
        assert_eq!(Arc::strong_count(&saga.unfinished.0), 1);
        assert!(saga.said.try_iter().all(|(name, _)| name != "take-landed"));
        assert_eq!(saga.left_over(), 0);
    }

    #[test]
    fn stopping_the_pattern_keeps_the_take() {
        let saga = Saga::new();
        let mut l = Listening::start(Some(saga.take("Take")));
        l.until(40_000);
        let Listening { live, heard, .. } = l;
        drop(live);
        // What quitting does: after this, the take is stored.
        saga.unfinished.wait(Duration::from_secs(20));
        assert_eq!(Arc::strong_count(&saga.unfinished.0), 1);
        let (name, landed) = saga.said.try_iter().last().unwrap();
        assert_eq!(name, "take-landed");
        let take = saga.ctx.db.sample(landed["id"].as_i64().unwrap()).unwrap().unwrap();
        assert_is_what_was_heard(&take, &heard);
    }

    #[test]
    fn a_take_ends_by_itself_after_fifteen_minutes() {
        let saga = Saga::new();
        // Ten frames a second make a quick quarter of an hour.
        let mut take = LiveTake::waiting(saga.take("Long"), 10);
        assert!(take.add(vec![0.5; 8_000 * 2]));
        assert!(!take.add(vec![0.5; 8_000 * 2]));
        drop(take);
        saga.hears("take-notice", |v| v["message"].as_str().unwrap().contains("15 minutes"));
        assert_eq!(samples(&saga.landed().path).len(), 9_000 * 2);
    }

    #[test]
    fn a_take_that_a_crash_left_behind_is_added_whole() {
        let saga = Saga::new();
        let dir = saga.ctx.takes_dir.join(INCOMING_DIR).join(SLICER_DIR);
        std::fs::create_dir_all(&dir).unwrap();
        let spec = hound::WavSpec { channels: 2, sample_rate: RATE, bits_per_sample: 24, sample_format: hound::SampleFormat::Int };
        let raw = dir.join("Break (chopped, 120 BPM).wav");
        let mut w = hound::WavWriter::create(&raw, spec).unwrap();
        // It begins with silence, which has to stay for it to line up with the bar.
        for i in 0..RATE as i32 * 2 {
            w.write_sample(if i < RATE as i32 { 0 } else { i % 5000 }).unwrap();
        }
        w.flush().unwrap();
        // Written after the header was last brought up to date.
        for i in 0..2000 {
            w.write_sample(i).unwrap();
        }
        w.finalize().unwrap();
        let mut f = std::fs::OpenOptions::new().write(true).open(&raw).unwrap();
        std::io::Seek::seek(&mut f, std::io::SeekFrom::Start(4)).unwrap();
        std::io::Write::write_all(&mut f, &[0; 4]).unwrap();
        drop(f);
        // One that hadn't got anything yet.
        hound::WavWriter::create(dir.join("Empty.wav"), spec).unwrap().finalize().unwrap();

        recover(&saga.ctx);
        let take = saga.landed();
        assert_eq!((take.name.as_str(), take.dir.as_str()), ("Break (chopped, 120 BPM) (recovered)", SLICER_DIR));
        assert_eq!(samples(&take.path).len(), RATE as usize * 2 + 2000);
        assert!(saga.said.try_iter().all(|(name, _)| name != "take-landed"));
        assert_eq!(saga.left_over(), 0);
    }
}
