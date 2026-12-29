//! A step's envelope in the Slicer: a curve over the time the step lasts, and what it moves. Up always lets more
//! through, and all the way up is the step without an envelope, so one shape works for a level and for a filter.
//! `cells.rs` plays it.

use crate::dsp::{CUT_FADE_IN, CUT_FADE_OUT};
use serde::{Deserialize, Serialize};
use std::f64::consts::{PI, SQRT_2};

pub const MAX_POINTS: usize = 32;
/// How sharply a line that's bent all the way curves.
const SHARPEST: f64 = 6.0;
/// Hz. Where a low-pass that's closed leaves off, and one that's open.
const LOWPASS: (f64, f64) = (60.0, 20_000.0);
/// The same for a high-pass, which opens downwards.
const HIGHPASS: (f64, f64) = (8_000.0, 10.0);
/// A filter whose leftovers are below this has nothing more to say.
const QUIET: f64 = 1e-5;

/// What an envelope moves.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Target {
    #[default]
    Volume,
    Lowpass,
    Highpass,
    /// How much of the step's own Ambient there is.
    Ambient,
}

#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Point {
    /// How far into the step, 0–1.
    pub at: f64,
    /// 0–1.
    pub level: f64,
    /// How the line to the next point curves, -1 to 1: below 0 it moves early, above 0 late.
    pub bend: f64,
}

/// An envelope without points does nothing.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Envelope {
    pub target: Target,
    pub points: Vec<Point>,
}

impl Envelope {
    /// The same envelope with every point in range and in order. One that's all the way up is no envelope at all.
    pub fn cleaned(&self) -> Envelope {
        let usable = |p: &&Point| p.at.is_finite() && p.level.is_finite();
        let mut points: Vec<Point> = self
            .points
            .iter()
            .filter(usable)
            .map(|p| Point {
                at: p.at.clamp(0.0, 1.0),
                level: p.level.clamp(0.0, 1.0),
                bend: if p.bend.is_finite() { p.bend.clamp(-1.0, 1.0) } else { 0.0 },
            })
            .collect();
        // Points at the same place keep their order: that's an edge going up or down.
        points.sort_by(|a, b| a.at.total_cmp(&b.at));
        points.truncate(MAX_POINTS);
        if points.iter().all(|p| p.level >= 1.0) {
            return Envelope::default();
        }
        Envelope { target: self.target, points }
    }
}

/// An envelope laid out over a step, in frames.
#[derive(Debug, Clone)]
pub struct Shape {
    pub target: Target,
    /// When each point is reached, its level, and how the line from it curves.
    points: Vec<(f64, f64, f64)>,
}

impl Shape {
    /// A cleaned envelope over a step of this many frames, or `None` when it does nothing.
    pub fn new(envelope: &Envelope, frames: f64, rate: f64) -> Option<Shape> {
        let points = &envelope.points;
        if points.is_empty() {
            return None;
        }
        let mut at: Vec<f64> = points.iter().map(|p| p.at * frames).collect();
        // An edge takes as long as the fades around a cut, or it would click. Less in a step with no time for that.
        let most = frames / (2 * points.len()) as f64;
        // A filter goes through its whole range on the way, so what's heard of that is over in a fraction of the time.
        let rising = if matches!(envelope.target, Target::Lowpass | Target::Highpass) { CUT_FADE_OUT } else { CUT_FADE_IN };
        let ramp = |i: usize| match points[i + 1].level - points[i].level {
            rise if rise > 0.0 => (rising * rate).min(most),
            fall if fall < 0.0 => (CUT_FADE_OUT * rate).min(most),
            _ => 0.0,
        };
        // Going down it's over by the edge, so a hit that starts there isn't heard. Going up it starts there.
        for i in (0..points.len() - 1).rev() {
            let by = if points[i + 1].level < points[i].level { ramp(i) } else { 0.0 };
            at[i] = at[i].min(at[i + 1] - by);
        }
        for i in 0..points.len() - 1 {
            at[i + 1] = at[i + 1].max(at[i] + ramp(i));
        }
        let points = points.iter().zip(at).map(|(p, at)| (at, p.level, p.bend * SHARPEST)).collect();
        Some(Shape { target: envelope.target, points })
    }

    /// The level this many frames into the step. Before the first point and after the last it stays where it is.
    pub fn level(&self, t: f64) -> f64 {
        let next = self.points.partition_point(|&(at, ..)| at <= t);
        let (Some(&(b, to, _)), Some(&(a, from, curve))) = (self.points.get(next), self.points.get(next.wrapping_sub(1))) else {
            return self.points[next.min(self.points.len() - 1)].1;
        };
        from + (to - from) * bent((t - a) / (b - a), curve)
    }
}

/// How far along a line is after `u` (0–1) of its time. Bent, it's the curve of something that dies away or builds up.
fn bent(u: f64, curve: f64) -> f64 {
    if curve.abs() < 1e-3 { u } else { (curve * u).exp_m1() / curve.exp_m1() }
}

/// Where a filter cuts at a level, in Hz. Even steps of the level are even steps in pitch.
fn cutoff((closed, open): (f64, f64), level: f64) -> f64 {
    closed * (open / closed).powf(level)
}

/// A low-pass and high-pass of 12 dB per octave, without a peak, that can be moved on every frame. (A state-variable filter
/// with trapezoidal integrators, after Andrew Simper.)
#[derive(Debug, Clone)]
pub struct Filter {
    high: bool,
    rate: f64,
    /// The level it was last set to, and what that comes to.
    level: f64,
    gains: [f64; 3],
    /// What it holds for each side.
    held: [[f64; 2]; 2],
}

/// The damping without a peak.
const DAMPING: f64 = SQRT_2;

impl Filter {
    /// The filter for a target, or `None` for one that isn't a filter.
    pub fn new(target: Target, rate: f64) -> Option<Filter> {
        let high = match target {
            Target::Lowpass => false,
            Target::Highpass => true,
            Target::Volume | Target::Ambient => return None,
        };
        Some(Filter { high, rate, level: f64::NAN, gains: [0.0; 3], held: [[0.0; 2]; 2] })
    }

    pub fn set(&mut self, level: f64) {
        if level == self.level {
            return;
        }
        self.level = level;
        // Just short of the highest a file can hold, where it lets everything through.
        let hz = cutoff(if self.high { HIGHPASS } else { LOWPASS }, level).min(0.49 * self.rate);
        let g = (PI * hz / self.rate).tan();
        let a = 1.0 / (1.0 + g * (g + DAMPING));
        self.gains = [a, g * a, g * g * a];
    }

    pub fn next(&mut self, side: usize, x: f64) -> f64 {
        let [a1, a2, a3] = self.gains;
        let [one, two] = self.held[side];
        let v3 = x - two;
        let band = a1 * one + a2 * v3;
        let low = two + a2 * one + a3 * v3;
        self.held[side] = [2.0 * band - one, 2.0 * low - two];
        if self.high { x - DAMPING * band - low } else { low }
    }

    /// True once what went in has rung out.
    pub fn is_quiet(&self) -> bool {
        self.held.iter().flatten().all(|h| h.abs() < QUIET)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f64 = 44_100.0;

    fn envelope(points: &[(f64, f64, f64)]) -> Envelope {
        Envelope { target: Target::Volume, points: points.iter().map(|&(at, level, bend)| Point { at, level, bend }).collect() }
    }

    fn shape(points: &[(f64, f64, f64)], frames: f64) -> Shape {
        Shape::new(&envelope(points).cleaned(), frames, RATE).unwrap()
    }

    #[test]
    fn follows_its_points_and_bends() {
        let s = shape(&[(0.0, 1.0, 0.0), (0.5, 0.2, 0.0), (1.0, 0.6, 0.0)], 44_100.0);
        for (at, level) in [(0.0, 1.0), (0.25, 0.6), (0.5, 0.2), (0.75, 0.4), (1.0, 0.6), (1.5, 0.6)] {
            assert!((s.level(at * 44_100.0) - level).abs() < 1e-9, "{at}: {}", s.level(at * 44_100.0));
        }
        // Bent down it falls early, bent up late, and it still gets from one point to the other.
        for (bend, middle) in [(-0.5, 0.182_43), (0.0, 0.5), (0.5, 0.817_57)] {
            let s = shape(&[(0.0, 1.0, bend), (1.0, 0.0, 0.0)], 1000.0);
            assert!((s.level(500.0) - middle).abs() < 1e-4, "{bend}: {}", s.level(500.0));
            assert_eq!((s.level(0.0), s.level(1000.0)), (1.0, 0.0));
        }
    }

    #[test]
    fn edges_are_short_ramps() {
        // Open, shut halfway, open again at three quarters.
        let points = [(0.0, 1.0, 0.0), (0.5, 1.0, 0.0), (0.5, 0.0, 0.0), (0.75, 0.0, 0.0), (0.75, 1.0, 0.0), (1.0, 1.0, 0.0)];
        let s = shape(&points, 44_100.0);
        let (down, up) = (CUT_FADE_OUT * RATE, CUT_FADE_IN * RATE);
        assert_eq!((s.level(22_050.0 - down), s.level(22_050.0)), (1.0, 0.0), "shut by the edge");
        assert_eq!((s.level(33_075.0), s.level(33_075.0 + up)), (0.0, 1.0), "opens from the edge");
        // A filter takes longer to open.
        let filter = Envelope { target: Target::Lowpass, ..envelope(&points) };
        let s = Shape::new(&filter, 44_100.0, RATE).unwrap();
        assert!((s.level(33_075.0 + up) - up / down).abs() < 1e-9 && s.level(33_075.0 + down) == 1.0);
        // However short the step and however many edges, it never jumps.
        let many: Vec<(f64, f64, f64)> = (0..32).map(|i| (0.5, (i % 2) as f64, 0.0)).collect();
        for frames in [64.0, 1300.0, 44_100.0] {
            for points in [&points[..], &many[..]] {
                let s = shape(points, frames);
                assert!(s.points.windows(2).all(|w| w[0].0 <= w[1].0), "in order");
                let steepest = (-500..frames as i64 + 500).map(|t| (s.level(t as f64 + 1.0) - s.level(t as f64)).abs()).fold(0.0, f64::max);
                assert!(steepest <= (64.0 / frames).max(1.0 / up) + 1e-9, "{frames} frames: {steepest}");
            }
        }
    }

    #[test]
    fn makes_sense_of_any_points() {
        let odd = envelope(&[(2.0, 5.0, 9.0), (f64::NAN, 0.5, 0.0), (-1.0, -1.0, f64::NAN), (0.5, f64::INFINITY, 0.0), (0.5, 0.5, 0.0)]);
        assert_eq!(odd.cleaned(), envelope(&[(0.0, 0.0, 0.0), (0.5, 0.5, 0.0), (1.0, 1.0, 1.0)]));
        assert_eq!(envelope(&[(0.3, 0.2, 0.0); 500]).cleaned().points.len(), MAX_POINTS);
        // One point holds its level all along.
        assert_eq!([0.0, 50.0, 100.0].map(|t| shape(&[(0.5, 0.3, 0.0)], 100.0).level(t)), [0.3; 3]);
        // All the way up is no envelope, whatever it's for.
        let up = Envelope { target: Target::Lowpass, ..envelope(&[(0.0, 1.0, 0.4), (1.0, 1.0, 0.0)]) };
        assert_eq!(up.cleaned(), Envelope::default());
        assert!(Shape::new(&up.cleaned(), 100.0, RATE).is_none());
    }

    /// How much of a tone a filter lets through, in dB.
    fn through(target: Target, level: f64, hz: f64) -> f64 {
        let mut f = Filter::new(target, RATE).unwrap();
        f.set(level);
        let out: Vec<f64> = (0..44_100).map(|i| f.next(0, (i as f64 / RATE * hz * 2.0 * PI).sin())).collect();
        20.0 * (out[22_050..].iter().map(|s| s * s).sum::<f64>() / 22_050.0 * 2.0).sqrt().log10()
    }

    #[test]
    fn filters_open_and_close() {
        // Open, everything comes through.
        for hz in [50.0, 1000.0, 12_000.0] {
            for target in [Target::Lowpass, Target::Highpass] {
                assert!(through(target, 1.0, hz).abs() < 0.1, "{target:?} at {hz} Hz: {} dB", through(target, 1.0, hz));
            }
        }
        // Closed, only one end does.
        assert!(through(Target::Lowpass, 0.0, 30.0) > -1.0 && through(Target::Lowpass, 0.0, 1000.0) < -45.0);
        assert!(through(Target::Highpass, 0.0, 14_000.0) > -1.0 && through(Target::Highpass, 0.0, 500.0) < -45.0);
        // At the cutoff it's 3 dB down, halfway up both ranges.
        for (target, range) in [(Target::Lowpass, LOWPASS), (Target::Highpass, HIGHPASS)] {
            let db = through(target, 0.5, cutoff(range, 0.5));
            assert!((db + 3.01).abs() < 0.1, "{target:?}: {db} dB");
        }
        assert!(Filter::new(Target::Volume, RATE).is_none() && Filter::new(Target::Ambient, RATE).is_none());
    }

    #[test]
    fn a_filter_stays_in_bounds_while_it_moves_and_goes_quiet() {
        // Thrown from one end to the other on every frame, at rates down to where it can't open fully.
        for rate in [8_000.0, 44_100.0, 192_000.0] {
            for target in [Target::Lowpass, Target::Highpass] {
                let mut f = Filter::new(target, rate).unwrap();
                for i in 0..20_000 {
                    f.set(if i % 2 == 0 { 1.0 } else { 0.0 });
                    let y = f.next(0, if i / 50 % 2 == 0 { 1.0 } else { -1.0 });
                    assert!(y.abs() < 8.0, "{target:?} at {rate}: {y}");
                }
                f.set(0.0);
                let rings = (0..rate as usize).take_while(|_| (f.next(0, 0.0), f.is_quiet()).1 == false).count();
                assert!((rings as f64) < rate * 0.1, "{target:?} at {rate} rings for {rings} frames");
            }
        }
    }
}
