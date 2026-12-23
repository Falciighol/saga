//! Plays the Slicer's pattern live. A thread of its own makes the grains a moment before they're heard and
//! leaves them in a ring, and the audio callback only copies them out. They come from the same
//! `cells::Player` that writes a pattern to a file, so both sound the same. A take can record what's heard.

use crate::cells::{Pattern, Place, Player};
use crate::dsp::{ProcessParams, Shaped};
use crate::slicer_takes::{LiveTake, NewTake};
use crossbeam_channel::{bounded, unbounded, Receiver, RecvTimeoutError, Sender};
use serde::Serialize;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

/// Seconds of sound kept ready. A turned knob is heard this much later, and the thread may be held up for as long.
const AHEAD: f64 = 0.05;
/// How often the ring is topped up and the playhead checked.
const TICK: Duration = Duration::from_millis(10);
/// Frames made at a time.
const BLOCK: usize = 256;
/// Frames the ring holds, which is more than any audio callback asks for at once.
const RING: usize = 32_768;

/// Where the pattern is, for the Slicer's playhead. Sent on start and stop, and whenever a step begins or changes length.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PatternEvent {
    pub playing: bool,
    /// The step that's playing, counted from 0.
    pub step: usize,
    /// How far into the step it is, 0–1.
    pub at: f64,
    /// How long the step lasts.
    pub seconds: f64,
    /// Only this step plays, and only once: a click on its pad.
    pub once: bool,
    /// Why it couldn't play.
    pub message: Option<String>,
}

pub type EmitPattern = Arc<dyn Fn(PatternEvent) + Send + Sync>;

/// Sound on its way from the thread that makes it to the callback that plays it. Both only ever move their own end,
/// so neither waits for the other.
struct Ring {
    /// Stereo samples, as the bits of an `f32`.
    samples: Vec<AtomicU32>,
    /// Frames put in and taken out so far.
    written: AtomicU64,
    read: AtomicU64,
    /// The most frames asked for at once, so enough is kept ready for a sound card with big blocks.
    largest: AtomicUsize,
    /// Nothing more is coming.
    done: AtomicBool,
}

impl Ring {
    fn new() -> Ring {
        Ring {
            samples: (0..RING * 2).map(|_| AtomicU32::new(0)).collect(),
            written: AtomicU64::new(0),
            read: AtomicU64::new(0),
            largest: AtomicUsize::new(0),
            done: AtomicBool::new(false),
        }
    }

    fn slot(&self, frame: u64, side: usize) -> &AtomicU32 {
        &self.samples[(frame % RING as u64) as usize * 2 + side]
    }
}

/// A beat for the metronome, in frames since the pattern started.
#[derive(Debug, Clone, Copy)]
struct Click {
    at: u64,
    first_of_bar: bool,
}

/// The audio callback's end of a pattern.
pub struct Tap {
    /// Tells one pattern from the one before it.
    pub serial: u64,
    ring: Arc<Ring>,
    clicks: Receiver<Click>,
    click: Option<Click>,
    level: f32,
    releasing: bool,
}

impl Tap {
    /// Fades it out from here, without waiting for the sound that's already made.
    pub fn release(&mut self) {
        self.releasing = true;
    }

    pub fn releasing(&self) -> bool {
        self.releasing
    }

    /// True when `n` frames, or all that are left, are ready.
    #[cfg(test)]
    pub fn ready(&self, n: usize) -> bool {
        self.ring.largest.fetch_max(n, Ordering::Relaxed);
        self.ring.done.load(Ordering::Acquire) || self.ring.written.load(Ordering::Acquire) - self.ring.read.load(Ordering::Relaxed) >= n as u64
    }

    /// Adds the next `n` frames to `out`, and the metronome's beats among them to `clicks`. Returns false once there's
    /// nothing left to hear. If the thread fell behind, what's missing is silence and the pattern waits.
    pub fn render(&mut self, out: &mut [f32], n: usize, fade_out: f32, clicks: &mut Vec<(usize, bool)>) -> bool {
        self.ring.largest.fetch_max(n, Ordering::Relaxed);
        // Asked before how much there is, so the last of it can't be missed.
        let done = self.ring.done.load(Ordering::Acquire);
        let from = self.ring.read.load(Ordering::Relaxed);
        let ready = self.ring.written.load(Ordering::Acquire) - from;
        let take = ready.min(n as u64);
        for i in 0..take {
            if self.releasing {
                self.level = (self.level - fade_out).max(0.0);
            }
            for side in 0..2 {
                out[i as usize * 2 + side] += f32::from_bits(self.ring.slot(from + i, side).load(Ordering::Relaxed)) * self.level;
            }
        }
        self.ring.read.store(from + take, Ordering::Release);
        while let Some(c) = self.click.take().or_else(|| self.clicks.try_recv().ok()) {
            if c.at >= from + take {
                self.click = Some(c);
                break;
            }
            if !self.releasing && clicks.len() < clicks.capacity() {
                clicks.push((c.at.saturating_sub(from) as usize, c.first_of_bar));
            }
        }
        // Released with nothing ready, there's nothing to fade.
        !(self.releasing && (self.level <= 0.0 || take == 0)) && !(done && take == ready)
    }
}

/// A sample and a pattern to go on with.
pub struct Change {
    pub src: Arc<Shaped>,
    pub params: ProcessParams,
    pub pattern: Pattern,
}

/// What a playing pattern can be asked for.
enum Ask {
    Change(Change),
    /// Record a take from the next bar.
    Record(NewTake),
    /// End the take, and keep what's been heard of it.
    FinishTake,
}

/// A pattern that's playing. Dropping it ends its thread, and the take it's recording.
pub struct Live {
    asks: Option<Sender<Ask>>,
    thread: Option<JoinHandle<()>>,
}

impl Live {
    /// Starts playing, with the first moments ready. `once` is for a single step. `take` records from the very start.
    pub fn start(player: Player, rate: u32, serial: u64, once: bool, take: Option<NewTake>, emit: EmitPattern) -> Result<(Live, Tap), String> {
        let ring = Arc::new(Ring::new());
        let (click_tx, clicks) = bounded(256);
        let (asks, asked) = unbounded();
        let mut maker = Maker {
            player,
            rate,
            ring: ring.clone(),
            clicks: click_tx,
            beat: (0.0, 0),
            bars: VecDeque::new(),
            take: take.map(|t| LiveTake::waiting(t, rate)),
            once,
            emit,
            marks: VecDeque::new(),
            last: None,
        };
        maker.fill();
        let thread = std::thread::Builder::new()
            .name("saga-cells".into())
            .spawn(move || maker.run(asked))
            .map_err(|e| format!("Couldn't start playing the pattern: {e}"))?;
        let tap = Tap { serial, ring, clicks, click: None, level: 1.0, releasing: false };
        Ok((Live { asks: Some(asks), thread: Some(thread) }, tap))
    }

    pub fn change(&self, change: Change) {
        self.ask(Ask::Change(change));
    }

    /// Records a take from the next bar, unless one is being recorded.
    pub fn record(&self, take: NewTake) {
        self.ask(Ask::Record(take));
    }

    pub fn finish_take(&self) {
        self.ask(Ask::FinishTake);
    }

    fn ask(&self, ask: Ask) {
        if let Some(tx) = &self.asks {
            let _ = tx.send(ask);
        }
    }
}

impl Drop for Live {
    /// Waits for the thread, so nothing it says about this pattern can follow what the next one says.
    fn drop(&mut self) {
        self.asks = None;
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

/// The thread's end: makes the sound, and says where the playhead is once it's heard.
struct Maker {
    player: Player,
    rate: u32,
    ring: Arc<Ring>,
    clicks: Sender<Click>,
    /// When the pass being counted began, and its next beat.
    beat: (f64, u64),
    /// Where bars begin that are made but not heard yet.
    bars: VecDeque<u64>,
    take: Option<LiveTake>,
    once: bool,
    emit: EmitPattern,
    /// Steps that are made but not heard yet, and the frame each is heard from.
    marks: VecDeque<(f64, Place)>,
    last: Option<Place>,
}

impl Maker {
    fn run(mut self, asked: Receiver<Ask>) {
        loop {
            self.report();
            let mut next = match asked.recv_timeout(TICK) {
                Ok(ask) => Some(ask),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => {
                    // A take has everything that was heard, up to the end.
                    self.record(self.heard());
                    return;
                }
            };
            // Only the newest change matters when a knob is being dragged.
            let mut change = None;
            while let Some(ask) = next {
                match ask {
                    Ask::Change(c) => change = Some(c),
                    Ask::Record(take) => self.take_from_next_bar(take),
                    Ask::FinishTake => {
                        self.record(self.heard());
                        self.take = None;
                    }
                }
                next = asked.try_recv().ok();
            }
            if let Some(c) = change {
                self.change(c);
            }
            self.fill();
        }
    }

    /// How many frames have been heard.
    fn heard(&self) -> u64 {
        self.ring.read.load(Ordering::Acquire)
    }

    fn take_from_next_bar(&mut self, take: NewTake) {
        if self.take.is_none() && !self.once {
            // Bars that have begun are too late, but one that's made and about to be heard isn't.
            self.record(self.heard());
            self.take = Some(LiveTake::waiting(take, self.rate));
        }
    }

    /// Gives the take what's been heard since the last time, up to frame `heard`. It's read back from the ring, so a take
    /// is exactly what was played.
    fn record(&mut self, heard: u64) {
        if let Some(take) = &mut self.take {
            take.next = take.next.or(self.bars.front().copied());
            if let Some(from) = take.next.filter(|from| *from < heard) {
                let sound = (from..heard).flat_map(|f| [0, 1].map(|side| f32::from_bits(self.ring.slot(f, side).load(Ordering::Relaxed)))).collect();
                take.next = Some(heard);
                if !take.add(sound) {
                    self.take = None;
                }
            }
        }
        while self.bars.front().is_some_and(|bar| *bar < heard) {
            self.bars.pop_front();
        }
    }

    fn change(&mut self, Change { src, params, pattern }: Change) {
        self.player.change(src, &params, &pattern);
        let made = self.player.clock() as f64;
        self.mark(made);
        if let Some(p) = self.player.place() {
            self.beat = (p.pass, ((made - p.pass) / self.player.beat_frames()).ceil().max(0.0) as u64);
        }
    }

    /// Makes enough sound to be a moment ahead of what's heard.
    fn fill(&mut self) {
        let ahead = (AHEAD * self.rate as f64) as usize;
        let ahead = (self.ring.largest.load(Ordering::Relaxed) * 3).max(ahead).min(RING - BLOCK) as u64;
        let mut block = [0f32; BLOCK * 2];
        while !self.player.finished() {
            let (written, heard) = (self.ring.written.load(Ordering::Relaxed), self.heard());
            // Before anything is written over it.
            self.record(heard);
            if written - heard >= ahead {
                return;
            }
            self.player.render(&mut block);
            for (i, frame) in block.chunks_exact(2).enumerate() {
                for (side, s) in frame.iter().enumerate() {
                    self.ring.slot(written + i as u64, side).store(s.to_bits(), Ordering::Relaxed);
                }
            }
            // Before the frames themselves, so the callback has each beat by the time it plays.
            self.count_beats();
            self.mark(0.0);
            self.ring.written.store(written + BLOCK as u64, Ordering::Release);
        }
        self.ring.done.store(true, Ordering::Release);
    }

    /// Notes the step being made, if it's not the one noted last, to be reported once it's heard: when it begins, or
    /// at frame `from` when it changed partway.
    fn mark(&mut self, from: f64) {
        let place = self.player.place();
        if let Some(p) = place.filter(|_| place != self.last) {
            self.marks.push_back((p.began.max(from), p));
        }
        self.last = place;
    }

    /// Sends the metronome the beats up to where the sound is made. They start over with the pattern.
    fn count_beats(&mut self) {
        let Some(place) = self.player.place().filter(|_| !self.once) else { return };
        let (made, every) = (self.player.clock() as f64, self.player.beat_frames());
        loop {
            let (pass, count) = self.beat;
            let at = pass + count as f64 * every;
            // A beat that falls on the very end of a pass is the next one's first.
            let end = if place.pass > pass { place.pass - 1.0 } else { made };
            if at < end {
                let click = Click { at: at.round() as u64, first_of_bar: count % 4 == 0 };
                let _ = self.clicks.try_send(click);
                if click.first_of_bar {
                    self.bars.push_back(click.at);
                }
                self.beat.1 += 1;
            } else if place.pass > pass {
                self.beat = (place.pass, 0);
            } else {
                return;
            }
        }
    }

    fn report(&mut self) {
        let heard = self.heard() as f64;
        let mut now = None;
        while self.marks.front().is_some_and(|(from, _)| *from <= heard) {
            now = self.marks.pop_front();
        }
        if let Some((_, p)) = now {
            let lasts = p.end - p.began;
            let at = ((heard - p.began) / lasts).clamp(0.0, 1.0);
            (self.emit)(PatternEvent { playing: true, step: p.step, at, seconds: lasts / self.rate as f64, once: self.once, message: None });
        }
    }
}
