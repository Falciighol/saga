//! Standard MIDI files. The Lab writes a progression as a one-track clip you can drag into a DAW.
//! The library reads MIDI files for their tempo, key, length and notes, and a MIDI file dragged out
//! transposed or at the project tempo is the original rewritten with those changes.

use crate::detect;
use crate::keys::{Key, Mode};
use crate::meta::{Kind, NameMeta, Resolved, Source};
use crate::sequence::SeqNote;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::path::Path;

/// Bumped when reading MIDI files learns something new, so MIDI files are read again. It's kept
/// apart from `analysis::VERSION` so that improving this never re-decodes a whole audio library.
/// 1: tempo, key, length, category and the list's piano roll.
pub const VERSION: i64 = 1;

pub const MIDI_EXTENSIONS: &[&str] = &["mid", "midi"];

pub fn is_midi_path(p: &Path) -> bool {
    p.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| MIDI_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}

/// Largest MIDI file read. Whole songs are well under a megabyte; this keeps a stray huge file
/// with the wrong extension from filling memory.
const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;
/// Most notes kept from one file.
const MAX_NOTES: usize = 100_000;

/// Ticks per beat.
pub const PPQ: u16 = 480;

/// A type-0 file: the track name, the tempo, 4/4, then the notes on channel 1. The track ends
/// exactly `beats` in, so the clip loops cleanly; notes are cut off there.
pub fn write_midi(notes: &[SeqNote], beats: f64, bpm: f64, name: &str) -> Vec<u8> {
    let tick = |b: f64| (b.max(0.0) * PPQ as f64).round() as u32;
    let end = tick(beats);
    // (tick, note-offs first so a repeated note isn't cut short, message)
    let mut events: Vec<(u32, u8, [u8; 3])> = Vec::with_capacity(notes.len() * 2);
    for n in notes {
        let on = tick(n.start);
        if on >= end {
            continue;
        }
        let off = tick(n.start + n.length).clamp(on + 1, end);
        let key = n.note.round().clamp(0.0, 127.0) as u8;
        let vel = (n.velocity * 127.0).round().clamp(1.0, 127.0) as u8;
        events.push((on, 1, [0x90, key, vel]));
        events.push((off, 0, [0x80, key, 0]));
    }
    events.sort_by_key(|e| (e.0, e.1));

    let mut track = Vec::new();
    let name = name.as_bytes();
    meta(&mut track, 0x03, &name[..name.len().min(127)]);
    let tempo = (60_000_000.0 / bpm.clamp(20.0, 400.0)).round() as u32;
    meta(&mut track, 0x51, &tempo.to_be_bytes()[1..]);
    meta(&mut track, 0x58, &[4, 2, 24, 8]);
    let mut last = 0;
    for (t, _, msg) in events {
        vlq(&mut track, t - last);
        track.extend_from_slice(&msg);
        last = t;
    }
    vlq(&mut track, end.saturating_sub(last));
    track.extend_from_slice(&[0xFF, 0x2F, 0x00]);

    let mut out = Vec::with_capacity(22 + track.len());
    out.extend_from_slice(b"MThd");
    out.extend_from_slice(&6u32.to_be_bytes());
    out.extend_from_slice(&0u16.to_be_bytes());
    out.extend_from_slice(&1u16.to_be_bytes());
    out.extend_from_slice(&PPQ.to_be_bytes());
    out.extend_from_slice(b"MTrk");
    out.extend_from_slice(&(track.len() as u32).to_be_bytes());
    out.extend_from_slice(&track);
    out
}

/// A meta event at delta time 0 (the lengths here are all under 128, so one byte).
fn meta(track: &mut Vec<u8>, kind: u8, data: &[u8]) {
    track.extend_from_slice(&[0x00, 0xFF, kind, data.len() as u8]);
    track.extend_from_slice(data);
}

/// MIDI's variable-length quantity: seven bits per byte, most significant first.
fn vlq(out: &mut Vec<u8>, mut v: u32) {
    let mut bytes = [0u8; 5];
    let mut i = 4;
    bytes[i] = (v & 0x7F) as u8;
    v >>= 7;
    while v > 0 {
        i -= 1;
        bytes[i] = (v & 0x7F) as u8 | 0x80;
        v >>= 7;
    }
    out.extend_from_slice(&bytes[i..]);
}

// ---- reading ----

/// One event of a track, in absolute ticks.
#[derive(Debug, Clone, PartialEq)]
enum Msg {
    /// A channel message: its status byte (running status spelled out) and data bytes. Program
    /// change and channel pressure have one data byte; the second is then unused.
    Channel(u8, u8, u8),
    Meta(u8, Vec<u8>),
    /// `F0` or `F7`, then the bytes after the length.
    Sysex(u8, Vec<u8>),
}

#[derive(Debug, Clone)]
struct Event {
    tick: u64,
    msg: Msg,
}

#[derive(Debug, Clone, Default)]
struct Track {
    events: Vec<Event>,
    /// Tick of the end-of-track event, or of the last event when it's missing.
    end: u64,
}

#[derive(Debug, Clone)]
struct Smf {
    format: u16,
    division: u16,
    tracks: Vec<Track>,
}

fn data_bytes(status: u8) -> usize {
    match status & 0xF0 {
        0xC0 | 0xD0 => 1,
        _ => 2,
    }
}

struct Reader<'a> {
    d: &'a [u8],
    i: usize,
}

impl Reader<'_> {
    fn byte(&mut self) -> Option<u8> {
        let b = *self.d.get(self.i)?;
        self.i += 1;
        Some(b)
    }

    /// A variable-length quantity of at most four bytes.
    fn vlq(&mut self) -> Option<u32> {
        let mut v = 0u32;
        for _ in 0..4 {
            let b = self.byte()?;
            v = (v << 7) | (b & 0x7F) as u32;
            if b & 0x80 == 0 {
                return Some(v);
            }
        }
        None
    }

    fn take(&mut self, n: usize) -> Option<&[u8]> {
        let out = self.d.get(self.i..self.i.checked_add(n)?)?;
        self.i += n;
        Some(out)
    }
}

/// Reads a track as far as it makes sense. A truncated or damaged track keeps what came before
/// the damage, which is how DAWs treat them too.
fn parse_track(body: &[u8]) -> Track {
    let mut r = Reader { d: body, i: 0 };
    let mut tick = 0u64;
    let mut running: Option<u8> = None;
    let mut events = Vec::new();
    while let Some(delta) = r.vlq() {
        tick += delta as u64;
        let Some(&first) = body.get(r.i) else { break };
        let msg = match first {
            0xFF => {
                r.i += 1;
                let (Some(kind), Some(len)) = (r.byte(), r.vlq()) else { break };
                let Some(data) = r.take(len as usize) else { break };
                if kind == 0x2F {
                    return Track { events, end: tick };
                }
                Msg::Meta(kind, data.to_vec())
            }
            0xF0 | 0xF7 => {
                r.i += 1;
                let Some(len) = r.vlq() else { break };
                let Some(data) = r.take(len as usize) else { break };
                Msg::Sysex(first, data.to_vec())
            }
            0x80..=0xEF => {
                r.i += 1;
                running = Some(first);
                let Some(m) = channel_message(&mut r, first) else { break };
                m
            }
            // Running status: the status byte is left out and the last one applies. (Meta and
            // sysex events are meant to cancel it; some writers rely on it anyway.)
            0x00..=0x7F => {
                let Some(status) = running else { break };
                let Some(m) = channel_message(&mut r, status) else { break };
                m
            }
            // System common and real-time messages don't belong in files.
            _ => break,
        };
        events.push(Event { tick, msg });
    }
    Track { events, end: tick }
}

fn channel_message(r: &mut Reader, status: u8) -> Option<Msg> {
    let d1 = r.byte()?;
    let d2 = if data_bytes(status) == 2 { r.byte()? } else { 0 };
    (d1 < 0x80 && d2 < 0x80).then_some(Msg::Channel(status, d1, d2))
}

fn parse(data: &[u8]) -> Result<Smf, String> {
    if data.len() < 14 || &data[..4] != b"MThd" {
        return Err("Not a MIDI file".into());
    }
    let header = u32::from_be_bytes([data[4], data[5], data[6], data[7]]) as usize;
    if header < 6 {
        return Err("Not a MIDI file".into());
    }
    let format = u16::from_be_bytes([data[8], data[9]]);
    let division = u16::from_be_bytes([data[12], data[13]]);
    let mut tracks = Vec::new();
    let mut i = 8 + header;
    // Every MTrk chunk, whatever the header says the count is; other chunks are skipped.
    while i + 8 <= data.len() && tracks.len() < 1024 {
        let len = u32::from_be_bytes([data[i + 4], data[i + 5], data[i + 6], data[i + 7]]) as usize;
        let body = &data[i + 8..(i + 8).saturating_add(len).min(data.len())];
        if &data[i..i + 4] == b"MTrk" {
            tracks.push(parse_track(body));
        }
        i = (i + 8).saturating_add(len);
    }
    if tracks.is_empty() {
        return Err("This MIDI file has no tracks".into());
    }
    Ok(Smf { format, division, tracks })
}

/// Ticks in a beat. Files timed in SMPTE frames are read as 120 BPM, like DAWs that import them.
fn ticks_per_beat(division: u16) -> f64 {
    if division & 0x8000 == 0 {
        return division.max(1) as f64;
    }
    let fps = match -((division >> 8) as u8 as i8) {
        29 => 29.97,
        f if f > 0 => f as f64,
        _ => 25.0,
    };
    fps * (division & 0xFF).max(1) as f64 / 2.0
}

/// A note, timed in beats from the start of the file.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub start: f64,
    pub length: f64,
    pub key: u8,
    pub velocity: u8,
    /// 0–15; 9 is General MIDI's drum channel ("channel 10").
    pub channel: u8,
}

/// Controllers that are part of how a file is played, kept so MIDI sent out sounds like the file:
/// modulation, breath, expression and the three pedals. Volume, pan, bank and program changes are
/// left out, since they'd change the instrument and mix you set up in your DAW.
pub const PLAYED_CONTROLLERS: [u8; 6] = [1, 2, 11, 64, 66, 67];

/// A played controller (see `PLAYED_CONTROLLERS`), channel pressure or pitch bend, timed in beats
/// from the start of the file.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Control {
    pub start: f64,
    /// The status byte, channel included.
    pub status: u8,
    pub data: [u8; 2],
}

/// What Saga needs of a MIDI file.
#[derive(Debug, Clone, Default)]
pub struct Clip {
    /// By start, then note.
    pub notes: Vec<Note>,
    /// By start.
    pub controls: Vec<Control>,
    /// The file's first tempo, in BPM, if it has one.
    pub tempo: Option<f64>,
    /// Length in beats: whole bars, at least one.
    pub beats: f64,
    /// Beats in a bar, from the first time signature (4 without one).
    pub bar_beats: f64,
    pub tracks: usize,
}

pub fn read(data: &[u8]) -> Result<Clip, String> {
    Ok(clip_of(&parse(data)?))
}

pub fn read_file(path: &Path) -> Result<Clip, String> {
    let size = std::fs::metadata(path).map_err(|e| e.to_string())?.len();
    if size > MAX_FILE_BYTES {
        return Err("This MIDI file is too large to read".into());
    }
    read(&std::fs::read(path).map_err(|e| e.to_string())?)
}

fn clip_of(smf: &Smf) -> Clip {
    let tpb = ticks_per_beat(smf.division);
    // Format 2 files hold separate patterns one after another; the first one stands for the file.
    let tracks = if smf.format == 2 { &smf.tracks[..1] } else { &smf.tracks[..] };
    let mut notes = Vec::new();
    let mut controls = Vec::new();
    let mut tempo: Option<(u64, f64)> = None;
    let mut signature: Option<(u64, f64)> = None;
    let mut end = 0u64;
    for t in tracks {
        end = end.max(t.end);
        // Notes waiting for their note-off, oldest first, so overlapping repeats pair up in order.
        let mut open: HashMap<(u8, u8), VecDeque<(u64, u8)>> = HashMap::new();
        let close = |notes: &mut Vec<Note>, on: u64, off: u64, ch: u8, key: u8, vel: u8| {
            if notes.len() < MAX_NOTES {
                // A note-off on the same tick still sounds briefly.
                let length = ((off.saturating_sub(on)) as f64 / tpb).max(1.0 / 32.0);
                notes.push(Note { start: on as f64 / tpb, length, key, velocity: vel, channel: ch });
            }
        };
        for e in &t.events {
            match &e.msg {
                Msg::Channel(status, key, vel) => {
                    let ch = status & 0x0F;
                    match status & 0xF0 {
                        0x90 if *vel > 0 => open.entry((ch, *key)).or_default().push_back((e.tick, *vel)),
                        0x80 | 0x90 => {
                            if let Some((on, v)) = open.get_mut(&(ch, *key)).and_then(|q| q.pop_front()) {
                                close(&mut notes, on, e.tick, ch, *key, v);
                            }
                        }
                        0xB0 if !PLAYED_CONTROLLERS.contains(key) => {}
                        0xB0 | 0xD0 | 0xE0 if controls.len() < MAX_NOTES => {
                            controls.push(Control { start: e.tick as f64 / tpb, status: *status, data: [*key, *vel] });
                        }
                        _ => {}
                    }
                }
                Msg::Meta(0x51, d) if d.len() >= 3 => {
                    let us = u32::from_be_bytes([0, d[0], d[1], d[2]]);
                    let bpm = 60_000_000.0 / us.max(1) as f64;
                    if (20.0..=400.0).contains(&bpm) && tempo.is_none_or(|(at, _)| e.tick < at) {
                        tempo = Some((e.tick, (bpm * 100.0).round() / 100.0));
                    }
                }
                Msg::Meta(0x58, d) if d.len() >= 2 && d[0] > 0 && d[1] <= 6 && signature.is_none_or(|(at, _)| e.tick < at) => {
                    signature = Some((e.tick, d[0] as f64 * 4.0 / (1u32 << d[1]) as f64));
                }
                _ => {}
            }
        }
        // Notes still held when the track ends stop there.
        for ((ch, key), q) in open {
            for (on, vel) in q {
                close(&mut notes, on, t.end.max(on), ch, key, vel);
            }
        }
    }
    notes.sort_by(|a, b| a.start.total_cmp(&b.start).then(a.key.cmp(&b.key)));
    // Stable, so each track's controllers stay in their order.
    controls.sort_by(|a, b| a.start.total_cmp(&b.start));
    let last = notes.iter().map(|n| n.start + n.length).fold(0.0, f64::max);
    let bar_beats = signature.map_or(4.0, |s| s.1);
    // Round up to the bar, forgiving a note-off or end a hair past the bar line.
    let bars = (((end as f64 / tpb).max(last) - 1.0 / 32.0) / bar_beats).ceil().max(1.0);
    Clip { notes, controls, tempo: tempo.map(|t| t.1), beats: bars * bar_beats, bar_beats, tracks: tracks.len() }
}

// ---- drums ----

/// The drum sound a General MIDI drum note asks for. Previews play the user's own one-shot for each.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DrumRole {
    Kick,
    Snare,
    Clap,
    Hat,
    OpenHat,
    Perc,
    Cymbal,
}

impl DrumRole {
    pub const ALL: [DrumRole; 7] = [DrumRole::Kick, DrumRole::Snare, DrumRole::Clap, DrumRole::Hat, DrumRole::OpenHat, DrumRole::Perc, DrumRole::Cymbal];

    pub fn of(key: u8) -> DrumRole {
        match key {
            35 | 36 => DrumRole::Kick,
            38 | 40 => DrumRole::Snare,
            39 => DrumRole::Clap,
            42 | 44 => DrumRole::Hat,
            46 => DrumRole::OpenHat,
            49 | 51 | 52 | 53 | 55 | 57 | 59 => DrumRole::Cymbal,
            // Side stick, toms, tambourine, cowbell, congas and anything outside the map.
            _ => DrumRole::Perc,
        }
    }

    /// Semitones to play the sound at: the six toms spread around the perc sample, low to high, so
    /// a fill still runs down the kit.
    pub fn pitch(key: u8) -> f64 {
        match key {
            41 => -5.0,
            43 => -3.0,
            45 => -1.0,
            47 => 1.0,
            48 => 3.0,
            50 => 5.0,
            _ => 0.0,
        }
    }
}

/// Which notes of a file are drums.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Drums {
    /// Nothing.
    None,
    /// Notes on channel 10.
    Channel10,
    /// Every note: the file is drums but doesn't use channel 10 (many packs put General MIDI drums
    /// on channel 1).
    All,
}

impl Drums {
    /// From the notes, and the category Saga gave the file.
    pub fn of(clip: &Clip, category: Option<&str>) -> Drums {
        if clip.notes.iter().any(|n| n.channel == 9) {
            Drums::Channel10
        } else if category == Some("Drums") {
            Drums::All
        } else {
            Drums::None
        }
    }

    pub fn is_drum(self, n: &Note) -> bool {
        match self {
            Drums::None => false,
            Drums::Channel10 => n.channel == 9,
            Drums::All => true,
        }
    }

    fn on_channel(self, ch: u8) -> bool {
        match self {
            Drums::None => false,
            Drums::Channel10 => ch == 9,
            Drums::All => true,
        }
    }
}

// ---- what the library stores ----

/// Words in a MIDI file's name (or its folders) that say what it plays, nearest first.
const NAME_CATEGORIES: &[(&str, &[&str])] = &[
    ("Chords", &["chord", "chords", "prog", "progs", "progression", "progressions", "triad", "triads", "voicing", "voicings"]),
    ("Arp", &["arp", "arps", "arpeggio", "arpeggios", "arpeggiated", "arpeggiator"]),
    ("Bass", &["bass", "basses", "bassline", "basslines", "sub", "subs", "808", "808s", "reese"]),
    ("Melody", &["melody", "melodies", "melodic", "lead", "leads", "hook", "hooks", "motif", "motifs", "topline", "toplines", "riff", "riffs"]),
    (
        "Drums",
        &[
            "drum", "drums", "beat", "beats", "groove", "grooves", "break", "breaks", "fill", "fills", "kick", "kicks", "snare",
            "snares", "hat", "hats", "hihat", "hihats", "perc", "percussion", "rhythm", "kit",
        ],
    ),
];

/// What a MIDI file plays, from its name: the first word, starting with the file name, that says.
fn name_category(words: &[String]) -> Option<&'static str> {
    words.iter().find_map(|w| NAME_CATEGORIES.iter().find(|(_, keys)| keys.contains(&w.as_str())).map(|(c, _)| *c))
}

/// Notes starting within this many beats of each other count as played together.
const TOGETHER: f64 = 1.0 / 16.0;

/// Notes that start together, in groups. `notes` are sorted by start.
fn onsets<'a>(notes: &[&'a Note]) -> Vec<Vec<&'a Note>> {
    let mut groups: Vec<Vec<&Note>> = Vec::new();
    for n in notes {
        match groups.last_mut() {
            Some(g) if n.start - g[0].start < TOGETHER => g.push(n),
            _ => groups.push(vec![n]),
        }
    }
    groups
}

/// General MIDI drums on a melodic channel: nearly every note in the drum map's core, with a kick,
/// a snare and a hat all there. A bass line in that range rarely hits all three exactly.
fn looks_like_drums(notes: &[&Note]) -> bool {
    let core = notes.iter().filter(|n| (35..=59).contains(&n.key)).count();
    let has = |keys: &[u8]| notes.iter().any(|n| keys.contains(&n.key));
    notes.len() >= 4 && core * 100 >= notes.len() * 85 && has(&[35, 36]) && has(&[38, 40]) && has(&[42, 44, 46])
}

/// What a MIDI file plays, from its notes.
fn notes_category(clip: &Clip) -> Option<&'static str> {
    if clip.notes.is_empty() {
        return None;
    }
    let melodic: Vec<&Note> = clip.notes.iter().filter(|n| n.channel != 9).collect();
    if melodic.is_empty() {
        return Some("Drums");
    }
    if melodic.len() == clip.notes.len() && looks_like_drums(&melodic) {
        return Some("Drums");
    }
    let groups = onsets(&melodic);
    let chords = groups.iter().filter(|g| g.len() >= 3).count();
    if chords * 2 >= groups.len() {
        return Some("Chords");
    }
    let mut keys: Vec<u8> = melodic.iter().map(|n| n.key).collect();
    keys.sort_unstable();
    // Mostly below C3 (MIDI 48, with middle C as C4).
    if keys[keys.len() / 2] < 48 {
        Some("Bass")
    } else {
        Some("Melody")
    }
}

/// The key the notes are in: how long each pitch class sounds, with the lowest note of each chord
/// or onset counted again, since the bass leans hardest on the root.
fn key_of(clip: &Clip, drums: Drums) -> Option<Key> {
    let melodic: Vec<&Note> = clip.notes.iter().filter(|n| !drums.is_drum(n)).collect();
    let mut chroma = [0f32; 12];
    for n in &melodic {
        chroma[(n.key % 12) as usize] += n.length.min(4.0) as f32;
    }
    for g in onsets(&melodic) {
        if let Some(low) = g.iter().min_by_key(|n| n.key) {
            chroma[(low.key % 12) as usize] += low.length.min(4.0) as f32;
        }
    }
    detect::key_from_chroma(&chroma).map(|(k, _)| k)
}

/// Notes in the list's piano roll.
pub const ROLL_NOTES: usize = 256;

/// The list's mini piano roll: up to `ROLL_NOTES` notes of four bytes each. Start and length are in
/// 255ths of the clip; then the note, or 0x80 plus the `DrumRole` for a drum hit; then velocity.
/// Mirrors `parseRoll` in src/lib/midi.ts.
fn roll(clip: &Clip, drums: Drums) -> Vec<u8> {
    let beats = clip.beats.max(1e-9);
    let mut cells: Vec<[u8; 4]> = clip
        .notes
        .iter()
        .map(|n| {
            let start = ((n.start / beats * 255.0).floor() as i64).clamp(0, 254) as u8;
            let len = ((n.length / beats * 255.0).round() as i64).clamp(1, 255) as u8;
            let what = if drums.is_drum(n) { 0x80 | DrumRole::of(n.key) as u8 } else { n.key };
            [start, len, what, n.velocity]
        })
        .collect();
    if cells.len() > ROLL_NOTES {
        // Too many to draw anyway: first merge notes that land in the same cell, then thin evenly.
        cells.sort_by_key(|c| (c[0], c[2], std::cmp::Reverse(c[1])));
        cells.dedup_by_key(|c| (c[0], c[2]));
        if cells.len() > ROLL_NOTES {
            let step = cells.len() as f64 / ROLL_NOTES as f64;
            cells = (0..ROLL_NOTES).map(|i| cells[(i as f64 * step) as usize]).collect();
        }
    }
    cells.concat()
}

/// What reading a MIDI file adds to its row.
#[derive(Debug, Clone)]
pub struct MidiInfo {
    /// Seconds at the file's tempo.
    pub duration: f64,
    pub beats: f64,
    pub bar_beats: f64,
    pub roll: Vec<u8>,
}

/// Tempo, key and category from a MIDI file's name alone, until the file has been read.
pub fn resolve_name(name: &NameMeta) -> Resolved {
    let key = name.key.map(|k| if k.mode == Mode::Note { Key::new(k.pc as i32, Mode::Major) } else { k });
    Resolved {
        bpm: name.bpm_explicit,
        bpm_source: if name.bpm_explicit.is_some() { Source::Name } else { Source::None },
        key,
        key_source: if key.is_some() { Source::Name } else { Source::None },
        kind: Kind::Midi,
        category: name_category(&name.words),
        tags: name.tags.clone(),
    }
}

/// Reads a MIDI file for the library: the values for its row and what it adds to it.
pub fn analyze(path: &Path, name: &NameMeta) -> Result<(MidiInfo, Resolved), String> {
    let clip = read_file(path)?;
    let mut r = resolve_name(name);
    r.category = r.category.or_else(|| notes_category(&clip));
    // The name first. A header tempo of exactly 120 is often just the default a DAW wrote, so a
    // bare number in the name beats that one. A file with no tempo plays at 120, by the standard.
    let (bpm, source) = match (name.bpm_explicit, clip.tempo, name.bpm_candidates.first()) {
        (Some(b), ..) => (b, Source::Name),
        (None, Some(t), _) if (t - 120.0).abs() > 0.005 => (t, Source::Metadata),
        (None, _, Some(&b)) => (b, Source::Name),
        (None, t, None) => (t.unwrap_or(120.0), Source::Metadata),
    };
    r.bpm = Some(bpm);
    r.bpm_source = source;
    let drums = Drums::of(&clip, r.category);
    if r.key.is_none() {
        if let Some(k) = key_of(&clip, drums) {
            r.key = Some(k);
            // Worked out, so an estimate like a key heard in audio.
            r.key_source = Source::Audio;
        }
    }
    let info = MidiInfo { duration: clip.beats * 60.0 / bpm, beats: clip.beats, bar_beats: clip.bar_beats, roll: roll(&clip, drums) };
    Ok((info, r))
}

/// A note of a MIDI file as the preview's note view draws it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipNote {
    pub start: f64,
    pub length: f64,
    pub key: u8,
    pub velocity: u8,
    /// The drum it plays, for drum notes.
    pub drum: Option<DrumRole>,
}

/// A MIDI file's notes, for the preview's note view.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipView {
    pub notes: Vec<ClipNote>,
    pub beats: f64,
    pub bar_beats: f64,
    pub tracks: usize,
    /// Channels with notes on them.
    pub channels: usize,
}

pub fn view(clip: &Clip, drums: Drums) -> ClipView {
    let mut channels = [false; 16];
    let notes = clip
        .notes
        .iter()
        .map(|n| {
            channels[n.channel as usize & 15] = true;
            let drum = drums.is_drum(n).then(|| DrumRole::of(n.key));
            ClipNote { start: n.start, length: n.length, key: n.key, velocity: n.velocity, drum }
        })
        .collect();
    ClipView { notes, beats: clip.beats, bar_beats: clip.bar_beats, tracks: clip.tracks, channels: channels.iter().filter(|c| **c).count() }
}

// ---- rewriting for dragging out ----

/// A note moved by `semitones`, folded back by octaves past the ends of the MIDI range.
pub fn shift(key: u8, semitones: i32) -> u8 {
    let mut k = key as i32 + semitones;
    while k > 127 {
        k -= 12;
    }
    while k < 0 {
        k += 12;
    }
    k as u8
}

/// A MIDI file as heard in a preview: notes moved by `semitones` (never the drums), and with `bpm`
/// the tempo set to start there, later tempo changes scaled alike. Everything else (tracks, names,
/// controllers, time signatures) is kept as it was.
pub fn rewrite(data: &[u8], semitones: i32, bpm: Option<f64>, drums: Drums) -> Result<Vec<u8>, String> {
    let mut smf = parse(data)?;
    if semitones != 0 {
        for t in &mut smf.tracks {
            for e in &mut t.events {
                if let Msg::Channel(status, key, _) = &mut e.msg {
                    // Note off, note on and polyphonic pressure name a note.
                    if matches!(*status & 0xF0, 0x80 | 0x90 | 0xA0) && !drums.on_channel(*status & 0x0F) {
                        *key = shift(*key, semitones);
                    }
                }
            }
        }
    }
    if let Some(bpm) = bpm {
        let want = (60_000_000.0 / bpm.clamp(20.0, 400.0)).round();
        let first = smf
            .tracks
            .iter()
            .flat_map(|t| t.events.iter())
            .filter_map(|e| match &e.msg {
                Msg::Meta(0x51, d) if d.len() >= 3 => Some((e.tick, u32::from_be_bytes([0, d[0], d[1], d[2]]))),
                _ => None,
            })
            .min_by_key(|(tick, _)| *tick);
        let tempo = |us: f64| {
            let us = (us.round() as u32).clamp(1, 0xFF_FFFF);
            us.to_be_bytes()[1..].to_vec()
        };
        match first {
            Some((_, us)) => {
                let scale = want / us.max(1) as f64;
                for t in &mut smf.tracks {
                    for e in &mut t.events {
                        if let Msg::Meta(0x51, d) = &mut e.msg {
                            if d.len() >= 3 {
                                let old = u32::from_be_bytes([0, d[0], d[1], d[2]]) as f64;
                                *d = tempo(old * scale);
                            }
                        }
                    }
                }
            }
            None => smf.tracks[0].events.insert(0, Event { tick: 0, msg: Msg::Meta(0x51, tempo(want)) }),
        }
    }
    Ok(serialize(&smf))
}

fn serialize(smf: &Smf) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(b"MThd");
    out.extend_from_slice(&6u32.to_be_bytes());
    out.extend_from_slice(&smf.format.to_be_bytes());
    out.extend_from_slice(&(smf.tracks.len() as u16).to_be_bytes());
    out.extend_from_slice(&smf.division.to_be_bytes());
    for t in &smf.tracks {
        let mut body = Vec::new();
        let mut last = 0u64;
        for e in &t.events {
            vlq(&mut body, (e.tick - last).min(0x0FFF_FFFF) as u32);
            last = e.tick;
            match &e.msg {
                Msg::Channel(status, d1, d2) => {
                    body.push(*status);
                    body.push(*d1);
                    if data_bytes(*status) == 2 {
                        body.push(*d2);
                    }
                }
                Msg::Meta(kind, d) => {
                    body.extend_from_slice(&[0xFF, *kind]);
                    vlq(&mut body, d.len() as u32);
                    body.extend_from_slice(d);
                }
                Msg::Sysex(kind, d) => {
                    body.push(*kind);
                    vlq(&mut body, d.len() as u32);
                    body.extend_from_slice(d);
                }
            }
        }
        vlq(&mut body, t.end.saturating_sub(last).min(0x0FFF_FFFF) as u32);
        body.extend_from_slice(&[0xFF, 0x2F, 0x00]);
        out.extend_from_slice(b"MTrk");
        out.extend_from_slice(&(body.len() as u32).to_be_bytes());
        out.extend_from_slice(&body);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(note: f32, start: f64, length: f64) -> SeqNote {
        SeqNote { note, start, length, velocity: 0.8 }
    }

    fn read_vlq(data: &[u8], i: &mut usize) -> u32 {
        let mut v = 0;
        loop {
            let b = data[*i];
            *i += 1;
            v = (v << 7) | (b & 0x7F) as u32;
            if b & 0x80 == 0 {
                return v;
            }
        }
    }

    /// (absolute tick, status, data) for every event in the file's one track.
    fn parse(file: &[u8]) -> Vec<(u32, u8, Vec<u8>)> {
        assert_eq!(&file[..4], b"MThd");
        assert_eq!(&file[8..14], &[0, 0, 0, 1, 1, 224], "format 0, one track, 480 ticks a beat");
        assert_eq!(&file[14..18], b"MTrk");
        let len = u32::from_be_bytes(file[18..22].try_into().unwrap()) as usize;
        let track = &file[22..];
        assert_eq!(track.len(), len);
        let (mut i, mut t, mut out) = (0, 0, Vec::new());
        while i < track.len() {
            t += read_vlq(track, &mut i);
            let status = track[i];
            i += 1;
            if status == 0xFF {
                let kind = track[i];
                let n = track[i + 1] as usize;
                out.push((t, kind, track[i + 2..i + 2 + n].to_vec()));
                i += 2 + n;
            } else {
                out.push((t, status, track[i..i + 2].to_vec()));
                i += 2;
            }
        }
        out
    }

    #[test]
    fn variable_length_quantities() {
        for (v, want) in [(0, vec![0x00]), (127, vec![0x7F]), (128, vec![0x81, 0x00]), (0x3FFF, vec![0xFF, 0x7F]), (0x4000, vec![0x81, 0x80, 0x00])] {
            let mut out = Vec::new();
            vlq(&mut out, v);
            assert_eq!(out, want, "{v}");
            assert_eq!(read_vlq(&out, &mut 0), v);
        }
    }

    #[test]
    fn writes_a_clip_that_loops_on_the_bar() {
        // A two-bar sketch: a held chord, then a stab of the same note at the bar line.
        let notes = [note(60.0, 0.0, 4.0), note(64.0, 0.0, 3.9), note(60.0, 4.0, 0.5), note(67.0, 7.5, 2.0)];
        let ev = parse(&write_midi(&notes, 8.0, 124.0, "Night drive"));
        assert_eq!(ev[0], (0, 0x03, b"Night drive".to_vec()));
        // 60,000,000 / 124 µs per beat.
        assert_eq!(ev[1], (0, 0x51, vec![0x07, 0x62, 0x1F]));
        assert_eq!(ev[2], (0, 0x58, vec![4, 2, 24, 8]));
        let notes: Vec<_> = ev.iter().filter(|e| matches!(e.1 & 0xF0, 0x80 | 0x90)).cloned().collect();
        assert_eq!(
            notes,
            vec![
                (0, 0x90, vec![60, 102]),
                (0, 0x90, vec![64, 102]),
                (1872, 0x80, vec![64, 0]),
                // The held note ends before the same note starts again.
                (1920, 0x80, vec![60, 0]),
                (1920, 0x90, vec![60, 102]),
                (2160, 0x80, vec![60, 0]),
                (3600, 0x90, vec![67, 102]),
                // Cut off at the end of the clip.
                (3840, 0x80, vec![67, 0]),
            ]
        );
        assert_eq!(ev.last().unwrap(), &(3840, 0x2F, vec![]));
    }

    #[test]
    fn an_empty_clip_still_has_its_length() {
        let ev = parse(&write_midi(&[], 16.0, 90.0, ""));
        assert_eq!(ev.last().unwrap(), &(16 * 480, 0x2F, vec![]));
    }

    // ---- reading ----

    /// A track chunk from (delta, bytes) events, ending `end` ticks after the last one (or with no
    /// end-of-track event at all).
    fn track(events: &[(u32, &[u8])], end: Option<u32>) -> Vec<u8> {
        let mut body = Vec::new();
        for (delta, bytes) in events {
            vlq(&mut body, *delta);
            body.extend_from_slice(bytes);
        }
        if let Some(end) = end {
            vlq(&mut body, end);
            body.extend_from_slice(&[0xFF, 0x2F, 0x00]);
        }
        let mut out = b"MTrk".to_vec();
        out.extend_from_slice(&(body.len() as u32).to_be_bytes());
        out.extend_from_slice(&body);
        out
    }

    fn file(format: u16, division: u16, tracks: &[Vec<u8>]) -> Vec<u8> {
        let mut out = b"MThd".to_vec();
        out.extend_from_slice(&6u32.to_be_bytes());
        out.extend_from_slice(&format.to_be_bytes());
        out.extend_from_slice(&(tracks.len() as u16).to_be_bytes());
        out.extend_from_slice(&division.to_be_bytes());
        for t in tracks {
            out.extend_from_slice(t);
        }
        out
    }

    /// 100 BPM: 600,000 µs a beat.
    const TEMPO_100: &[u8] = &[0xFF, 0x51, 0x03, 0x09, 0x27, 0xC0];

    fn keys(c: &Clip) -> Vec<(f64, f64, u8)> {
        c.notes.iter().map(|n| (n.start, n.length, n.key)).collect()
    }

    #[test]
    fn reads_tracks_running_status_and_silent_note_ons() {
        let conductor = track(&[(0, TEMPO_100), (0, &[0xFF, 0x58, 0x04, 3, 2, 24, 8])], Some(0));
        // Running status after the first note-on; a note-on at velocity 0 ends a note.
        let notes = track(&[(0, &[0x90, 60, 100]), (480, &[60, 0]), (0, &[64, 90]), (240, &[0x80, 64, 0])], Some(2160));
        let c = read(&file(1, 480, &[conductor, notes])).unwrap();
        assert_eq!(keys(&c), vec![(0.0, 1.0, 60), (1.0, 0.5, 64)]);
        assert_eq!(c.notes[1].velocity, 90);
        assert_eq!((c.tempo, c.bar_beats, c.tracks), (Some(100.0), 3.0, 2));
        // The track ends 6 beats in: two bars of 3/4.
        assert_eq!(c.beats, 6.0);
    }

    #[test]
    fn keeps_the_controllers_a_performance_needs_and_nothing_that_sets_up_the_instrument() {
        let t = track(
            &[
                // Program change, volume and bank select: left out.
                (0, &[0xC1, 5]),
                (0, &[0xB1, 7, 100]),
                (0, &[0xB1, 0, 1]),
                (0, &[0x91, 60, 100]),
                (0, &[0xB1, 64, 127]),
                (240, &[0xE1, 0, 0x50]),
                (240, &[0xD1, 40]),
                (0, &[0x81, 60, 0]),
                (480, &[0xB1, 64, 0]),
            ],
            Some(0),
        );
        let c = read(&file(0, 480, &[t])).unwrap();
        let got: Vec<(f64, u8, [u8; 2])> = c.controls.iter().map(|k| (k.start, k.status, k.data)).collect();
        assert_eq!(got, vec![(0.0, 0xB1, [64, 127]), (0.5, 0xE1, [0, 0x50]), (1.0, 0xD1, [40, 0]), (2.0, 0xB1, [64, 0])]);
    }

    #[test]
    fn pairs_repeated_notes_in_order_and_ends_held_ones_with_the_track() {
        let t = track(&[(0, &[0x90, 60, 100]), (240, &[0x90, 60, 80]), (240, &[0x80, 60, 0]), (240, &[0x80, 60, 0]), (0, &[0x90, 72, 100])], Some(960));
        let c = read(&file(0, 480, &[t])).unwrap();
        assert_eq!(keys(&c), vec![(0.0, 1.0, 60), (0.5, 1.0, 60), (1.5, 2.0, 72)]);
        // No tempo in the file, and the length rounds up to a whole bar.
        assert_eq!((c.tempo, c.beats), (None, 4.0));
    }

    #[test]
    fn keeps_what_came_before_damage_and_rejects_what_isnt_midi() {
        let mut t = track(&[(0, &[0x90, 60, 100]), (480, &[0x80, 60, 0]), (0, &[0x90, 62, 100])], None);
        t.truncate(t.len() - 1);
        let c = read(&file(0, 480, &[t])).unwrap();
        assert_eq!(keys(&c), vec![(0.0, 1.0, 60)]);
        assert!(read(b"RIFF....WAVEfmt ").is_err());
        assert!(read(&file(0, 480, &[])).is_err(), "no tracks");
    }

    #[test]
    fn reads_smpte_timing_as_120_bpm_and_only_the_first_pattern_of_format_2() {
        // 25 frames a second, 40 ticks a frame: 1,000 ticks a second, 500 a beat at 120 BPM.
        let division = (((-25i8) as u8 as u16) << 8) | 40;
        let c = read(&file(0, division, &[track(&[(500, &[0x90, 60, 100]), (500, &[0x80, 60, 0])], Some(0))])).unwrap();
        assert_eq!(keys(&c), vec![(1.0, 1.0, 60)]);
        let a = track(&[(0, &[0x90, 60, 100]), (480, &[0x80, 60, 0])], Some(0));
        let b = track(&[(0, &[0x90, 67, 100]), (480, &[0x80, 67, 0])], Some(0));
        assert_eq!(keys(&read(&file(2, 480, &[a, b])).unwrap()), vec![(0.0, 1.0, 60)]);
    }

    fn n(key: u8, start: f64, length: f64, channel: u8) -> Note {
        Note { start, length, key, velocity: 100, channel }
    }

    fn clip(notes: Vec<Note>) -> Clip {
        Clip { notes, tempo: None, beats: 4.0, bar_beats: 4.0, tracks: 1, ..Default::default() }
    }

    #[test]
    fn tells_drums_chords_bass_and_melody_apart() {
        let beat = vec![n(36, 0.0, 0.1, 9), n(42, 0.5, 0.1, 9), n(38, 1.0, 0.1, 9)];
        assert_eq!(notes_category(&clip(beat.clone())), Some("Drums"));
        assert_eq!(Drums::of(&clip(beat), None), Drums::Channel10);
        // The same pattern on channel 1, as many packs write it.
        let ch1 = vec![n(36, 0.0, 0.1, 0), n(42, 0.5, 0.1, 0), n(38, 1.0, 0.1, 0), n(42, 1.5, 0.1, 0)];
        assert_eq!(notes_category(&clip(ch1.clone())), Some("Drums"));
        assert_eq!(Drums::of(&clip(ch1), Some("Drums")), Drums::All);
        let chords = vec![n(57, 0.0, 2.0, 0), n(60, 0.0, 2.0, 0), n(64, 0.0, 2.0, 0), n(53, 2.0, 2.0, 0), n(57, 2.0, 2.0, 0), n(60, 2.0, 2.0, 0)];
        assert_eq!(notes_category(&clip(chords)), Some("Chords"));
        assert_eq!(notes_category(&clip(vec![n(33, 0.0, 1.0, 0), n(36, 1.0, 1.0, 0), n(40, 2.0, 1.0, 0)])), Some("Bass"));
        assert_eq!(notes_category(&clip(vec![n(72, 0.0, 1.0, 0), n(74, 1.0, 1.0, 0), n(76, 2.0, 1.0, 0)])), Some("Melody"));
        assert_eq!(notes_category(&clip(vec![])), None);
    }

    #[test]
    fn finds_the_key_from_the_notes() {
        // C, F, G, C: the bass on each chord leans it to C major rather than its relative minor.
        let mut notes = Vec::new();
        for (i, chord) in [[48, 64, 67], [53, 65, 69], [55, 62, 71], [48, 64, 67]].iter().enumerate() {
            notes.extend(chord.iter().map(|&k| n(k, i as f64, 1.0, 0)));
        }
        let k = key_of(&clip(notes), Drums::None).unwrap();
        assert_eq!((k.pc, k.mode), (0, Mode::Major));
        assert!(key_of(&clip(vec![n(36, 0.0, 0.1, 9)]), Drums::Channel10).is_none(), "drums have no key");
    }

    fn named(stem: &str) -> NameMeta {
        crate::meta::parse_name(stem, &[])
    }

    fn write_temp(bytes: &[u8]) -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("clip.mid");
        std::fs::write(&p, bytes).unwrap();
        (dir, p)
    }

    #[test]
    fn tempo_comes_from_the_name_then_the_file_then_120() {
        let notes = track(&[(0, &[0x90, 60, 100]), (480, &[0x80, 60, 0])], Some(1440));
        let with = |tempo: &[u8]| file(1, 480, &[track(&[(0, tempo)], Some(0)), notes.clone()]);
        let tempo_120: &[u8] = &[0xFF, 0x51, 0x03, 0x07, 0xA1, 0x20];

        let (_d, p) = write_temp(&with(TEMPO_100));
        let (info, r) = analyze(&p, &named("Chords 90 BPM Am")).unwrap();
        assert_eq!((r.bpm, r.bpm_source, r.kind), (Some(90.0), Source::Name, Kind::Midi));
        assert_eq!((r.key.map(|k| (k.pc, k.mode)), r.key_source), (Some((9, Mode::Minor)), Source::Name));
        assert_eq!(r.category, Some("Chords"));
        assert!((info.duration - 4.0 * 60.0 / 90.0).abs() < 1e-9);

        let (_, r) = analyze(&p, &named("Melody 01")).unwrap();
        assert_eq!((r.bpm, r.bpm_source), (Some(100.0), Source::Metadata));
        // A header tempo of exactly 120 is often a DAW's default: a bare number in the name wins.
        let (_d, p) = write_temp(&with(tempo_120));
        assert_eq!(analyze(&p, &named("Melody_95_C")).unwrap().1.bpm, Some(95.0));
        let (_d, p) = write_temp(&file(0, 480, &[notes]));
        let (_, r) = analyze(&p, &named("Melody")).unwrap();
        assert_eq!((r.bpm, r.bpm_source), (Some(120.0), Source::Metadata));
        // A lone note name on a clip means its major key, as for loops.
        assert_eq!(analyze(&p, &named("Riff_C")).unwrap().1.key.map(|k| k.mode), Some(Mode::Major));
    }

    #[test]
    fn the_roll_keeps_four_bytes_a_note_and_thins_crowds() {
        let r = roll(&clip(vec![n(60, 1.0, 1.0, 0), n(36, 2.0, 0.25, 9)]), Drums::Channel10);
        assert_eq!(r, vec![63, 64, 60, 100, 127, 16, 0x80 | DrumRole::Kick as u8, 100]);
        let crowd: Vec<Note> = (0..2_000).map(|i| n(40 + (i % 40) as u8, i as f64 * 4.0 / 2_000.0, 0.01, 0)).collect();
        let r = roll(&clip(crowd), Drums::None);
        assert!(r.len() <= ROLL_NOTES * 4 && r.len() >= ROLL_NOTES * 2, "{}", r.len());
    }

    #[test]
    fn maps_general_midi_drums() {
        let roles: Vec<DrumRole> = [36, 38, 39, 42, 46, 49, 51, 45, 60].iter().map(|k| DrumRole::of(*k)).collect();
        use DrumRole::*;
        assert_eq!(roles, vec![Kick, Snare, Clap, Hat, OpenHat, Cymbal, Cymbal, Perc, Perc]);
        assert!(DrumRole::pitch(41) < DrumRole::pitch(45) && DrumRole::pitch(45) < DrumRole::pitch(50));
        assert_eq!(serde_json::to_value(OpenHat).unwrap(), "openHat");
    }

    #[test]
    fn rewrites_notes_and_tempo_and_keeps_the_rest() {
        let conductor = track(&[(0, TEMPO_100), (960, &[0xFF, 0x51, 0x03, 0x07, 0xA1, 0x20])], Some(0));
        let music = track(
            &[(0, &[0xB0, 7, 100]), (0, &[0x90, 60, 100]), (0, &[0x99, 36, 100]), (480, &[0x80, 60, 0]), (0, &[0x89, 36, 0]), (0, &[0x90, 126, 90]), (0, &[0x80, 126, 0])],
            Some(1440),
        );
        let data = file(1, 480, &[conductor, music]);
        let out = rewrite(&data, 3, Some(120.0), Drums::Channel10).unwrap();
        let c = read(&out).unwrap();
        // Melodic notes move up 3, folding past the top by an octave; the kick stays where it is.
        let mut got: Vec<(u8, u8)> = c.notes.iter().map(|n| (n.key, n.channel)).collect();
        got.sort();
        assert_eq!(got, vec![(36, 9), (63, 0), (117, 0)]);
        assert_eq!(c.tempo, Some(120.0));
        assert_eq!(c.beats, 4.0);
        let smf = super::parse(&out).unwrap();
        // The tempo change later on keeps its proportion: 120 BPM × 120/100.
        let tempos: Vec<u32> = smf.tracks[0]
            .events
            .iter()
            .filter_map(|e| match &e.msg {
                Msg::Meta(0x51, d) => Some(u32::from_be_bytes([0, d[0], d[1], d[2]])),
                _ => None,
            })
            .collect();
        assert_eq!(tempos, vec![500_000, 416_667]);
        assert!(smf.tracks[1].events.iter().any(|e| e.msg == Msg::Channel(0xB0, 7, 100)), "controllers stay");

        // Nothing to change: the same notes, and a file with no tempo gets one.
        let plain = file(0, 480, &[track(&[(0, &[0x90, 60, 100]), (480, &[0x80, 60, 0])], Some(0))]);
        let c = read(&rewrite(&plain, 0, Some(90.0), Drums::None).unwrap()).unwrap();
        assert_eq!((keys(&c), c.tempo), (vec![(0.0, 1.0, 60)], Some(90.0)));
        // Every note is a drum: nothing moves.
        let c = read(&rewrite(&plain, 5, None, Drums::All).unwrap()).unwrap();
        assert_eq!(c.notes[0].key, 60);
    }
}
