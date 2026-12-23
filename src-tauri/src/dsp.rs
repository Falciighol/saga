//! Sample processing shared by preview and render, so what you hear is what you drag:
//! shaping (loop region, cuts, reverse, fades, gain), repitching and time-stretching.
//! All buffers are stereo, interleaved.

use rubato::{FftFixedIn, Resampler, SincFixedIn, SincInterpolationParameters, SincInterpolationType, WindowFunction};
use serde::{Deserialize, Serialize};
use signalsmith_stretch::Stretch;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// Change tempo and pitch independently.
    #[default]
    Stretch,
    /// Tape-style: speed and pitch move together.
    Repitch,
}

/// A part of a sample taken out, or muted in place. Seconds of the original file.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cut {
    pub start: f64,
    pub end: f64,
    /// Keep its length and play silence, instead of joining up what's around it.
    pub silence: bool,
}

/// How a sample should sound. Computed by the frontend from the project tempo/key and the
/// sample's edits; the backend only applies it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProcessParams {
    /// Source seconds per output second (1.25 = 25% faster).
    pub rate: f64,
    /// Pitch shift in stretch mode.
    pub semitones: f64,
    pub mode: Mode,
    /// Keep vocal formants in place when shifting pitch.
    pub formants: bool,
    pub reverse: bool,
    /// Loop region in seconds of the original file.
    pub region_start: Option<f64>,
    pub region_end: Option<f64>,
    /// Parts taken out or muted, in any order. Left out of the JSON when there are none, so renders
    /// made before cuts existed keep their identity (`render::render_key`).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub cuts: Vec<Cut>,
    pub fade_in: f64,
    pub fade_out: f64,
    pub gain_db: f64,
    /// Scale so the loudest peak sits at -1 dBFS.
    pub normalize: bool,
    /// Loop-point crossfade in seconds, applied when a partial region is set.
    pub crossfade: f64,
    /// Seconds of the original per beat, for the metronome click.
    pub beat: Option<f64>,
}

impl Default for ProcessParams {
    fn default() -> Self {
        ProcessParams {
            rate: 1.0,
            semitones: 0.0,
            mode: Mode::Stretch,
            formants: false,
            reverse: false,
            region_start: None,
            region_end: None,
            cuts: Vec::new(),
            fade_in: 0.0,
            fade_out: 0.0,
            gain_db: 0.0,
            normalize: false,
            crossfade: 0.01,
            beat: None,
        }
    }
}

pub const MIN_RATE: f64 = 0.25;
pub const MAX_RATE: f64 = 4.0;

impl ProcessParams {
    pub fn rate(&self) -> f64 {
        if self.rate.is_finite() { self.rate.clamp(MIN_RATE, MAX_RATE) } else { 1.0 }
    }

    pub fn needs_stretch(&self) -> bool {
        self.mode == Mode::Stretch && ((self.rate() - 1.0).abs() > 1e-4 || self.semitones.abs() > 1e-3)
    }

    pub fn needs_repitch(&self) -> bool {
        self.mode == Mode::Repitch && (self.rate() - 1.0).abs() > 1e-4
    }

    /// True when both describe the same shaped audio (region, cuts, direction, fades, gain).
    pub fn same_shape(&self, o: &ProcessParams) -> bool {
        self.reverse == o.reverse
            && self.region_start == o.region_start
            && self.region_end == o.region_end
            && self.cuts == o.cuts
            && self.fade_in == o.fade_in
            && self.fade_out == o.fade_out
            && self.gain_db == o.gain_db
            && self.normalize == o.normalize
            && self.crossfade == o.crossfade
    }

    /// True when these parameters leave the file exactly as it is.
    pub fn is_identity(&self) -> bool {
        !self.needs_stretch() && !self.needs_repitch() && self.same_shape(&ProcessParams { crossfade: self.crossfade, ..Default::default() })
    }
}

/// A region of a sample after cuts/reverse/fades/gain, ready to play or process.
#[derive(Debug, Clone)]
pub struct Shaped {
    pub data: Vec<f32>,
    pub frames: usize,
    pub rate: u32,
    /// Region bounds in frames of the original.
    pub start: usize,
    pub end: usize,
    /// The parts of the original that are left, in order, in frames. One part, the region, without cuts.
    pub kept: Vec<(usize, usize)>,
    pub reverse: bool,
}

impl Shaped {
    /// Seconds in the original file for a frame position in this shaped buffer.
    pub fn original_time(&self, q: f64) -> f64 {
        let mut left = if self.reverse { self.frames as f64 - q } else { q };
        let mut f = self.end as f64;
        for (i, &(a, b)) in self.kept.iter().enumerate() {
            let len = (b - a) as f64;
            // On a join, playing forwards is already in the next part; reversed, it's about to play this one.
            if left < len || i + 1 == self.kept.len() || (self.reverse && left == len) {
                f = a as f64 + left;
                break;
            }
            left -= len;
        }
        f / self.rate as f64
    }

    /// Shaped-buffer frame for a time in the original file. A time inside a part that was cut out
    /// lands on the join.
    pub fn frame_for(&self, seconds: f64) -> f64 {
        let f = seconds * self.rate as f64;
        let before: f64 = self.kept.iter().map(|&(a, b)| (f - a as f64).clamp(0.0, (b - a) as f64)).sum();
        let q = if self.reverse { self.frames as f64 - before } else { before };
        q.clamp(0.0, self.frames.saturating_sub(1) as f64)
    }

    /// Copies `n` frames starting at `from` into `out`, wrapping when looping and padding with
    /// silence past the end otherwise. Returns the position after the read.
    pub fn read(&self, from: usize, n: usize, looping: bool, out: &mut [f32]) -> usize {
        let mut pos = from;
        for i in 0..n {
            if pos >= self.frames {
                if looping && self.frames > 0 {
                    pos %= self.frames;
                } else {
                    out[i * 2] = 0.0;
                    out[i * 2 + 1] = 0.0;
                    pos += 1;
                    continue;
                }
            }
            out[i * 2] = self.data[pos * 2];
            out[i * 2 + 1] = self.data[pos * 2 + 1];
            pos += 1;
        }
        pos
    }
}

/// Fades around a cut, so a join or the edge of a silence never clicks. They sit in the audio that's
/// left: nothing of what was cut is heard. The fade in is shorter, to keep the attack of a hit.
pub const CUT_FADE_OUT: f64 = 0.005;
pub const CUT_FADE_IN: f64 = 0.002;

/// Sorted, non-overlapping frame ranges of the cuts `which` picks, inside `start..end`.
fn cut_ranges(cuts: &[Cut], start: usize, end: usize, to_frame: impl Fn(f64) -> usize, which: impl Fn(&Cut) -> bool) -> Vec<(usize, usize)> {
    let mut v: Vec<(usize, usize)> = cuts
        .iter()
        .filter(|c| c.start.is_finite() && c.end.is_finite() && which(c))
        .map(|c| (to_frame(c.start).clamp(start, end), to_frame(c.end).clamp(start, end)))
        .filter(|(a, b)| b > a)
        .collect();
    v.sort_unstable();
    let mut out: Vec<(usize, usize)> = Vec::with_capacity(v.len());
    for (a, b) in v {
        match out.last_mut() {
            Some(last) if a <= last.1 => last.1 = last.1.max(b),
            _ => out.push((a, b)),
        }
    }
    out
}

/// What's left of `start..end` without `gone`. A region that lies entirely in what was cut out plays
/// as it was, so you can hear what you took away. Mirrors `keptRanges` in src/lib/cuts.ts.
fn kept_ranges(gone: &[(usize, usize)], start: usize, end: usize) -> Vec<(usize, usize)> {
    let mut kept = Vec::with_capacity(gone.len() + 1);
    let mut from = start;
    for &(a, b) in gone {
        if a > from {
            kept.push((from, a));
        }
        from = b;
    }
    if from < end {
        kept.push((from, end));
    }
    if kept.is_empty() {
        kept.push((start, end));
    }
    kept
}

/// Fades `n` frames of a stereo buffer: in from frame `at` when `rising`, or out up to it.
fn fade_edge(data: &mut [f32], at: usize, n: usize, rising: bool) {
    for i in 0..n {
        let g = i as f32 / n as f32;
        let k = if rising { at + i } else { at - 1 - i };
        data[k * 2] *= g;
        data[k * 2 + 1] *= g;
    }
}

/// Applies region, cuts, loop crossfade, reverse, gain/normalize and fades.
pub fn shape(src: &[f32], rate: u32, p: &ProcessParams) -> Shaped {
    let total = src.len() / 2;
    let to_frame = |s: f64| ((s.max(0.0) * rate as f64).round() as usize).min(total);
    let region_start = p.region_start.map(to_frame).unwrap_or(0).min(total.saturating_sub(1));
    let region_end = p.region_end.map(to_frame).unwrap_or(total).clamp(region_start + 1, total.max(region_start + 1)).min(total);
    let kept = kept_ranges(&cut_ranges(&p.cuts, region_start, region_end, to_frame, |c| !c.silence), region_start, region_end);
    let (start, end) = (kept[0].0, kept[kept.len() - 1].1);
    let mut data = if p.cuts.is_empty() {
        src[start * 2..end * 2].to_vec()
    } else {
        cut_audio(&src[region_start * 2..region_end * 2], rate, p, region_start, &kept, to_frame)
    };
    let len = data.len() / 2;
    // The loop crossfade borrows audio from just outside the region, but never any that was cut.
    let untouched = |a: usize, b: usize| !p.cuts.iter().any(|c| to_frame(c.start) < b && to_frame(c.end) > a);

    // Blend the loop point with the audio just outside the region so the wrap is seamless.
    let partial = start > 0 || end < total;
    let x = ((p.crossfade.max(0.0) * rate as f64) as usize).min(len / 2);
    if partial && x > 1 {
        if start >= x && untouched(start - x, start) {
            for i in 0..x {
                let w = (i + 1) as f32 / x as f32;
                let (g_out, g_in) = ((w * std::f32::consts::FRAC_PI_2).cos(), (w * std::f32::consts::FRAC_PI_2).sin());
                for c in 0..2 {
                    let tail = (len - x + i) * 2 + c;
                    let pre = (start - x + i) * 2 + c;
                    data[tail] = data[tail] * g_out + src[pre] * g_in;
                }
            }
        } else if total - end >= x && untouched(end, end + x) {
            for i in 0..x {
                let w = i as f32 / x as f32;
                let (g_in, g_out) = ((w * std::f32::consts::FRAC_PI_2).sin(), (w * std::f32::consts::FRAC_PI_2).cos());
                for c in 0..2 {
                    let head = i * 2 + c;
                    let post = (end + i) * 2 + c;
                    data[head] = data[head] * g_in + src[post] * g_out;
                }
            }
        }
    }

    if p.reverse {
        for i in 0..len / 2 {
            let j = len - 1 - i;
            data.swap(i * 2, j * 2);
            data.swap(i * 2 + 1, j * 2 + 1);
        }
    }

    let mut gain = 10f32.powf(p.gain_db as f32 / 20.0);
    if p.normalize {
        let peak = data.iter().fold(0f32, |a, &s| a.max(s.abs()));
        if peak > 1e-6 {
            gain *= 10f32.powf(-1.0 / 20.0) / peak;
        }
    }
    if (gain - 1.0).abs() > 1e-6 {
        data.iter_mut().for_each(|s| *s *= gain);
    }

    let fi = ((p.fade_in.max(0.0) * rate as f64) as usize).min(len);
    for i in 0..fi {
        let g = i as f32 / fi as f32;
        data[i * 2] *= g;
        data[i * 2 + 1] *= g;
    }
    let fo = ((p.fade_out.max(0.0) * rate as f64) as usize).min(len);
    for i in 0..fo {
        let g = i as f32 / fo as f32;
        let k = len - 1 - i;
        data[k * 2] *= g;
        data[k * 2 + 1] *= g;
    }

    Shaped { data, frames: len, rate, start: region_start, end: region_end, kept, reverse: p.reverse }
}

/// The region's audio with silences muted, short fades around every cut, and the `kept` parts joined up.
fn cut_audio(region: &[f32], rate: u32, p: &ProcessParams, offset: usize, kept: &[(usize, usize)], to_frame: impl Fn(f64) -> usize) -> Vec<f32> {
    let end = offset + region.len() / 2;
    let mut audio = region.to_vec();
    let muted = cut_ranges(&p.cuts, offset, end, &to_frame, |c| c.silence);
    for &(a, b) in &muted {
        audio[(a - offset) * 2..(b - offset) * 2].fill(0.0);
    }
    let (fade_in, fade_out) = ((CUT_FADE_IN * rate as f64) as usize, (CUT_FADE_OUT * rate as f64) as usize);
    for &(from, to) in kept {
        // What sounds between two edges: the kept part, split by the silences in it.
        for (a, b) in kept_ranges(&muted.iter().map(|&(a, b)| (a.clamp(from, to), b.clamp(from, to))).filter(|(a, b)| b > a).collect::<Vec<_>>(), from, to) {
            if a > offset {
                fade_edge(&mut audio, a - offset, fade_in.min(b - a), true);
            }
            if b < end {
                fade_edge(&mut audio, b - offset, fade_out.min(b - a), false);
            }
        }
    }
    let mut out = Vec::with_capacity(kept.iter().map(|(a, b)| (b - a) * 2).sum());
    for &(a, b) in kept {
        out.extend_from_slice(&audio[(a - offset) * 2..(b - offset) * 2]);
    }
    out
}

/// A stretcher configured for these parameters.
pub fn make_stretcher(rate: u32, p: &ProcessParams) -> Stretch {
    let mut st = Stretch::preset_default(2, rate);
    st.set_transpose_factor_semitones(p.semitones as f32, None);
    if p.formants {
        st.set_formant_factor(1.0, true);
    }
    st
}

/// Renders the whole shaped buffer through the tempo/pitch stage.
pub fn process_offline(shaped: &Shaped, p: &ProcessParams) -> Result<Vec<f32>, String> {
    if p.needs_stretch() {
        Ok(stretch_offline(shaped, p))
    } else if p.needs_repitch() {
        let (l, r) = split(&shaped.data);
        let (l, r) = resample_ratio(&l, &r, 1.0 / p.rate())?;
        Ok(join(&l, &r))
    } else {
        Ok(shaped.data.clone())
    }
}

fn stretch_offline(shaped: &Shaped, p: &ProcessParams) -> Vec<f32> {
    let rate = p.rate();
    let out_frames = ((shaped.frames as f64) / rate).round().max(1.0) as usize;
    let mut st = make_stretcher(shaped.rate, p);
    let min_out = 2 * st.output_latency() + 16;
    if out_frames >= min_out {
        let mut out = vec![0f32; out_frames * 2];
        if st.exact(&shaped.data, &mut out) {
            return out;
        }
    }
    // Too short for an exact render: pad with silence, render, then trim.
    let in_frames = (((min_out as f64) * rate).ceil() as usize).max(shaped.frames);
    let mut input = shaped.data.clone();
    input.resize(in_frames * 2, 0.0);
    let padded_out = ((in_frames as f64) / rate).round() as usize;
    let mut out = vec![0f32; padded_out * 2];
    st.reset();
    st.exact(&input, &mut out);
    out.truncate(out_frames * 2);
    out
}

pub fn split(data: &[f32]) -> (Vec<f32>, Vec<f32>) {
    let n = data.len() / 2;
    let mut l = Vec::with_capacity(n);
    let mut r = Vec::with_capacity(n);
    for f in data.chunks_exact(2) {
        l.push(f[0]);
        r.push(f[1]);
    }
    (l, r)
}

pub fn join(l: &[f32], r: &[f32]) -> Vec<f32> {
    let n = l.len().min(r.len());
    let mut out = Vec::with_capacity(n * 2);
    for i in 0..n {
        out.push(l[i]);
        out.push(r[i]);
    }
    out
}

fn run_resampler<R: Resampler<f32>>(mut rs: R, left: &[f32], right: &[f32], expected: usize) -> Result<(Vec<f32>, Vec<f32>), String> {
    let delay = rs.output_delay();
    let mut out_l = Vec::with_capacity(expected + delay + 4096);
    let mut out_r = Vec::with_capacity(expected + delay + 4096);
    let mut pos = 0;
    loop {
        let need = rs.input_frames_next();
        if pos + need > left.len() {
            break;
        }
        let out = rs.process(&[&left[pos..pos + need], &right[pos..pos + need]], None).map_err(|e| e.to_string())?;
        out_l.extend_from_slice(&out[0]);
        out_r.extend_from_slice(&out[1]);
        pos += need;
    }
    if pos < left.len() {
        let out = rs.process_partial(Some(&[&left[pos..], &right[pos..]]), None).map_err(|e| e.to_string())?;
        out_l.extend_from_slice(&out[0]);
        out_r.extend_from_slice(&out[1]);
    }
    while out_l.len() < expected + delay {
        let out = rs.process_partial::<&[f32]>(None, None).map_err(|e| e.to_string())?;
        if out[0].is_empty() {
            break;
        }
        out_l.extend_from_slice(&out[0]);
        out_r.extend_from_slice(&out[1]);
    }
    let end_l = (delay + expected).min(out_l.len());
    let end_r = (delay + expected).min(out_r.len());
    Ok((out_l[delay.min(end_l)..end_l].to_vec(), out_r[delay.min(end_r)..end_r].to_vec()))
}

/// Sample-rate conversion between two fixed rates.
pub fn resample_rates(left: &[f32], right: &[f32], in_rate: u32, out_rate: u32) -> Result<(Vec<f32>, Vec<f32>), String> {
    let rs = FftFixedIn::<f32>::new(in_rate as usize, out_rate as usize, 1024, 2, 2).map_err(|e| e.to_string())?;
    let expected = (left.len() as f64 * out_rate as f64 / in_rate as f64).round() as usize;
    run_resampler(rs, left, right, expected)
}

/// Stretches the signal by `ratio` in length (and pitch, inversely), e.g. for repitching.
pub fn resample_ratio(left: &[f32], right: &[f32], ratio: f64) -> Result<(Vec<f32>, Vec<f32>), String> {
    let params = SincInterpolationParameters {
        sinc_len: 128,
        f_cutoff: 0.95,
        interpolation: SincInterpolationType::Cubic,
        oversampling_factor: 128,
        window: WindowFunction::BlackmanHarris2,
    };
    let rs = SincFixedIn::<f32>::new(ratio, 1.0, params, 1024, 2).map_err(|e| e.to_string())?;
    let expected = (left.len() as f64 * ratio).round() as usize;
    run_resampler(rs, left, right, expected)
}

/// Cubic (Hermite) interpolation of one channel at a fractional frame.
#[inline]
pub fn hermite(data: &[f32], frames: usize, pos: f64, channel: usize, looping: bool) -> f32 {
    let i = pos.floor() as isize;
    let t = (pos - i as f64) as f32;
    let at = |k: isize| -> f32 {
        let idx = if looping && frames > 0 {
            k.rem_euclid(frames as isize) as usize
        } else if k < 0 || k as usize >= frames {
            return 0.0;
        } else {
            k as usize
        };
        data[idx * 2 + channel]
    };
    let (y0, y1, y2, y3) = (at(i - 1), at(i), at(i + 1), at(i + 2));
    let c1 = 0.5 * (y2 - y0);
    let c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    let c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
    ((c3 * t + c2) * t + c1) * t + y1
}

/// Full scale in a 24-bit file.
pub const WAV_SCALE: f32 = 8_388_607.0;

/// Writes stereo audio as a 24-bit WAV (mono if `mono`).
pub fn write_wav(path: &std::path::Path, data: &[f32], rate: u32, mono: bool) -> Result<(), String> {
    let spec = hound::WavSpec { channels: if mono { 1 } else { 2 }, sample_rate: rate, bits_per_sample: 24, sample_format: hound::SampleFormat::Int };
    let tmp = path.with_extension("wav.part");
    let mut w = hound::WavWriter::create(&tmp, spec).map_err(|e| e.to_string())?;
    for f in data.chunks_exact(2) {
        if mono {
            w.write_sample((((f[0] + f[1]) * 0.5).clamp(-1.0, 1.0) * WAV_SCALE) as i32).map_err(|e| e.to_string())?;
        } else {
            w.write_sample((f[0].clamp(-1.0, 1.0) * WAV_SCALE) as i32).map_err(|e| e.to_string())?;
            w.write_sample((f[1].clamp(-1.0, 1.0) * WAV_SCALE) as i32).map_err(|e| e.to_string())?;
        }
    }
    w.finalize().map_err(|e| e.to_string())?;
    // Rename into place so a half-written file is never dragged or indexed.
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(freq: f32, rate: u32, seconds: f32) -> Vec<f32> {
        let n = (rate as f32 * seconds) as usize;
        let mut v = Vec::with_capacity(n * 2);
        for i in 0..n {
            let s = (i as f32 / rate as f32 * freq * std::f32::consts::TAU).sin() * 0.5;
            v.push(s);
            v.push(s);
        }
        v
    }

    /// Frequency from zero crossings over the middle half of a stereo buffer.
    fn pitch(data: &[f32], rate: u32) -> f32 {
        let (l, _) = split(data);
        let mid = &l[l.len() / 4..l.len() * 3 / 4];
        let crossings = mid.windows(2).filter(|w| w[0] <= 0.0 && w[1] > 0.0).count();
        crossings as f32 / (mid.len() as f32 / rate as f32)
    }

    #[test]
    fn shaping_region_reverse_and_fades() {
        let ramp: Vec<f32> = (0..1000).flat_map(|i| [i as f32 / 1000.0, i as f32 / 1000.0]).collect();
        let p = ProcessParams { region_start: Some(0.1), region_end: Some(0.5), reverse: true, crossfade: 0.0, ..Default::default() };
        let s = shape(&ramp, 1000, &p);
        assert_eq!((s.start, s.end, s.frames), (100, 500, 400));
        assert!((s.data[0] - 0.499).abs() < 1e-6, "reversed: starts at the region end");
        assert!((s.original_time(0.0) - 0.5).abs() < 1e-9);
        assert!((s.frame_for(0.3) - 200.0).abs() < 1e-9);

        let p = ProcessParams { fade_in: 0.1, fade_out: 0.1, ..Default::default() };
        let s = shape(&vec![1.0; 2000], 1000, &p);
        assert_eq!(s.data[0], 0.0);
        assert!(s.data[1998] < 0.02);
        assert_eq!(s.data[1000], 1.0);

        let p = ProcessParams { normalize: true, ..Default::default() };
        let s = shape(&vec![0.25; 200], 1000, &p);
        assert!((s.data[0] - 0.891).abs() < 0.001, "{}", s.data[0]);
    }

    #[test]
    fn loop_crossfade_makes_the_wrap_continuous() {
        let src = sine(100.0, 1000, 2.0);
        // A region whose end doesn't line up with a zero crossing.
        let p = ProcessParams { region_start: Some(0.5), region_end: Some(1.2371), crossfade: 0.05, ..Default::default() };
        let s = shape(&src, 1000, &p);
        let last = s.data[(s.frames - 1) * 2];
        let first = s.data[0];
        // Without the crossfade the jump would be up to 1.0 (a full swing); now it's one sample step.
        assert!((last - first).abs() < 0.35, "{last} -> {first}");
    }

    fn cut(start: f64, end: f64, silence: bool) -> Cut {
        Cut { start, end, silence }
    }

    #[test]
    fn cutting_out_joins_what_is_left_without_a_click() {
        let src = vec![0.5f32; 2000];
        let p = ProcessParams { cuts: vec![cut(0.6, 0.7, false), cut(0.2, 0.4, false)], ..Default::default() };
        let s = shape(&src, 1000, &p);
        assert_eq!((s.frames, s.kept.clone()), (700, vec![(0, 200), (400, 600), (700, 1000)]));
        // Quiet at both joins, untouched away from them and at the file's own ends.
        for join in [200, 400] {
            assert!(s.data[(join - 1) * 2].abs() < 0.01 && s.data[join * 2].abs() < 0.01, "join at {join}");
        }
        assert_eq!((s.data[0], s.data[600], s.data[1398]), (0.5, 0.5, 0.5));
        // Positions skip what's gone, and a time inside a cut lands on the join.
        assert!((s.original_time(200.0) - 0.4).abs() < 1e-9);
        assert!((s.original_time(650.0) - 0.95).abs() < 1e-9);
        assert_eq!((s.frame_for(0.3), s.frame_for(0.5), s.frame_for(0.95)), (200.0, 300.0, 650.0));

        let r = shape(&src, 1000, &ProcessParams { reverse: true, ..p });
        assert!((r.original_time(0.0) - 1.0).abs() < 1e-9);
        assert!((r.original_time(300.0) - 0.6).abs() < 1e-9, "after the first cut, playing backwards");
        assert_eq!((r.frame_for(0.95), r.frame_for(0.65)), (50.0, 300.0));
    }

    #[test]
    fn silencing_keeps_the_length() {
        let p = ProcessParams { cuts: vec![cut(0.2, 0.4, true)], ..Default::default() };
        let s = shape(&vec![0.5; 2000], 1000, &p);
        assert_eq!((s.frames, s.kept.clone()), (1000, vec![(0, 1000)]));
        assert!(s.data[400..800].iter().all(|&v| v == 0.0));
        assert!(s.data[398].abs() < 0.01 && s.data[800].abs() < 0.01, "fades meet the silence");
        assert_eq!((s.data[380], s.data[820]), (0.5, 0.5));
        assert!((s.original_time(300.0) - 0.3).abs() < 1e-9);
    }

    #[test]
    fn the_loop_crossfade_never_brings_back_what_was_cut() {
        // A loud noise before the sound, cut out: none of it may reach the loop point.
        let mut src = vec![1.0f32; 400];
        src.extend(vec![0.1f32; 1600]);
        for silence in [false, true] {
            let p = ProcessParams { region_start: Some(0.2), region_end: Some(0.9), cuts: vec![cut(0.0, 0.2, silence)], crossfade: 0.05, ..Default::default() };
            let s = shape(&src, 1000, &p);
            assert!(s.data.iter().all(|v| v.abs() <= 0.15), "silence: {silence}");
        }
    }

    #[test]
    fn a_region_inside_a_cut_plays_what_was_there() {
        let p = ProcessParams { region_start: Some(0.3), region_end: Some(0.4), cuts: vec![cut(0.2, 0.5, false)], crossfade: 0.0, ..Default::default() };
        let s = shape(&vec![0.5; 2000], 1000, &p);
        assert_eq!((s.frames, s.kept.clone(), s.data[100]), (100, vec![(300, 400)], 0.5));
        // Cuts that make no sense change nothing.
        let p = ProcessParams { cuts: vec![cut(0.4, 0.2, false), cut(f64::NAN, 0.5, true), cut(5.0, 9.0, false)], ..Default::default() };
        let s = shape(&vec![0.5; 2000], 1000, &p);
        assert!(s.frames == 1000 && s.data.iter().all(|&v| v == 0.5));
    }

    #[test]
    fn renders_without_cuts_keep_their_identity() {
        let json = serde_json::to_string(&ProcessParams::default()).unwrap();
        assert!(!json.contains("cuts"), "{json}");
        let p: ProcessParams = serde_json::from_str(r#"{"cuts":[{"start":0.1,"end":0.2,"silence":true}]}"#).unwrap();
        assert_eq!(p.cuts, vec![cut(0.1, 0.2, true)]);
        assert!(!p.is_identity());
    }

    #[test]
    fn stretch_changes_length_but_not_pitch() {
        let rate = 48000;
        let src = sine(440.0, rate, 2.0);
        let s = shape(&src, rate, &ProcessParams::default());
        let p = ProcessParams { rate: 1.25, ..Default::default() };
        let out = process_offline(&s, &p).unwrap();
        assert_eq!(out.len() / 2, (96000.0 / 1.25) as usize);
        assert!((pitch(&out, rate) - 440.0).abs() < 8.0, "{}", pitch(&out, rate));
    }

    #[test]
    fn transpose_shifts_pitch_but_not_length() {
        let rate = 48000;
        let s = shape(&sine(440.0, rate, 2.0), rate, &ProcessParams::default());
        let p = ProcessParams { semitones: 12.0, ..Default::default() };
        let out = process_offline(&s, &p).unwrap();
        assert_eq!(out.len() / 2, 96000);
        assert!((pitch(&out, rate) - 880.0).abs() < 15.0, "{}", pitch(&out, rate));
    }

    #[test]
    fn repitch_moves_speed_and_pitch_together() {
        let rate = 48000;
        let s = shape(&sine(440.0, rate, 1.0), rate, &ProcessParams::default());
        let p = ProcessParams { rate: 2.0, mode: Mode::Repitch, ..Default::default() };
        let out = process_offline(&s, &p).unwrap();
        assert!((out.len() as i64 / 2 - 24000).abs() <= 2, "{}", out.len() / 2);
        assert!((pitch(&out, rate) - 880.0).abs() < 10.0, "{}", pitch(&out, rate));
    }

    #[test]
    fn short_hits_can_still_be_pitched() {
        let rate = 44100;
        let s = shape(&sine(200.0, rate, 0.05), rate, &ProcessParams::default());
        let out = process_offline(&s, &ProcessParams { semitones: -5.0, ..Default::default() }).unwrap();
        assert_eq!(out.len() / 2, s.frames);
    }

    #[test]
    fn identity_is_detected() {
        assert!(ProcessParams::default().is_identity());
        assert!(!ProcessParams { reverse: true, ..Default::default() }.is_identity());
        assert!(!ProcessParams { rate: 1.1, ..Default::default() }.is_identity());
        assert!(ProcessParams { rate: 1.1, mode: Mode::Repitch, ..Default::default() }.needs_repitch());
    }

    #[test]
    fn hermite_interpolates_and_wraps() {
        let d: Vec<f32> = (0..8).flat_map(|i| [i as f32, i as f32]).collect();
        assert!((hermite(&d, 8, 2.5, 0, false) - 2.5).abs() < 1e-5);
        assert_eq!(hermite(&d, 8, 9.0, 0, true), 1.0);
    }
}
