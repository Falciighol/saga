//! Finding samples with exactly the same audio: the same frames at the same rate, whatever the file's name, tags or format.
//!
//! Reading every file to compare it would take a while on a big library, so only samples that already look alike (the same
//! length, format and stored waveform) are read, once, in the background. What's found only changes how the library is listed.
//! No file is touched, until you choose which copies to keep in the Duplicates view (`by_folder`, `keep`).

use crate::db::{natural_cmp, CopyFile, CopyPlace, CopyRow, Db};
use crate::decode::decode;
use crate::indexer::mtime_secs;
use crate::model::{CopiedSound, CopyFolder, CopyIn, CopySet, KeepCopy, KeptCopies};
use crate::sounds::{Aspect, SoundIndex};
use std::collections::hash_map::Entry;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

/// Tells one audio from another. Two samples have the same one only when every frame, the rate and the channels match.
pub type AudioId = [u8; 16];

/// Files read before the library is told, so quitting half-way keeps most of the work.
const BATCH: usize = 32;

/// FNV-1a over whole samples. At 128 bits, two sounds in a library sharing one by chance isn't a real possibility.
struct Hasher(u128);

impl Hasher {
    fn new() -> Hasher {
        Hasher(0x6c62_272e_07bb_0142_62b8_2175_6295_c58d)
    }

    fn add(&mut self, bits: u32) {
        self.0 = (self.0 ^ u128::from(bits)).wrapping_mul(0x0000_0000_0100_0000_0000_0000_0000_013b);
    }
}

/// Reads a whole file and sums up its audio.
pub fn audio_id(path: &Path) -> Result<AudioId, String> {
    let mut hash = Hasher::new();
    let (info, _) = decode(path, None, |_, samples| {
        for s in samples {
            // Adding zero makes -0 and 0, which sound the same, the same.
            hash.add((s + 0.0).to_bits());
        }
    })?;
    hash.add(info.sample_rate);
    hash.add(info.channels as u32);
    Ok(hash.0.to_be_bytes())
}

/// What a search for copies came to.
#[derive(Debug, Default, PartialEq)]
pub struct Search {
    /// Copies turned up that weren't known before.
    pub found: bool,
    /// Every sample that needed reading was read; false when it stopped early because `go_on` said so.
    pub finished: bool,
}

/// Reads the samples that look like copies of another, to know which are. `unreadable` remembers the files that couldn't be read
/// (by sample and when the file last changed), so each is only tried once.
pub fn search(db: &Db, unreadable: &mut HashSet<(i64, i64)>, go_on: impl Fn() -> bool) -> Result<Search, String> {
    let mut waiting = db.possible_copies().map_err(|e| e.to_string())?;
    waiting.retain(|c| !unreadable.contains(&(c.id, c.mtime)));
    let mut out = Search { found: false, finished: true };
    for chunk in waiting.chunks(BATCH) {
        let mut read: Vec<(&CopyFile, AudioId)> = Vec::with_capacity(chunk.len());
        for file in chunk {
            if !go_on() {
                out.finished = false;
                break;
            }
            let path = Path::new(&file.path);
            match audio_id(path) {
                Ok(id) => read.push((file, id)),
                // A file that isn't there has moved, or its drive was unplugged. It's looked at again once the library knows.
                Err(_) if !path.exists() => {}
                Err(_) => {
                    unreadable.insert((file.id, file.mtime));
                }
            }
        }
        out.found |= db.store_audio_ids(&read).map_err(|e| e.to_string())?;
        if !out.finished {
            break;
        }
    }
    Ok(out)
}

/// A folder of the library while they're compared: the library folder, and the names of the folders down to it.
type Folder<'a> = (i64, Vec<&'a str>);

/// Whether a folder is `outer`, or somewhere inside it.
fn is_in(folder: &Folder, outer: &Folder) -> bool {
    folder.0 == outer.0 && folder.1.starts_with(&outer.1)
}

/// Cuts off the end that all these folders have in common ("Pack A/Kicks/Dry" and "Pack B/Kicks/Dry" are Pack A and Pack B), and
/// returns it. It stops where one of them would hold another, which would say nothing about where the copies are.
fn cut_shared_end<'a>(folders: &mut [Folder<'a>]) -> Vec<&'a str> {
    let mut end = Vec::new();
    while folders.len() > 1 {
        let Some(&last) = folders[0].1.last() else { break };
        if folders.iter().any(|f| f.1.last() != Some(&last)) {
            break;
        }
        let shorter: Vec<Folder> = folders.iter().map(|(source, dirs)| (*source, dirs[..dirs.len() - 1].to_vec())).collect();
        if shorter.iter().enumerate().any(|(i, a)| shorter.iter().enumerate().any(|(j, b)| i != j && is_in(a, b))) {
            break;
        }
        folders.clone_from_slice(&shorter);
        end.insert(0, last);
    }
    end
}

/// Puts the library's copies (`Db::copy_rows`) together by the folders they're in, so whole folders can be compared at once. A
/// pack that's there twice comes out as one pair, however many folders it has inside. The sets with the most sounds go first.
/// `sizes` is how many samples are right inside each folder (`Db::folder_sizes`).
pub fn by_folder(copies: &[CopyRow], sizes: &BTreeMap<(i64, String), i64>) -> Vec<CopySet> {
    type Sound<'a> = (&'a [CopyRow], Vec<&'a str>);
    let mut sets: BTreeMap<Vec<Folder>, Vec<Sound>> = BTreeMap::new();
    for sound in copies.chunk_by(|a, b| a.audio == b.audio).filter(|s| s.len() > 1) {
        let mut folders: Vec<Folder> = sound.iter().map(|c| (c.source_id, c.dir.split('/').filter(|d| !d.is_empty()).collect())).collect();
        folders.sort();
        folders.dedup();
        let end = cut_shared_end(&mut folders);
        folders.sort();
        sets.entry(folders).or_default().push((sound, end));
    }
    let mut out: Vec<CopySet> = sets.into_iter().map(|(folders, sounds)| copy_set(folders, sounds, sizes)).collect();
    // The sort keeps the order of the folders among sets of the same size.
    out.sort_by_key(|s| std::cmp::Reverse(s.sounds.len()));
    out
}

fn copy_set<'a>(mut folders: Vec<Folder<'a>>, sounds: Vec<(&'a [CopyRow], Vec<&'a str>)>, sizes: &BTreeMap<(i64, String), i64>) -> CopySet {
    // When everything is in the same folder of each pack after all, that's the one to name.
    let mut shared = sounds[0].1.clone();
    for (_, end) in &sounds {
        let same = shared.iter().zip(end).take_while(|(a, b)| a == b).count();
        shared.truncate(same);
    }
    folders.iter_mut().for_each(|f| f.1.extend(&shared));
    let mut out: Vec<CopyFolder> = folders
        .iter()
        .map(|(source_id, dirs)| CopyFolder {
            source_id: *source_id,
            dir: dirs.join("/"),
            files: files_in(sizes, *source_id, &dirs.join("/")),
            copies: 0,
            favorites: 0,
            in_collections: 0,
            online: true,
        })
        .collect();
    out.sort_by(|a, b| natural_cmp(&a.dir, &b.dir).then(a.source_id.cmp(&b.source_id)));

    let mut listed: Vec<CopiedSound> = Vec::with_capacity(sounds.len());
    for (copies, _) in sounds {
        let mut placed = Vec::with_capacity(copies.len());
        for c in copies {
            // One of the folders can be inside another; the copy counts for the closest one.
            let inside = |f: &CopyFolder| f.source_id == c.source_id && (f.dir.is_empty() || c.dir == f.dir || c.dir.strip_prefix(&f.dir).is_some_and(|r| r.starts_with('/')));
            let Some(folder) = (0..out.len()).filter(|&i| inside(&out[i])).max_by_key(|&i| out[i].dir.len()) else { continue };
            let f = &mut out[folder];
            f.copies += 1;
            f.favorites += i64::from(c.favorite);
            f.in_collections += i64::from(c.collected);
            f.online = c.online;
            placed.push(CopyIn { id: c.id, folder });
        }
        listed.push(CopiedSound { name: copies[0].name.clone(), copies: placed });
    }
    listed.sort_by(|a, b| natural_cmp(&a.name, &b.name));
    CopySet { folders: out, sounds: listed }
}

/// How many samples are in a folder and the folders inside it.
fn files_in(sizes: &BTreeMap<(i64, String), i64>, source_id: i64, dir: &str) -> i64 {
    if dir.is_empty() {
        return sizes.range((source_id, String::new())..).take_while(|((s, _), _)| *s == source_id).map(|(_, n)| n).sum();
    }
    let inside = format!("{dir}/");
    let own = sizes.get(&(source_id, dir.to_string())).copied().unwrap_or(0);
    own + sizes.range((source_id, inside.clone())..).take_while(|((s, d), _)| *s == source_id && d.starts_with(&inside)).map(|(_, n)| n).sum::<i64>()
}

/// Keeps one copy of each of these sounds and takes the others out of the library, or holds them for the Trash (`trash`); see
/// `Db::keep_copies`. Before a file can go, the drive is asked too: the copy that stays has to be there, unchanged, and really be
/// another file.
pub fn keep(db: &Db, mut choices: Vec<KeepCopy>, trash: bool) -> Result<KeptCopies, String> {
    let mut unsafe_to_go = 0;
    if trash {
        let ids: Vec<i64> = choices.iter().flat_map(|c| c.gone.iter().copied().chain([c.keep])).collect();
        let files = db.copy_files(&ids).map_err(|e| e.to_string())?;
        for c in &mut choices {
            let before = c.gone.len();
            let kept = files.get(&c.keep).and_then(unchanged);
            c.gone.retain(|id| match (&kept, files.get(id).and_then(unchanged)) {
                (Some(kept), Some(file)) => *kept != file,
                _ => false,
            });
            unsafe_to_go += (before - c.gone.len()) as i64;
        }
    }
    let mut out = db.keep_copies(&choices, trash).map_err(|e| e.to_string())?;
    out.stayed += unsafe_to_go;
    Ok(out)
}

/// Where a file really is, if it's still the one Saga read. Scans follow links to folders, so two samples can be the same file.
fn unchanged(file: &CopyFile) -> Option<PathBuf> {
    let md = std::fs::metadata(&file.path).ok().filter(|m| m.is_file())?;
    if (md.len() as i64, mtime_secs(&md)) != (file.size, file.mtime) {
        return None;
    }
    std::fs::canonicalize(&file.path).ok()
}

/// The samples closest to a sound, each sound once: a sample's copies would only repeat it, right next to it. `but` is the
/// sample they're compared with, which is left out together with its copies.
pub fn nearest_sounds(
    ix: &SoundIndex,
    query: &[f32],
    aspect: Aspect,
    limit: usize,
    copied: &HashMap<i64, CopyPlace>,
    but: Option<i64>,
    keep: impl Fn(usize) -> bool,
) -> Vec<(usize, f32)> {
    let own = but.and_then(|id| copied.get(&id)).map(|c| c.sound);
    let is_own = |id: i64| Some(id) == but || (own.is_some() && copied.get(&id).map(|c| c.sound) == own);
    // Enough that `limit` are left even if every copy there is turns up.
    let hits = ix.nearest(query, aspect, limit + copied.len(), |i| !is_own(ix.ids[i]) && keep(i));
    let mut out: Vec<(usize, f32)> = Vec::with_capacity(hits.len());
    let mut listed: HashMap<i64, (usize, i64)> = HashMap::new();
    for (i, score) in hits {
        let Some(copy) = copied.get(&ix.ids[i]) else {
            out.push((i, score));
            continue;
        };
        match listed.entry(copy.sound) {
            Entry::Vacant(e) => {
                e.insert((out.len(), copy.place));
                out.push((i, score));
            }
            // The best of the copies stands for them, where the closest one was.
            Entry::Occupied(mut e) if copy.place < e.get().1 => {
                let at = e.get().0;
                out[at].0 = i;
                e.insert((at, copy.place));
            }
            Entry::Occupied(_) => {}
        }
    }
    out.truncate(limit);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::FeatureRow;
    use crate::features::LEN;

    /// A wobble at `hz`, as 16-bit WAV, or as 24-bit holding the very same values.
    fn write_wav(path: &Path, rate: u32, channels: u16, frames: usize, hz: f32, bits: u16) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let spec = hound::WavSpec { channels, sample_rate: rate, bits_per_sample: bits, sample_format: hound::SampleFormat::Int };
        let mut w = hound::WavWriter::create(path, spec).unwrap();
        for i in 0..frames {
            let v = ((i as f32 / rate as f32 * hz * std::f32::consts::TAU).sin() * 12000.0) as i32;
            for _ in 0..channels {
                w.write_sample(if bits == 24 { v << 8 } else { v }).unwrap();
            }
        }
        w.finalize().unwrap();
    }

    /// The same audio as an AIFF file: big-endian, in other chunks.
    fn write_aiff(path: &Path, rate: u32, frames: usize, hz: f32) {
        let mut data = Vec::new();
        for i in 0..frames {
            let v = ((i as f32 / rate as f32 * hz * std::f32::consts::TAU).sin() * 12000.0) as i16;
            data.extend(v.to_be_bytes());
        }
        // The rate as an 80-bit float: 44100 = 0xAC44 · 2^0.
        assert_eq!(rate, 44100);
        let mut comm = Vec::new();
        comm.extend(1u16.to_be_bytes());
        comm.extend((frames as u32).to_be_bytes());
        comm.extend(16u16.to_be_bytes());
        comm.extend([0x40, 0x0E, 0xAC, 0x44, 0, 0, 0, 0, 0, 0]);
        let mut ssnd = vec![0u8; 8];
        ssnd.extend(data);
        let mut body = b"AIFF".to_vec();
        for (tag, chunk) in [(b"COMM", comm), (b"SSND", ssnd)] {
            body.extend(tag);
            body.extend((chunk.len() as u32).to_be_bytes());
            body.extend(chunk);
        }
        let mut file = b"FORM".to_vec();
        file.extend((body.len() as u32).to_be_bytes());
        file.extend(body);
        std::fs::write(path, file).unwrap();
    }

    #[test]
    fn the_same_audio_has_the_same_id_in_any_file() {
        let dir = tempfile::tempdir().unwrap();
        let at = |name: &str| dir.path().join(name);
        write_wav(&at("a.wav"), 44100, 1, 5000, 220.0, 16);
        let id = audio_id(&at("a.wav")).unwrap();

        write_wav(&at("deeper.wav"), 44100, 1, 5000, 220.0, 24);
        assert_eq!(audio_id(&at("deeper.wav")).unwrap(), id);
        write_aiff(&at("a.aif"), 44100, 5000, 220.0);
        assert_eq!(audio_id(&at("a.aif")).unwrap(), id);
        // A tag after the audio, as DAWs and tagging tools add.
        let mut tagged = std::fs::read(at("a.wav")).unwrap();
        tagged.extend(b"note\x04\x00\x00\x00abcd");
        let len = tagged.len() as u32 - 8;
        tagged[4..8].copy_from_slice(&len.to_le_bytes());
        std::fs::write(at("tagged.wav"), tagged).unwrap();
        assert_eq!(audio_id(&at("tagged.wav")).unwrap(), id);

        for (name, rate, channels, frames, hz) in
            [("rate.wav", 48000, 1, 5000, 240.0), ("stereo.wav", 44100, 2, 5000, 220.0), ("longer.wav", 44100, 1, 5001, 220.0), ("other.wav", 44100, 1, 5000, 221.0)]
        {
            write_wav(&at(name), rate, channels, frames, hz, 16);
            assert_ne!(audio_id(&at(name)).unwrap(), id, "{name}");
        }
        assert!(audio_id(&at("missing.wav")).is_err());
    }

    #[test]
    fn one_different_sample_is_enough() {
        let ids: HashSet<u128> = (0..1000u32)
            .map(|changed| {
                let mut h = Hasher::new();
                (0..1000u32).for_each(|i| h.add(if i == changed { 1 } else { 0 }));
                h.0
            })
            .collect();
        assert_eq!(ids.len(), 1000);
    }

    /// Copies of one sound each, in `(source, folder)`s, with ids counting up from 1.
    fn rows(sounds: &[&[(i64, &str)]]) -> Vec<CopyRow> {
        let mut id = 0;
        let mut out = Vec::new();
        for (n, places) in sounds.iter().enumerate() {
            for (source_id, dir) in *places {
                id += 1;
                out.push(CopyRow {
                    id,
                    audio: vec![n as u8; 16],
                    source_id: *source_id,
                    dir: dir.to_string(),
                    name: format!("Sound {n}"),
                    favorite: false,
                    collected: false,
                    online: true,
                });
            }
        }
        out
    }

    /// The folders of each set, and how many sounds are in it.
    fn compared(sounds: &[&[(i64, &str)]]) -> Vec<(Vec<String>, usize)> {
        let sets = by_folder(&rows(sounds), &BTreeMap::new());
        sets.iter().map(|s| (s.folders.iter().map(|f| format!("{}:{}", f.source_id, f.dir)).collect(), s.sounds.len())).collect()
    }

    fn set(folders: &[&str], sounds: usize) -> (Vec<String>, usize) {
        (folders.iter().map(|f| f.to_string()).collect(), sounds)
    }

    #[test]
    fn copies_are_compared_by_the_folders_they_are_in() {
        // A pack that's there twice is one pair, whatever folders are in it. The set with the most sounds goes first.
        assert_eq!(
            compared(&[
                &[(1, "Kicks"), (1, "All/Kicks")],
                &[(1, "Pack A/Drums/Kicks"), (1, "Pack B/Drums/Kicks")],
                &[(1, "Pack B/Drums/Snares"), (1, "Pack A/Drums/Snares")],
                &[(1, "Pack A"), (1, "Pack B")],
            ]),
            [set(&["1:Pack A", "1:Pack B"], 3), set(&["1:All/Kicks", "1:Kicks"], 1)]
        );
        // With everything in the same folder of both, that folder is the one to name.
        assert_eq!(
            compared(&[&[(1, "A/Drums/Kicks"), (1, "B/Drums/Kicks")], &[(1, "A/Drums/Snares"), (1, "B/Drums/Snares")]]),
            [set(&["1:A/Drums", "1:B/Drums"], 2)]
        );
        // One folder with a sound twice is a set of its own, and three places are one of three.
        assert_eq!(compared(&[&[(1, "A"), (1, "A")]]), [set(&["1:A"], 1)]);
        assert_eq!(compared(&[&[(1, "A/K"), (2, "B/K"), (1, "C/K")]]), [set(&["1:A/K", "2:B/K", "1:C/K"], 1)]);
        // The same folder on a backup drive: the whole library folder can be the place.
        assert_eq!(compared(&[&[(1, "Kicks"), (2, "Kicks")], &[(1, "Snares"), (2, "Snares")]]), [set(&["1:", "2:"], 2)]);
        assert_eq!(compared(&[]), []);
    }

    #[test]
    fn a_folder_inside_the_other_one_keeps_its_own_copies() {
        let copies = rows(&[&[(1, "Pack"), (1, "Pack/Best"), (1, "Pack/Best")]]);
        let sizes = BTreeMap::from([((1, "Pack".to_string()), 5), ((1, "Pack/Best".to_string()), 3), ((1, "Packed".to_string()), 7), ((2, "Pack".to_string()), 9)]);
        let sets = by_folder(&copies, &sizes);
        assert_eq!(sets.len(), 1);
        let folders: Vec<_> = sets[0].folders.iter().map(|f| (f.dir.as_str(), f.files, f.copies)).collect();
        assert_eq!(folders, [("Pack", 8, 1), ("Pack/Best", 3, 2)]);
        assert_eq!(sets[0].sounds[0].copies, [CopyIn { id: 1, folder: 0 }, CopyIn { id: 2, folder: 1 }, CopyIn { id: 3, folder: 1 }]);
        // The whole library folder has everything of its own, and nothing of another.
        assert_eq!((files_in(&sizes, 1, ""), files_in(&sizes, 2, "")), (15, 9));
    }

    #[test]
    fn a_copy_only_goes_to_the_trash_when_the_kept_one_is_really_there() {
        let dir = tempfile::tempdir().unwrap();
        let lib = std::fs::canonicalize(dir.path()).unwrap().join("lib");
        std::fs::create_dir(&lib).unwrap();
        let db = Db::open(&dir.path().join("t.db")).unwrap();
        let src = db.add_source(&lib.to_string_lossy()).unwrap();
        let add = |path: &Path| {
            let md = std::fs::metadata(path).unwrap();
            let name = path.file_stem().unwrap().to_string_lossy().to_string();
            let dir = crate::indexer::rel_dir(&lib, path);
            let file = crate::db::ScannedFile {
                path: path.to_string_lossy().into(),
                dir,
                name,
                ext: "wav".into(),
                size: md.len() as i64,
                mtime: mtime_secs(&md),
                created: None,
                existing: None,
            };
            db.upsert_files(src, "lib", &[file]).unwrap();
            db.id_for_path(&path.to_string_lossy()).unwrap().unwrap()
        };
        let ids: Vec<i64> = ["a", "b", "c", "d"]
            .iter()
            .map(|n| {
                let path = lib.join(format!("{n}.wav"));
                write_wav(&path, 44100, 1, 500, 220.0, 16);
                add(&path)
            })
            .collect();
        let read = db.copy_files(&ids).unwrap();
        db.store_audio_ids(&ids.iter().map(|id| (&read[id], [1; 16])).collect::<Vec<_>>()).unwrap();
        let choice = |keep: i64, gone: &[i64]| vec![KeepCopy { keep, gone: gone.to_vec() }];

        // One changed since Saga read it, and one that's gone, stay as they are.
        std::fs::write(lib.join("c.wav"), b"something else").unwrap();
        std::fs::remove_file(lib.join("d.wav")).unwrap();
        let kept = keep(&db, choice(ids[0], &ids[1..]), true).unwrap();
        assert_eq!((kept.gone.clone(), kept.stayed), (vec![ids[1]], 2));
        db.undo_keep_copies(&kept, true).unwrap();
        assert_eq!(db.copies_of(ids[0]).unwrap().len(), 4);

        // Without the one to keep on the drive, nothing goes.
        let kept = keep(&db, choice(ids[3], &ids[..1]), true).unwrap();
        assert_eq!((kept.gone, kept.stayed), (vec![], 1));
        // Leaving a copy out touches no file, so what's on the drive doesn't matter.
        let kept = keep(&db, choice(ids[3], &ids[..1]), false).unwrap();
        assert_eq!((kept.gone.clone(), kept.stayed), (vec![ids[0]], 0));
        db.undo_keep_copies(&kept, false).unwrap();

        // The same file by another path, through a linked folder, is no copy of itself.
        #[cfg(unix)]
        {
            std::fs::create_dir(lib.join("real")).unwrap();
            write_wav(&lib.join("real/e.wav"), 44100, 1, 500, 220.0, 16);
            std::os::unix::fs::symlink(lib.join("real"), lib.join("link")).unwrap();
            let same = [add(&lib.join("real/e.wav")), add(&lib.join("link/e.wav"))];
            let read = db.copy_files(&same).unwrap();
            db.store_audio_ids(&same.iter().map(|id| (&read[id], [2; 16])).collect::<Vec<_>>()).unwrap();
            let kept = keep(&db, choice(same[0], &same[1..]), true).unwrap();
            assert_eq!((kept.gone, kept.stayed), (vec![], 1));
        }
    }

    #[test]
    fn similar_sounds_list_a_sound_once() {
        // Four sounds at growing distance: the 2nd has three copies, and the 1st is the one being compared, with a copy.
        let row = |id: i64, at: f32| FeatureRow { id, kind: 0, source_id: 1, category: None, features: vec![at; LEN] };
        let ix = SoundIndex::build(1, vec![row(1, 0.0), row(2, 0.0), row(10, 0.2), row(11, 0.2), row(12, 0.2), row(20, 0.5), row(30, 0.9)]);
        let place = |sound, place| CopyPlace { sound, place };
        let copied = HashMap::from([(1, place(1, 0)), (2, place(1, 1)), (10, place(2, 2)), (11, place(2, 0)), (12, place(2, 1))]);
        let ids = |limit, but, keep: &dyn Fn(usize) -> bool| -> Vec<i64> {
            nearest_sounds(&ix, ix.vector(0), Aspect::Overall, limit, &copied, but, keep).into_iter().map(|(i, _)| ix.ids[i]).collect()
        };
        assert_eq!(ids(10, Some(1), &|_| true), [11, 20, 30]);
        assert_eq!(ids(2, Some(1), &|_| true), [11, 20], "as many as asked for, after the copies are gone");
        // Compared with a recording, which is no sample of the library.
        assert_eq!(ids(2, None, &|_| true), [1, 11]);
        // When the best copy isn't among the ones asked for (another library folder), the next best stands in.
        assert_eq!(ids(10, Some(1), &|i| ix.ids[i] != 11), [12, 20, 30]);
    }
}
