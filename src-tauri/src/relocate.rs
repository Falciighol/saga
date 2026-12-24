//! Moving samples' files to another folder of the library. Only ever run when the user asks, from the Move dialog, and
//! every move can be undone by moving back.
//!
//! A file moves with a single rename on its own drive, so it's never copied and never half there. Nothing is written over:
//! a name that's taken stays taken, and the file stays where it was with the reason. The library follows right behind the
//! files, a batch at a time, and a batch it can't store goes back. Each sample keeps its id, and with it everything Saga
//! knows about it.

use crate::db::{Db, MovedFile};
use crate::indexer::{readable_dir, readable_dirs, Indexer};
use crate::model::{MoveOutcome, MoveRequest, MoveResult, MoveTarget, Place, PlannedMove, SampleRow, SourceInfo};
use crate::rename::{file_name, move_file, sidecar, valid_name};
use std::collections::{HashMap, HashSet};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

/// Files that move before the library is told. Small, so losing power half-way leaves few files for a scan to find again.
const BATCH: usize = 50;

const OTHER_DRIVE: &str = "It's on another drive";
const TAKEN: &str = "That folder already has a file with this name";

/// Which drive a file or folder is on. A move within one is instant; between two it would be a copy.
#[cfg(unix)]
fn drive_of(p: &Path) -> Option<u64> {
    std::os::unix::fs::MetadataExt::dev(&std::fs::metadata(p).ok()?).into()
}

#[cfg(not(unix))]
fn drive_of(p: &Path) -> Option<String> {
    match p.components().next() {
        Some(std::path::Component::Prefix(prefix)) => Some(prefix.as_os_str().to_string_lossy().to_lowercase()),
        _ => None,
    }
}

/// Every library folder with the folders inside it, for picking where these samples go. The folders come from the drive, so
/// an empty one is there too. A library folder none of the samples can move to says why instead.
pub fn targets(db: &Db, names: &[String], ids: &[i64]) -> Result<Vec<MoveTarget>, String> {
    let rows = db.samples_by_ids(ids).map_err(|e| e.to_string())?;
    let folders: HashSet<&Path> = rows.iter().filter(|r| r.online).filter_map(|r| Path::new(&r.path).parent()).collect();
    let drives: HashSet<_> = folders.into_iter().filter_map(drive_of).collect();
    let sources = db.sources().map_err(|e| e.to_string())?;
    Ok(sources
        .into_iter()
        .map(|s| {
            let root = Path::new(&s.path);
            let unavailable = if !s.online || !root.is_dir() {
                Some("Not connected".to_string())
            } else if !drive_of(root).is_some_and(|d| drives.contains(&d)) {
                Some("On another drive".to_string())
            } else {
                None
            };
            let dirs = if unavailable.is_none() { readable_dirs(root, &s.excluded, names) } else { Vec::new() };
            MoveTarget { source_id: s.id, name: s.name, dirs, unavailable }
        })
        .collect())
}

/// The library folders as they are now, and the folder names left out of all of them.
struct Library<'a> {
    sources: Vec<SourceInfo>,
    names: &'a [String],
}

impl<'a> Library<'a> {
    fn load(db: &Db, names: &'a [String]) -> Result<Library<'a>, String> {
        Ok(Library { sources: db.sources().map_err(|e| e.to_string())?, names })
    }

    /// Where a place is on disk, and its folder as the library stores it. Only folders a scan reads are allowed: in any
    /// other, the samples would leave the library.
    fn locate(&self, place: &Place) -> Result<(PathBuf, String), String> {
        let src = self.sources.iter().find(|s| s.id == place.source_id).ok_or("That folder is no longer in the library")?;
        let dir = readable_dir(&place.dir, &src.excluded, self.names)?;
        let root = PathBuf::from(&src.path);
        if !root.is_dir() {
            return Err("That folder's drive isn't connected".into());
        }
        let path = dir.split('/').filter(|s| !s.is_empty()).fold(root, |p, seg| p.join(seg));
        Ok((path, dir))
    }

    /// The folder a move would make, checked but not made: its place, and the folder it goes in.
    fn new_folder(&self, within: &Place, name: &str) -> Result<(PathBuf, Place), String> {
        let name = valid_name(name).map_err(|e| e.replace("The new name is empty", "The new folder needs a name"))?;
        let (parent, dir) = self.locate(within)?;
        let place = Place { source_id: within.source_id, dir: if dir.is_empty() { name.clone() } else { format!("{dir}/{name}") } };
        let (path, _) = self.locate(&place)?;
        if !parent.is_dir() {
            return Err("That folder isn't there any more".into());
        }
        if path.exists() {
            return Err(format!("There's already a folder called {name} here"));
        }
        Ok((parent, place))
    }

    /// The sample's file, when it can move to a folder on `drive`; otherwise why not.
    fn movable(&self, row: &SampleRow, folder: &Path) -> Result<PathBuf, String> {
        if !self.sources.iter().any(|s| s.id == row.source_id) {
            return Err("Save this take first".into());
        }
        if !row.online {
            return Err("Its drive isn't connected".into());
        }
        let from = PathBuf::from(&row.path);
        let Ok(md) = std::fs::symlink_metadata(&from) else { return Err("The file isn't there any more".into()) };
        if md.is_symlink() {
            return Err("It's a link to a file somewhere else".into());
        }
        if drive_of(&from) != drive_of(folder) {
            return Err(OTHER_DRIVE.into());
        }
        Ok(from)
    }
}

/// `name` with the file's own extension, exactly as it was ("WAV" stays "WAV").
fn with_name(from: &Path, name: &str) -> String {
    match from.extension() {
        _ if from.file_stem().is_some_and(|s| s.to_string_lossy() == name) => file_name(from),
        Some(ext) => format!("{name}.{}", ext.to_string_lossy()),
        None => name.to_string(),
    }
}

/// What moving these samples to a folder would do, without doing it: the name each file gets, and why some can't go. With
/// `new_folder`, they'd go to a new folder of that name inside it. With `number`, a file whose name is taken gets the next free
/// number ("Kick 2"). An error is about the folder itself.
pub fn plan(db: &Db, names: &[String], ids: &[i64], to: &Place, new_folder: Option<&str>, number: bool) -> Result<Vec<PlannedMove>, String> {
    let lib = Library::load(db, names)?;
    // A new folder isn't there yet, so its drive is the one it's going to be on.
    let (folder, on_drive, place) = match new_folder {
        Some(name) => {
            let (parent, place) = lib.new_folder(to, name)?;
            (lib.locate(&place)?.0, parent, place)
        }
        None => {
            let (path, dir) = lib.locate(to)?;
            if !path.is_dir() {
                return Err("That folder isn't there any more".into());
            }
            (path.clone(), path, Place { source_id: to.source_id, dir })
        }
    };
    let rows: HashMap<i64, SampleRow> = db.samples_by_ids(ids).map_err(|e| e.to_string())?.into_iter().map(|r| (r.id, r)).collect();
    // Names promised to files that go before, ignoring case as macOS and Windows drives do.
    let mut claimed: HashSet<String> = HashSet::new();
    let mut out = Vec::with_capacity(ids.len());
    for &id in ids {
        let Some(row) = rows.get(&id) else { continue };
        let mut p = PlannedMove { id, from: row.name.clone(), to: row.name.clone(), ext: row.ext.clone(), problem: None, taken: false, here: false };
        if row.source_id == place.source_id && row.dir == place.dir {
            p.here = true;
            out.push(p);
            continue;
        }
        match lib.movable(row, &on_drive) {
            Err(why) => p.problem = Some(why),
            Ok(from) => {
                let free = |name: &str, claimed: &HashSet<String>| {
                    let file = with_name(&from, name);
                    !claimed.contains(&file.to_lowercase()) && !folder.join(file).exists()
                };
                p.taken = !free(&p.to, &claimed);
                if p.taken && number {
                    p.to = (2..).map(|n| format!("{} {n}", row.name)).find(|name| free(name, &claimed)).unwrap_or_default();
                } else if p.taken {
                    let clash = claimed.contains(&file_name(&from).to_lowercase());
                    p.problem = Some(if clash { "Another file you're moving has the same name" } else { TAKEN }.into());
                }
                if p.problem.is_none() {
                    claimed.insert(with_name(&from, &p.to).to_lowercase());
                }
            }
        }
        out.push(p);
    }
    Ok(out)
}

/// Moves the files of these samples, with Ableton's analysis files, and points the library at where they are now.
/// `new_folder` is made first. One outcome per request, in order, with where the sample was, to undo with.
pub fn run(db: &Db, indexer: &Indexer, moves: &[MoveRequest], new_folder: Option<&Place>) -> Result<MoveResult, String> {
    // The folder watcher would see a file gone from one folder before the library knows it's in the other.
    let _hold = indexer.hold_rescans();
    run_with(db, &indexer.excluded_names(), moves, new_folder, |files| db.move_samples(files).map_err(|e| e.to_string()))
}

/// Takes a move back: the files return to where they were, and the folder made for them goes if nothing else is in it.
pub fn undo(db: &Db, indexer: &Indexer, moves: &[MoveRequest], made: Option<&Place>) -> Result<MoveResult, String> {
    let _hold = indexer.hold_rescans();
    let names = indexer.excluded_names();
    let result = run_with(db, &names, moves, None, |files| db.move_samples(files).map_err(|e| e.to_string()))?;
    if let Some((path, _)) = made.and_then(|place| Library::load(db, &names).ok()?.locate(place).ok()) {
        remove_if_empty(&path);
    }
    Ok(result)
}

/// Removes a folder Saga made. The system refuses when there's anything in it, and then it stays.
fn remove_if_empty(folder: &Path) {
    let _ = std::fs::remove_dir(folder);
}

/// A file that has moved, and what it takes to put it back.
struct Moved {
    /// Which request it was.
    index: usize,
    from: PathBuf,
    to: PathBuf,
    /// Whether Ableton's analysis file came along.
    asd: bool,
    stored: MovedFile,
}

impl Moved {
    /// Moves the file back, for when the library couldn't be told. Returns why the sample didn't move.
    fn put_back(&self, why: &str) -> String {
        if self.asd {
            let _ = move_file(&sidecar(&self.to), &sidecar(&self.from));
        }
        match move_file(&self.to, &self.from) {
            Ok(()) => why.to_string(),
            Err(e) => format!("{why}. The file is at {} now, and couldn't go back: {e}", self.to.display()),
        }
    }
}

fn run_with(
    db: &Db,
    names: &[String],
    moves: &[MoveRequest],
    new_folder: Option<&Place>,
    store: impl Fn(&[MovedFile]) -> Result<(), String>,
) -> Result<MoveResult, String> {
    let lib = Library::load(db, names)?;
    let ids: Vec<i64> = moves.iter().map(|m| m.id).collect();
    let rows: HashMap<i64, SampleRow> = db.samples_by_ids(&ids).map_err(|e| e.to_string())?.into_iter().map(|r| (r.id, r)).collect();
    let mut moves = moves.to_vec();
    let mut made = match new_folder {
        Some(place) => Some(make_folder(&lib, place)?),
        None => None,
    };
    if let (Some(asked), Some((_, place))) = (new_folder, &made) {
        for m in moves.iter_mut().filter(|m| m.source_id == asked.source_id && m.dir == asked.dir) {
            m.dir.clone_from(&place.dir);
        }
    }

    let mut outcomes: Vec<MoveOutcome> = Vec::with_capacity(moves.len());
    for chunk in moves.chunks(BATCH) {
        let mut done: Vec<Moved> = Vec::new();
        for m in chunk {
            let index = outcomes.len();
            let row = rows.get(&m.id);
            let error = match row.ok_or_else(|| "No longer in the library".to_string()).and_then(|row| move_one(&lib, row, m, index)) {
                Ok(moved) => {
                    done.push(moved);
                    None
                }
                Err(e) => Some(e),
            };
            outcomes.push(MoveOutcome {
                id: m.id,
                source_id: row.map_or(m.source_id, |r| r.source_id),
                dir: row.map(|r| r.dir.clone()).unwrap_or_default(),
                name: row.map(|r| r.name.clone()).unwrap_or_default(),
                error,
            });
        }
        let files: Vec<MovedFile> = done.iter().map(|d| d.stored.clone()).collect();
        if let Err(e) = store(&files) {
            // The library still has the old places, so the files go back to them.
            for d in done.iter().rev() {
                outcomes[d.index].error = Some(d.put_back(&e));
            }
        }
    }
    if outcomes.iter().all(|o| o.error.is_some()) {
        made = made.filter(|(path, _)| {
            remove_if_empty(path);
            path.exists()
        });
    }
    Ok(MoveResult { outcomes, made_folder: made.map(|(_, place)| place) })
}

/// Makes the folder the files go to, inside one that's there already. Returns where it is, the way a scan is going to find it.
fn make_folder(lib: &Library, place: &Place) -> Result<(PathBuf, Place), String> {
    let (within, name) = place.dir.rsplit_once('/').unwrap_or(("", &place.dir));
    let (parent, place) = lib.new_folder(&Place { source_id: place.source_id, dir: within.to_string() }, name)?;
    let (path, dir) = lib.locate(&place)?;
    std::fs::create_dir(&path).map_err(|e| format!("Couldn't make the folder: {e}"))?;
    let asked = file_name(&path);
    let name = name_on_drive(&path).unwrap_or_else(|| asked.clone());
    let dir = format!("{}{name}", dir.strip_suffix(&asked).unwrap_or_default());
    Ok((parent.join(&name), Place { source_id: place.source_id, dir }))
}

/// The name a folder is listed under, which isn't always the one it was made with: Mac OS Extended drives keep "é" as an "e" and
/// an accent. The library has to store it that way too, or the next scan would take the files in it for new ones, and drop the
/// samples with their favorites and tags.
#[cfg(unix)]
fn name_on_drive(folder: &Path) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    let inode = std::fs::symlink_metadata(folder).ok()?.ino();
    let mut same = None;
    for entry in std::fs::read_dir(folder.parent()?).ok()?.flatten() {
        if Some(entry.file_name().as_os_str()) == folder.file_name() {
            return Some(file_name(folder));
        }
        if entry.metadata().is_ok_and(|md| md.is_dir() && md.ino() == inode) {
            same = Some(entry.file_name().to_string_lossy().to_string());
        }
    }
    same
}

/// Windows lists a folder under the name it was made with.
#[cfg(not(unix))]
fn name_on_drive(folder: &Path) -> Option<String> {
    Some(file_name(folder))
}

fn move_one(lib: &Library, row: &SampleRow, m: &MoveRequest, index: usize) -> Result<Moved, String> {
    let (folder, dir) = lib.locate(&Place { source_id: m.source_id, dir: m.dir.clone() })?;
    if !folder.is_dir() {
        return Err("That folder isn't there any more".into());
    }
    let from = lib.movable(row, &folder)?;
    // A name it already has is fine, however odd: only a new one has to work on both macOS and Windows.
    let name = if m.name == row.name { m.name.clone() } else { valid_name(&m.name)? };
    let to = folder.join(with_name(&from, &name));
    if to == from {
        return Err("It's already there".into());
    }
    move_file(&from, &to).map_err(|e| match e.kind() {
        ErrorKind::AlreadyExists => TAKEN.to_string(),
        ErrorKind::CrossesDevices => OTHER_DRIVE.to_string(),
        _ => e.to_string(),
    })?;
    // The analysis file comes along when it can; Ableton makes a new one otherwise.
    let asd = sidecar(&from);
    let asd = asd.is_file() && move_file(&asd, &sidecar(&to)).is_ok();
    let stored = MovedFile { id: row.id, source_id: m.source_id, path: to.to_string_lossy().to_string(), dir, name };
    Ok(Moved { index, from, to, asd, stored })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::ScannedFile;

    /// Two library folders with these files in them ("Kicks/A.wav"), indexed except `.asd` files. Each file holds its own path.
    struct Lib {
        dir: tempfile::TempDir,
        db: Db,
        packs: i64,
        mine: i64,
    }

    impl Lib {
        fn new(packs: &[&str], mine: &[&str]) -> Lib {
            let dir = tempfile::tempdir().unwrap();
            let db = Db::open(&dir.path().join("t.db")).unwrap();
            let mut ids = Vec::new();
            for (name, files) in [("Packs", packs), ("Mine", mine)] {
                let root = dir.path().join(name);
                std::fs::create_dir_all(&root).unwrap();
                let source = db.add_source(&root.to_string_lossy()).unwrap();
                let scanned: Vec<ScannedFile> = files
                    .iter()
                    .filter_map(|f| {
                        let path = root.join(f);
                        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                        std::fs::write(&path, f.as_bytes()).unwrap();
                        if f.ends_with(".asd") {
                            return None;
                        }
                        let (dir, file) = f.rsplit_once('/').unwrap_or(("", f));
                        let (stem, ext) = file.rsplit_once('.').unwrap();
                        Some(ScannedFile {
                            path: path.to_string_lossy().to_string(),
                            dir: dir.into(),
                            name: stem.into(),
                            ext: ext.to_lowercase(),
                            size: 1,
                            mtime: 1,
                            created: None,
                            existing: None,
                        })
                    })
                    .collect();
                db.upsert_files(source, name, &scanned).unwrap();
                ids.push(source);
            }
            Lib { dir, db, packs: ids[0], mine: ids[1] }
        }

        /// A file by where it is: "Packs/Kicks/A.wav".
        fn path(&self, file: &str) -> PathBuf {
            self.dir.path().join(file)
        }

        fn id(&self, file: &str) -> i64 {
            self.db.id_for_path(&self.path(file).to_string_lossy()).unwrap().unwrap()
        }

        fn holds(&self, file: &str) -> String {
            std::fs::read_to_string(self.path(file)).unwrap()
        }

        fn place(&self, source_id: i64, dir: &str) -> Place {
            Place { source_id, dir: dir.into() }
        }

        fn plan(&self, ids: &[i64], to: &Place, number: bool) -> Vec<PlannedMove> {
            plan(&self.db, &[], ids, to, None, number).unwrap()
        }

        /// Moves what a plan says can go, as the dialog does.
        fn go(&self, ids: &[i64], to: &Place, number: bool) -> Vec<MoveOutcome> {
            let moves = requests(&self.plan(ids, to, number), to);
            self.run(&moves, None).outcomes
        }

        fn run(&self, moves: &[MoveRequest], new_folder: Option<&Place>) -> MoveResult {
            run_with(&self.db, &[], moves, new_folder, |f| self.db.move_samples(f).map_err(|e| e.to_string())).unwrap()
        }
    }

    fn requests(plan: &[PlannedMove], to: &Place) -> Vec<MoveRequest> {
        plan.iter()
            .filter(|p| p.problem.is_none() && !p.here)
            .map(|p| MoveRequest { id: p.id, source_id: to.source_id, dir: to.dir.clone(), name: p.to.clone() })
            .collect()
    }

    /// What Undo sends: everything that moved, back where it was.
    fn back(outcomes: &[MoveOutcome]) -> Vec<MoveRequest> {
        outcomes
            .iter()
            .filter(|o| o.error.is_none())
            .map(|o| MoveRequest { id: o.id, source_id: o.source_id, dir: o.dir.clone(), name: o.name.clone() })
            .collect()
    }

    #[test]
    fn a_sample_moves_with_everything_about_it() {
        let lib = Lib::new(&["Kicks/Deep.WAV", "Kicks/Deep.WAV.asd", "Kicks/Other.wav"], &["Go-to/Clap.wav"]);
        let deep = lib.id("Packs/Kicks/Deep.WAV");
        lib.db.set_favorite(&[deep], true).unwrap();
        lib.db.set_user_tags(deep, &["keeper".into()]).unwrap();
        let c = lib.db.create_collection("EP", "#fff").unwrap();
        lib.db.add_to_collection(c, &[deep]).unwrap();

        // To another library folder on the same drive.
        let to = lib.place(lib.mine, "Go-to");
        let out = lib.go(&[deep], &to, false);
        assert_eq!(out[0].error, None);
        assert_eq!((out[0].source_id, out[0].dir.as_str(), out[0].name.as_str()), (lib.packs, "Kicks", "Deep"));
        // The extension stays as it was, and Ableton's analysis file comes along.
        assert_eq!(lib.holds("Mine/Go-to/Deep.WAV"), "Kicks/Deep.WAV");
        assert!(lib.path("Mine/Go-to/Deep.WAV.asd").is_file());
        assert!(!lib.path("Packs/Kicks/Deep.WAV").exists() && !lib.path("Packs/Kicks/Deep.WAV.asd").exists());
        let row = lib.db.sample(deep).unwrap().unwrap();
        assert_eq!((row.source_id, row.dir.as_str(), row.favorite), (lib.mine, "Go-to", true));
        assert_eq!(row.path, lib.path("Mine/Go-to/Deep.WAV").to_string_lossy());
        assert_eq!(lib.db.user_tags(deep).unwrap(), ["keeper"]);
        assert_eq!(lib.db.sample_collections(deep).unwrap(), [c]);

        // Undo is the same move back.
        assert!(lib.run(&back(&out), None).outcomes.iter().all(|o| o.error.is_none()));
        assert_eq!(lib.holds("Packs/Kicks/Deep.WAV"), "Kicks/Deep.WAV");
        assert!(lib.path("Packs/Kicks/Deep.WAV.asd").is_file());
        let row = lib.db.sample(deep).unwrap().unwrap();
        assert_eq!((row.source_id, row.dir.as_str(), row.favorite), (lib.packs, "Kicks", true));
    }

    #[test]
    fn nothing_is_written_over() {
        let lib = Lib::new(&["A/Kick.wav", "B/kick.wav", "C/Kick.wav", "C/Kick 2.wav", "C/Snare.wav"], &[]);
        let (a, b, snare) = (lib.id("Packs/A/Kick.wav"), lib.id("Packs/B/kick.wav"), lib.id("Packs/C/Snare.wav"));
        let to = lib.place(lib.packs, "C");

        let plan = lib.plan(&[a, b, snare], &to, false);
        assert!(plan[0].taken && plan[0].problem.as_deref().unwrap().contains("already has a file"));
        assert!(plan[1].taken && plan[2].here && plan[2].problem.is_none());
        // Asked anyway, it's refused, and both files are as they were.
        let forced = lib.run(&[MoveRequest { id: a, source_id: lib.packs, dir: "C".into(), name: "Kick".into() }], None);
        assert!(forced.outcomes[0].error.as_deref().unwrap().contains("already has a file"));
        assert_eq!((lib.holds("Packs/A/Kick.wav"), lib.holds("Packs/C/Kick.wav")), ("A/Kick.wav".into(), "C/Kick.wav".into()));
        assert_eq!(lib.db.sample(a).unwrap().unwrap().dir, "A");

        // With a number each gets the next free one, whatever the case. Undo gives the names back.
        let plan = lib.plan(&[a, b], &to, true);
        assert_eq!((plan[0].to.as_str(), plan[1].to.as_str()), ("Kick 3", "kick 4"));
        let out = lib.go(&[a, b], &to, true);
        assert_eq!(lib.holds("Packs/C/Kick 3.wav"), "A/Kick.wav");
        assert_eq!(lib.db.sample(b).unwrap().unwrap().name, "kick 4");
        lib.run(&back(&out), None);
        assert_eq!((lib.holds("Packs/A/Kick.wav"), lib.holds("Packs/B/kick.wav")), ("A/Kick.wav".into(), "B/kick.wav".into()));
        assert_eq!(lib.db.sample(b).unwrap().unwrap().name, "kick");
    }

    #[test]
    fn two_files_with_one_name_do_not_meet() {
        let lib = Lib::new(&["A/Kick.wav", "B/KICK.wav", "A/Kick.aif"], &[]);
        let ids = [lib.id("Packs/A/Kick.wav"), lib.id("Packs/B/KICK.wav"), lib.id("Packs/A/Kick.aif")];
        let to = lib.place(lib.mine, "");
        let plan = lib.plan(&ids, &to, false);
        assert_eq!(plan.iter().map(|p| p.taken).collect::<Vec<_>>(), [false, true, false]);
        assert!(plan[1].problem.as_deref().unwrap().contains("Another file"));
        let out = lib.go(&ids, &to, true);
        assert!(out.iter().all(|o| o.error.is_none()));
        assert_eq!(lib.holds("Mine/Kick.wav"), "A/Kick.wav");
        assert_eq!(lib.holds("Mine/KICK 2.wav"), "B/KICK.wav");
    }

    #[test]
    fn a_new_folder_is_made_and_goes_with_undo() {
        let lib = Lib::new(&["A/Kick.wav", "A/Hat.wav"], &[]);
        let ids = [lib.id("Packs/A/Kick.wav"), lib.id("Packs/A/Hat.wav")];
        let root = lib.place(lib.packs, "");
        let new = lib.place(lib.packs, "Best of");
        let planned = plan(&lib.db, &[], &ids, &root, Some("Best of"), false).unwrap();
        // Looking doesn't make it.
        assert!(!lib.path("Packs/Best of").exists());
        for (bad, why) in [("", "needs a name"), ("a/b", "can't contain"), ("..", "dot"), (".hidden", "dot"), ("A", "already a folder"), ("Old.app", "leaves")] {
            let e = plan(&lib.db, &[], &ids, &root, Some(bad), false).unwrap_err();
            assert!(e.contains(why), "{bad:?}: {e}");
        }

        let result = lib.run(&requests(&planned, &new), Some(&new));
        assert_eq!(result.made_folder.as_ref(), Some(&new));
        assert!(result.outcomes.iter().all(|o| o.error.is_none()));
        assert_eq!(lib.db.sample(ids[0]).unwrap().unwrap().dir, "Best of");

        let indexer = Indexer::start(std::sync::Arc::new(Db::open(&lib.path("other.db")).unwrap()), std::sync::Arc::new(|_, _| {}));
        // Something else went in meanwhile: the folder stays.
        std::fs::write(lib.path("Packs/Best of/notes.txt"), "mine").unwrap();
        undo(&lib.db, &indexer, &back(&result.outcomes), Some(&new)).unwrap();
        assert!(lib.path("Packs/A/Kick.wav").is_file() && lib.path("Packs/Best of/notes.txt").is_file());
        std::fs::remove_dir_all(lib.path("Packs/Best of")).unwrap();

        let result = lib.run(&requests(&planned, &new), Some(&new));
        undo(&lib.db, &indexer, &back(&result.outcomes), Some(&new)).unwrap();
        assert!(lib.path("Packs/A/Hat.wav").is_file() && !lib.path("Packs/Best of").exists());
        // Nothing could go, so no empty folder is left behind.
        std::fs::remove_file(lib.path("Packs/A/Kick.wav")).unwrap();
        let result = lib.run(&requests(&planned[..1], &new), Some(&new));
        assert!(result.made_folder.is_none() && result.outcomes[0].error.is_some() && !lib.path("Packs/Best of").exists());
    }

    /// On a Mac OS Extended drive this failed before folders were stored under the name the drive gives them. Run it on one with
    /// `TMPDIR` set to a folder there; other drives keep the name as it's typed.
    #[test]
    fn a_new_folder_is_stored_the_way_a_scan_finds_it() {
        let lib = Lib::new(&["A/Kick.wav"], &[]);
        let kick = lib.id("Packs/A/Kick.wav");
        let new = lib.place(lib.packs, "A/Caf\u{e9} \u{fc}ber");
        let moves = [MoveRequest { id: kick, source_id: lib.packs, dir: new.dir.clone(), name: "Kick".into() }];
        let result = lib.run(&moves, Some(&new));
        assert_eq!(result.outcomes[0].error, None);

        let row = lib.db.sample(kick).unwrap().unwrap();
        let found: Vec<PathBuf> = walkdir::WalkDir::new(lib.path("Packs")).into_iter().flatten().map(|e| e.into_path()).filter(|p| p.is_file()).collect();
        assert_eq!(found, [PathBuf::from(&row.path)]);
        assert_eq!(readable_dirs(&lib.path("Packs"), &[], &[]), ["A".to_string(), row.dir.clone()]);
        let made = result.made_folder.unwrap();
        assert_eq!(made.dir, row.dir);

        let indexer = Indexer::start(std::sync::Arc::new(Db::open(&lib.path("other.db")).unwrap()), std::sync::Arc::new(|_, _| {}));
        undo(&lib.db, &indexer, &back(&result.outcomes), Some(&made)).unwrap();
        assert!(lib.path("Packs/A/Kick.wav").is_file() && !lib.path("Packs/A/Caf\u{e9} \u{fc}ber").exists());
    }

    /// APFS finds a folder by either spelling and lists it by the one it has, which stands in for a drive that changes it.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_folder_goes_by_the_name_it_is_listed_under() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("Cafe\u{301}")).unwrap();
        std::fs::create_dir(dir.path().join("Other")).unwrap();
        assert_eq!(name_on_drive(&dir.path().join("Caf\u{e9}")).as_deref(), Some("Cafe\u{301}"));
        assert_eq!(name_on_drive(&dir.path().join("Other")).as_deref(), Some("Other"));
        assert_eq!(name_on_drive(&dir.path().join("Gone")), None);
    }

    #[test]
    fn only_folders_the_library_reads() {
        let lib = Lib::new(&["A/Kick.wav", "Skipped/Old.wav", "Stems/Vox.wav"], &[]);
        let kick = lib.id("Packs/A/Kick.wav");
        lib.db.set_excluded(lib.packs, "Skipped", true).unwrap();
        std::fs::create_dir_all(lib.path("Packs/.hidden")).unwrap();
        std::fs::create_dir_all(lib.path("Outside")).unwrap();
        std::fs::create_dir_all(lib.path("Packs/Empty 10")).unwrap();
        std::fs::create_dir_all(lib.path("Packs/Empty 2")).unwrap();
        let names = vec!["stems".to_string()];

        let found = targets(&lib.db, &names, &[kick]).unwrap();
        let packs = found.iter().find(|t| t.source_id == lib.packs).unwrap();
        // Empty folders are offered, in a file manager's order; ones left out of the library aren't.
        assert_eq!((packs.dirs.clone(), packs.unavailable.clone()), (vec!["A".to_string(), "Empty 2".into(), "Empty 10".into()], None));

        for dir in ["Skipped", "Skipped/In", ".hidden", "Stems", "../Outside", "A/../../Outside", "Gone"] {
            assert!(plan(&lib.db, &names, &[kick], &lib.place(lib.packs, dir), None, false).is_err(), "{dir}");
            let r = run_with(&lib.db, &names, &[MoveRequest { id: kick, source_id: lib.packs, dir: dir.into(), name: "Kick".into() }], None, |_| Ok(())).unwrap();
            assert!(r.outcomes[0].error.is_some(), "{dir}");
        }
        assert!(plan(&lib.db, &names, &[kick], &lib.place(999, ""), None, false).is_err());
        // Nor can a new name take it anywhere else.
        let r = lib.run(&[MoveRequest { id: kick, source_id: lib.packs, dir: String::new(), name: "../../Out".into() }], None);
        assert!(r.outcomes[0].error.is_some());
        assert_eq!(lib.holds("Packs/A/Kick.wav"), "A/Kick.wav");
    }

    #[test]
    fn takes_and_unplugged_drives_stay_put() {
        let lib = Lib::new(&["A/Kick.wav"], &["Clap.wav"]);
        let (kick, clap) = (lib.id("Packs/A/Kick.wav"), lib.id("Mine/Clap.wav"));
        lib.db.set_source_online(lib.mine, false).unwrap();
        let found = targets(&lib.db, &[], &[kick, clap]).unwrap();
        assert_eq!(found.iter().find(|t| t.source_id == lib.mine).unwrap().unavailable.as_deref(), Some("Not connected"));
        let plan = lib.plan(&[clap], &lib.place(lib.packs, "A"), false);
        assert!(plan[0].problem.as_deref().unwrap().contains("isn't connected"));

        // Unsaved takes live in a hidden folder of their own, and saving is what moves them.
        lib.db.set_source_online(lib.mine, true).unwrap();
        lib.db.takes_source(&lib.path("Mine").to_string_lossy()).unwrap();
        assert!(lib.plan(&[clap], &lib.place(lib.packs, "A"), false)[0].problem.as_deref().unwrap().contains("Save this take"));
        assert!(!targets(&lib.db, &[], &[kick]).unwrap().iter().any(|t| t.source_id == lib.mine));
    }

    #[test]
    fn files_go_back_when_the_library_cannot_follow() {
        let names: Vec<String> = (0..BATCH + 5).map(|i| format!("A/Hit {i:03}.wav")).collect();
        let mut files: Vec<&str> = names.iter().map(String::as_str).collect();
        files.push("A/Hit 001.wav.asd");
        let lib = Lib::new(&files, &[]);
        let ids: Vec<i64> = names.iter().map(|n| lib.id(&format!("Packs/{n}"))).collect();
        let to = lib.place(lib.mine, "");
        let moves = requests(&lib.plan(&ids, &to, false), &to);

        // The first batch can't be stored and goes back; the second is stored and stays.
        let calls = std::cell::Cell::new(0);
        let r = run_with(&lib.db, &[], &moves, None, |f| {
            calls.set(calls.get() + 1);
            if calls.get() == 1 {
                return Err("the disk is full".into());
            }
            lib.db.move_samples(f).map_err(|e| e.to_string())
        })
        .unwrap();
        assert!(r.outcomes[..BATCH].iter().all(|o| o.error.as_deref().is_some_and(|e| e.contains("disk is full"))));
        assert!(r.outcomes[BATCH..].iter().all(|o| o.error.is_none()));
        assert!(lib.path("Packs/A/Hit 001.wav").is_file() && lib.path("Packs/A/Hit 001.wav.asd").is_file());
        assert!(lib.path("Mine/Hit 052.wav").is_file());
        // Every row still points at its file.
        for row in lib.db.samples_by_ids(&ids).unwrap() {
            assert!(Path::new(&row.path).is_file(), "{}", row.path);
        }
    }
}
