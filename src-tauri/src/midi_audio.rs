//! MIDI previews: a MIDI file played into audio with the Lab's voices for its notes and the user's
//! own one-shots for its drums, at the tempo and pitch it's heard at. The preview engine plays the
//! result like any sample, so seeking, looping, the click and Play next all behave the same.

use crate::midi::{Clip, DrumRole, Drums, Note};
use crate::synth::{render_notes, Preset, Scheduled};

/// How a clip is heard. A change to any of these means rendering it again.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Setup {
    /// Seconds per beat as heard.
    pub seconds_per_beat: f64,
    /// Melodic notes move by this much; drums never do.
    pub semitones: i32,
    pub preset: Preset,
    /// A looping clip gets what rings past its end back at its start, as on the next pass.
    pub looping: bool,
}

/// Longest preview rendered, the same as for audio files.
const MAX_SECONDS: f64 = 15.0 * 60.0;
/// How long notes may ring past the end of the clip.
const TAIL: f64 = 2.0;
/// Longest a drum hit sounds.
const MAX_HIT: f64 = 2.0;
/// Where each drum sample's peak is set before velocity, so a beat sits with the Lab's voices.
const DRUM_LEVEL: f32 = 0.5;
/// The loudest the preview gets.
const CEILING: f32 = 0.9;

/// A note moved by `semitones`, folded back by octaves past the ends of the MIDI range.
fn shifted(key: u8, semitones: i32) -> f32 {
    let mut k = key as i32 + semitones;
    while k > 127 {
        k -= 12;
    }
    while k < 0 {
        k += 12;
    }
    k as f32
}

/// Renders `clip` to stereo audio (interleaved) at `rate`. `kit` holds a one-shot for each drum
/// sound the library could supply, stereo and interleaved at `rate`; drums without one are silent.
pub fn render(clip: &Clip, drums: Drums, kit: &[(DrumRole, &[f32])], s: &Setup, rate: u32) -> Vec<f32> {
    let fpb = s.seconds_per_beat.max(0.01) * rate as f64;
    let len = ((clip.beats * fpb).round() as usize).clamp(1, (MAX_SECONDS * rate as f64) as usize);
    let tail = (TAIL * rate as f64) as usize;
    let mut out = vec![0f32; (len + tail) * 2];
    let frame = |beat: f64| (beat * fpb).round().max(0.0) as usize;

    let notes: Vec<Scheduled> = clip
        .notes
        .iter()
        .filter(|n| !drums.is_drum(n) && frame(n.start) < len)
        .map(|n| Scheduled {
            note: shifted(n.key, s.semitones),
            frame: frame(n.start) as u64,
            hold: (n.length * fpb) as usize,
            velocity: n.velocity as f32 / 127.0,
        })
        .collect();
    render_notes(&notes, s.preset, rate, &mut out);

    let hits: Vec<&Note> = clip.notes.iter().filter(|n| drums.is_drum(n) && frame(n.start) < len).collect();
    // A closed hat cuts an open one off, as on a real kit.
    let closed: Vec<usize> = hits.iter().filter(|n| DrumRole::of(n.key) == DrumRole::Hat).map(|n| frame(n.start)).collect();
    let gains: Vec<f32> = kit.iter().map(|(_, d)| DRUM_LEVEL / d.iter().fold(1e-3f32, |m, v| m.max(v.abs()))).collect();
    for n in hits {
        let role = DrumRole::of(n.key);
        let Some(i) = kit.iter().position(|(r, _)| *r == role) else { continue };
        let at = frame(n.start);
        let mut limit = (MAX_HIT * rate as f64) as usize;
        if role == DrumRole::OpenHat {
            if let Some(next) = closed.iter().find(|&&c| c > at) {
                limit = limit.min(next - at);
            }
        }
        let ratio = 2f64.powf(DrumRole::pitch(n.key) / 12.0);
        mix_hit(&mut out, at, kit[i].1, ratio, limit, gains[i] * n.velocity as f32 / 127.0, rate);
    }

    if s.looping {
        for i in len..len + tail {
            let to = (i - len) % len;
            out[to * 2] += out[i * 2];
            out[to * 2 + 1] += out[i * 2 + 1];
        }
        out.truncate(len * 2);
    } else {
        let last = out.chunks(2).rposition(|f| f[0].abs() > 1e-4 || f[1].abs() > 1e-4).map_or(0, |p| p + 1);
        out.truncate(last.max(len) * 2);
    }

    let peak = out.iter().fold(0f32, |m, v| m.max(v.abs()));
    if peak > CEILING {
        let g = CEILING / peak;
        out.iter_mut().for_each(|v| *v *= g);
    }
    out
}

/// Adds one drum hit: `data` from its start, `ratio` times as fast, for at most `limit` frames,
/// fading out over its last few milliseconds so a cut never clicks.
fn mix_hit(out: &mut [f32], at: usize, data: &[f32], ratio: f64, limit: usize, gain: f32, rate: u32) {
    let src = data.len() / 2;
    let room = out.len() / 2 - at.min(out.len() / 2);
    let n = limit.min(room).min((src as f64 / ratio) as usize);
    let fade = ((0.005 * rate as f64) as usize).min(n).max(1);
    for i in 0..n {
        let pos = i as f64 * ratio;
        let k = pos as usize;
        let frac = (pos - k as f64) as f32;
        let next = (k + 1).min(src - 1);
        let g = gain * if i + fade > n { (n - i) as f32 / fade as f32 } else { 1.0 };
        for c in 0..2 {
            let v = data[k * 2 + c] + (data[next * 2 + c] - data[k * 2 + c]) * frac;
            out[(at + i) * 2 + c] += v * g;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 48_000;

    fn clip(notes: Vec<Note>, beats: f64) -> Clip {
        Clip { notes, tempo: None, beats, bar_beats: 4.0, tracks: 1, ..Default::default() }
    }

    fn note(key: u8, start: f64, length: f64, channel: u8) -> Note {
        Note { start, length, key, velocity: 100, channel }
    }

    fn setup(looping: bool) -> Setup {
        Setup { seconds_per_beat: 0.5, semitones: 0, preset: Preset::Keys, looping }
    }

    fn loud(x: &[f32], from: usize, to: usize) -> bool {
        x[from * 2..to * 2].iter().any(|v| v.abs() > 0.01)
    }

    #[test]
    fn a_loop_is_exactly_its_bars_long() {
        let c = clip(vec![note(60, 0.0, 1.0, 0)], 4.0);
        let out = render(&c, Drums::None, &[], &setup(true), RATE);
        // Four beats at 120 BPM.
        assert_eq!(out.len(), 2 * 96_000);
        // The note rings out past the end when it isn't looping, and stops at the end of its tail.
        let once = render(&clip(vec![note(60, 3.5, 0.5, 0)], 4.0), Drums::None, &[], &setup(false), RATE);
        assert!(once.len() > 2 * 96_000 && once.len() <= 2 * (96_000 + 96_000));
    }

    #[test]
    fn what_rings_past_a_loop_comes_back_at_its_start() {
        let c = clip(vec![note(60, 3.75, 0.25, 0)], 4.0);
        let looped = render(&c, Drums::None, &[], &setup(true), RATE);
        let once = render(&c, Drums::None, &[], &setup(false), RATE);
        assert!(loud(&looped, 0, 200), "the release wraps round");
        assert!(!loud(&once, 0, 200));
    }

    #[test]
    fn drums_play_their_one_shots_on_the_beat_and_silent_ones_are_skipped() {
        let kick: Vec<f32> = (0..4_800).flat_map(|i| [0.8 * (1.0 - i as f32 / 4_800.0); 2]).collect();
        let c = clip(vec![note(36, 1.0, 0.1, 9), note(38, 2.0, 0.1, 9)], 4.0);
        let out = render(&c, Drums::Channel10, &[(DrumRole::Kick, &kick)], &setup(true), RATE);
        assert!(!loud(&out, 0, 24_000), "nothing before the first beat");
        assert!(loud(&out, 24_000, 24_010), "the kick lands on beat 2");
        // No snare in the kit: beat 3 stays silent.
        assert!(!loud(&out, 48_000 + 4_800, 72_000));
    }

    #[test]
    fn a_closed_hat_cuts_the_open_one() {
        let hat: Vec<f32> = vec![0.5; 2 * 48_000];
        let c = clip(vec![note(46, 0.0, 0.1, 9), note(42, 1.0, 0.1, 9)], 4.0);
        let kit: [(DrumRole, &[f32]); 1] = [(DrumRole::OpenHat, &hat)];
        let out = render(&c, Drums::Channel10, &kit, &setup(true), RATE);
        assert!(loud(&out, 20_000, 23_000));
        assert!(!loud(&out, 24_000, 40_000), "choked at the closed hat");
    }

    #[test]
    fn stays_under_full_scale() {
        let notes = (0..12).map(|k| note(48 + k, 0.0, 4.0, 0)).collect();
        let out = render(&clip(notes, 4.0), Drums::None, &[], &setup(true), RATE);
        let peak = out.iter().fold(0f32, |m, v| m.max(v.abs()));
        assert!(peak <= CEILING + 1e-6 && peak > 0.3, "{peak}");
    }
}
