//! SQLite storage: the sample index, full-text search, favorites, tags and collections.

use crate::analysis::{self, Analyzed};
use crate::copies::AudioId;
use crate::features;
use crate::keys::{self, Key};
use crate::kit;
use crate::meta::{self, Kind, Resolved, UserValues};
use crate::midi;
use crate::model::*;
use crate::query::{self, Omit, ParsedSearch, Where};
use base64::Engine as _;
use parking_lot::Mutex;
use rusqlite::functions::FunctionFlags;
use rusqlite::types::{Value, ValueRef};
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Row};
use std::cmp::Ordering as Cmp;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

pub type DbResult<T> = rusqlite::Result<T>;

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// One writer and one reader connection; WAL lets reads proceed while indexing writes.
pub struct Db {
    write: Mutex<Connection>,
    read: Mutex<Connection>,
    /// Bumped whenever the set of described samples may have changed.
    changes: AtomicU64,
}

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS sources (
    id INTEGER PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    online INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS samples (
    id INTEGER PRIMARY KEY,
    source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    path TEXT NOT NULL UNIQUE,
    dir TEXT NOT NULL,
    name TEXT NOT NULL,
    ext TEXT NOT NULL,
    size INTEGER NOT NULL,
    mtime INTEGER NOT NULL,
    duration REAL,
    sample_rate INTEGER,
    channels INTEGER,
    bit_depth INTEGER,
    bpm REAL,
    bpm_source INTEGER NOT NULL DEFAULT 0,
    key_pc INTEGER,
    key_mode INTEGER,
    key_source INTEGER NOT NULL DEFAULT 0,
    kind INTEGER NOT NULL DEFAULT 0,
    category TEXT,
    auto_tags TEXT NOT NULL DEFAULT ',',
    user_tags TEXT NOT NULL DEFAULT ',',
    peak_db REAL,
    loudness REAL,
    peaks BLOB,
    status INTEGER NOT NULL DEFAULT 0,
    favorite INTEGER NOT NULL DEFAULT 0,
    added_at INTEGER NOT NULL,
    play_count INTEGER NOT NULL DEFAULT 0,
    last_played INTEGER
);
CREATE INDEX IF NOT EXISTS samples_source_dir ON samples(source_id, dir);
CREATE INDEX IF NOT EXISTS samples_status ON samples(status);
CREATE INDEX IF NOT EXISTS samples_favorite ON samples(favorite) WHERE favorite = 1;
CREATE INDEX IF NOT EXISTS samples_added ON samples(added_at);
CREATE INDEX IF NOT EXISTS samples_played ON samples(last_played) WHERE last_played IS NOT NULL;
CREATE INDEX IF NOT EXISTS samples_bpm ON samples(bpm);
CREATE VIRTUAL TABLE IF NOT EXISTS samples_fts USING fts5(
    text,
    tokenize = 'unicode61 remove_diacritics 2',
    prefix = '2 3'
);
CREATE TRIGGER IF NOT EXISTS samples_fts_delete AFTER DELETE ON samples BEGIN
    DELETE FROM samples_fts WHERE rowid = old.id;
END;
CREATE TABLE IF NOT EXISTS collections (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS collection_items (
    collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
    sample_id INTEGER NOT NULL REFERENCES samples(id) ON DELETE CASCADE,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (collection_id, sample_id)
);
CREATE INDEX IF NOT EXISTS collection_items_sample ON collection_items(sample_id);
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS renders (
    key TEXT PRIMARY KEY,
    path TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS excluded_dirs (
    source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    dir TEXT NOT NULL,
    PRIMARY KEY (source_id, dir)
);
"#;

/// Columns added after the first release, with their definitions.
/// `user_*` hold tempo and key set by hand (see `meta::UserValues`): they're copied into `bpm` and
/// `key_*`, and survive rescans and re-analysis.
const ADDED_COLUMNS: &[(&str, &str)] = &[
    ("features", "BLOB"),
    ("analysis_version", "INTEGER NOT NULL DEFAULT 0"),
    ("user_bpm", "REAL"),
    ("user_key_pc", "INTEGER"),
    ("user_key_mode", "INTEGER"),
    // When the file was created (seconds since 1970), or last changed where the drive doesn't
    // keep a created time. Filled by scans, which also fill it for files indexed before it existed.
    ("created", "INTEGER"),
    // MIDI files: length in beats, beats in a bar, and the list's piano roll (`midi::roll`).
    ("beats", "REAL"),
    ("bar_beats", "REAL"),
    ("roll", "BLOB"),
    // 0 in the library, `EXCLUDED` left out of it by hand, `HELD` hidden while its file waits to go to the Trash.
    ("excluded", "INTEGER NOT NULL DEFAULT 0"),
    // What the audio is, whatever the file around it (`copies::AudioId`). Only read for samples that look like copies of
    // another, and forgotten when the file changes.
    ("audio_id", "BLOB"),
];

/// A sample left out of the library by hand. Its row stays, so bringing it back loses nothing.
const EXCLUDED: i64 = 1;
/// A sample whose file goes to the Trash once the time for Undo is up (see `removal`).
const HELD: i64 = 2;

/// Indexes on added columns, which an older database only has after `ADDED_COLUMNS`.
const ADDED_INDEXES: &str = "CREATE INDEX IF NOT EXISTS samples_excluded ON samples(excluded) WHERE excluded != 0; \
    CREATE INDEX IF NOT EXISTS samples_audio ON samples(audio_id, source_id) WHERE audio_id IS NOT NULL;";

/// Columns added to `sources` after the first release.
const ADDED_SOURCE_COLUMNS: &[(&str, &str)] = &[
    // Saga's own folder of unsaved takes: its samples play, render and get analyzed like any other,
    // but stay out of browsing, search, the sound map and the folder list until they're saved.
    ("hidden", "INTEGER NOT NULL DEFAULT 0"),
];

/// Samples waiting to be read: new or changed, read by an older version, or failed before the
/// decoder last learned to open more files. Audio and MIDI files have versions of their own, so
/// improving one never reads the other again. Takes `?2` = `analysis::VERSION`, `?3` =
/// `analysis::DECODE_VERSION` and `?4` = `midi::VERSION`.
const WAITING: &str = "(s.status = 0 \
    OR (s.kind != 2 AND s.status = 1 AND s.analysis_version < ?2) \
    OR (s.kind != 2 AND s.status = 2 AND s.analysis_version < ?3) \
    OR (s.kind = 2 AND s.status IN (1, 2) AND s.analysis_version < ?4))";

/// Leaves out samples that were excluded one by one, or are on their way to the Trash. Written as a list of the few that
/// are, so counting the many that aren't still reads only an index.
const INCLUDED: &str = "s.id NOT IN (SELECT id FROM samples WHERE excluded != 0)";

/// Leaves out samples in hidden sources (unsaved takes), and the ones `INCLUDED` does, wherever the library is browsed.
pub const VISIBLE: &str =
    "s.source_id NOT IN (SELECT id FROM sources WHERE hidden = 1) AND s.id NOT IN (SELECT id FROM samples WHERE excluded != 0)";

const ROW_COLS: &str = "s.id, s.source_id, s.path, s.name, s.ext, s.dir, src.name, s.duration, s.sample_rate, \
    s.channels, s.bit_depth, s.bpm, s.bpm_source, s.key_pc, s.key_mode, s.kind, s.category, s.auto_tags, \
    s.user_tags, s.peak_db, s.loudness, s.peaks, s.status, s.favorite, src.online, s.play_count, s.key_source, s.created, s.added_at, \
    s.beats, s.bar_beats, s.roll";

/// Which copy of a sound stands for the others, best first: one whose drive is connected, then one you've marked (a favorite, a
/// tag, a collection, tempo or key set by hand), then the oldest.
const COPY_ORDER: &str = "src.online DESC, \
    (s.favorite = 1 OR s.user_tags != ',' OR s.user_bpm IS NOT NULL OR s.user_key_pc IS NOT NULL OR s.user_key_mode IS NOT NULL \
     OR EXISTS(SELECT 1 FROM collection_items ci WHERE ci.sample_id = s.id)) DESC, \
    COALESCE(s.created, s.mtime), s.id";

/// Audio that more than one sample has.
const COPIED: &str = "SELECT audio_id FROM samples WHERE audio_id IS NOT NULL GROUP BY audio_id HAVING COUNT(*) > 1";

/// Matches the file at path `?2` and every file in the folder `?3`, which is that same path relative
/// to its source ('' for the source itself). Folders are compared through `dir`, which is
/// `/`-separated on every platform; stored paths use the platform's separator.
const UNDER: &str = "(path = ?2 OR ?3 = '' OR dir = ?3 OR substr(dir, 1, length(?3) + 1) = ?3 || '/')";

fn value_source(v: i64) -> Option<&'static str> {
    match v {
        1 => Some("name"),
        2 => Some("metadata"),
        3 => Some("audio"),
        4 => Some("user"),
        _ => None,
    }
}

fn split_tags(s: &str) -> Vec<String> {
    s.split(',').filter(|t| !t.is_empty()).map(String::from).collect()
}

fn join_tags<S: AsRef<str>>(tags: &[S]) -> String {
    if tags.is_empty() {
        ",".into()
    } else {
        format!(",{},", tags.iter().map(|t| t.as_ref()).collect::<Vec<_>>().join(","))
    }
}

fn row_to_sample(r: &Row) -> rusqlite::Result<SampleRow> {
    let dir: String = r.get(5)?;
    let source_name: String = r.get(6)?;
    let key_pc: Option<i64> = r.get(13)?;
    let key_mode: Option<i64> = r.get(14)?;
    let key = Key::from_db(key_pc, key_mode);
    let auto_tags: String = r.get(17)?;
    let user_tags = split_tags(&r.get::<_, String>(18)?);
    let mut tags = split_tags(&auto_tags);
    for t in &user_tags {
        if !tags.contains(t) {
            tags.push(t.clone());
        }
    }
    let peaks: Option<Vec<u8>> = r.get(21)?;
    let roll: Option<Vec<u8>> = r.get(31)?;
    let b64 = |v: Vec<u8>| base64::engine::general_purpose::STANDARD.encode(v);
    Ok(SampleRow {
        id: r.get(0)?,
        source_id: r.get(1)?,
        path: r.get(2)?,
        name: r.get(3)?,
        ext: r.get(4)?,
        pack: dir.split('/').find(|s| !s.is_empty()).map(String::from).unwrap_or(source_name),
        dir,
        duration: r.get(7)?,
        sample_rate: r.get(8)?,
        channels: r.get(9)?,
        bit_depth: r.get(10)?,
        bpm: r.get(11)?,
        bpm_source: value_source(r.get(12)?),
        key: key.map(|k| k.name().to_string()),
        // "No key" set by hand says so too.
        key_source: match r.get::<_, i64>(26)? {
            4 => Some("user"),
            s => key.and(value_source(s)),
        },
        camelot: key.and_then(|k| k.camelot()).map(|(n, l)| format!("{n}{l}")),
        key_pc,
        key_mode,
        kind: Kind::from_db(r.get(15)?).name(),
        category: r.get(16)?,
        tags,
        user_tags,
        peak_db: r.get(19)?,
        loudness: r.get(20)?,
        peaks: peaks.map(b64),
        status: r.get(22)?,
        favorite: r.get::<_, i64>(23)? == 1,
        online: r.get::<_, i64>(24)? == 1,
        play_count: r.get(25)?,
        created: r.get(27)?,
        added: r.get(28)?,
        // Counted for the rows that are shown (`count_copies`).
        copies: 0,
        beats: r.get(29)?,
        bar_beats: r.get(30)?,
        roll: roll.map(b64),
    })
}

/// Words indexed for full-text search.
pub fn fts_text(source_name: &str, dir: &str, name: &str, ext: &str, r: &Resolved) -> String {
    fts_words(source_name, dir, name, ext, r.category, &r.tags, r.kind, r.key)
}

#[allow(clippy::too_many_arguments)]
fn fts_words<S: AsRef<str>>(source_name: &str, dir: &str, name: &str, ext: &str, category: Option<&str>, tags: &[S], kind: Kind, key: Option<Key>) -> String {
    let mut words = meta::search_words(name);
    for seg in dir.split('/') {
        words.extend(meta::search_words(seg));
    }
    words.extend(meta::search_words(source_name));
    if let Some(c) = category {
        words.push(c.to_lowercase());
    }
    words.extend(tags.iter().map(|t| t.as_ref().to_string()));
    words.push(match kind {
        Kind::Loop => "loop".into(),
        Kind::OneShot => "oneshot one shot".into(),
        Kind::Midi => "midi".into(),
    });
    if let Some(k) = key {
        words.push(k.name().to_lowercase());
        if let Some((n, l)) = k.camelot() {
            words.push(format!("{n}{}", l.to_ascii_lowercase()));
        }
    }
    words.push(ext.to_string());
    words.join(" ")
}

/// Rebuilds a sample's indexed text from what's stored, after its name, tempo or key changed.
fn refresh_fts(conn: &Connection, id: i64) -> DbResult<()> {
    let row = conn
        .query_row(
            "SELECT src.name, s.dir, s.name, s.ext, s.category, s.auto_tags, s.kind, s.key_pc, s.key_mode, s.user_tags \
             FROM samples s JOIN sources src ON src.id = s.source_id WHERE s.id = ?",
            [id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, i64>(6)?,
                    Key::from_db(r.get(7)?, r.get(8)?),
                    r.get::<_, String>(9)?,
                ))
            },
        )
        .optional()?;
    let Some((source_name, dir, name, ext, category, auto_tags, kind, key, user_tags)) = row else { return Ok(()) };
    let kind = Kind::from_db(kind);
    let base = fts_words(&source_name, &dir, &name, &ext, category.as_deref(), &split_tags(&auto_tags), kind, key);
    conn.execute("DELETE FROM samples_fts WHERE rowid = ?", [id])?;
    conn.execute("INSERT INTO samples_fts(rowid, text) VALUES(?, ?)", params![id, with_user_tags(&base, &user_tags)])?;
    Ok(())
}

/// Moves library samples from one state of the `excluded` column to another, and returns the ones that were in the first.
fn set_state(conn: &Connection, ids: &[i64], from: i64, to: i64) -> DbResult<Vec<i64>> {
    // A file on a drive that isn't connected can't go to the Trash.
    let mut stmt = conn.prepare_cached(
        "UPDATE samples SET excluded = ?1 WHERE id = ?2 AND excluded = ?3 \
         AND source_id IN (SELECT id FROM sources WHERE hidden = 0 AND (online = 1 OR ?4))",
    )?;
    let mut changed = Vec::new();
    for &id in ids {
        if stmt.execute(params![to, id, from, to != HELD])? > 0 {
            changed.push(id);
        }
    }
    Ok(changed)
}

fn setting(conn: &Connection, key: &str) -> DbResult<Option<String>> {
    conn.prepare_cached("SELECT value FROM settings WHERE key = ?")?.query_row([key], |r| r.get(0)).optional()
}

fn store_setting(conn: &Connection, key: &str, value: Option<&str>) -> DbResult<()> {
    match value {
        Some(v) => conn.execute("INSERT INTO settings(key, value) VALUES(?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2", [key, v])?,
        None => conn.execute("DELETE FROM settings WHERE key = ?", [key])?,
    };
    Ok(())
}

/// Changes which one-shots play the drum sounds in MIDI previews. `change` says whether there's anything to store.
fn change_kit(conn: &Connection, change: impl FnOnce(&mut kit::Picks) -> bool) -> DbResult<()> {
    let mut picks = kit::read_picks(setting(conn, kit::MIDI_KIT_SETTING)?);
    if change(&mut picks) {
        let value = kit::write_picks(&picks).map_err(|e| rusqlite::Error::ToSqlConversionFailure(e.into()))?;
        store_setting(conn, kit::MIDI_KIT_SETTING, value.as_deref())?;
    }
    Ok(())
}

/// Gives a kept copy what the ones that leave were marked with and it wasn't. Returns what that was, or `None` for nothing.
fn hand_over(conn: &Connection, keep: i64, gone: &[i64]) -> DbResult<Option<Given>> {
    struct Marks {
        favorite: bool,
        tags: Vec<String>,
        tempo: Option<f64>,
        key: Option<(i64, Option<i64>)>,
    }
    let marks = |id: i64| {
        conn.prepare_cached("SELECT favorite, user_tags, user_bpm, user_key_pc, user_key_mode FROM samples WHERE id = ?")?.query_row([id], |r| {
            Ok(Marks {
                favorite: r.get(0)?,
                tags: split_tags(&r.get::<_, String>(1)?),
                tempo: r.get(2)?,
                key: r.get::<_, Option<i64>>(3)?.map(|pc| Ok::<_, rusqlite::Error>((pc, r.get(4)?))).transpose()?,
            })
        })
    };
    if gone.is_empty() {
        return Ok(None);
    }
    let own = marks(keep)?;
    let mut given = Given { id: keep, ..Default::default() };
    let (mut tempo, mut key) = (None, None);
    for &id in gone {
        let theirs = marks(id)?;
        given.favorite |= theirs.favorite && !own.favorite;
        for tag in theirs.tags {
            if !own.tags.contains(&tag) && !given.tags.contains(&tag) {
                given.tags.push(tag);
            }
        }
        // Its own tempo and key win, and among the others the first one that has any.
        tempo = tempo.or(theirs.tempo.filter(|_| own.tempo.is_none()));
        key = key.or(theirs.key.filter(|_| own.key.is_none()));
        let in_collections: Vec<(i64, i64)> = conn
            .prepare_cached("SELECT collection_id, added_at FROM collection_items WHERE sample_id = ?")?
            .query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<DbResult<_>>()?;
        for (collection, added) in in_collections {
            let sql = "INSERT OR IGNORE INTO collection_items(collection_id, sample_id, added_at) VALUES(?, ?, ?)";
            if conn.prepare_cached(sql)?.execute(params![collection, keep, added])? > 0 {
                given.collections.push(collection);
            }
        }
    }
    if given.favorite {
        conn.execute("UPDATE samples SET favorite = 1 WHERE id = ?", [keep])?;
    }
    if !given.tags.is_empty() {
        let tags = [own.tags, given.tags.clone()].concat();
        conn.execute("UPDATE samples SET user_tags = ? WHERE id = ?", params![join_tags(&tags), keep])?;
    }
    if let Some(set) = tempo {
        let (before, before_source) = conn.query_row("SELECT bpm, bpm_source FROM samples WHERE id = ?", [keep], |r| Ok((r.get(0)?, r.get(1)?)))?;
        given.tempo = Some(GivenTempo { set, before, before_source });
        conn.execute("UPDATE samples SET user_bpm = ?1, bpm = ?2, bpm_source = 4 WHERE id = ?3", params![set, (set > 0.0).then_some(set), keep])?;
    }
    if let Some((pc, mode)) = key {
        given.key = Some(conn.query_row("SELECT key_pc, key_mode, key_source FROM samples WHERE id = ?", [keep], |r| {
            Ok(GivenKey { pc, mode, before_pc: r.get(0)?, before_mode: r.get(1)?, before_source: r.get(2)? })
        })?);
        let (shown_pc, shown_mode) = if pc < 0 { (None, None) } else { (Some(pc), mode) };
        conn.execute(
            "UPDATE samples SET user_key_pc = ?1, user_key_mode = ?2, key_pc = ?3, key_mode = ?4, key_source = 4 WHERE id = ?5",
            params![pc, mode, shown_pc, shown_mode, keep],
        )?;
    }
    // A drum sound picked by hand goes on with the same sound.
    change_kit(conn, |picks| {
        for (&role, id) in picks.iter_mut().filter(|(_, id)| gone.contains(id)) {
            given.drums.push(GivenDrum { role, from: std::mem::replace(id, keep) });
        }
        !given.drums.is_empty()
    })?;
    if given == (Given { id: keep, ..Default::default() }) {
        return Ok(None);
    }
    refresh_fts(conn, keep)?;
    Ok(Some(given))
}

/// Takes back what `hand_over` gave a sample, except for what was changed since.
fn take_back(conn: &Connection, given: &Given) -> DbResult<()> {
    if !given.drums.is_empty() {
        change_kit(conn, |picks| {
            for d in &given.drums {
                if let Some(id) = picks.get_mut(&d.role).filter(|id| **id == given.id) {
                    *id = d.from;
                }
            }
            true
        })?;
    }
    if given.favorite {
        conn.execute("UPDATE samples SET favorite = 0 WHERE id = ?", [given.id])?;
    }
    let tags: Option<String> = conn.query_row("SELECT user_tags FROM samples WHERE id = ?", [given.id], |r| r.get(0)).optional()?;
    let Some(tags) = tags else { return Ok(()) };
    let left: Vec<String> = split_tags(&tags).into_iter().filter(|t| !given.tags.contains(t)).collect();
    conn.execute("UPDATE samples SET user_tags = ? WHERE id = ?", params![join_tags(&left), given.id])?;
    for collection in &given.collections {
        conn.execute("DELETE FROM collection_items WHERE collection_id = ? AND sample_id = ?", params![collection, given.id])?;
    }
    if let Some(t) = &given.tempo {
        conn.execute(
            "UPDATE samples SET user_bpm = NULL, bpm = ?, bpm_source = ? WHERE id = ? AND user_bpm = ?",
            params![t.before, t.before_source, given.id, t.set],
        )?;
    }
    if let Some(k) = &given.key {
        conn.execute(
            "UPDATE samples SET user_key_pc = NULL, user_key_mode = NULL, key_pc = ?, key_mode = ?, key_source = ? \
             WHERE id = ? AND user_key_pc IS ? AND user_key_mode IS ?",
            params![k.before_pc, k.before_mode, k.before_source, given.id, k.pc, k.mode],
        )?;
    }
    refresh_fts(conn, given.id)
}

/// Fills in how many other samples in the library have the same audio.
fn count_copies(conn: &Connection, rows: &mut [SampleRow]) -> DbResult<()> {
    // In chunks, well under SQLite's limit on parameters.
    for chunk in rows.chunks_mut(500) {
        let mut stmt = conn.prepare_cached(&format!(
            "SELECT t.id, COUNT(*) FROM samples t JOIN samples s ON s.audio_id = t.audio_id AND s.id != t.id \
             WHERE t.id IN (SELECT value FROM json_each(?)) AND t.audio_id IS NOT NULL AND {VISIBLE} GROUP BY t.id"
        ))?;
        let counts: HashMap<i64, i64> =
            stmt.query_map([json_ids(chunk.iter().map(|r| r.id))], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<DbResult<_>>()?;
        for row in chunk {
            row.copies = counts.get(&row.id).copied().unwrap_or(0);
        }
    }
    Ok(())
}

/// Ids as a JSON list, to pass any number of them to a query as one parameter (read with `json_each`).
fn json_ids(ids: impl Iterator<Item = i64>) -> String {
    format!("[{}]", ids.map(|id| id.to_string()).collect::<Vec<_>>().join(","))
}

/// Narrows a search to one row per sound: of the samples it matches that have the same audio, only the best one stays (see
/// `COPY_ORDER`). Returns how many that leaves out. Because it chooses among the matches, a folder or a collection always shows its
/// own copy.
fn fold_copies(conn: &Connection, w: &mut Where) -> DbResult<i64> {
    let sql = format!(
        "SELECT COUNT(*), json_group_array(id) FROM (\
           SELECT s.id, ROW_NUMBER() OVER (PARTITION BY s.audio_id ORDER BY {COPY_ORDER}) AS place \
           FROM samples s JOIN sources src ON src.id = s.source_id {} WHERE {} AND s.audio_id IN ({COPIED})\
         ) WHERE place > 1",
        w.join, w.clause
    );
    let (n, ids): (i64, String) = conn.query_row(&sql, params_from_iter(w.params.iter()), |r| Ok((r.get(0)?, r.get(1)?)))?;
    if n > 0 {
        w.clause.push_str(" AND s.id NOT IN (SELECT value FROM json_each(?))");
        w.params.push(Value::Text(ids));
    }
    Ok(n)
}

/// What a search matches, as SQL, and how many copies it leaves out.
fn matching(conn: &Connection, parsed: &ParsedSearch, omit: Omit, now: i64) -> DbResult<(Where, i64)> {
    let mut w = query::build_where(parsed, omit, now);
    let folded = if parsed.filters.fold_copies { fold_copies(conn, &mut w)? } else { 0 };
    Ok((w, folded))
}

/// Tempo and key set by hand, from the `user_bpm, user_key_pc, user_key_mode` columns starting at `from`.
fn user_values(r: &Row, from: usize) -> rusqlite::Result<UserValues> {
    Ok(UserValues::from_db(r.get(from)?, r.get(from + 1)?, r.get(from + 2)?))
}

/// Indexed text is the derived words plus any user tags, so both stay searchable across re-analysis.
fn with_user_tags(base: &str, user_tags: &str) -> String {
    let tags = split_tags(user_tags);
    if tags.is_empty() { base.to_string() } else { format!("{base} |user| {}", tags.join(" ")) }
}

pub struct ScannedFile {
    pub path: String,
    pub dir: String,
    pub name: String,
    pub ext: String,
    pub size: i64,
    pub mtime: i64,
    /// When the file was created, as stored in `created`.
    pub created: Option<i64>,
    pub existing: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct PendingFile {
    pub id: i64,
    pub path: String,
    pub dir: String,
    pub name: String,
    pub ext: String,
    pub source_name: String,
    /// Analyzed before, by an older version.
    pub refresh: bool,
}

/// A sample on hold for the Trash: its file, and the library folder it's in.
pub struct HeldFile {
    pub id: i64,
    pub name: String,
    pub path: String,
    pub root: String,
}

/// Where a sample's file has moved to: the library folder it's in now, its path, its folder inside that one, and its name
/// (without the extension).
#[derive(Debug, Clone)]
pub struct MovedFile {
    pub id: i64,
    pub source_id: i64,
    pub path: String,
    pub dir: String,
    pub name: String,
}

/// A sample's file in the place its library folder was pointed at.
#[derive(Debug, Clone)]
pub struct RelinkedFile {
    pub id: i64,
    pub path: String,
    pub dir: String,
    pub name: String,
    pub mtime: i64,
}

/// The file of a sample that is a copy of another or looks like one, as it was when Saga last read it.
#[derive(Debug, Clone)]
pub struct CopyFile {
    pub id: i64,
    pub path: String,
    pub size: i64,
    pub mtime: i64,
}

/// A copy of a sound, and what the Duplicates view says about the folder it's in.
#[derive(Debug, Clone)]
pub struct CopyRow {
    pub id: i64,
    pub audio: Vec<u8>,
    pub source_id: i64,
    pub dir: String,
    pub name: String,
    pub favorite: bool,
    pub collected: bool,
    pub online: bool,
}

/// Which sound a sample with copies is, and its place among them: 0 is the one that stands for them (see `COPY_ORDER`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CopyPlace {
    pub sound: i64,
    pub place: i64,
}

/// What the similarity index needs from one described sample.
pub struct FeatureRow {
    pub id: i64,
    pub kind: i64,
    pub source_id: i64,
    pub category: Option<String>,
    pub features: Vec<f32>,
}

/// From `s.id, s.name, s.ext, s.path`.
fn kit_sample_of(r: &Row) -> rusqlite::Result<KitSample> {
    Ok(KitSample { id: r.get(0)?, name: r.get(1)?, ext: r.get(2)?, path: r.get(3)? })
}

/// A file to analyze, from `s.id, s.path, s.dir, s.name, s.ext, src.name, s.status`.
fn pending_of(r: &Row) -> rusqlite::Result<PendingFile> {
    Ok(PendingFile {
        id: r.get(0)?,
        path: r.get(1)?,
        dir: r.get(2)?,
        name: r.get(3)?,
        ext: r.get(4)?,
        source_name: r.get(5)?,
        refresh: r.get::<_, i64>(6)? == 1,
    })
}

pub struct AnalysisOutcome {
    pub id: i64,
    /// The file that was analyzed. A sample can move while it's being analyzed (a take saved into
    /// Recordings, a rename), and then the result is checked against where it is now.
    pub path: String,
    pub result: Result<(Analyzed, Resolved, String), String>,
}

fn configure(conn: &Connection) -> DbResult<()> {
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.busy_timeout(std::time::Duration::from_secs(10))?;
    // scale_fit(features, mask): how well a sample's stored pitch profile fits a set of notes
    // (a 12-bit mask, bit 0 = C), 0–1, or NULL when it has no profile. Read straight from the
    // feature blob, so filtering and sorting by it needs no extra columns or re-analysis.
    conn.create_scalar_function("scale_fit", 2, FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC, |ctx| {
        let mask = ctx.get::<i64>(1)? as u16;
        Ok(match ctx.get_raw(0) {
            ValueRef::Blob(b) => features::chroma_from_blob(b).and_then(|c| keys::scale_fit(&c, mask)).map(f64::from),
            _ => None,
        })
    })?;
    // NATSORT: name order with numbers counted by value ("Kick 2" before "Kick 10"), for sorting samples and folders.
    conn.create_collation("NATSORT", natural_cmp)?;
    Ok(())
}

impl Db {
    pub fn open(path: &Path) -> DbResult<Db> {
        let write = Connection::open(path)?;
        configure(&write)?;
        write.execute_batch(SCHEMA)?;
        let existing: Vec<String> =
            write.prepare("SELECT name FROM pragma_table_info('samples')")?.query_map([], |r| r.get(0))?.collect::<DbResult<_>>()?;
        for (col, def) in ADDED_COLUMNS {
            if !existing.iter().any(|c| c == col) {
                write.execute_batch(&format!("ALTER TABLE samples ADD COLUMN {col} {def}"))?;
            }
        }
        let existing: Vec<String> =
            write.prepare("SELECT name FROM pragma_table_info('sources')")?.query_map([], |r| r.get(0))?.collect::<DbResult<_>>()?;
        for (col, def) in ADDED_SOURCE_COLUMNS {
            if !existing.iter().any(|c| c == col) {
                write.execute_batch(&format!("ALTER TABLE sources ADD COLUMN {col} {def}"))?;
            }
        }
        write.execute_batch(ADDED_INDEXES)?;
        // Saga quit before these went to the Trash, so they stay.
        write.execute("UPDATE samples SET excluded = 0 WHERE excluded = ?", [HELD])?;
        let read = Connection::open(path)?;
        configure(&read)?;
        Ok(Db { write: Mutex::new(write), read: Mutex::new(read), changes: AtomicU64::new(1) })
    }

    /// Changes whenever described samples may have been added, changed or removed.
    pub fn changes(&self) -> u64 {
        self.changes.load(Ordering::Relaxed)
    }

    fn changed(&self) {
        self.changes.fetch_add(1, Ordering::Relaxed);
    }

    // ---- settings ----

    pub fn get_setting(&self, key: &str) -> Option<String> {
        setting(&self.read.lock(), key).ok().flatten()
    }

    pub fn set_setting(&self, key: &str, value: Option<&str>) -> DbResult<()> {
        store_setting(&self.write.lock(), key, value)
    }

    // ---- renders ----

    pub fn render_for(&self, key: &str) -> DbResult<Option<String>> {
        self.read.lock().query_row("SELECT path FROM renders WHERE key = ?", [key], |r| r.get(0)).optional()
    }

    pub fn remember_render(&self, key: &str, path: &str) -> DbResult<()> {
        self.write.lock().execute(
            "INSERT INTO renders(key, path, created_at) VALUES(?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET path = ?2, created_at = ?3",
            params![key, path, now()],
        )?;
        Ok(())
    }

    /// Forgets renders whose files were deleted or moved to the Trash.
    pub fn forget_renders(&self, paths: &[String]) -> DbResult<()> {
        let mut conn = self.write.lock();
        let tx = conn.transaction()?;
        {
            let mut del = tx.prepare("DELETE FROM renders WHERE path = ?")?;
            for p in paths {
                del.execute([p])?;
            }
        }
        tx.commit()
    }

    // ---- sources ----

    pub fn add_source(&self, path: &str) -> DbResult<i64> {
        let name = Path::new(path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| path.to_string());
        let conn = self.write.lock();
        conn.execute("INSERT OR IGNORE INTO sources(path, name, added_at) VALUES(?, ?, ?)", params![path, name, now()])?;
        conn.query_row("SELECT id FROM sources WHERE path = ?", [path], |r| r.get(0))
    }

    pub fn remove_source(&self, id: i64) -> DbResult<()> {
        self.write.lock().execute("DELETE FROM sources WHERE id = ?", [id])?;
        self.changed();
        Ok(())
    }

    /// The library folders. Saga's hidden folder of unsaved takes isn't one of them.
    pub fn sources(&self) -> DbResult<Vec<SourceInfo>> {
        let conn = self.read.lock();
        let mut stmt = conn.prepare(&format!(
            "SELECT src.id, src.path, src.name, src.online, (SELECT COUNT(*) FROM samples s WHERE s.source_id = src.id AND {INCLUDED}), \
             (SELECT COUNT(*) FROM samples s WHERE s.excluded != 0 AND s.excluded = {EXCLUDED} AND s.source_id = src.id) \
             FROM sources src WHERE src.hidden = 0 ORDER BY src.name COLLATE NOCASE"
        ))?;
        let rows = stmt.query_map([], |r| {
            Ok(SourceInfo {
                id: r.get(0)?,
                path: r.get(1)?,
                name: r.get(2)?,
                online: r.get::<_, i64>(3)? == 1,
                count: r.get(4)?,
                excluded: Vec::new(),
                excluded_samples: r.get(5)?,
            })
        })?;
        let mut sources: Vec<SourceInfo> = rows.collect::<DbResult<_>>()?;
        let mut stmt = conn.prepare("SELECT source_id, dir FROM excluded_dirs ORDER BY dir COLLATE NOCASE")?;
        for row in stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))? {
            let (id, dir) = row?;
            if let Some(s) = sources.iter_mut().find(|s| s.id == id) {
                s.excluded.push(dir);
            }
        }
        Ok(sources)
    }

    /// Leaves a subfolder (relative to the source, `/`-separated) out of the library, or lets it back in.
    pub fn set_excluded(&self, source_id: i64, dir: &str, excluded: bool) -> DbResult<()> {
        let conn = self.write.lock();
        // A folder covers everything inside it, so entries beneath it are redundant either way.
        conn.execute(
            "DELETE FROM excluded_dirs WHERE source_id = ?1 AND (dir = ?2 OR substr(dir, 1, length(?2) + 1) = ?2 || '/')",
            params![source_id, dir],
        )?;
        if excluded {
            conn.execute("INSERT INTO excluded_dirs(source_id, dir) VALUES(?, ?)", params![source_id, dir])?;
        }
        Ok(())
    }

    pub fn source(&self, id: i64) -> DbResult<Option<SourceInfo>> {
        Ok(self.sources()?.into_iter().find(|s| s.id == id))
    }

    pub fn set_source_online(&self, id: i64, online: bool) -> DbResult<()> {
        self.write.lock().execute("UPDATE sources SET online = ? WHERE id = ?", params![online as i64, id])?;
        self.changed();
        Ok(())
    }

    // ---- takes ----

    /// The hidden source that holds unsaved takes at `path`, made the first time.
    pub fn takes_source(&self, path: &str) -> DbResult<i64> {
        let conn = self.write.lock();
        conn.execute("INSERT OR IGNORE INTO sources(path, name, added_at, hidden) VALUES(?, 'Takes', ?, 1)", params![path, now()])?;
        conn.execute("UPDATE sources SET hidden = 1, online = 1 WHERE path = ?", [path])?;
        conn.query_row("SELECT id FROM sources WHERE path = ?", [path], |r| r.get(0))
    }

    /// Every sample in a source, newest first: the unsaved takes, for the takes source.
    pub fn takes(&self, source_id: i64) -> DbResult<Vec<SampleRow>> {
        let conn = self.read.lock();
        let mut stmt = conn.prepare(&format!(
            "SELECT {ROW_COLS} FROM samples s JOIN sources src ON src.id = s.source_id WHERE s.source_id = ? ORDER BY s.added_at DESC, s.id DESC"
        ))?;
        let rows = stmt.query_map([source_id], row_to_sample)?;
        rows.collect()
    }

    /// The id of the sample stored at `path`.
    pub fn id_for_path(&self, path: &str) -> DbResult<Option<i64>> {
        self.read.lock().query_row("SELECT id FROM samples WHERE path = ?", [path], |r| r.get(0)).optional()
    }

    /// Points a sample at its file's new place in another source (`dir` relative to it, `/`-separated;
    /// `name` without the extension, which a free name may have changed), keeping its id and so
    /// everything about it: its description, tempo and key set by hand, plays.
    pub fn move_sample(&self, id: i64, source_id: i64, path: &str, dir: &str, name: &str, size: i64, mtime: i64) -> DbResult<()> {
        let mut conn = self.write.lock();
        let tx = conn.transaction()?;
        // A row left over for a file that's gone would hold the path.
        tx.execute("DELETE FROM samples WHERE path = ?1 AND id != ?2", params![path, id])?;
        tx.execute(
            "UPDATE samples SET source_id = ?, path = ?, dir = ?, name = ?, size = ?, mtime = ? WHERE id = ?",
            params![source_id, path, dir, name, size, mtime, id],
        )?;
        refresh_fts(&tx, id)?;
        tx.commit()?;
        self.changed();
        Ok(())
    }

    /// Points samples at where their files are now, keeping each one's id and so everything about it. All of them, or none.
    pub fn move_samples(&self, files: &[MovedFile]) -> DbResult<()> {
        if files.is_empty() {
            return Ok(());
        }
        let mut conn = self.write.lock();
        let tx = conn.transaction()?;
        for f in files {
            // A row left over for a file that's gone would hold the path.
            tx.execute("DELETE FROM samples WHERE path = ?1 AND id != ?2", params![f.path, f.id])?;
            tx.execute(
                "UPDATE samples SET source_id = ?, path = ?, dir = ?, name = ? WHERE id = ?",
                params![f.source_id, f.path, f.dir, f.name, f.id],
            )?;
            refresh_fts(&tx, f.id)?;
        }
        tx.commit()?;
        self.changed();
        Ok(())
    }

    /// Points a library folder and all its samples at another place, keeping each one's id and so everything about it. All of
    /// it, or nothing.
    pub fn relink_source(&self, id: i64, path: &str, files: &[RelinkedFile]) -> DbResult<()> {
        let name = Path::new(path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| path.to_string());
        let mut conn = self.write.lock();
        let tx = conn.transaction()?;
        tx.execute("UPDATE sources SET path = ?, name = ?, online = 1 WHERE id = ?", params![path, name, id])?;
        // Unique and never real paths: the new place can be inside the old one, where a sample's new path is one another had.
        tx.execute("UPDATE samples SET path = char(0) || 'moving:' || id WHERE source_id = ?", [id])?;
        {
            let mut store = tx.prepare("UPDATE samples SET path = ?, dir = ?, name = ?, mtime = ? WHERE id = ?")?;
            for f in files {
                store.execute(params![f.path, f.dir, f.name, f.mtime, f.id])?;
                // The folder's name is searched too.
                refresh_fts(&tx, f.id)?;
            }
        }
        tx.commit()?;
        self.changed();
        Ok(())
    }

    // ---- leaving samples out, one by one ----

    /// Leaves samples out of the library, or lets them back in. Everything about them stays: favorites, tags, collections,
    /// tempo and key set by hand. Unsaved takes and samples on their way to the Trash aren't touched.
    pub fn exclude_samples(&self, ids: &[i64], excluded: bool) -> DbResult<()> {
        let (from, to) = if excluded { (0, EXCLUDED) } else { (EXCLUDED, 0) };
        self.set_excluded_state(ids, from, to).map(|_| ())
    }

    /// The samples of a library folder that were left out one by one, in folder and name order.
    pub fn excluded_samples(&self, source_id: i64) -> DbResult<Vec<SampleRow>> {
        let conn = self.read.lock();
        let mut stmt = conn.prepare(&format!(
            "SELECT {ROW_COLS} FROM samples s JOIN sources src ON src.id = s.source_id \
             WHERE s.excluded != 0 AND s.excluded = {EXCLUDED} AND s.source_id = ? ORDER BY s.dir COLLATE NATSORT, s.name COLLATE NATSORT"
        ))?;
        let rows = stmt.query_map([source_id], row_to_sample)?;
        rows.collect()
    }

    /// What moving these samples' files to the Trash would take with it. Samples on drives that aren't connected are only
    /// counted in `offline`, because their files stay where they are.
    pub fn removal_info(&self, ids: &[i64]) -> DbResult<RemovalInfo> {
        let conn = self.read.lock();
        let mut stmt = conn.prepare(
            "SELECT src.online, s.size, s.favorite, EXISTS(SELECT 1 FROM collection_items ci WHERE ci.sample_id = s.id) \
             FROM samples s JOIN sources src ON src.id = s.source_id WHERE s.id = ? AND s.excluded = 0 AND src.hidden = 0",
        )?;
        let mut info = RemovalInfo::default();
        for id in ids {
            let found = stmt.query_row([id], |r| Ok((r.get::<_, bool>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?))).optional()?;
            match found {
                Some((true, size, favorite, collected)) => {
                    info.files += 1;
                    info.bytes += size;
                    info.favorites += favorite;
                    info.in_collections += collected;
                }
                Some((false, ..)) => info.offline += 1,
                None => {}
            }
        }
        Ok(info)
    }

    /// Hides samples whose files are about to go to the Trash. Returns the ones it could: not unsaved takes, and not the
    /// ones on drives that aren't connected.
    pub fn hold_for_trash(&self, ids: &[i64]) -> DbResult<Vec<i64>> {
        self.set_excluded_state(ids, 0, HELD)
    }

    /// Shows samples on hold again: Undo, or a file the Trash wouldn't take.
    pub fn release_held(&self, ids: &[i64]) -> DbResult<()> {
        self.set_excluded_state(ids, HELD, 0).map(|_| ())
    }

    /// The files of the samples among these that are on hold for the Trash.
    pub fn held_for_trash(&self, ids: &[i64]) -> DbResult<Vec<HeldFile>> {
        let conn = self.read.lock();
        let mut stmt = conn.prepare(
            "SELECT s.id, s.name, s.path, src.path FROM samples s JOIN sources src ON src.id = s.source_id WHERE s.id = ? AND s.excluded = ?",
        )?;
        let mut out = Vec::new();
        for id in ids {
            let found = stmt.query_row([*id, HELD], |r| Ok(HeldFile { id: r.get(0)?, name: r.get(1)?, path: r.get(2)?, root: r.get(3)? })).optional()?;
            out.extend(found);
        }
        Ok(out)
    }

    /// Moves library samples from one state of the `excluded` column to another, and returns the ones that were in the first.
    fn set_excluded_state(&self, ids: &[i64], from: i64, to: i64) -> DbResult<Vec<i64>> {
        let mut conn = self.write.lock();
        let tx = conn.transaction()?;
        let changed = set_state(&tx, ids, from, to)?;
        tx.commit()?;
        drop(conn);
        self.changed();
        Ok(changed)
    }

    // ---- copies ----

    /// Samples that look like copies of another (the same length, format and waveform) and whose audio hasn't been read to make
    /// sure. The waveform leaves out nearly every sample that only happens to be as long as another, such as the loops of a pack.
    pub fn possible_copies(&self) -> DbResult<Vec<CopyFile>> {
        let conn = self.read.lock();
        let mut stmt = conn.prepare(&format!(
            "SELECT s.id, s.path, s.size, s.mtime FROM samples s JOIN sources src ON src.id = s.source_id \
             WHERE s.audio_id IS NULL AND s.status = 1 AND s.kind != 2 AND src.online = 1 AND {VISIBLE} \
             AND (s.duration, s.sample_rate, s.channels, s.peaks) IN (\
               SELECT s.duration, s.sample_rate, s.channels, s.peaks FROM samples s \
               WHERE s.status = 1 AND s.kind != 2 AND {VISIBLE} GROUP BY 1, 2, 3, 4 HAVING COUNT(*) > 1) \
             ORDER BY s.path"
        ))?;
        let rows = stmt.query_map([], |r| Ok(CopyFile { id: r.get(0)?, path: r.get(1)?, size: r.get(2)?, mtime: r.get(3)? }))?;
        rows.collect()
    }

    /// Stores what audio these files hold, unless they moved or changed since they were listed. Returns whether any of them has
    /// a copy.
    pub fn store_audio_ids(&self, read: &[(&CopyFile, AudioId)]) -> DbResult<bool> {
        let mut conn = self.write.lock();
        let tx = conn.transaction()?;
        let mut copies = false;
        {
            let mut store = tx.prepare("UPDATE samples SET audio_id = ? WHERE id = ? AND path = ? AND size = ? AND mtime = ?")?;
            for (file, audio) in read {
                store.execute(params![audio.as_slice(), file.id, file.path, file.size, file.mtime])?;
            }
            let mut shared = tx.prepare("SELECT EXISTS(SELECT 1 FROM samples WHERE audio_id = ? AND id != ?)")?;
            for (file, audio) in read {
                copies = copies || shared.query_row(params![audio.as_slice(), file.id], |r| r.get(0))?;
            }
        }
        tx.commit()?;
        Ok(copies)
    }

    /// The samples in the library with the same audio as this one, itself among them, the one that stands for them first.
    /// Empty when it's the only one.
    pub fn copies_of(&self, id: i64) -> DbResult<Vec<SampleRow>> {
        let conn = self.read.lock();
        let mut stmt = conn.prepare(&format!(
            "SELECT {ROW_COLS} FROM samples s JOIN sources src ON src.id = s.source_id \
             WHERE s.audio_id = (SELECT audio_id FROM samples WHERE id = ?) AND {VISIBLE} ORDER BY {COPY_ORDER}"
        ))?;
        let mut rows = stmt.query_map([id], row_to_sample)?.collect::<DbResult<Vec<_>>>()?;
        if rows.len() < 2 {
            return Ok(Vec::new());
        }
        count_copies(&conn, &mut rows)?;
        Ok(rows)
    }

    /// Which sound each sample with copies is, and its place among them. A sample whose copies were all left out of the library is
    /// in there too, alone in its place.
    pub fn copied_sounds(&self) -> DbResult<HashMap<i64, CopyPlace>> {
        let conn = self.read.lock();
        let mut stmt = conn.prepare(&format!(
            "SELECT s.id, DENSE_RANK() OVER (ORDER BY s.audio_id), ROW_NUMBER() OVER (PARTITION BY s.audio_id ORDER BY {COPY_ORDER}) - 1 \
             FROM samples s JOIN sources src ON src.id = s.source_id WHERE s.audio_id IN ({COPIED}) AND {VISIBLE}"
        ))?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, CopyPlace { sound: r.get(1)?, place: r.get(2)? })))?;
        rows.collect()
    }

    /// Which of these samples have a copy in the library that isn't one of them, and where those copies are.
    pub fn copies_left(&self, ids: &[i64]) -> DbResult<CopiesLeft> {
        let conn = self.read.lock();
        let mut stmt = conn.prepare(&format!(
            "SELECT DISTINCT t.id, s.source_id, s.dir FROM samples t JOIN samples s ON s.audio_id = t.audio_id AND s.id != t.id \
             WHERE t.id IN (SELECT value FROM json_each(?1)) AND t.audio_id IS NOT NULL \
             AND s.id NOT IN (SELECT value FROM json_each(?1)) AND {VISIBLE}"
        ))?;
        let rows = stmt
            .query_map([json_ids(ids.iter().copied())], |r| Ok((r.get::<_, i64>(0)?, Place { source_id: r.get(1)?, dir: r.get(2)? })))?
            .collect::<DbResult<Vec<_>>>()?;
        let samples: HashSet<i64> = rows.iter().map(|(id, _)| *id).collect();
        let place = rows.first().map(|(_, place)| place.clone()).filter(|first| rows.iter().all(|(_, place)| place == first));
        Ok(CopiesLeft { samples: samples.len() as i64, place })
    }

    /// Every copy in the library, the ones of a sound together with the one that stands for them first.
    pub fn copy_rows(&self) -> DbResult<Vec<CopyRow>> {
        let conn = self.read.lock();
        let mut stmt = conn.prepare(&format!(
            "SELECT s.id, s.audio_id, s.source_id, s.dir, s.name, s.favorite, \
             EXISTS(SELECT 1 FROM collection_items ci WHERE ci.sample_id = s.id), src.online \
             FROM samples s JOIN sources src ON src.id = s.source_id \
             WHERE s.audio_id IN ({COPIED}) AND {VISIBLE} ORDER BY s.audio_id, {COPY_ORDER}"
        ))?;
        let rows = stmt.query_map([], |r| {
            Ok(CopyRow {
                id: r.get(0)?,
                audio: r.get(1)?,
                source_id: r.get(2)?,
                dir: r.get(3)?,
                name: r.get(4)?,
                favorite: r.get(5)?,
                collected: r.get(6)?,
                online: r.get(7)?,
            })
        })?;
        rows.collect()
    }

    /// How many samples are right inside each folder that has any, by library folder and `dir`.
    pub fn folder_sizes(&self) -> DbResult<BTreeMap<(i64, String), i64>> {
        let conn = self.read.lock();
        let mut stmt = conn.prepare(&format!("SELECT s.source_id, s.dir, COUNT(*) FROM samples s WHERE s.kind != 2 AND {VISIBLE} GROUP BY 1, 2"))?;
        let rows = stmt.query_map([], |r| Ok(((r.get(0)?, r.get(1)?), r.get(2)?)))?;
        rows.collect()
    }

    /// The files of these samples, as they were when Saga last read them.
    pub fn copy_files(&self, ids: &[i64]) -> DbResult<HashMap<i64, CopyFile>> {
        let conn = self.read.lock();
        let mut stmt = conn.prepare("SELECT id, path, size, mtime FROM samples WHERE id IN (SELECT value FROM json_each(?))")?;
        let rows = stmt.query_map([json_ids(ids.iter().copied())], |r| {
            Ok((r.get(0)?, CopyFile { id: r.get(0)?, path: r.get(1)?, size: r.get(2)?, mtime: r.get(3)? }))
        })?;
        rows.collect()
    }

    /// Takes the other copies of these sounds out of the library, or holds them for the Trash (`trash`), and hands what you'd
    /// marked them with to the one that's kept: favorite, tags, collections, and tempo and key set by hand where it has none of
    /// its own. A copy only leaves while the one that's kept is in the library with exactly the same audio, and within reach when
    /// files are to go. All of it happens, or none.
    pub fn keep_copies(&self, choices: &[KeepCopy], trash: bool) -> DbResult<KeptCopies> {
        let mut conn = self.write.lock();
        let tx = conn.transaction()?;
        let mut out = KeptCopies::default();
        {
            let mut same = tx.prepare(&format!(
                "SELECT EXISTS(SELECT 1 FROM samples s JOIN sources src ON src.id = s.source_id JOIN samples t ON t.audio_id = s.audio_id \
                 WHERE s.id = ?1 AND t.id = ?2 AND s.id != t.id AND (src.online = 1 OR ?3) AND {VISIBLE})"
            ))?;
            for c in choices {
                let mut copies = Vec::with_capacity(c.gone.len());
                for &id in &c.gone {
                    if same.query_row(params![c.keep, id, !trash], |r| r.get(0))? {
                        copies.push(id);
                    }
                }
                let gone = set_state(&tx, &copies, 0, if trash { HELD } else { EXCLUDED })?;
                out.stayed += (c.gone.len() - gone.len()) as i64;
                out.given.extend(hand_over(&tx, c.keep, &gone)?);
                out.gone.extend(gone);
            }
        }
        tx.commit()?;
        drop(conn);
        self.changed();
        Ok(out)
    }

    /// Undoes `keep_copies`: the copies come back, and the ones that were kept lose what they took over. Anything you changed on
    /// them since stays.
    pub fn undo_keep_copies(&self, kept: &KeptCopies, trash: bool) -> DbResult<()> {
        let mut conn = self.write.lock();
        let tx = conn.transaction()?;
        set_state(&tx, &kept.gone, if trash { HELD } else { EXCLUDED }, 0)?;
        for g in &kept.given {
            take_back(&tx, g)?;
        }
        tx.commit()?;
        drop(conn);
        self.changed();
        Ok(())
    }

    // ---- scanning ----

    /// Files already indexed for a source, optionally limited to one path and everything under it:
    /// the path as stored, and the same path relative to the source (`/`-separated).
    /// Every indexed file of a source (or under one of its folders): path → (id, size, mtime,
    /// whether its created time is stored).
    pub fn files_under(&self, source_id: i64, under: Option<(&str, &str)>) -> DbResult<HashMap<String, (i64, i64, i64, bool)>> {
        let conn = self.read.lock();
        let mut out = HashMap::new();
        let mut collect = |stmt: &mut rusqlite::Statement, p: &[&dyn rusqlite::ToSql]| -> DbResult<()> {
            let rows = stmt.query_map(p, |r| Ok((r.get::<_, String>(0)?, (r.get(1)?, r.get(2)?, r.get(3)?, r.get::<_, Option<i64>>(4)?.is_some()))))?;
            for row in rows {
                let (path, v) = row?;
                out.insert(path, v);
            }
            Ok(())
        };
        match under {
            Some((path, rel)) => {
                let mut stmt = conn.prepare(&format!("SELECT path, id, size, mtime, created FROM samples WHERE source_id = ?1 AND {UNDER}"))?;
                collect(&mut stmt, &[&source_id, &path, &rel])?;
            }
            None => {
                let mut stmt = conn.prepare("SELECT path, id, size, mtime, created FROM samples WHERE source_id = ?1")?;
                collect(&mut stmt, &[&source_id])?;
            }
        }
        Ok(out)
    }

    /// Inserts new files and refreshes changed ones from their names alone; analysis fills in the rest.
    pub fn upsert_files(&self, source_id: i64, source_name: &str, files: &[ScannedFile]) -> DbResult<()> {
        let mut conn = self.write.lock();
        let tx = conn.transaction()?;
        {
            let mut insert = tx.prepare(
                "INSERT INTO samples(source_id, path, dir, name, ext, size, mtime, bpm, bpm_source, key_pc, key_mode, key_source, \
                 kind, category, auto_tags, status, added_at, created) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
            )?;
            let mut update = tx.prepare(
                "UPDATE samples SET size = ?, mtime = ?, bpm = ?, bpm_source = ?, key_pc = ?, key_mode = ?, key_source = ?, \
                 kind = ?, category = ?, auto_tags = ?, status = 0, audio_id = NULL, created = COALESCE(?, created) WHERE id = ?",
            )?;
            let mut fts_del = tx.prepare("DELETE FROM samples_fts WHERE rowid = ?")?;
            let mut fts_ins = tx.prepare("INSERT INTO samples_fts(rowid, text) VALUES(?, ?)")?;
            let mut stored = tx.prepare("SELECT user_tags, user_bpm, user_key_pc, user_key_mode FROM samples WHERE id = ?")?;
            let added = now();
            for f in files {
                let dirs: Vec<&str> = f.dir.split('/').filter(|s| !s.is_empty()).collect();
                let name = meta::parse_name(&f.name, &dirs);
                let mut r = if midi::MIDI_EXTENSIONS.contains(&f.ext.as_str()) {
                    midi::resolve_name(&name)
                } else {
                    meta::resolve(&name, &Default::default(), None)
                };
                let (ut, user) = match f.existing {
                    Some(id) => stored.query_row([id], |r| Ok((r.get::<_, String>(0)?, user_values(r, 1)?)))?,
                    None => (",".to_string(), UserValues::default()),
                };
                user.apply(&mut r);
                let (kpc, kmode) = r.key.map(|k| (Some(k.pc as i64), Some(k.mode as i64))).unwrap_or((None, None));
                let tags = join_tags(&r.tags);
                let id = match f.existing {
                    Some(id) => {
                        update.execute(params![
                            f.size, f.mtime, r.bpm, r.bpm_source as i64, kpc, kmode, r.key_source as i64, r.kind as i64,
                            r.category, tags, f.created, id
                        ])?;
                        fts_del.execute([id])?;
                        id
                    }
                    None => {
                        insert.execute(params![
                            source_id, f.path, f.dir, f.name, f.ext, f.size, f.mtime, r.bpm, r.bpm_source as i64, kpc,
                            kmode, r.key_source as i64, r.kind as i64, r.category, tags, added, f.created
                        ])?;
                        tx.last_insert_rowid()
                    }
                };
                fts_ins.execute(params![id, with_user_tags(&fts_text(source_name, &f.dir, &f.name, &f.ext, &r), &ut)])?;
            }
        }
        tx.commit()?;
        self.changed();
        Ok(())
    }

    pub fn delete_ids(&self, ids: &[i64]) -> DbResult<()> {
        let mut conn = self.write.lock();
        let tx = conn.transaction()?;
        {
            let mut stmt = tx.prepare("DELETE FROM samples WHERE id = ?")?;
            for id in ids {
                stmt.execute([id])?;
            }
        }
        tx.commit()?;
        self.changed();
        Ok(())
    }

    /// Removes a file, or a folder and everything in it, from the index. `rel` is `path` relative
    /// to the source (`/`-separated).
    pub fn delete_under(&self, source_id: i64, path: &str, rel: &str) -> DbResult<usize> {
        let n = self
            .write
            .lock()
            .execute(&format!("DELETE FROM samples WHERE source_id = ?1 AND {UNDER}"), params![source_id, path, rel])?;
        self.changed();
        Ok(n)
    }

    /// Removes a subfolder of a source (relative, `/`-separated) and everything in it from the index.
    pub fn delete_dir(&self, source_id: i64, dir: &str) -> DbResult<usize> {
        let n = self.write.lock().execute(
            "DELETE FROM samples WHERE source_id = ?1 AND (dir = ?2 OR substr(dir, 1, length(?2) + 1) = ?2 || '/')",
            params![source_id, dir],
        )?;
        self.changed();
        Ok(n)
    }

    /// New or changed files, then files analyzed by an older version, then files that failed
    /// before the decoder last learned to open more files, oldest first.
    pub fn pending(&self, source_id: Option<i64>) -> DbResult<Vec<PendingFile>> {
        let conn = self.read.lock();
        let mut stmt = conn.prepare(&format!(
            "SELECT s.id, s.path, s.dir, s.name, s.ext, src.name, s.status FROM samples s JOIN sources src ON src.id = s.source_id \
             WHERE {WAITING} AND {INCLUDED} AND src.online = 1 AND (?1 IS NULL OR s.source_id = ?1) ORDER BY s.status, s.id"
        ))?;
        let rows = stmt.query_map(params![source_id, analysis::VERSION, analysis::DECODE_VERSION, midi::VERSION], pending_of)?;
        rows.collect()
    }

    /// Whether anything in a library folder still waits for analysis.
    pub fn has_pending(&self, source_id: i64) -> DbResult<bool> {
        self.read.lock().query_row(
            &format!(
                "SELECT EXISTS(SELECT 1 FROM samples s JOIN sources src ON src.id = s.source_id \
                 WHERE {WAITING} AND {INCLUDED} AND src.online = 1 AND s.source_id = ?1)"
            ),
            params![source_id, analysis::VERSION, analysis::DECODE_VERSION, midi::VERSION],
            |r| r.get(0),
        )
    }

    /// A sample as it is now, to analyze: its file may have moved since it was queued. None once
    /// it has left the library.
    pub fn pending_file(&self, id: i64) -> DbResult<Option<PendingFile>> {
        self.read
            .lock()
            .query_row(
                "SELECT s.id, s.path, s.dir, s.name, s.ext, src.name, s.status FROM samples s JOIN sources src ON src.id = s.source_id WHERE s.id = ?",
                [id],
                pending_of,
            )
            .optional()
    }

    /// Samples with a sound description (on connected drives), and samples still waiting for one.
    pub fn description_counts(&self) -> DbResult<(i64, i64)> {
        // `?1` is unused here; it keeps `WAITING`'s numbering.
        self.read.lock().query_row(
            &format!(
                "SELECT COALESCE(SUM(s.status = 1 AND s.features IS NOT NULL), 0), COALESCE(SUM({WAITING}), 0) \
                 FROM samples s JOIN sources src ON src.id = s.source_id WHERE src.online = 1 AND src.hidden = 0 AND {INCLUDED} AND ?1 IS NULL"
            ),
            params![None::<i64>, analysis::VERSION, analysis::DECODE_VERSION, midi::VERSION],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
    }

    pub fn feature_rows(&self) -> DbResult<Vec<FeatureRow>> {
        let conn = self.read.lock();
        let mut stmt = conn.prepare(&format!(
            "SELECT s.id, s.kind, s.source_id, s.category, s.features FROM samples s JOIN sources src ON src.id = s.source_id \
             WHERE s.status = 1 AND s.features IS NOT NULL AND src.online = 1 AND src.hidden = 0 AND {INCLUDED} ORDER BY s.id"
        ))?;
        let rows = stmt.query_map([], |r| {
            let blob: Vec<u8> = r.get(4)?;
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, blob))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (id, kind, source_id, category, blob) = row?;
            if let Some(features) = features::from_blob(&blob) {
                out.push(FeatureRow { id, kind, source_id, category, features });
            }
        }
        Ok(out)
    }

    /// Stores analysis results. Returns the samples whose file moved while a failed analysis ran:
    /// they failed because their file had gone from where it was read, so they're still waiting.
    pub fn apply_analysis(&self, outcomes: &[AnalysisOutcome]) -> DbResult<Vec<i64>> {
        let mut moved = Vec::new();
        let mut conn = self.write.lock();
        let tx = conn.transaction()?;
        {
            let mut ok = tx.prepare(
                "UPDATE samples SET duration = ?, sample_rate = ?, channels = ?, bit_depth = ?, bpm = ?, bpm_source = ?, \
                 key_pc = ?, key_mode = ?, key_source = ?, kind = ?, category = ?, auto_tags = ?, peak_db = ?, loudness = ?, \
                 peaks = ?, features = ?, beats = ?, bar_beats = ?, roll = ?, analysis_version = ?, status = 1 WHERE id = ?",
            )?;
            let mut failed = tx.prepare("UPDATE samples SET status = 2, analysis_version = ? WHERE id = ?")?;
            let mut fts_del = tx.prepare("DELETE FROM samples_fts WHERE rowid = ?")?;
            let mut fts_ins = tx.prepare("INSERT INTO samples_fts(rowid, text) VALUES(?, ?)")?;
            let mut stored = tx.prepare(
                "SELECT s.user_tags, s.user_bpm, s.user_key_pc, s.user_key_mode, src.name, s.dir, s.name, s.ext, s.path \
                 FROM samples s JOIN sources src ON src.id = s.source_id WHERE s.id = ?",
            )?;
            let mut path_of = tx.prepare("SELECT path FROM samples WHERE id = ?")?;
            for o in outcomes {
                match &o.result {
                    Ok((info, resolved, text)) => {
                        let found = stored
                            .query_row([o.id], |r| {
                                Ok((
                                    r.get::<_, String>(0)?,
                                    user_values(r, 1)?,
                                    r.get::<_, String>(4)?,
                                    r.get::<_, String>(5)?,
                                    r.get::<_, String>(6)?,
                                    r.get::<_, String>(7)?,
                                    r.get::<_, String>(8)?,
                                ))
                            })
                            .optional()?;
                        // Removed while it was being analyzed.
                        let Some((ut, user, source_name, dir, name, ext, path)) = found else { continue };
                        // Tempo and key set by hand stay, and the indexed text follows them. A file
                        // that moved while it was read sounds the same, but its folder and name are new.
                        let mut r = resolved.clone();
                        let text = if user.is_empty() && path == o.path {
                            text.clone()
                        } else {
                            user.apply(&mut r);
                            fts_text(&source_name, &dir, &name, &ext, &r)
                        };
                        let (kpc, kmode) = r.key.map(|k| (Some(k.pc as i64), Some(k.mode as i64))).unwrap_or((None, None));
                        let changed = match info {
                            Analyzed::Audio(info) => ok.execute(params![
                                info.duration,
                                info.sample_rate,
                                info.channels,
                                info.bit_depth,
                                r.bpm,
                                r.bpm_source as i64,
                                kpc,
                                kmode,
                                r.key_source as i64,
                                r.kind as i64,
                                r.category,
                                join_tags(&r.tags),
                                info.peak_db,
                                info.loudness,
                                info.peaks,
                                info.sound.as_ref().map(|s| features::to_blob(&s.features)),
                                None::<f64>,
                                None::<f64>,
                                None::<Vec<u8>>,
                                analysis::VERSION,
                                o.id
                            ])?,
                            Analyzed::Midi(m) => ok.execute(params![
                                // Seconds at the tempo it plays at, which may be one set by hand.
                                r.bpm.filter(|b| *b > 0.0).map_or(m.duration, |b| m.beats * 60.0 / b),
                                None::<i64>,
                                None::<i64>,
                                None::<i64>,
                                r.bpm,
                                r.bpm_source as i64,
                                kpc,
                                kmode,
                                r.key_source as i64,
                                Kind::Midi as i64,
                                r.category,
                                join_tags(&r.tags),
                                None::<f64>,
                                None::<f64>,
                                None::<Vec<u8>>,
                                None::<Vec<u8>>,
                                m.beats,
                                m.bar_beats,
                                m.roll,
                                midi::VERSION,
                                o.id
                            ])?,
                        };
                        if changed > 0 {
                            fts_del.execute([o.id])?;
                            fts_ins.execute(params![o.id, with_user_tags(&text, &ut)])?;
                        }
                    }
                    Err(_) => {
                        let now: Option<String> = path_of.query_row([o.id], |r| r.get(0)).optional()?;
                        match now {
                            // Failing now is final, but a file that went from under the decoder hasn't
                            // been tried where it is: a take saved into Recordings, say.
                            Some(p) if p != o.path => moved.push(o.id),
                            _ => {
                                let midi = midi::is_midi_path(Path::new(&o.path));
                                failed.execute([if midi { midi::VERSION } else { analysis::DECODE_VERSION }, o.id])?;
                            }
                        }
                    }
                }
            }
        }
        tx.commit()?;
        self.changed();
        Ok(moved)
    }

    // ---- browsing ----

    pub fn query(&self, req: &QueryRequest) -> DbResult<QueryResult> {
        let parsed = query::parse_search(&req.filters);
        let conn = self.read.lock();
        let (w, folded) = matching(&conn, &parsed, Omit::Nothing, now())?;
        let order = query::order_by(&req.sort, req.desc, w.has_text, req.seed, query::fit_mask(&parsed.filters));
        let total: i64 = conn.query_row(
            &format!("SELECT COUNT(*) FROM samples s {} WHERE {}", w.join, w.clause),
            params_from_iter(w.params.iter()),
            |r| r.get(0),
        )?;
        let limit = req.limit.clamp(1, 1000);
        let offset = req.offset.max(0);
        let sql = format!(
            "SELECT {ROW_COLS} FROM samples s JOIN sources src ON src.id = s.source_id {} WHERE {} ORDER BY {} LIMIT {} OFFSET {}",
            w.join, w.clause, order, limit, offset
        );
        let mut stmt = conn.prepare(&sql)?;
        let mut rows = stmt.query_map(params_from_iter(w.params.iter()), row_to_sample)?.collect::<DbResult<Vec<_>>>()?;
        count_copies(&conn, &mut rows)?;
        Ok(QueryResult { total, folded, offset, rows })
    }

    pub fn sample(&self, id: i64) -> DbResult<Option<SampleRow>> {
        let conn = self.read.lock();
        let mut row = conn
            .query_row(
                &format!("SELECT {ROW_COLS} FROM samples s JOIN sources src ON src.id = s.source_id WHERE s.id = ?"),
                [id],
                row_to_sample,
            )
            .optional()?;
        if let Some(row) = &mut row {
            count_copies(&conn, std::slice::from_mut(row))?;
        }
        Ok(row)
    }

    /// The notes in a sample's stored description, or None until it has one.
    pub fn pitch_profile(&self, id: i64) -> DbResult<Option<PitchProfile>> {
        let blob: Option<Vec<u8>> = self.read.lock().query_row("SELECT features FROM samples WHERE id = ?", [id], |r| r.get(0)).optional()?.flatten();
        Ok(blob.and_then(|b| features::from_blob(&b)).and_then(|f| features::pitch_profile(&f)))
    }

    /// Rows for these ids, in the same order (missing ones are skipped).
    pub fn samples_by_ids(&self, ids: &[i64]) -> DbResult<Vec<SampleRow>> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.read.lock();
        let mut rows: HashMap<i64, SampleRow> = HashMap::new();
        // In chunks, well under SQLite's limit on parameters, for selections of the whole library.
        for chunk in ids.chunks(500) {
            let sql = format!(
                "SELECT {ROW_COLS} FROM samples s JOIN sources src ON src.id = s.source_id WHERE s.id IN ({})",
                vec!["?"; chunk.len()].join(", ")
            );
            let mut stmt = conn.prepare(&sql)?;
            for row in stmt.query_map(params_from_iter(chunk.iter()), row_to_sample)? {
                let row = row?;
                rows.insert(row.id, row);
            }
        }
        let mut out: Vec<SampleRow> = ids.iter().filter_map(|id| rows.remove(id)).collect();
        count_copies(&conn, &mut out)?;
        Ok(out)
    }

    /// Ids of every sample the filters match. With `order` (sort, descending, seed, as in a
    /// `QueryRequest`) they come in the list's order; without it, in no particular order.
    pub fn matching_ids(&self, filters: &Filters, order: Option<(&str, bool, i64)>) -> DbResult<Vec<i64>> {
        let parsed = query::parse_search(filters);
        let conn = self.read.lock();
        let (w, _) = matching(&conn, &parsed, Omit::Nothing, now())?;
        let order = match order {
            Some((sort, desc, seed)) => format!(" ORDER BY {}", query::order_by(sort, desc, w.has_text, seed, query::fit_mask(&parsed.filters))),
            None => String::new(),
        };
        let mut stmt = conn.prepare(&format!("SELECT s.id FROM samples s {} WHERE {}{order}", w.join, w.clause))?;
        let rows = stmt.query_map(params_from_iter(w.params.iter()), |r| r.get(0))?;
        rows.collect()
    }

    /// The samples these filters match that share a row in the list, because their audio is the same: a group for each such row, the
    /// one it shows first. Empty when the filters don't fold copies.
    pub fn shared_rows(&self, filters: &Filters) -> DbResult<Vec<Vec<i64>>> {
        if !filters.fold_copies {
            return Ok(Vec::new());
        }
        let w = query::build_where(&query::parse_search(filters), Omit::Nothing, now());
        let conn = self.read.lock();
        // The same matches in the same order as `fold_copies` has them, so the first of a group is the one that stays.
        let mut stmt = conn.prepare(&format!(
            "SELECT s.audio_id, s.id FROM samples s JOIN sources src ON src.id = s.source_id {} \
             WHERE {} AND s.audio_id IN ({COPIED}) ORDER BY s.audio_id, {COPY_ORDER}",
            w.join, w.clause
        ))?;
        let rows = stmt.query_map(params_from_iter(w.params.iter()), |r| Ok((r.get::<_, Vec<u8>>(0)?, r.get::<_, i64>(1)?)))?.collect::<DbResult<Vec<_>>>()?;
        Ok(rows.chunk_by(|a, b| a.0 == b.0).filter(|g| g.len() > 1).map(|g| g.iter().map(|(_, id)| *id).collect()).collect())
    }

    /// Path and whether its drive is currently connected.
    pub fn sample_path(&self, id: i64) -> DbResult<Option<(String, bool)>> {
        self.read
            .lock()
            .query_row(
                "SELECT s.path, src.online FROM samples s JOIN sources src ON src.id = s.source_id WHERE s.id = ?",
                [id],
                |r| Ok((r.get(0)?, r.get::<_, i64>(1)? == 1)),
            )
            .optional()
    }

    pub fn ids_for_paths(&self, paths: &[String]) -> DbResult<Vec<i64>> {
        let conn = self.read.lock();
        let mut stmt = conn.prepare("SELECT id FROM samples WHERE path = ?")?;
        let mut ids = Vec::new();
        for p in paths {
            if let Some(id) = stmt.query_row([p], |r| r.get(0)).optional()? {
                ids.push(id);
            }
        }
        Ok(ids)
    }

    pub fn facets(&self, filters: &Filters) -> DbResult<Facets> {
        let parsed = query::parse_search(filters);
        let t = now();
        let conn = self.read.lock();
        let mut facets = Facets::default();

        let all = matching(&conn, &parsed, Omit::Nothing, t)?.0;
        facets.total = conn.query_row(
            &format!("SELECT COUNT(*) FROM samples s {} WHERE {}", all.join, all.clause),
            params_from_iter(all.params.iter()),
            |r| r.get(0),
        )?;

        let (w, _) = matching(&conn, &parsed, Omit::Kind, t)?;
        let mut stmt = conn.prepare(&format!("SELECT s.kind, COUNT(*) FROM samples s {} WHERE {} GROUP BY s.kind", w.join, w.clause))?;
        for row in stmt.query_map(params_from_iter(w.params.iter()), |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))? {
            let (kind, n) = row?;
            match Kind::from_db(kind) {
                Kind::Loop => facets.loops = n,
                Kind::OneShot => facets.oneshots = n,
                Kind::Midi => facets.midi = n,
            }
        }

        let (w, _) = matching(&conn, &parsed, Omit::Categories, t)?;
        let mut stmt = conn.prepare(&format!(
            "SELECT s.category, COUNT(*) FROM samples s {} WHERE {} AND s.category IS NOT NULL GROUP BY s.category",
            w.join, w.clause
        ))?;
        let mut cats: HashMap<String, i64> = HashMap::new();
        for row in stmt.query_map(params_from_iter(w.params.iter()), |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
            let (c, n) = row?;
            cats.insert(c, n);
        }
        facets.categories = meta::CATEGORIES.iter().filter_map(|(c, _)| cats.get(*c).map(|n| (c.to_string(), *n))).collect();

        let (w, _) = matching(&conn, &parsed, Omit::Bpm, t)?;
        facets.bpm_hist = vec![0; BPM_HIST_BINS];
        let mut stmt = conn.prepare(&format!("SELECT s.bpm FROM samples s {} WHERE {} AND s.bpm IS NOT NULL", w.join, w.clause))?;
        for bpm in stmt.query_map(params_from_iter(w.params.iter()), |r| r.get::<_, f64>(0))? {
            let bin = ((bpm? - BPM_HIST_MIN) / BPM_HIST_STEP).floor();
            if bin >= 0.0 && (bin as usize) < BPM_HIST_BINS {
                facets.bpm_hist[bin as usize] += 1;
            }
        }

        let (w, _) = matching(&conn, &parsed, Omit::Duration, t)?;
        facets.dur_hist = vec![0; DUR_HIST_BINS];
        let (lo, hi) = (DUR_HIST_MIN.ln(), DUR_HIST_MAX.ln());
        let mut stmt = conn.prepare(&format!("SELECT s.duration FROM samples s {} WHERE {} AND s.duration > 0", w.join, w.clause))?;
        for d in stmt.query_map(params_from_iter(w.params.iter()), |r| r.get::<_, f64>(0))? {
            let x = (d?.ln() - lo) / (hi - lo) * DUR_HIST_BINS as f64;
            facets.dur_hist[(x.floor().max(0.0) as usize).min(DUR_HIST_BINS - 1)] += 1;
        }

        let (w, _) = matching(&conn, &parsed, Omit::Key, t)?;
        facets.keys = vec![0; 24];
        let mut stmt = conn.prepare(&format!(
            "SELECT s.key_pc * 2 + s.key_mode, COUNT(*) FROM samples s {} WHERE {} AND s.key_mode IN (0, 1) GROUP BY 1",
            w.join, w.clause
        ))?;
        for row in stmt.query_map(params_from_iter(w.params.iter()), |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))? {
            let (code, n) = row?;
            if (0..24).contains(&code) {
                facets.keys[code as usize] = n;
            }
        }

        let mut tag_counts: HashMap<String, i64> = HashMap::new();
        let mut stmt =
            conn.prepare(&format!("SELECT s.auto_tags, s.user_tags FROM samples s {} WHERE {}", all.join, all.clause))?;
        for row in stmt.query_map(params_from_iter(all.params.iter()), |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
            let (a, u) = row?;
            for t in split_tags(&a).into_iter().chain(split_tags(&u)) {
                *tag_counts.entry(t).or_default() += 1;
            }
        }
        let mut tags: Vec<(String, i64)> = tag_counts.into_iter().collect();
        tags.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        tags.truncate(16);
        facets.tags = tags;

        Ok(facets)
    }

    /// The sidebar's counts. They count what "All" lists, so MIDI files only show in `midi`.
    pub fn stats(&self) -> DbResult<LibraryStats> {
        let conn = self.read.lock();
        conn.query_row(
            &format!(
                "SELECT COALESCE(SUM(kind != 2), 0), COALESCE(SUM(favorite AND kind != 2), 0), COALESCE(SUM(kind = 1), 0), \
                 COALESCE(SUM(kind = 0), 0), COALESCE(SUM(added_at >= ?1 AND kind != 2), 0), \
                 COALESCE(SUM(last_played IS NOT NULL AND kind != 2), 0), COALESCE(SUM(kind = 2), 0), \
                 COUNT(audio_id) - COUNT(DISTINCT audio_id) FROM samples s WHERE {VISIBLE}"
            ),
            [now() - query::RECENT_DAYS * 86_400],
            |r| {
                Ok(LibraryStats {
                    total: r.get(0)?,
                    favorites: r.get(1)?,
                    loops: r.get(2)?,
                    oneshots: r.get(3)?,
                    recently_added: r.get(4)?,
                    played: r.get(5)?,
                    midi: r.get(6)?,
                    copies: r.get(7)?,
                })
            },
        )
    }

    /// One-shots in `category` that could stand in for a drum in MIDI previews, best first:
    /// names without any of `avoid`, then favorites, then the most played, then by name. The name
    /// must contain one of `with` (when given) and none of `without`.
    pub fn kit_candidates(&self, category: &str, with: &[&str], without: &[&str], avoid: &[&str], limit: usize) -> DbResult<Vec<KitSample>> {
        let mut sql = format!(
            "SELECT s.id, s.name, s.ext, s.path FROM samples s JOIN sources src ON src.id = s.source_id \
             WHERE {VISIBLE} AND src.online = 1 AND s.kind = 0 AND s.status != 2 AND s.category = ?"
        );
        let mut args: Vec<String> = vec![category.to_string()];
        if !with.is_empty() {
            sql += &format!(" AND ({})", vec!["s.name LIKE ?"; with.len()].join(" OR "));
            args.extend(with.iter().map(|w| format!("%{w}%")));
        }
        for w in without {
            sql += " AND s.name NOT LIKE ?";
            args.push(format!("%{w}%"));
        }
        sql += " ORDER BY ";
        for w in avoid {
            sql += "(s.name LIKE ?), ";
            args.push(format!("%{w}%"));
        }
        sql += &format!("s.favorite DESC, s.play_count DESC, s.name COLLATE NATSORT LIMIT {}", limit.max(1));
        let conn = self.read.lock();
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(args.iter()), kit_sample_of)?;
        rows.collect()
    }

    /// A one-shot picked for the MIDI drum kit, while it's still in the library and its drive is connected.
    pub fn kit_sample(&self, id: i64) -> DbResult<Option<KitSample>> {
        self.read
            .lock()
            .query_row(
                &format!(
                    "SELECT s.id, s.name, s.ext, s.path FROM samples s JOIN sources src ON src.id = s.source_id \
                     WHERE s.id = ? AND {VISIBLE} AND src.online = 1 AND s.kind != 2"
                ),
                [id],
                kit_sample_of,
            )
            .optional()
    }

    /// Immediate subfolders of `parent` within a source, with recursive sample counts.
    pub fn dirs(&self, source_id: i64, parent: &str) -> DbResult<Vec<DirNode>> {
        let parent = parent.trim_matches('/');
        let conn = self.read.lock();
        let mut stmt = conn.prepare(&format!(
            "SELECT dir, COUNT(*) FROM samples s WHERE source_id = ?1 AND {INCLUDED} \
             AND (?2 = '' OR dir = ?2 OR substr(dir, 1, length(?2) + 1) = ?2 || '/') GROUP BY dir"
        ))?;
        let mut children: BTreeMap<String, (i64, bool)> = BTreeMap::new();
        for row in stmt.query_map(params![source_id, parent], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
            let (dir, n) = row?;
            if dir == parent {
                continue;
            }
            let rest = if parent.is_empty() { dir.as_str() } else { &dir[parent.len() + 1..] };
            let mut segs = rest.splitn(2, '/');
            let child = segs.next().unwrap_or_default().to_string();
            let deeper = segs.next().is_some();
            let e = children.entry(child).or_insert((0, false));
            e.0 += n;
            e.1 |= deeper;
        }
        let mut out: Vec<DirNode> = children
            .into_iter()
            .map(|(name, (count, has_children))| DirNode {
                dir: if parent.is_empty() { name.clone() } else { format!("{parent}/{name}") },
                name,
                count,
                has_children,
            })
            .collect();
        out.sort_by(|a, b| natural_cmp(&a.name, &b.name));
        Ok(out)
    }

    // ---- user data ----

    pub fn set_favorite(&self, ids: &[i64], favorite: bool) -> DbResult<()> {
        let mut conn = self.write.lock();
        let tx = conn.transaction()?;
        {
            let mut stmt = tx.prepare("UPDATE samples SET favorite = ? WHERE id = ?")?;
            for id in ids {
                stmt.execute(params![favorite as i64, id])?;
            }
        }
        tx.commit()
    }

    pub fn set_user_tags(&self, id: i64, tags: &[String]) -> DbResult<()> {
        let tags = query::normalize_tags(tags);
        let conn = self.write.lock();
        conn.execute("UPDATE samples SET user_tags = ? WHERE id = ?", params![join_tags(&tags), id])?;
        let text: Option<String> = conn.query_row("SELECT text FROM samples_fts WHERE rowid = ?", [id], |r| r.get(0)).optional()?;
        if let Some(text) = text {
            let base = text.split(" |user| ").next().unwrap_or_default();
            conn.execute("DELETE FROM samples_fts WHERE rowid = ?", [id])?;
            conn.execute("INSERT INTO samples_fts(rowid, text) VALUES(?, ?)", params![id, with_user_tags(base, &join_tags(&tags))])?;
        }
        Ok(())
    }

    pub fn user_tags(&self, id: i64) -> DbResult<Vec<String>> {
        let s: Option<String> = self.read.lock().query_row("SELECT user_tags FROM samples WHERE id = ?", [id], |r| r.get(0)).optional()?;
        Ok(s.map(|s| split_tags(&s)).unwrap_or_default())
    }

    /// Sets the tempo and/or key of these samples by hand. Going back to what Saga found reads the
    /// file name again straight away and queues the sample for analysis, which fills in the rest;
    /// returns true when any sample was queued.
    pub fn set_user_values(&self, ids: &[i64], tempo: Option<&TempoChange>, key: Option<&KeyChange>) -> DbResult<bool> {
        let mut conn = self.write.lock();
        let tx = conn.transaction()?;
        let mut reanalyze = false;
        {
            let mut info = tx.prepare("SELECT name, dir, duration, user_bpm, user_key_pc, user_key_mode FROM samples WHERE id = ?")?;
            for &id in ids {
                let found = info
                    .query_row([id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<f64>>(2)?, user_values(r, 3)?)))
                    .optional()?;
                let Some((name, dir, duration, user)) = found else { continue };
                let named = || {
                    let dirs: Vec<&str> = dir.split('/').filter(|s| !s.is_empty()).collect();
                    meta::resolve(&meta::parse_name(&name, &dirs), &Default::default(), duration)
                };
                match tempo {
                    Some(TempoChange::Bpm { bpm }) => {
                        tx.execute("UPDATE samples SET user_bpm = ?1, bpm = ?1, bpm_source = 4 WHERE id = ?2", params![bpm, id])?;
                    }
                    Some(TempoChange::NoTempo) => {
                        tx.execute("UPDATE samples SET user_bpm = 0, bpm = NULL, bpm_source = 4 WHERE id = ?", [id])?;
                    }
                    Some(TempoChange::Detected) if user.bpm.is_some() => {
                        let r = named();
                        tx.execute("UPDATE samples SET user_bpm = NULL, bpm = ?, bpm_source = ?, status = 0 WHERE id = ?", params![r.bpm, r.bpm_source as i64, id])?;
                        reanalyze = true;
                    }
                    _ => {}
                }
                match key {
                    Some(KeyChange::Key { pc, mode }) => {
                        tx.execute(
                            "UPDATE samples SET user_key_pc = ?1, user_key_mode = ?2, key_pc = ?1, key_mode = ?2, key_source = 4 WHERE id = ?3",
                            params![pc, mode, id],
                        )?;
                    }
                    Some(KeyChange::NoKey) => {
                        tx.execute("UPDATE samples SET user_key_pc = -1, user_key_mode = NULL, key_pc = NULL, key_mode = NULL, key_source = 4 WHERE id = ?", [id])?;
                    }
                    Some(KeyChange::Detected) if user.key.is_some() => {
                        let r = named();
                        let (kpc, kmode) = r.key.map(|k| (Some(k.pc as i64), Some(k.mode as i64))).unwrap_or((None, None));
                        tx.execute(
                            "UPDATE samples SET user_key_pc = NULL, user_key_mode = NULL, key_pc = ?, key_mode = ?, key_source = ?, status = 0 WHERE id = ?",
                            params![kpc, kmode, r.key_source as i64, id],
                        )?;
                        reanalyze = true;
                    }
                    _ => {}
                }
                refresh_fts(&tx, id)?;
            }
        }
        tx.commit()?;
        self.changed();
        Ok(reanalyze)
    }

    /// Points a sample at its file's new name in the same folder, keeping its id and so its
    /// favorite, tags, collections and edits.
    #[cfg(test)]
    pub fn rename_sample(&self, id: i64, path: &str, name: &str) -> DbResult<()> {
        self.rename_samples(&[(id, path.to_string(), name.to_string())])
    }

    /// Points samples at their files' new names (`(id, path, name)`), all at once. Samples can
    /// trade names (A takes B's while B takes C's), so every one lets go of its old path before
    /// any takes a new one.
    pub fn rename_samples(&self, renames: &[(i64, String, String)]) -> DbResult<()> {
        if renames.is_empty() {
            return Ok(());
        }
        let mut conn = self.write.lock();
        let tx = conn.transaction()?;
        for (id, _, _) in renames {
            // Unique and never a real path, so the UNIQUE path index doesn't trip half-way.
            tx.execute("UPDATE samples SET path = char(0) || 'renaming:' || id WHERE id = ?", [id])?;
        }
        for (id, path, name) in renames {
            // A row left over for a file that's gone would hold the path.
            tx.execute("DELETE FROM samples WHERE path = ?1 AND id != ?2", params![path, id])?;
            tx.execute("UPDATE samples SET path = ?, name = ? WHERE id = ?", params![path, name, id])?;
            refresh_fts(&tx, *id)?;
        }
        tx.commit()?;
        self.changed();
        Ok(())
    }

    /// Stores created times (`(id, seconds)`) for files indexed before Saga kept them.
    pub fn set_created(&self, dates: &[(i64, i64)]) -> DbResult<()> {
        if dates.is_empty() {
            return Ok(());
        }
        let mut conn = self.write.lock();
        let tx = conn.transaction()?;
        {
            let mut stmt = tx.prepare("UPDATE samples SET created = ? WHERE id = ?")?;
            for (id, created) in dates {
                stmt.execute(params![created, id])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Forgets every created time, like a library indexed before Saga kept them.
    #[cfg(test)]
    pub fn forget_created(&self) {
        self.write.lock().execute("UPDATE samples SET created = NULL", []).unwrap();
    }

    /// Every folder (relative, `/`-separated) of a source that holds samples.
    pub fn source_dirs(&self, source_id: i64) -> DbResult<Vec<String>> {
        let conn = self.read.lock();
        let mut stmt = conn.prepare("SELECT DISTINCT dir FROM samples WHERE source_id = ? AND dir != ''")?;
        let rows = stmt.query_map([source_id], |r| r.get(0))?;
        rows.collect()
    }

    pub fn mark_played(&self, id: i64) -> DbResult<()> {
        self.write.lock().execute("UPDATE samples SET play_count = play_count + 1, last_played = ? WHERE id = ?", params![now(), id])?;
        Ok(())
    }

    pub fn collections(&self) -> DbResult<Vec<Collection>> {
        let conn = self.read.lock();
        let mut stmt = conn.prepare(
            "SELECT c.id, c.name, c.color, (SELECT COUNT(*) FROM collection_items ci WHERE ci.collection_id = c.id \
             AND ci.sample_id NOT IN (SELECT id FROM samples WHERE excluded != 0)) FROM collections c ORDER BY c.name COLLATE NOCASE",
        )?;
        let rows = stmt.query_map([], |r| Ok(Collection { id: r.get(0)?, name: r.get(1)?, color: r.get(2)?, count: r.get(3)? }))?;
        rows.collect()
    }

    pub fn create_collection(&self, name: &str, color: &str) -> DbResult<i64> {
        let conn = self.write.lock();
        conn.execute("INSERT INTO collections(name, color, created_at) VALUES(?, ?, ?)", params![name, color, now()])?;
        Ok(conn.last_insert_rowid())
    }

    pub fn update_collection(&self, id: i64, name: Option<&str>, color: Option<&str>) -> DbResult<()> {
        let conn = self.write.lock();
        if let Some(n) = name {
            conn.execute("UPDATE collections SET name = ? WHERE id = ?", params![n, id])?;
        }
        if let Some(c) = color {
            conn.execute("UPDATE collections SET color = ? WHERE id = ?", params![c, id])?;
        }
        Ok(())
    }

    pub fn delete_collection(&self, id: i64) -> DbResult<()> {
        self.write.lock().execute("DELETE FROM collections WHERE id = ?", [id])?;
        Ok(())
    }

    pub fn add_to_collection(&self, collection_id: i64, ids: &[i64]) -> DbResult<()> {
        let mut conn = self.write.lock();
        let tx = conn.transaction()?;
        {
            let mut stmt = tx.prepare("INSERT OR IGNORE INTO collection_items(collection_id, sample_id, added_at) VALUES(?, ?, ?)")?;
            let t = now();
            for id in ids {
                stmt.execute(params![collection_id, id, t])?;
            }
        }
        tx.commit()
    }

    pub fn remove_from_collection(&self, collection_id: i64, ids: &[i64]) -> DbResult<()> {
        let mut conn = self.write.lock();
        let tx = conn.transaction()?;
        {
            let mut stmt = tx.prepare("DELETE FROM collection_items WHERE collection_id = ? AND sample_id = ?")?;
            for id in ids {
                stmt.execute(params![collection_id, id])?;
            }
        }
        tx.commit()
    }

    /// Takes samples out of one collection and puts them in another. Returns the ones that weren't in the other yet, so
    /// Undo doesn't take out what was there before.
    pub fn move_to_collection(&self, from: i64, to: i64, ids: &[i64]) -> DbResult<Vec<i64>> {
        let mut conn = self.write.lock();
        let tx = conn.transaction()?;
        let mut added = Vec::new();
        if from != to {
            let mut add = tx.prepare("INSERT OR IGNORE INTO collection_items(collection_id, sample_id, added_at) VALUES(?, ?, ?)")?;
            let mut remove = tx.prepare("DELETE FROM collection_items WHERE collection_id = ? AND sample_id = ?")?;
            let t = now();
            for &id in ids {
                if add.execute(params![to, id, t])? > 0 {
                    added.push(id);
                }
                remove.execute(params![from, id])?;
            }
        }
        tx.commit()?;
        Ok(added)
    }

    pub fn sample_collections(&self, id: i64) -> DbResult<Vec<i64>> {
        let conn = self.read.lock();
        let mut stmt = conn.prepare("SELECT collection_id FROM collection_items WHERE sample_id = ?")?;
        let rows = stmt.query_map([id], |r| r.get(0))?;
        rows.collect()
    }
}

/// Orders names the way a file manager does: ignoring case, and with runs of digits compared by value, so "Take 2" comes before
/// "Take 10". Folders from a DAW or a pack are often numbered, and plain text order would put "10" and "11" between "1" and "2".
/// SQLite calls this for every comparison while sorting (as the `NATSORT` collation), so it never allocates.
pub(crate) fn natural_cmp(a: &str, b: &str) -> Cmp {
    let (mut i, mut j) = (0, 0);
    loop {
        let (Some(x), Some(y)) = (a[i..].chars().next(), b[j..].chars().next()) else {
            return (a.len() - i).cmp(&(b.len() - j)).then_with(|| a.cmp(b));
        };
        if x.is_ascii_digit() && y.is_ascii_digit() {
            let run = |s: &str, at: usize| at + s[at..].bytes().take_while(u8::is_ascii_digit).count();
            let (end_a, end_b) = (run(a, i), run(b, j));
            let (x, y) = (a[i..end_a].trim_start_matches('0'), b[j..end_b].trim_start_matches('0'));
            // Without leading zeros, a longer run of digits is always the bigger number.
            let order = x.len().cmp(&y.len()).then_with(|| x.cmp(y));
            if order != Cmp::Equal {
                return order;
            }
            (i, j) = (end_a, end_b);
        } else {
            let order = x.to_lowercase().cmp(y.to_lowercase());
            if order != Cmp::Equal {
                return order;
            }
            (i, j) = (i + x.len_utf8(), j + y.len_utf8());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::analysis::AudioInfo;
    use crate::midi::DrumRole;

    #[test]
    fn natural_order_counts_numbers_by_value() {
        let mut names = ["UNTITLED 10 Project", "UNTITLED 2 Project", "untitled 1 Project", "UNTITLED 11 Project", "UNTITLED 3 Project"];
        names.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(
            names,
            ["untitled 1 Project", "UNTITLED 2 Project", "UNTITLED 3 Project", "UNTITLED 10 Project", "UNTITLED 11 Project"]
        );
        assert_eq!(natural_cmp("Kick 02", "Kick 2"), "Kick 02".cmp("Kick 2"));
        assert_eq!(natural_cmp("Kick 9", "Kick 10"), Cmp::Less);
        assert_eq!(natural_cmp("Pad", "Pad 2"), Cmp::Less);
        assert_eq!(natural_cmp("a", "A"), "a".cmp("A"));
        assert_eq!(natural_cmp("Bass 01", "Bass 1 Alt"), Cmp::Less);
        assert_eq!(natural_cmp("Öl 2", "öl 10"), Cmp::Less);
    }

    #[test]
    fn samples_sort_by_name_with_numbers_by_value() {
        let (_d, db, src) = open();
        db.upsert_files(src, "lib", &[scanned("Takes", "Take 10"), scanned("Takes", "take 2"), scanned("Takes", "Take 1")]).unwrap();
        let takes = Filters { source_id: Some(src), dir: Some("Takes".into()), ..Default::default() };
        assert_eq!(names(&db, takes.clone()), vec!["Take 1", "take 2", "Take 10"]);
        let res = db.query(&QueryRequest { filters: takes, sort: "name".into(), desc: true, offset: 0, limit: 10, seed: 0 }).unwrap();
        assert_eq!(res.rows.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), vec!["Take 10", "take 2", "Take 1"]);
    }

    fn scanned(dir: &str, name: &str) -> ScannedFile {
        ScannedFile {
            path: format!("/lib/{dir}/{name}.wav"),
            dir: dir.into(),
            name: name.into(),
            ext: "wav".into(),
            size: 100,
            mtime: 1,
            created: Some(1_700_000_000),
            existing: None,
        }
    }

    fn open() -> (tempfile::TempDir, Db, i64) {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::open(&dir.path().join("t.db")).unwrap();
        let src = db.add_source("/lib").unwrap();
        db.upsert_files(
            src,
            "lib",
            &[
                scanned("Nightdrive/Loops", "Nightdrive_Bass_Loop_124_Am"),
                scanned("Nightdrive/Loops", "Nightdrive_Arp_Loop_128_Em"),
                scanned("Dusty Drums/One Shots", "DT2_Kick_Dusty_03"),
                scanned("Dusty Drums/One Shots", "DT2_Snare_Crack_11"),
                scanned("Lo-Fi Keys", "LoFi_Keys_Rhodes_Loop_120_Gm"),
            ],
        )
        .unwrap();
        (dir, db, src)
    }

    fn names(db: &Db, filters: Filters) -> Vec<String> {
        let res = db.query(&QueryRequest { filters, sort: "name".into(), desc: false, offset: 0, limit: 100, seed: 0 }).unwrap();
        assert_eq!(res.total as usize, res.rows.len());
        res.rows.into_iter().map(|r| r.name).collect()
    }

    #[test]
    fn text_search_matches_names_and_folders() {
        let (_d, db, _) = open();
        assert_eq!(names(&db, Filters { text: "dusty kick".into(), ..Default::default() }), vec!["DT2_Kick_Dusty_03"]);
        assert_eq!(names(&db, Filters { text: "nightdrive".into(), ..Default::default() }).len(), 2);
        assert_eq!(names(&db, Filters { text: "lofi".into(), ..Default::default() }), vec!["LoFi_Keys_Rhodes_Loop_120_Gm"]);
        assert_eq!(names(&db, Filters { text: "one shots -snare".into(), ..Default::default() }), vec!["DT2_Kick_Dusty_03"]);
    }

    #[test]
    fn filters_by_kind_tempo_and_key() {
        let (_d, db, _) = open();
        let loops = names(&db, Filters { kind: Some("loop".into()), ..Default::default() });
        assert_eq!(loops.len(), 3);
        let f = Filters { bpm_min: Some(122.0), bpm_max: Some(126.0), ..Default::default() };
        assert_eq!(names(&db, f), vec!["Nightdrive_Bass_Loop_124_Am"]);
        let am = KeyFilter { pc: 9, mode: 1, compatible: true, include_unpitched: false, root_in_scale: true, scale: None, by_notes: false };
        assert_eq!(
            names(&db, Filters { key: Some(am.clone()), ..Default::default() }),
            vec!["Nightdrive_Arp_Loop_128_Em", "Nightdrive_Bass_Loop_124_Am"]
        );
        let exact = KeyFilter { compatible: false, include_unpitched: true, ..am };
        assert_eq!(names(&db, Filters { key: Some(exact), ..Default::default() }).len(), 3);
        assert_eq!(names(&db, Filters { text: "key:Gm".into(), ..Default::default() }), vec!["LoFi_Keys_Rhodes_Loop_120_Gm"]);
        // A Phrygian has the notes of F major, so G minor fits and E minor doesn't.
        let phrygian = KeyFilter { scale: Some(vec![0, 1, 3, 5, 7, 8, 10]), ..am };
        assert_eq!(
            names(&db, Filters { key: Some(phrygian), ..Default::default() }),
            vec!["LoFi_Keys_Rhodes_Loop_120_Gm", "Nightdrive_Bass_Loop_124_Am"]
        );
    }

    /// Stores a description whose pitch profile is `chroma`, the way analysis would.
    fn describe_as(db: &Db, name: &str, chroma: [f32; 12]) -> i64 {
        let mut f = vec![f32::NAN; features::LEN];
        f[features::CHROMA].copy_from_slice(&chroma);
        let conn = db.write.lock();
        conn.execute("UPDATE samples SET features = ?, status = 1 WHERE name = ?", params![features::to_blob(&f), name]).unwrap();
        conn.query_row("SELECT id FROM samples WHERE name = ?", [name], |r| r.get(0)).unwrap()
    }

    #[test]
    fn keyless_samples_pass_when_their_notes_fit() {
        let (_d, db, _) = open();
        // A kick tuned to A (with its fifth ringing) and a snare that's all noise; neither has a key.
        let mut a = [0.01f32; 12];
        a[9] = 0.6;
        a[4] = 0.3;
        let kick = describe_as(&db, "DT2_Kick_Dusty_03", a);
        describe_as(&db, "DT2_Snare_Crack_11", [1.0 / 12.0; 12]);
        // An E minor arp with a little C♯ in it: it fits A minor, a little less well.
        let mut e = [0.01f32; 12];
        e[4] = 0.7;
        e[11] = 0.1;
        e[1] = 0.1;
        describe_as(&db, "Nightdrive_Arp_Loop_128_Em", e);

        let am = KeyFilter { pc: 9, mode: 1, compatible: false, include_unpitched: false, root_in_scale: true, scale: None, by_notes: false };
        assert_eq!(names(&db, Filters { key: Some(am.clone()), ..Default::default() }), vec!["Nightdrive_Bass_Loop_124_Am"]);
        let by_notes = KeyFilter { by_notes: true, ..am.clone() };
        assert_eq!(names(&db, Filters { key: Some(by_notes.clone()), ..Default::default() }), vec!["DT2_Kick_Dusty_03", "Nightdrive_Bass_Loop_124_Am"]);
        // D♭ major has neither A nor E, so the kick doesn't fit it.
        let d_flat = KeyFilter { pc: 1, mode: 0, ..by_notes.clone() };
        assert!(!names(&db, Filters { key: Some(d_flat), ..Default::default() }).contains(&"DT2_Kick_Dusty_03".to_string()));
        assert_eq!(db.facets(&Filters { key: Some(by_notes), ..Default::default() }).unwrap().total, 2);

        // Sorting by fit puts the best-fitting profiles first and undescribed samples last.
        let everything = KeyFilter { include_unpitched: true, compatible: true, ..am };
        let fit = db.query(&QueryRequest { filters: Filters { key: Some(everything), ..Default::default() }, sort: "fit".into(), desc: false, offset: 0, limit: 10, seed: 0 }).unwrap();
        let order: Vec<&str> = fit.rows.iter().map(|r| r.name.as_str()).collect();
        assert_eq!(order[..3], ["DT2_Kick_Dusty_03", "Nightdrive_Arp_Loop_128_Em", "DT2_Snare_Crack_11"], "{order:?}");
        // Without a key there's nothing to fit, so the usual order applies.
        assert!(db.query(&QueryRequest { filters: Filters::default(), sort: "fit".into(), desc: false, offset: 0, limit: 10, seed: 0 }).is_ok());

        let p = db.pitch_profile(kick).unwrap().unwrap();
        assert_eq!(p.chroma, a);
        assert_eq!((p.hz, p.clarity, p.tonality), (None, 0.0, 0.0));
        assert!(db.pitch_profile(99_999).unwrap().is_none());
    }

    #[test]
    fn folders_favorites_and_collections() {
        let (_d, db, src) = open();
        let f = Filters { source_id: Some(src), dir: Some("Nightdrive".into()), ..Default::default() };
        assert_eq!(names(&db, f).len(), 2);
        let dirs = db.dirs(src, "").unwrap();
        assert_eq!(dirs.iter().map(|d| (d.name.as_str(), d.count, d.has_children)).collect::<Vec<_>>(), vec![
            ("Dusty Drums", 2, true),
            ("Lo-Fi Keys", 1, false),
            ("Nightdrive", 2, true)
        ]);

        let all = db.query(&QueryRequest { filters: Filters::default(), sort: "name".into(), desc: false, offset: 0, limit: 10, seed: 0 }).unwrap();
        let kick = all.rows.iter().find(|r| r.name.contains("Kick")).unwrap().id;
        db.set_favorite(&[kick], true).unwrap();
        assert_eq!(names(&db, Filters { favorites: true, ..Default::default() }), vec!["DT2_Kick_Dusty_03"]);

        let c = db.create_collection("Go-to kicks", "violet").unwrap();
        db.add_to_collection(c, &[kick]).unwrap();
        assert_eq!(db.collections().unwrap()[0].count, 1);
        assert_eq!(names(&db, Filters { collection_id: Some(c), ..Default::default() }), vec!["DT2_Kick_Dusty_03"]);

        db.set_user_tags(kick, &["Go To".into(), "punchy".into()]).unwrap();
        assert_eq!(db.user_tags(kick).unwrap(), vec!["go-to", "punchy"]);
        assert_eq!(names(&db, Filters { tags: vec!["punchy".into()], ..Default::default() }), vec!["DT2_Kick_Dusty_03"]);
        assert_eq!(names(&db, Filters { text: "punchy".into(), ..Default::default() }), vec!["DT2_Kick_Dusty_03"]);

        let facets = db.facets(&Filters::default()).unwrap();
        assert_eq!(facets.total, 5);
        assert_eq!(facets.loops, 3);
        assert!(facets.categories.iter().any(|(c, n)| c == "Kick" && *n == 1));
        assert_eq!(facets.bpm_hist.iter().sum::<i64>(), 3);

        db.delete_under(src, "/lib/Nightdrive", "Nightdrive").unwrap();
        assert_eq!(names(&db, Filters { text: "nightdrive".into(), ..Default::default() }).len(), 0);

        // Excluding a folder covers the ones inside it; "Dusty Drums 2" is a different folder.
        db.set_excluded(src, "Dusty Drums/One Shots", true).unwrap();
        db.set_excluded(src, "Dusty Drums 2", true).unwrap();
        db.set_excluded(src, "Dusty Drums", true).unwrap();
        assert_eq!(db.source(src).unwrap().unwrap().excluded, vec!["Dusty Drums", "Dusty Drums 2"]);
        assert_eq!(db.delete_dir(src, "Dusty Drums").unwrap(), 2);
        assert!(db.pending_file(kick).unwrap().is_none());
        assert_eq!(names(&db, Filters::default()), vec!["LoFi_Keys_Rhodes_Loop_120_Gm"]);
        db.set_excluded(src, "Dusty Drums", false).unwrap();
        assert_eq!(db.source(src).unwrap().unwrap().excluded, vec!["Dusty Drums 2"]);
    }

    fn by_name(db: &Db, name: &str) -> SampleRow {
        db.query(&QueryRequest { filters: Filters::default(), sort: "name".into(), desc: false, offset: 0, limit: 100, seed: 0 })
            .unwrap()
            .rows
            .into_iter()
            .find(|r| r.name == name)
            .unwrap()
    }

    #[test]
    fn tempo_and_key_set_by_hand_stick() {
        let (_d, db, src) = open();
        let bass = by_name(&db, "Nightdrive_Bass_Loop_124_Am");
        assert_eq!((bass.key.as_deref(), bass.key_source, bass.bpm, bass.bpm_source), (Some("Am"), Some("name"), Some(124.0), Some("name")));

        // The name says A minor, but it's really in G.
        let queued = db.set_user_values(&[bass.id], Some(&TempoChange::Bpm { bpm: 123.45 }), Some(&KeyChange::Key { pc: 7, mode: 0 })).unwrap();
        assert!(!queued);
        let r = by_name(&db, "Nightdrive_Bass_Loop_124_Am");
        assert_eq!((r.key.as_deref(), r.key_source, r.bpm, r.bpm_source), (Some("G"), Some("user"), Some(123.45), Some("user")));
        assert_eq!(names(&db, Filters { text: "key:G".into(), ..Default::default() }), vec!["Nightdrive_Bass_Loop_124_Am"]);
        // Its indexed text follows: plain words find the new key, not the old one.
        assert_eq!(names(&db, Filters { text: "nightdrive 9b".into(), ..Default::default() }), vec!["Nightdrive_Bass_Loop_124_Am"]);
        assert!(names(&db, Filters { text: "nightdrive 8a".into(), ..Default::default() }).is_empty());

        // A changed file is read again from its name, and analysis runs, but the values set by hand stay.
        db.upsert_files(src, "lib", &[ScannedFile { existing: Some(bass.id), mtime: 2, ..scanned("Nightdrive/Loops", "Nightdrive_Bass_Loop_124_Am") }]).unwrap();
        let r = by_name(&db, "Nightdrive_Bass_Loop_124_Am");
        assert_eq!((r.key.as_deref(), r.bpm, r.status), (Some("G"), Some(123.45), 0));
        let info = AudioInfo { duration: 7.74, sample_rate: 44100, channels: 2, bit_depth: Some(24), peaks: vec![0; 4], peak_db: None, loudness: None, sound: None };
        let resolved = meta::resolve(&meta::parse_name("Nightdrive_Bass_Loop_124_Am", &["Nightdrive", "Loops"]), &Default::default(), Some(7.74));
        db.apply_analysis(&[AnalysisOutcome { id: bass.id, path: bass.path.clone(), result: Ok((Analyzed::Audio(Box::new(info)), resolved, "stale text".into())) }]).unwrap();
        let r = by_name(&db, "Nightdrive_Bass_Loop_124_Am");
        assert_eq!((r.key.as_deref(), r.key_source, r.bpm, r.status), (Some("G"), Some("user"), Some(123.45), 1));
        assert_eq!(names(&db, Filters { text: "nightdrive 9b".into(), ..Default::default() }).len(), 1);

        // "No key" and "no tempo" stick the same way.
        db.set_user_values(&[bass.id], Some(&TempoChange::NoTempo), Some(&KeyChange::NoKey)).unwrap();
        let r = by_name(&db, "Nightdrive_Bass_Loop_124_Am");
        assert_eq!((r.key, r.key_source, r.bpm, r.bpm_source), (None, Some("user"), None, Some("user")));

        // Back to what Saga found: the name is read again now, and analysis is queued for the rest.
        assert!(db.set_user_values(&[bass.id], Some(&TempoChange::Detected), Some(&KeyChange::Detected)).unwrap());
        let r = by_name(&db, "Nightdrive_Bass_Loop_124_Am");
        assert_eq!((r.key.as_deref(), r.key_source, r.bpm, r.bpm_source, r.status), (Some("Am"), Some("name"), Some(124.0), Some("name"), 0));
        // Nothing was set by hand any more, so there's nothing to put back.
        assert!(!db.set_user_values(&[bass.id], None, Some(&KeyChange::Detected)).unwrap());
    }

    #[test]
    fn failed_files_get_one_more_try_after_a_decoder_upgrade() {
        let (_d, db, _) = open();
        let kick = by_name(&db, "DT2_Kick_Dusty_03");
        let pending = |db: &Db| db.pending(None).unwrap().iter().any(|p| p.id == kick.id);
        assert!(pending(&db));

        // Failing now is final until the decoder learns something new.
        db.apply_analysis(&[AnalysisOutcome { id: kick.id, path: kick.path.clone(), result: Err("unsupported codec".into()) }]).unwrap();
        assert_eq!(by_name(&db, "DT2_Kick_Dusty_03").status, 2);
        assert!(!pending(&db));

        // A file that failed with an older decoder is tried again.
        db.write.lock().execute("UPDATE samples SET analysis_version = ? WHERE id = ?", params![analysis::DECODE_VERSION - 1, kick.id]).unwrap();
        assert!(pending(&db));
        assert_eq!(db.description_counts().unwrap().1, 5);
    }

    #[test]
    fn a_file_that_moves_while_it_is_analyzed_is_described_where_it_is_now() {
        let (_d, db, _) = open();
        let kick = by_name(&db, "DT2_Kick_Dusty_03");
        let old = kick.path.clone();
        db.rename_sample(kick.id, "/lib/Dusty Drums/One Shots/Kick_Saved.wav", "Kick_Saved").unwrap();

        // Reading the old path failed because the file had gone from it, not because it can't be
        // decoded: it's still waiting, and comes back to be analyzed again.
        let moved = db.apply_analysis(&[AnalysisOutcome { id: kick.id, path: old.clone(), result: Err("file not found".into()) }]).unwrap();
        assert_eq!(moved, vec![kick.id]);
        assert_eq!(by_name(&db, "Kick_Saved").status, 0);
        assert_eq!(db.pending_file(kick.id).unwrap().unwrap().path, "/lib/Dusty Drums/One Shots/Kick_Saved.wav");

        // Read before it moved: the sound is the same, but the indexed text has its new name.
        let info = AudioInfo { duration: 0.3, sample_rate: 44100, channels: 2, bit_depth: Some(24), peaks: vec![0; 4], peak_db: None, loudness: None, sound: None };
        let resolved = meta::resolve(&meta::parse_name("DT2_Kick_Dusty_03", &["Dusty Drums", "One Shots"]), &Default::default(), Some(0.3));
        let moved = db.apply_analysis(&[AnalysisOutcome { id: kick.id, path: old, result: Ok((Analyzed::Audio(Box::new(info)), resolved, "dt2 kick dusty 03".into())) }]).unwrap();
        assert!(moved.is_empty());
        assert_eq!(by_name(&db, "Kick_Saved").status, 1);
        assert_eq!(names(&db, Filters { text: "saved".into(), ..Default::default() }), vec!["Kick_Saved"]);
    }

    #[test]
    fn renamed_samples_keep_what_belongs_to_them() {
        let (_d, db, _) = open();
        let kick = by_name(&db, "DT2_Kick_Dusty_03");
        db.set_favorite(&[kick.id], true).unwrap();
        db.set_user_tags(kick.id, &["punchy".into()]).unwrap();
        db.rename_sample(kick.id, "/lib/Dusty Drums/One Shots/Kick_Dusty_C_120.wav", "Kick_Dusty_C_120").unwrap();
        let r = db.sample(kick.id).unwrap().unwrap();
        assert_eq!((r.name.as_str(), r.path.as_str(), r.favorite), ("Kick_Dusty_C_120", "/lib/Dusty Drums/One Shots/Kick_Dusty_C_120.wav", true));
        assert_eq!(names(&db, Filters { text: "kick 120 punchy".into(), ..Default::default() }), vec!["Kick_Dusty_C_120"]);
        assert!(names(&db, Filters { text: "dt2 kick".into(), ..Default::default() }).is_empty());
    }

    /// How many samples each part of the library shows: the list, its folder, the tree, the stats and the open collection.
    fn shown(db: &Db, src: i64, collection: i64) -> [i64; 5] {
        [
            names(db, Filters::default()).len() as i64,
            db.source(src).unwrap().unwrap().count,
            db.dirs(src, "").unwrap().iter().map(|d| d.count).sum(),
            db.stats().unwrap().total,
            db.collections().unwrap().iter().find(|c| c.id == collection).unwrap().count,
        ]
    }

    #[test]
    fn excluded_samples_leave_every_view_and_come_back_whole() {
        let (_d, db, src) = open();
        let kick = describe_as(&db, "DT2_Kick_Dusty_03", [0.1; 12]);
        let snare = describe_as(&db, "DT2_Snare_Crack_11", [0.1; 12]);
        let kits = db.create_collection("Kits", "#fff").unwrap();
        db.add_to_collection(kits, &[kick, snare]).unwrap();
        db.set_favorite(&[kick], true).unwrap();
        assert_eq!(shown(&db, src, kits), [5, 5, 5, 5, 2]);
        assert_eq!(db.feature_rows().unwrap().len(), 2);

        let version = db.changes();
        db.exclude_samples(&[kick], true).unwrap();
        assert_ne!(db.changes(), version, "Find similar and the map have to notice");
        assert_eq!(shown(&db, src, kits), [4, 4, 4, 4, 1]);
        assert_eq!(db.feature_rows().unwrap().iter().map(|f| f.id).collect::<Vec<_>>(), [snare]);
        assert_eq!(db.facets(&Filters::default()).unwrap().total, 4);
        assert_eq!(db.matching_ids(&Filters { collection_id: Some(kits), ..Default::default() }, None).unwrap(), [snare]);
        assert_eq!(db.source(src).unwrap().unwrap().excluded_samples, 1);
        assert_eq!(db.excluded_samples(src).unwrap().iter().map(|r| r.id).collect::<Vec<_>>(), [kick]);

        // A rescan that finds its file changed leaves it out still, and scans go on knowing about it.
        db.upsert_files(src, "lib", &[ScannedFile { size: 200, mtime: 2, existing: Some(kick), ..scanned("Dusty Drums/One Shots", "DT2_Kick_Dusty_03") }]).unwrap();
        assert_eq!(shown(&db, src, kits)[0], 4);
        assert!(db.pending(None).unwrap().iter().all(|p| p.id != kick), "nothing listens to it while it's out");

        db.exclude_samples(&[kick], false).unwrap();
        assert_eq!(shown(&db, src, kits), [5, 5, 5, 5, 2]);
        assert!(db.sample(kick).unwrap().unwrap().favorite);
        assert_eq!(db.source(src).unwrap().unwrap().excluded_samples, 0);
        assert!(db.pending(None).unwrap().iter().any(|p| p.id == kick));
    }

    #[test]
    fn samples_on_hold_for_the_trash_come_back_when_saga_quits_first() {
        let (dir, db, src) = open();
        let (kick, snare) = (describe_as(&db, "DT2_Kick_Dusty_03", [0.1; 12]), describe_as(&db, "DT2_Snare_Crack_11", [0.1; 12]));
        let kits = db.create_collection("Kits", "#fff").unwrap();
        db.add_to_collection(kits, &[kick]).unwrap();
        db.set_favorite(&[kick, snare], true).unwrap();
        assert_eq!(
            db.removal_info(&[kick, snare, 999]).unwrap(),
            RemovalInfo { files: 2, bytes: 200, favorites: 2, in_collections: 1, offline: 0 }
        );

        // One that's already excluded isn't in the library to begin with, so it can't be held.
        db.exclude_samples(&[snare], true).unwrap();
        assert_eq!(db.hold_for_trash(&[kick, snare]).unwrap(), [kick]);
        assert_eq!(shown(&db, src, kits), [3, 3, 3, 3, 0]);
        // On hold isn't excluded: it isn't offered back from the folder's menu, and including it does nothing.
        assert_eq!(db.excluded_samples(src).unwrap().iter().map(|r| r.id).collect::<Vec<_>>(), [snare]);
        db.exclude_samples(&[kick], false).unwrap();
        assert_eq!(db.held_for_trash(&[kick, snare]).unwrap().iter().map(|h| h.id).collect::<Vec<_>>(), [kick]);
        drop(db);

        let db = Db::open(&dir.path().join("t.db")).unwrap();
        assert!(db.held_for_trash(&[kick, snare]).unwrap().is_empty());
        assert_eq!(shown(&db, src, kits), [4, 4, 4, 4, 1], "the excluded one is still out");
    }

    #[test]
    fn samples_on_drives_that_are_away_or_not_saved_yet_dont_go_to_the_trash() {
        let (_d, db, src) = open();
        let kick = describe_as(&db, "DT2_Kick_Dusty_03", [0.1; 12]);
        db.set_source_online(src, false).unwrap();
        assert_eq!(db.removal_info(&[kick]).unwrap(), RemovalInfo { offline: 1, ..Default::default() });
        assert!(db.hold_for_trash(&[kick]).unwrap().is_empty());
        // Leaving one out only changes Saga's own library, so it works without the drive.
        db.exclude_samples(&[kick], true).unwrap();
        assert_eq!(db.source(src).unwrap().unwrap().excluded_samples, 1);

        let takes = db.takes_source("/takes").unwrap();
        db.upsert_files(takes, "Takes", &[ScannedFile { path: "/takes/Take 1.wav".into(), ..scanned("", "Take 1") }]).unwrap();
        let take = db.id_for_path("/takes/Take 1.wav").unwrap().unwrap();
        assert!(db.hold_for_trash(&[take]).unwrap().is_empty());
        assert_eq!(db.removal_info(&[take]).unwrap(), RemovalInfo::default());
    }

    /// Gives these samples the same audio, the way the search for copies would, and returns their ids in the order of `names`.
    fn same_audio(db: &Db, audio: u8, names: &[&str]) -> Vec<i64> {
        let conn = db.write.lock();
        names
            .iter()
            .map(|name| {
                conn.execute("UPDATE samples SET audio_id = ? WHERE name = ?", params![vec![audio; 16], name]).unwrap();
                conn.query_row("SELECT id FROM samples WHERE name = ?", [name], |r| r.get(0)).unwrap()
            })
            .collect()
    }

    fn folded() -> Filters {
        Filters { fold_copies: true, ..Default::default() }
    }

    #[test]
    fn copies_share_one_row_and_the_marked_one_stands_for_them() {
        let (_d, db, src) = open();
        let ids = same_audio(&db, 1, &["DT2_Kick_Dusty_03", "DT2_Snare_Crack_11", "LoFi_Keys_Rhodes_Loop_120_Gm"]);
        let (kick, snare, keys) = (ids[0], ids[1], ids[2]);
        let list = |filters: Filters| {
            let res = db.query(&QueryRequest { filters, sort: "name".into(), desc: false, offset: 0, limit: 100, seed: 0 }).unwrap();
            assert_eq!(res.total as usize, res.rows.len());
            (res.rows.iter().map(|r| r.id).filter(|id| ids.contains(id)).collect::<Vec<_>>(), res.total, res.folded)
        };
        // With nothing else to go by, the oldest is shown. Off, every one is.
        assert_eq!(list(folded()), (vec![kick], 3, 2));
        assert_eq!(list(Filters::default()).1, 5);
        assert_eq!(db.sample(keys).unwrap().unwrap().copies, 2);
        assert_eq!(db.sample(db.matching_ids(&Filters { text: "arp".into(), ..folded() }, None).unwrap()[0]).unwrap().unwrap().copies, 0);

        // A search or a folder shows its own copy.
        assert_eq!(list(Filters { text: "rhodes".into(), ..folded() }), (vec![keys], 1, 0));
        assert_eq!(list(Filters { source_id: Some(src), dir: Some("Lo-Fi Keys".into()), ..folded() }), (vec![keys], 1, 0));
        assert_eq!(list(Filters { source_id: Some(src), dir: Some("Dusty Drums".into()), ..folded() }), (vec![kick], 1, 1));

        // One you've marked goes before older ones, however it's marked.
        db.set_favorite(&[snare], true).unwrap();
        assert_eq!(list(folded()).0, [snare]);
        db.set_favorite(&[snare], false).unwrap();
        let c = db.create_collection("Go-to", "violet").unwrap();
        db.add_to_collection(c, &[keys]).unwrap();
        assert_eq!(list(folded()).0, [keys]);
        assert_eq!(list(Filters { collection_id: Some(c), ..folded() }).0, [keys]);
        assert_eq!(db.copies_of(kick).unwrap().iter().map(|r| r.id).collect::<Vec<_>>(), [keys, kick, snare]);
        assert_eq!(db.copied_sounds().unwrap()[&snare], CopyPlace { sound: 1, place: 2 });

        // The counts next to the filters and select all agree with the list, in any order.
        let facets = db.facets(&folded()).unwrap();
        assert_eq!((facets.total, facets.loops + facets.oneshots), (3, 3));
        for order in [None, Some(("name", true, 0)), Some(("random", false, 7))] {
            let mut got = db.matching_ids(&folded(), order).unwrap();
            assert_eq!(got.len(), 3);
            got.retain(|id| ids.contains(id));
            assert_eq!(got, [keys], "{order:?}");
        }
        // Each row with the copies behind it: the ones the filters match, the one on show first. Nothing shares a row when it's off.
        assert_eq!(db.shared_rows(&folded()).unwrap(), [vec![keys, kick, snare]]);
        assert_eq!(db.shared_rows(&Filters { source_id: Some(src), dir: Some("Dusty Drums".into()), ..folded() }).unwrap(), [vec![kick, snare]]);
        assert!(db.shared_rows(&Filters { text: "rhodes".into(), ..folded() }).unwrap().is_empty());
        assert!(db.shared_rows(&Filters::default()).unwrap().is_empty());
        // Folder counts are counts of files, as in Finder.
        assert_eq!(db.dirs(src, "Dusty Drums").unwrap()[0].count, 2);

        // Gone from the library, a copy doesn't count, and the next one takes its place.
        db.exclude_samples(&[keys], true).unwrap();
        assert_eq!(list(folded()).0, [kick]);
        assert_eq!(db.sample(kick).unwrap().unwrap().copies, 1);
        db.exclude_samples(&[snare], true).unwrap();
        assert_eq!((list(folded()), db.sample(kick).unwrap().unwrap().copies), ((vec![kick], 3, 0), 0));
        assert!(db.copies_of(kick).unwrap().is_empty() && db.shared_rows(&folded()).unwrap().is_empty());
    }

    #[test]
    fn a_collection_lists_the_copies_behind_each_row() {
        let (_d, db, _) = open();
        let ids = same_audio(&db, 1, &["DT2_Kick_Dusty_03", "DT2_Snare_Crack_11", "LoFi_Keys_Rhodes_Loop_120_Gm"]);
        let loops = same_audio(&db, 2, &["Nightdrive_Bass_Loop_124_Am", "Nightdrive_Arp_Loop_128_Em"]);
        let c = db.create_collection("EP", "violet").unwrap();
        db.add_to_collection(c, &[ids[0], ids[2], loops[0]]).unwrap();
        let filters = || Filters { collection_id: Some(c), ..folded() };
        // The copies outside it aren't its business.
        assert_eq!(db.shared_rows(&filters()).unwrap(), [vec![ids[0], ids[2]]]);
        // Taken out together, neither takes the other's place.
        db.remove_from_collection(c, &[ids[0], ids[2]]).unwrap();
        assert_eq!(db.matching_ids(&filters(), None).unwrap(), loops[..1]);
    }

    #[test]
    fn a_copy_on_a_connected_drive_goes_first() {
        let (_d, db, _) = open();
        let ids = same_audio(&db, 1, &["DT2_Kick_Dusty_03"]);
        let away = db.add_source("/usb").unwrap();
        db.upsert_files(away, "usb", &[scanned("", "Same_Kick")]).unwrap();
        let other = same_audio(&db, 1, &["Same_Kick"])[0];
        db.set_favorite(&[other], true).unwrap();
        assert!(!db.matching_ids(&folded(), None).unwrap().contains(&ids[0]));
        db.set_source_online(away, false).unwrap();
        assert!(db.matching_ids(&folded(), None).unwrap().contains(&ids[0]), "you can't play the other one now");
    }

    #[test]
    fn what_stays_when_samples_go() {
        let (_d, db, src) = open();
        let ids = same_audio(&db, 1, &["DT2_Kick_Dusty_03", "DT2_Snare_Crack_11", "LoFi_Keys_Rhodes_Loop_120_Gm"]);
        let loops = same_audio(&db, 2, &["Nightdrive_Bass_Loop_124_Am", "Nightdrive_Arp_Loop_128_Em"]);
        let place = |dir: &str| Some(Place { source_id: src, dir: dir.into() });
        assert_eq!(db.copies_left(&ids[..2]).unwrap(), CopiesLeft { samples: 2, place: place("Lo-Fi Keys") });
        assert_eq!(db.copies_left(&ids[2..]).unwrap(), CopiesLeft { samples: 1, place: place("Dusty Drums/One Shots") });
        // In several folders, and with every copy going at once.
        assert_eq!(db.copies_left(&[ids[0], loops[0]]).unwrap(), CopiesLeft { samples: 2, place: None });
        assert_eq!(db.copies_left(&loops).unwrap(), CopiesLeft::default());
    }

    #[test]
    fn only_samples_that_look_alike_are_read_and_a_changed_file_is_read_again() {
        let (_d, db, src) = open();
        let look = |name: &str, duration: f64, peaks: u8| {
            let sql = "UPDATE samples SET status = 1, duration = ?, sample_rate = 44100, channels = 2, peaks = ? WHERE name = ?";
            db.write.lock().execute(sql, params![duration, vec![peaks; 512], name]).unwrap();
        };
        let waiting = || db.possible_copies().unwrap().iter().map(|c| c.path.rsplit('/').next().unwrap().to_string()).collect::<Vec<_>>();
        assert!(waiting().is_empty(), "nothing has been listened to");
        look("DT2_Kick_Dusty_03", 1.0, 9);
        look("DT2_Snare_Crack_11", 1.0, 9);
        look("Nightdrive_Arp_Loop_128_Em", 1.0, 8);
        look("Nightdrive_Bass_Loop_124_Am", 2.0, 9);
        assert_eq!(waiting(), ["DT2_Kick_Dusty_03.wav", "DT2_Snare_Crack_11.wav"]);

        let found = db.possible_copies().unwrap();
        assert!(!db.store_audio_ids(&[(&found[0], [1; 16])]).unwrap(), "one alone is no copy");
        assert!(db.store_audio_ids(&[(&found[1], [1; 16])]).unwrap());
        assert!(waiting().is_empty());
        assert_eq!(db.sample(found[0].id).unwrap().unwrap().copies, 1);

        // The file changes: whether it's still a copy has to be found out again.
        let mut changed = scanned("Dusty Drums/One Shots", "DT2_Kick_Dusty_03");
        changed.mtime += 60;
        changed.existing = Some(found[0].id);
        db.upsert_files(src, "lib", &[changed]).unwrap();
        assert_eq!(db.sample(found[1].id).unwrap().unwrap().copies, 0);
        // What was read before that says nothing about it now.
        db.store_audio_ids(&[(&found[0], [1; 16])]).unwrap();
        assert_eq!(db.sample(found[1].id).unwrap().unwrap().copies, 0);
    }

    #[test]
    fn a_kept_copy_takes_over_what_the_others_were_marked_with_and_undo_takes_it_back() {
        let (_d, db, _) = open();
        let ids = same_audio(&db, 1, &["DT2_Kick_Dusty_03", "DT2_Snare_Crack_11", "LoFi_Keys_Rhodes_Loop_120_Gm"]);
        let (keep, gone) = (ids[2], ids[..2].to_vec());
        let (ep, kits) = (db.create_collection("EP", "#fff").unwrap(), db.create_collection("Kits", "#fff").unwrap());
        db.add_to_collection(ep, &[gone[0], keep]).unwrap();
        db.add_to_collection(kits, &gone).unwrap();
        db.set_favorite(&[gone[1]], true).unwrap();
        db.set_user_tags(keep, &["mine".into()]).unwrap();
        db.set_user_tags(gone[0], &["mine".into(), "punchy".into()]).unwrap();
        db.set_user_values(&[gone[0]], Some(&TempoChange::Bpm { bpm: 99.0 }), Some(&KeyChange::NoKey)).unwrap();
        db.set_user_values(&[gone[1]], Some(&TempoChange::NoTempo), Some(&KeyChange::Key { pc: 9, mode: 1 })).unwrap();
        // How everything about them looks: (favorite, tags, tempo, key, collections).
        let look = |id: i64| {
            let r = db.sample(id).unwrap().unwrap();
            (r.favorite, r.user_tags, (r.bpm, r.bpm_source), (r.key_pc, r.key_mode, r.key_source), db.sample_collections(id).unwrap())
        };
        let before: Vec<_> = ids.iter().map(|&id| look(id)).collect();
        assert_eq!(db.stats().unwrap().copies, 2);

        let choices = [KeepCopy { keep, gone: gone.clone() }];
        for trash in [false, true] {
            let kept = db.keep_copies(&choices, trash).unwrap();
            assert_eq!((kept.gone.clone(), kept.stayed), (gone.clone(), 0));
            let now = look(keep);
            assert_eq!((now.0, now.1), (true, vec!["mine".to_string(), "punchy".to_string()]));
            assert_eq!((now.2 .0, now.3 .0), (Some(99.0), None), "the first one's tempo and key");
            assert_eq!(now.4, [ep, kits]);
            assert_eq!(names(&db, Filters { text: "punchy".into(), ..Default::default() }), ["LoFi_Keys_Rhodes_Loop_120_Gm"]);
            assert_eq!((db.stats().unwrap().copies, db.stats().unwrap().total), (0, 3));
            assert_eq!(db.held_for_trash(&gone).unwrap().len(), if trash { 2 } else { 0 });
            assert_eq!(kept.given.len(), 1);
            assert_eq!((kept.given[0].tags.clone(), kept.given[0].collections.clone()), (vec!["punchy".to_string()], vec![kits]));

            db.undo_keep_copies(&kept, trash).unwrap();
            assert_eq!(ids.iter().map(|&id| look(id)).collect::<Vec<_>>(), before);
            assert!(names(&db, Filters { text: "punchy".into(), ..Default::default() }).iter().all(|n| n != "LoFi_Keys_Rhodes_Loop_120_Gm"));
        }

        // Its own tempo wins, and one set after the copies left isn't undone.
        db.set_user_values(&[keep], Some(&TempoChange::Bpm { bpm: 120.0 }), None).unwrap();
        let kept = db.keep_copies(&choices, false).unwrap();
        assert_eq!(db.sample(keep).unwrap().unwrap().bpm, Some(120.0));
        assert!(kept.given[0].tempo.is_none() && kept.given[0].key.is_some());
        db.set_user_values(&[keep], None, Some(&KeyChange::Key { pc: 2, mode: 0 })).unwrap();
        db.undo_keep_copies(&kept, false).unwrap();
        let now = db.sample(keep).unwrap().unwrap();
        assert_eq!((now.bpm, now.key_pc, now.key_mode), (Some(120.0), Some(2), Some(0)));
    }

    #[test]
    fn a_kept_copy_plays_the_drum_sounds_the_others_were_picked_for() {
        let (_d, db, _) = open();
        let ids = same_audio(&db, 1, &["DT2_Kick_Dusty_03", "DT2_Snare_Crack_11", "LoFi_Keys_Rhodes_Loop_120_Gm"]);
        let other = same_audio(&db, 2, &["Nightdrive_Arp_Loop_128_Em"])[0];
        let (keep, gone) = (ids[0], ids[1..].to_vec());
        let picks = || kit::read_picks(db.get_setting(kit::MIDI_KIT_SETTING));
        let choices = [KeepCopy { keep, gone: gone.clone() }];
        // With nothing picked, there's nothing to take over, nor to store.
        assert!(db.keep_copies(&choices, false).map(|k| db.undo_keep_copies(&k, false)).is_ok());
        assert_eq!(db.get_setting(kit::MIDI_KIT_SETTING), None);

        kit::pick(&db, DrumRole::Kick, Some(gone[0])).unwrap();
        kit::pick(&db, DrumRole::Perc, Some(gone[1])).unwrap();
        kit::pick(&db, DrumRole::Clap, Some(keep)).unwrap();
        kit::pick(&db, DrumRole::Snare, Some(other)).unwrap();
        let before = picks();
        for trash in [false, true] {
            let kept = db.keep_copies(&choices, trash).unwrap();
            let drums = [GivenDrum { role: DrumRole::Kick, from: gone[0] }, GivenDrum { role: DrumRole::Perc, from: gone[1] }];
            assert_eq!(kept.given, [Given { id: keep, drums: drums.to_vec(), ..Default::default() }]);
            let now = [(DrumRole::Kick, keep), (DrumRole::Snare, other), (DrumRole::Clap, keep), (DrumRole::Perc, keep)];
            assert_eq!(picks(), now.into());
            db.undo_keep_copies(&kept, trash).unwrap();
            assert_eq!(picks(), before);
        }

        // Picked anew before Undo: that stays, and only the rest goes back.
        let kept = db.keep_copies(&choices, false).unwrap();
        kit::pick(&db, DrumRole::Kick, Some(other)).unwrap();
        db.undo_keep_copies(&kept, false).unwrap();
        assert_eq!((picks()[&DrumRole::Kick], picks()[&DrumRole::Perc], picks()[&DrumRole::Clap]), (other, gone[1], keep));

        // A copy that has to stay keeps its drum sound.
        let kept = db.keep_copies(&[KeepCopy { keep: other, gone: vec![gone[1]] }], false).unwrap();
        assert_eq!((kept.stayed, picks()[&DrumRole::Perc]), (1, gone[1]));
    }

    #[test]
    fn copies_only_leave_while_the_same_sound_stays() {
        let (_d, db, _) = open();
        let ids = same_audio(&db, 1, &["DT2_Kick_Dusty_03", "DT2_Snare_Crack_11"]);
        let other = same_audio(&db, 2, &["Nightdrive_Arp_Loop_128_Em"])[0];
        let away = db.add_source("/usb").unwrap();
        db.upsert_files(away, "usb", &[scanned("", "Same_Kick")]).unwrap();
        let usb = same_audio(&db, 1, &["Same_Kick"])[0];
        db.set_source_online(away, false).unwrap();
        let run = |keep: i64, gone: &[i64], trash: bool| {
            let kept = db.keep_copies(&[KeepCopy { keep, gone: gone.to_vec() }], trash).unwrap();
            db.undo_keep_copies(&kept, trash).unwrap();
            (kept.gone, kept.stayed)
        };
        assert_eq!(run(ids[0], &[ids[0], ids[1], other, 999], false), (vec![ids[1]], 3), "not itself, nor another sound");
        // A copy on a drive that's away can be left out, but can't go to the Trash, nor be the only one left there.
        assert_eq!(run(ids[0], &[usb], false), (vec![usb], 0));
        assert_eq!(run(ids[0], &[usb, ids[1]], true), (vec![ids[1]], 1));
        assert_eq!(run(usb, &ids, true), (vec![], 2));
        // Two choices that would each take away the one the other keeps: the second can't.
        let both = [KeepCopy { keep: ids[0], gone: vec![ids[1]] }, KeepCopy { keep: ids[1], gone: vec![ids[0]] }];
        let kept = db.keep_copies(&both, true).unwrap();
        assert_eq!((kept.gone, kept.stayed), (vec![ids[1]], 1));
        assert!(db.sample(ids[0]).unwrap().is_some_and(|r| r.online));
    }

    #[test]
    fn moving_between_collections_says_what_was_new() {
        let (_d, db, _) = open();
        let ids = [describe_as(&db, "DT2_Kick_Dusty_03", [0.1; 12]), describe_as(&db, "DT2_Snare_Crack_11", [0.1; 12])];
        let (from, to) = (db.create_collection("Ideas", "#fff").unwrap(), db.create_collection("EP", "#fff").unwrap());
        db.add_to_collection(from, &ids).unwrap();
        db.add_to_collection(to, &ids[..1]).unwrap();
        assert_eq!(db.move_to_collection(from, to, &ids).unwrap(), ids[1..]);
        let count = |id: i64| db.collections().unwrap().into_iter().find(|c| c.id == id).unwrap().count;
        assert_eq!((count(from), count(to)), (0, 2));
        // Moving a sample to where it is must not take it out.
        assert!(db.move_to_collection(to, to, &ids).unwrap().is_empty());
        assert_eq!(count(to), 2);
    }

    #[test]
    fn paths_match_under_a_folder_with_either_separator() {
        let dir = tempfile::tempdir().unwrap();
        let db = Db::open(&dir.path().join("t.db")).unwrap();
        // Stored paths use the platform's separator; `dir` is `/`-separated everywhere.
        for (root, sep) in [("/lib", "/"), (r"C:\Samples", r"\")] {
            let src = db.add_source(root).unwrap();
            let at = |rel: &str| format!("{root}{sep}{}", rel.replace('/', sep));
            let file = |rel: &str| {
                let (d, name) = rel.rsplit_once('/').unwrap_or(("", rel));
                ScannedFile {
                    path: at(&format!("{rel}.wav")),
                    dir: d.into(),
                    name: name.into(),
                    ext: "wav".into(),
                    size: 100,
                    mtime: 1,
                    created: None,
                    existing: None,
                }
            };
            let files = [file("Pack/Loops/a"), file("Pack/Loops/b"), file("Pack/c"), file("Pack 2/d"), file("e")];
            db.upsert_files(src, "lib", &files).unwrap();
            let under = |rel: &str| {
                let mut found: Vec<String> = db.files_under(src, Some((&at(rel), rel))).unwrap().into_keys().collect();
                found.sort();
                found
            };

            assert_eq!(db.files_under(src, None).unwrap().len(), 5);
            // "Pack 2" only shares a prefix with "Pack".
            assert_eq!(under("Pack"), vec![at("Pack/Loops/a.wav"), at("Pack/Loops/b.wav"), at("Pack/c.wav")], "{sep}");
            assert_eq!(under("Pack/Loops"), vec![at("Pack/Loops/a.wav"), at("Pack/Loops/b.wav")], "{sep}");
            assert_eq!(under("Pack/Loops/a.wav"), vec![at("Pack/Loops/a.wav")], "{sep}");
            assert_eq!(under("e.wav"), vec![at("e.wav")], "{sep}");
            assert!(under("Pac").is_empty(), "{sep}");

            assert_eq!(db.delete_under(src, &at("Pack/Loops/a.wav"), "Pack/Loops/a.wav").unwrap(), 1, "{sep}");
            assert_eq!(db.delete_under(src, &at("Pack"), "Pack").unwrap(), 2, "{sep}");
            assert_eq!(db.delete_under(src, &at("Pack"), "Pack").unwrap(), 0, "{sep}");
            let mut left: Vec<String> = db.files_under(src, None).unwrap().into_keys().collect();
            left.sort();
            assert_eq!(left, vec![at("Pack 2/d.wav"), at("e.wav")], "{sep}");
        }
    }
}
