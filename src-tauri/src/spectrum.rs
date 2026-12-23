//! The spectrum of a stretch of a sample, for the Slicer's step display: how loud each band is over time.
//! It's a picture rather than a measurement. Each column is as tall as the waveform there, and its bands
//! are set against the loudest of them, so quiet highs still show.

use crate::features::{forward, hann};
use crate::render::Detail;

/// The bands run evenly by ear between these, in Hz.
const LOWEST: f64 = 55.0;
const HIGHEST: f64 = 13_000.0;
/// Samples in each window at 44.1 kHz, about 23 ms: short enough to see a hit, long enough to tell lows apart.
const WINDOW: usize = 1024;
/// Most columns and bands anyone needs; a display has a few hundred by a few dozen.
const MAX_COLUMNS: usize = 4096;
const MAX_BANDS: usize = 128;

/// `bands` rows from low to high, each of `columns` bytes, over `spans`: parts of the file in seconds, end to end.
pub fn picture(detail: &Detail, spans: &[(f64, f64)], columns: usize, bands: usize) -> Vec<u8> {
    let (columns, bands) = (columns.clamp(1, MAX_COLUMNS), bands.clamp(1, MAX_BANDS));
    let mut out = vec![0u8; columns * bands];
    let spans: Vec<(f64, f64)> = spans.iter().copied().filter(|(a, b)| a.is_finite() && b.is_finite() && *a >= 0.0 && b > a).collect();
    let length: f64 = spans.iter().map(|(a, b)| b - a).sum();
    let frames = detail.samples.len() / detail.channels.max(1);
    if frames == 0 || length <= 0.0 {
        return out;
    }

    // The same stretch of time at any sample rate.
    let n = WINDOW * (detail.rate as usize / 44_100).max(1).next_power_of_two();
    let fft = forward(n);
    let window = hann(n);
    let (mut input, mut bins) = (fft.make_input_vec(), fft.make_output_vec());
    let edge = |b: usize| LOWEST * (HIGHEST / LOWEST).powf(b as f64 / bands as f64) * n as f64 / detail.rate as f64;
    let ranges: Vec<(usize, usize)> = (0..bands)
        .map(|b| {
            let first = (edge(b).floor() as usize).clamp(1, n / 2);
            (first, (edge(b + 1).ceil() as usize).clamp(first + 1, n / 2 + 1))
        })
        .collect();
    let mono = |frame: isize| match usize::try_from(frame) {
        Ok(f) if f < frames => detail.samples[f * detail.channels..][..detail.channels].iter().sum::<f32>() / detail.channels as f32,
        _ => 0.0,
    };

    let each = length / columns as f64;
    let mut levels = vec![0f32; bands];
    for column in 0..columns {
        let mut into = (column as f64 + 0.5) * each;
        let mut span = spans[0];
        for &s in &spans {
            span = s;
            if into < s.1 - s.0 {
                break;
            }
            into -= s.1 - s.0;
        }
        let at = (span.0 + into).min(span.1);
        let first = (at * detail.rate as f64).round() as isize - n as isize / 2;
        for (i, (x, w)) in input.iter_mut().zip(&window).enumerate() {
            *x = mono(first + i as isize) * w;
        }
        if fft.process(&mut input, &mut bins).is_err() {
            return out;
        }
        for (b, (level, &(lo, hi))) in levels.iter_mut().zip(&ranges).enumerate() {
            let loudest = bins[lo..hi].iter().fold(0f32, |m, c| m.max(c.norm()));
            // Highs carry less energy, so they're brought forward a little.
            *level = loudest.powf(0.6) * (1.0 + b as f32 * 0.05);
        }
        let top = levels.iter().fold(1e-6f32, |m, &l| m.max(l));
        let tall = detail.peaks((at - each / 2.0).max(span.0), (at + each / 2.0).min(span.1), 1).iter().map(|c| c[0]).max().unwrap_or(0);
        let tall = (tall as f32 / 255.0).powf(0.85);
        for (b, level) in levels.iter().enumerate() {
            out[b * columns + column] = (255.0 * (level / top * tall).min(1.0)).round() as u8;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::TAU;

    /// Two seconds: a low tone, then a quieter high one.
    fn detail(rate: u32, channels: usize) -> Detail {
        let tone = |f: f32, t: f32| (t * f * TAU).sin();
        let samples = (0..rate as usize * 2)
            .flat_map(|i| {
                let t = i as f32 / rate as f32;
                vec![if t < 1.0 { 0.8 * tone(110.0, t) } else { 0.4 * tone(6000.0, t) }; channels]
            })
            .collect();
        Detail { samples, channels, rate, peak: 0.8 }
    }

    fn loudest_band(p: &[u8], columns: usize, column: usize) -> usize {
        let bands = p.len() / columns;
        (0..bands).max_by_key(|b| p[b * columns + column]).unwrap()
    }

    #[test]
    fn low_sounds_are_low_and_high_ones_high_at_any_rate() {
        for (rate, channels) in [(44_100, 1), (48_000, 2), (96_000, 2)] {
            let p = picture(&detail(rate, channels), &[(0.0, 2.0)], 100, 22);
            assert_eq!(p.len(), 2200);
            // 110 Hz is one octave into the 7.9 the bands cover, and 6 kHz is 6.8. A window this short is vague about lows.
            assert!((2..=5).contains(&loudest_band(&p, 100, 20)), "{rate}: {}", loudest_band(&p, 100, 20));
            assert!((18..=19).contains(&loudest_band(&p, 100, 80)), "{rate}: {}", loudest_band(&p, 100, 80));
            let top = |column: usize| (0..22).map(|b| p[b * 100 + column]).max().unwrap();
            assert!(top(20) > 245, "as tall as the waveform: {}", top(20));
            assert!((135..=150).contains(&top(80)), "half as loud: {}", top(80));
        }
    }

    #[test]
    fn follows_the_parts_that_are_left() {
        let d = detail(44_100, 1);
        // The high tone, then the low one, as when the parts are given in that order.
        let p = picture(&d, &[(1.2, 1.6), (0.2, 0.6)], 80, 22);
        assert!(loudest_band(&p, 80, 10) > 15 && loudest_band(&p, 80, 70) < 5);
    }

    #[test]
    fn nothing_to_draw_is_blank() {
        let d = detail(44_100, 1);
        for spans in [&[][..], &[(1.0, 1.0)], &[(5.0, 6.0)], &[(f64::NAN, 1.0)], &[(-3.0, -1.0)]] {
            assert!(picture(&d, spans, 10, 4).iter().all(|&v| v == 0), "{spans:?}");
        }
        assert_eq!(picture(&Detail { samples: vec![], channels: 1, rate: 44_100, peak: 0.0 }, &[(0.0, 1.0)], 10, 4), vec![0; 40]);
        // Never more than a display could use.
        assert_eq!(picture(&d, &[(0.0, 0.01)], usize::MAX, usize::MAX).len(), MAX_COLUMNS * MAX_BANDS);
    }
}
