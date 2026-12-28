//! Telling Saga where a library folder is now, after the user copied or moved it themselves (to a faster drive, say). Only ever
//! run when the user asks. No file is written, moved or deleted: only the library changes.
//!
//! Samples are known by their paths, so without this a moved folder would come back as new samples. Here each one keeps its id, and
//! with it its favorite, tags, collections, tempo and key set by hand, and its analysis.

use crate::db::{Db, RelinkedFile};
use crate::indexer::{library_files, mtime_secs, rel_dir, rel_path, Indexer};
use crate::model::{NewLocation, SourceInfo};
use std::collections::{HashMap, HashSet};
use std::fs::Metadata;
use std::path::{Path, PathBuf};

/// Points a library folder at `path`. When some of its samples aren't there, nothing changes unless `accept_missing` says they can
/// leave the library. `saved_root` is where Saga keeps the sounds it makes.
pub fn run(db: &Db, indexer: &Indexer, saved_root: &Path, id: i64, path: &str, accept_missing: bool) -> Result<NewLocation, String> {
    // Stored the way added folders are.
    let to = path.trim_end_matches(['/', '\\']);
    let result = {
        // A scan of the old place would drop samples while they're being pointed at the new one.
        let _hold = indexer.hold_rescans();
        let sources = db.sources().map_err(|e| e.to_string())?;
        let src = sources.iter().find(|s| s.id == id).ok_or("That folder is no longer in the library")?;
        check(src, &sources, saved_root, Path::new(to))?;
        let (files, result) = compare(db, src, &indexer.excluded_names(), Path::new(to))?;
        if result.missing > 0 && !accept_missing {
            return Ok(result);
        }
        db.relink_source(id, to, &files).map_err(|e| e.to_string())?;
        NewLocation { changed: true, ..result }
    };
    // What wasn't found leaves the library with this scan.
    indexer.source_moved(id);
    Ok(result)
}

/// Why a library folder can't be pointed at `to`.
fn check(src: &SourceInfo, sources: &[SourceInfo], saved_root: &Path, to: &Path) -> Result<(), String> {
    if !to.is_dir() {
        return Err("That folder isn't there any more".into());
    }
    if Path::new(&src.path) == to {
        return Err(format!("“{}” is already set to that folder", src.name));
    }
    if Path::new(&src.path).starts_with(saved_root) {
        return Err("Saga saves its own sounds in that folder. To keep them somewhere else, change Saved sounds in Settings.".into());
    }
    for s in sources.iter().filter(|s| s.id != src.id) {
        let other = Path::new(&s.path);
        if other == to {
            return Err(format!("You've added that folder to your library as “{}”. Remove it from the library first, then try again.", s.name));
        }
        if to.starts_with(other) {
            return Err(format!("That folder is inside “{}”, which is already in your library", s.name));
        }
        if other.starts_with(to) {
            return Err(format!("“{}”, which is already in your library, is inside that folder", s.name));
        }
    }
    Ok(())
}

/// Looks for each of the folder's samples in the new place.
fn compare(db: &Db, src: &SourceInfo, names: &[String], to: &Path) -> Result<(Vec<RelinkedFile>, NewLocation), String> {
    let samples = db.files_under(src.id, None).map_err(|e| e.to_string())?;
    // What the next scan is going to read, under the names it's going to see.
    let there: HashMap<String, (PathBuf, Metadata)> =
        library_files(to, &src.excluded, names).filter_map(|(p, md)| Some((rel_path(to, &p)?, (p, md)))).collect();
    let mut others = None;
    let mut taken: HashSet<&Path> = HashSet::new();
    let mut files = Vec::with_capacity(samples.len());
    let (mut missing, mut same_size) = (0, 0);
    // Files with the very same name go first, so another spelling never takes one's place.
    let mut unmatched = Vec::new();
    for (path, (id, size, mtime, _)) in samples {
        let rel = rel_path(Path::new(&src.path), Path::new(&path)).ok_or("Couldn't read that folder's samples")?;
        match there.get(&rel) {
            Some((now, md)) => {
                taken.insert(now);
                same_size += usize::from(md.len() as i64 == size);
                files.push(file(id, now, to, md, size, mtime));
            }
            None => unmatched.push((id, rel, size, mtime)),
        }
    }
    for (id, rel, size, mtime) in unmatched {
        let expected = rel.split('/').fold(to.to_path_buf(), |p, seg| p.join(seg));
        let by_id = others.get_or_insert_with(|| by_file(&there));
        match spelled_differently(&expected, by_id).filter(|(now, _)| taken.insert(now)) {
            Some((now, md)) => {
                same_size += usize::from(md.len() as i64 == size);
                files.push(file(id, now, to, md, size, mtime));
            }
            None => {
                missing += 1;
                files.push(RelinkedFile { id, dir: rel_dir(to, &expected), name: stem(&expected), path: expected.to_string_lossy().to_string(), mtime });
            }
        }
    }
    // The odd file with a common name isn't enough to call it the same folder.
    if !files.is_empty() && same_size == 0 {
        return Err(format!("None of the samples in “{}” are in that folder. Choose the folder that holds the same files and subfolders.", src.name));
    }
    let found = files.len() - missing;
    Ok((files, NewLocation { changed: false, found, missing }))
}

/// A sample at its file's new place. A copy can get a new modified time, which is taken over so the next scan doesn't analyze
/// everything again. A file of another size was changed, and keeps the old one so that it is.
fn file(id: i64, now: &Path, to: &Path, md: &Metadata, size: i64, mtime: i64) -> RelinkedFile {
    let mtime = if md.len() as i64 == size { mtime_secs(md) } else { mtime };
    RelinkedFile { id, path: now.to_string_lossy().to_string(), dir: rel_dir(to, now), name: stem(now), mtime }
}

fn stem(p: &Path) -> String {
    p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()
}

type ByFile<'a> = HashMap<(u64, u64), (&'a Path, &'a Metadata)>;

/// The files in the new place by what tells one from another on a drive.
#[cfg(unix)]
fn by_file(there: &HashMap<String, (PathBuf, Metadata)>) -> ByFile<'_> {
    use std::os::unix::fs::MetadataExt;
    there.values().map(|(p, md)| ((md.dev(), md.ino()), (p.as_path(), md))).collect()
}

/// The file the drive finds under this path but lists under another spelling: Mac OS Extended drives keep "é" as an "e" and an
/// accent, and others don't. Scans compare paths byte for byte, so the library has to have the one that's listed.
#[cfg(unix)]
fn spelled_differently<'a>(expected: &Path, by_id: &ByFile<'a>) -> Option<(&'a Path, &'a Metadata)> {
    use std::os::unix::fs::MetadataExt;
    let md = std::fs::metadata(expected).ok()?;
    by_id.get(&(md.dev(), md.ino())).copied()
}

/// Windows lists files under the names they were made with.
#[cfg(not(unix))]
fn by_file(_there: &HashMap<String, (PathBuf, Metadata)>) -> ByFile<'_> {
    HashMap::new()
}

#[cfg(not(unix))]
fn spelled_differently<'a>(_expected: &Path, _by_id: &ByFile<'a>) -> Option<(&'a Path, &'a Metadata)> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Filters, KeyChange, QueryRequest, SampleRow, TempoChange};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    struct Lib {
        /// Where `dirs` really is: on a Mac the temporary folder is reached through a link, and the watcher reports the real path.
        root: PathBuf,
        _dirs: tempfile::TempDir,
        _data: tempfile::TempDir,
        db: Arc<Db>,
        ix: Arc<Indexer>,
        id: i64,
    }

    impl Lib {
        /// Packs with a kick, a loop and a hat, scanned and analyzed.
        fn new() -> Lib {
            let (dirs, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
            let root = dirs.path().canonicalize().unwrap();
            for (name, seconds) in [("Drums/Kick_Dusty.wav", 0.3), ("Loops/Bass_Loop_120_Am.wav", 2.0), ("Drums/Old/Hat.wav", 0.2)] {
                write_wav(&root.join("Packs").join(name), seconds);
            }
            let db = Arc::new(Db::open(&data.path().join("t.db")).unwrap());
            let ix = Indexer::start(db.clone(), Arc::new(|_, _| {}));
            let id = ix.add_source(&root.join("Packs").to_string_lossy(), &[]).unwrap();
            let lib = Lib { root, _dirs: dirs, _data: data, db, ix, id };
            lib.settle();
            lib
        }

        fn at(&self, rel: &str) -> PathBuf {
            self.root.join(rel)
        }

        /// Copies the packs by hand, with new modified times like some tools give.
        fn copy_to(&self, folder: &str) -> PathBuf {
            let (from, to) = (self.at("Packs"), self.at(folder));
            for (p, _) in library_files(&from, &[], &[]) {
                let dest = to.join(p.strip_prefix(&from).unwrap());
                std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
                std::fs::write(&dest, std::fs::read(&p).unwrap()).unwrap();
                let later = std::time::SystemTime::now() + Duration::from_secs(90);
                std::fs::File::options().write(true).open(&dest).unwrap().set_modified(later).unwrap();
            }
            to
        }

        fn change(&self, to: &Path, accept_missing: bool) -> Result<NewLocation, String> {
            let result = run(&self.db, &self.ix, &self.at("Saga"), self.id, &to.to_string_lossy(), accept_missing);
            self.settle();
            result
        }

        fn settle(&self) {
            let start = Instant::now();
            std::thread::sleep(Duration::from_millis(100));
            while !self.ix.is_idle() {
                assert!(start.elapsed() < Duration::from_secs(20), "indexing did not finish");
                std::thread::sleep(Duration::from_millis(50));
            }
            std::thread::sleep(Duration::from_millis(400));
        }

        fn rows(&self) -> Vec<SampleRow> {
            let request = QueryRequest { filters: Filters::default(), sort: "name".into(), desc: false, offset: 0, limit: 100, seed: 0 };
            self.db.query(&request).unwrap().rows
        }

        fn found(&self, text: &str) -> usize {
            let filters = Filters { text: text.into(), ..Default::default() };
            self.db.query(&QueryRequest { filters, sort: "name".into(), desc: false, offset: 0, limit: 100, seed: 0 }).unwrap().rows.len()
        }
    }

    fn write_wav(path: &Path, seconds: f32) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let spec = hound::WavSpec { channels: 1, sample_rate: 44100, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let mut w = hound::WavWriter::create(path, spec).unwrap();
        for i in 0..(44100.0 * seconds) as usize {
            w.write_sample(((i as f32 / 44100.0 * 220.0 * std::f32::consts::TAU).sin() * 12000.0) as i16).unwrap();
        }
        w.finalize().unwrap();
    }

    #[test]
    fn everything_about_a_sample_goes_along() {
        let lib = Lib::new();
        lib.ix.exclude_dir(lib.id, "Drums/Old").unwrap();
        lib.settle();
        let before = lib.rows();
        let (bass, kick) = (before[0].clone(), before[1].clone());
        lib.db.set_favorite(&[kick.id], true).unwrap();
        lib.db.set_user_values(&[bass.id], Some(&TempoChange::Bpm { bpm: 90.0 }), Some(&KeyChange::NoKey)).unwrap();
        let coll = lib.db.create_collection("Set", "#fff").unwrap();
        lib.db.add_to_collection(coll, &[kick.id]).unwrap();
        // Would be cleared if the file were analyzed again.
        let description = lib.db.description_counts().unwrap();

        let to = lib.copy_to("SSD/Sample Packs");
        let done = lib.change(&to, false).unwrap();
        assert_eq!(done, NewLocation { changed: true, found: 2, missing: 0 });
        let after = lib.rows();
        assert_eq!(after.iter().map(|r| r.id).collect::<Vec<_>>(), [bass.id, kick.id]);
        assert_eq!(Path::new(&after[1].path), to.join("Drums").join("Kick_Dusty.wav"));
        assert!(after[1].favorite && after.iter().all(|r| r.status == 1 && r.online));
        assert_eq!((after[0].bpm, after[0].peaks.clone()), (Some(90.0), bass.peaks));
        assert_eq!(lib.db.collections().unwrap()[0].count, 1);
        assert_eq!(lib.db.description_counts().unwrap(), description);
        let src = lib.db.source(lib.id).unwrap().unwrap();
        assert_eq!((src.name.as_str(), Path::new(&src.path), src.excluded.clone()), ("Sample Packs", to.as_path(), vec!["Drums/Old".to_string()]));
        // Found by the folder's new name, and no longer by its old one alone.
        assert_eq!((lib.found("sample dusty"), lib.found("bass")), (1, 1));

        // The files the user copied from were only read, and what happens to them doesn't matter any more.
        assert!(lib.at("Packs/Drums/Kick_Dusty.wav").exists());
        std::fs::remove_dir_all(lib.at("Packs")).unwrap();
        // The new place is watched.
        write_wav(&to.join("Drums/Snare_New.wav"), 0.2);
        let start = Instant::now();
        while lib.rows().len() < 3 {
            assert!(start.elapsed() < Duration::from_secs(20), "the new folder isn't watched");
            std::thread::sleep(Duration::from_millis(100));
        }
        assert!(lib.rows()[1].favorite);
    }

    #[test]
    fn works_for_a_folder_that_was_moved_already() {
        let lib = Lib::new();
        let kick = lib.rows().iter().find(|r| r.name == "Kick_Dusty").unwrap().id;
        lib.db.set_favorite(&[kick], true).unwrap();
        let to = lib.at("SSD");
        std::fs::rename(lib.at("Packs"), &to).unwrap();
        lib.ix.rescan(lib.id);
        lib.settle();
        assert!(!lib.db.source(lib.id).unwrap().unwrap().online);
        assert_eq!(lib.change(&to, false).unwrap(), NewLocation { changed: true, found: 3, missing: 0 });
        assert!(lib.db.source(lib.id).unwrap().unwrap().online);
        assert!(lib.rows().iter().any(|r| r.id == kick && r.favorite && r.online));
    }

    #[test]
    fn samples_that_arent_there_leave_only_when_agreed() {
        let lib = Lib::new();
        let to = lib.copy_to("SSD");
        std::fs::remove_file(to.join("Drums/Kick_Dusty.wav")).unwrap();
        // Changed since: still the same sample.
        write_wav(&to.join("Drums/Old/Hat.wav"), 0.5);
        let before: Vec<_> = lib.rows().iter().map(|r| (r.id, r.path.clone())).collect();
        assert_eq!(lib.change(&to, false).unwrap(), NewLocation { changed: false, found: 2, missing: 1 });
        assert_eq!(lib.rows().iter().map(|r| (r.id, r.path.clone())).collect::<Vec<_>>(), before);
        let hat = lib.rows().iter().find(|r| r.name == "Hat").unwrap().id;

        assert_eq!(lib.change(&to, true).unwrap(), NewLocation { changed: true, found: 2, missing: 1 });
        let rows = lib.rows();
        assert_eq!(rows.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), ["Bass_Loop_120_Am", "Hat"]);
        assert_eq!(rows[1].id, hat);
        assert!((rows[1].duration.unwrap() - 0.5).abs() < 0.01, "a changed file is analyzed again");
    }

    #[test]
    fn a_folder_inside_the_old_one_can_take_over() {
        // "Packs" was copied into itself, so a sample's new path is one another sample had.
        let lib = Lib::new();
        let to = lib.at("Packs/Copy");
        for (p, _) in library_files(&lib.at("Packs"), &[], &[]).collect::<Vec<_>>() {
            let dest = to.join(p.strip_prefix(lib.at("Packs")).unwrap());
            std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
            std::fs::copy(&p, &dest).unwrap();
        }
        lib.ix.rescan(lib.id);
        lib.settle();
        assert_eq!(lib.rows().len(), 6);
        assert_eq!(lib.change(&to, true).unwrap(), NewLocation { changed: true, found: 3, missing: 3 });
        assert_eq!(lib.rows().len(), 3);
    }

    /// Mac drives find a file by either spelling of an accented name, and list it by the one it has.
    #[cfg(target_os = "macos")]
    #[test]
    fn accents_spelled_another_way_still_match() {
        let lib = Lib::new();
        write_wav(&lib.at("Packs/Caf\u{e9}/Cr\u{e8}me.wav"), 0.3);
        lib.ix.rescan(lib.id);
        lib.settle();
        let creme = lib.rows().iter().find(|r| r.name.starts_with("Cr")).unwrap().id;
        let to = lib.copy_to("SSD");
        std::fs::remove_dir_all(to.join("Caf\u{e9}")).unwrap();
        std::fs::create_dir(to.join("Cafe\u{301}")).unwrap();
        std::fs::copy(lib.at("Packs/Caf\u{e9}/Cr\u{e8}me.wav"), to.join("Cafe\u{301}/Cre\u{300}me.wav")).unwrap();
        assert_eq!(lib.change(&to, false).unwrap(), NewLocation { changed: true, found: 4, missing: 0 });
        let row = lib.rows().into_iter().find(|r| r.id == creme).expect("kept by the scan after it");
        assert_eq!((row.name.as_str(), row.dir.as_str()), ("Cre\u{300}me", "Cafe\u{301}"));
    }

    #[test]
    fn refuses_places_that_make_no_sense() {
        let lib = Lib::new();
        let refused = |to: &Path| lib.change(to, true).unwrap_err();
        assert!(refused(&lib.at("Gone")).contains("isn't there"));
        assert!(refused(&lib.at("Packs/")).contains("already set"));
        // The wrong folder, even with a file of the same name in the same place.
        write_wav(&lib.at("Wrong/Drums/Kick_Dusty.wav"), 1.0);
        write_wav(&lib.at("Wrong/Other.wav"), 0.2);
        assert!(refused(&lib.at("Wrong")).contains("None of the samples in “Packs”"));

        // Folders the library already reads.
        let to = lib.copy_to("SSD/Packs");
        let other = lib.ix.add_source(&to.to_string_lossy(), &[]).unwrap();
        lib.settle();
        assert!(refused(&to).contains("Remove it from the library first"));
        assert!(refused(&to.join("Drums")).contains("is inside “Packs”"));
        assert!(refused(&lib.at("SSD")).contains("is inside that folder"));
        lib.ix.remove_source(other).unwrap();

        // Saga's own folders move with Saved sounds in Settings.
        let sources = lib.db.sources().unwrap();
        let own = SourceInfo { path: lib.at("Saga/Recordings").to_string_lossy().to_string(), ..sources[0].clone() };
        assert!(check(&own, &sources, &lib.at("Saga"), &to).unwrap_err().contains("Saved sounds"));
        assert_eq!(Path::new(&lib.db.source(lib.id).unwrap().unwrap().path), lib.at("Packs"));
        assert_eq!(lib.rows().len(), 3, "nothing has changed");
    }
}
