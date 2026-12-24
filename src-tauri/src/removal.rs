//! Moving samples' files to the Trash. Only ever run when the user asks, after a dialog that says what's at stake.
//!
//! It takes two steps, so Undo can bring back everything about a sample: `Db::hold_for_trash` hides the samples while
//! their files stay where they are, and `trash` moves the files once the time for Undo is up. Only samples on hold ever
//! go, and quitting before then leaves them all in the library (`Db::open` lets go of them). Nothing is deleted for
//! good: a file the Trash won't take stays where it is, and its sample comes back.

use crate::db::{Db, HeldFile};
use crate::indexer::Indexer;
use crate::rename::sidecar;
use crate::render::{self, TrashError};
use serde::Serialize;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

/// What happened to the files that were due to go.
#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashResult {
    pub trashed: usize,
    /// Names of the samples whose files the Trash wouldn't take. They're back in the library.
    pub failed: Vec<String>,
}

/// Files refused in a row before giving up on the rest: their drive has no Trash.
const MAX_REFUSED: usize = 8;

/// Moves the files of these samples to the Trash, with Ableton's analysis files, and takes the samples out of the
/// library. Samples that aren't on hold are left alone.
pub fn trash(db: &Db, indexer: &Indexer, ids: &[i64]) -> Result<TrashResult, String> {
    // The folder watcher would look at each file as it goes; once is enough, when they've all gone.
    let _hold = indexer.hold_rescans();
    trash_with(db, ids, render::send_to_trash)
}

fn trash_with(db: &Db, ids: &[i64], send: impl Fn(&[PathBuf]) -> Result<(), TrashError>) -> Result<TrashResult, String> {
    let held = db.held_for_trash(ids).map_err(|e| e.to_string())?;
    let files: Vec<PathBuf> = held.iter().filter(|h| connected(h)).map(|h| PathBuf::from(&h.path)).filter(|p| !is_gone(p)).collect();
    send_all(&files, &send);

    // The Trash can take some files and refuse others, so look at what's actually gone. When a drive was unplugged
    // meanwhile, everything on it looks gone: those samples stay, with their favorites and tags.
    let (gone, stayed): (Vec<HeldFile>, Vec<HeldFile>) = held.into_iter().partition(|h| is_gone(Path::new(&h.path)) && connected(h));
    let ids_of = |list: &[HeldFile]| list.iter().map(|h| h.id).collect::<Vec<_>>();
    db.delete_ids(&ids_of(&gone)).map_err(|e| e.to_string())?;
    db.release_held(&ids_of(&stayed)).map_err(|e| e.to_string())?;

    // Ableton's analysis files follow the samples that went. It makes a new one if one of these stays behind.
    let sidecars: Vec<PathBuf> = gone.iter().map(|h| sidecar(Path::new(&h.path))).filter(|p| p.is_file()).collect();
    send_all(&sidecars, &send);
    Ok(TrashResult { trashed: gone.len(), failed: stayed.into_iter().map(|h| h.name).collect() })
}

/// Sends files to the Trash, and does its best for the others when it can't take one of them.
fn send_all(files: &[PathBuf], send: &impl Fn(&[PathBuf]) -> Result<(), TrashError>) {
    if files.is_empty() {
        return;
    }
    if cfg!(windows) {
        send_in_halves(files, send);
    } else {
        send_then_each(files, send);
    }
}

/// For Windows, which lists all the files before it moves any: one it can't open, such as one whose path is too long, keeps the
/// whole list from going. Halving the list finds that file and lets the rest go in as few goes as possible, because on a drive
/// without a Recycle Bin Windows asks each time whether to delete for good. Returns whether to go on with the other files.
fn send_in_halves(files: &[PathBuf], send: &impl Fn(&[PathBuf]) -> Result<(), TrashError>) -> bool {
    let Err(e) = send(files) else { return true };
    // It did start on them, and tried every one. When none went, the answer was no, and it isn't asked again.
    let some_went = files.iter().any(|f| is_gone(f));
    if e.settled || some_went {
        eprintln!("saga: some files didn't go to the Trash: {}", e.message);
        return some_went;
    }
    if let [file] = files {
        eprintln!("saga: {} can't go to the Trash: {}", file.display(), e.message);
        return true;
    }
    let (first, second) = files.split_at(files.len() / 2);
    send_in_halves(first, send) && send_in_halves(second, send)
}

/// For macOS, where the first file it can't take stops the ones after it: those get a try of their own.
fn send_then_each(files: &[PathBuf], send: &impl Fn(&[PathBuf]) -> Result<(), TrashError>) {
    let Err(e) = send(files) else { return };
    eprintln!("saga: some files didn't go to the Trash: {}", e.message);
    let mut refused = 0;
    for f in files.iter().filter(|f| !is_gone(f)) {
        refused = if send(std::slice::from_ref(f)).is_ok() { 0 } else { refused + 1 };
        if refused >= MAX_REFUSED {
            return;
        }
    }
}

/// Whether the sample's library folder is there, so a file missing from it really is gone.
fn connected(h: &HeldFile) -> bool {
    Path::new(&h.root).is_dir()
}

fn is_gone(p: &Path) -> bool {
    matches!(std::fs::symlink_metadata(p), Err(e) if e.kind() == ErrorKind::NotFound)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::ScannedFile;
    use std::cell::RefCell;

    fn refused(message: impl Into<String>, settled: bool) -> Result<(), TrashError> {
        Err(TrashError { message: message.into(), settled })
    }

    /// A library folder with these files, and a pretend Trash: a folder next to it.
    struct Lib {
        dir: tempfile::TempDir,
        db: Db,
        source: i64,
        ids: Vec<i64>,
    }

    impl Lib {
        fn new(names: &[&str]) -> Lib {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path().join("Library");
            std::fs::create_dir_all(&root).unwrap();
            std::fs::create_dir_all(dir.path().join("Trash")).unwrap();
            let db = Db::open(&dir.path().join("t.db")).unwrap();
            let source = db.add_source(&root.to_string_lossy()).unwrap();
            let files: Vec<ScannedFile> = names
                .iter()
                .map(|n| {
                    let path = root.join(format!("{n}.wav"));
                    std::fs::write(&path, n).unwrap();
                    ScannedFile {
                        path: path.to_string_lossy().to_string(),
                        dir: String::new(),
                        name: n.to_string(),
                        ext: "wav".into(),
                        size: 100,
                        mtime: 1,
                        created: Some(1),
                        existing: None,
                    }
                })
                .collect();
            db.upsert_files(source, "Library", &files).unwrap();
            let ids = files.iter().map(|f| db.id_for_path(&f.path).unwrap().unwrap()).collect();
            Lib { dir, db, source, ids }
        }

        fn file(&self, name: &str) -> PathBuf {
            self.dir.path().join("Library").join(name)
        }

        fn trashed(&self) -> Vec<String> {
            let mut names: Vec<String> =
                std::fs::read_dir(self.dir.path().join("Trash")).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
            names.sort();
            names
        }

        /// Stands in for the system's Trash: stops at the first file it refuses, as macOS does.
        fn send<'a>(&'a self, refuse: &'a [&'a str]) -> impl Fn(&[PathBuf]) -> Result<(), TrashError> + 'a {
            move |paths| {
                for p in paths {
                    let name = p.file_name().unwrap().to_string_lossy().to_string();
                    if refuse.iter().any(|r| name.starts_with(r)) {
                        return refused(format!("{name} is locked"), false);
                    }
                    std::fs::rename(p, self.dir.path().join("Trash").join(name)).unwrap();
                }
                Ok(())
            }
        }

        fn shown(&self) -> i64 {
            self.db.source(self.source).unwrap().unwrap().count
        }
    }

    #[test]
    fn only_samples_on_hold_go() {
        let lib = Lib::new(&["Kick", "Snare", "Hat"]);
        std::fs::write(lib.file("Kick.wav.asd"), "asd").unwrap();
        // Not on hold: nothing moves, whatever is asked.
        assert_eq!(trash_with(&lib.db, &lib.ids, lib.send(&[])).unwrap(), TrashResult::default());
        assert_eq!((lib.trashed().len(), lib.shown()), (0, 3));

        assert_eq!(lib.db.hold_for_trash(&lib.ids[..2]).unwrap(), lib.ids[..2]);
        assert_eq!(lib.shown(), 1);
        // Undone for one of them: its file stays, though it was asked for.
        lib.db.release_held(&lib.ids[1..2]).unwrap();
        assert_eq!(trash_with(&lib.db, &lib.ids, lib.send(&[])).unwrap(), TrashResult { trashed: 1, failed: vec![] });
        assert_eq!(lib.trashed(), ["Kick.wav", "Kick.wav.asd"]);
        assert!(lib.file("Snare.wav").exists() && lib.file("Hat.wav").exists());
        assert!(lib.db.sample(lib.ids[0]).unwrap().is_none());
        assert_eq!(lib.shown(), 2);
    }

    #[test]
    fn a_file_the_trash_refuses_stays_and_the_rest_still_go() {
        let lib = Lib::new(&["Kick", "Locked", "Snare"]);
        lib.db.set_favorite(&lib.ids, true).unwrap();
        std::fs::write(lib.file("Locked.wav.asd"), "asd").unwrap();
        lib.db.hold_for_trash(&lib.ids).unwrap();
        assert_eq!(trash_with(&lib.db, &lib.ids, lib.send(&["Locked"])).unwrap(), TrashResult { trashed: 2, failed: vec!["Locked".into()] });
        assert_eq!(lib.trashed(), ["Kick.wav", "Snare.wav"]);
        // Back in the library, as it was, with its analysis file.
        assert!(lib.file("Locked.wav").exists() && lib.file("Locked.wav.asd").exists());
        assert!(lib.db.sample(lib.ids[1]).unwrap().unwrap().favorite);
        assert_eq!(lib.shown(), 1);
    }

    #[test]
    fn a_drive_without_a_trash_is_given_up_on() {
        let names: Vec<String> = (0..50).map(|i| format!("Hit {i:02}")).collect();
        let lib = Lib::new(&names.iter().map(String::as_str).collect::<Vec<_>>());
        lib.db.hold_for_trash(&lib.ids).unwrap();
        let calls = RefCell::new(0);
        let r = trash_with(&lib.db, &lib.ids, |_| {
            *calls.borrow_mut() += 1;
            refused("no Trash here", false)
        })
        .unwrap();
        assert_eq!((r.trashed, r.failed.len(), lib.shown()), (0, 50, 50));
        assert!(*calls.borrow() <= 1 + MAX_REFUSED);
    }

    /// Files in a folder, and Windows' Recycle Bin: `unopened` ones stop the list before anything moves, `locked` ones stay
    /// while the rest go. Returns the names that are left, and how many times it was asked.
    fn windows_trash(names: &[&str], unopened: &[&str], locked: &[&str]) -> (Vec<String>, usize) {
        let dir = tempfile::tempdir().unwrap();
        let files: Vec<PathBuf> = names.iter().map(|n| dir.path().join(n)).collect();
        for f in &files {
            std::fs::write(f, "x").unwrap();
        }
        let is_in = |p: &PathBuf, list: &[&str]| list.iter().any(|n| p.ends_with(n));
        let calls = RefCell::new(0);
        send_in_halves(&files, &|paths: &[PathBuf]| {
            *calls.borrow_mut() += 1;
            if paths.iter().any(|p| is_in(p, unopened)) {
                return refused("the path is too long", false);
            }
            let (stay, go): (Vec<&PathBuf>, Vec<&PathBuf>) = paths.iter().partition(|p| is_in(p, locked));
            go.iter().for_each(|p| std::fs::remove_file(p).unwrap());
            if stay.is_empty() { Ok(()) } else { refused("some operations were aborted", true) }
        });
        let calls = *calls.borrow();
        (files.iter().filter(|f| f.exists()).map(|f| f.file_name().unwrap().to_string_lossy().to_string()).collect(), calls)
    }

    #[test]
    fn on_windows_a_file_it_cannot_open_does_not_keep_the_rest() {
        let names: Vec<String> = (0..200).map(|i| format!("Hit {i:03}.wav")).collect();
        let names: Vec<&str> = names.iter().map(String::as_str).collect();
        // Everything in one go when nothing is wrong.
        assert_eq!(windows_trash(&names, &[], &[]), (vec![], 1));
        let (left, calls) = windows_trash(&names, &["Hit 077.wav"], &[]);
        assert_eq!(left, ["Hit 077.wav"]);
        assert!(calls <= 17, "asked {calls} times");
        // A locked file in one half doesn't keep the other half, and a whole folder of paths that are too long is only itself.
        assert_eq!(windows_trash(&names, &["Hit 077.wav"], &["Hit 010.wav"]).0, ["Hit 010.wav", "Hit 077.wav"]);
        assert_eq!(windows_trash(&names, &names[20..60], &[]).0, names[20..60]);
        // Saying no to deleting for good is an answer for all of them.
        assert_eq!(windows_trash(&names, &[], &names), (names.iter().map(|n| n.to_string()).collect(), 1));
    }

    #[test]
    fn samples_on_a_drive_that_went_away_are_kept() {
        let lib = Lib::new(&["Kick"]);
        lib.db.set_favorite(&lib.ids, true).unwrap();
        lib.db.hold_for_trash(&lib.ids).unwrap();
        let away = lib.dir.path().join("Unplugged");
        std::fs::rename(lib.dir.path().join("Library"), &away).unwrap();
        assert_eq!(trash_with(&lib.db, &lib.ids, lib.send(&[])).unwrap(), TrashResult { trashed: 0, failed: vec!["Kick".into()] });
        assert!(away.join("Kick.wav").exists());
        assert!(lib.db.sample(lib.ids[0]).unwrap().unwrap().favorite);
    }
}
