//! Preview playback. Decodes a file, resamples it to the output device, then plays it through
//! the same shaping, repitching and time-stretching used for renders, with short fades so
//! switching samples or changing settings never clicks. A MIDI file is first rendered to audio at
//! the tempo and pitch it's heard at (see `midi_audio`), then plays the same way, unless MIDI out
//! is on: then its notes go to another app (see `midi_out`) and no audio is opened for it.

use crate::cells::{Pattern, Player};
use crate::decode::decode;
use crate::dsp::{hermite, make_stretcher, resample_rates, shape, ProcessParams, Shaped};
use crate::live_cells::{Change, EmitPattern, Live, PatternEvent, Tap};
use crate::midi::{self, Clip, DrumRole, Drums};
use crate::midi_audio::{self, Setup};
use crate::midi_out::{self, MidiOut, MidiOutput, OutEvent, Transport};
use crate::sequence::{due, follow, start_grid, Grid, LoopBeats, Sequence, TransportEvent};
use crate::slicer_takes::NewTake;
use crate::synth::{Batch, NoteEvent, Preset, Scheduled, Synth};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use crossbeam_channel::{bounded, select, unbounded, Receiver, Sender};
use parking_lot::Mutex;
use serde::Serialize;
use signalsmith_stretch::Stretch;
use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

/// Longest preview we keep in memory.
const MAX_PREVIEW_SECONDS: f64 = 15.0 * 60.0;
const CACHE_BYTES: usize = 384 * 1024 * 1024;
/// The output stream is opened on first play and released after this long in silence,
/// so an idle Saga never holds the audio device (or burns CPU) next to your DAW.
const RELEASE_OUTPUT_AFTER: Duration = Duration::from_secs(90);
/// Largest block handed to the stretcher at once.
const MAX_BLOCK: usize = 4096;
/// How far ahead progression notes are scheduled, and how often the engine thread tops them up.
/// The margin covers the coarse timers on Windows; edits and tempo changes reschedule at once.
const LOOKAHEAD: f64 = 0.15;
const SEQUENCE_TICK: Duration = Duration::from_millis(20);

/// Decoded audio: stereo, interleaved, at the output device's rate.
pub struct PcmBuffer {
    data: Vec<f32>,
    rate: u32,
}

enum Render {
    Direct,
    Repitch,
    Stretch { st: Box<Stretch>, read: usize, frac: f64, semitones: f64, formants: bool },
}

impl Render {
    fn kind(&self) -> u8 {
        match self {
            Render::Direct => 0,
            Render::Repitch => 1,
            Render::Stretch { .. } => 2,
        }
    }
}

fn render_kind(p: &ProcessParams) -> u8 {
    if p.needs_stretch() {
        2
    } else if p.needs_repitch() {
        1
    } else {
        0
    }
}

struct Voice {
    id: i64,
    src: Arc<Shaped>,
    params: ProcessParams,
    render: Render,
    /// Frame of the shaped buffer currently being heard.
    pos: f64,
    looping: bool,
    level: f32,
    target: f32,
    releasing: bool,
    last_beat: i64,
    /// New for every voice, so the progression player can tell a loop started over.
    serial: u64,
    /// Seconds of the file per second of `src`: 1 for audio. A MIDI file is rendered at the tempo
    /// it's heard at, and positions are reported in seconds at the file's own tempo.
    time_scale: f64,
}

struct Scratch {
    input: Vec<f32>,
    output: Vec<f32>,
    clicks: Vec<(usize, bool)>,
}

enum VoiceState {
    Alive,
    Finished,
}

impl Voice {
    fn new(id: i64, src: Arc<Shaped>, params: ProcessParams, start: f64, looping: bool) -> Voice {
        let render = match render_kind(&params) {
            2 => {
                let rate = params.rate();
                let mut st = Box::new(make_stretcher(src.rate, &params));
                // Prime exactly like an offline render: pre-roll the analysis window, then
                // discard the output latency, so the first frame heard is `start`.
                let lat_in = st.input_latency();
                let mut pre = vec![0f32; lat_in * 2];
                let read = src.read(start as usize, lat_in, looping, &mut pre);
                st.seek(&pre, rate);
                let lat_out = st.output_latency();
                let need = (lat_out as f64 * rate).round() as usize;
                let mut input = vec![0f32; need * 2];
                let read = src.read(read, need, looping, &mut input);
                let mut discard = vec![0f32; lat_out * 2];
                st.process(&input, &mut discard);
                let read = if looping && src.frames > 0 { read % src.frames } else { read };
                Render::Stretch { st, read, frac: 0.0, semitones: params.semitones, formants: params.formants }
            }
            1 => Render::Repitch,
            _ => Render::Direct,
        };
        static SERIAL: AtomicU64 = AtomicU64::new(1);
        let serial = SERIAL.fetch_add(1, Ordering::Relaxed);
        Voice { id, src, params, render, pos: start, looping, level: 0.0, target: 1.0, releasing: false, last_beat: i64::MIN, serial, time_scale: 1.0 }
    }

    /// Seconds of the original per beat, when it's a loop with a tempo.
    fn beat(&self) -> Option<f64> {
        self.params.beat.filter(|b| *b > 0.01)
    }

    fn silent(&self) -> bool {
        self.level <= 0.0 && self.target <= 0.0
    }

    fn speed(&self) -> f64 {
        match self.render {
            Render::Direct => 1.0,
            _ => self.params.rate(),
        }
    }

    /// Adds `n` frames into `out`; collects metronome clicks when asked.
    fn render(&mut self, out: &mut [f32], n: usize, sc: &mut Scratch, steps: (f32, f32), collect_clicks: bool) -> VoiceState {
        if self.silent() {
            return VoiceState::Alive;
        }
        let frames = self.src.frames;
        if frames == 0 {
            return VoiceState::Finished;
        }
        let rate = self.speed();
        let start = self.pos;
        let looping = self.looping;
        let target = self.target;
        let mut level = self.level;
        let mut state = VoiceState::Alive;
        let ramp = |level: &mut f32| {
            if *level < target {
                *level = (*level + steps.0).min(target);
            } else if *level > target {
                *level = (*level - steps.1).max(target);
            }
        };

        match &mut self.render {
            Render::Direct | Render::Repitch => {
                let direct = rate == 1.0 && matches!(self.render, Render::Direct);
                let data = &self.src.data;
                let mut pos = self.pos;
                for i in 0..n {
                    if pos >= frames as f64 {
                        if looping {
                            pos -= frames as f64;
                        } else {
                            state = VoiceState::Finished;
                            break;
                        }
                    }
                    ramp(&mut level);
                    let (l, r) = if direct {
                        let k = pos as usize;
                        (data[k * 2], data[k * 2 + 1])
                    } else {
                        (hermite(data, frames, pos, 0, looping), hermite(data, frames, pos, 1, looping))
                    };
                    out[i * 2] += l * level;
                    out[i * 2 + 1] += r * level;
                    pos += rate;
                }
                self.pos = pos;
            }
            Render::Stretch { st, read, frac, semitones, formants } => {
                if (*semitones - self.params.semitones).abs() > 1e-6 {
                    st.set_transpose_factor_semitones(self.params.semitones as f32, None);
                    *semitones = self.params.semitones;
                }
                if *formants != self.params.formants {
                    st.set_formant_factor(1.0, self.params.formants);
                    *formants = self.params.formants;
                }
                let mut done = 0;
                while done < n {
                    let chunk = (n - done).min(MAX_BLOCK);
                    let want = *frac + chunk as f64 * rate;
                    let k = want.floor() as usize;
                    *frac = want - k as f64;
                    if sc.input.len() < k * 2 {
                        sc.input.resize(k * 2, 0.0);
                    }
                    *read = self.src.read(*read, k, looping, &mut sc.input[..k * 2]);
                    if looping {
                        *read %= frames;
                    }
                    st.process(&sc.input[..k * 2], &mut sc.output[..chunk * 2]);
                    for i in 0..chunk {
                        ramp(&mut level);
                        out[(done + i) * 2] += sc.output[i * 2] * level;
                        out[(done + i) * 2 + 1] += sc.output[i * 2 + 1] * level;
                    }
                    done += chunk;
                }
                self.pos += n as f64 * rate;
                if self.pos >= frames as f64 {
                    if looping {
                        self.pos %= frames as f64;
                    } else {
                        state = VoiceState::Finished;
                    }
                }
            }
        }
        self.level = level;

        if collect_clicks {
            if let Some(beat) = self.beat() {
                let beat_frames = beat * self.src.rate as f64;
                for i in 0..n {
                    let mut vp = start + i as f64 * rate;
                    if looping {
                        vp %= frames as f64;
                    } else if vp >= frames as f64 {
                        break;
                    }
                    let b = (vp / beat_frames).floor() as i64;
                    if b != self.last_beat {
                        self.last_beat = b;
                        if sc.clicks.len() < sc.clicks.capacity() {
                            sc.clicks.push((i, b.rem_euclid(4) == 0));
                        }
                    }
                }
            }
        }
        state
    }
}

struct Mixer {
    voices: Vec<Voice>,
    gain: f32,
    target_gain: f32,
    fade_in: f32,
    fade_out: f32,
    rate: u32,
    click_on: bool,
    click_env: f32,
    click_phase: f32,
    click_freq: f32,
    /// The Slicer's pattern, and any before it that are still fading out.
    taps: Vec<Tap>,
    /// Lab notes and chords.
    synth: Synth,
    /// Frames rendered since the stream opened; progression notes are scheduled against it.
    clock: u64,
    /// Beats of the progression while one is playing.
    transport: Option<Grid>,
    last_transport_click: i64,
    scratch: Scratch,
}

enum MixEvent {
    Ended(i64),
    /// The Slicer's pattern with this serial played to its end, as a single step does.
    PatternEnded(u64),
    StreamError(String),
}

impl Mixer {
    fn new(rate: u32, gain: f32) -> Mixer {
        Mixer {
            voices: Vec::new(),
            gain,
            target_gain: gain,
            fade_in: 1.0 / (0.002 * rate as f32),
            fade_out: 1.0 / (0.008 * rate as f32),
            rate,
            click_on: false,
            click_env: 0.0,
            click_phase: 0.0,
            click_freq: 1000.0,
            taps: Vec::with_capacity(8),
            synth: Synth::default(),
            clock: 0,
            transport: None,
            last_transport_click: i64::MIN,
            scratch: Scratch { input: vec![0.0; MAX_BLOCK * 2 * 5], output: vec![0.0; MAX_BLOCK * 2], clicks: Vec::with_capacity(64) },
        }
    }

    fn current(&mut self) -> Option<&mut Voice> {
        self.voices.iter_mut().find(|v| !v.releasing)
    }

    fn release_all(&mut self) {
        for v in &mut self.voices {
            v.releasing = true;
            v.target = 0.0;
        }
    }

    /// The beats of the loop that's playing, if it has a tempo.
    fn loop_beats(&self) -> Option<LoopBeats> {
        let v = self.voices.iter().find(|v| !v.releasing && v.target > 0.0)?;
        let beat_src = v.beat()? * v.src.rate as f64;
        let speed = v.speed();
        Some(LoopBeats {
            serial: v.serial,
            beat: v.pos / beat_src,
            beat_frames: beat_src / speed,
            to_wrap: if v.looping { (v.src.frames as f64 - v.pos).max(0.0) / speed } else { f64::INFINITY },
        })
    }

    fn add_notes(&mut self, batch: Batch) {
        self.synth.add(batch, self.clock);
    }

    /// Metronome clicks from the progression's beats, when no playing loop is giving them.
    fn transport_clicks(&mut self, n: usize) {
        let Some(g) = self.transport else { return };
        let ticking = self.voices.iter().any(|v| !v.releasing && !v.silent() && v.beat().is_some());
        if !self.click_on || ticking {
            return;
        }
        let clock = self.clock as f64;
        let mut b = g.beat_at(clock).ceil().max(0.0);
        while g.frame_at(b) < clock + n as f64 {
            let beat = b as i64;
            if beat != self.last_transport_click && self.scratch.clicks.len() < self.scratch.clicks.capacity() {
                self.last_transport_click = beat;
                let at = ((g.frame_at(b) - clock).floor() as usize).min(n - 1);
                self.scratch.clicks.push((at, beat.rem_euclid(4) == 0));
            }
            b += 1.0;
        }
    }

    /// Fills `out` (stereo, `n` frames) with the mix.
    fn render(&mut self, out: &mut [f32], n: usize, events: &Sender<MixEvent>) {
        out[..n * 2].fill(0.0);
        self.scratch.clicks.clear();
        let steps = (self.fade_in, self.fade_out);
        let mut i = 0;
        while i < self.voices.len() {
            let collect = self.click_on && !self.voices[i].releasing;
            let state = self.voices[i].render(out, n, &mut self.scratch, steps, collect);
            let v = &self.voices[i];
            let gone = match state {
                VoiceState::Finished => {
                    if !v.releasing {
                        let _ = events.try_send(MixEvent::Ended(v.id));
                    }
                    true
                }
                VoiceState::Alive => v.releasing && v.silent(),
            };
            if gone {
                self.voices.swap_remove(i);
            } else {
                i += 1;
            }
        }

        let mut i = 0;
        while i < self.taps.len() {
            let tap = &mut self.taps[i];
            if tap.render(out, n, self.fade_out, &mut self.scratch.clicks) {
                i += 1;
                continue;
            }
            if !tap.releasing() {
                let _ = events.try_send(MixEvent::PatternEnded(tap.serial));
            }
            self.taps.swap_remove(i);
        }
        if !self.click_on {
            self.scratch.clicks.clear();
        }

        self.transport_clicks(n);

        // Metronome: a short sine blip, higher on the downbeat.
        let decay = (-1.0 / (0.025 * self.rate as f32)).exp();
        let mut next_click = 0;
        for f in 0..n {
            while next_click < self.scratch.clicks.len() && self.scratch.clicks[next_click].0 == f {
                self.click_env = 0.32;
                self.click_phase = 0.0;
                self.click_freq = if self.scratch.clicks[next_click].1 { 1760.0 } else { 1175.0 };
                next_click += 1;
            }
            if self.click_env > 1e-4 {
                let s = (self.click_phase * std::f32::consts::TAU).sin() * self.click_env;
                self.click_phase = (self.click_phase + self.click_freq / self.rate as f32).fract();
                self.click_env *= decay;
                out[f * 2] += s;
                out[f * 2 + 1] += s;
            }
        }

        self.synth.render(out, n, self.rate);

        for f in 0..n {
            self.gain += (self.target_gain - self.gain) * 0.001;
            out[f * 2] = (out[f * 2] * self.gain).clamp(-1.0, 1.0);
            out[f * 2 + 1] = (out[f * 2 + 1] * self.gain).clamp(-1.0, 1.0);
        }
        self.clock += n as u64;
    }
}

/// What playing a MIDI file needs besides the file.
#[derive(Debug, Clone, Default)]
pub struct MidiPlay {
    /// The one-shot each drum sound plays (see `kit`).
    pub kit: Vec<(DrumRole, PathBuf)>,
    /// The file's category, which can make every note a drum (see `midi::Drums`).
    pub category: Option<String>,
}

/// The Slicer's pattern on a sample.
#[derive(Debug, Clone)]
pub struct PatternPlay {
    pub path: PathBuf,
    pub params: ProcessParams,
    pub pattern: Pattern,
}

pub enum Cmd {
    /// `start`: seconds in the original file, or `None` for the start of the playback timeline.
    /// `midi` is set for MIDI files.
    Play { id: i64, path: PathBuf, start: Option<f64>, looping: bool, params: ProcessParams, midi: Option<MidiPlay> },
    Pause,
    Resume,
    Stop,
    Seek(f64),
    SetLoop(bool),
    SetParams(ProcessParams),
    SetClick(bool),
    /// Lab notes, mixed over whatever sample is playing.
    PlayNotes { notes: Vec<NoteEvent>, preset: Preset },
    /// Lets Lab notes ring out quickly and cancels any that haven't started.
    StopNotes,
    /// Starts the Lab's progression looping, or updates the one that's playing in place.
    PlaySequence(Sequence),
    StopSequence,
    /// Loops the Slicer's pattern from its first step, or plays only `step`, once.
    PlayPattern { play: PatternPlay, step: Option<usize> },
    /// Records what's heard of the pattern, from its next bar. Starts `play` when no pattern is looping.
    RecordPattern { play: PatternPlay, take: NewTake },
    /// Ends that take and keeps it. The pattern plays on.
    FinishPatternTake,
    /// Carries on with another pattern, tempo or sample from the same place. Nothing starts if nothing plays.
    ChangePattern(PatternPlay),
    StopPattern,
    SetVolume(f32),
    SetDevice(Option<String>),
    /// The voice MIDI files' notes play on.
    SetMidiVoice(Preset),
    /// Whether MIDI files go out to another app, and on which channel. The port itself is
    /// `MidiOut`'s business.
    SetMidiOutput(MidiOutput),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackEvent {
    pub id: Option<i64>,
    /// "playing", "paused", "stopped", "ended" or "error".
    pub state: &'static str,
    /// Seconds along the playback timeline (the region, reversed if reversing), from its start.
    pub timeline: f64,
    /// Length of the playback timeline in seconds of the original.
    pub length: f64,
    /// Seconds of the original per second of output.
    pub rate: f64,
    pub reverse: bool,
    /// Region in seconds of the original file.
    pub region_start: f64,
    pub region_end: f64,
    /// The parts of the original the timeline runs through, in seconds and in order: the region
    /// without what was cut out of it. Empty for MIDI files, which can't be cut.
    pub kept: Vec<(f64, f64)>,
    pub looping: bool,
    pub message: Option<String>,
}

impl PlaybackEvent {
    fn bare(id: Option<i64>, state: &'static str, message: Option<String>) -> PlaybackEvent {
        PlaybackEvent { id, state, timeline: 0.0, length: 0.0, rate: 1.0, reverse: false, region_start: 0.0, region_end: 0.0, kept: Vec::new(), looping: false, message }
    }
}

pub type EmitPlayback = Arc<dyn Fn(PlaybackEvent) + Send + Sync>;
pub type EmitTransport = Arc<dyn Fn(TransportEvent) + Send + Sync>;

#[derive(Clone)]
pub struct Engine {
    tx: Sender<Cmd>,
    midi_out: MidiOut,
}

impl Engine {
    pub fn start(device: Option<String>, volume: f32, emit: EmitPlayback, emit_transport: EmitTransport, emit_pattern: EmitPattern) -> Engine {
        let (tx, rx) = unbounded::<Cmd>();
        let (out_tx, out_rx) = unbounded::<OutEvent>();
        let midi_out = MidiOut::start(out_tx.clone());
        let out = Outbound { port: midi_out.clone(), events: out_rx, _keep_open: out_tx };
        std::thread::Builder::new()
            .name("saga-audio".into())
            .spawn(move || EngineThread::new(device, volume, emit, emit_transport, emit_pattern, out).run(rx))
            .expect("spawn audio thread");
        Engine { tx, midi_out }
    }

    pub fn send(&self, cmd: Cmd) {
        let _ = self.tx.send(cmd);
    }

    /// MIDI out's port and timing, for Settings and for quitting.
    pub fn midi_out(&self) -> &MidiOut {
        &self.midi_out
    }
}

pub fn output_devices() -> Vec<String> {
    let host = cpal::default_host();
    host.output_devices().map(|ds| ds.filter_map(|d| d.name().ok()).collect()).unwrap_or_default()
}

struct Output {
    _stream: cpal::Stream,
    rate: u32,
}

struct Cached {
    path: PathBuf,
    mtime: Option<SystemTime>,
    buf: Arc<PcmBuffer>,
}

/// What's playing, so settings can change without starting over.
struct Current {
    id: i64,
    raw: Arc<PcmBuffer>,
    params: ProcessParams,
    looping: bool,
    /// See `Voice::time_scale`.
    time_scale: f64,
    midi: Option<MidiCurrent>,
}

/// A MIDI file being previewed, kept so it can be rendered again when how it's heard changes.
struct MidiCurrent {
    clip: Arc<Clip>,
    drums: Drums,
    kit: Vec<(DrumRole, Arc<PcmBuffer>)>,
    /// The parameters the UI sent: tempo and pitch the same way as for audio.
    requested: ProcessParams,
    /// What `raw` was rendered with.
    setup: Setup,
}

/// How a MIDI file is heard, from the UI's parameters: the file's beats (`params.beat`, seconds per
/// beat at its own tempo) sped up by `params.rate`, and whole semitones. Also returns the time scale.
fn midi_setup(clip: &Clip, params: &ProcessParams, looping: bool, preset: Preset) -> (Setup, f64) {
    let file_beat = params.beat.filter(|b| *b > 0.01).unwrap_or(60.0 / clip.tempo.unwrap_or(120.0));
    let rate = params.rate.clamp(0.25, 4.0);
    let setup = Setup { seconds_per_beat: file_beat / rate, semitones: params.semitones.round() as i32, preset, looping };
    (setup, rate)
}

fn render_midi(m: &MidiCurrent, rate: u32) -> Arc<PcmBuffer> {
    let kit: Vec<(DrumRole, &[f32])> = m.kit.iter().map(|(r, b)| (*r, b.data.as_slice())).collect();
    Arc::new(PcmBuffer { data: midi_audio::render(&m.clip, m.drums, &kit, &m.setup, rate), rate })
}

/// What a voice playing a rendered MIDI file is given: it plays as is, with the click on its beats.
fn midi_voice_params(setup: &Setup) -> ProcessParams {
    ProcessParams { beat: Some(setup.seconds_per_beat), ..Default::default() }
}

/// The engine's end of MIDI out.
struct Outbound {
    port: MidiOut,
    events: Receiver<OutEvent>,
    /// Keeps `events` from ever closing, which would wake the engine's loop without end.
    _keep_open: Sender<OutEvent>,
}

/// A MIDI file going out through MIDI out (see `midi_out`). It takes the place of `current`.
struct Sending {
    id: i64,
    /// Which part the MIDI thread is sending, so word that one ended isn't taken for another.
    serial: u64,
    clip: Arc<Clip>,
    drums: Drums,
    /// The parameters the UI sent, the same as for a MIDI file played as audio.
    requested: ProcessParams,
    looping: bool,
    /// The tempo and semitones it goes out at.
    setup: Setup,
    /// See `Voice::time_scale`.
    time_scale: f64,
    transport: Transport,
}

impl Sending {
    /// Where it is, in beats from the start of the file.
    fn beat(&self, now: Instant) -> f64 {
        let b = self.transport.beat_at(now).max(0.0);
        if self.clip.beats > 0.0 {
            b % self.clip.beats
        } else {
            0.0
        }
    }

    /// Seconds per beat at the file's own tempo, which positions count in.
    fn file_beat(&self) -> f64 {
        self.setup.seconds_per_beat * self.time_scale
    }

    /// The same as a voice playing the file would say.
    fn event(&self, state: &'static str) -> PlaybackEvent {
        let fb = self.file_beat();
        let length = self.clip.beats * fb;
        PlaybackEvent {
            id: Some(self.id),
            state,
            timeline: self.beat(Instant::now()) * fb,
            length,
            rate: self.time_scale,
            reverse: false,
            region_start: 0.0,
            region_end: length,
            kept: Vec::new(),
            looping: self.looping,
            message: None,
        }
    }
}

/// The Lab's progression while it plays.
struct Progression {
    seq: Sequence,
    /// Beats scheduled so far.
    until: f64,
    /// Serial of the loop whose beats it follows, 0 for none.
    following: u64,
    /// Last whole beat reported to the frontend.
    reported: i64,
}

/// The Slicer's pattern while it plays, and the sample it plays on.
struct Slicing {
    live: Live,
    serial: u64,
    /// Only one step plays.
    once: bool,
    path: PathBuf,
    params: ProcessParams,
    src: Arc<Shaped>,
}

struct EngineThread {
    device: Option<String>,
    output: Option<Output>,
    mixer: Arc<Mutex<Mixer>>,
    events_tx: Sender<MixEvent>,
    events_rx: Receiver<MixEvent>,
    emit: EmitPlayback,
    emit_transport: EmitTransport,
    emit_pattern: EmitPattern,
    cache: VecDeque<Cached>,
    volume: f32,
    click: bool,
    last_sound: Instant,
    current: Option<Current>,
    progression: Option<Progression>,
    slicing: Option<Slicing>,
    midi_voice: Preset,
    /// MIDI files read lately, by path and modified time.
    clips: VecDeque<(PathBuf, Option<SystemTime>, Arc<Clip>)>,
    out: Outbound,
    midi_output: MidiOutput,
    sending: Option<Sending>,
    serial: u64,
}

fn build_stream<T>(device: &cpal::Device, config: &cpal::StreamConfig, mixer: Arc<Mutex<Mixer>>, events: Sender<MixEvent>) -> Result<cpal::Stream, String>
where
    T: cpal::SizedSample + cpal::FromSample<f32>,
{
    let channels = config.channels as usize;
    let err_events = events.clone();
    let mut buf: Vec<f32> = vec![0.0; 8192 * 2];
    device
        .build_output_stream(
            config,
            move |data: &mut [T], _: &cpal::OutputCallbackInfo| {
                let n = data.len() / channels;
                let Some(mut m) = mixer.try_lock() else {
                    data.iter_mut().for_each(|s| *s = T::from_sample(0.0f32));
                    return;
                };
                if buf.len() < n * 2 {
                    buf.resize(n * 2, 0.0);
                }
                m.render(&mut buf, n, &events);
                for (f, frame) in data.chunks_mut(channels).enumerate() {
                    let (l, r) = (buf[f * 2], buf[f * 2 + 1]);
                    match frame.len() {
                        1 => frame[0] = T::from_sample((l + r) * 0.5),
                        _ => {
                            frame[0] = T::from_sample(l);
                            frame[1] = T::from_sample(r);
                            for s in frame.iter_mut().skip(2) {
                                *s = T::from_sample(0.0f32);
                            }
                        }
                    }
                }
            },
            move |err| {
                let _ = err_events.try_send(MixEvent::StreamError(err.to_string()));
            },
            None,
        )
        .map_err(|e| e.to_string())
}

/// Converts interleaved audio with any channel count to stereo at `out_rate`.
fn to_stereo(samples: &[f32], channels: usize, in_rate: u32, out_rate: u32) -> Result<PcmBuffer, String> {
    let channels = channels.max(1);
    let frames = samples.len() / channels;
    let mut left = Vec::with_capacity(frames);
    let mut right = Vec::with_capacity(frames);
    for f in samples.chunks_exact(channels) {
        left.push(f[0]);
        right.push(if channels > 1 { f[1] } else { f[0] });
    }
    let (left, right) = if in_rate == out_rate || frames == 0 { (left, right) } else { resample_rates(&left, &right, in_rate, out_rate)? };
    Ok(PcmBuffer { data: crate::dsp::join(&left, &right), rate: out_rate })
}

/// Decodes a file to stereo at `out_rate` (or its own rate when `None`).
/// Returns the samples, their rate and the file's own channel count.
pub fn load_stereo(path: &Path, out_rate: Option<u32>) -> Result<(Vec<f32>, u32, usize), String> {
    let mut samples: Vec<f32> = Vec::new();
    let (info, _) = decode(path, Some(MAX_PREVIEW_SECONDS), |_, s| samples.extend_from_slice(s))?;
    let rate = out_rate.unwrap_or(info.sample_rate);
    let buf = to_stereo(&samples, info.channels, info.sample_rate, rate)?;
    Ok((buf.data, rate, info.channels))
}

impl EngineThread {
    fn new(
        device: Option<String>,
        volume: f32,
        emit: EmitPlayback,
        emit_transport: EmitTransport,
        emit_pattern: EmitPattern,
        out: Outbound,
    ) -> EngineThread {
        let (events_tx, events_rx) = bounded(64);
        EngineThread {
            device,
            output: None,
            mixer: Arc::new(Mutex::new(Mixer::new(48_000, volume))),
            events_tx,
            events_rx,
            emit,
            emit_transport,
            emit_pattern,
            cache: VecDeque::new(),
            volume,
            click: false,
            last_sound: Instant::now(),
            current: None,
            progression: None,
            slicing: None,
            midi_voice: Preset::Keys,
            clips: VecDeque::new(),
            out,
            midi_output: MidiOutput::default(),
            sending: None,
            serial: 0,
        }
    }

    fn open_output(&mut self) {
        self.output = None;
        let host = cpal::default_host();
        let wanted = self.device.as_ref().and_then(|name| host.output_devices().ok()?.find(|d| d.name().map(|n| &n == name).unwrap_or(false)));
        let Some(device) = wanted.or_else(|| host.default_output_device()) else {
            self.emit_error(None, "No audio output device found");
            return;
        };
        let supported = match device.default_output_config() {
            Ok(c) => c,
            Err(e) => {
                self.emit_error(None, &format!("Audio output unavailable: {e}"));
                return;
            }
        };
        let format = supported.sample_format();
        let config: cpal::StreamConfig = supported.into();
        let rate = config.sample_rate.0;
        if self.cache.front().is_some_and(|c| c.buf.rate != rate) {
            self.cache.clear();
        }
        let mut mixer = Mixer::new(rate, self.volume);
        mixer.click_on = self.click;
        *self.mixer.lock() = mixer;
        let (m, ev) = (self.mixer.clone(), self.events_tx.clone());
        let stream = match format {
            cpal::SampleFormat::F32 => build_stream::<f32>(&device, &config, m, ev),
            cpal::SampleFormat::I16 => build_stream::<i16>(&device, &config, m, ev),
            cpal::SampleFormat::U16 => build_stream::<u16>(&device, &config, m, ev),
            cpal::SampleFormat::I32 => build_stream::<i32>(&device, &config, m, ev),
            other => Err(format!("unsupported sample format {other:?}")),
        };
        match stream.and_then(|s| s.play().map(|_| s).map_err(|e| e.to_string())) {
            Ok(s) => self.output = Some(Output { _stream: s, rate }),
            Err(e) => self.emit_error(None, &format!("Could not open audio output: {e}")),
        }
    }

    fn output_rate(&self) -> Option<u32> {
        self.output.as_ref().map(|o| o.rate)
    }

    fn emit_error(&self, id: Option<i64>, msg: &str) {
        (self.emit)(PlaybackEvent::bare(id, "error", Some(msg.into())));
    }

    fn emit_state(&self, state: &'static str) {
        if let Some(s) = &self.sending {
            (self.emit)(s.event(state));
            return;
        }
        let mut m = self.mixer.lock();
        let ev = match m.current() {
            Some(v) => {
                // Seconds of the file per frame.
                let sr = v.src.rate as f64 / v.time_scale;
                PlaybackEvent {
                    id: Some(v.id),
                    state,
                    timeline: v.pos / sr,
                    length: v.src.frames as f64 / sr,
                    rate: v.speed() * v.time_scale,
                    reverse: v.src.reverse,
                    region_start: v.src.start as f64 / sr,
                    region_end: v.src.end as f64 / sr,
                    kept: v.src.kept.iter().map(|&(a, b)| (a as f64 / sr, b as f64 / sr)).collect(),
                    looping: v.looping,
                    message: None,
                }
            }
            None => PlaybackEvent::bare(None, state, None),
        };
        drop(m);
        (self.emit)(ev);
    }

    fn buffer_for(&mut self, path: &Path, rate: u32) -> Result<Arc<PcmBuffer>, String> {
        let mtime = std::fs::metadata(path).and_then(|m| m.modified()).ok();
        if let Some(i) = self.cache.iter().position(|c| c.path == path && c.mtime == mtime) {
            let c = self.cache.remove(i).expect("index from position");
            let buf = c.buf.clone();
            self.cache.push_front(c);
            return Ok(buf);
        }
        let (data, _, _) = load_stereo(path, Some(rate))?;
        let buf = Arc::new(PcmBuffer { data, rate });
        self.cache.push_front(Cached { path: path.to_path_buf(), mtime, buf: buf.clone() });
        let mut bytes = 0usize;
        let mut keep = 0usize;
        for c in &self.cache {
            bytes += c.buf.data.len() * 4;
            if bytes > CACHE_BYTES && keep > 0 {
                break;
            }
            keep += 1;
        }
        self.cache.truncate(keep);
        Ok(buf)
    }

    /// Replaces the current voice (crossfading from it) with one built from `current`,
    /// starting at original time `at` or at the start of the playback timeline.
    fn restart(&mut self, at: Option<f64>, paused: bool) {
        let Some(cur) = &self.current else { return };
        let shaped = Arc::new(shape(&cur.raw.data, cur.raw.rate, &cur.params));
        let start = match at {
            Some(t) => shaped.frame_for((t / cur.time_scale).clamp(shaped.start as f64 / shaped.rate as f64, shaped.end as f64 / shaped.rate as f64)),
            None => 0.0,
        };
        let mut voice = Voice::new(cur.id, shaped, cur.params.clone(), start, cur.looping);
        voice.time_scale = cur.time_scale;
        if paused {
            voice.target = 0.0;
        }
        let mut m = self.mixer.lock();
        m.release_all();
        m.voices.push(voice);
    }

    fn current_time(&mut self) -> Option<(f64, bool)> {
        let mut m = self.mixer.lock();
        m.current().map(|v| (v.src.original_time(v.pos) * v.time_scale, v.target == 0.0))
    }

    fn play(&mut self, id: i64, path: PathBuf, start: Option<f64>, looping: bool, params: ProcessParams, midi: Option<MidiPlay>) {
        self.stop_sending();
        self.stop_pattern();
        let midi = match midi {
            Some(m) if self.midi_output.enabled => return self.send_midi(id, &path, start, looping, params, m),
            m => m,
        };
        if self.output.is_none() {
            self.open_output();
        }
        let Some(rate) = self.output_rate() else { return };
        let current = match midi {
            Some(m) => self.midi_current(id, &path, looping, params, m, rate),
            None => self.buffer_for(&path, rate).map(|raw| Current { id, raw, params, looping, time_scale: 1.0, midi: None }),
        };
        match current {
            Ok(c) => {
                self.current = Some(c);
                self.restart(start, false);
                self.emit_state("playing");
            }
            Err(e) => self.emit_error(Some(id), &format!("Can't play this file: {e}")),
        }
    }

    fn clip_for(&mut self, path: &Path) -> Result<Arc<Clip>, String> {
        let mtime = std::fs::metadata(path).and_then(|m| m.modified()).ok();
        if let Some((_, _, c)) = self.clips.iter().find(|(p, m, _)| p == path && *m == mtime) {
            return Ok(c.clone());
        }
        let clip = Arc::new(midi::read_file(path)?);
        self.clips.push_front((path.to_path_buf(), mtime, clip.clone()));
        self.clips.truncate(16);
        Ok(clip)
    }

    /// A MIDI file rendered for playing: its notes on the chosen voice, its drums on the kit's one-shots.
    fn midi_current(&mut self, id: i64, path: &Path, looping: bool, params: ProcessParams, m: MidiPlay, rate: u32) -> Result<Current, String> {
        let clip = self.clip_for(path)?;
        let drums = Drums::of(&clip, m.category.as_deref());
        let used: HashSet<DrumRole> = clip.notes.iter().filter(|n| drums.is_drum(n)).map(|n| DrumRole::of(n.key)).collect();
        let kit = m
            .kit
            .into_iter()
            .filter(|(role, _)| used.contains(role))
            // A one-shot that can't be read leaves its drum silent rather than the whole preview.
            .filter_map(|(role, p)| self.buffer_for(&p, rate).ok().map(|b| (role, b)))
            .collect();
        let (setup, time_scale) = midi_setup(&clip, &params, looping, self.midi_voice);
        let midi = MidiCurrent { clip, drums, kit, requested: params, setup };
        Ok(Current { id, raw: render_midi(&midi, rate), params: midi_voice_params(&setup), looping, time_scale, midi: Some(midi) })
    }

    /// Renders the MIDI file that's playing again when the tempo, pitch, voice or looping changed,
    /// and carries on from the same place.
    fn refresh_midi(&mut self) {
        let Some(rate) = self.output_rate() else { return };
        let Some((t, paused)) = self.current_time() else { return };
        let voice = self.midi_voice;
        let Some(cur) = self.current.as_mut() else { return };
        let Some(m) = cur.midi.as_mut() else { return };
        let (setup, time_scale) = midi_setup(&m.clip, &m.requested, cur.looping, voice);
        if setup == m.setup && time_scale == cur.time_scale {
            return;
        }
        m.setup = setup;
        cur.raw = render_midi(m, rate);
        cur.params = midi_voice_params(&setup);
        cur.time_scale = time_scale;
        self.restart(Some(t), paused);
        self.emit_state_if_active();
    }

    /// Sends a MIDI file out instead of rendering it: no audio device is opened for it.
    fn send_midi(&mut self, id: i64, path: &Path, start: Option<f64>, looping: bool, params: ProcessParams, m: MidiPlay) {
        // Whatever was playing stops, as when another sample starts.
        self.current = None;
        self.mixer.lock().release_all();
        let clip = match self.clip_for(path) {
            Ok(c) => c,
            Err(e) => return self.emit_error(Some(id), &format!("Can't play this file: {e}")),
        };
        let drums = Drums::of(&clip, m.category.as_deref());
        let (setup, time_scale) = midi_setup(&clip, &params, looping, self.midi_voice);
        let beat = start.map_or(0.0, |t| t / (setup.seconds_per_beat * time_scale)).clamp(0.0, clip.beats);
        let transport = Transport { at: Instant::now(), beat, per_second: 1.0 / setup.seconds_per_beat, paused: false };
        self.serial += 1;
        let s = Sending { id, serial: self.serial, clip, drums, requested: params, looping, setup, time_scale, transport };
        self.out.port.play(s.serial, Arc::new(self.part_of(&s)), transport, looping);
        self.sending = Some(s);
        self.emit_state("playing");
    }

    fn part_of(&self, s: &Sending) -> midi_out::Part {
        midi_out::part(&s.clip, s.drums, s.setup.semitones, self.midi_output.channel)
    }

    /// Lets go of the MIDI file going out, if there is one.
    fn stop_sending(&mut self) {
        if self.sending.take().is_some() {
            self.out.port.stop();
        }
    }

    /// Sends the file going out again from where it is, after its notes changed: a new key or channel.
    fn resend(&mut self) {
        let now = Instant::now();
        let Some(s) = self.sending.as_ref() else { return };
        let part = Arc::new(self.part_of(s));
        let Some(s) = self.sending.as_mut() else { return };
        let beat = s.beat(now);
        s.transport = Transport { at: now, beat, per_second: 1.0 / s.setup.seconds_per_beat, paused: s.transport.paused };
        self.out.port.play(s.serial, part, s.transport, s.looping);
    }

    /// The transport and play controls for a MIDI file going out. Returns false for anything else.
    fn handle_sending(&mut self, cmd: &Cmd) -> bool {
        let now = Instant::now();
        let voice = self.midi_voice;
        let Some(s) = self.sending.as_mut() else { return false };
        let per_second = s.transport.per_second;
        match cmd {
            Cmd::Pause => {
                s.transport = s.transport.from(now, per_second, true);
                self.out.port.jump(s.transport, s.looping);
                self.emit_state("paused");
            }
            Cmd::Resume => {
                s.transport = s.transport.from(now, per_second, false);
                self.out.port.retime(s.transport, s.looping);
                self.emit_state("playing");
            }
            Cmd::Stop => {
                self.stop_sending();
                self.emit_state("stopped");
            }
            Cmd::Seek(seconds) => {
                let beat = (seconds / s.file_beat()).clamp(0.0, s.clip.beats);
                s.transport = Transport { at: now, beat, ..s.transport };
                self.out.port.jump(s.transport, s.looping);
                self.emit_state_if_active();
            }
            Cmd::SetLoop(looping) => {
                s.looping = *looping;
                s.transport = s.transport.from(now, per_second, s.transport.paused);
                self.out.port.retime(s.transport, s.looping);
                self.emit_state_if_active();
            }
            Cmd::SetParams(params) => {
                s.requested = params.clone();
                let (setup, time_scale) = midi_setup(&s.clip, &s.requested, s.looping, voice);
                let notes_moved = setup.semitones != s.setup.semitones;
                let retimed = setup.seconds_per_beat != s.setup.seconds_per_beat;
                s.setup = setup;
                s.time_scale = time_scale;
                if notes_moved {
                    self.resend();
                } else if retimed {
                    s.transport = s.transport.from(now, 1.0 / setup.seconds_per_beat, s.transport.paused);
                    self.out.port.retime(s.transport, s.looping);
                }
                self.emit_state_if_active();
            }
            _ => return false,
        }
        true
    }

    fn set_midi_output(&mut self, o: MidiOutput) {
        let channel_changed = o.channel != self.midi_output.channel;
        self.midi_output = o;
        if self.sending.is_none() {
            return;
        }
        if !self.midi_output.enabled {
            // The UI plays it again on Saga's sounds.
            self.stop_sending();
            self.emit_state("stopped");
        } else if channel_changed {
            self.resend();
        }
    }

    fn out_event(&mut self, ev: OutEvent) {
        let serial = match &ev {
            OutEvent::Ended(s) | OutEvent::Failed(s, _) => *s,
        };
        let Some(id) = self.sending.as_ref().filter(|s| s.serial == serial).map(|s| s.id) else { return };
        self.sending = None;
        match ev {
            OutEvent::Ended(_) => (self.emit)(PlaybackEvent::bare(Some(id), "ended", None)),
            OutEvent::Failed(_, e) => self.emit_error(Some(id), &e),
        }
    }

    /// Says playback stopped because the audio output went away or changed. A MIDI file going out
    /// to MIDI out doesn't use it, so it carries on and nothing is said.
    fn emit_audio_stopped(&self) {
        if self.sending.is_none() {
            self.emit_state("stopped");
        }
    }

    fn emit_state_if_active(&self) {
        if let Some(s) = &self.sending {
            return self.emit_state(if s.transport.paused { "paused" } else { "playing" });
        }
        let state = {
            let mut m = self.mixer.lock();
            m.current().map(|v| if v.target == 0.0 { "paused" } else { "playing" })
        };
        if let Some(s) = state {
            self.emit_state(s);
        }
    }

    fn set_params(&mut self, params: ProcessParams) {
        let Some(cur) = self.current.as_mut() else { return };
        if let Some(m) = cur.midi.as_mut() {
            m.requested = params;
            self.refresh_midi();
            return;
        }
        let old = std::mem::replace(&mut cur.params, params.clone());
        let Some((t, paused)) = self.current_time() else { return };
        let same_kind = self.mixer.lock().current().map(|v| v.render.kind()) == Some(render_kind(&params));
        if old.same_shape(&params) && same_kind {
            // Tempo, pitch and click changes apply in place, no restart.
            if let Some(v) = self.mixer.lock().current() {
                v.params = params;
            }
        } else {
            self.restart(Some(t), paused);
        }
        self.emit_state_if_active();
    }

    /// The sample as the pattern cuts it: the preview's own path up to the tempo and pitch, which the grains do.
    fn sliced(&mut self, play: &PatternPlay, rate: u32) -> Result<Arc<Shaped>, String> {
        let same = |s: &&Slicing| s.path == play.path && s.src.rate == rate && s.params.same_shape(&play.params);
        if let Some(s) = self.slicing.as_ref().filter(same) {
            return Ok(s.src.clone());
        }
        let raw = self.buffer_for(&play.path, rate).map_err(|e| format!("Can't play this file: {e}"))?;
        Ok(Arc::new(shape(&raw.data, raw.rate, &play.params)))
    }

    /// `take` records it from its first step.
    fn play_pattern(&mut self, play: PatternPlay, step: Option<usize>, take: Option<NewTake>) {
        // It takes the place of a preview or a progression.
        self.stop_sequence();
        if self.sending.is_some() || self.mixer.lock().current().is_some() {
            self.stop_sending();
            self.mixer.lock().release_all();
            self.emit_state("stopped");
        }
        if self.output.is_none() {
            self.open_output();
        }
        // Opening the output has already said why it couldn't.
        let Some(rate) = self.output_rate() else { return (self.emit_pattern)(PatternEvent::default()) };
        let started = self.sliced(&play, rate).and_then(|src| {
            let player = match step {
                Some(step) => Player::new_step(src.clone(), &play.params, &play.pattern, step),
                None => Player::new(src.clone(), &play.params, &play.pattern),
            };
            self.let_go_of_pattern();
            self.serial += 1;
            let (live, tap) = Live::start(player, rate, self.serial, step.is_some(), take, self.emit_pattern.clone())?;
            self.mixer.lock().taps.push(tap);
            Ok(Slicing { live, serial: self.serial, once: step.is_some(), path: play.path, params: play.params, src })
        });
        match started {
            Ok(s) => self.slicing = Some(s),
            Err(e) => self.fail_pattern(e),
        }
    }

    fn record_pattern(&mut self, play: PatternPlay, take: NewTake) {
        match self.slicing.as_ref().filter(|s| !s.once) {
            Some(s) => s.live.record(take),
            None => self.play_pattern(play, None, Some(take)),
        }
    }

    fn change_pattern(&mut self, play: PatternPlay) {
        let Some(rate) = self.output_rate().filter(|_| self.slicing.is_some()) else { return };
        // Reading another sample takes a moment. The one that's playing goes on until it's ready.
        match self.sliced(&play, rate) {
            Ok(src) => {
                let Some(s) = self.slicing.as_mut() else { return };
                (s.path, s.params, s.src) = (play.path, play.params.clone(), src.clone());
                s.live.change(Change { src, params: play.params, pattern: play.pattern });
            }
            Err(e) => self.fail_pattern(e),
        }
    }

    /// Fades the pattern out and ends its thread, without saying so. Returns whether one was playing.
    fn let_go_of_pattern(&mut self) -> bool {
        self.mixer.lock().taps.iter_mut().for_each(Tap::release);
        self.slicing.take().is_some()
    }

    fn stop_pattern(&mut self) {
        if self.let_go_of_pattern() {
            (self.emit_pattern)(PatternEvent::default());
        }
    }

    fn fail_pattern(&mut self, message: String) {
        self.let_go_of_pattern();
        (self.emit_pattern)(PatternEvent { message: Some(message), ..Default::default() });
    }

    fn play_sequence(&mut self, seq: Sequence) {
        self.stop_pattern();
        if self.output.is_none() {
            self.open_output();
        }
        let Some(rate) = self.output_rate() else { return };
        let tempo_frames = 60.0 * rate as f64 / seq.bpm.clamp(20.0, 400.0);
        let mut m = self.mixer.lock();
        let now = m.clock as f64;
        match (self.progression.as_mut(), m.transport) {
            (Some(p), Some(grid)) => {
                // Same place in the pattern; notes not yet started are scheduled again from it.
                p.seq = seq;
                m.synth.drop_pending_seq();
                p.until = grid.beat_at(now);
            }
            _ => {
                let lp = m.loop_beats();
                m.transport = Some(start_grid(now, 0.02 * rate as f64, tempo_frames, lp));
                m.last_transport_click = i64::MIN;
                self.progression = Some(Progression { seq, until: 0.0, following: lp.map_or(0, |l| l.serial), reported: i64::MIN });
            }
        }
        drop(m);
        self.tick_sequence();
    }

    fn stop_sequence(&mut self) {
        if self.progression.take().is_none() {
            return;
        }
        {
            let mut m = self.mixer.lock();
            m.transport = None;
            m.synth.release_seq();
        }
        (self.emit_transport)(TransportEvent { playing: false, beat: 0.0, bpm: 0.0 });
    }

    /// Keeps the progression's grid on the loop or tempo it should follow, and schedules the
    /// notes due in the next moment.
    fn tick_sequence(&mut self) {
        if self.progression.is_none() {
            return;
        }
        let Some(rate) = self.output_rate() else {
            self.stop_sequence();
            return;
        };
        let Some(p) = self.progression.as_mut() else { return };
        let tempo_frames = 60.0 * rate as f64 / p.seq.bpm.clamp(20.0, 400.0);
        let (grid, now) = {
            let mut m = self.mixer.lock();
            let now = m.clock as f64;
            let Some(mut grid) = m.transport else { return };
            let lp = m.loop_beats();
            // 2 ms: well under what you'd hear, well over rounding.
            if let Some(g) = follow(grid, now, tempo_frames, lp, p.following, 0.002 * rate as f64) {
                grid = g;
                m.transport = Some(g);
                m.synth.drop_pending_seq();
                p.until = g.beat_at(now);
                // The playhead needs the new tempo now, not at the next beat.
                p.reported = i64::MIN;
            }
            p.following = lp.map_or(0, |l| l.serial);
            (grid, now)
        };
        let horizon = grid.beat_at(now + LOOKAHEAD * rate as f64);
        let notes: Vec<Scheduled> = due(&p.seq, p.until, horizon)
            .into_iter()
            .map(|(beat, n)| Scheduled {
                note: n.note,
                frame: grid.frame_at(beat).round().max(0.0) as u64,
                hold: (n.length * grid.beat_frames) as usize,
                velocity: n.velocity,
            })
            .collect();
        p.until = p.until.max(horizon);
        if !notes.is_empty() {
            let batch = Batch::scheduled(&notes, p.seq.preset, rate);
            self.mixer.lock().add_notes(batch);
        }
        let beat = grid.beat_at(now);
        if beat.floor() as i64 != p.reported {
            p.reported = beat.floor() as i64;
            (self.emit_transport)(TransportEvent { playing: true, beat, bpm: grid.bpm(rate) });
        }
    }

    fn handle(&mut self, cmd: Cmd) {
        if self.handle_sending(&cmd) {
            return;
        }
        match cmd {
            Cmd::Play { id, path, start, looping, params, midi } => self.play(id, path, start, looping, params, midi),
            Cmd::Pause => {
                if let Some(v) = self.mixer.lock().current() {
                    v.target = 0.0;
                }
                self.emit_state("paused");
            }
            Cmd::Resume => {
                if let Some(v) = self.mixer.lock().current() {
                    v.target = 1.0;
                }
                self.emit_state("playing");
            }
            Cmd::Stop => {
                self.mixer.lock().release_all();
                self.emit_state("stopped");
            }
            Cmd::Seek(seconds) => {
                let Some((_, paused)) = self.current_time() else { return };
                self.restart(Some(seconds), paused);
                self.emit_state(if paused { "paused" } else { "playing" });
            }
            Cmd::SetLoop(looping) => {
                if let Some(c) = self.current.as_mut() {
                    c.looping = looping;
                    // A MIDI file's last notes ring into its start only when it loops.
                    if c.midi.is_some() {
                        self.refresh_midi();
                        return;
                    }
                }
                if let Some(v) = self.mixer.lock().current() {
                    v.looping = looping;
                }
                self.emit_state_if_active();
            }
            Cmd::SetMidiVoice(preset) => {
                self.midi_voice = preset;
                self.refresh_midi();
            }
            Cmd::SetMidiOutput(o) => self.set_midi_output(o),
            Cmd::SetParams(params) => self.set_params(params),
            Cmd::SetClick(on) => {
                self.click = on;
                self.mixer.lock().click_on = on;
            }
            Cmd::PlayNotes { notes, preset } => {
                if notes.is_empty() {
                    return;
                }
                if self.output.is_none() {
                    self.open_output();
                }
                let Some(rate) = self.output_rate() else { return };
                let batch = Batch::new(&notes, preset, rate);
                self.mixer.lock().add_notes(batch);
            }
            Cmd::StopNotes => self.mixer.lock().synth.release_all(),
            Cmd::PlaySequence(seq) => self.play_sequence(seq),
            Cmd::StopSequence => self.stop_sequence(),
            Cmd::PlayPattern { play, step } => self.play_pattern(play, step, None),
            Cmd::RecordPattern { play, take } => self.record_pattern(play, take),
            Cmd::FinishPatternTake => {
                if let Some(s) = &self.slicing {
                    s.live.finish_take();
                }
            }
            Cmd::ChangePattern(play) => self.change_pattern(play),
            Cmd::StopPattern => self.stop_pattern(),
            Cmd::SetVolume(v) => {
                self.volume = v.clamp(0.0, 1.5);
                self.mixer.lock().target_gain = self.volume;
            }
            Cmd::SetDevice(name) => {
                // The new device opens on the next play.
                self.device = name;
                self.stop_sequence();
                self.stop_pattern();
                let mut m = self.mixer.lock();
                m.voices.clear();
                m.taps.clear();
                m.synth.clear();
                drop(m);
                self.output = None;
                self.emit_audio_stopped();
            }
        }
    }

    fn run(mut self, rx: Receiver<Cmd>) {
        let events_rx = self.events_rx.clone();
        let out_rx = self.out.events.clone();
        loop {
            let idle = if self.progression.is_some() { SEQUENCE_TICK } else { Duration::from_secs(5) };
            select! {
                recv(rx) -> cmd => {
                    let Ok(cmd) = cmd else { break };
                    // Holding an arrow key queues many plays, and dragging a control queues many
                    // parameter changes; only the newest of each matters.
                    let mut pending = vec![cmd];
                    while let Ok(next) = rx.try_recv() {
                        pending.push(next);
                    }
                    let last_play = pending.iter().rposition(|c| matches!(c, Cmd::Play { .. }));
                    let last_params = pending.iter().rposition(|c| matches!(c, Cmd::SetParams(_)));
                    let last_pattern = pending.iter().rposition(|c| matches!(c, Cmd::ChangePattern(_)));
                    for (i, c) in pending.into_iter().enumerate() {
                        match c {
                            Cmd::Play { .. } if Some(i) != last_play => continue,
                            Cmd::SetParams(_) if Some(i) != last_params => continue,
                            Cmd::ChangePattern(_) if Some(i) != last_pattern => continue,
                            _ => self.handle(c),
                        }
                    }
                }
                recv(events_rx) -> ev => {
                    match ev {
                        Ok(MixEvent::Ended(id)) => (self.emit)(PlaybackEvent::bare(Some(id), "ended", None)),
                        Ok(MixEvent::PatternEnded(serial)) => {
                            if self.slicing.as_ref().is_some_and(|s| s.serial == serial) {
                                self.stop_pattern();
                            }
                        }
                        Ok(MixEvent::StreamError(e)) => {
                            // Usually the device went away; the next play reopens whatever is available.
                            eprintln!("saga: audio stream error: {e}");
                            self.stop_sequence();
                            self.stop_pattern();
                            let mut m = self.mixer.lock();
                            m.voices.clear();
                            m.taps.clear();
                            m.synth.clear();
                            drop(m);
                            self.output = None;
                            self.emit_audio_stopped();
                        }
                        Err(_) => break,
                    }
                }
                recv(out_rx) -> ev => {
                    if let Ok(ev) = ev {
                        self.out_event(ev);
                    }
                }
                default(idle) => {}
            }
            self.tick_sequence();
            if self.output.is_some() {
                let sounding = self.progression.is_some() || self.slicing.is_some() || {
                    let m = self.mixer.lock();
                    !m.voices.is_empty() || !m.taps.is_empty() || m.synth.active()
                };
                if sounding {
                    self.last_sound = Instant::now();
                } else if self.last_sound.elapsed() > RELEASE_OUTPUT_AFTER {
                    self.output = None;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dsp::Mode;

    fn tone(frames: usize) -> Arc<Shaped> {
        let data: Vec<f32> = (0..frames)
            .flat_map(|i| {
                let s = (i as f32 / 48_000.0 * 440.0 * std::f32::consts::TAU).sin() * 0.5;
                [s, s]
            })
            .collect();
        Arc::new(shape(&data, 48_000, &ProcessParams::default()))
    }

    fn run(m: &mut Mixer, blocks: usize, n: usize) -> (Vec<f32>, Vec<i64>) {
        let (tx, rx) = bounded(64);
        let mut out = vec![0f32; n * 2];
        let mut all = Vec::new();
        for _ in 0..blocks {
            m.render(&mut out, n, &tx);
            all.extend_from_slice(&out[..n * 2]);
        }
        let ended = rx.try_iter().filter_map(|e| if let MixEvent::Ended(id) = e { Some(id) } else { None }).collect();
        (all, ended)
    }

    #[test]
    fn stereo_conversion_and_resampling_keep_length() {
        let mono: Vec<f32> = (0..44_100).map(|i| (i as f32 / 44_100.0 * 440.0 * std::f32::consts::TAU).sin() * 0.5).collect();
        let buf = to_stereo(&mono, 1, 44_100, 48_000).unwrap();
        assert!((buf.data.len() as i64 / 2 - 48_000).abs() <= 1, "{}", buf.data.len() / 2);
        let mid = &buf.data[20_000..60_000];
        let rms = (mid.iter().map(|s| s * s).sum::<f32>() / mid.len() as f32).sqrt();
        assert!((rms - 0.354).abs() < 0.02, "{rms}");
        let same = to_stereo(&[0.1, 0.2, 0.3, 0.4], 2, 48_000, 48_000).unwrap();
        assert_eq!(same.data, vec![0.1, 0.2, 0.3, 0.4]);
    }

    #[test]
    fn midi_plays_its_beats_at_the_tempo_heard_and_reports_file_time() {
        let clip = Clip { tempo: Some(100.0), beats: 8.0, bar_beats: 4.0, tracks: 1, ..Default::default() };
        // From 100 to 120 BPM, up a whole tone: as `computeProcessing` sends it.
        let p = ProcessParams { rate: 1.2, semitones: 2.0, beat: Some(0.6), ..Default::default() };
        let (setup, time_scale) = midi_setup(&clip, &p, true, Preset::Pad);
        assert!((setup.seconds_per_beat - 0.5).abs() < 1e-12);
        assert_eq!((setup.semitones, setup.preset, setup.looping, time_scale), (2, Preset::Pad, true, 1.2));
        // No tempo from the UI: the file's own.
        let (setup, time_scale) = midi_setup(&clip, &ProcessParams::default(), false, Preset::Keys);
        assert!((setup.seconds_per_beat - 0.6).abs() < 1e-12);
        assert_eq!(time_scale, 1.0);

        // Rendered at 120 BPM, eight beats take four seconds; the voice reports them as the file's 4.8.
        let m = MidiCurrent { clip: Arc::new(clip), drums: Drums::None, kit: Vec::new(), requested: p.clone(), setup: midi_setup(&Clip { tempo: Some(100.0), beats: 8.0, bar_beats: 4.0, ..Default::default() }, &p, true, Preset::Keys).0 };
        let raw = render_midi(&m, 48_000);
        assert_eq!(raw.data.len(), 2 * 4 * 48_000);
        let mut v = Voice::new(1, Arc::new(shape(&raw.data, 48_000, &midi_voice_params(&m.setup))), midi_voice_params(&m.setup), 0.0, true);
        v.time_scale = 1.2;
        let file_seconds = v.src.frames as f64 / (v.src.rate as f64 / v.time_scale);
        assert!((file_seconds - 4.8).abs() < 1e-9);
        assert_eq!(v.beat(), Some(0.5), "the click follows the beats heard");
    }

    #[test]
    fn a_midi_file_going_out_says_where_it_is_as_a_voice_playing_it_would() {
        let clip = Arc::new(Clip { tempo: Some(100.0), beats: 8.0, bar_beats: 4.0, tracks: 1, ..Default::default() });
        // At 120 BPM from 100, so two beats a second.
        let p = ProcessParams { rate: 1.2, beat: Some(0.6), ..Default::default() };
        let (setup, time_scale) = midi_setup(&clip, &p, true, Preset::Keys);
        let now = Instant::now();
        let started = now.checked_sub(Duration::from_secs(5)).unwrap();
        let transport = Transport { at: started, beat: 0.0, per_second: 1.0 / setup.seconds_per_beat, paused: true };
        let mut s = Sending { id: 4, serial: 1, clip, drums: Drums::None, requested: p, looping: true, setup, time_scale, transport };
        let paused = s.event("paused");
        assert_eq!((paused.id, paused.timeline, paused.region_end, paused.rate), (Some(4), 0.0, 4.8, 1.2));
        // Five seconds in: ten beats, so two beats into the loop's second pass, in seconds of the file.
        s.transport.paused = false;
        let e = s.event("playing");
        assert!((e.timeline - 1.2).abs() < 0.05 && e.length == 4.8 && e.looping, "{e:?}");
    }

    #[test]
    fn direct_voice_fades_in_and_ends() {
        let mut m = Mixer::new(48_000, 1.0);
        m.voices.push(Voice::new(7, tone(4_800), ProcessParams::default(), 0.0, false));
        let (out, ended) = run(&mut m, 12, 512);
        assert!(out[2].abs() < 0.05, "fades in");
        assert_eq!(ended, vec![7]);
        assert!(m.voices.is_empty());
    }

    #[test]
    fn looping_voice_wraps() {
        let mut m = Mixer::new(48_000, 1.0);
        m.voices.push(Voice::new(8, tone(1_000), ProcessParams::default(), 0.0, true));
        let (_, ended) = run(&mut m, 5, 512);
        assert!(ended.is_empty());
        assert_eq!(m.voices[0].pos as usize, (5 * 512) % 1_000);
    }

    #[test]
    fn stretched_voice_plays_at_the_new_rate_without_silence() {
        let mut m = Mixer::new(48_000, 1.0);
        let p = ProcessParams { rate: 1.25, semitones: 2.0, ..Default::default() };
        m.voices.push(Voice::new(9, tone(48_000), p, 0.0, true));
        let (out, _) = run(&mut m, 40, 480);
        let early = &out[200..960];
        assert!(early.iter().any(|s| s.abs() > 0.1), "primed output starts immediately");
        assert!(out.iter().all(|s| s.abs() <= 1.0));
        // 19,200 frames heard at 1.25x = 24,000 source frames.
        assert!((m.voices[0].pos - 24_000.0).abs() < 1.0, "{}", m.voices[0].pos);
    }

    #[test]
    fn repitch_voice_advances_faster() {
        let mut m = Mixer::new(48_000, 1.0);
        let p = ProcessParams { rate: 2.0, mode: Mode::Repitch, ..Default::default() };
        m.voices.push(Voice::new(1, tone(48_000), p, 0.0, false));
        run(&mut m, 10, 480);
        assert!((m.voices[0].pos - 9_600.0).abs() < 1e-6);
    }

    #[test]
    fn click_lands_on_every_beat() {
        let mut m = Mixer::new(48_000, 1.0);
        m.click_on = true;
        let silent = Arc::new(shape(&vec![0.0; 96_000], 48_000, &ProcessParams::default()));
        let p = ProcessParams { beat: Some(0.1), ..Default::default() };
        m.voices.push(Voice::new(2, silent, p, 0.0, false));
        let (tx, _rx) = bounded(64);
        let mut out = vec![0f32; 960];
        let (mut clicks, mut downbeats, mut loud) = (0, 0, 0f32);
        for _ in 0..90 {
            m.render(&mut out, 480, &tx);
            clicks += m.scratch.clicks.len();
            downbeats += m.scratch.clicks.iter().filter(|c| c.1).count();
            loud = out.iter().fold(loud, |a, s| a.max(s.abs()));
        }
        // 0.9 s of 0.1 s beats: beats 0..=8, every fourth one accented.
        assert_eq!(clicks, 9);
        assert_eq!(downbeats, 3);
        assert!(loud > 0.2, "audible");
    }

    #[test]
    fn progression_notes_land_with_the_click() {
        use crate::sequence::{due, SeqNote};
        let mut m = Mixer::new(48_000, 1.0);
        m.click_on = true;
        // Half-second beats, so each click has died away before the next beat.
        let grid = Grid { origin: 0.0, beat_frames: 24_000.0 };
        m.transport = Some(grid);
        let seq = Sequence { notes: vec![SeqNote { note: 60.0, start: 1.0, length: 0.5, velocity: 1.0 }], beats: 4.0, bpm: 120.0, preset: Preset::Keys };
        let notes: Vec<Scheduled> = due(&seq, 0.0, 2.0)
            .into_iter()
            .map(|(b, n)| Scheduled { note: n.note, frame: grid.frame_at(b) as u64, hold: 12_000, velocity: n.velocity })
            .collect();
        m.add_notes(Batch::scheduled(&notes, seq.preset, 48_000));

        let (tx, _rx) = bounded(64);
        let mut out = vec![0f32; 512 * 2];
        let mut clicks = Vec::new();
        let mut heard = Vec::new();
        for _ in 0..(40_000 / 512) {
            let start = m.clock;
            m.render(&mut out, 512, &tx);
            clicks.extend(m.scratch.clicks.iter().map(|c| (start + c.0 as u64, c.1)));
            heard.extend(out.chunks(2).map(|f| f[0]));
        }
        assert_eq!(clicks, vec![(0, true), (24_000, false)]);
        // Both the click and the note start from zero on beat 1, so the first sound is the frame after.
        let first = heard[12_000..].iter().position(|v| *v != 0.0).unwrap() + 12_000;
        assert_eq!(first, 24_001);
        // More energy than the click alone on beat 0, so the note is there too.
        let energy = |x: &[f32]| x.iter().map(|v| v * v).sum::<f32>();
        let (with_note, click_only) = (energy(&heard[24_000..24_480]), energy(&heard[..480]));
        assert!(with_note > click_only * 1.2, "{with_note} vs {click_only}");
    }

    #[test]
    fn a_playing_loop_gives_the_beats_and_the_click() {
        let mut m = Mixer::new(48_000, 1.0);
        m.click_on = true;
        m.transport = Some(Grid { origin: 0.0, beat_frames: 24_000.0 });
        // Two seconds, stereo.
        let silent = Arc::new(shape(&vec![0.0; 192_000], 48_000, &ProcessParams::default()));
        // Beats of 0.1 s of the original, played at double speed.
        let p = ProcessParams { beat: Some(0.1), rate: 2.0, mode: Mode::Repitch, ..Default::default() };
        m.voices.push(Voice::new(3, silent, p, 0.0, true));
        let (tx, _rx) = bounded(64);
        let mut out = vec![0f32; 480 * 2];
        let mut clicks = 0;
        for _ in 0..50 {
            m.render(&mut out, 480, &tx);
            clicks += m.scratch.clicks.len();
        }
        // 24,000 frames: 48,000 of the loop at 4,800 per beat, and no clicks from the progression.
        assert_eq!(clicks, 10);
        let lp = m.loop_beats().unwrap();
        assert!((lp.beat - 10.0).abs() < 1e-9, "{}", lp.beat);
        assert_eq!(lp.beat_frames, 2_400.0);
        assert_eq!(lp.to_wrap, 24_000.0);
    }

    // ---- the Slicer's pattern ----

    /// Two seconds that never repeat, so a frame out of place shows.
    fn sweep() -> Arc<Shaped> {
        let data: Vec<f32> = (0..96_000).flat_map(|i| [(i as f32 * i as f32 * 2e-6).sin() * 0.4, (i as f32 * 0.03).sin() * 0.3]).collect();
        Arc::new(shape(&data, 48_000, &ProcessParams::default()))
    }

    fn pattern(cells: usize) -> Pattern {
        use crate::cells::Step;
        let steps = (0..cells).map(|cell| Step { cell, ambient: 0.2, ..Step::default() }).collect();
        Pattern { lines: (0..cells).map(|i| i as f64 / cells as f64).collect(), steps, ..Pattern::default() }
    }

    type Said = Arc<Mutex<Vec<PatternEvent>>>;

    /// A mixer with a pattern playing in it, and what the pattern says.
    fn playing(player: Player, once: bool) -> (Mixer, Live, Said) {
        let said: Said = Default::default();
        let to = said.clone();
        let (live, tap) = Live::start(player, 48_000, 1, once, None, Arc::new(move |e| to.lock().push(e))).unwrap();
        let mut m = Mixer::new(48_000, 1.0);
        m.taps.push(tap);
        (m, live, said)
    }

    /// Plays `frames` in blocks of `n`, as fast as the pattern is made. Returns what's heard and the clicks' frames.
    fn hear(m: &mut Mixer, frames: usize, n: usize) -> (Vec<f32>, Vec<(usize, bool)>) {
        let (tx, _rx) = bounded(64);
        let (mut out, mut clicks) = (vec![0f32; frames * 2], Vec::new());
        for (i, block) in out.chunks_mut(n * 2).enumerate() {
            let len = block.len() / 2;
            let deadline = Instant::now() + Duration::from_secs(10);
            while m.taps.iter().any(|t| !t.ready(len)) {
                assert!(Instant::now() < deadline, "the pattern stopped coming");
                std::thread::sleep(Duration::from_millis(1));
            }
            m.render(block, len, &tx);
            clicks.extend(m.scratch.clicks.iter().map(|c| (i * n + c.0, c.1)));
        }
        (out, clicks)
    }

    #[test]
    fn a_pattern_sounds_live_the_way_it_renders() {
        let (src, p) = (sweep(), pattern(8));
        let mut offline = vec![0f32; 3 * 96_000];
        Player::new(src.clone(), &ProcessParams::default(), &p).render(&mut offline);
        // Small blocks, odd ones, and more at once than the thread keeps ready to begin with.
        for n in [128, 441, 4096] {
            let (mut m, _live, _) = playing(Player::new(src.clone(), &ProcessParams::default(), &p), false);
            let (heard, _) = hear(&mut m, offline.len() / 2, n);
            assert!(heard == offline, "blocks of {n}");
        }
    }

    /// Waits for the last thing a pattern said to be `right`. Its thread may be a while on a busy computer.
    fn said_at_last(said: &Said, right: impl Fn(&PatternEvent) -> bool) -> PatternEvent {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let last = said.lock().last().cloned();
            match last {
                Some(e) if right(&e) => return e,
                _ => assert!(Instant::now() < deadline, "it said {last:?}"),
            }
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    #[test]
    fn a_pattern_says_which_step_is_heard() {
        let (mut m, live, said) = playing(Player::new(sweep(), &ProcessParams::default(), &pattern(8)), false);
        hear(&mut m, 480, 480);
        let e = said_at_last(&said, |e| e.playing);
        assert_eq!((e.step, e.seconds), (0, 0.25));
        // Made, but not heard yet: 10 ms before step 2.
        hear(&mut m, 12_000 - 960, 480);
        std::thread::sleep(Duration::from_millis(30));
        assert_eq!(said.lock().last().map(|e| e.step), Some(0));
        hear(&mut m, 2_400, 480);
        let e = said_at_last(&said, |e| e.step == 1);
        assert!((0.0..=0.17).contains(&e.at), "{}", e.at);
        // Twice as fast: the step it's in is reported again, half as long.
        let src = sweep();
        live.change(Change { src, params: ProcessParams { rate: 2.0, ..Default::default() }, pattern: Pattern { bpm: 240.0, ..pattern(8) } });
        let deadline = Instant::now() + Duration::from_secs(10);
        while said.lock().last().map(|e| e.seconds) != Some(0.125) {
            assert!(Instant::now() < deadline, "the change was never heard");
            hear(&mut m, 480, 480);
            std::thread::sleep(Duration::from_millis(10));
        }
        // Its thread ends with it.
        drop(live);
        let n = said.lock().len();
        std::thread::sleep(Duration::from_millis(30));
        assert_eq!(said.lock().len(), n);
    }

    #[test]
    fn the_click_follows_the_pattern() {
        // Two seconds at 120 are four beats; without its last step the pattern is 3.5.
        let mut p = pattern(8);
        p.steps[7].skip = true;
        let (mut m, _live, _) = playing(Player::new(sweep(), &ProcessParams::default(), &p), false);
        m.click_on = true;
        let (_, clicks) = hear(&mut m, 48_000 * 4, 512);
        let beats = [0, 24_000, 48_000, 72_000, 84_000, 108_000, 132_000, 156_000, 168_000];
        assert_eq!(clicks.iter().map(|c| c.0).collect::<Vec<_>>(), beats, "starts over with the pattern");
        assert_eq!(clicks.iter().map(|c| c.1).collect::<Vec<_>>(), [true, false, false, false, true, false, false, false, true]);
    }

    #[test]
    fn a_pattern_stops_at_once_and_a_single_step_ends_by_itself() {
        let (mut m, live, _) = playing(Player::new(sweep(), &ProcessParams::default(), &pattern(8)), false);
        hear(&mut m, 9_600, 480);
        // This plays faster than a sound card, so give the thread its moment to be ahead again.
        while !m.taps[0].ready(480) {
            std::thread::sleep(Duration::from_millis(1));
        }
        m.taps[0].release();
        drop(live);
        let (tx, rx) = bounded(64);
        let mut out = vec![0f32; 960];
        m.render(&mut out, 480, &tx);
        // 8 ms, though 50 ms of it is made.
        assert!(out[..200].iter().any(|s| s.abs() > 0.01) && out[800..].iter().all(|s| *s == 0.0));
        assert!(m.taps.is_empty() && rx.try_recv().is_err(), "stopped, not ended");

        let mut p = pattern(8);
        p.steps[2].ambient = 0.0;
        let (mut m, _live, _) = playing(Player::new_step(sweep(), &ProcessParams::default(), &p, 2), true);
        let mut frames = 0;
        while !m.taps.is_empty() && frames < 48_000 {
            if m.taps[0].ready(480) {
                m.render(&mut out, 480, &tx);
                frames += 480;
            }
        }
        assert!((12_000..14_400).contains(&frames), "{frames}");
        assert!(matches!(rx.try_recv(), Ok(MixEvent::PatternEnded(1))));
    }
}
