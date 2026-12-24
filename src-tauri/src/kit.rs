//! The drum kit MIDI previews play: a one-shot from the user's library for each drum sound. One the
//! user picked wins; otherwise a favorite, then the one played most, then the first by name.

use crate::db::Db;
use crate::midi::DrumRole;
use crate::model::KitSample;
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::PathBuf;

/// The user's picks, as JSON: drum sound → sample id.
pub const MIDI_KIT_SETTING: &str = "midi_kit";
/// One-shots offered for each drum sound.
const CANDIDATES: usize = 8;

/// One drum sound of the kit.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KitSlot {
    pub role: DrumRole,
    /// The one-shot it plays; null when the library has nothing for it.
    pub sample: Option<KitSample>,
    /// Picked by hand.
    pub chosen: bool,
    pub candidates: Vec<KitSample>,
}

const CYMBALS: &[&str] = &["crash", "ride", "cym", "splash", "china"];
const OPEN: &[&str] = &["open", "ohh"];

/// Where a drum sound's one-shots come from: a category, words the name needs (any of), words it
/// mustn't have, and words that make it a last resort (a rim shot plays the snare only when
/// there's no snare).
fn source(role: DrumRole) -> (&'static str, &'static [&'static str], Vec<&'static str>, &'static [&'static str]) {
    match role {
        DrumRole::Kick => ("Kick", &[], vec![], &[]),
        DrumRole::Snare => ("Snare", &[], vec![], &["rim", "side"]),
        DrumRole::Clap => ("Clap", &[], vec![], &["snap"]),
        DrumRole::Hat => ("Hat", &[], [OPEN, CYMBALS].concat(), &[]),
        DrumRole::OpenHat => ("Hat", OPEN, CYMBALS.to_vec(), &[]),
        DrumRole::Perc => ("Perc", &[], vec![], &[]),
        DrumRole::Cymbal => ("Hat", CYMBALS, vec![], &[]),
    }
}

/// The one-shots picked by hand: drum sound → sample id.
pub type Picks = BTreeMap<DrumRole, i64>;

/// Picks as `MIDI_KIT_SETTING` holds them.
pub fn read_picks(setting: Option<String>) -> Picks {
    setting.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

/// What to store for these picks: nothing when there are none.
pub fn write_picks(picks: &Picks) -> Result<Option<String>, serde_json::Error> {
    (!picks.is_empty()).then(|| serde_json::to_string(picks)).transpose()
}

fn picks(db: &Db) -> Picks {
    read_picks(db.get_setting(MIDI_KIT_SETTING))
}

fn candidates(db: &Db, role: DrumRole, limit: usize) -> Result<Vec<KitSample>, String> {
    let (category, with, without, avoid) = source(role);
    db.kit_candidates(category, with, &without, avoid, limit).map_err(|e| e.to_string())
}

/// The sample a drum sound plays and whether it was picked by hand.
fn chosen(db: &Db, picks: &Picks, role: DrumRole, fallback: Option<&KitSample>) -> Result<(Option<KitSample>, bool), String> {
    if let Some(id) = picks.get(&role) {
        // A pick whose file has gone (or whose drive is unplugged) falls back to the usual choice.
        if let Some(s) = db.kit_sample(*id).map_err(|e| e.to_string())? {
            return Ok((Some(s), true));
        }
    }
    Ok((fallback.cloned(), false))
}

/// Every drum sound, with what it plays and what else could play it, for the Kit popover.
pub fn slots(db: &Db) -> Result<Vec<KitSlot>, String> {
    let picks = picks(db);
    DrumRole::ALL
        .iter()
        .map(|&role| {
            let candidates = candidates(db, role, CANDIDATES)?;
            let (sample, chosen) = chosen(db, &picks, role, candidates.first())?;
            Ok(KitSlot { role, sample, chosen, candidates })
        })
        .collect()
}

/// The file each drum sound plays, for a preview. Drum sounds with nothing to play are left out.
pub fn sounds(db: &Db) -> Vec<(DrumRole, PathBuf)> {
    let picks = picks(db);
    DrumRole::ALL
        .iter()
        .filter_map(|&role| {
            let first = candidates(db, role, 1).ok()?.into_iter().next();
            let (sample, _) = chosen(db, &picks, role, first.as_ref()).ok()?;
            sample.map(|s| (role, PathBuf::from(s.path)))
        })
        .collect()
}

/// Sets the one-shot a drum sound plays, or with `None` goes back to Saga's choice.
pub fn pick(db: &Db, role: DrumRole, id: Option<i64>) -> Result<(), String> {
    let mut picks = picks(db);
    match id {
        Some(id) => picks.insert(role, id),
        None => picks.remove(&role),
    };
    let value = write_picks(&picks).map_err(|e| e.to_string())?;
    db.set_setting(MIDI_KIT_SETTING, value.as_deref()).map_err(|e| e.to_string())
}
