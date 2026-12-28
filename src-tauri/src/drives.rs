//! Which drive a folder is on, and whether that drive is slow enough to hold up a scan.
//!
//! The speed is measured, not looked up: many drives don't say what kind they are (a USB one often reports nothing), and what
//! matters is how long Saga waits for a file, whether that's a spinning disk, a USB stick or a network share. A check reads a
//! few of the files that are waiting to be analyzed anyway, so it never writes anything.

use crate::indexer::normal_thread_priority;
use std::fs::Metadata;
use std::io::Read;
use std::path::{Component, Path};
use std::time::{Duration, Instant};

/// What tells one connected drive from another. Only good while the drive stays connected.
#[cfg(unix)]
pub type DriveId = u64;
#[cfg(not(unix))]
pub type DriveId = String;

/// Which drive a file or folder is on.
#[cfg(unix)]
pub fn drive_of(p: &Path) -> Option<DriveId> {
    std::os::unix::fs::MetadataExt::dev(&std::fs::metadata(p).ok()?).into()
}

#[cfg(not(unix))]
pub fn drive_of(p: &Path) -> Option<DriveId> {
    match p.components().next() {
        Some(Component::Prefix(prefix)) => Some(prefix.as_os_str().to_string_lossy().to_lowercase()),
        _ => None,
    }
}

/// A connected drive, as the user knows it.
#[derive(Debug, Clone, PartialEq)]
pub struct Drive {
    pub id: DriveId,
    /// Where it is: `/Volumes/Backup`, `E:`, `\\server\share`, or `/` for the drive macOS runs from. Unlike `id`, it's the same
    /// the next time the drive is connected.
    pub path: String,
    /// None for the drive macOS runs from.
    pub name: Option<String>,
}

/// The drive a folder is on. None when the folder isn't there.
pub fn drive_at(folder: &Path) -> Option<Drive> {
    let id = drive_of(folder)?;
    if let Some(Component::Prefix(prefix)) = folder.components().next() {
        let name = prefix.as_os_str().to_string_lossy().to_string();
        return Some(Drive { id, path: name.clone(), name: Some(name) });
    }
    // macOS keeps the user's files on a volume of its own, next to the system's.
    if ["/", "/System/Volumes/Data"].iter().any(|own| drive_of(Path::new(own)).as_ref() == Some(&id)) {
        return Some(Drive { id, path: "/".into(), name: None });
    }
    // Any other drive is named after where it's mounted: the outermost folder that's still on it, usually one in /Volumes. A folder
    // can be a link to one on another drive, so that's looked for from where the link leads.
    let real = folder.canonicalize().ok()?;
    let mount = real.ancestors().take_while(|dir| drive_of(dir).as_ref() == Some(&id)).last()?;
    let name = mount.file_name()?.to_string_lossy().to_string();
    Some(Drive { id, path: mount.to_string_lossy().to_string(), name: Some(name) })
}

/// How long a drive that keeps up may take to find a file, and how fast it reads one. Reading 40 files at random took 1.1 ms each
/// from a Mac's own SSD (about 650 MB/s) and 2.5 ms from an SSD on USB (about 400 MB/s), and none came near this. A spinning disk
/// needs 10 to 30 ms to find a file, and a USB stick reads 20 to 40 MB/s. Provisional: run `drives::tests::report` on slow drives.
const FIND: Duration = Duration::from_millis(4);
const BYTES_PER_SECOND: f64 = 100e6;
/// A long file says enough about the drive from its start.
const READ_UP_TO: usize = 4 << 20;
/// Files read for a check, one more than are counted: a drive that was asleep takes seconds over the first.
const READINGS: usize = 13;
/// Fewer than this say too little.
const FEWEST_READINGS: usize = 4;
/// A drive that has taken this long has shown what it is.
const LONG_ENOUGH: Duration = Duration::from_secs(10);
/// Files looked at in place of one that can't be read here.
const NEIGHBORS: usize = 5;

/// Files that have to be waiting before their drive is checked at all.
pub const FEWEST_WAITING: usize = 200;
/// A slow drive is worth mentioning once reading what's waiting takes this long.
const WORTH_SAYING: Duration = Duration::from_secs(60);

/// What a check found out about a drive.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Speed {
    pub slow: bool,
    /// How long a typical file took to read.
    pub per_file: Duration,
}

impl Speed {
    /// True when the drive is slow and this many files would keep a scan waiting for a while.
    pub fn holds_up(&self, files: usize) -> bool {
        self.slow && self.per_file.as_secs_f64() * files as f64 >= WORTH_SAYING.as_secs_f64()
    }
}

#[derive(Debug, Clone, Copy)]
struct Reading {
    bytes: usize,
    took: Duration,
}

impl Reading {
    fn slow(&self) -> bool {
        self.took.as_secs_f64() > FIND.as_secs_f64() + self.bytes as f64 / BYTES_PER_SECOND
    }
}

/// Slow when at least three in four files were: a busy moment slows down a few, a slow drive nearly all of them.
fn judge(readings: &[Reading]) -> Option<Speed> {
    let counted = readings.get(1..)?;
    if counted.len() < FEWEST_READINGS {
        return None;
    }
    let slow = counted.iter().filter(|r| r.slow()).count();
    let mut took: Vec<Duration> = counted.iter().map(|r| r.took).collect();
    took.sort();
    Some(Speed { slow: slow * 4 >= counted.len() * 3, per_file: took[took.len() / 2] })
}

/// A file kept online by iCloud, Dropbox, OneDrive and the like, with only its name on the drive. Reading one downloads it, which
/// says nothing about the drive.
fn online_only(md: &Metadata) -> bool {
    #[cfg(target_os = "macos")]
    {
        const SF_DATALESS: u32 = 0x4000_0000;
        std::os::macos::fs::MetadataExt::st_flags(md) & SF_DATALESS != 0
    }
    #[cfg(windows)]
    {
        const OFFLINE: u32 = 0x1000;
        const RECALL_ON_OPEN: u32 = 0x4_0000;
        const RECALL_ON_DATA_ACCESS: u32 = 0x40_0000;
        std::os::windows::fs::MetadataExt::file_attributes(md) & (OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS) != 0
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = md;
        false
    }
}

/// Reads the start of a file and times it. None for one that's gone, empty or only online.
fn read(path: &Path, buf: &mut [u8]) -> Option<Reading> {
    let md = std::fs::metadata(path).ok()?;
    if md.len() == 0 || online_only(&md) {
        return None;
    }
    let start = Instant::now();
    let mut file = std::fs::File::open(path).ok()?;
    let mut bytes = 0;
    while bytes < READ_UP_TO {
        match file.read(buf).ok()? {
            0 => break,
            n => bytes += n,
        }
    }
    Some(Reading { bytes, took: start.elapsed() })
}

/// Where in the queue to read: spread over all of it, starting past the files the analysis workers are reading right now.
fn picks(waiting: usize) -> impl Iterator<Item = usize> {
    (0..READINGS).map(move |i| (2 * i + 1) * waiting / (2 * READINGS))
}

fn readings<P: AsRef<Path>>(files: &[P]) -> Vec<Reading> {
    let mut buf = vec![0u8; 128 << 10];
    let mut out: Vec<Reading> = Vec::new();
    let start = Instant::now();
    for at in picks(files.len()) {
        if out.len() > FEWEST_READINGS && start.elapsed() > LONG_ENOUGH {
            break;
        }
        out.extend(files[at..].iter().take(NEIGHBORS).find_map(|p| read(p.as_ref(), &mut buf)));
    }
    out
}

/// Times a few of these files, all on one drive. None when too few of them can be read here. Takes a moment, so it runs on a
/// thread of its own.
///
/// That thread is the one background thread that isn't lowered: macOS holds back the reads of low-priority threads while other
/// apps use the same drive, which would make a fast drive look slow whenever a DAW is streaming from it. It reads 13 files of at
/// most 4 MB, once for each drive.
pub fn measure<P: AsRef<Path>>(files: &[P]) -> Option<Speed> {
    normal_thread_priority();
    judge(&readings(files))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Readings of files of these sizes from a drive that takes `find_ms` to get to a file and reads `mb_s`.
    fn drive(find_ms: f64, mb_s: f64, kb: &[usize]) -> Vec<Reading> {
        kb.iter()
            .map(|kb| {
                let bytes = kb * 1000;
                Reading { bytes, took: Duration::from_secs_f64(find_ms / 1e3 + bytes as f64 / (mb_s * 1e6)) }
            })
            .collect()
    }

    /// One-shots and loops, and a library of nothing but short hits.
    const MIXED: &[usize] = &[260, 90, 2100, 400, 150, 4000, 700, 60, 1300, 300, 2600, 120, 500];
    const SHORT: &[usize] = &[12, 30, 8, 25, 40, 15, 22, 9, 35, 18, 28, 11, 20];

    fn slow(readings: &[Reading]) -> bool {
        judge(readings).unwrap().slow
    }

    #[test]
    fn tells_slow_drives_from_fast_ones() {
        for sizes in [MIXED, SHORT] {
            assert!(!slow(&drive(0.3, 3000.0, sizes)), "a built-in SSD");
            assert!(!slow(&drive(1.0, 400.0, sizes)), "an SSD on USB");
            assert!(slow(&drive(18.0, 130.0, sizes)), "a spinning disk");
            assert!(slow(&drive(12.0, 40.0, sizes)), "a network share over Wi-Fi");
        }
        assert!(slow(&drive(3.0, 25.0, MIXED)), "a USB stick");
    }

    #[test]
    fn a_drive_waking_up_or_busy_for_a_moment_isnt_slow() {
        let mut readings = drive(0.5, 500.0, MIXED);
        readings[0].took = Duration::from_secs(7);
        assert!(!slow(&readings));
        for r in &mut readings[3..6] {
            r.took += Duration::from_millis(300);
        }
        assert!(!slow(&readings));
        assert!(judge(&readings).unwrap().per_file < Duration::from_millis(10), "a few long waits don't change the typical one");
    }

    #[test]
    fn too_few_readings_say_nothing() {
        assert_eq!(judge(&[]), None);
        assert_eq!(judge(&drive(18.0, 130.0, &MIXED[..4])), None);
        assert!(judge(&drive(18.0, 130.0, &MIXED[..5])).is_some());
    }

    #[test]
    fn a_slow_drive_matters_only_with_a_lot_to_read() {
        let disk = Speed { slow: true, per_file: Duration::from_millis(25) };
        assert!(!disk.holds_up(FEWEST_WAITING) && !disk.holds_up(2_000));
        assert!(disk.holds_up(2_400) && disk.holds_up(50_000));
        assert!(!Speed { slow: false, ..disk }.holds_up(1_000_000));
    }

    #[test]
    fn reads_files_from_all_over_the_queue() {
        for n in [1, 5, 13, 200, 40_000] {
            let at: Vec<usize> = picks(n).collect();
            assert!(at.len() == READINGS && at.iter().all(|&i| i < n) && at.is_sorted(), "{n}: {at:?}");
        }
        assert_eq!(picks(0).filter(|&i| i > 0).count(), 0);

        let dir = tempfile::tempdir().unwrap();
        let files: Vec<_> = (0..40).map(|i| dir.path().join(format!("{i}.wav"))).collect();
        assert!(readings(&files).is_empty(), "files that are gone aren't counted");
        for (i, f) in files.iter().enumerate() {
            // Every other one is empty, so the one after it is read.
            std::fs::write(f, vec![1u8; if i % 2 == 0 { 0 } else { 5000 }]).unwrap();
        }
        let got = readings(&files);
        // The last pick is near the end of the list.
        assert!(got.len() >= READINGS - 1 && got.iter().all(|r| r.bytes == 5000), "{got:?}");
        assert!(readings::<&Path>(&[]).is_empty());
        std::fs::write(&files[1], vec![1u8; 6 << 20]).unwrap();
        assert_eq!(read(&files[1], &mut [0u8; 128 << 10]).unwrap().bytes, READ_UP_TO, "a long file is read from its start only");
    }

    #[test]
    fn names_the_drive() {
        let dir = tempfile::tempdir().unwrap();
        let drive = drive_at(dir.path()).unwrap();
        assert_eq!(Some(&drive.id), drive_of(dir.path()).as_ref());
        #[cfg(target_os = "macos")]
        assert!(drive.path == "/" && drive.name.is_none() || drive.path.starts_with("/Volumes/"), "{drive:?}");
        #[cfg(windows)]
        assert_eq!(drive.name.as_deref(), Some(drive.path.as_str()));
        assert_eq!(drive_at(&dir.path().join("Gone")).is_some(), cfg!(windows));
        // A link to a folder on another drive: it's that drive that counts, not the one the link is on. /dev is always a mount of
        // its own, and stands in for one that isn't in /Volumes.
        #[cfg(unix)]
        {
            let link = dir.path().join("Link");
            std::os::unix::fs::symlink("/dev", &link).unwrap();
            let there = drive_at(&link).unwrap();
            assert_eq!((there.path.as_str(), there.name.as_deref()), ("/dev", Some("dev")));
            assert_ne!(there.id, drive.id);
        }
    }

    /// How fast the drive holding a real library is, to check the limits above against. Files read lately come from memory and look
    /// fast, so run it on a drive that was just connected:
    /// `SAGA_SCAN_DIR=/Volumes/Backup cargo test --release --lib drives::tests::report -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn report() {
        let dir = std::env::var("SAGA_SCAN_DIR").expect("SAGA_SCAN_DIR");
        let files: Vec<_> = walkdir::WalkDir::new(&dir)
            .into_iter()
            .flatten()
            .filter(|e| e.file_type().is_file() && crate::decode::is_audio_path(e.path()))
            .map(|e| e.into_path())
            .take(20_000)
            .collect();
        println!("{:?}, {} files", drive_at(Path::new(&dir)), files.len());
        let readings = readings(&files);
        for r in &readings {
            let ms = r.took.as_secs_f64() * 1e3;
            println!("{:>8.2} ms {:>6} KB {:>6.0} MB/s {}", ms, r.bytes / 1000, r.bytes as f64 / ms / 1e3, if r.slow() { "slow" } else { "" });
        }
        println!("{:?}", judge(&readings));
    }
}
