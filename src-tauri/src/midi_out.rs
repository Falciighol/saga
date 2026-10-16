//! MIDI out: a MIDI file sent to another app instead of played on Saga's own sounds, so you hear it
//! on the instrument of your DAW's selected track. On macOS Saga makes its own port, "Saga", which
//! DAWs list as a MIDI input; on Windows (or on a Mac, if you'd rather) it sends to a port you pick,
//! like one made with loopMIDI. Messages are timed on their own thread (`saga-midi-out`), never in
//! the audio callback, and the audio device isn't opened while a file goes out. Every note held is
//! let go on pause, seek, stop, a port change and quitting, so nothing hangs in the DAW.

use crate::db::Db;
use crate::midi::{shift, Clip, Drums, PLAYED_CONTROLLERS};
use crossbeam_channel::{bounded, unbounded, Receiver, RecvTimeoutError, Sender};
use midir::{MidiOutput as Midir, MidiOutputConnection};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// The setting that holds the MIDI out choice, as JSON.
pub const MIDI_OUTPUT_SETTING: &str = "midi_output";
/// The name of the port Saga makes, and of its MIDI client. Following the DAW's tempo (`midi_clock`)
/// makes a port to listen on under the same name, as a hardware device's in and out share one. Mirrors
/// `OWN_PORT_NAME` in src/store/midiOut.ts.
pub const PORT_NAME: &str = "Saga";
/// Whether Saga can make its own port. Core MIDI can; Windows' MIDI API can't, so there the port
/// comes from another app (loopMIDI, or the loopback ports of Windows MIDI Services).
pub const OWN_PORT: bool = cfg!(unix);
/// A picked port is opened on first send and closed after this long with nothing going out, like
/// the audio device, so Saga never keeps a synth's port from a DAW that wants it.
const RELEASE_PORT_AFTER: Duration = Duration::from_secs(90);
/// How long the test chord sounds.
const TEST_LENGTH: Duration = Duration::from_millis(700);
/// Note-ons more than this many seconds late are dropped rather than sent in a burst (after the
/// computer slept, say). Note-offs and controllers always go, so nothing is left hanging.
const TOO_LATE: f64 = 0.5;
/// Messages due within this many seconds go out together, so the thread never wakes a hair early
/// (rounding the time to wait) and spins until they're due.
const EARLY: f64 = 0.0005;
/// How long a command waits for the MIDI thread to answer.
const ANSWER_WITHIN: Duration = Duration::from_secs(3);

const NO_OWN_PORT: &str = "Windows can't make a MIDI port for Saga. Pick a port to send to, like one made with loopMIDI.";
const NOT_RESPONDING: &str = "MIDI out isn't responding. Restart Saga to try again.";

/// Where MIDI files play. Mirrors `MidiOutput` in src/lib/types.ts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MidiOutput {
    /// MIDI files go out through a port instead of playing on Saga's sounds.
    pub enabled: bool,
    /// The port they go to, by name; null for the port Saga makes.
    pub port: Option<String>,
    /// 1–16 sends every message on that channel; null keeps the file's own channels.
    pub channel: Option<u8>,
}

impl Default for MidiOutput {
    fn default() -> Self {
        // Channel 1 is what a DAW track, a synth or a drum rack listens to unless told otherwise.
        MidiOutput { enabled: false, port: None, channel: Some(1) }
    }
}

/// The MIDI out choice saved in Settings.
pub fn saved(db: &Db) -> MidiOutput {
    db.get_setting(MIDI_OUTPUT_SETTING).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

/// The ports MIDI can go out to, by name: other apps' inputs, synths, loopback ports. The port Saga
/// makes to hear a DAW's clock (see `midi_clock`) is left out, since it only listens.
pub fn ports() -> Vec<String> {
    let Ok(out) = Midir::new(PORT_NAME) else { return Vec::new() };
    let mut names: Vec<String> = Vec::new();
    for p in out.ports() {
        if let Ok(name) = out.port_name(&p) {
            if !(OWN_PORT && name == PORT_NAME) && !names.contains(&name) {
                names.push(name);
            }
        }
    }
    names
}

/// Whether `o` can work here, before it's saved: a channel MIDI has, and a port that's there. The mock
/// backend's `set_midi_output` makes the same checks.
pub fn check(o: &MidiOutput) -> Result<(), String> {
    if o.channel.is_some_and(|c| !(1..=16).contains(&c)) {
        return Err("MIDI channels go from 1 to 16".into());
    }
    if !o.enabled {
        return Ok(());
    }
    match &o.port {
        None if !OWN_PORT => Err(NO_OWN_PORT.into()),
        Some(name) if !ports().contains(name) => Err(missing(name)),
        _ => Ok(()),
    }
}

pub(crate) fn missing(name: &str) -> String {
    format!("Couldn't find the MIDI port “{name}”. Is it connected, and is the app that makes it running?")
}

// ---- what goes out ----

/// One message of a part, `beat`s from the start of the file.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Message {
    beat: f64,
    bytes: [u8; 3],
    len: u8,
}

impl Message {
    fn bytes(&self) -> &[u8] {
        &self.bytes[..self.len as usize]
    }
}

/// A MIDI file ready to send: its messages in the order they go out, and its length in beats.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Part {
    messages: Vec<Message>,
    beats: f64,
}

/// What sending `clip` sends: melodic notes moved by `semitones` (drums never are), every message
/// on `channel` (1–16) or on the file's own channels, and each note let go by the end of the clip,
/// so a loop starts clean. On one beat, note-offs go first, then controllers, then note-ons: a
/// pedal lifted as the chord changes lets go of the old chord, not the new one.
pub fn part(clip: &Clip, drums: Drums, semitones: i32, channel: Option<u8>) -> Part {
    let ch = |own: u8| channel.map_or(own & 0x0F, |c| c.clamp(1, 16) - 1);
    let beats = clip.beats;
    let mut out: Vec<(u8, Message)> = Vec::with_capacity(clip.notes.len() * 2 + clip.controls.len());
    for n in clip.notes.iter().filter(|n| n.start < beats) {
        let key = if drums.is_drum(n) { n.key } else { shift(n.key, semitones) };
        let c = ch(n.channel);
        out.push((2, Message { beat: n.start, bytes: [0x90 | c, key, n.velocity.clamp(1, 127)], len: 3 }));
        out.push((0, Message { beat: (n.start + n.length).min(beats), bytes: [0x80 | c, key, 0], len: 3 }));
    }
    for k in clip.controls.iter().filter(|k| k.start <= beats) {
        // Channel pressure has one data byte; controllers and bends have two.
        let len = if k.status & 0xF0 == 0xD0 { 2 } else { 3 };
        out.push((1, Message { beat: k.start, bytes: [k.status & 0xF0 | ch(k.status), k.data[0], k.data[1]], len }));
    }
    // Stable, so messages on one beat of one rank keep the file's order.
    out.sort_by(|a, b| a.1.beat.total_cmp(&b.1.beat).then(a.0.cmp(&b.0)));
    Part { messages: out.into_iter().map(|(_, m)| m).collect(), beats }
}

/// Where a part is: at `beat` at the instant `at`, going `per_second` beats a second unless paused.
/// Beats count on through every pass of a loop, so while it plays the position only moves forward.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Transport {
    pub at: Instant,
    pub beat: f64,
    pub per_second: f64,
    pub paused: bool,
}

impl Transport {
    pub fn beat_at(&self, now: Instant) -> f64 {
        if self.paused {
            return self.beat;
        }
        self.beat + now.saturating_duration_since(self.at).as_secs_f64() * self.per_second
    }

    /// The same place from `now` on, at another speed, paused or not.
    pub fn from(&self, now: Instant, per_second: f64, paused: bool) -> Transport {
        Transport { at: now, beat: self.beat_at(now), per_second, paused }
    }

    /// When it reaches `beat`; never while paused.
    fn instant_of(&self, beat: f64) -> Option<Instant> {
        if self.paused || self.per_second <= 0.0 {
            return None;
        }
        let wait = Duration::try_from_secs_f64(((beat - self.beat) / self.per_second).max(0.0)).ok()?;
        self.at.checked_add(wait)
    }
}

/// Where messages go: an open port, or a list in tests.
pub trait Port: Send {
    fn out(&mut self, bytes: &[u8]) -> Result<(), String>;
}

impl Port for MidiOutputConnection {
    fn out(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.send(bytes).map_err(|e| format!("Couldn't send to the MIDI port: {e}"))
    }
}

/// Throws messages away, for letting go when no port is open.
struct Discard;

impl Port for Discard {
    fn out(&mut self, _: &[u8]) -> Result<(), String> {
        Ok(())
    }
}

/// Controllers, pressure and bends sent on a channel, put back when letting go.
#[derive(Debug, Clone, Copy, Default)]
struct Touched {
    controllers: u128,
    pressure: bool,
    bend: bool,
}

/// Sends a part on time, and keeps track of what it holds so it can all be let go.
struct Player {
    part: Option<Arc<Part>>,
    serial: u64,
    transport: Option<Transport>,
    looping: bool,
    /// The pass through the part that's playing, and its next message.
    pass: u64,
    next: usize,
    /// How many times each note (16 channels of 128 keys) is held. Notes that meet on one key (two
    /// channels sent on one, or a fold at the top of the range) are let go when the last one ends.
    held: Vec<u16>,
    touched: [Touched; 16],
}

impl Default for Player {
    fn default() -> Self {
        Player { part: None, serial: 0, transport: None, looping: false, pass: 0, next: 0, held: vec![0; 16 * 128], touched: [Touched::default(); 16] }
    }
}

impl Player {
    fn playing(&self) -> bool {
        self.part.is_some() && self.transport.is_some_and(|t| !t.paused)
    }

    /// Moves to where `transport` is, without sending anything.
    fn place(&mut self, transport: Transport, looping: bool) {
        self.transport = Some(transport);
        self.looping = looping;
        let Some(part) = &self.part else { return };
        let b = transport.beat.max(0.0);
        self.pass = if looping && part.beats > 0.0 { (b / part.beats).floor() as u64 } else { 0 };
        let local = b - self.pass as f64 * part.beats;
        self.next = part.messages.partition_point(|m| m.beat < local);
    }

    fn send(&mut self, m: &Message, port: &mut dyn Port) -> Result<(), String> {
        let ch = (m.bytes[0] & 0x0F) as usize;
        let note = ch * 128 + (m.bytes[1] & 0x7F) as usize;
        match m.bytes[0] & 0xF0 {
            0x90 => self.held[note] = self.held[note].saturating_add(1),
            0x80 => {
                if self.held[note] == 0 {
                    // Started before a seek, or already let go.
                    return Ok(());
                }
                self.held[note] -= 1;
                if self.held[note] > 0 {
                    return Ok(());
                }
            }
            0xB0 => self.touched[ch].controllers |= 1u128 << (m.bytes[1] & 0x7F),
            0xD0 => self.touched[ch].pressure = true,
            0xE0 => self.touched[ch].bend = true,
            _ => {}
        }
        port.out(m.bytes())
    }

    /// Lets go of every note held, and puts back the controllers and bends sent: pedals up, the
    /// mod wheel down, expression full, bends centred. Tries every message even if one fails.
    fn release(&mut self, port: &mut dyn Port) -> Result<(), String> {
        let mut result = Ok(());
        for (i, held) in self.held.iter_mut().enumerate() {
            if *held > 0 {
                *held = 0;
                result = result.and(port.out(&[0x80 | (i / 128) as u8, (i % 128) as u8, 0]));
            }
        }
        for (ch, t) in self.touched.iter_mut().enumerate() {
            let ch = ch as u8;
            for cc in PLAYED_CONTROLLERS {
                if t.controllers & (1u128 << cc) != 0 {
                    result = result.and(port.out(&[0xB0 | ch, cc, if cc == 11 { 127 } else { 0 }]));
                }
            }
            if t.pressure {
                result = result.and(port.out(&[0xD0 | ch, 0]));
            }
            if t.bend {
                result = result.and(port.out(&[0xE0 | ch, 0x00, 0x40]));
            }
            *t = Touched::default();
        }
        result
    }

    /// Sends everything due by `now`. Returns true when a part that doesn't loop has played to its end.
    fn run(&mut self, now: Instant, port: &mut dyn Port) -> Result<bool, String> {
        let (Some(part), Some(t)) = (self.part.clone(), self.transport) else { return Ok(false) };
        if t.paused {
            return Ok(false);
        }
        let at = t.beat_at(now);
        let b = at + EARLY * t.per_second;
        if part.beats > 0.0 && self.looping && at - self.pass as f64 * part.beats > 2.0 * part.beats {
            // Passes behind (the computer slept): carry on from where it should be.
            self.release(port)?;
            self.place(Transport { at: now, beat: at, ..t }, true);
        }
        let late = TOO_LATE * t.per_second;
        loop {
            let base = self.pass as f64 * part.beats;
            match part.messages.get(self.next) {
                Some(m) if base + m.beat <= b => {
                    self.next += 1;
                    if m.bytes[0] & 0xF0 == 0x90 && b - (base + m.beat) > late {
                        continue;
                    }
                    self.send(m, port)?;
                }
                Some(_) => return Ok(false),
                None if b < base + part.beats => return Ok(false),
                None if self.looping && part.beats > 0.0 => {
                    self.pass += 1;
                    self.next = 0;
                }
                None => {
                    self.release(port)?;
                    self.part = None;
                    return Ok(true);
                }
            }
        }
    }

    /// When the next message is due, or the part ends.
    fn deadline(&self) -> Option<Instant> {
        let (part, t) = (self.part.as_ref()?, self.transport?);
        let base = self.pass as f64 * part.beats;
        t.instant_of(part.messages.get(self.next).map_or(base + part.beats, |m| base + m.beat))
    }
}

// ---- the thread ----

/// Opens a port: Saga's own with `None`, otherwise the one with that name.
pub type Connect = Arc<dyn Fn(Option<&str>) -> Result<Box<dyn Port>, String> + Send + Sync>;

/// Opens real ports through midir.
fn connect(port: Option<&str>) -> Result<Box<dyn Port>, String> {
    let out = Midir::new(PORT_NAME).map_err(|e| format!("Couldn't start MIDI: {e}"))?;
    let Some(name) = port else { return own_port(out) };
    let found = out.ports().into_iter().find(|p| out.port_name(p).ok().as_deref() == Some(name));
    let port = found.ok_or_else(|| missing(name))?;
    let conn = out.connect(&port, PORT_NAME).map_err(|e| format!("Couldn't open the MIDI port “{name}”: {e}"))?;
    Ok(Box::new(conn))
}

#[cfg(unix)]
fn own_port(out: Midir) -> Result<Box<dyn Port>, String> {
    use midir::os::unix::VirtualOutput;
    let conn = out.create_virtual(PORT_NAME).map_err(|e| format!("Couldn't make Saga's MIDI port: {e}"))?;
    Ok(Box::new(conn))
}

#[cfg(not(unix))]
fn own_port(_: Midir) -> Result<Box<dyn Port>, String> {
    Err(NO_OWN_PORT.into())
}

type Answer = Sender<Result<(), String>>;

enum Out {
    /// A new MIDI out choice. Answers whether its port can work; without anyone to answer,
    /// problems are logged (they come up again on play).
    Settings(MidiOutput, Option<Answer>),
    /// Starts a part from where `transport` says, after letting go of whatever was held.
    Start { serial: u64, part: Arc<Part>, transport: Transport, looping: bool },
    /// Lets go of what's held and carries on from `transport`: a pause or a seek.
    Jump { transport: Transport, looping: bool },
    /// Carries on from `transport` without letting go: resuming, a new tempo, looping on or off.
    Retime { transport: Transport, looping: bool },
    Stop,
    Test(Answer),
    Quit(Sender<()>),
}

/// What the MIDI thread tells the engine about the part it was given.
#[derive(Debug, Clone, PartialEq)]
pub enum OutEvent {
    /// The part with this serial played to its end.
    Ended(u64),
    /// Sending it failed, for the reason given (written for the user).
    Failed(u64, String),
}

/// The engine's and the commands' way to MIDI out. The port and the timing live on the thread.
#[derive(Clone)]
pub struct MidiOut {
    tx: Sender<Out>,
}

impl MidiOut {
    /// Starts the thread. Nothing touches MIDI until MIDI out is turned on.
    pub fn start(events: Sender<OutEvent>) -> MidiOut {
        MidiOut::start_with(events, Arc::new(connect))
    }

    pub fn start_with(events: Sender<OutEvent>, connect: Connect) -> MidiOut {
        let (tx, rx) = unbounded();
        let thread = OutThread {
            settings: MidiOutput::default(),
            connect,
            port: None,
            player: Player::default(),
            events,
            test_off: None,
            last_used: Instant::now(),
            timer: FineTimer::default(),
        };
        // Not lowered like analysis: it keeps time.
        if let Err(e) = std::thread::Builder::new().name("saga-midi-out".into()).spawn(move || thread.run(rx)) {
            eprintln!("saga: couldn't start MIDI out: {e}");
        }
        MidiOut { tx }
    }

    /// Takes up a new choice: lets go on the old port, and makes Saga's own port at once so DAWs
    /// can list it (a picked port opens when something is sent). Says why the port can't work.
    pub fn configure(&self, o: MidiOutput) -> Result<(), String> {
        self.ask(|answer| Out::Settings(o, Some(answer)))
    }

    /// `configure` without waiting, for startup.
    pub fn configure_later(&self, o: MidiOutput) {
        let _ = self.tx.send(Out::Settings(o, None));
    }

    /// Plays a short chord, so you can check your DAW hears Saga.
    pub fn test(&self) -> Result<(), String> {
        self.ask(Out::Test)
    }

    pub fn play(&self, serial: u64, part: Arc<Part>, transport: Transport, looping: bool) {
        let _ = self.tx.send(Out::Start { serial, part, transport, looping });
    }

    pub fn jump(&self, transport: Transport, looping: bool) {
        let _ = self.tx.send(Out::Jump { transport, looping });
    }

    pub fn retime(&self, transport: Transport, looping: bool) {
        let _ = self.tx.send(Out::Retime { transport, looping });
    }

    pub fn stop(&self) {
        let _ = self.tx.send(Out::Stop);
    }

    /// Lets go of every note and closes the port before Saga quits, waiting a moment for it.
    pub fn quit(&self) {
        let (tx, rx) = bounded(1);
        if self.tx.send(Out::Quit(tx)).is_ok() {
            let _ = rx.recv_timeout(Duration::from_millis(500));
        }
    }

    fn ask(&self, make: impl FnOnce(Answer) -> Out) -> Result<(), String> {
        let (tx, rx) = bounded(1);
        self.tx.send(make(tx)).map_err(|_| NOT_RESPONDING.to_string())?;
        rx.recv_timeout(ANSWER_WITHIN).map_err(|_| NOT_RESPONDING.to_string())?
    }
}

struct OutThread {
    settings: MidiOutput,
    connect: Connect,
    port: Option<Box<dyn Port>>,
    player: Player,
    events: Sender<OutEvent>,
    /// When the test chord is let go, and its note-offs.
    test_off: Option<(Instant, [Message; 3])>,
    /// When something last went out or was playing, for closing a picked port.
    last_used: Instant,
    timer: FineTimer,
}

/// The open port, opening it first if it isn't. A free function so it borrows only these fields.
fn open<'a>(port: &'a mut Option<Box<dyn Port>>, settings: &MidiOutput, connect: &Connect) -> Result<&'a mut Box<dyn Port>, String> {
    if !settings.enabled {
        return Err("Turn on MIDI out first".into());
    }
    let p = match port.take() {
        Some(p) => p,
        None => connect(settings.port.as_deref())?,
    };
    Ok(port.insert(p))
}

impl OutThread {
    fn run(mut self, rx: Receiver<Out>) {
        loop {
            let deadline = [self.player.deadline(), self.test_off.map(|t| t.0), self.close_at()].into_iter().flatten().min();
            let got = match deadline {
                Some(d) => rx.recv_deadline(d),
                None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
            };
            match got {
                Ok(Out::Quit(done)) => {
                    self.close();
                    let _ = done.send(());
                    return;
                }
                Ok(cmd) => self.handle(cmd),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => {
                    self.close();
                    return;
                }
            }
            self.tick();
        }
    }

    fn handle(&mut self, cmd: Out) {
        match cmd {
            Out::Settings(o, answer) => {
                let result = self.set(o);
                match answer {
                    Some(a) => {
                        let _ = a.send(result);
                    }
                    None => {
                        if let Err(e) = result {
                            eprintln!("saga: MIDI out: {e}");
                        }
                    }
                }
            }
            Out::Start { serial, part, transport, looping } => {
                self.let_go();
                self.player.part = Some(part);
                self.player.serial = serial;
                self.player.place(transport, looping);
                if let Err(e) = open(&mut self.port, &self.settings, &self.connect) {
                    self.player.part = None;
                    let _ = self.events.send(OutEvent::Failed(serial, e));
                }
            }
            Out::Jump { transport, looping } => {
                self.let_go();
                self.player.place(transport, looping);
            }
            Out::Retime { transport, looping } => {
                self.player.transport = Some(transport);
                self.player.looping = looping;
            }
            Out::Stop => {
                self.let_go();
                self.player.part = None;
            }
            Out::Test(answer) => {
                let _ = answer.send(self.test());
            }
            // Handled in `run`, which stops.
            Out::Quit(_) => {}
        }
    }

    /// Takes up a new choice. A different port lets go of what's held on the old one and closes it.
    fn set(&mut self, o: MidiOutput) -> Result<(), String> {
        if o.enabled != self.settings.enabled || o.port != self.settings.port {
            self.close();
        }
        self.settings = o;
        if !self.settings.enabled {
            self.player.part = None;
            return Ok(());
        }
        // Saga's own port is made at once, so DAWs can list it.
        if self.settings.port.is_none() {
            open(&mut self.port, &self.settings, &self.connect)?;
        }
        Ok(())
    }

    /// A C major chord for a moment, on the channel MIDI files go out on.
    fn test(&mut self) -> Result<(), String> {
        let ch = self.settings.channel.map_or(0, |c| c.clamp(1, 16) - 1);
        let chord = [60u8, 64, 67];
        // A chord left from an earlier test ends first.
        self.end_test();
        let port = open(&mut self.port, &self.settings, &self.connect)?;
        for key in chord {
            self.player.send(&Message { beat: 0.0, bytes: [0x90 | ch, key, 96], len: 3 }, port.as_mut())?;
        }
        let now = Instant::now();
        self.test_off = Some((now + TEST_LENGTH, chord.map(|key| Message { beat: 0.0, bytes: [0x80 | ch, key, 0], len: 3 })));
        self.last_used = now;
        Ok(())
    }

    fn end_test(&mut self) {
        let Some((_, offs)) = self.test_off.take() else { return };
        if let Some(port) = self.port.as_mut() {
            for m in &offs {
                let _ = self.player.send(m, port.as_mut());
            }
        }
    }

    /// Lets go of every held note and puts controllers back.
    fn let_go(&mut self) {
        self.test_off = None;
        let result = match self.port.as_mut() {
            Some(p) => self.player.release(p.as_mut()),
            None => self.player.release(&mut Discard),
        };
        if let Err(e) = result {
            eprintln!("saga: MIDI out: {e}");
        }
    }

    /// Lets go of everything and closes the port.
    fn close(&mut self) {
        self.let_go();
        self.port = None;
    }

    /// When a picked port closes for lack of use. Saga's own port stays while MIDI out is on.
    fn close_at(&self) -> Option<Instant> {
        if self.port.is_none() || self.settings.port.is_none() || self.player.part.is_some() || self.test_off.is_some() {
            return None;
        }
        Some(self.last_used + RELEASE_PORT_AFTER)
    }

    fn tick(&mut self) {
        let now = Instant::now();
        if self.test_off.is_some_and(|(at, _)| at <= now) {
            self.end_test();
        }
        if self.player.part.is_some() {
            let serial = self.player.serial;
            let result = open(&mut self.port, &self.settings, &self.connect).and_then(|p| self.player.run(now, p.as_mut()));
            match result {
                Ok(true) => {
                    let _ = self.events.send(OutEvent::Ended(serial));
                }
                Ok(false) => {}
                Err(e) => {
                    // The port went away (a synth unplugged, loopMIDI closed): stop and say so.
                    self.player.part = None;
                    self.close();
                    let _ = self.events.send(OutEvent::Failed(serial, e));
                }
            }
        }
        if self.player.part.is_some() || self.test_off.is_some() {
            self.last_used = now;
        }
        self.timer.fine(self.player.playing());
        if self.close_at().is_some_and(|at| at <= now) {
            self.close();
        }
    }
}

/// Windows wakes a waiting thread only every 15.6 ms unless asked for finer timing, which would
/// make notes land up to that late. It's asked for only while a part plays.
#[derive(Default)]
struct FineTimer(bool);

impl FineTimer {
    fn fine(&mut self, on: bool) {
        if on == self.0 {
            return;
        }
        self.0 = on;
        #[cfg(windows)]
        // SAFETY: plain Win32 calls with no pointers, and every begin is matched by one end.
        unsafe {
            use windows::Win32::Media::{timeBeginPeriod, timeEndPeriod};
            let _ = if on { timeBeginPeriod(1) } else { timeEndPeriod(1) };
        }
    }
}

impl Drop for FineTimer {
    fn drop(&mut self) {
        self.fine(false);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::midi::{Control, Note};
    use parking_lot::Mutex;

    fn note(key: u8, start: f64, length: f64, channel: u8) -> Note {
        Note { start, length, key, velocity: 100, channel }
    }

    fn clip(notes: Vec<Note>, controls: Vec<Control>, beats: f64) -> Clip {
        Clip { notes, controls, tempo: None, beats, bar_beats: 4.0, tracks: 1 }
    }

    fn sent(p: &Part) -> Vec<(f64, Vec<u8>)> {
        p.messages.iter().map(|m| (m.beat, m.bytes().to_vec())).collect()
    }

    /// Keeps what's sent.
    #[derive(Clone, Default)]
    struct Record(Arc<Mutex<Vec<Vec<u8>>>>);

    impl Port for Record {
        fn out(&mut self, bytes: &[u8]) -> Result<(), String> {
            self.0.lock().push(bytes.to_vec());
            Ok(())
        }
    }

    impl Record {
        fn take(&self) -> Vec<Vec<u8>> {
            std::mem::take(&mut *self.0.lock())
        }
    }

    fn player(p: Part, t: Transport, looping: bool) -> Player {
        let mut pl = Player { part: Some(Arc::new(p)), ..Default::default() };
        pl.place(t, looping);
        pl
    }

    fn at(t0: Instant, seconds: f64) -> Instant {
        t0 + Duration::from_secs_f64(seconds)
    }

    #[test]
    fn a_part_moves_melodic_notes_not_drums_and_lets_go_by_the_end() {
        let c = clip(vec![note(36, 0.0, 0.5, 9), note(60, 0.0, 1.0, 0), note(64, 3.5, 2.0, 0)], vec![], 4.0);
        let p = part(&c, Drums::Channel10, 2, None);
        assert_eq!(
            sent(&p),
            vec![
                (0.0, vec![0x99, 36, 100]),
                (0.0, vec![0x90, 62, 100]),
                (0.5, vec![0x89, 36, 0]),
                (1.0, vec![0x80, 62, 0]),
                (3.5, vec![0x90, 66, 100]),
                // Cut at the end of the clip, so a loop starts clean.
                (4.0, vec![0x80, 66, 0]),
            ]
        );
        // Everything on channel 3.
        let p = part(&c, Drums::Channel10, 0, Some(3));
        assert!(p.messages.iter().all(|m| m.bytes[0] & 0x0F == 2));
        assert_eq!(p.messages[0].bytes, [0x92, 36, 100]);
    }

    #[test]
    fn on_one_beat_offs_go_first_then_controllers_then_ons() {
        let pedal = |start: f64, value: u8| Control { start, status: 0xB0, data: [64, value] };
        let c = clip(
            vec![note(60, 0.0, 1.0, 0), note(62, 1.0, 1.0, 0)],
            vec![pedal(0.0, 127), pedal(1.0, 0), Control { start: 1.5, status: 0xD0, data: [40, 0] }, pedal(4.0, 0)],
            4.0,
        );
        let p = part(&c, Drums::None, 0, Some(2));
        assert_eq!(
            sent(&p),
            vec![
                (0.0, vec![0xB1, 64, 127]),
                (0.0, vec![0x91, 60, 100]),
                (1.0, vec![0x81, 60, 0]),
                (1.0, vec![0xB1, 64, 0]),
                (1.0, vec![0x91, 62, 100]),
                (1.5, vec![0xD1, 40]),
                (2.0, vec![0x81, 62, 0]),
                // A pedal lifted right at the end still goes.
                (4.0, vec![0xB1, 64, 0]),
            ]
        );
    }

    #[test]
    fn sends_each_message_when_its_beat_comes_and_ends_where_the_clip_does() {
        let t0 = Instant::now();
        // 120 BPM: two beats a second.
        let t = Transport { at: t0, beat: 0.0, per_second: 2.0, paused: false };
        let mut pl = player(part(&clip(vec![note(60, 0.0, 1.0, 0), note(64, 2.0, 1.0, 0)], vec![], 4.0), Drums::None, 0, None), t, false);
        let mut rec = Record::default();
        assert_eq!(pl.run(t0, &mut rec), Ok(false));
        assert_eq!(rec.take(), vec![vec![0x90, 60, 100]]);
        assert_eq!(pl.deadline(), Some(at(t0, 0.5)), "the note-off a beat in");
        assert_eq!(pl.run(at(t0, 1.2), &mut rec), Ok(false));
        assert_eq!(rec.take(), vec![vec![0x80, 60, 0], vec![0x90, 64, 100]]);
        assert_eq!(pl.run(at(t0, 1.6), &mut rec), Ok(false));
        assert_eq!(rec.take(), vec![vec![0x80, 64, 0]]);
        assert_eq!(pl.deadline(), Some(at(t0, 2.0)), "the end of the clip");
        assert_eq!(pl.run(at(t0, 2.0), &mut rec), Ok(true));
        assert!(pl.part.is_none() && rec.take().is_empty());
    }

    #[test]
    fn a_loop_starts_over_and_a_seek_lands_mid_part() {
        let t0 = Instant::now();
        let p = part(&clip(vec![note(60, 0.0, 1.0, 0), note(67, 1.0, 1.0, 0)], vec![], 2.0), Drums::None, 0, None);
        let mut pl = player(p.clone(), Transport { at: t0, beat: 0.0, per_second: 2.0, paused: false }, true);
        let mut rec = Record::default();
        pl.run(at(t0, 0.9), &mut rec).unwrap();
        rec.take();
        // Into the second pass.
        assert_eq!(pl.run(at(t0, 1.1), &mut rec), Ok(false));
        assert_eq!(rec.take(), vec![vec![0x80, 67, 0], vec![0x90, 60, 100]]);
        assert_eq!(pl.pass, 1);
        // Starting at beat 1.5 skips the first note; its note-off isn't sent, since it never started.
        let mut pl = player(p, Transport { at: t0, beat: 1.5, per_second: 2.0, paused: false }, false);
        assert_eq!(pl.run(at(t0, 0.25), &mut rec), Ok(true));
        assert!(rec.take().is_empty());
    }

    #[test]
    fn overlapping_notes_on_one_key_are_let_go_with_the_last() {
        let t0 = Instant::now();
        // The same key on two channels, sent on one.
        let c = clip(vec![note(60, 0.0, 2.0, 0), note(60, 1.0, 2.0, 1)], vec![], 4.0);
        let mut pl = player(part(&c, Drums::None, 0, Some(1)), Transport { at: t0, beat: 0.0, per_second: 1.0, paused: false }, false);
        let mut rec = Record::default();
        for s in [0.0, 1.0, 2.0] {
            pl.run(at(t0, s), &mut rec).unwrap();
        }
        assert_eq!(rec.take(), vec![vec![0x90, 60, 100], vec![0x90, 60, 100]], "the first one's end lets nothing go");
        pl.run(at(t0, 3.0), &mut rec).unwrap();
        assert_eq!(rec.take(), vec![vec![0x80, 60, 0]]);
    }

    #[test]
    fn letting_go_ends_held_notes_and_puts_controllers_back() {
        let t0 = Instant::now();
        let controls = vec![
            Control { start: 0.0, status: 0xB0, data: [64, 127] },
            Control { start: 0.0, status: 0xB0, data: [11, 80] },
            Control { start: 0.0, status: 0xE0, data: [0, 0x60] },
        ];
        let c = clip(vec![note(60, 0.0, 4.0, 0), note(64, 0.0, 4.0, 0)], controls, 4.0);
        let mut pl = player(part(&c, Drums::None, 0, Some(1)), Transport { at: t0, beat: 0.0, per_second: 1.0, paused: false }, true);
        let mut rec = Record::default();
        pl.run(t0, &mut rec).unwrap();
        rec.take();
        pl.release(&mut rec).unwrap();
        assert_eq!(rec.take(), vec![vec![0x80, 60, 0], vec![0x80, 64, 0], vec![0xB0, 11, 127], vec![0xB0, 64, 0], vec![0xE0, 0, 0x40]]);
        // Nothing is held any more, so a second time sends nothing.
        pl.release(&mut rec).unwrap();
        assert!(rec.take().is_empty());
    }

    #[test]
    fn notes_far_too_late_are_dropped_and_a_loop_left_behind_catches_up() {
        let t0 = Instant::now();
        let c = clip(vec![note(60, 0.0, 0.5, 0), note(62, 1.0, 0.5, 0)], vec![], 2.0);
        let mut pl = player(part(&c, Drums::None, 0, None), Transport { at: t0, beat: 0.0, per_second: 1.0, paused: false }, false);
        let mut rec = Record::default();
        // Woken 1.2 s late for the second note: the first note is dropped and so is its off.
        assert_eq!(pl.run(at(t0, 1.2), &mut rec), Ok(false));
        assert_eq!(rec.take(), vec![vec![0x90, 62, 100]]);
        // A loop many passes behind picks up where it should be instead of replaying every pass.
        let mut pl = player(part(&c, Drums::None, 0, None), Transport { at: t0, beat: 0.0, per_second: 1.0, paused: false }, true);
        pl.run(at(t0, 41.0), &mut rec).unwrap();
        assert_eq!((pl.pass, rec.take()), (20, vec![vec![0x90, 62, 100]]));
    }

    #[test]
    fn a_paused_transport_stays_put() {
        let t0 = Instant::now();
        let t = Transport { at: t0, beat: 1.0, per_second: 2.0, paused: false };
        assert_eq!(t.beat_at(at(t0, 0.5)), 2.0);
        let paused = t.from(at(t0, 0.5), 2.0, true);
        assert_eq!((paused.beat_at(at(t0, 9.0)), paused.instant_of(3.0)), (2.0, None));
        let faster = paused.from(at(t0, 1.0), 4.0, false);
        assert_eq!(faster.beat_at(at(t0, 1.5)), 4.0);
        assert_eq!(faster.instant_of(6.0), Some(at(t0, 2.0)));
    }

    #[test]
    fn channels_and_ports_are_checked_before_saving() {
        let on = |port: Option<&str>, channel| MidiOutput { enabled: true, port: port.map(String::from), channel };
        assert!(check(&on(None, Some(0))).is_err());
        assert!(check(&on(None, Some(17))).is_err());
        assert_eq!(check(&on(None, None)).is_ok(), OWN_PORT);
        assert!(check(&on(Some("No port has this name"), Some(1))).unwrap_err().contains("No port has this name"));
        // Off, a missing port is fine: it's only remembered.
        assert!(check(&MidiOutput { enabled: false, ..on(Some("No port has this name"), Some(1)) }).is_ok());
        assert_eq!(serde_json::to_value(MidiOutput::default()).unwrap(), serde_json::json!({ "enabled": false, "port": null, "channel": 1 }));
    }

    #[test]
    fn the_thread_sends_a_part_on_time_lets_go_on_stop_and_says_when_one_ends() {
        let rec = Record::default();
        let opened = Arc::new(Mutex::new(Vec::<Option<String>>::new()));
        let (rec2, opened2) = (rec.clone(), opened.clone());
        let fake: Connect = Arc::new(move |port: Option<&str>| {
            opened2.lock().push(port.map(String::from));
            Ok(Box::new(rec2.clone()) as Box<dyn Port>)
        });
        let (tx, events) = unbounded();
        let out = MidiOut::start_with(tx, fake);
        assert_eq!(out.test(), Err("Turn on MIDI out first".into()));
        // Saga's own port opens as soon as MIDI out is on.
        out.configure(MidiOutput { enabled: true, port: None, channel: Some(1) }).unwrap();
        assert_eq!(*opened.lock(), vec![None]);

        // Two beats at 40 beats a second: done in 50 ms.
        let c = clip(vec![note(60, 0.0, 1.0, 0), note(64, 1.0, 0.5, 0)], vec![], 2.0);
        let p = Arc::new(part(&c, Drums::None, 0, Some(1)));
        let t = Transport { at: Instant::now(), beat: 0.0, per_second: 40.0, paused: false };
        out.play(7, p.clone(), t, false);
        assert_eq!(events.recv_timeout(Duration::from_secs(2)), Ok(OutEvent::Ended(7)));
        assert_eq!(rec.take(), vec![vec![0x90, 60, 100], vec![0x80, 60, 0], vec![0x90, 64, 100], vec![0x80, 64, 0]]);

        // Stopped halfway, the held note is let go.
        out.play(8, p, Transport { at: Instant::now(), beat: 0.0, per_second: 0.5, paused: false }, true);
        std::thread::sleep(Duration::from_millis(50));
        out.stop();
        assert!(out.test().is_ok(), "the thread answers once the stop is done");
        let got = rec.take();
        assert_eq!(&got[..2], &[vec![0x90, 60, 100], vec![0x80, 60, 0]], "{got:?}");
        assert!(events.try_recv().is_err());

        // A picked port that isn't there fails the part, in words for the user.
        let missing: Connect = Arc::new(|port: Option<&str>| Err(missing(port.unwrap_or_default())));
        let (tx, events) = unbounded();
        let out = MidiOut::start_with(tx, missing);
        out.configure(MidiOutput { enabled: true, port: Some("Synth".into()), channel: None }).unwrap();
        out.play(3, Arc::new(Part::default()), Transport { at: Instant::now(), beat: 0.0, per_second: 2.0, paused: false }, false);
        match events.recv_timeout(Duration::from_secs(2)) {
            Ok(OutEvent::Failed(3, e)) => assert!(e.contains("“Synth”"), "{e}"),
            other => panic!("{other:?}"),
        }
        out.quit();
    }

    /// Makes Saga's real Core MIDI port and listens to it the way a DAW does. Ignored because it
    /// needs the Mac's MIDI server: `cargo test --lib -- --ignored sagas_own_port`.
    #[test]
    #[ignore]
    #[cfg(target_os = "macos")]
    fn a_daw_listening_to_sagas_own_port_hears_the_notes() {
        let (tx, events) = unbounded();
        let out = MidiOut::start(tx);
        out.configure(MidiOutput { enabled: true, port: None, channel: Some(3) }).unwrap();
        let daw = midir::MidiInput::new("Saga test DAW").unwrap();
        let port = daw.ports().into_iter().find(|p| daw.port_name(p).ok().as_deref() == Some(PORT_NAME)).expect("DAWs list Saga's port");
        let heard = Arc::new(Mutex::new(Vec::<Vec<u8>>::new()));
        let h = heard.clone();
        let _listening = daw.connect(&port, "listen", move |_, msg, _| h.lock().push(msg.to_vec()), ()).unwrap();
        let p = part(&clip(vec![note(60, 0.0, 1.0, 0)], vec![], 1.0), Drums::None, 2, Some(3));
        out.play(1, Arc::new(p), Transport { at: Instant::now(), beat: 0.0, per_second: 10.0, paused: false }, false);
        assert_eq!(events.recv_timeout(Duration::from_secs(2)), Ok(OutEvent::Ended(1)));
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(*heard.lock(), vec![vec![0x92, 62, 100], vec![0x82, 62, 0]]);
        out.quit();
    }
}
