//! The Slicer's sound: a sample cut into cells, and a pattern of steps that play them as grains. A grain is
//! the part of the cell a step has chosen, played from its start, and a step plays one at every note value it's
//! set to. A step's envelope moves all of its grains together. There's one renderer for hearing a pattern and for writing it to a file, so both sound the same. It
//! takes the audio after `dsp::shape` and the tempo and key shift from `ProcessParams`, and hands out blocks of
//! any size. All buffers are stereo, interleaved.

use crate::ambient::Ambient;
use crate::dsp::{hermite, Mode, ProcessParams, Shaped, CUT_FADE_IN, CUT_FADE_OUT};
use crate::envelope::{Envelope, Filter, Shape, Target};
use serde::{Deserialize, Serialize};
use std::f64::consts::FRAC_PI_2;
use std::sync::Arc;

pub const MAX_CELLS: usize = 64;
/// Output turned all the way down is silence, not just quiet.
pub const SILENT_DB: f64 = -36.0;

/// What a grain does when its part of the cell runs out before the next one starts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Fill {
    /// Leave a gap.
    #[default]
    Stop,
    /// Start the part over.
    Repeat,
    /// Read the part slower (or faster), so it lasts exactly until the next grain.
    Stretch,
}

/// One step of the pattern: the cell it plays, the part of it, and its grains.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Step {
    pub cell: usize,
    /// Where in the cell it starts, 0–1.
    pub position: f64,
    /// How much of the cell it plays, 0–1. Never past the end of the cell.
    pub size: f64,
    /// Beats from one grain to the next. The first one starts with the step, and each cuts off the one before.
    pub grains: f64,
    /// Semitones, on top of the sample's own pitch change.
    pub tune: f64,
    /// How far the grains spread left and right, 0–1.
    pub space: f64,
    /// How much goes through the reverb and flanger, 0–1.
    pub ambient: f64,
    /// dB; `SILENT_DB` and below is silence.
    pub level: f64,
    /// Keeps its time, without a sound.
    pub mute: bool,
    pub reverse: bool,
    /// Taken out of the sequence, which gets shorter.
    pub skip: bool,
    /// What changes over the time it lasts, across all its grains.
    pub envelope: Envelope,
}

impl Default for Step {
    fn default() -> Self {
        Step {
            cell: 0,
            position: 0.0,
            size: 1.0,
            grains: 0.25,
            tune: 0.0,
            space: 0.2,
            ambient: 0.0,
            level: 0.0,
            mute: false,
            reverse: false,
            skip: false,
            envelope: Envelope::default(),
        }
    }
}

/// The cells and what's played on them. It isn't tied to a sample, so the same pattern can be tried on many.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Pattern {
    /// Where each cell begins, as fractions of the shaped sample. The last cell runs to its end.
    pub lines: Vec<f64>,
    /// One step per cell, in order.
    pub steps: Vec<Step>,
    /// The tempo you hear, for steps and grains counted in beats.
    pub bpm: f64,
    /// How long each step lasts, or as long as its own cell, which keeps the sample's groove.
    pub step_beats: Option<f64>,
    pub fill: Fill,
    /// On top of every step's level (+6 dB output).
    pub gain_db: f64,
}

impl Default for Pattern {
    fn default() -> Self {
        Pattern { lines: vec![0.0], steps: Vec::new(), bpm: 120.0, step_beats: None, fill: Fill::Stop, gain_db: 0.0 }
    }
}

/// `v` inside its range, or `fallback` when it isn't a number.
fn within(v: f64, lo: f64, hi: f64, fallback: f64) -> f64 {
    if v.is_finite() { v.clamp(lo, hi) } else { fallback }
}

impl Pattern {
    /// The same pattern with every value in range, cells in order, and exactly one step per cell.
    fn cleaned(&self) -> Pattern {
        let mut lines: Vec<f64> = self.lines.iter().copied().filter(|f| *f > 0.0 && *f < 1.0).collect();
        lines.push(0.0);
        lines.sort_by(f64::total_cmp);
        lines.dedup();
        lines.truncate(MAX_CELLS);
        let own = |cell| Step { cell, ..Step::default() };
        let steps = (0..lines.len()).map(|i| {
            let s = self.steps.get(i).cloned().unwrap_or_else(|| own(i));
            Step {
                cell: s.cell.min(lines.len() - 1),
                position: within(s.position, 0.0, 1.0, 0.0),
                size: within(s.size, 0.0, 1.0, 1.0),
                grains: within(s.grains, 1.0 / 64.0, 64.0, 0.25),
                tune: within(s.tune, -48.0, 48.0, 0.0),
                space: within(s.space, 0.0, 1.0, 0.0),
                ambient: within(s.ambient, 0.0, 1.0, 0.0),
                level: within(s.level, SILENT_DB, 24.0, 0.0),
                envelope: s.envelope.cleaned(),
                ..s
            }
        });
        Pattern {
            steps: steps.collect(),
            bpm: within(self.bpm, 20.0, 999.0, 120.0),
            step_beats: self.step_beats.filter(|b| b.is_finite() && *b > 0.0).map(|b| b.clamp(1.0 / 64.0, 64.0)),
            gain_db: within(self.gain_db, -48.0, 24.0, 0.0),
            fill: self.fill,
            lines,
        }
    }
}

/// A grain that's slowed down, sped up or tuned without changing its length is read in pieces that overlap by
/// half, this many seconds apart.
const PIECE: f64 = 1.0 / 32.0;
/// Seconds; half the shortest piece a tiny part can be cut into.
const SHORTEST_PIECE: f64 = 0.001;
/// Every piece but a grain's first starts a little early or late, so they never line up into a buzz or a hollow
/// ring: by up to this share of its length, and never more than this many seconds, or hits would double.
const SCATTER: f64 = 0.06;
const MAX_SCATTER: f64 = 0.004;
/// No grain starts with less than this share of its time left in the step. A cell that's a hair longer than its
/// notes would end on a stray click. The note values that don't divide a step leave a third or more.
const LEAST_GRAIN: f64 = 0.2;
/// The shortest part a step plays, in seconds. Repeating anything shorter is a tone rather than a sound.
const MIN_PART: f64 = 0.002;
/// Most pieces sounding at once; the oldest is dropped past this. Two or three do in practice.
const MAX_PIECES: usize = 32;
/// The same for steps with an envelope, counting those whose filter still rings.
const MAX_BUSES: usize = 16;
/// Ambient turned all the way up: what's left of the dry sound, and how much goes through the effects.
const DRY_AT_FULL: f64 = 0.45;
const WET_AT_FULL: f64 = 0.8;
/// Seconds for the ceiling to come most of the way back up.
const CEILING_RELEASE: f32 = 0.08;
/// How long the effects may ring after the last step of a render.
const MAX_TAIL_SECONDS: f64 = 8.0;

/// The part of a cell a step plays, and how it's read. Frames of the sample, unless it says otherwise.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Part {
    from: f64,
    to: f64,
    /// Frames read per frame heard: how high it sounds,
    pitch: f64,
    /// and how fast it gets through the part. When they're the same it's read in one go.
    head: f64,
}

impl Part {
    /// How long it lasts, in frames heard.
    fn lasts(&self) -> f64 {
        (self.to - self.from) / self.head
    }
}

/// How much of the sample's left and right (columns) goes to each side (rows).
type Sides = [[f64; 2]; 2];

/// Moves a sound to one side, -1 to 1. The far side is folded over rather than turned down, so nothing that sits
/// on one side of the sample goes missing.
fn panned(to: f64) -> Sides {
    let (sin, cos) = (to.abs() * FRAC_PI_2).sin_cos();
    if to >= 0.0 { [[cos, 0.0], [sin, 1.0]] } else { [[1.0, sin], [0.0, cos]] }
}

/// Turns a panned grain up or down so it's as loud as it was in the middle, for a sample whose sides are `alike`
/// (1 for mono, 0 for unrelated sides).
fn evened(sides: Sides, alike: f64) -> Sides {
    let power: f64 = sides.iter().map(|x| x[0] * x[0] + x[1] * x[1] + 2.0 * alike * x[0] * x[1]).sum();
    let gain = (2.0 / power.max(0.5)).sqrt();
    sides.map(|row| row.map(|g| g * gain))
}

/// A fade from 0 to 1 as `x` does. One going out while another comes in crossfades the same sound without a trace.
fn fade(x: f64) -> f64 {
    (x.clamp(0.0, 1.0) * FRAC_PI_2).sin().powi(2)
}

/// The same 0–1 for the same step and piece, every pass and every time. (SplitMix64)
fn chance(step: usize, piece: u32) -> f64 {
    let mut x = (step as u64 + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ (piece as u64 + 1).wrapping_mul(0xD1B5_4A32_D192_ED03);
    x = (x ^ (x >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    ((x ^ (x >> 31)) >> 11) as f64 / (1u64 << 53) as f64
}

/// A stretch of the sample that's sounding: a whole grain, or one of the pieces it's read in. Times are in frames
/// of the player's clock.
#[derive(Debug, Clone)]
struct Piece {
    /// Its own, so it plays out when another sample takes over.
    src: Arc<Shaped>,
    /// Where it reads next, and how far it moves each frame (backwards when reversed).
    at: f64,
    speed: f64,
    start: f64,
    /// It fades in over `rise`, then out over `half` from `half` on. A grain read in one go has no end to `half`.
    rise: f64,
    half: f64,
    /// Its grain ends here, whatever the piece still had to say: a fade of this length from here.
    stop: f64,
    stop_fade: f64,
    sides: [[f32; 2]; 2],
    dry: f32,
    wet: f32,
    /// The bus it goes through, when its step has an envelope. Its dry and wet are up to that.
    bus: Option<u32>,
}

impl Piece {
    fn end(&self) -> f64 {
        (self.start + 2.0 * self.half).min(self.stop + self.stop_fade)
    }

    /// Ends it by `at`, with a fade, unless it ends sooner by itself.
    fn cut(&mut self, at: f64, fade: f64) {
        if at < self.stop {
            (self.stop, self.stop_fade) = (at, fade);
        }
    }

    fn loudness(&self, t: f64) -> f32 {
        let x = t - self.start;
        let mut w = 1.0;
        if x < self.rise {
            w *= fade(x / self.rise);
        }
        if x > self.half {
            w *= fade(2.0 - x / self.half);
        }
        if t > self.stop {
            w *= fade(1.0 - (t - self.stop) / self.stop_fade);
        }
        w as f32
    }
}

/// How much of a step is heard dry, and how much goes through the effects.
fn split(ambient: f64) -> (f64, f64) {
    (1.0 - ambient * (1.0 - DRY_AT_FULL), ambient * WET_AT_FULL)
}

/// Everything that sounds of a step with an envelope, added up before the envelope is put on it. A filter has to hear the
/// step as a whole: one for each grain would start from nothing every time, and dip there.
struct Bus {
    id: u32,
    shape: Shape,
    /// When the step began, in frames of the player's clock.
    began: f64,
    ambient: f64,
    filter: Option<Filter>,
    /// This frame's sum of its pieces, and whether there were any.
    sum: [f32; 2],
    fed: bool,
    /// The step has changed, so it only plays out: what comes next goes through another.
    closed: bool,
}

impl Bus {
    /// This frame of the step, dry and for the effects.
    fn next(&mut self, t: f64) -> [(f32, f32); 2] {
        let level = self.shape.level(t - self.began);
        let mut ambient = self.ambient;
        let mut out = self.sum.map(|s| s as f64);
        match self.shape.target {
            Target::Volume => out = out.map(|s| s * level),
            Target::Ambient => ambient *= level,
            Target::Lowpass | Target::Highpass => {
                if let Some(filter) = &mut self.filter {
                    filter.set(level);
                    out = [filter.next(0, out[0]), filter.next(1, out[1])];
                }
            }
        }
        self.sum = [0.0; 2];
        let (dry, wet) = split(ambient);
        out.map(|s| ((s * dry) as f32, (s * wet) as f32))
    }

    /// Nothing sounds on it any more. A step that's between two grains gets another when it goes on, which is the same.
    fn is_over(&self) -> bool {
        !self.fed && self.filter.as_ref().is_none_or(Filter::is_quiet)
    }
}

/// The step that's playing, and the grain it's at. Times are in frames of the player's clock.
#[derive(Debug, Clone, Copy)]
struct Playing {
    /// Its place in `Player::order`.
    place: usize,
    began: f64,
    end: f64,
    /// How many grains the step has played before this one, and when the next one starts or the step ends.
    grain: u32,
    until: f64,
    /// When its part (last) started from the top.
    from: f64,
    /// When the next piece of it is due, and how many came before.
    piece: f64,
    pieces: u32,
    /// How long that piece takes to come in, when it takes over halfway: the pattern changed.
    taking_over: Option<f64>,
}

/// The step that's playing and when it began and ends, in frames since the player started, for the playhead.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Place {
    pub step: usize,
    pub began: f64,
    pub end: f64,
    /// When this pass through the pattern began, for the metronome.
    pub pass: f64,
}

/// Keeps the sound under full scale, where a file or a sound card would clip it: overlapping grains, Ambient and
/// the +6 dB output can all go over. Anything that fits comes through untouched.
#[derive(Debug, Clone, Copy)]
struct Ceiling {
    gain: f32,
    recover: f32,
}

impl Ceiling {
    fn new(rate: u32) -> Ceiling {
        Ceiling { gain: 1.0, recover: 1.0 - (-1.0 / (CEILING_RELEASE * rate.max(1) as f32)).exp() }
    }

    /// Turns down at once, by as much as it takes, and comes back slowly. Both sides together, so nothing moves.
    fn apply(&mut self, frame: &mut [f32]) {
        let peak = frame[0].abs().max(frame[1].abs());
        self.gain += (1.0 - self.gain) * self.recover;
        if self.gain > 0.9999 {
            self.gain = 1.0;
        }
        if peak * self.gain > 1.0 {
            self.gain = 1.0 / peak;
        }
        if self.gain < 1.0 {
            frame.iter_mut().for_each(|s| *s = (*s * self.gain).clamp(-1.0, 1.0));
        }
    }
}

/// Plays a pattern on a sample, a block at a time.
pub struct Player {
    src: Arc<Shaped>,
    pattern: Pattern,
    mode: Mode,
    rate: f64,
    semitones: f64,
    /// Each cell's frames, and how alike its left and right are (1 for mono, 0 for unrelated sides).
    cells: Vec<(usize, usize, f64)>,
    /// The steps that are in the sequence.
    order: Vec<usize>,
    clock: u64,
    now: Option<Playing>,
    /// The next frame anything starts or changes.
    due: f64,
    /// No step starts from this frame on.
    until: f64,
    /// When this pass through the pattern began.
    pass: f64,
    /// The one step to play, once, instead of the whole pattern.
    only: Option<usize>,
    pieces: Vec<Piece>,
    buses: Vec<Bus>,
    /// How many buses there have been, to tell them apart.
    bus_count: u32,
    ambient: Ambient,
    ceiling: Ceiling,
}

/// A pattern worked out for a sample: every value in range, each cell in frames, and the steps in the sequence.
struct Laid {
    pattern: Pattern,
    cells: Vec<(usize, usize, f64)>,
    order: Vec<usize>,
}

fn lay(src: &Shaped, pattern: &Pattern, only: Option<usize>) -> Laid {
    let mut pattern = pattern.cleaned();
    // A cell has at least one frame, however short the sample is.
    pattern.lines.truncate(src.frames.max(1));
    let cells = cell_frames(src, &pattern.lines);
    for s in &mut pattern.steps {
        s.cell = s.cell.min(cells.len().saturating_sub(1));
    }
    // A step played by itself is heard even when it's taken out of the sequence.
    let order = (0..cells.len()).filter(|&i| only.map_or(!pattern.steps[i].skip, |step| i == step)).collect();
    Laid { pattern, cells, order }
}

fn semitones(params: &ProcessParams) -> f64 {
    if params.semitones.is_finite() { params.semitones } else { 0.0 }
}

impl Player {
    pub fn new(src: Arc<Shaped>, params: &ProcessParams, pattern: &Pattern) -> Player {
        let Laid { pattern, cells, order } = lay(&src, pattern, None);
        let mut player = Player {
            ambient: Ambient::new(src.rate),
            ceiling: Ceiling::new(src.rate),
            rate: params.rate(),
            semitones: semitones(params),
            mode: params.mode,
            pattern,
            cells,
            order,
            clock: 0,
            now: None,
            due: 0.0,
            until: f64::INFINITY,
            pass: 0.0,
            only: None,
            pieces: Vec::with_capacity(MAX_PIECES),
            buses: Vec::new(),
            bus_count: 0,
            src,
        };
        player.now = (!player.order.is_empty()).then(|| player.starting(0, 0.0));
        player
    }

    /// Plays one step, once, and nothing after it.
    pub fn new_step(src: Arc<Shaped>, params: &ProcessParams, pattern: &Pattern, step: usize) -> Player {
        let mut player = Player::new(src, params, pattern);
        player.only = Some(step);
        player.order = if step < player.cells.len() { vec![step] } else { Vec::new() };
        player.now = (!player.order.is_empty()).then(|| player.starting(0, 0.0));
        player.until = player.now.map_or(0.0, |now| now.end);
        player
    }

    /// Carries on with another pattern, tempo or sample from the same place, which is where it would have been had
    /// it played like this all along. What was sounding hands over to it at once.
    pub fn change(&mut self, src: Arc<Shaped>, params: &ProcessParams, pattern: &Pattern) {
        let t = self.clock as f64;
        let laid = lay(&src, pattern, self.only);
        let was = self.now.map(|now| (now, self.order[now.place], self.voice(self.order[now.place])));
        let (count, order) = (self.cells.len(), std::mem::replace(&mut self.order, laid.order));
        let lengths: Vec<f64> = order.iter().map(|&i| self.step_frames(i)).collect();
        // In beats, so another tempo or a sample of another length carries on from the same beat.
        let beats = (t - self.pass) / self.beat_frames();
        let same_sound = Arc::ptr_eq(&self.src, &src);
        (self.src, self.pattern, self.cells) = (src, laid.pattern, laid.cells);
        (self.mode, self.rate, self.semitones) = (params.mode, params.rate(), semitones(params));
        self.due = t;

        let Some((now, step, voice)) = was else { return };
        if self.order.is_empty() {
            self.now = None;
            self.hush(t);
            return;
        }
        if same_sound && self.order == order && self.order.iter().map(|&i| self.step_frames(i)).eq(lengths) {
            if self.voice(step) != voice {
                self.now = Some(self.taking_over(now.place, now.began, t));
            }
            return;
        }
        let kept = self.order.binary_search(&step).ok();
        // A step was taken out of the sequence, or put back.
        let toggled = self.cells.len() == count && self.order != order;
        let (place, into) = match kept {
            Some(place) if toggled || self.only.is_some() => (place, (t - now.began) / (now.end - now.began) * self.step_frames(step)),
            None if toggled => (self.order.partition_point(|&i| i < step) % self.order.len(), 0.0),
            _ => self.place_at((beats * self.beat_frames()).rem_euclid(self.pass_frames())),
        };
        let next = self.taking_over(place, t - into, t);
        self.pass = next.began - self.order[..place].iter().map(|&i| self.step_frames(i)).sum::<f64>();
        if self.only.is_some() {
            self.until = next.end;
        }
        self.now = Some(next);
    }

    /// Everything about a step that can be heard, to tell whether a change to the pattern was one to it.
    fn voice(&self, step: usize) -> (Step, Part, f64, Fill, f64) {
        (self.pattern.steps[step].clone(), self.part(step), self.grain_frames(step), self.pattern.fill, self.pattern.gain_db)
    }

    /// Fades out what's sounding, by frame `t` on, and returns how long that takes. The effects ring on.
    fn hush(&mut self, t: f64) -> f64 {
        let fade = CUT_FADE_OUT * self.src.rate as f64;
        self.pieces.iter_mut().for_each(|p| p.cut(t, fade));
        self.buses.iter_mut().for_each(|b| b.closed = true);
        fade
    }

    /// The step at `place`, that began at `began`, as it is at frame `t`, coming in as what's sounding goes out.
    fn taking_over(&mut self, place: usize, began: f64, t: f64) -> Playing {
        let fade = self.hush(t);
        let mut now = self.starting(place, began);
        while t >= now.until && now.until < now.end {
            now = self.next_grain(&now);
        }
        if self.pattern.fill == Fill::Repeat {
            let lasts = self.part(self.order[place]).lasts();
            now.from += ((t - now.from) / lasts).floor().max(0.0) * lasts;
        }
        Playing { piece: t, pieces: 1, taking_over: Some(fade), ..now }
    }

    /// The step that plays this many frames into the pattern, and how far into it that is.
    fn place_at(&self, mut frames: f64) -> (usize, f64) {
        for (place, &step) in self.order.iter().enumerate() {
            let lasts = self.step_frames(step);
            if frames < lasts || place + 1 == self.order.len() {
                return (place, frames.min(lasts));
            }
            frames -= lasts;
        }
        (0, 0.0)
    }

    /// Where the pattern is. `None` once it has played.
    pub fn place(&self) -> Option<Place> {
        self.now.map(|now| Place { step: self.order[now.place], began: now.began, end: now.end, pass: self.pass })
    }

    /// Frames rendered so far.
    pub fn clock(&self) -> u64 {
        self.clock
    }

    /// Frames heard per beat.
    pub fn beat_frames(&self) -> f64 {
        60.0 / self.pattern.bpm * self.src.rate as f64
    }

    /// How long a step lasts, in frames heard.
    fn step_frames(&self, step: usize) -> f64 {
        let (a, b, _) = self.cells[step];
        self.pattern.step_beats.map_or((b - a) as f64 / self.rate, |beats| beats * self.beat_frames()).max(1.0)
    }

    /// How long one pass through the pattern lasts, in frames heard. 0 when every step is taken out.
    pub fn pass_frames(&self) -> f64 {
        self.order.iter().map(|&i| self.step_frames(i)).sum()
    }

    /// Plays on until `frame`, then lets what's sounding ring out.
    pub fn stop_at(&mut self, frame: f64) {
        self.until = frame;
    }

    /// True once nothing is left to hear.
    pub fn finished(&self) -> bool {
        self.now.is_none() && self.pieces.is_empty() && self.buses.is_empty() && self.ambient.is_silent()
    }

    /// How long it is from one of a step's grains to the next, in frames heard.
    fn grain_frames(&self, step: usize) -> f64 {
        (self.pattern.steps[step].grains * self.beat_frames()).max(MIN_PART * self.src.rate as f64)
    }

    fn starting(&self, place: usize, at: f64) -> Playing {
        self.grain_at(place, at, 0)
    }

    fn next_grain(&self, now: &Playing) -> Playing {
        self.grain_at(now.place, now.began, now.grain + 1)
    }

    /// The step at `place`, that began at `began`, as one of its grains starts.
    fn grain_at(&self, place: usize, began: f64, grain: u32) -> Playing {
        let step = self.order[place];
        let (end, every) = (began + self.step_frames(step), self.grain_frames(step));
        let (at, next) = (began + grain as f64 * every, began + (grain + 1) as f64 * every);
        let until = if end - next < every * LEAST_GRAIN { end } else { next };
        Playing { place, began, end, grain, until, from: at, piece: at, pieces: 0, taking_over: None }
    }

    /// Fills `out` with what comes next.
    pub fn render(&mut self, out: &mut [f32]) {
        self.mix(out);
        out.chunks_exact_mut(2).for_each(|frame| self.ceiling.apply(frame));
    }

    /// The same without the ceiling, which has to come after everything that's added up.
    fn mix(&mut self, out: &mut [f32]) {
        for frame in out.chunks_exact_mut(2) {
            let t = self.clock as f64;
            if t >= self.due {
                self.start_due(t);
            }
            let (mut dry, mut wet) = ([0f32; 2], [0f32; 2]);
            let mut i = 0;
            while i < self.pieces.len() {
                let p = &mut self.pieces[i];
                if t >= p.end() {
                    // In order, so the same sounds are always added up the same way.
                    self.pieces.remove(i);
                    continue;
                }
                let w = p.loudness(t);
                let read = |channel| hermite(&p.src.data, p.src.frames, p.at, channel, true) * w;
                let (l, r) = (read(0), read(1));
                let sides = p.sides.map(|row| l * row[0] + r * row[1]);
                match p.bus {
                    None => {
                        for (side, s) in sides.into_iter().enumerate() {
                            dry[side] += s * p.dry;
                            wet[side] += s * p.wet;
                        }
                    }
                    Some(id) => {
                        if let Some(bus) = self.buses.iter_mut().find(|b| b.id == id) {
                            bus.sum = [bus.sum[0] + sides[0], bus.sum[1] + sides[1]];
                            bus.fed = true;
                        }
                    }
                }
                p.at += p.speed;
                i += 1;
            }
            self.buses.retain_mut(|bus| {
                for (side, (d, w)) in bus.next(t).into_iter().enumerate() {
                    dry[side] += d;
                    wet[side] += w;
                }
                let over = bus.is_over();
                bus.fed = false;
                !over
            });
            let wash = self.ambient.next(wet);
            frame[0] = dry[0] + wash[0];
            frame[1] = dry[1] + wash[1];
            self.clock += 1;
        }
    }

    /// Starts every step, grain, repeat and piece that's due by frame `t`.
    fn start_due(&mut self, t: f64) {
        while let Some(mut now) = self.now {
            if t >= now.end {
                let next = self.starting((now.place + 1) % self.order.len(), now.end);
                self.now = (now.end < self.until - 0.5).then_some(next);
                if next.place == 0 {
                    self.pass = now.end;
                }
                continue;
            }
            let part = self.part(self.order[now.place]);
            let part_end = now.from + part.lasts();
            let repeats = self.pattern.fill == Fill::Repeat;
            if t >= now.until {
                now = self.next_grain(&now);
            } else if t >= part_end && repeats {
                now = Playing { from: part_end, piece: part_end, pieces: 0, ..now };
            } else if t >= now.piece && now.piece < part_end {
                self.start_piece(&now, &part, t);
                now = Playing { piece: now.piece + self.piece_gap(&part), pieces: now.pieces + 1, taking_over: None, ..now };
            } else {
                self.due = now.until;
                if now.piece < part_end {
                    self.due = self.due.min(now.piece);
                } else if repeats {
                    self.due = self.due.min(part_end);
                }
                return;
            }
            self.now = Some(now);
        }
        self.due = f64::INFINITY;
    }

    /// Frames from one piece to the next, endless for a grain that's read in one go. Each lasts twice this, so the
    /// next one takes over halfway.
    fn piece_gap(&self, part: &Part) -> f64 {
        let rate = self.src.rate as f64;
        if part.pitch == part.head {
            f64::INFINITY
        } else if part.pitch > part.head {
            // Each piece gets through the part sooner than the grain does, so one that needed more than the whole
            // part would leave a hole: shorter pieces, more of them.
            (PIECE * rate).min(((part.to - part.from) / part.pitch / 2.0).max(SHORTEST_PIECE * rate))
        } else {
            PIECE * rate
        }
    }

    fn part(&self, step: usize) -> Part {
        let s = &self.pattern.steps[step];
        let (a, b, _) = self.cells[s.cell];
        let (a, b) = (a as f64, b as f64);
        let shortest = (MIN_PART * self.src.rate as f64).ceil().min(b - a);
        let from = (a + s.position * (b - a)).round().min(b - shortest);
        let to = (from + (s.size * (b - a)).max(shortest)).round().min(b);
        let tune = 2f64.powf(s.tune / 12.0);
        // In repitch, speed and pitch are one thing, as on tape.
        let (pitch, head) = match self.mode {
            Mode::Stretch => (2f64.powf(self.semitones / 12.0) * tune, self.rate),
            Mode::Repitch => (self.rate * tune, self.rate * tune),
        };
        let head = match self.pattern.fill {
            Fill::Stretch => {
                let (every, lasts) = (self.grain_frames(step), self.step_frames(step));
                (to - from) / if lasts < every * (1.0 + LEAST_GRAIN) { lasts } else { every }
            }
            _ => head,
        };
        // Too little to hear isn't worth cutting it up for.
        let pitch = if (pitch / head - 1.0).abs() < 1e-4 { head } else { pitch };
        Part { from, to, pitch, head }
    }

    /// True when what's sounding when a grain ends goes on into what comes next: the next grain cuts it off, or the
    /// next step starts reading exactly where this one stops. It then runs on under the fade in of what follows, so
    /// an untouched pattern has no seams and grains leave no holes. Anywhere else it fades out inside its part, or
    /// the start of a hit the step doesn't play would be heard.
    fn runs_on(&self, now: &Playing, part: &Part, run: f64) -> bool {
        let step = self.order[now.place];
        let reached = part.from + part.head * (now.until - now.from);
        if now.until < now.end {
            return reached + run * part.pitch < part.to;
        }
        let next = self.order[(now.place + 1) % self.order.len()];
        let (s, n) = (&self.pattern.steps[step], &self.pattern.steps[next]);
        if s.reverse || n.reverse || n.mute || n.level <= SILENT_DB {
            return false;
        }
        let gap = (self.part(next).from - reached).rem_euclid(self.src.frames as f64);
        (reached - part.to).abs() < 1.0 && gap.min(self.src.frames as f64 - gap) < 1.0
    }

    /// Where a step's grain sits, left to right. The golden ratio spreads even a few of them evenly.
    fn sides(&self, step: usize, grain: u32) -> Sides {
        let spot = (chance(step, 0) + grain as f64 * 0.618_033_988_75).fract() * 2.0 - 1.0;
        let s = &self.pattern.steps[step];
        evened(panned(spot * s.space), self.cells[s.cell].2)
    }

    /// The bus for the step that's playing, or `None` when it has no envelope.
    fn bus(&mut self, now: &Playing) -> Option<u32> {
        if let Some(bus) = self.buses.iter().find(|b| !b.closed && b.began == now.began) {
            return Some(bus.id);
        }
        let step = self.order[now.place];
        let s = &self.pattern.steps[step];
        let rate = self.src.rate as f64;
        let shape = Shape::new(&s.envelope, self.step_frames(step), rate)?;
        if self.buses.len() >= MAX_BUSES {
            self.buses.remove(0);
        }
        self.bus_count = self.bus_count.wrapping_add(1);
        let filter = Filter::new(shape.target, rate);
        let bus = Bus { id: self.bus_count, shape, began: now.began, ambient: s.ambient, filter, sum: [0.0; 2], fed: false, closed: false };
        self.buses.push(bus);
        Some(self.bus_count)
    }

    /// Starts the grain that's playing, or the next piece of it.
    fn start_piece(&mut self, now: &Playing, part: &Part, t: f64) {
        let step = self.order[now.place];
        let s = &self.pattern.steps[step];
        if s.mute || s.level <= SILENT_DB {
            return;
        }
        let rate = self.src.rate as f64;
        let run = CUT_FADE_IN * rate;
        let (stop, stop_fade, spare) = if self.runs_on(now, part, run) {
            (now.until, run, if now.until < now.end { 0.0 } else { run * part.pitch })
        } else {
            let end = (now.from + part.lasts()).min(now.until);
            let fade = (CUT_FADE_OUT * rate).min((end - now.from) / 2.0);
            (end - fade, fade, 0.0)
        };
        // A piece that would run past the end of the part starts earlier, and one that still wouldn't fit is cut.
        let room = part.to - part.from + spare;
        let mut half = self.piece_gap(part);
        let needs = part.pitch * (2.0 * half).min(stop + stop_fade - t).max(0.0);
        if needs > room + 1.0 {
            half = room / part.pitch / 2.0;
        }
        let mut into = part.head * (t - now.from);
        if now.pieces > 0 && half.is_finite() {
            let luck = chance(step, now.grain.wrapping_mul(257).wrapping_add(now.pieces)) * 2.0 - 1.0;
            into += luck * (2.0 * half * SCATTER).min(MAX_SCATTER * rate) * part.pitch;
        }
        let into = into.clamp(0.0, (room - needs).max(0.0));
        let at = if s.reverse { part.to - 1.0 - into } else { part.from + into };
        let gain = 10f64.powf((s.level + self.pattern.gain_db) / 20.0);
        let (dry, wet) = split(s.ambient);
        let mut piece = Piece {
            src: self.src.clone(),
            // Played at its own pitch, the sample comes through untouched rather than interpolated.
            at: if part.pitch == 1.0 { at.round() } else { at },
            speed: if s.reverse { -part.pitch } else { part.pitch },
            start: now.piece,
            rise: if now.pieces == 0 { run.min(half) } else { now.taking_over.unwrap_or(half).min(half) },
            half,
            stop,
            stop_fade,
            sides: self.sides(step, now.grain).map(|row| row.map(|g| (g * gain) as f32)),
            dry: dry as f32,
            wet: wet as f32,
            bus: None,
        };
        piece.bus = self.bus(now);
        if self.pieces.len() >= MAX_PIECES {
            self.pieces.remove(0);
        }
        self.pieces.push(piece);
    }
}

/// Each cell in frames, at least one long, and how alike its left and right are.
fn cell_frames(src: &Shaped, lines: &[f64]) -> Vec<(usize, usize, f64)> {
    if src.frames == 0 {
        return Vec::new();
    }
    let mut starts: Vec<usize> = Vec::with_capacity(lines.len() + 1);
    for (i, f) in lines.iter().enumerate() {
        let earliest = starts.last().map_or(0, |s| s + 1);
        starts.push(((f * src.frames as f64).round() as usize).clamp(earliest, src.frames - (lines.len() - i)));
    }
    starts.push(src.frames);
    let alike = |a: usize, b: usize| {
        let (mut both, mut power) = (0f64, 0f64);
        for f in src.data[a * 2..b * 2].chunks_exact(2) {
            both += 2.0 * f[0] as f64 * f[1] as f64;
            power += (f[0] as f64).powi(2) + (f[1] as f64).powi(2);
        }
        if power > 1e-12 { both / power } else { 1.0 }
    };
    starts.windows(2).map(|w| (w[0], w[1], alike(w[0], w[1]))).collect()
}

/// The longest loop in seconds. The preview plays files up to 15 minutes.
const MAX_LOOP_SECONDS: f64 = 15.0 * 60.0;

/// The pattern written out `passes` times. What still rings at the end is folded back into the start, so the
/// result loops the way it does while it plays.
pub fn render_loop(src: Arc<Shaped>, params: &ProcessParams, pattern: &Pattern, passes: u32) -> Result<Vec<f32>, String> {
    let rate = src.rate as f64;
    let mut player = Player::new(src, params, pattern);
    let frames = (player.pass_frames() * passes.max(1) as f64).round() as usize;
    if frames == 0 {
        return Err("Every step is taken out of the pattern, so there's nothing to render".into());
    }
    if frames as f64 > MAX_LOOP_SECONDS * rate {
        return Err("That would be longer than 15 minutes. Render fewer passes, or make the steps shorter".into());
    }
    player.stop_at(frames as f64);
    let mut out = vec![0f32; frames * 2];
    player.mix(&mut out);
    let mut block = [0f32; 1024];
    let mut at = 0;
    while !player.finished() && at < (MAX_TAIL_SECONDS * rate) as usize * 2 {
        player.mix(&mut block);
        for s in block {
            out[at % (frames * 2)] += s;
            at += 1;
        }
    }
    // Once around to find where the ceiling is at the end of the loop, so it starts from there.
    let mut ceiling = Ceiling::new(player.src.rate);
    out.chunks_exact(2).for_each(|frame| ceiling.apply(&mut [frame[0], frame[1]]));
    out.chunks_exact_mut(2).for_each(|frame| ceiling.apply(frame));
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dsp::shape;
    use std::f32::consts::TAU;

    const RATE: u32 = 44_100;

    fn shaped(data: &[f32]) -> Arc<Shaped> {
        Arc::new(shape(data, RATE, &ProcessParams::default()))
    }

    fn stereo(n: usize, f: impl Fn(usize) -> f32) -> Vec<f32> {
        (0..n).flat_map(|i| [f(i); 2]).collect()
    }

    fn sine(freq: f32, n: usize) -> Vec<f32> {
        stereo(n, |i| (i as f32 / RATE as f32 * freq * TAU).sin() * 0.5)
    }

    /// Noise that's the same every time; `sides` says whether left and right differ.
    fn noise(n: usize, sides: bool) -> Vec<f32> {
        (0..n).flat_map(|i| [0, 1].map(|c| (chance(i, if sides { c } else { 0 }) - 0.5) as f32 * 0.6)).collect()
    }

    /// Two bars of made-up drums at 174 BPM: kick, snare and hats.
    fn drums() -> Vec<f32> {
        let six = 60.0 / 174.0 / 4.0;
        let n = (six * 32.0 * RATE as f64).round() as usize;
        let mut out = vec![0f32; n];
        for bar in 0..2 {
            let hits = [(0, 1.0, 'k'), (2, 0.5, 'h'), (4, 0.95, 's'), (6, 0.5, 'h'), (7, 0.35, 's'), (10, 0.95, 'k'), (12, 0.9, 's')];
            for (at, level, voice) in hits.into_iter().chain([(14, 0.5, 'h')]) {
                let from = ((bar * 16 + at) as f64 * six * RATE as f64).round() as usize;
                for i in 0..(RATE as usize / 2).min(n - from) {
                    let (t, hiss) = (i as f32 / RATE as f32, (chance(i, at as u32) * 2.0 - 1.0) as f32);
                    out[from + i] += 0.6 * level * match voice {
                        'k' => (TAU * (47.0 * t + 3.6 * (1.0 - (-t * 32.0).exp()))).sin() * (-t * 11.0).exp(),
                        's' => hiss * 0.7 * (-t * 17.0).exp() + (TAU * 192.0 * t).sin() * 0.5 * (-t * 24.0).exp(),
                        _ => hiss * 0.5 * (-t * 62.0).exp(),
                    };
                }
            }
        }
        out.iter().flat_map(|&s| [s, s]).collect()
    }

    /// `n` equal cells that play in order, dry and in the middle, each as one grain.
    fn plain(n: usize) -> Pattern {
        let step = |cell| Step { cell, grains: 64.0, space: 0.0, ..Step::default() };
        Pattern { lines: (0..n).map(|i| i as f64 / n as f64).collect(), steps: (0..n).map(step).collect(), ..Pattern::default() }
    }

    /// What a pattern does out of the box.
    fn fresh(n: usize) -> Pattern {
        Pattern { steps: (0..n).map(|cell| Step { cell, ..Step::default() }).collect(), ..plain(n) }
    }

    fn each(mut p: Pattern, f: impl Fn(&mut Step)) -> Pattern {
        p.steps.iter_mut().for_each(f);
        p
    }

    fn render(src: &Arc<Shaped>, p: &Pattern) -> Vec<f32> {
        render_loop(src.clone(), &ProcessParams::default(), p, 1).unwrap()
    }

    fn rms(d: &[f32]) -> f32 {
        (d.iter().map(|s| s * s).sum::<f32>() / d.len().max(1) as f32).sqrt()
    }

    fn db(a: f32, b: f32) -> f32 {
        20.0 * (a / b).log10()
    }

    /// Seconds until the last sound in a stereo buffer.
    fn lasts(d: &[f32]) -> f64 {
        d.iter().rposition(|s| s.abs() > 1e-3).map_or(0.0, |i| (i / 2 + 1) as f64 / RATE as f64)
    }

    fn pitch(d: &[f32]) -> f32 {
        let l: Vec<f32> = d.iter().step_by(2).copied().collect();
        l.windows(2).filter(|w| w[0] <= 0.0 && w[1] > 0.0).count() as f32 / (l.len() as f32 / RATE as f32)
    }

    #[test]
    fn reads_a_pattern_from_the_frontend() {
        let p: Pattern = serde_json::from_str(
            r#"{"lines":[0,0.5],"steps":[
                {"cell":1,"position":0.12,"size":0.64,"grains":0.75,"tune":-5,"space":0.55,"ambient":0.18,"level":-3,
                 "mute":false,"reverse":true,"skip":false,
                 "envelope":{"target":"lowpass","points":[{"at":0,"level":1,"bend":-0.6},{"at":1,"level":0,"bend":0}]}},
                {"cell":0},{"envelope":{"target":"ambient","points":[]}}],
              "bpm":170,"stepBeats":0.25,"fill":"repeat","gainDb":6}"#,
        )
        .unwrap();
        assert_eq!((p.steps[0].cell, p.steps[0].size, p.steps[0].grains, p.steps[0].reverse), (1, 0.64, 0.75, true));
        let envelope = &p.steps[0].envelope;
        assert_eq!((envelope.target, envelope.points.len(), envelope.points[0].bend), (Target::Lowpass, 2, -0.6));
        // Patterns from before there were envelopes, and steps without one.
        assert_eq!(p.steps[1], Step::default());
        assert_eq!(p.steps[2].envelope, Envelope { target: Target::Ambient, points: vec![] });
        assert_eq!((p.step_beats, p.fill, p.gain_db), (Some(0.25), Fill::Repeat, 6.0));
        let none: Pattern = serde_json::from_str(r#"{"stepBeats":null}"#).unwrap();
        assert_eq!(none.step_beats, None);
    }

    #[test]
    fn an_untouched_pattern_gives_back_the_loop() {
        let src = shaped(&drums());
        // Cut evenly or by hand, with one grain per step, it's the same audio, seams and loop point included.
        let by_hand = Pattern { lines: vec![0.0, 0.0713, 0.3, 0.3021, 0.77], ..plain(5) };
        for p in [plain(1), plain(16), plain(64), by_hand] {
            let out = render(&src, &p);
            assert_eq!(out.len(), src.data.len());
            let off = out.iter().zip(&src.data).fold(0f32, |a, (x, y)| a.max((x - y).abs()));
            assert!(off < 1e-4, "{} cells: off by {off}", p.lines.len());
        }
        // Grains don't change how long it is.
        assert_eq!(render(&src, &fresh(16)).len(), src.data.len());
    }

    /// The note values the Grains knob offers, in beats: 2 bars to a 1/32 triplet.
    const NOTES: [f64; 17] = [
        8.0, 4.0, 3.0, 2.0, 1.5, 4.0 / 3.0, 1.0, 0.75, 2.0 / 3.0, 0.5, 0.375, 1.0 / 3.0, 0.25, 0.1875, 1.0 / 6.0, 0.125, 1.0 / 12.0,
    ];

    #[test]
    fn grains_play_the_part_again_at_every_note_value() {
        // Two bars at 120 of a slow climb, so what's heard says where in the sample it comes from.
        let n = RATE as usize * 4;
        let climb = shaped(&stereo(n, |i| 0.1 + 0.8 * i as f32 / n as f32));
        for (cells, grains) in [1, 8, 16].into_iter().flat_map(|c| NOTES.map(|g| (c, g))) {
            for (position, size) in [(0.0, 1.0), (0.0, 0.3), (0.5, 0.25), (0.25, 1.0)] {
                let p = each(plain(cells), |s| (s.grains, s.position, s.size) = (grains, position, size));
                let out = render(&climb, &p);
                let (cell, every) = (n as f64 / cells as f64, grains * RATE as f64 / 2.0);
                let plays = (size.min(1.0 - position) * cell).min(every);
                let mut grains_heard = 0;
                for step in 0..cells {
                    let mut at = 0.0;
                    while at < cell - 1.0 {
                        // A quarter, half and most of the way through each grain.
                        let lasts = plays.min(cell - at);
                        for into in [0.25, 0.5, 0.75].map(|x| x * lasts) {
                            let heard = out[(step as f64 * cell + at + into) as usize * 2];
                            let wanted = 0.1 + 0.8 * ((step as f64 + position) * cell + into) as f32 / n as f32;
                            assert!((heard - wanted).abs() < 1e-3, "{cells} cells, {grains}: {heard}, not {wanted}, {into} into {at}");
                        }
                        // Then nothing, until the next one.
                        let (over, next) = (at + lasts + 2.0, (at + every).min(cell));
                        if over < next - 2.0 {
                            assert_eq!(out[(step as f64 * cell + (over + next) / 2.0) as usize * 2], 0.0, "a gap");
                        }
                        grains_heard += 1;
                        at += every;
                    }
                }
                assert_eq!(grains_heard, cells * (cell / every - 1e-6).ceil() as usize);
            }
        }
    }

    #[test]
    fn a_step_never_ends_on_a_stray_grain() {
        // Cells a little longer or shorter than their notes, as in a loop whose tempo is a hair off.
        let src = shaped(&stereo(RATE as usize * 2, |_| 0.5));
        for off in [0.96, 0.999, 1.001, 1.04] {
            let p = Pattern { bpm: 120.0 * off, ..each(plain(8), |s| (s.grains, s.size) = (0.25, 0.25)) };
            let out = render(&src, &p);
            // Eight steps of an eighth, two grains in each.
            let starts = out.chunks_exact(2).zip(out[400..].chunks_exact(2)).filter(|(a, b)| a[0] == 0.0 && b[0] != 0.0).count();
            assert!(starts / 200 == 15, "{off}: {starts}");
        }
    }

    #[test]
    fn follows_the_tempo() {
        let src = shaped(&drums());
        for (mode, rate) in [(Mode::Stretch, 170.0 / 174.0), (Mode::Stretch, 1.5), (Mode::Repitch, 0.8)] {
            let params = ProcessParams { rate, mode, ..Default::default() };
            // In sixteen cells the hit starts one; in a single cell it's inside, so the pieces have to get there in time.
            for cells in [16, 1] {
                let out = render_loop(src.clone(), &params, &plain(cells), 2).unwrap();
                let expected = (src.frames as f64 / rate * 2.0).round() as usize;
                assert_eq!(out.len() / 2, expected, "{mode:?} at {rate}, {cells} cells");
                // The snare on beat 2 of the second pass is where the tempo puts it.
                let hit = ((1.0 + 4.0 / 32.0) * src.frames as f64 / rate) as usize;
                let (before, after) = (rms(&out[(hit - 1500) * 2..(hit - 900) * 2]), rms(&out[(hit + 300) * 2..(hit + 900) * 2]));
                assert!(after > before * 3.0, "{mode:?} at {rate}, {cells} cells: {before} then {after}");
            }
        }
    }

    #[test]
    fn stays_at_an_even_level() {
        // A steady level in has to come out steady: a hole or a bump between pieces or grains would be a tremor.
        let src = shaped(&stereo(RATE as usize, |_| 0.5));
        for grains in [64.0, 0.25, 1.0 / 12.0] {
            for tune in [-24.0, -5.0, 0.0, 7.0, 24.0] {
                for rate in [0.8, 1.0, 1.4] {
                    let params = ProcessParams { rate, ..Default::default() };
                    let p = each(plain(1), |s| (s.grains, s.tune) = (grains, tune));
                    let out = render_loop(src.clone(), &params, &p, 1).unwrap();
                    let inside = out[800..out.len() - 800].iter();
                    let (lo, hi) = inside.fold((f32::MAX, 0f32), |a, &s| (a.0.min(s), a.1.max(s)));
                    assert!(lo > 0.45 && hi < 0.55, "{grains} beats, {tune} st, x{rate}: {lo} to {hi}");
                }
            }
        }
        // A cell that's over in less than a piece, two octaves up.
        let tiny = shaped(&stereo(4410, |_| 0.5));
        let out = render(&tiny, &each(plain(1), |s| s.tune = 24.0));
        assert!(out[800..out.len() - 800].iter().all(|s| (0.45..0.55).contains(s)));
    }

    #[test]
    fn stays_under_full_scale() {
        // A loop mastered right up to full scale, pushed over it every way there is.
        let mut loud = drums();
        let top = loud.iter().fold(0f32, |a, s| a.max(s.abs()));
        loud.iter_mut().for_each(|s| *s *= 0.999 / top);
        let src = shaped(&loud);
        let peak = |d: &[f32]| d.iter().fold(0f32, |a, s| a.max(s.abs()));
        let pushed = Pattern { gain_db: 6.0, ..each(fresh(16), |s| *s = Step { space: 1.0, ambient: 1.0, ..s.clone() }) };
        let out = render(&src, &pushed);
        assert!(peak(&out) <= 1.0 && rms(&out) > rms(&loud), "peak {}", peak(&out));
        let mut live = vec![0f32; loud.len()];
        Player::new(src.clone(), &ProcessParams::default(), &pushed).render(&mut live);
        assert!(peak(&live) <= 1.0, "peak {} while playing", peak(&live));
        // What fits isn't touched, right up to the top.
        let off = render(&src, &plain(16)).iter().zip(&src.data).fold(0f32, |a, (x, y)| a.max((x - y).abs()));
        assert!(off < 1e-4, "off by {off}");
    }

    #[test]
    fn size_shortens_what_plays() {
        let src = shaped(&noise(RATE as usize, false));
        let played = |size| lasts(&render(&src, &each(plain(1), |s| s.size = size)));
        for size in [1.0, 0.5, 0.25, 0.05] {
            assert!((played(size) - size).abs() < 0.01, "size {size} played {}", played(size));
        }
    }

    #[test]
    fn a_short_part_can_repeat_or_stretch_until_the_next_grain() {
        let src = shaped(&drums());
        // The first hit, in the first quarter of a step that's one grain long, then of one that's two.
        let step = src.frames / 4 * 2;
        let beats = step as f64 / 2.0 / (RATE as f64 / 2.0);
        for grains in [1, 2] {
            let p = |fill| Pattern { fill, ..each(plain(4), |s| (s.size, s.cell, s.grains) = (0.25 / grains as f64, 0, beats / grains as f64)) };
            let (stop, repeat, stretch) = (render(&src, &p(Fill::Stop)), render(&src, &p(Fill::Repeat)), render(&src, &p(Fill::Stretch)));
            let slot = step / grains;
            assert!(rms(&stop[slot / 3..slot]) < 1e-6, "a gap");
            // Four times the same hit, a quarter of a grain apart.
            let hit = |n: usize| rms(&repeat[slot * n / 4 / 2 * 2..][..2000]);
            for n in 1..4 {
                assert!(db(hit(n), hit(0)).abs() < 0.5, "repeat {n}: {} dB", db(hit(n), hit(0)));
            }
            assert!(rms(&stretch[slot / 2..slot * 3 / 4]) > 0.01, "still sounding");
            assert_eq!((stop.len(), repeat.len(), stretch.len()), (src.data.len(), src.data.len(), src.data.len()));
        }
        // Stretched, each grain gets exactly to the end of the part by the time the next one starts.
        let climb = shaped(&stereo(RATE as usize, |i| i as f32 / RATE as f32));
        for (grains, every) in [(64.0, 1.0), (0.5, 0.25)] {
            let out = render(&climb, &Pattern { fill: Fill::Stretch, ..each(plain(1), |s| (s.size, s.grains) = (0.1, grains)) });
            // It gets there in pieces, so what's heard is a little ahead at first and a little behind at the end.
            for x in [0.2, 0.5, 0.8] {
                let heard = out[((1.0 - every + x * every) * RATE as f64) as usize * 2] as f64;
                assert!(heard > 0.1 * x - 0.02 && heard < 0.1 * x + 0.035, "{x} of the way through the last grain: {heard}");
            }
        }
    }

    /// Four cells, each at a level of its own.
    fn stairs() -> Arc<Shaped> {
        shaped(&stereo(40_000, |i| [0.1, 0.9, 0.2, 0.8][i / 10_000]))
    }

    #[test]
    fn a_step_never_leaves_its_cell() {
        // Every way of reading past the edge of a quiet cell between loud ones: none of them may be heard.
        for fill in [Fill::Stop, Fill::Repeat, Fill::Stretch] {
            for (tune, reverse) in [(0.0, false), (24.0, false), (-24.0, false), (12.0, true), (0.0, true)] {
                for (position, size) in [(0.0, 1.0), (0.9, 1.0), (0.98, 0.02), (0.3, 0.4), (1.0, 1.0)] {
                    for grains in [64.0, 0.25, 0.125, 1.0 / 12.0] {
                        let p = each(fresh(4), |s| *s = Step { cell: 0, position, size, grains, tune, reverse, space: 0.0, ..s.clone() });
                        let peak = render(&stairs(), &Pattern { fill, ..p }).iter().fold(0f32, |a, s| a.max(s.abs()));
                        assert!(peak < 0.125, "{fill:?} {tune} {reverse} {position} {size} {grains}: {peak}");
                    }
                }
            }
        }
    }

    #[test]
    fn steps_play_the_cell_they_are_given() {
        let mut p = plain(4);
        for (step, cell) in [(0, 3), (1, 1), (2, 1), (3, 0)] {
            p.steps[step].cell = cell;
        }
        let out = render(&stairs(), &p);
        let heard: Vec<f32> = (0..4).map(|i| out[(i * 10_000 + 5000) * 2]).collect();
        assert_eq!(heard, vec![0.8, 0.9, 0.9, 0.1]);
        // Position moves inside the cell, so the end is reached sooner.
        p.steps[0].position = 0.75;
        let out = render(&stairs(), &p);
        assert_eq!((out[1000 * 2], out[2600 * 2]), (0.8, 0.0));
    }

    #[test]
    fn plays_a_cell_backwards() {
        let ramp = shaped(&stereo(10_000, |i| i as f32 / 10_000.0));
        let out = render(&ramp, &each(plain(1), |s| s.reverse = true));
        assert!((out[2000 * 2] - 0.8).abs() < 1e-3 && (out[8000 * 2] - 0.2).abs() < 1e-3, "{} {}", out[4000], out[16_000]);
    }

    #[test]
    fn a_skipped_step_shortens_the_pattern_and_a_muted_one_keeps_its_time() {
        let mut p = plain(4);
        p.steps[1].skip = true;
        p.steps[2].mute = true;
        let out = render(&stairs(), &p);
        assert_eq!(out.len() / 2, 30_000);
        let heard: Vec<f32> = (0..3).map(|i| out[(i * 10_000 + 5000) * 2]).collect();
        assert_eq!(heard, vec![0.1, 0.0, 0.8]);
        let none = each(p, |s| s.skip = true);
        assert!(render_loop(stairs(), &ProcessParams::default(), &none, 1).is_err());
    }

    #[test]
    fn steps_can_last_a_note_instead_of_a_cell() {
        let p = Pattern { bpm: 120.0, step_beats: Some(0.25), ..plain(4) };
        assert_eq!(render(&stairs(), &p).len() / 2, RATE as usize / 2);
    }

    #[test]
    fn tune_changes_the_pitch_and_not_the_time() {
        let src = shaped(&sine(440.0, RATE as usize));
        for (tune, freq) in [(12.0, 880.0), (-12.0, 220.0), (0.0, 440.0)] {
            let out = render(&src, &each(fresh(1), |s| *s = Step { tune, grains: 64.0, ..s.clone() }));
            assert!((pitch(&out) - freq).abs() < freq * 0.03, "{tune} st: {} Hz", pitch(&out));
            assert!(lasts(&out) > 0.98, "{tune} st stopped at {}", lasts(&out));
        }
        // On tape, an octave up takes half as long, and Match key arrives as `semitones` in stretch only.
        let tape = ProcessParams { mode: Mode::Repitch, ..Default::default() };
        let out = render_loop(src.clone(), &tape, &each(plain(1), |s| s.tune = 12.0), 1).unwrap();
        assert!((lasts(&out) - 0.5).abs() < 0.01, "{}", lasts(&out));
        let key = ProcessParams { semitones: 7.0, ..Default::default() };
        let out = render_loop(src, &key, &plain(1), 1).unwrap();
        assert!((pitch(&out) - 659.3).abs() < 20.0, "{}", pitch(&out));
    }

    #[test]
    fn space_spreads_the_grains_at_the_same_level() {
        let width = |d: &[f32]| {
            let (side, all) = d.chunks_exact(2).fold((0f32, 0f32), |a, f| (a.0 + (f[0] - f[1]).powi(2), a.1 + f[0] * f[0] + f[1] * f[1]));
            side / all.max(1e-9)
        };
        for (name, src) in [("mono", noise(88_200, false)), ("stereo", noise(88_200, true)), ("drums", drums())] {
            let src = shaped(&src);
            let at = |space| render(&src, &each(fresh(4), |s| s.space = space));
            let (middle, wide) = (at(0.0), at(1.0));
            for space in [0.2, 0.5, 1.0] {
                let change = db(rms(&at(space)), rms(&middle));
                assert!(change.abs() < 0.6, "{name} at {space}: {change} dB");
            }
            // Each grain of a step has a place of its own.
            let sides = |from: usize| wide[from..from + 8000].chunks_exact(2).fold((0f32, 0f32), |a, f| (a.0 + f[0].powi(2), a.1 + f[1].powi(2)));
            let ((l1, r1), (l2, r2)) = (sides(0), sides(22_050));
            assert!(name != "mono" || (db(l1, r1) - db(l2, r2)).abs() > 3.0, "{l1} {r1}, {l2} {r2}");
            assert!(name == "stereo" || width(&middle) < 1e-6 && width(&wide) > 0.3, "{name}: {} to {}", width(&middle), width(&wide));
        }
    }

    #[test]
    fn ambient_rings_on_without_taking_over() {
        let src = shaped(&drums());
        let one_hit = |ambient| {
            let mut p = fresh(16);
            p.steps.iter_mut().skip(1).for_each(|s| s.mute = true);
            p.steps[0].ambient = ambient;
            render(&src, &p)
        };
        let (dry, washed) = (one_hit(0.0), one_hit(1.0));
        let half = dry.len() / 2;
        assert!(rms(&dry[half..]) < 1e-6 && rms(&washed[half..]) > 5e-4, "{} {}", rms(&dry[half..]), rms(&washed[half..]));
        for ambient in [0.25, 0.5, 1.0] {
            let change = db(rms(&render(&src, &each(fresh(16), |s| s.ambient = ambient))), rms(&render(&src, &fresh(16))));
            assert!(change.abs() < 2.5, "ambient {ambient}: {change} dB");
        }
    }

    #[test]
    fn renders_repeat_exactly_in_blocks_of_any_size() {
        let src = shaped(&drums());
        let p = each(fresh(16), |s| *s = Step { size: 0.4, tune: 3.0, ambient: 0.5, space: 1.0, ..s.clone() });
        let p = Pattern { fill: Fill::Repeat, ..p };
        let params = ProcessParams { rate: 0.97, ..Default::default() };
        let play = |block: usize| {
            let mut player = Player::new(src.clone(), &params, &p);
            let mut out = vec![0f32; 200_000];
            out.chunks_mut(block * 2).for_each(|b| player.render(b));
            out
        };
        let whole = play(100_000);
        assert!(whole == play(64) && whole == play(777));
        // Every pass is made of the same pieces, so without Ambient they're the same audio.
        let dry = each(Pattern { fill: Fill::Stop, ..p }, |s| s.ambient = 0.0);
        let out = render_loop(src.clone(), &ProcessParams::default(), &dry, 2).unwrap();
        let (one, two) = out.split_at(out.len() / 2);
        let off = one.iter().zip(two).fold(0f32, |a, (x, y)| a.max((x - y).abs()));
        assert!(off < 1e-3, "passes differ by {off}");
    }

    #[test]
    fn nothing_clicks() {
        // A steady tone moves this much from one frame to the next; a click would be several times that.
        let src = shaped(&sine(110.0, 88_200));
        let steepest = |d: &[f32]| d.chunks_exact(2).zip(d.chunks_exact(2).skip(1)).fold(0f32, |a, (x, y)| a.max((x[0] - y[0]).abs()));
        let tone = steepest(&src.data);
        for fill in [Fill::Stop, Fill::Repeat, Fill::Stretch] {
            let mut p = Pattern { fill, ..fresh(16) };
            for (i, s) in p.steps.iter_mut().enumerate() {
                *s = Step { cell: (i * 7) % 16, size: 0.37, position: 0.2, reverse: i % 3 == 0, ambient: 0.4, ..s.clone() };
            }
            let out = render(&src, &p);
            assert!(steepest(&out) < tone * 4.0, "{fill:?}: {} against {tone}", steepest(&out));
            let wrap = (out[0] - out[out.len() - 2]).abs();
            assert!(wrap < tone * 2.0, "{fill:?}: the loop point jumps by {wrap}");
        }
    }

    #[test]
    fn level_and_output_gain_are_in_decibels() {
        let at = |level, gain_db| rms(&render(&stairs(), &Pattern { gain_db, ..each(plain(4), |s| s.level = level) }));
        assert!((db(at(-6.0, 0.0), at(0.0, 0.0)) + 6.0).abs() < 0.01);
        assert!((db(at(-6.0, 6.0), at(0.0, 0.0))).abs() < 0.01);
        assert_eq!(at(SILENT_DB, 6.0), 0.0);
    }

    #[test]
    fn patterns_that_make_no_sense_still_play() {
        let nan = f64::NAN;
        let odd = Step { cell: 99, position: nan, size: -3.0, grains: nan, tune: 1e9, space: nan, ambient: 7.0, ..Step::default() };
        let points = [(nan, 0.5, 0.0), (2.0, -4.0, nan), (0.5, 0.5, 99.0), (0.1, 3.0, 0.0)].map(|(at, level, bend)| crate::envelope::Point { at, level, bend });
        let envelope = Envelope { target: Target::Lowpass, points: points.repeat(20) };
        let odd = Step { level: nan, envelope, ..odd };
        let p = Pattern {
            lines: vec![nan, 0.9, -1.0, 0.9, 0.2, f64::INFINITY],
            steps: vec![odd; 2],
            bpm: 0.0,
            step_beats: Some(nan),
            fill: Fill::Repeat,
            gain_db: nan,
        };
        for frames in [0, 1, 2, 5, 3000] {
            let src = shaped(&stereo(frames, |_| 0.5));
            let mut out = vec![1f32; 4000];
            Player::new(src.clone(), &ProcessParams { rate: nan, semitones: nan, ..Default::default() }, &p).render(&mut out);
            assert!(out.iter().all(|s| s.is_finite()), "{frames} frames");
            for n in [1, 16, 64, 500] {
                let r = render_loop(src.clone(), &ProcessParams::default(), &fresh(n), 1);
                assert_eq!(r.is_err(), frames == 0, "{n} cells of {frames} frames");
            }
        }
        assert_eq!(p.cleaned().lines, vec![0.0, 0.2, 0.9]);
        assert_eq!(fresh(500).cleaned().steps.len(), MAX_CELLS);
    }

    // ---- changing while it plays ----

    /// Plays `seconds`, then makes a change, then plays `seconds` more. Returns everything heard and the player.
    fn changed(src: &Arc<Shaped>, before: &Pattern, seconds: f64, change: impl FnOnce(&mut Player)) -> (Vec<f32>, Player) {
        let mut player = Player::new(src.clone(), &ProcessParams::default(), before);
        let n = (seconds * RATE as f64) as usize;
        let mut out = vec![0f32; n * 4];
        player.render(&mut out[..n * 2]);
        change(&mut player);
        player.render(&mut out[n * 2..]);
        (out, player)
    }

    fn same(player: &mut Player, src: &Arc<Shaped>, pattern: &Pattern) {
        player.change(src.clone(), &ProcessParams::default(), pattern);
    }

    /// The quietest and loudest 10 ms, in dB against `level`.
    fn swing(d: &[f32], level: f32) -> (f32, f32) {
        d.chunks_exact(RATE as usize / 100 * 2).map(|w| db(rms(w), level)).fold((f32::MAX, f32::MIN), |(lo, hi), v| (lo.min(v), hi.max(v)))
    }

    #[test]
    fn a_change_that_changes_nothing_isnt_heard() {
        let src = shaped(&noise(RATE as usize * 2, true));
        for fill in [Fill::Stop, Fill::Repeat, Fill::Stretch] {
            let p = Pattern { fill, ..each(fresh(8), |s| (s.size, s.ambient, s.space) = (0.4, 0.3, 0.7)) };
            let mut plain = Player::new(src.clone(), &ProcessParams::default(), &p);
            let mut touched = Player::new(src.clone(), &ProcessParams::default(), &p);
            for block in [100, 777, 5000, 12_345, 40_000, 90_000] {
                let (mut a, mut b) = (vec![0f32; block * 2], vec![0f32; block * 2]);
                plain.render(&mut a);
                touched.render(&mut b);
                assert_eq!(a, b, "{fill:?}");
                same(&mut touched, &src, &p);
            }
        }
    }

    #[test]
    fn turning_a_knob_keeps_the_place_and_the_level() {
        let hiss = noise(RATE as usize * 4, false);
        let (src, level) = (shaped(&hiss), rms(&hiss));
        let flat = |grains| each(plain(4), |s| s.grains = grains);
        for (from, to) in [(64.0, 1.0 / 12.0), (1.0 / 12.0, 64.0), (0.25, 1.0 / 3.0), (0.5, 0.375)] {
            for at in [0.31, 0.37, 0.45, 0.49] {
                let (out, _) = changed(&src, &flat(from), at, |p| {
                    let before = p.place();
                    same(p, &src, &flat(to));
                    assert_eq!(p.place(), before, "still in the same step");
                });
                // Noise dips a little wherever one grain hands over to the next. A change is one more of those.
                let (lo, hi) = swing(&out[RATE as usize / 50 * 2..], level);
                assert!(lo > -4.5 && hi < 1.0, "{from} to {to} at {at}: {lo} {hi}");
            }
        }
        // What a knob does is heard at once, in the middle of a grain that lasts a second.
        let turned = |f: fn(&mut Step)| changed(&src, &plain(4), 0.5, |p| same(p, &src, &each(plain(4), f))).0;
        let late = |d: &[f32]| rms(&d[(0.51 * RATE as f64) as usize * 2..(0.9 * RATE as f64) as usize * 2]);
        assert!((db(late(&turned(|s| s.level = -20.0)), late(&turned(|_| ()))) + 20.0).abs() < 0.01);
        assert_eq!(late(&turned(|s| s.size = 0.25)), 0.0, "the part was over by then");
    }

    #[test]
    fn a_changed_pattern_goes_on_as_if_it_had_always_been_so() {
        let src = shaped(&noise(RATE as usize * 2, true));
        let odd = |s: &mut Step| (s.grains, s.position, s.size, s.level) = (1.0 / 6.0, 0.2, 0.5, -3.0);
        let short = |s: &mut Step| s.size = 0.1;
        for fill in [Fill::Stop, Fill::Repeat] {
            for (before, after) in [(fresh(8), each(fresh(8), odd)), (fresh(8), each(plain(8), short)), (each(fresh(8), odd), plain(8)), (fresh(8), fresh(16))] {
                let after = Pattern { fill, ..after };
                let (out, _) = changed(&src, &before, 0.83, |p| same(p, &src, &after));
                let mut always = vec![0f32; out.len()];
                Player::new(src.clone(), &ProcessParams::default(), &after).render(&mut always);
                // Once the hand-over is done, it's the same audio.
                let from = (0.84 * RATE as f64) as usize * 2;
                let off = out[from..].iter().zip(&always[from..]).fold(0f32, |a, (x, y)| a.max((x - y).abs()));
                assert!(off < 1e-3, "{fill:?}: off by {off}");
            }
        }
    }

    #[test]
    fn another_tempo_carries_on_from_the_same_beat() {
        let src = shaped(&noise(RATE as usize * 2, false));
        // Two seconds at 120: four beats in eight steps. 1.3 s in is beat 2.6, a fifth of the way through step 6.
        let p = fresh(8);
        // The same in the next pass.
        let faster = |player: &mut Player| {
            assert_eq!(player.place().unwrap().step, 5);
            player.change(src.clone(), &ProcessParams { rate: 2.0, ..Default::default() }, &Pattern { bpm: 240.0, ..p.clone() });
            let now = player.place().unwrap();
            let (t, lasts) = (player.clock() as f64, now.end - now.began);
            assert_eq!(now.step, 5);
            assert!((lasts - RATE as f64 / 8.0).abs() < 2.0, "steps are half as long: {lasts}");
            assert!(((t - now.began) / lasts - 0.2).abs() < 1e-3, "{}", (t - now.began) / lasts);
            assert!(((t - now.pass) / player.beat_frames() - 2.6).abs() < 1e-3);
        };
        changed(&src, &p, 3.3, faster);
        let (_, player) = changed(&src, &p, 1.3, faster);
        // 1.3 s more is 5.2 beats, so it's round again at beat 7.8 of 4: 3.8.
        assert_eq!(player.place().unwrap().step, 7);
    }

    #[test]
    fn another_sample_takes_over_on_the_same_beat() {
        let old = shaped(&sine(300.0, RATE as usize * 2));
        // Twice as long at the same tempo, so its cells are too.
        let new = shaped(&sine(900.0, RATE as usize * 4));
        let p = each(fresh(8), |s| s.space = 0.0);
        let (out, player) = changed(&old, &p, 1.3, |player| {
            same(player, &new, &p);
            let now = player.place().unwrap();
            assert_eq!((now.step, now.pass.round()), (2, 0.0), "1.3 s into cells of half a second");
        });
        let at = |from: f64, to: f64| &out[(from * RATE as f64) as usize * 2..(to * RATE as f64) as usize * 2];
        assert!((pitch(at(1.0, 1.29)) - 300.0).abs() < 8.0);
        assert!((pitch(at(1.32, 1.49)) - 900.0).abs() < 20.0);
        // Handed over without a hole or a jump: 900 Hz at half scale moves by 0.064 a frame.
        let join = at(1.28, 1.34);
        assert!(join.chunks_exact(2).zip(join[2..].chunks_exact(2)).all(|(a, b)| (a[0] - b[0]).abs() < 0.12));
        assert!(swing(at(1.27, 1.35), 0.354).0 > -6.0, "{:?}", swing(at(1.27, 1.35), 0.354));
        assert!(!player.finished());
    }

    #[test]
    fn steps_can_come_and_go() {
        let src = shaped(&noise(RATE as usize * 2, false));
        let without = |i: usize| {
            let mut p = fresh(8);
            p.steps[i].skip = true;
            p
        };
        // 0.8 s in is a fifth of the way through step 4.
        let place = |p: &Player| p.place().map(|now| (now.step, ((p.clock() as f64 - now.began) / (now.end - now.began) * 100.0).round()));
        changed(&src, &fresh(8), 0.8, |p| {
            assert_eq!(place(p), Some((3, 20.0)));
            same(p, &src, &without(0));
            assert_eq!(place(p), Some((3, 20.0)), "an earlier step going leaves this one playing");
            same(p, &src, &fresh(8));
            assert_eq!(place(p), Some((3, 20.0)), "and coming back too");
            same(p, &src, &without(3));
            assert_eq!(place(p), Some((4, 0.0)), "the one after it starts at once");
        });
        // The last one going goes round to the first.
        changed(&src, &fresh(8), 1.8, |p| {
            same(p, &src, &without(7));
            assert_eq!(place(p), Some((0, 0.0)));
        });
        // Twice as many cells, the same moment.
        changed(&src, &fresh(8), 0.8, |p| {
            same(p, &src, &fresh(16));
            assert_eq!(place(p), Some((6, 40.0)));
        });
        // A line that's dragged past the playhead.
        changed(&src, &fresh(8), 0.8, |p| {
            let mut moved = fresh(8);
            moved.lines[4] = 0.3755;
            same(p, &src, &moved);
            assert_eq!(p.place().unwrap().step, 4);
        });
        // Nothing left to play.
        let (out, player) = changed(&src, &fresh(8), 0.8, |p| same(p, &src, &each(fresh(8), |s| s.skip = true)));
        assert!(player.finished() && lasts(&out) < 0.82, "{}", lasts(&out));
    }

    #[test]
    fn a_step_by_itself_plays_once() {
        let src = shaped(&noise(RATE as usize * 2, false));
        let mut p = each(fresh(8), |s| s.ambient = 0.0);
        p.steps[3].skip = true;
        p.steps[3].cell = 6;
        let mut player = Player::new_step(src.clone(), &ProcessParams::default(), &p, 3);
        assert_eq!(player.place().map(|now| now.step), Some(3), "even when it's taken out of the sequence");
        let mut out = vec![0f32; RATE as usize * 2];
        player.render(&mut out);
        assert!(player.finished());
        assert!((lasts(&out) - 0.25).abs() < 0.01, "{}", lasts(&out));
        // A knob turned while it sounds reaches it, and it still ends.
        for (rate, left) in [(0.5, 0.318), (2.0, 0.08)] {
            let mut player = Player::new_step(src.clone(), &ProcessParams::default(), &p, 3);
            player.render(&mut out[..8000]);
            player.change(src.clone(), &ProcessParams { rate, ..Default::default() }, &p);
            player.render(&mut out);
            // The 64% of it that was left, slower or faster.
            assert!(player.finished() && (lasts(&out) - left).abs() < 0.01, "{rate}: {}", lasts(&out));
        }
        // A step that isn't there.
        assert!(Player::new_step(src, &ProcessParams::default(), &p, 99).finished());
    }

    // ---- envelopes ----

    use crate::envelope::Point;

    fn envelope(target: Target, points: &[(f64, f64)]) -> Envelope {
        Envelope { target, points: points.iter().map(|&(at, level)| Point { at, level, bend: 0.0 }).collect() }
    }

    fn enveloped(p: Pattern, target: Target, points: &[(f64, f64)]) -> Pattern {
        each(p, |s| s.envelope = envelope(target, points))
    }

    const TARGETS: [Target; 4] = [Target::Volume, Target::Lowpass, Target::Highpass, Target::Ambient];
    const FADE: [(f64, f64); 2] = [(0.0, 1.0), (1.0, 0.0)];
    /// Open, shut, open, shut: every edge straight up or down.
    const GATE: [(f64, f64); 8] = [(0.0, 1.0), (0.25, 1.0), (0.25, 0.0), (0.5, 0.0), (0.5, 1.0), (0.75, 1.0), (0.75, 0.0), (1.0, 0.0)];

    fn furthest(a: &[f32], b: &[f32]) -> f32 {
        a.iter().zip(b).fold(0f32, |m, (x, y)| m.max((x - y).abs()))
    }

    /// The most a sound moves from one frame to the next.
    fn steepest(d: &[f32]) -> f32 {
        d.chunks_exact(2).zip(d.chunks_exact(2).skip(1)).fold(0f32, |a, (x, y)| a.max((x[0] - y[0]).abs()))
    }

    #[test]
    fn an_envelope_that_does_nothing_isnt_heard() {
        let src = shaped(&drums());
        let p = each(fresh(16), |s| (s.size, s.ambient, s.tune) = (0.6, 0.4, 3.0));
        let without = render(&src, &p);
        for target in TARGETS {
            for points in [&[][..], &[(0.0, 1.0), (0.4, 1.0), (1.0, 1.0)][..]] {
                assert!(render(&src, &enveloped(p.clone(), target, points)) == without, "{target:?} {points:?}");
            }
        }
        // One on a step that's silent anyway doesn't reach the others.
        let mut muted = p.clone();
        muted.steps[3].mute = true;
        let quiet = render(&src, &muted);
        muted.steps[3].envelope = envelope(Target::Lowpass, &FADE);
        assert!(render(&src, &muted) == quiet);
    }

    #[test]
    fn a_volume_envelope_runs_across_all_the_grains_of_a_step() {
        let src = shaped(&stereo(RATE as usize * 2, |_| 0.5));
        let points = [(0.0, 0.2), (0.5, 1.0), (1.0, 0.4)];
        let wanted = |x: f64| if x < 0.5 { 0.2 + 1.6 * x } else { 1.0 - 1.2 * (x - 0.5) };
        for fill in [Fill::Stop, Fill::Repeat, Fill::Stretch] {
            for (grains, rate) in [(64.0, 1.0), (0.25, 1.0), (1.0 / 6.0, 1.3), (0.5, 0.8)] {
                for step_beats in [None, Some(0.75)] {
                    let p = Pattern { fill, step_beats, ..enveloped(each(plain(4), |s| s.grains = grains), Target::Volume, &points) };
                    let params = ProcessParams { rate, ..Default::default() };
                    let out = render_loop(src.clone(), &params, &p, 1).unwrap();
                    let step = out.len() / 2 / 4;
                    for i in 0..4 {
                        // Anywhere but where one grain hands over to the next.
                        for x in [0.1, 0.37, 0.47, 0.56, 0.63, 0.95] {
                            let heard = out[(i * step + (x * step as f64) as usize) * 2] as f64;
                            assert!((heard - 0.5 * wanted(x)).abs() < 0.03, "{fill:?} {grains} x{rate} {step_beats:?} at {x}: {heard}");
                        }
                    }
                }
            }
        }
        // Played by itself, a step has it too.
        let p = enveloped(plain(4), Target::Volume, &points);
        let mut out = vec![0f32; RATE as usize * 2];
        Player::new_step(src, &ProcessParams::default(), &p, 2).render(&mut out);
        assert!((out[RATE as usize / 4 * 2] - 0.5).abs() < 0.01 && (out[2205 * 2] - 0.18).abs() < 0.01, "{} {}", out[RATE as usize / 4 * 2], out[2205 * 2]);
    }

    #[test]
    fn filters_follow_the_envelope() {
        let n = RATE as usize * 2;
        let (low, high) = (shaped(&sine(110.0, n)), shaped(&sine(6000.0, n)));
        let opening = [(0.0, 0.0), (1.0, 1.0)];
        // How loud the start and end of a step are, against the tone.
        let ends = |src: &Arc<Shaped>, target| {
            let out = render(src, &enveloped(plain(1), target, &opening));
            let tenth = out.len() / 10;
            (db(rms(&out[2000..tenth]), 0.3536), db(rms(&out[out.len() - tenth..out.len() - 2000]), 0.3536))
        };
        let (from, to) = ends(&high, Target::Lowpass);
        assert!(from < -40.0 && to > -1.0, "highs through a low-pass: {from} to {to}");
        let (from, to) = ends(&low, Target::Highpass);
        assert!(from < -40.0 && to > -1.0, "lows through a high-pass: {from} to {to}");
        assert!(ends(&low, Target::Lowpass).1.abs() < 0.1 && ends(&high, Target::Highpass).1.abs() < 0.1);
        // And the other end of the sound was there all along.
        assert!(ends(&low, Target::Lowpass).0 > -13.0 && ends(&high, Target::Highpass).0 > -8.0);
    }

    #[test]
    fn a_filter_runs_through_grains_pieces_and_steps() {
        // A low tone through a low-pass that's part of the way closed: it would dip wherever the filter started afresh.
        let tone = sine(100.0, RATE as usize * 2);
        let src = shaped(&tone);
        for level in [0.25, 0.5, 0.75] {
            let p = |cells, grains, tune| enveloped(each(plain(cells), |s| (s.grains, s.tune) = (grains, tune)), Target::Lowpass, &[(0.0, level), (1.0, level)]);
            let whole = render(&src, &p(1, 64.0, 0.0));
            let split = render(&src, &p(16, 64.0, 0.0));
            // Past the first moments, which the one step only has once.
            let off = furthest(&whole[8000..], &split[8000..]);
            assert!(off < 1e-3, "sixteen steps at {level} differ from one by {off}");
            // Constant sound, so grains that start over still meet at the same level.
            let flat = shaped(&stereo(RATE as usize, |_| 0.5));
            for (grains, tune) in [(0.25, 0.0), (1.0 / 12.0, 0.0), (0.25, 7.0), (0.25, -12.0)] {
                let out = render(&flat, &p(1, grains, tune));
                let (lo, hi) = out[8000..out.len() - 8000].iter().fold((f32::MAX, 0f32), |a, &s| (a.0.min(s), a.1.max(s)));
                assert!(lo > 0.45 && hi < 0.55, "{level}, {grains} beats, {tune} st: {lo} to {hi}");
            }
        }
    }

    #[test]
    fn an_ambient_envelope_goes_up_to_the_knob() {
        let src = shaped(&drums());
        let with = |ambient, level| render(&src, &enveloped(each(fresh(16), |s| s.ambient = ambient), Target::Ambient, &[(0.0, level), (1.0, level)]));
        assert!(furthest(&with(0.8, 0.0), &render(&src, &each(fresh(16), |s| s.ambient = 0.0))) < 1e-5, "none of it");
        assert!(furthest(&with(0.8, 0.5), &render(&src, &each(fresh(16), |s| s.ambient = 0.4))) < 1e-4, "half of it");
        // A gate that closes leaves the wash of what came through.
        let mut one = enveloped(fresh(16), Target::Volume, &[(0.0, 1.0), (0.5, 1.0), (0.5, 0.0), (1.0, 0.0)]);
        one.steps.iter_mut().skip(1).for_each(|s| s.mute = true);
        let step = src.frames / 16;
        let closed = |ambient| {
            let mut p = one.clone();
            p.steps[0].ambient = ambient;
            rms(&render(&src, &p)[(step * 6 / 10) * 2..step * 2])
        };
        assert!(closed(0.0) < 1e-6 && closed(1.0) > 1e-3, "{} {}", closed(0.0), closed(1.0));
    }

    #[test]
    fn envelopes_dont_click() {
        let src = shaped(&sine(110.0, 88_200));
        for cells in [4, 16, 64] {
            for step_beats in [None, Some(1.0 / 12.0)] {
                // Each step on another target than the ones beside it, and some with none.
                let mut p = Pattern { step_beats, ..each(fresh(cells), |s| s.ambient = 0.3) };
                for (i, s) in p.steps.iter_mut().enumerate().filter(|(i, _)| i % 5 != 4) {
                    s.envelope = envelope(TARGETS[i % 5], if i % 2 == 0 { &GATE } else { &FADE });
                }
                // Half scale over the time an edge takes, which is a few times faster for what's heard of a filter's.
                let step = step_beats.map_or(88_200.0 / cells as f64, |beats| beats * RATE as f64 / 2.0);
                let edge = |fade: f64| (0.5 / (fade * RATE as f64).min(step / (2 * GATE.len()) as f64)) as f32;
                let (bare, mixed) = (steepest(&render(&src, &each(p.clone(), |s| s.envelope = Envelope::default()))), steepest(&render(&src, &p)));
                assert!(mixed < bare + edge(CUT_FADE_OUT) * 5.0, "{cells} cells, {step_beats:?}, mixed: {mixed} against {bare}");
                for target in TARGETS {
                    let most = bare + if Filter::new(target, 1.0).is_some() { edge(CUT_FADE_OUT) * 5.0 } else { edge(CUT_FADE_IN) * 1.2 };
                    for points in [&GATE[..], &FADE[..]] {
                        let heard = steepest(&render(&src, &enveloped(p.clone(), target, points)));
                        assert!(heard < most, "{cells} cells, {step_beats:?}, {target:?} {points:?}: {heard} against {bare}");
                    }
                }
            }
        }
        // It's shut by the edge: a hit that starts there isn't heard.
        let hits = shaped(&stereo(RATE as usize, |i| if i < RATE as usize / 2 { 0.0 } else { 0.5 }));
        let out = render(&hits, &enveloped(plain(1), Target::Volume, &[(0.0, 1.0), (0.5, 1.0), (0.5, 0.0), (1.0, 0.0)]));
        assert_eq!(out.iter().fold(0f32, |a, s| a.max(s.abs())), 0.0);
    }

    #[test]
    fn an_envelope_changed_in_the_middle_goes_on_as_if_it_had_always_been_so() {
        let src = shaped(&noise(RATE as usize * 2, true));
        let half = [(0.0, 0.3), (0.5, 0.8), (1.0, 0.4)];
        for (from, to) in [(Target::Volume, Target::Volume), (Target::Volume, Target::Lowpass), (Target::Lowpass, Target::Highpass), (Target::Highpass, Target::Ambient)] {
            let base = |ambient| each(fresh(4), |s| (s.ambient, s.grains) = (ambient, 0.25));
            let before = enveloped(base(0.0), from, &FADE);
            let after = enveloped(base(0.0), to, &half);
            let (out, player) = changed(&src, &before, 0.83, |p| {
                let place = p.place();
                same(p, &src, &after);
                assert_eq!(p.place(), place, "still in the same step");
            });
            let mut always = vec![0f32; out.len()];
            Player::new(src.clone(), &ProcessParams::default(), &after).render(&mut always);
            // The hand-over takes 5 ms, and a high-pass that's nearly open a while longer to forget what came before.
            let tail = (0.93 * RATE as f64) as usize * 2;
            let off = furthest(&out[tail..], &always[tail..]);
            assert!(off < 2e-3, "{from:?} to {to:?}: off by {off}");
            assert!(player.buses.len() <= 4, "{}", player.buses.len());
            // It's never louder than either on the way.
            let around = &out[(0.82 * RATE as f64) as usize * 2..tail];
            assert!(around.iter().all(|s| s.abs() < 0.75), "{from:?} to {to:?}");
        }
    }

    #[test]
    fn enveloped_patterns_repeat_exactly_and_end() {
        let src = shaped(&drums());
        let mut p = each(fresh(16), |s| (s.size, s.tune) = (0.7, 2.0));
        for (i, s) in p.steps.iter_mut().enumerate() {
            s.envelope = envelope(TARGETS[i % 4], if i % 3 == 0 { &GATE } else { &FADE });
        }
        let play = |block: usize| {
            let mut player = Player::new(src.clone(), &ProcessParams::default(), &p);
            let mut out = vec![0f32; 200_000];
            out.chunks_mut(block * 2).for_each(|b| player.render(b));
            out
        };
        let whole = play(100_000);
        assert!(whole == play(64) && whole == play(777));
        let out = render_loop(src.clone(), &ProcessParams::default(), &p, 2).unwrap();
        assert_eq!(out.len(), src.data.len() * 2);
        let (one, two) = out.split_at(out.len() / 2);
        assert!(furthest(one, two) < 1e-3, "passes differ by {}", furthest(one, two));
        // Stopped, its filters ring out too.
        let mut player = Player::new_step(src.clone(), &ProcessParams::default(), &p, 2);
        player.render(&mut vec![0f32; RATE as usize * 2]);
        assert!(player.finished() && player.buses.is_empty());
        // However short the steps, no more than so many at once.
        let tiny = Pattern { step_beats: Some(1.0 / 64.0), bpm: 999.0, ..enveloped(plain(64), Target::Highpass, &GATE) };
        let mut player = Player::new(src, &ProcessParams::default(), &tiny);
        let mut out = vec![0f32; 100_000];
        player.render(&mut out);
        assert!(player.buses.len() <= MAX_BUSES && out.iter().all(|s| s.is_finite()));
    }
}
