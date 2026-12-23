//! The Slicer's Ambient: a slow flanger into a dark reverb. The flanger is a short delay whose length drifts; the
//! reverb is eight delays that feed each other, losing their highs first. It sleeps when nothing goes in and
//! nothing is left to hear, so a pattern that doesn't use it costs nothing.

use std::f32::consts::TAU;

/// Seconds until the reverb is 60 dB down.
const DECAY: f32 = 2.6;
/// The reverb's highs fade faster from here up, and its lows are left out, so a kick doesn't turn to mud. Hz.
const DARK: f32 = 5200.0;
const LOW_CUT: f32 = 140.0;
/// Lengths that share no common multiple, so echoes never stack up into a pitch. Seconds.
const LINES: [f32; 8] = [0.0311, 0.0373, 0.0411, 0.0437, 0.0533, 0.0599, 0.0677, 0.0793];
/// Short all-pass delays that smear a hit before the reverb repeats it. Left, right. Seconds.
const SMEAR: [[f32; 3]; 2] = [[0.0047, 0.0083, 0.0129], [0.0053, 0.0077, 0.0137]];
const SMEAR_AMOUNT: f32 = 0.62;
/// The flanger's delay and how far it drifts (seconds), how often (Hz) and how much it feeds itself.
const FLANGE: f32 = 0.004;
const FLANGE_DEPTH: f32 = 0.0027;
const FLANGE_SPEED: f32 = 0.23;
const FLANGE_FEEDBACK: f32 = 0.6;
/// Brings the reverb and the flanger to the level of what goes in, measured on noise.
const REVERB_LEVEL: f32 = 0.44;
const FLANGE_LEVEL: f32 = 0.66;
/// Below this (-100 dB) for `SLEEP_AFTER` seconds, there's nothing left to hear.
const QUIET: f32 = 1e-5;
const SLEEP_AFTER: f32 = 0.1;

/// A ring of the last few milliseconds.
struct Delay {
    data: Vec<f32>,
    at: usize,
}

impl Delay {
    fn new(frames: usize) -> Delay {
        Delay { data: vec![0.0; frames.max(4)], at: 0 }
    }

    /// The oldest sample, which the next `push` replaces.
    fn oldest(&self) -> f32 {
        self.data[self.at]
    }

    /// The sample from `back` frames ago (at least 1), between two when it isn't whole.
    fn ago(&self, back: f32) -> f32 {
        let n = self.data.len();
        let back = back.clamp(1.0, (n - 2) as f32);
        let whole = back as usize;
        let near = self.data[(self.at + n - whole) % n];
        let far = self.data[(self.at + n - whole - 1) % n];
        near + (far - near) * (back - whole as f32)
    }

    fn push(&mut self, v: f32) {
        // Values this small are slow to work with and can't be heard.
        self.data[self.at] = if v.abs() < 1e-18 { 0.0 } else { v };
        self.at = (self.at + 1) % self.data.len();
    }
}

pub struct Ambient {
    rate: f32,
    awake: bool,
    /// Frames since anything went in or came out.
    quiet: u32,
    /// Where the flanger is in its drift, 0–1.
    drift: f32,
    flange: [Delay; 2],
    low: [f32; 2],
    smear: [[Delay; 3]; 2],
    lines: [Delay; 8],
    keep: [f32; 8],
    dark: [f32; 8],
}

impl Ambient {
    pub fn new(rate: u32) -> Ambient {
        let rate = rate.max(1) as f32;
        let frames = |seconds: f32| (seconds * rate) as usize | 1;
        Ambient {
            rate,
            awake: false,
            quiet: 0,
            drift: 0.0,
            flange: [0, 1].map(|_| Delay::new(frames(FLANGE + FLANGE_DEPTH) + 4)),
            low: [0.0; 2],
            smear: SMEAR.map(|side| side.map(|s| Delay::new(frames(s)))),
            lines: LINES.map(|s| Delay::new(frames(s))),
            keep: LINES.map(|s| 10f32.powf(-3.0 * s / DECAY)),
            dark: [0.0; 8],
        }
    }

    /// True when nothing is ringing.
    pub fn is_silent(&self) -> bool {
        !self.awake
    }

    /// Takes one frame in and gives back what the effects make of it, without the sound itself.
    pub fn next(&mut self, input: [f32; 2]) -> [f32; 2] {
        if !self.awake {
            if input == [0.0; 2] {
                return input;
            }
            self.awake = true;
            self.quiet = 0;
        }
        let out = self.wash(input);
        let loudest = input.iter().chain(&out).fold(0f32, |a, s| a.max(s.abs()));
        self.quiet = if loudest < QUIET { self.quiet + 1 } else { 0 };
        if self.quiet as f32 > SLEEP_AFTER * self.rate {
            // From a clean start next time, so the same pattern always sounds the same.
            *self = Ambient::new(self.rate as u32);
        }
        out
    }

    fn wash(&mut self, input: [f32; 2]) -> [f32; 2] {
        self.drift = (self.drift + FLANGE_SPEED / self.rate).fract();
        let low_cut = 1.0 - (-TAU * LOW_CUT / self.rate).exp();
        let dark = 1.0 - (-TAU * DARK / self.rate).exp();
        let (mut flanged, mut sent) = ([0f32; 2], [0f32; 2]);
        for side in 0..2 {
            // The right side drifts a quarter turn behind the left, so the sweep moves across.
            let turn = (self.drift + side as f32 * 0.25) * TAU;
            let back = (FLANGE + FLANGE_DEPTH * turn.sin()) * self.rate;
            flanged[side] = self.flange[side].ago(back);
            self.flange[side].push(input[side] + flanged[side] * FLANGE_FEEDBACK);
            let mut s = (input[side] + flanged[side]) * 0.5;
            self.low[side] += (s - self.low[side]) * low_cut;
            s -= self.low[side];
            for d in &mut self.smear[side] {
                let old = d.oldest();
                let v = s + old * SMEAR_AMOUNT;
                d.push(v);
                s = old - v * SMEAR_AMOUNT;
            }
            sent[side] = s;
        }
        // What comes out of the eight lines goes back in, each line getting some of all the others.
        let heard: [f32; 8] = std::array::from_fn(|i| self.lines[i].oldest());
        let mixed = heard.iter().sum::<f32>() / 4.0;
        for i in 0..8 {
            self.dark[i] += ((heard[i] - mixed) * self.keep[i] - self.dark[i]) * dark;
            self.lines[i].push(sent[i % 2] + self.dark[i]);
        }
        let side = |s: usize| (0..4).map(|k| heard[k * 2 + s] * if k % 2 == 0 { 1.0 } else { -1.0 }).sum::<f32>();
        [side(0) * REVERB_LEVEL + flanged[0] * FLANGE_LEVEL, side(1) * REVERB_LEVEL + flanged[1] * FLANGE_LEVEL]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Noise that's the same every time, -0.5 to 0.5.
    fn noise(n: usize) -> Vec<[f32; 2]> {
        let mut x = 7u32;
        let mut next = || {
            x = x.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (x >> 8) as f32 / (1 << 24) as f32 - 0.5
        };
        (0..n).map(|_| [next(), next()]).collect()
    }

    fn rms(d: &[[f32; 2]]) -> f32 {
        (d.iter().map(|f| f[0] * f[0] + f[1] * f[1]).sum::<f32>() / (d.len() * 2) as f32).sqrt()
    }

    #[test]
    fn keeps_the_level_of_what_goes_in() {
        for rate in [44_100, 48_000, 96_000] {
            let mut a = Ambient::new(rate);
            let sent = noise(rate as usize * 4);
            let heard: Vec<[f32; 2]> = sent.iter().map(|f| a.next(*f)).collect();
            let change = 20.0 * (rms(&heard[rate as usize * 3..]) / rms(&sent)).log10();
            assert!(change.abs() < 1.5, "{rate} Hz: {change} dB");
            assert!(heard.iter().all(|f| f[0].abs() < 4.0 && f[1].abs() < 4.0), "{rate} Hz never runs away");
        }
    }

    #[test]
    fn dies_away_and_then_sleeps() {
        let rate = 48_000;
        let mut a = Ambient::new(rate);
        assert!(a.is_silent());
        assert_eq!(a.next([0.0; 2]), [0.0; 2]);
        assert!(a.is_silent(), "silence doesn't wake it");
        noise(rate as usize).iter().for_each(|f| {
            a.next(*f);
        });
        let tail: Vec<[f32; 2]> = (0..rate * 8).map(|_| a.next([0.0; 2])).collect();
        let second = |n: usize| 20.0 * rms(&tail[n * rate as usize..][..rate as usize / 4]).log10();
        // At least as fast as the 60 dB it's set to, since the highs go sooner, but still a long tail.
        let lost = second(0) - second(1);
        assert!((18.0..45.0).contains(&lost), "lost {lost} dB in a second");
        assert!(a.is_silent() && tail[rate as usize * 7..].iter().all(|f| *f == [0.0; 2]));
    }

    #[test]
    fn sounds_the_same_after_a_rest() {
        let mut a = Ambient::new(44_100);
        let sent = noise(5000);
        let play = |a: &mut Ambient| sent.iter().map(|f| a.next(*f)).collect::<Vec<_>>();
        let first = play(&mut a);
        while !a.is_silent() {
            a.next([0.0; 2]);
        }
        assert_eq!(first, play(&mut a));
    }
}
