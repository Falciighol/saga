//! Following your DAW's tempo: Saga listens to the MIDI clock a DAW sends (24 ticks a beat, with
//! start, stop and continue) and the project tempo follows it, so Sync and MIDI out play at the
//! DAW's tempo without anyone typing it in. On macOS Saga makes its own MIDI destination, "Saga",
//! which DAWs list as a MIDI output to send clock to; on Windows (or on a Mac, if you'd rather) it
//! listens on a port you pick, like one made with loopMIDI. Only clock is read, and it's all local
//! MIDI: nothing goes over the network.
//!
//! The tempo comes from the ticks' own timestamps (or from when they arrived, when a DAW stamps them
//! wrong), fitted over the last few beats, and is passed on only when it really moved, because each change re-renders a MIDI file that's playing. Whether
//! clock is coming in at all is reported too (`ClockStatus`), since a DAW sends it only while it
//! plays, and only once it's told to: without that, a DAW that isn't set up looks the same as one
//! that's stopped.

use crate::db::Db;
use crate::midi_out::{missing, OWN_PORT, PORT_NAME};
use crossbeam_channel::{bounded, unbounded, Receiver, RecvTimeoutError, Sender};
use parking_lot::Mutex;
use midir::{Ignore, MidiInput};
use serde::{Deserialize, Serialize};
use std::any::Any;
use std::collections::VecDeque;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// The setting that holds whether Saga follows a DAW's tempo, and where it listens, as JSON.
pub const MIDI_CLOCK_SETTING: &str = "midi_clock";
/// How long a command waits for the listening thread to answer.
const ANSWER_WITHIN: Duration = Duration::from_secs(3);
/// Clock that goes quiet this long stopped, for a DAW that doesn't send stop. Twice `GAP`, the
/// space between ticks at 10 BPM.
const QUIET: Duration = Duration::from_millis(500);

const NO_OWN_PORT: &str = "Windows can't make a MIDI port for Saga. Pick the port your DAW sends clock to, like one made with loopMIDI.";
const NOT_RESPONDING: &str = "Following your DAW's tempo isn't responding. Restart Saga to try again.";

/// Whether the project tempo follows a DAW, and where its clock comes in. Mirrors `MidiClock` in src/lib/types.ts.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MidiClock {
    /// The project tempo follows the MIDI clock that comes in.
    pub follow: bool,
    /// The port it comes in on, by name; null for the port Saga makes.
    pub port: Option<String>,
}

/// A tempo heard from a DAW, sent to the UI as `daw-tempo`. Mirrors `DawTempo` in src/lib/types.ts.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DawTempo {
    pub bpm: f64,
}

/// What Saga hears of the DAW's clock. Mirrors `ClockState` in src/lib/types.ts.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ClockState {
    /// Not listening: following is off, or the port couldn't be opened.
    #[default]
    Off,
    /// Listening, and no clock has come in yet.
    Waiting,
    /// Clock is coming in: the DAW is playing (or sends clock all the time).
    Running,
    /// Clock came in, then stopped.
    Stopped,
}

/// Whether the DAW's clock is coming in, and the tempo last heard in it, sent to the UI as
/// `daw-clock` when either changes. Mirrors `ClockStatus` in src/lib/types.ts.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClockStatus {
    pub state: ClockState,
    /// The tempo last passed on since Saga started listening; it stays when the DAW stops.
    pub bpm: Option<f64>,
}

/// Following a DAW's tempo as saved in Settings.
pub fn saved(db: &Db) -> MidiClock {
    db.get_setting(MIDI_CLOCK_SETTING).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

/// The ports clock can come in on, by name: other apps' outputs, loopback ports, MIDI interfaces.
/// Saga's own MIDI out port is left out, since it only sends.
pub fn ports() -> Vec<String> {
    let Ok(input) = MidiInput::new(PORT_NAME) else { return Vec::new() };
    let mut names: Vec<String> = Vec::new();
    for p in input.ports() {
        if let Ok(name) = input.port_name(&p) {
            if !(OWN_PORT && name == PORT_NAME) && !names.contains(&name) {
                names.push(name);
            }
        }
    }
    names
}

/// Whether `c` can work here, before it's saved: a port that's there. The mock backend's
/// `set_midi_clock` makes the same checks.
pub fn check(c: &MidiClock) -> Result<(), String> {
    if !c.follow {
        return Ok(());
    }
    match &c.port {
        None if !OWN_PORT => Err(NO_OWN_PORT.into()),
        Some(name) if !ports().contains(name) => Err(missing(name)),
        _ => Ok(()),
    }
}

// ---- the tempo ----

/// MIDI clock sends 24 ticks a beat.
const TICKS_PER_BEAT: usize = 24;
/// The tempo is fitted over the last four beats of ticks, which smooths out a clock passed through
/// another app and Windows' timestamps (whole milliseconds, a twentieth of a tick at 120 BPM).
const WINDOW: usize = 4 * TICKS_PER_BEAT + 1;
/// A whole tempo can go after two beats of ticks. One with hundredths waits for the full window,
/// where they can be trusted, so it never comes through as a near miss first.
const FIRST_AFTER: usize = 2 * TICKS_PER_BEAT + 1;
/// Ticks further apart than this (µs) mean the clock stopped without saying so: a DAW that doesn't
/// send stop, a cable pulled. The next ones start over. It's one tick at 10 BPM.
const GAP: u64 = 250_000;
/// When the last beat runs faster or slower than the fit by more than this fraction (or four times
/// its own error, on a ragged clock), the DAW changed tempo or is changing it: every tick before is
/// dropped and the new tempo is fitted on its own. So a change comes through once, about two beats
/// after it settles, instead of in steps as the window slides over it.
const DRIFT: f64 = 0.001;
/// Before the full window, a fit passes its tempo on only once its standard error is this small
/// (BPM). A ragged clock waits for the full window.
const SURE: f64 = 0.02;
/// How far the fitted tempo may wander over a beat (BPM, or twice the fit's error on a ragged clock)
/// and still count as settled. While it moves more, as the window slides over a change too small to
/// see in one beat or the DAW ramps its tempo, nothing is passed on: the change comes through once.
const STILL: f64 = 0.02;
/// A tempo this close to a whole BPM is that BPM: 120.02 is 120, as DAW tempos usually are. On a
/// ragged clock it's twice the fit's error, up to `SNAP_MAX`, so jitter doesn't show as 120.04.
const SNAP: f64 = 0.03;
const SNAP_MAX: f64 = 0.1;
/// A tempo is passed on again only when it moved a tenth of a BPM (or four times the fit's error, on
/// a ragged clock). Less is inaudible while auditioning, and jitter never makes it flicker.
const MOVE: f64 = 0.1;
/// Microseconds a tick lasts at 1 BPM: a minute over 24 ticks.
const TICK_AT_1_BPM: f64 = 60e6 / TICKS_PER_BEAT as f64;
/// No DAW plays faster than 999 BPM, so a faster fit is a clock that can't be read, never a tempo.
const FASTEST: f64 = 1000.0;
/// How long (µs) clock has to come in before its timestamps are checked against when it arrived.
/// Arrival is off by a millisecond or so, which over a quarter second is far inside `STAMPS_OFF_BY`.
const CHECK_OVER: u64 = 250_000;
/// Timestamps that run this many times faster or slower than the ticks arrive are in the wrong units.
const STAMPS_OFF_BY: f64 = 2.0;

/// A straight line through tick times from `from` on: the time a tick lasts, and the standard
/// error of that, both in microseconds. None with too few ticks, or ones that don't move forward.
fn fit(ticks: &VecDeque<u64>, from: usize) -> Option<(f64, f64)> {
    let n = ticks.len().checked_sub(from).filter(|&n| n >= 3)? as f64;
    let t0 = ticks[from];
    let times = || ticks.range(from..).map(move |&t| t.saturating_sub(t0) as f64).enumerate().map(|(i, t)| (i as f64, t));
    let mid = (n - 1.0) / 2.0;
    let mean = times().map(|(_, t)| t).sum::<f64>() / n;
    let sxx = n * (n * n - 1.0) / 12.0;
    let per_tick = times().map(|(i, t)| (i - mid) * (t - mean)).sum::<f64>() / sxx;
    if per_tick <= 0.0 {
        return None;
    }
    let squares: f64 = times().map(|(i, t)| (t - mean - per_tick * (i - mid)).powi(2)).sum();
    Some((per_tick, (squares / (n - 2.0) / sxx).sqrt()))
}

/// The tempo as it's passed on: a whole BPM when it's that close, otherwise to a hundredth.
fn shown(bpm: f64, error: f64) -> f64 {
    let whole = bpm.round();
    if (bpm - whole).abs() <= (2.0 * error).clamp(SNAP, SNAP_MAX) {
        whole
    } else {
        (bpm * 100.0).round() / 100.0
    }
}

/// Works out a DAW's tempo from its clock, and says when it changed.
#[derive(Debug, Default)]
struct TempoFinder {
    /// Tick times in microseconds, oldest first: the last `WINDOW` at most.
    ticks: VecDeque<u64>,
    /// The tempo fitted at each of the last beat's ticks, oldest first.
    fitted: VecDeque<f64>,
    /// The tempo last passed on in this run of the clock.
    sent: Option<f64>,
    /// Ticks since a tempo was passed on.
    since: usize,
}

impl TempoFinder {
    /// Takes a clock message at `micros`: `0xF8` a tick, `0xFA` start, `0xFB` continue, `0xFC`
    /// stop. Returns the tempo to pass on, when there's a new one.
    fn message(&mut self, micros: u64, status: u8) -> Option<f64> {
        match status {
            0xF8 => self.tick(micros),
            0xFA..=0xFC => {
                self.restart();
                None
            }
            _ => None,
        }
    }

    /// Starts over. The next run's tempo is passed on even if it's the one sent before, since the
    /// project tempo may have been changed by hand in between.
    fn restart(&mut self) {
        *self = TempoFinder::default();
    }

    fn tick(&mut self, micros: u64) -> Option<f64> {
        if self.ticks.back().is_some_and(|&last| micros < last || micros - last > GAP) {
            self.restart();
        }
        self.ticks.push_back(micros);
        if self.ticks.len() > WINDOW {
            self.ticks.pop_front();
        }
        self.since += 1;
        if self.ticks.len() < FIRST_AFTER {
            return None;
        }
        let (per_tick, error) = fit(&self.ticks, 0)?;
        let (last_beat, beat_error) = fit(&self.ticks, self.ticks.len() - TICKS_PER_BEAT - 1)?;
        if (last_beat / per_tick - 1.0).abs() > DRIFT.max(4.0 * beat_error / last_beat) {
            // A new tempo: fit it on its own from here.
            self.ticks.drain(..self.ticks.len() - 1);
            self.fitted.clear();
            return None;
        }
        let bpm = TICK_AT_1_BPM / per_tick;
        if bpm > FASTEST {
            return None;
        }
        let error = bpm * error / per_tick;
        self.fitted.push_back(bpm);
        let wandered = if self.fitted.len() > TICKS_PER_BEAT { (bpm - self.fitted.pop_front()?).abs() } else { 0.0 };
        let value = shown(bpm, error);
        let full = self.ticks.len() == WINDOW;
        if (!full && (error > SURE || value.fract() != 0.0)) || wandered > STILL.max(2.0 * error) {
            return None;
        }
        // At most once a beat, so a slow drift doesn't re-render a playing MIDI file at every tick.
        if self.sent.is_some_and(|sent| (bpm - sent).abs() < MOVE.max(4.0 * error) || self.since < TICKS_PER_BEAT) {
            return None;
        }
        self.sent = Some(value);
        self.since = 0;
        Some(value)
    }
}

/// Which time a port's ticks are fitted at: their own timestamps, which are exact when a DAW sets
/// them right (Logic's are within a few µs), or when they arrived. Some DAWs stamp clock in the
/// wrong units: FL Studio on a Mac gives Core MIDI milliseconds where it wants host time, so its
/// ticks look 24,000 times closer than they are. So the stamps are checked once against arrival,
/// after `CHECK_OVER` of clock, and until then nothing is fitted.
#[derive(Debug, Default)]
struct Stamps {
    /// The first message's stamp and arrival, both in µs.
    first: Option<(u64, u64)>,
    /// Whether the stamps keep time, once that's known.
    trusted: Option<bool>,
}

impl Stamps {
    /// The time to fit a message at, or None while the stamps are still being checked.
    fn time(&mut self, stamp: u64, arrived: u64) -> Option<u64> {
        if self.trusted.is_none() {
            let (first_stamp, first_arrived) = *self.first.get_or_insert((stamp, arrived));
            let span = arrived.saturating_sub(first_arrived);
            if span < CHECK_OVER {
                return None;
            }
            let rate = stamp.saturating_sub(first_stamp) as f64 / span as f64;
            let trusted = (1.0 / STAMPS_OFF_BY..=STAMPS_OFF_BY).contains(&rate);
            if !trusted {
                eprintln!("saga: the DAW's clock timestamps run {rate:.6} times real time; timing ticks by when they arrive");
            }
            self.trusted = Some(trusted);
        }
        Some(if self.trusted == Some(true) { stamp } else { arrived })
    }
}

// ---- listening ----

enum In {
    /// A clock message from the port: its time in µs as the port stamped it and as it arrived, and
    /// which listening it came from (one that ended may still have a few on their way).
    Clock { serial: u64, micros: u64, arrived: u64, status: u8 },
    /// A new choice. Answers whether it could start listening; without anyone to answer, problems
    /// are logged.
    Settings(MidiClock, Option<Sender<Result<(), String>>>),
    Quit(Sender<()>),
}

/// Where a port's messages go: on to the listening thread, if they're clock.
#[derive(Clone)]
pub struct Feed {
    tx: Sender<In>,
    serial: u64,
    /// Arrival times count from here.
    epoch: Instant,
}

impl Feed {
    /// Passes on a message the port stamped `micros`, if it's clock, noting when it arrived.
    pub fn message(&self, micros: u64, bytes: &[u8]) {
        self.message_at(micros, self.epoch.elapsed().as_micros() as u64, bytes);
    }

    /// `message`, arrived at `arrived` µs.
    fn message_at(&self, micros: u64, arrived: u64, bytes: &[u8]) {
        if let Some(&status @ (0xF8 | 0xFA..=0xFC)) = bytes.first() {
            let _ = self.tx.send(In::Clock { serial: self.serial, micros, arrived, status });
        }
    }
}

/// Listens while it's kept, and stops when it's dropped.
pub type Listening = Box<dyn Any + Send>;
/// Starts listening on a port (Saga's own with `None`, otherwise the one with that name).
pub type Listen = Arc<dyn Fn(Option<&str>, Feed) -> Result<Listening, String> + Send + Sync>;
/// Takes a tempo heard from the DAW to the UI.
pub type OnTempo = Arc<dyn Fn(f64) + Send + Sync>;
/// Takes a change in what's heard of the DAW's clock to the UI.
pub type OnStatus = Arc<dyn Fn(ClockStatus) + Send + Sync>;

/// Listens on real ports through midir.
fn listen(port: Option<&str>, feed: Feed) -> Result<Listening, String> {
    let mut input = MidiInput::new(PORT_NAME).map_err(|e| format!("Couldn't start MIDI: {e}"))?;
    // Clock is all Saga reads, so system exclusive and active sensing never get this far.
    input.ignore(Ignore::SysexAndActiveSense);
    let forward = move |micros: u64, bytes: &[u8], _: &mut ()| feed.message(micros, bytes);
    let Some(name) = port else { return own_port(input, forward) };
    let found = input.ports().into_iter().find(|p| input.port_name(p).ok().as_deref() == Some(name));
    let port = found.ok_or_else(|| missing(name))?;
    let conn = input.connect(&port, PORT_NAME, forward, ()).map_err(|e| format!("Couldn't listen to the MIDI port “{name}”: {e}"))?;
    Ok(Box::new(conn))
}

#[cfg(unix)]
fn own_port(input: MidiInput, forward: impl FnMut(u64, &[u8], &mut ()) + Send + 'static) -> Result<Listening, String> {
    use midir::os::unix::VirtualInput;
    let conn = input.create_virtual(PORT_NAME, forward, ()).map_err(|e| format!("Couldn't make Saga's MIDI port: {e}"))?;
    Ok(Box::new(conn))
}

#[cfg(not(unix))]
fn own_port(_: MidiInput, _: impl FnMut(u64, &[u8], &mut ()) + Send + 'static) -> Result<Listening, String> {
    Err(NO_OWN_PORT.into())
}

/// Following a DAW's tempo, for the commands. The port and the tempo finder live on their own
/// thread (`saga-midi-clock`), which nothing wakes until following is turned on.
#[derive(Clone)]
pub struct ClockIn {
    tx: Sender<In>,
    status: Arc<Mutex<ClockStatus>>,
}

impl ClockIn {
    pub fn start(on_tempo: OnTempo, on_status: OnStatus) -> ClockIn {
        ClockIn::start_with(on_tempo, on_status, Arc::new(listen))
    }

    pub fn start_with(on_tempo: OnTempo, on_status: OnStatus, listen: Listen) -> ClockIn {
        let (tx, rx) = unbounded();
        let status = Arc::new(Mutex::new(ClockStatus::default()));
        let thread = ClockThread {
            settings: MidiClock::default(),
            listen,
            listening: None,
            serial: 0,
            epoch: Instant::now(),
            stamps: Stamps::default(),
            finder: TempoFinder::default(),
            on_tempo,
            on_status,
            status: status.clone(),
            tx: tx.clone(),
        };
        if let Err(e) = std::thread::Builder::new().name("saga-midi-clock".into()).spawn(move || thread.run(rx)) {
            eprintln!("saga: couldn't start following the DAW's tempo: {e}");
        }
        ClockIn { tx, status }
    }

    /// What's heard of the DAW's clock right now, for Settings as it opens.
    pub fn status(&self) -> ClockStatus {
        *self.status.lock()
    }

    /// Takes up a new choice: stops listening on the old port, and starts on the new one (making
    /// Saga's own at once, so DAWs can list it). Says why the port can't work.
    pub fn configure(&self, c: MidiClock) -> Result<(), String> {
        let (tx, rx) = bounded(1);
        self.tx.send(In::Settings(c, Some(tx))).map_err(|_| NOT_RESPONDING.to_string())?;
        rx.recv_timeout(ANSWER_WITHIN).map_err(|_| NOT_RESPONDING.to_string())?
    }

    /// `configure` without waiting, for startup.
    pub fn configure_later(&self, c: MidiClock) {
        let _ = self.tx.send(In::Settings(c, None));
    }

    /// Stops listening before Saga quits, waiting a moment for it.
    pub fn quit(&self) {
        let (tx, rx) = bounded(1);
        if self.tx.send(In::Quit(tx)).is_ok() {
            let _ = rx.recv_timeout(Duration::from_millis(500));
        }
    }
}

struct ClockThread {
    settings: MidiClock,
    listen: Listen,
    listening: Option<Listening>,
    /// Counts listenings, so messages from one that ended are told apart.
    serial: u64,
    epoch: Instant,
    /// Whether this listening's timestamps can be trusted.
    stamps: Stamps,
    finder: TempoFinder,
    on_tempo: OnTempo,
    on_status: OnStatus,
    /// Shared with `ClockIn::status`; only this thread changes it.
    status: Arc<Mutex<ClockStatus>>,
    /// For the feeds of the ports it listens on.
    tx: Sender<In>,
}

impl ClockThread {
    fn run(mut self, rx: Receiver<In>) {
        // Timing comes from the port's timestamps, not from when this thread gets to a tick.
        crate::indexer::lower_thread_priority();
        loop {
            // While clock comes in, its going quiet is a stop too.
            let message = if self.status.lock().state == ClockState::Running {
                match rx.recv_timeout(QUIET) {
                    Ok(m) => m,
                    Err(RecvTimeoutError::Timeout) => {
                        self.report(|s| s.state = ClockState::Stopped);
                        continue;
                    }
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            } else {
                match rx.recv() {
                    Ok(m) => m,
                    Err(_) => return,
                }
            };
            match message {
                In::Clock { serial, micros, arrived, status } => {
                    if serial != self.serial || self.listening.is_none() {
                        continue;
                    }
                    let bpm = self.stamps.time(micros, arrived).and_then(|time| self.finder.message(time, status));
                    if let Some(bpm) = bpm {
                        (self.on_tempo)(bpm);
                    }
                    let state = if status == 0xFC { ClockState::Stopped } else { ClockState::Running };
                    self.report(|s| {
                        s.state = state;
                        s.bpm = bpm.or(s.bpm);
                    });
                }
                In::Settings(c, answer) => {
                    let result = self.set(c);
                    match answer {
                        Some(a) => {
                            let _ = a.send(result);
                        }
                        None => {
                            if let Err(e) = result {
                                eprintln!("saga: following the DAW's tempo: {e}");
                            }
                        }
                    }
                }
                In::Quit(done) => {
                    self.listening = None;
                    let _ = done.send(());
                    return;
                }
            }
        }
    }

    /// Changes the status with `change`, and tells the UI when that changed anything.
    fn report(&self, change: impl FnOnce(&mut ClockStatus)) {
        let mut status = self.status.lock();
        let before = *status;
        change(&mut status);
        let after = *status;
        drop(status);
        if after != before {
            (self.on_status)(after);
        }
    }

    fn set(&mut self, c: MidiClock) -> Result<(), String> {
        if c == self.settings && self.listening.is_some() == c.follow {
            return Ok(());
        }
        // The old port goes first, so Saga's own can be made again under the same name.
        self.listening = None;
        self.serial += 1;
        self.finder = TempoFinder::default();
        self.stamps = Stamps::default();
        self.settings = c;
        let result = if self.settings.follow {
            let feed = Feed { tx: self.tx.clone(), serial: self.serial, epoch: self.epoch };
            (self.listen)(self.settings.port.as_deref(), feed).map(|l| self.listening = Some(l))
        } else {
            Ok(())
        };
        // A new port starts from nothing heard: the DAW may not send to it yet.
        let state = if self.listening.is_some() { ClockState::Waiting } else { ClockState::Off };
        self.report(|s| *s = ClockStatus { state, bpm: None });
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A DAW's clock: ticks stamped in microseconds, each off by up to `jitter` µs either way (the
    /// same every run), in whole milliseconds with `whole_ms` as Windows stamps them.
    struct Daw {
        at: f64,
        seed: u64,
        jitter: f64,
        whole_ms: bool,
    }

    impl Daw {
        fn new(jitter: f64, whole_ms: bool) -> Daw {
            Daw { at: 5_000_000.0, seed: 0x9E37_79B9_7F4A_7C15, jitter, whole_ms }
        }

        fn stamp(&mut self) -> u64 {
            self.seed ^= self.seed << 13;
            self.seed ^= self.seed >> 7;
            self.seed ^= self.seed << 17;
            let noise = ((self.seed % 2001) as f64 / 1000.0 - 1.0) * self.jitter;
            let t = (self.at + noise) as u64;
            if self.whole_ms {
                t / 1000 * 1000
            } else {
                t
            }
        }

        /// Plays `beats` beats going from `from` to `to` BPM, and returns the tempos passed on.
        fn ramp(&mut self, f: &mut TempoFinder, from: f64, to: f64, beats: f64) -> Vec<f64> {
            let ticks = (beats * TICKS_PER_BEAT as f64).round() as usize;
            let mut sent = Vec::new();
            for i in 0..ticks {
                self.at += TICK_AT_1_BPM / (from + (to - from) * i as f64 / ticks as f64);
                let t = self.stamp();
                sent.extend(f.message(t, 0xF8));
            }
            sent
        }

        fn play(&mut self, f: &mut TempoFinder, bpm: f64, beats: f64) -> Vec<f64> {
            self.ramp(f, bpm, bpm, beats)
        }

        fn send(&mut self, f: &mut TempoFinder, status: u8) -> Option<f64> {
            let t = self.stamp();
            f.message(t, status)
        }
    }

    /// Clean, a little ragged, and passed through loopMIDI with Windows' millisecond stamps.
    const CLOCKS: [(f64, bool); 3] = [(0.0, false), (300.0, false), (1000.0, true)];

    #[test]
    fn a_steady_clock_gives_one_tempo_however_ragged() {
        for (jitter, whole_ms) in CLOCKS {
            for bpm in [60.0, 90.0, 120.0, 128.0, 174.0, 240.0] {
                let mut f = TempoFinder::default();
                let sent = Daw::new(jitter, whole_ms).play(&mut f, bpm, 64.0);
                assert_eq!(sent, vec![bpm], "{bpm} BPM, jitter {jitter} µs");
            }
        }
    }

    #[test]
    fn waits_two_beats_then_snaps_to_a_whole_tempo_when_its_that_close() {
        let mut f = TempoFinder::default();
        let mut daw = Daw::new(0.0, false);
        assert!(daw.play(&mut f, 120.0, 2.0).is_empty(), "two beats are 48 ticks; the fit wants the 49th");
        assert_eq!(daw.play(&mut f, 120.0, 1.0 / 24.0), vec![120.0]);
        // A hair off is the whole tempo; further off is kept to a hundredth.
        assert_eq!(Daw::new(0.0, false).play(&mut TempoFinder::default(), 119.98, 8.0), vec![120.0]);
        assert_eq!(Daw::new(0.0, false).play(&mut TempoFinder::default(), 123.45, 8.0), vec![123.45]);
        assert_eq!(Daw::new(0.0, false).play(&mut TempoFinder::default(), 89.9, 8.0), vec![89.9]);
    }

    #[test]
    fn a_fractional_tempo_on_a_ragged_clock_settles_to_a_hundredth() {
        for (jitter, whole_ms) in CLOCKS {
            let mut f = TempoFinder::default();
            let sent = Daw::new(jitter, whole_ms).play(&mut f, 123.45, 32.0);
            assert!(sent.len() == 1 && (sent[0] - 123.45).abs() <= 0.02, "{sent:?}, jitter {jitter} µs");
        }
    }

    #[test]
    fn a_new_tempo_is_followed_within_a_few_beats_and_sent_once() {
        for (jitter, whole_ms) in CLOCKS {
            for (from, to) in [(120.0, 90.0f64), (90.0, 140.0), (128.0, 130.0), (120.0, 121.0), (120.0, 120.25)] {
                let mut f = TempoFinder::default();
                let mut daw = Daw::new(jitter, whole_ms);
                assert_eq!(daw.play(&mut f, from, 8.0), vec![from]);
                // A big change to a whole tempo shows two beats after it happens. A small one takes a
                // little longer to tell, and one with hundredths waits for the full four beats, as
                // does everything on the roughest clock. That one can't tell the last few hundredths
                // of a small change from its jitter, so it lands within `MOVE`.
                let big = to.fract() == 0.0 && (to / from - 1.0f64).abs() > 0.01;
                let beats = if big { 3.0 } else { 5.0 } + if whole_ms { 2.0 } else { 0.0 };
                let near = |b: &f64| (b - to).abs() <= if whole_ms { MOVE } else { 0.02 };
                let mut sent = daw.play(&mut f, to, beats);
                assert!(sent.last().is_some_and(near), "{from} → {to}, jitter {jitter} µs: {sent:?}");
                sent.extend(daw.play(&mut f, to, 32.0));
                let landed = if whole_ms { near(&sent[0]) } else { sent[0] == to };
                assert!(sent.len() == 1 && landed, "{from} → {to}, jitter {jitter} µs: {sent:?}");
            }
        }
    }

    #[test]
    fn a_tempo_ramp_comes_through_once_it_lands() {
        for (jitter, whole_ms) in CLOCKS {
            let mut f = TempoFinder::default();
            let mut daw = Daw::new(jitter, whole_ms);
            daw.play(&mut f, 120.0, 8.0);
            // Four bars from 120 to 140: nothing re-renders on the way.
            assert_eq!(daw.ramp(&mut f, 120.0, 140.0, 16.0), Vec::<f64>::new(), "jitter {jitter} µs");
            // On the roughest clock the window has to slide right past the ramp first.
            let beats = if whole_ms { 7.0 } else { 3.0 };
            assert_eq!(daw.play(&mut f, 140.0, beats), vec![140.0], "jitter {jitter} µs");
            // A slow drift still comes through, at most once a beat and only ever onwards.
            let sent = daw.ramp(&mut f, 140.0, 141.0, 32.0);
            assert!(sent.len() <= 32 && sent.windows(2).all(|w| w[1] > w[0]), "jitter {jitter} µs: {sent:?}");
        }
    }

    #[test]
    fn stop_and_start_send_the_tempo_again_and_a_gap_starts_over() {
        let mut f = TempoFinder::default();
        let mut daw = Daw::new(300.0, false);
        assert_eq!(daw.send(&mut f, 0xFA), None);
        assert_eq!(daw.play(&mut f, 120.0, 8.0), vec![120.0]);
        assert_eq!(daw.send(&mut f, 0xFC), None);
        // The DAW plays again at the same tempo: it's sent again, in case the project tempo was
        // changed by hand while it was stopped.
        daw.at += 3e6;
        assert_eq!(daw.send(&mut f, 0xFB), None);
        assert_eq!(daw.play(&mut f, 120.0, 8.0), vec![120.0]);
        // Stopped without a word and started again at another tempo: the old ticks don't mix in.
        daw.at += 2e6;
        assert_eq!(daw.play(&mut f, 100.0, 8.0), vec![100.0]);
        // A clock that jumps back in time (a port opened again) starts over too.
        daw.at -= 10e6;
        assert_eq!(daw.play(&mut f, 100.0, 8.0), vec![100.0]);
        // Anything that isn't clock is ignored.
        assert_eq!(f.message(1, 0x90), None);
    }

    #[test]
    fn stamps_in_the_wrong_units_are_timed_by_when_ticks_arrive() {
        // A port's stamps in µs, from the true time of a tick: right, a little ahead of arrival as
        // Logic's are, whole milliseconds read as Apple silicon host time (24 MHz) as FL Studio's
        // are, and nanoseconds read the same way.
        let senders: [(&str, fn(f64) -> u64, bool); 4] = [
            ("exact", |t| t as u64, true),
            ("ahead", |t| t as u64 + 80, true),
            ("milliseconds", |t| ((t / 1000.0).floor() * 125.0 / 3.0 / 1000.0) as u64, false),
            ("nanoseconds", |t| (t * 125.0 / 3.0) as u64, false),
        ];
        for (sender, stamp, trusted) in senders {
            let (mut stamps, mut finder, mut sent) = (Stamps::default(), TempoFinder::default(), Vec::new());
            // Arrival is a millisecond out either way, as a busy thread gets to it.
            let mut daw = Daw::new(1000.0, false);
            for i in 0..16 * TICKS_PER_BEAT {
                let at = 5_000_000.0 + i as f64 * TICK_AT_1_BPM / 124.0;
                daw.at = at;
                if let Some(time) = stamps.time(stamp(at), daw.stamp()) {
                    sent.extend(finder.message(time, 0xF8));
                }
            }
            assert_eq!(stamps.trusted, Some(trusted), "{sender}");
            assert_eq!(sent, vec![124.0], "{sender}");
        }
        // Nothing is fitted before the stamps are checked, and a clock too fast to be one is no tempo.
        assert_eq!(Stamps::default().time(5, CHECK_OVER - 1), None);
        assert_eq!(Daw::new(0.0, false).play(&mut TempoFinder::default(), 2e6, 8.0), Vec::<f64>::new());
    }

    #[test]
    fn a_fit_sees_through_jitter() {
        let ticks: VecDeque<u64> = (0..97).map(|i| 1_000 + i * 20_000 + if i % 2 == 0 { 500 } else { 0 }).collect();
        let (per_tick, error) = fit(&ticks, 0).unwrap();
        assert!((per_tick - 20_000.0).abs() < 1.0, "{per_tick}");
        assert!(error > 0.0 && error < 5.0, "{error}");
        assert_eq!(fit(&ticks, 95), None, "two ticks aren't a fit");
        assert_eq!(fit(&VecDeque::from([5, 5, 5]), 0), None, "nor are ticks that don't move");
    }

    #[test]
    fn ports_are_checked_before_saving() {
        let on = |port: Option<&str>| MidiClock { follow: true, port: port.map(String::from) };
        assert_eq!(check(&on(None)).is_ok(), OWN_PORT);
        assert!(check(&on(Some("No port has this name"))).unwrap_err().contains("No port has this name"));
        // Off, a missing port is fine: it's only remembered.
        assert!(check(&MidiClock { follow: false, ..on(Some("No port has this name")) }).is_ok());
        assert_eq!(serde_json::to_value(MidiClock::default()).unwrap(), serde_json::json!({ "follow": false, "port": null }));
        assert_eq!(serde_json::to_value(DawTempo { bpm: 124.0 }).unwrap(), serde_json::json!({ "bpm": 124.0 }));
    }

    #[test]
    fn the_thread_follows_only_while_on_and_only_the_port_it_listens_to() {
        let feeds = Arc::new(Mutex::new(Vec::<(Option<String>, Feed)>::new()));
        let f2 = feeds.clone();
        let fake: Listen = Arc::new(move |port: Option<&str>, feed: Feed| {
            if port == Some("Gone") {
                return Err(missing("Gone"));
            }
            f2.lock().push((port.map(String::from), feed));
            Ok(Box::new(()) as Listening)
        });
        let (tx, tempos) = unbounded();
        let clock = ClockIn::start_with(Arc::new(move |bpm| tx.send(bpm).unwrap()), Arc::new(|_| {}), fake);
        let beats = |feed: &Feed, bpm: f64, beats: usize| {
            for i in 0..beats * TICKS_PER_BEAT {
                let t = 1_000_000 + (i as f64 * TICK_AT_1_BPM / bpm) as u64;
                feed.message_at(t, t, &[0xF8]);
            }
        };

        clock.configure(MidiClock { follow: false, port: None }).unwrap();
        assert!(feeds.lock().is_empty(), "nothing listens while it's off");
        clock.configure(MidiClock { follow: true, port: None }).unwrap();
        let own = feeds.lock()[0].clone();
        assert_eq!(own.0, None, "Saga's own port");
        // Notes and other messages pass by.
        own.1.message(0, &[0x90, 60, 100]);
        beats(&own.1, 124.0, 3);
        assert_eq!(tempos.recv_timeout(Duration::from_secs(2)), Ok(124.0));

        // Moving to another port, the old one's stragglers are ignored.
        clock.configure(MidiClock { follow: true, port: Some("loopMIDI Port".into()) }).unwrap();
        let picked = feeds.lock()[1].clone();
        assert_eq!(picked.0.as_deref(), Some("loopMIDI Port"));
        beats(&own.1, 90.0, 3);
        beats(&picked.1, 100.0, 3);
        assert_eq!(tempos.recv_timeout(Duration::from_secs(2)), Ok(100.0));

        // Off, nothing more is passed on.
        clock.configure(MidiClock { follow: false, port: Some("loopMIDI Port".into()) }).unwrap();
        beats(&picked.1, 140.0, 3);
        // A port that can't be listened to says why.
        assert!(clock.configure(MidiClock { follow: true, port: Some("Gone".into()) }).unwrap_err().contains("“Gone”"));
        clock.quit();
        assert!(tempos.try_recv().is_err());
    }

    #[test]
    fn says_whether_clock_comes_in_and_keeps_the_tempo_when_it_stops() {
        let feeds = Arc::new(Mutex::new(Vec::<Feed>::new()));
        let f2 = feeds.clone();
        let fake: Listen = Arc::new(move |port: Option<&str>, feed: Feed| {
            if port == Some("Gone") {
                return Err(missing("Gone"));
            }
            f2.lock().push(feed);
            Ok(Box::new(()) as Listening)
        });
        let (tx, statuses) = unbounded();
        let clock = ClockIn::start_with(Arc::new(|_| {}), Arc::new(move |s| tx.send(s).unwrap()), fake);
        let next = || statuses.recv_timeout(Duration::from_secs(2)).unwrap();
        let status = |state, bpm| ClockStatus { state, bpm };
        assert_eq!(clock.status(), status(ClockState::Off, None));

        // Listening, with nothing sent yet: the DAW isn't set up, or isn't playing.
        clock.configure(MidiClock { follow: true, port: None }).unwrap();
        assert_eq!(next(), status(ClockState::Waiting, None));
        assert_eq!(clock.status(), status(ClockState::Waiting, None));
        let feed = feeds.lock()[0].clone();
        // The first tick says it's coming in; the tempo follows a couple of beats later.
        feed.message_at(1_000_000, 1_000_000, &[0xFA]);
        assert_eq!(next(), status(ClockState::Running, None));
        for i in 0..3 * TICKS_PER_BEAT as u64 {
            let t = 1_000_000 + i * 25_000;
            feed.message_at(t, t, &[0xF8]);
        }
        assert_eq!(next(), status(ClockState::Running, Some(100.0)));
        // Stop keeps the tempo, and so does clock that just goes quiet.
        feed.message_at(3_000_000, 3_000_000, &[0xFC]);
        assert_eq!(next(), status(ClockState::Stopped, Some(100.0)));
        feed.message_at(4_000_000, 4_000_000, &[0xF8]);
        assert_eq!(next(), status(ClockState::Running, Some(100.0)));
        assert_eq!(statuses.recv_timeout(QUIET * 4), Ok(status(ClockState::Stopped, Some(100.0))));

        // Another port starts from nothing heard, and one that can't be opened isn't listened to.
        clock.configure(MidiClock { follow: true, port: Some("loopMIDI Port".into()) }).unwrap();
        assert_eq!(next(), status(ClockState::Waiting, None));
        assert!(clock.configure(MidiClock { follow: true, port: Some("Gone".into()) }).is_err());
        assert_eq!(next(), status(ClockState::Off, None));
        // Turning it off from there changes nothing that's heard.
        clock.configure(MidiClock { follow: false, port: None }).unwrap();
        clock.quit();
        assert!(statuses.try_recv().is_err(), "a status is sent only when it changes");
    }

    /// Makes Saga's real Core MIDI port and sends it a clock the way a DAW does. Ignored because it
    /// needs the Mac's MIDI server: `cargo test --lib midi_clock -- --ignored`.
    #[test]
    #[ignore]
    #[cfg(target_os = "macos")]
    fn a_clock_sent_to_sagas_own_port_sets_the_tempo() {
        use std::time::Instant;
        let (tx, tempos) = unbounded();
        let clock = ClockIn::start(Arc::new(move |bpm| tx.send(bpm).unwrap()), Arc::new(|_| {}));
        clock.configure(MidiClock { follow: true, port: None }).unwrap();
        let daw = midir::MidiOutput::new("Saga test DAW").unwrap();
        let ports = daw.ports();
        let port = ports.iter().find(|p| daw.port_name(p).ok().as_deref() == Some(PORT_NAME)).expect("DAWs list Saga's port as a MIDI output");
        let mut conn = daw.connect(port, "clock").unwrap();
        // Ticks on a schedule, so a sleep that runs late doesn't push the ones after it.
        let mut run = |bpm: f64, beats: u32| {
            conn.send(&[0xFA]).unwrap();
            let (start, tick) = (Instant::now(), Duration::from_secs_f64(60.0 / bpm / TICKS_PER_BEAT as f64));
            for i in 1..=beats * TICKS_PER_BEAT as u32 {
                std::thread::sleep((start + tick * i).saturating_duration_since(Instant::now()));
                conn.send(&[0xF8]).unwrap();
            }
            conn.send(&[0xFC]).unwrap();
        };
        run(125.0, 6);
        assert_eq!(tempos.recv_timeout(Duration::from_secs(1)), Ok(125.0));
        run(98.0, 6);
        assert_eq!(tempos.recv_timeout(Duration::from_secs(1)), Ok(98.0));
        assert!(tempos.try_recv().is_err(), "one tempo a run");
        clock.quit();
    }
}
