mod ambient;
mod analysis;
mod audio;
mod capture;
#[cfg(target_os = "macos")]
mod capture_mac;
#[cfg(windows)]
mod capture_win;
mod cells;
mod chunks;
mod commands;
mod copies;
mod db;
mod decode;
mod detect;
mod drives;
mod dsp;
mod envelope;
mod features;
mod fonts;
mod indexer;
mod keys;
mod kit;
mod live_cells;
mod map;
mod meta;
mod midi;
mod midi_audio;
mod midi_clock;
mod midi_out;
mod model;
mod query;
mod record;
mod relink;
mod relocate;
mod removal;
mod render;
mod rename;
mod sequence;
mod slicer_takes;
mod sounds;
mod spectrum;
mod synth;
mod takes;

use audio::Engine;
use db::Db;
use indexer::{Emit, Indexer};
use parking_lot::Mutex;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, RunEvent, Runtime, WindowEvent};

/// Sound maps by kind (one-shots, loops or both) and aspect.
type Layouts = HashMap<(Option<u8>, sounds::Aspect), Arc<map::Layout>>;

pub struct AppState {
    pub db: Arc<Db>,
    pub indexer: Arc<Indexer>,
    pub engine: Engine,
    /// Image shown under the cursor while dragging a sample out of the app.
    pub drag_icon: PathBuf,
    /// Where the default saved sounds folder lives (~/Music).
    pub music_dir: PathBuf,
    /// Renders made ahead of time, until they're dragged out (see `render::SCRATCH_MAX_AGE`).
    pub scratch_renders: PathBuf,
    /// Last file decoded for the editor's detailed waveform.
    pub detail: Mutex<Option<(i64, Arc<render::Detail>)>>,
    /// Features of every described sample, rebuilt when the library changes.
    pub sounds: Mutex<Option<Arc<sounds::SoundIndex>>>,
    pub layouts: Mutex<Layouts>,
    pub layout_serial: AtomicU64,
    pub recorder: record::Recorder,
    /// The Record panel's armed or recording source.
    pub capture: Arc<capture::Capture>,
    /// Unsaved takes: their folder and the hidden source that holds them.
    pub takes: takes::Takes,
    /// Live takes from the Slicer that aren't with them yet.
    pub slicer_takes: slicer_takes::Unfinished,
    /// The window already asked what to do with unsaved takes, so quitting goes ahead.
    pub quit_confirmed: AtomicBool,
    /// Features of the last recording, so it can be compared again by another aspect.
    pub last_recording: Mutex<Option<Vec<f32>>>,
    /// The full window's position and size while the mini player is showing.
    pub full_window: Mutex<Option<(PhysicalPosition<i32>, PhysicalSize<u32>)>>,
    /// The interface zoom from Settings; window sizes grow with it.
    pub ui_scale: Mutex<f64>,
    /// Follows a DAW's tempo from its MIDI clock, when that's on in Settings.
    pub clock: midi_clock::ClockIn,
}

/// The setting that holds a chosen saved sounds folder; absent for the default.
pub const SAVED_SOUNDS_SETTING: &str = "saved_sounds_dir";

impl AppState {
    /// Where renders, Lab clips and saved variations go: the folder chosen in Settings, or ~/Music/Saga.
    pub fn saved_root(&self) -> PathBuf {
        match self.db.get_setting(SAVED_SOUNDS_SETTING) {
            Some(p) if !p.is_empty() => PathBuf::from(p),
            _ => self.default_saved_root(),
        }
    }

    pub fn default_saved_root(&self) -> PathBuf {
        self.music_dir.join("Saga")
    }

    #[allow(clippy::too_many_arguments)]
    pub fn new(
        db: Arc<Db>,
        indexer: Arc<Indexer>,
        engine: Engine,
        clock: midi_clock::ClockIn,
        drag_icon: PathBuf,
        music_dir: PathBuf,
        scratch_renders: PathBuf,
        takes: takes::Takes,
    ) -> AppState {
        AppState {
            db,
            indexer,
            engine,
            drag_icon,
            music_dir,
            scratch_renders,
            detail: Default::default(),
            sounds: Default::default(),
            layouts: Default::default(),
            layout_serial: AtomicU64::new(0),
            recorder: Default::default(),
            capture: Default::default(),
            takes,
            slicer_takes: Default::default(),
            quit_confirmed: AtomicBool::new(false),
            last_recording: Default::default(),
            full_window: Default::default(),
            ui_scale: Mutex::new(1.0),
            clock,
        }
    }
}

/// The app icon, shown under the pointer while a sample is dragged out. Taken from the bundle's own icon
/// so the drag preview always matches the current logo.
const DRAG_ICON: &[u8] = include_bytes!("../icons/64x64.png");

/// Writes the drag preview where the drag plugin can read it (it takes a file path, not bytes).
fn write_drag_icon(path: &Path) -> Result<(), String> {
    std::fs::write(path, DRAG_ICON).map_err(|e| e.to_string())
}

/// Registers every command the frontend calls.
pub fn with_commands<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder
        .invoke_handler(tauri::generate_handler![
            commands::list_sources,
            commands::add_sources,
            commands::remove_source,
            commands::change_source_location,
            commands::rescan_source,
            commands::list_dirs,
            commands::folder_candidates,
            commands::list_subfolders,
            commands::set_dir_excluded,
            commands::query_samples,
            commands::get_facets,
            commands::get_sample,
            commands::get_samples,
            commands::query_ids,
            commands::shared_rows,
            commands::library_stats,
            commands::index_progress,
            commands::set_favorite,
            commands::set_user_tags,
            commands::set_sample_values,
            commands::excluded_names,
            commands::set_excluded_names,
            commands::file_dates,
            commands::rename_samples,
            commands::move_targets,
            commands::plan_move,
            commands::move_samples,
            commands::undo_move,
            commands::exclude_samples,
            commands::excluded_samples,
            commands::removal_info,
            commands::sample_copies,
            commands::copies_left,
            commands::list_copies,
            commands::keep_copies,
            commands::undo_keep_copies,
            commands::hold_for_trash,
            commands::release_from_trash,
            commands::trash_samples,
            commands::list_collections,
            commands::create_collection,
            commands::update_collection,
            commands::delete_collection,
            commands::add_to_collection,
            commands::remove_from_collection,
            commands::move_to_collection,
            commands::sample_collections,
            commands::ids_for_paths,
            commands::play,
            commands::pause,
            commands::resume,
            commands::stop,
            commands::seek,
            commands::set_loop,
            commands::set_volume,
            commands::list_output_devices,
            commands::list_installed_fonts,
            commands::set_output_device,
            commands::drag_icon,
            commands::saved_sounds_dir,
            commands::pick_saved_sounds_dir,
            commands::reset_saved_sounds_dir,
            commands::suggested_folders,
            commands::set_params,
            commands::set_click,
            commands::play_notes,
            commands::stop_notes,
            commands::play_sequence,
            commands::stop_sequence,
            commands::play_pattern,
            commands::change_pattern,
            commands::stop_pattern,
            commands::record_pattern,
            commands::finish_pattern_take,
            commands::render_pattern,
            commands::save_midi,
            commands::midi_clip,
            commands::midi_kit,
            commands::set_midi_kit,
            commands::set_midi_voice,
            commands::midi_outputs,
            commands::set_midi_output,
            commands::test_midi_output,
            commands::midi_inputs,
            commands::set_midi_clock,
            commands::render_sample,
            commands::renders_usage,
            commands::clear_renders,
            commands::export_sample,
            commands::save_variation,
            commands::waveform_detail,
            commands::cell_spectrum,
            commands::sound_bounds,
            commands::pitch_profile,
            commands::find_similar,
            commands::similar_to_file,
            commands::start_recording,
            commands::stop_recording,
            commands::cancel_recording,
            commands::similar_to_recording,
            commands::record_sources,
            commands::arm_take,
            commands::set_take_options,
            commands::record_take_now,
            commands::stop_take,
            commands::list_takes,
            commands::save_take,
            commands::trash_takes,
            commands::clear_unsaved_takes,
            commands::record_settings,
            commands::set_record_settings,
            commands::set_record_shortcut,
            commands::open_privacy_settings,
            commands::quit_app,
            commands::sound_map,
            commands::map_matches,
            commands::set_window_mode,
            commands::set_ui_scale,
        ])
}

/// Shows a red dot on the Dock icon (macOS) or the taskbar button (Windows) while a take records,
/// so it's visible from inside the DAW.
pub fn show_recording<R: Runtime>(app: &AppHandle<R>, on: bool) {
    let Some(window) = app.get_webview_window("main") else { return };
    #[cfg(target_os = "macos")]
    let _ = window.set_badge_label(on.then(|| "REC".to_string()));
    #[cfg(windows)]
    {
        let dot = on.then(recording_dot);
        let _ = window.set_overlay_icon(dot.as_ref().map(|px| tauri::image::Image::new(px, DOT, DOT)));
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = (window, on);
}

#[cfg(windows)]
const DOT: u32 = 32;

/// A red dot for the taskbar button, the same red as the Record button's dark-theme `--rec`.
#[cfg(windows)]
fn recording_dot() -> Vec<u8> {
    let mut rgba = vec![0u8; (DOT * DOT * 4) as usize];
    let c = (DOT as f32 - 1.0) / 2.0;
    for y in 0..DOT {
        for x in 0..DOT {
            let d = ((x as f32 - c).powi(2) + (y as f32 - c).powi(2)).sqrt();
            // A white ring around the dot keeps it readable on any taskbar colour.
            let (px, alpha) = if d <= 11.0 {
                ([0xF0, 0x44, 0x4F], ((11.5 - d).clamp(0.0, 1.0) * 255.0) as u8)
            } else {
                ([0xFF, 0xFF, 0xFF], ((14.5 - d).clamp(0.0, 1.0) * 255.0) as u8)
            };
            let i = ((y * DOT + x) * 4) as usize;
            rgba[i..i + 3].copy_from_slice(&px);
            rgba[i + 3] = alpha;
        }
    }
    rgba
}

/// Swaps the global shortcut that arms, records and stops. Either may be None.
pub fn register_record_shortcut<R: Runtime>(app: &AppHandle<R>, old: Option<&str>, new: Option<&str>) -> Result<(), String> {
    #[cfg(desktop)]
    {
        use tauri_plugin_global_shortcut::GlobalShortcut;
        let Some(shortcuts) = app.try_state::<GlobalShortcut<R>>() else {
            return if new.is_some() { Err("Shortcuts from anywhere aren't available".into()) } else { Ok(()) };
        };
        if let Some(old) = old {
            let _ = shortcuts.unregister(old);
        }
        if let Some(new) = new {
            shortcuts.register(new).map_err(|e| format!("Couldn't use that shortcut: {e}. Another app may already use it."))?;
        }
        Ok(())
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, old, new);
        Ok(())
    }
}

/// How many unsaved takes to ask about before quitting, when unsaved takes go to the Trash on quit.
fn takes_to_ask_about(state: &AppState) -> Option<usize> {
    if state.quit_confirmed.load(Ordering::Relaxed) || state.db.get_setting(capture::TAKES_RETENTION_SETTING).as_deref() != Some("quit") {
        return None;
    }
    let n = state.db.takes(state.takes.source).map(|r| r.len()).unwrap_or(0);
    (n > 0).then_some(n)
}

/// Asks the window about unsaved takes instead of quitting, when it should.
fn ask_before_quitting<R: Runtime>(app: &AppHandle<R>) -> bool {
    let Some(state) = app.try_state::<AppState>() else { return false };
    match takes_to_ask_about(&state) {
        Some(n) => {
            let _ = app.emit("quit-requested", n);
            true
        }
        None => false,
    }
}

/// Startup housekeeping for takes: finish ones a crash left half-written, line the list up with the
/// folder, analyze any that weren't yet, and clear unsaved ones older than a week if asked to.
fn tidy_takes(ctx: capture::Ctx, saved_root: PathBuf) {
    capture::recover(&ctx);
    slicer_takes::recover(&ctx);
    capture::reconcile(&ctx);
    ctx.indexer.queue_pending();
    if ctx.db.get_setting(capture::TAKES_RETENTION_SETTING).as_deref() == Some("week") {
        let t = takes::Takes { dir: ctx.takes_dir.clone(), source: ctx.takes_source };
        if let Err(e) = takes::clear_unsaved(&ctx.db, &t, &saved_root, Some(takes::WEEK)) {
            eprintln!("saga: couldn't clear old takes: {e}");
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = with_commands(tauri::Builder::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_drag::init())
        .plugin(tauri_plugin_process::init())
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" && ask_before_quitting(window.app_handle()) {
                    api.prevent_close();
                }
            }
        })
        .setup(|app| {
            #[cfg(desktop)]
            app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            #[cfg(desktop)]
            app.handle().plugin(
                tauri_plugin_global_shortcut::Builder::new()
                    .with_handler(|app, _shortcut, event| {
                        if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                            let _ = app.emit("record-shortcut", ());
                        }
                    })
                    .build(),
            )?;

            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let db = Arc::new(Db::open(&data_dir.join("library.db")).map_err(|e| e.to_string())?);

            let handle = app.handle().clone();
            let emit: Emit = Arc::new(move |name, payload| {
                let _ = handle.emit(name, payload);
            });
            let indexer = Indexer::start(db.clone(), emit);

            let handle = app.handle().clone();
            let transport = app.handle().clone();
            let slicer = app.handle().clone();
            let engine = Engine::start(
                db.get_setting("output_device"),
                0.8,
                Arc::new(move |ev| {
                    let _ = handle.emit("playback", ev);
                }),
                Arc::new(move |ev| {
                    let _ = transport.emit("lab-transport", ev);
                }),
                Arc::new(move |ev| {
                    let _ = slicer.emit("slicer-transport", ev);
                }),
            );

            // Saga's own MIDI port is made at startup when MIDI out is on, so DAWs can list it.
            let midi_output = midi_out::saved(&db);
            if midi_output.enabled {
                engine.midi_out().configure_later(midi_output.clone());
                engine.send(audio::Cmd::SetMidiOutput(midi_output));
            }
            // And the one a DAW sends clock to, when the project tempo follows it.
            let (handle, status_handle) = (app.handle().clone(), app.handle().clone());
            let clock = midi_clock::ClockIn::start(
                Arc::new(move |bpm| {
                    let _ = handle.emit("daw-tempo", midi_clock::DawTempo { bpm });
                }),
                Arc::new(move |status| {
                    let _ = status_handle.emit("daw-clock", status);
                }),
            );
            let following = midi_clock::saved(&db);
            if following.follow {
                clock.configure_later(following);
            }

            let cache_dir = app.path().app_cache_dir()?;
            std::fs::create_dir_all(&cache_dir)?;
            let drag_icon = cache_dir.join("drag-icon.png");
            if let Err(e) = write_drag_icon(&drag_icon) {
                eprintln!("saga: could not write drag icon: {e}");
            }

            let music_dir = app.path().audio_dir().or_else(|_| app.path().home_dir().map(|h| h.join("Music")))?;
            let scratch = cache_dir.join("renders");
            let (db2, scratch2) = (db.clone(), scratch.clone());
            std::thread::spawn(move || {
                let gone = render::prune_scratch(&scratch2, render::SCRATCH_MAX_AGE, render::SCRATCH_MAX_BYTES, None);
                let _ = db2.forget_renders(&gone.iter().map(|p| p.to_string_lossy().to_string()).collect::<Vec<_>>());
            });
            let takes_dir = data_dir.join("Takes");
            std::fs::create_dir_all(takes_dir.join(capture::INCOMING_DIR))?;
            let takes = takes::Takes { source: db.takes_source(&takes_dir.to_string_lossy())?, dir: takes_dir };
            let state = AppState::new(db, indexer.clone(), engine, clock, drag_icon, music_dir, scratch, takes);
            if let Some(shortcut) = state.db.get_setting(capture::RECORD_SHORTCUT_SETTING) {
                if let Err(e) = register_record_shortcut(app.handle(), None, Some(&shortcut)) {
                    eprintln!("saga: {e}");
                }
            }
            let ctx = commands::capture_ctx(app.handle(), &state);
            let saved_root = state.saved_root();
            app.manage(state);
            indexer.resume_all();
            std::thread::Builder::new().name("saga-takes".into()).spawn(move || tidy_takes(ctx, saved_root))?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running Saga");
    app.run(|app, event| match event {
        // Quitting from the menu or the Dock (macOS), or after the last window closed.
        RunEvent::ExitRequested { code: None, api, .. } => {
            if ask_before_quitting(app) {
                api.prevent_exit();
            }
        }
        // A take being recorded is kept, not cut off, and no note sent to a DAW is left hanging.
        RunEvent::Exit => {
            if let Some(state) = app.try_state::<AppState>() {
                state.capture.stop();
                state.engine.send(audio::Cmd::StopPattern);
                state.slicer_takes.wait(std::time::Duration::from_secs(5));
                state.engine.midi_out().quit();
                state.clock.quit();
            }
        }
        _ => {}
    });
}

/// Exercises the commands through Tauri's IPC layer with the exact JSON the frontend sends,
/// so argument names and shapes can't silently drift apart. No window or audio device is used.
#[cfg(test)]
mod ipc_tests {
    use super::*;
    use serde_json::{json, Value};
    use std::time::{Duration, Instant};
    use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY};
    use tauri::{WebviewWindow, WebviewWindowBuilder};

    fn call(w: &WebviewWindow<MockRuntime>, cmd: &str, body: Value) -> Result<Value, Value> {
        get_ipc_response(
            w,
            tauri::webview::InvokeRequest {
                cmd: cmd.into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                // The page's own origin, as the real frontend sends. A hardcoded `tauri://localhost`
                // counts as remote on Windows (there it's `http://tauri.localhost`), and remote
                // origins are rejected by the ACL, which the mock context leaves empty.
                url: w.url().unwrap(),
                body: tauri::ipc::InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_string(),
            },
        )
        .map(|b| b.deserialize::<Value>().unwrap())
    }

    fn write_wav(path: &Path, seconds: f32) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let spec = hound::WavSpec { channels: 1, sample_rate: 44100, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let mut w = hound::WavWriter::create(path, spec).unwrap();
        for i in 0..(44100.0 * seconds) as usize {
            w.write_sample(((i as f32 / 44100.0 * 110.0 * std::f32::consts::TAU).sin() * 9000.0) as i16).unwrap();
        }
        w.finalize().unwrap();
    }

    /// The filters object exactly as `backendFilters()` in src/store/browse.ts builds it.
    fn ui_filters(extra: Value) -> Value {
        let mut f = json!({
            "text": "", "kind": null, "categories": [], "bpmMin": null, "bpmMax": null, "halfDouble": false,
            "key": null, "durMin": null, "durMax": null, "formats": [], "channels": null, "sampleRates": [],
            "tags": [], "excludeTags": [], "createdFrom": null, "createdTo": null, "foldCopies": true
        });
        for (k, v) in extra.as_object().unwrap() {
            f[k] = v.clone();
        }
        f
    }

    #[test]
    fn frontend_calls_round_trip() {
        let lib = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        write_wav(&lib.path().join("Nightdrive/Loops/Nightdrive_Bass_Loop_124_Am.wav"), 7.742);
        // Sounds the same, but its last sample is a hair louder, so it isn't a copy.
        let lead = lib.path().join("Nightdrive/Loops/Nightdrive_Lead_Loop_124_Bbm.wav");
        write_wav(&lead, 7.742);
        let mut bytes = std::fs::read(&lead).unwrap();
        let last = bytes.len() - 2;
        bytes[last] ^= 1;
        std::fs::write(&lead, bytes).unwrap();
        write_wav(&lib.path().join("Drums/One Shots/Kick_Dusty_03.wav"), 0.4);

        let app = with_commands(mock_builder()).build(mock_context(noop_assets())).unwrap();
        let db = Arc::new(Db::open(&data.path().join("t.db")).unwrap());
        let indexer = Indexer::start(db.clone(), Arc::new(|_, _| {}));
        let engine = Engine::start(None, 0.8, Arc::new(|_| {}), Arc::new(|_| {}), Arc::new(|_| {}));
        let takes_dir = data.path().join("Takes");
        std::fs::create_dir_all(&takes_dir).unwrap();
        let takes = takes::Takes { source: db.takes_source(&takes_dir.to_string_lossy()).unwrap(), dir: takes_dir.clone() };
        let clock = midi_clock::ClockIn::start(Arc::new(|_| {}), Arc::new(|_| {}));
        app.manage(AppState::new(db, indexer.clone(), engine, clock, data.path().join("icon.png"), data.path().join("Music"), data.path().join("cache/renders"), takes));
        let w = WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();

        let lib_path = lib.path().to_string_lossy().to_string();
        let ids = call(&w, "add_sources", json!({ "paths": [format!("{lib_path}/")] })).unwrap();
        let source_id = ids[0].as_i64().unwrap();
        // Adding a file (not a folder) is ignored rather than failing.
        assert_eq!(call(&w, "add_sources", json!({ "paths": [format!("{lib_path}/Drums/One Shots/Kick_Dusty_03.wav")] })), Ok(json!([])));

        let settle = || {
            let start = Instant::now();
            std::thread::sleep(Duration::from_millis(150));
            while !indexer.is_idle() {
                assert!(start.elapsed() < Duration::from_secs(20));
                std::thread::sleep(Duration::from_millis(50));
            }
            std::thread::sleep(Duration::from_millis(400));
        };
        settle();

        // Leaving subfolders out: in the list shown before folders are added, and later from the folder tree.
        let extra = tempfile::tempdir().unwrap();
        write_wav(&extra.path().join("Keep/Snare_Crack.wav"), 0.3);
        write_wav(&extra.path().join("Keep/Deep/Hat_Closed.wav"), 0.2);
        write_wav(&extra.path().join("Skip/Full_Mix_120.wav"), 0.5);
        std::fs::create_dir_all(extra.path().join(".hidden")).unwrap();
        let extra_path = extra.path().to_string_lossy().to_string();
        // Files and folders already in the library aren't offered.
        let offered = call(&w, "folder_candidates", json!({ "paths": [extra_path, lib_path, format!("{lib_path}/Drums"), format!("{extra_path}/Keep/Snare_Crack.wav")] })).unwrap();
        assert_eq!(offered.as_array().unwrap().len(), 1, "{offered}");
        assert_eq!(offered[0]["path"], extra_path);
        assert_eq!(offered[0]["name"], extra.path().file_name().unwrap().to_string_lossy().to_string());
        assert_eq!(offered[0]["subfolders"], json!([{ "name": "Keep", "hasChildren": true }, { "name": "Skip", "hasChildren": false }]));
        assert_eq!(call(&w, "list_subfolders", json!({ "path": format!("{extra_path}/Keep") })).unwrap(), json!([{ "name": "Deep", "hasChildren": false }]));
        let extra_id = call(&w, "add_sources", json!({ "paths": [extra_path], "exclude": { extra_path.clone(): ["Skip"] } })).unwrap()[0].as_i64().unwrap();
        settle();
        let extra_source = |w: &WebviewWindow<MockRuntime>| {
            let sources = call(w, "list_sources", json!({})).unwrap();
            sources.as_array().unwrap().iter().find(|s| s["id"] == extra_id).unwrap().clone()
        };
        assert_eq!((extra_source(&w)["count"].clone(), extra_source(&w)["excluded"].clone()), (json!(2), json!(["Skip"])));
        call(&w, "set_dir_excluded", json!({ "sourceId": extra_id, "dir": "Keep/Deep", "excluded": true })).unwrap();
        assert_eq!((extra_source(&w)["count"].clone(), extra_source(&w)["excluded"].clone()), (json!(1), json!(["Keep/Deep", "Skip"])));
        call(&w, "set_dir_excluded", json!({ "sourceId": extra_id, "dir": "Skip", "excluded": false })).unwrap();
        settle();
        assert_eq!((extra_source(&w)["count"].clone(), extra_source(&w)["excluded"].clone()), (json!(2), json!(["Keep/Deep"])));
        // The folder was copied somewhere else by hand, without one of its samples.
        let faster = tempfile::tempdir().unwrap();
        write_wav(&faster.path().join("Keep/Snare_Crack.wav"), 0.3);
        let move_to = |path: &str, accept: bool| call(&w, "change_source_location", json!({ "id": extra_id, "path": path, "acceptMissing": accept }));
        let faster_path = faster.path().to_string_lossy().to_string();
        assert_eq!(move_to(&faster_path, false), Ok(json!({ "changed": false, "found": 1, "missing": 1 })));
        assert_eq!(extra_source(&w)["path"], extra_path);
        assert_eq!(move_to(&format!("{faster_path}/"), true), Ok(json!({ "changed": true, "found": 1, "missing": 1 })));
        settle();
        assert_eq!((extra_source(&w)["path"].clone(), extra_source(&w)["count"].clone()), (json!(faster_path), json!(1)));
        assert!(move_to(&lib_path, true).unwrap_err().as_str().unwrap().contains("Remove it from the library first"));
        call(&w, "remove_source", json!({ "id": extra_id })).unwrap();

        let request = |filters: Value| {
            json!({ "request": { "filters": filters, "sort": "relevance", "desc": false, "offset": 0, "limit": 100, "seed": 1 } })
        };
        let all = call(&w, "query_samples", request(ui_filters(json!({})))).unwrap();
        assert_eq!(all["total"], 3);

        let am = json!({ "pc": 9, "mode": 1, "compatible": true, "includeUnpitched": false, "rootInScale": true });
        let res = call(&w, "query_samples", request(ui_filters(json!({ "kind": "loop", "bpmMin": 120, "bpmMax": 128, "key": am })))).unwrap();
        assert_eq!(res["total"], 1, "{res}");
        let bass = &res["rows"][0];
        assert_eq!(bass["name"], "Nightdrive_Bass_Loop_124_Am");
        assert_eq!(bass["bpm"], 124.0);
        assert_eq!(bass["camelot"], "8A");
        assert_eq!(bass["kind"], "loop");
        assert_eq!(bass["pack"], "Nightdrive");
        assert!(bass["peaks"].as_str().unwrap().len() > 600);
        let bass_id = bass["id"].as_i64().unwrap();

        // View filters are added on top by the browse store.
        let folder = call(&w, "query_samples", request(ui_filters(json!({ "sourceId": source_id, "dir": "Drums" })))).unwrap();
        assert_eq!(folder["rows"][0]["name"], "Kick_Dusty_03");
        let searched = call(&w, "query_samples", request(ui_filters(json!({ "text": "nightdrive -lead" })))).unwrap();
        assert_eq!(searched["total"], 1);

        let facets = call(&w, "get_facets", json!({ "filters": ui_filters(json!({ "kind": "loop" })) })).unwrap();
        assert_eq!(facets["loops"], 2);
        assert_eq!(facets["oneshots"], 1);

        let dirs = call(&w, "list_dirs", json!({ "sourceId": source_id, "dir": "" })).unwrap();
        assert_eq!(dirs.as_array().unwrap().len(), 2);
        assert_eq!(dirs[1]["hasChildren"], true);

        call(&w, "set_favorite", json!({ "ids": [bass_id], "favorite": true })).unwrap();
        assert_eq!(call(&w, "library_stats", json!({})).unwrap()["favorites"], 1);

        let cid = call(&w, "create_collection", json!({ "name": "Nightdrive EP", "color": "#D9A441" })).unwrap();
        call(&w, "add_to_collection", json!({ "collectionId": cid, "ids": [bass_id] })).unwrap();
        assert_eq!(call(&w, "list_collections", json!({})).unwrap()[0]["count"], 1);
        assert_eq!(call(&w, "sample_collections", json!({ "id": bass_id })).unwrap(), json!([cid]));
        call(&w, "update_collection", json!({ "id": cid, "name": "EP", "color": null })).unwrap();

        let tagged = call(&w, "set_user_tags", json!({ "id": bass_id, "tags": ["Keeper"] })).unwrap();
        assert_eq!(tagged["userTags"], json!(["keeper"]));

        let path = bass["path"].as_str().unwrap();
        assert_eq!(call(&w, "ids_for_paths", json!({ "paths": [path] })).unwrap(), json!([bass_id]));
        assert!(call(&w, "get_sample", json!({ "id": bass_id })).unwrap()["favorite"].as_bool().unwrap());

        // Selecting all keeps the list's order (by name, Z to A here), so numbering follows it.
        let named = call(&w, "query_samples", json!({ "request": { "filters": ui_filters(json!({})), "sort": "name", "desc": true, "offset": 0, "limit": 10, "seed": 1 } })).unwrap();
        let shown: Vec<Value> = named["rows"].as_array().unwrap().iter().map(|r| r["id"].clone()).collect();
        assert_eq!(call(&w, "query_ids", json!({ "filters": ui_filters(json!({})), "sort": "name", "desc": true, "seed": 1 })).unwrap(), json!(shown));
        assert_eq!(call(&w, "query_ids", json!({ "filters": ui_filters(json!({})) })).unwrap().as_array().unwrap().len(), 3);

        // Every row knows when its file was created and when Saga found it, and the list can be
        // filtered and sorted by the created date.
        let created = bass["created"].as_i64().unwrap();
        assert!(created > 1_600_000_000 && bass["added"].as_i64().unwrap() >= created - 60, "{bass}");
        let between = |from: i64, to: i64| call(&w, "query_samples", request(ui_filters(json!({ "createdFrom": from, "createdTo": to })))).unwrap()["total"].clone();
        assert_eq!(between(created - 86_400, created + 86_400), 3);
        assert_eq!(between(created + 86_400, created + 2 * 86_400), 0);
        let newest = call(&w, "query_samples", json!({ "request": { "filters": ui_filters(json!({})), "sort": "created", "desc": true, "offset": 0, "limit": 10, "seed": 1 } })).unwrap();
        assert_eq!(newest["total"], 3);
        for sort in ["added", "created"] {
            let rows = call(&w, "query_samples", json!({ "request": { "filters": ui_filters(json!({})), "sort": sort, "desc": true, "offset": 0, "limit": 10, "seed": 1 } })).unwrap();
            let times: Vec<i64> = rows["rows"].as_array().unwrap().iter().map(|r| r[sort].as_i64().unwrap()).collect();
            assert!(times.windows(2).all(|p| p[0] >= p[1]), "{sort}: {times:?}");
        }

        // Two samples trade names and back while the folder watcher runs. Both keep their ids, so
        // the favorite, tag and collection stay with the bass.
        let lead = call(&w, "query_samples", request(ui_filters(json!({ "text": "lead" })))).unwrap()["rows"][0].clone();
        let (bass_name, lead_name) = (bass["name"].clone(), lead["name"].clone());
        let swap = |for_bass: &Value, for_lead: &Value| {
            let out = call(&w, "rename_samples", json!({ "renames": [{ "id": bass_id, "name": for_bass }, { "id": lead["id"], "name": for_lead }] })).unwrap();
            assert!(out.as_array().unwrap().iter().all(|o| o["error"].is_null()), "{out}");
            settle();
            out
        };
        let out = swap(&lead_name, &bass_name);
        assert_eq!((out[0]["from"].clone(), out[0]["to"].clone()), (bass_name.clone(), lead_name.clone()));
        let renamed = call(&w, "get_sample", json!({ "id": bass_id })).unwrap();
        assert_eq!((renamed["name"].clone(), renamed["favorite"].clone(), renamed["userTags"].clone()), (lead_name.clone(), json!(true), json!(["keeper"])));
        assert_eq!(call(&w, "query_samples", request(ui_filters(json!({})))).unwrap()["total"], 3);
        swap(&bass_name, &lead_name);
        assert_eq!(call(&w, "get_sample", json!({ "id": bass_id })).unwrap()["name"], bass_name);

        // To another folder, into a new one, and back, with the watcher running: the same sample all the way.
        let targets = call(&w, "move_targets", json!({ "ids": [bass_id] })).unwrap();
        assert_eq!((targets[0]["sourceId"].clone(), targets[0]["unavailable"].clone()), (json!(source_id), Value::Null), "{targets}");
        assert!(targets[0]["dirs"].as_array().unwrap().contains(&json!("Drums/One Shots")), "{targets}");
        let to = json!({ "sourceId": source_id, "dir": "Drums" });
        let planned = call(&w, "plan_move", json!({ "ids": [bass_id], "to": to, "newFolder": "Best of", "number": false })).unwrap();
        assert_eq!(planned, json!([{ "id": bass_id, "from": bass_name, "to": bass_name, "ext": "wav", "problem": null, "taken": false, "here": false }]));
        assert!(call(&w, "plan_move", json!({ "ids": [bass_id], "to": to, "newFolder": "One Shots", "number": false })).is_err());
        assert_eq!(call(&w, "plan_move", json!({ "ids": [bass_id], "to": to, "newFolder": null, "number": true })).unwrap()[0]["problem"], Value::Null);
        let made = json!({ "sourceId": source_id, "dir": "Drums/Best of" });
        let there = json!({ "id": bass_id, "sourceId": source_id, "dir": "Drums/Best of", "name": bass_name });
        let moved = call(&w, "move_samples", json!({ "moves": [there], "newFolder": made })).unwrap();
        let from = json!({ "id": bass_id, "sourceId": source_id, "dir": bass["dir"], "name": bass_name, "error": null });
        assert_eq!(moved, json!({ "outcomes": [from], "madeFolder": made }));
        settle();
        let row = call(&w, "get_sample", json!({ "id": bass_id })).unwrap();
        assert_eq!((row["dir"].clone(), row["favorite"].clone(), row["userTags"].clone()), (json!("Drums/Best of"), json!(true), json!(["keeper"])));
        assert!(Path::new(row["path"].as_str().unwrap()).is_file() && !Path::new(path).exists());
        assert_eq!(call(&w, "query_samples", request(ui_filters(json!({})))).unwrap()["total"], 3);
        let undone = call(&w, "undo_move", json!({ "moves": [moved["outcomes"][0]], "made": made })).unwrap();
        assert_eq!(undone["outcomes"][0]["error"], Value::Null, "{undone}");
        settle();
        assert_eq!(call(&w, "get_sample", json!({ "id": bass_id })).unwrap()["path"], json!(path));
        assert!(Path::new(path).is_file() && !Path::new(row["path"].as_str().unwrap()).parent().unwrap().exists());
        assert_eq!(call(&w, "query_samples", request(ui_filters(json!({})))).unwrap()["total"], 3);

        // Phase 3: detection, Find similar and the sound map.
        assert_eq!(bass["bpmSource"], "name");
        assert_eq!(bass["keySource"], "name");
        let lead_id = call(&w, "query_samples", request(ui_filters(json!({ "text": "lead" })))).unwrap()["rows"][0]["id"].as_i64().unwrap();
        let similar = call(&w, "find_similar", json!({ "id": bass_id, "aspect": "overall", "sourceId": null, "limit": 10 })).unwrap();
        assert_eq!(similar["target"]["id"], bass_id);
        assert_eq!(similar["described"], 3);
        // Only loops are compared with a loop, and the identical-sounding one scores highest.
        assert_eq!(similar["items"].as_array().unwrap().len(), 1, "{similar}");
        assert_eq!(similar["items"][0]["row"]["id"], lead_id);
        assert!(similar["items"][0]["score"].as_f64().unwrap() > 0.9);
        for aspect in ["timbre", "pitch", "envelope"] {
            assert!(call(&w, "find_similar", json!({ "id": bass_id, "aspect": aspect, "sourceId": source_id, "limit": null })).is_ok());
        }
        // Left out one by one: gone from the list and Find similar at once, and back with everything about it.
        call(&w, "exclude_samples", json!({ "ids": [lead_id], "excluded": true })).unwrap();
        assert_eq!(call(&w, "query_samples", request(ui_filters(json!({})))).unwrap()["total"], 2);
        let without = call(&w, "find_similar", json!({ "id": bass_id, "aspect": "overall", "sourceId": null, "limit": 10 })).unwrap();
        assert_eq!(without["items"], json!([]));
        assert_eq!(call(&w, "list_sources", json!({})).unwrap()[0]["excludedSamples"], 1);
        assert_eq!(call(&w, "excluded_samples", json!({ "sourceId": source_id })).unwrap()[0]["id"], lead_id);
        call(&w, "exclude_samples", json!({ "ids": [lead_id], "excluded": false })).unwrap();
        assert_eq!(call(&w, "excluded_samples", json!({ "sourceId": source_id })), Ok(json!([])));

        // Copies: none of these three has one.
        assert_eq!((bass["copies"].clone(), without["target"]["copies"].clone()), (json!(0), json!(0)));
        assert_eq!(call(&w, "sample_copies", json!({ "id": bass_id })), Ok(json!([])));
        assert_eq!(call(&w, "copies_left", json!({ "ids": [bass_id, lead_id] })), Ok(json!({ "samples": 0, "place": null })));

        // Between collections, and back the way Undo does it.
        let other = call(&w, "create_collection", json!({ "name": "Ideas", "color": "#B887D6" })).unwrap();
        assert_eq!(call(&w, "move_to_collection", json!({ "from": cid, "to": other, "ids": [bass_id] })), Ok(json!([bass_id])));
        assert_eq!(call(&w, "sample_collections", json!({ "id": bass_id })), Ok(json!([other])));
        assert_eq!(call(&w, "move_to_collection", json!({ "from": other, "to": cid, "ids": [bass_id] })), Ok(json!([bass_id])));

        // To the Trash: hidden first, back with Undo, and nothing moves that isn't hidden (so this test never uses the real one).
        let info = call(&w, "removal_info", json!({ "ids": [bass_id, lead_id] })).unwrap();
        assert_eq!((info["files"].clone(), info["favorites"].clone(), info["inCollections"].clone(), info["offline"].clone()), (json!(2), json!(1), json!(1), json!(0)));
        assert!(info["bytes"].as_i64().unwrap() > 1_000_000, "{info}");
        assert_eq!(call(&w, "hold_for_trash", json!({ "ids": [bass_id] })), Ok(json!([bass_id])));
        assert_eq!(call(&w, "query_samples", request(ui_filters(json!({})))).unwrap()["total"], 2);
        call(&w, "release_from_trash", json!({ "ids": [bass_id] })).unwrap();
        assert_eq!(call(&w, "trash_samples", json!({ "ids": [bass_id] })), Ok(json!({ "trashed": 0, "failed": [] })));
        assert!(Path::new(path).is_file());
        let back = call(&w, "get_sample", json!({ "id": bass_id })).unwrap();
        assert_eq!((back["favorite"].clone(), back["userTags"].clone()), (json!(true), json!(["keeper"])));
        assert_eq!(call(&w, "query_samples", request(ui_filters(json!({})))).unwrap()["total"], 3);

        // The Lab reads a sample's notes from its stored description: all three are a 110 Hz sine.
        let profile = call(&w, "pitch_profile", json!({ "id": bass_id })).unwrap();
        let chroma: Vec<f64> = profile["chroma"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
        assert_eq!(chroma.iter().enumerate().max_by(|a, b| a.1.total_cmp(b.1)).unwrap().0, 9, "{profile}");
        assert!((profile["hz"].as_f64().unwrap() - 110.0).abs() < 1.5, "{profile}");
        assert!(profile["clarity"].as_f64().unwrap() > 0.5 && profile["tonality"].is_number());
        assert_eq!(call(&w, "pitch_profile", json!({ "id": 999_999 })), Ok(Value::Null));
        // A Lab scale filter that also takes keyless samples by their notes, sorted by fit, as
        // the Lab's "Show samples that fit" sends it (the kick's root note, A, is in the scale).
        let by_notes =json!({ "pc": 9, "mode": 1, "compatible": false, "includeUnpitched": false, "rootInScale": true, "scale": [0, 2, 3, 5, 7, 8, 10], "byNotes": true });
        let fits = call(&w, "query_samples", json!({ "request": { "filters": ui_filters(json!({ "key": by_notes })), "sort": "fit", "desc": false, "offset": 0, "limit": 10, "seed": 1 } })).unwrap();
        let names: Vec<&str> = fits["rows"].as_array().unwrap().iter().map(|r| r["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["Kick_Dusty_03", "Nightdrive_Bass_Loop_124_Am"], "{fits}");

        let kick_path = format!("{lib_path}/Drums/One Shots/Kick_Dusty_03.wav");
        let by_file = call(&w, "similar_to_file", json!({ "path": kick_path, "aspect": "overall", "sourceId": null, "limit": 5 })).unwrap();
        assert_eq!(by_file["items"][0]["row"]["name"], "Kick_Dusty_03");
        assert!(call(&w, "cancel_recording", json!({})).is_ok());
        assert!(call(&w, "similar_to_recording", json!({ "aspect": "overall", "sourceId": null, "limit": 5 })).is_err());

        let map = call(&w, "sound_map", json!({ "kind": null, "aspect": "timbre" })).unwrap();
        assert_eq!(map["count"], 3);
        assert_eq!(base64::Engine::decode(&base64::engine::general_purpose::STANDARD, map["points"].as_str().unwrap()).unwrap().len(), 36);
        let key = map["key"].as_str().unwrap();
        let matches = call(&w, "map_matches", json!({ "key": key, "filters": ui_filters(json!({ "text": "nightdrive" })) })).unwrap();
        assert_eq!(matches["matched"], 2);
        assert!(matches["bits"].is_string());
        let everything = call(&w, "map_matches", json!({ "key": key, "filters": ui_filters(json!({})) })).unwrap();
        assert_eq!(everything["bits"], Value::Null);
        assert_eq!(call(&w, "sound_map", json!({ "kind": "oneshot", "aspect": "overall" })).unwrap()["count"], 1);
        assert!(call(&w, "set_window_mode", json!({ "mini": true, "onTop": true })).is_ok());
        assert!(call(&w, "set_window_mode", json!({ "mini": false, "onTop": false })).is_ok());
        assert!(call(&w, "set_ui_scale", json!({ "scale": 1.25 })).is_ok());
        assert!(call(&w, "set_window_mode", json!({ "mini": true, "onTop": false })).is_ok());
        assert!(call(&w, "set_window_mode", json!({ "mini": false, "onTop": false })).is_ok());
        assert!(call(&w, "list_installed_fonts", json!({})).unwrap().as_array().is_some_and(|f| f.iter().all(|f| f["family"].is_string() && f["mono"].is_boolean())));

        // Phase 2: processing, rendering and the editor's waveform.
        let params = json!({
            "rate": 1.25, "semitones": 2, "mode": "stretch", "formants": false, "reverse": true,
            "regionStart": 0.0, "regionEnd": 3.871, "fadeIn": 0, "fadeOut": 0.01, "gainDb": -1.5,
            "normalize": false, "crossfade": 0.01, "beat": 0.4839
        });
        let label = "155 BPM, Bm, reversed";
        let name = "Nightdrive_Bass_Loop_124_Am (155 BPM, Bm, reversed).wav";
        // Made ahead of time, it waits in scratch.
        let early = call(&w, "render_sample", json!({ "id": bass_id, "params": params, "label": label, "keep": false })).unwrap();
        let early = early.as_str().unwrap().to_string();
        assert!(Path::new(&early).starts_with(data.path().join("cache/renders")) && early.ends_with(name), "{early}");
        let r = hound::WavReader::open(&early).unwrap();
        assert!((r.duration() as f64 / 44_100.0 - 3.871 / 1.25).abs() < 0.01);
        drop(r);
        // Same request, same file; the click setting doesn't matter.
        let mut no_click = params.clone();
        no_click["beat"] = Value::Null;
        let again = call(&w, "render_sample", json!({ "id": bass_id, "params": no_click, "label": label, "keep": false }));
        assert_eq!(again, Ok(json!(early)));
        // Dragging it out moves it into Music/Saga/Renders, and from then on that's the file.
        let rendered = call(&w, "render_sample", json!({ "id": bass_id, "params": params, "label": label, "keep": true })).unwrap();
        let rendered = rendered.as_str().unwrap().to_string();
        assert_eq!(Path::new(&rendered), data.path().join("Music/Saga/Renders").join(name));
        assert!(Path::new(&rendered).exists() && !Path::new(&early).exists());
        for keep in [true, false] {
            assert_eq!(call(&w, "render_sample", json!({ "id": bass_id, "params": no_click, "label": label, "keep": keep })), Ok(json!(rendered)));
        }
        // A new render dragged straight away skips scratch.
        let mut louder = params.clone();
        louder["gainDb"] = json!(0);
        let direct = call(&w, "render_sample", json!({ "id": bass_id, "params": louder, "label": "louder", "keep": true })).unwrap();
        assert!(Path::new(direct.as_str().unwrap()).starts_with(data.path().join("Music/Saga/Renders")), "{direct}");
        let usage = call(&w, "renders_usage", json!({})).unwrap();
        assert_eq!((usage["all"]["files"].clone(), usage["olderThanMonth"]["files"].clone(), usage["scratch"]["files"].clone()), (json!(2), json!(0), json!(0)));
        // Nothing is a month old, so clearing those leaves everything in place.
        let cleared = call(&w, "clear_renders", json!({ "olderThanDays": 30 })).unwrap();
        assert_eq!((cleared["cleared"]["files"].clone(), cleared["failed"].clone(), cleared["usage"]["all"]["files"].clone()), (json!(0), json!(0), json!(2)));
        assert!(Path::new(&rendered).exists());

        // Export picks its destination in a native dialog the mock runtime can't show, so the IPC
        // call is checked up to the dialog and the writing half is called directly.
        let body = json!({ "id": 999_999, "params": params, "fileName": "Bass.wav" });
        assert_eq!(call(&w, "export_sample", body), Err(json!("Sample not found")));
        let state = w.state::<AppState>();
        let export_params: dsp::ProcessParams = serde_json::from_value(params.clone()).unwrap();
        let export = |dest: PathBuf| tauri::async_runtime::block_on(commands::export_to(&state, bass_id, export_params.clone(), dest));
        assert_eq!(export(data.path().join("exported.wav")), Ok(data.path().join("exported.wav")));
        // A name without .wav gets it, but never by replacing a file the dialog didn't ask about.
        assert_eq!(export(data.path().join("exported")), Err("There's already a file named “exported.wav” there. Pick another name.".into()));
        assert_eq!(export(data.path().join("other.aif")), Ok(data.path().join("other.wav")));

        let variation = call(&w, "save_variation", json!({ "id": bass_id, "params": params, "label": label })).unwrap();
        assert!(Path::new(variation.as_str().unwrap()).parent().unwrap().ends_with("Saga/Variations"));
        let sources = call(&w, "list_sources", json!({})).unwrap();
        assert!(sources.as_array().unwrap().iter().any(|s| s["name"] == "Variations"));

        let detail = call(&w, "waveform_detail", json!({ "id": bass_id, "start": 0.0, "end": 2.0, "buckets": 300 })).unwrap();
        assert_eq!(detail["channels"].as_array().unwrap().len(), 1);
        assert!((detail["duration"].as_f64().unwrap() - 7.742).abs() < 0.01);
        // The sine fills the file, so Trim silence has nothing to take.
        let bounds = call(&w, "sound_bounds", json!({ "id": bass_id })).unwrap();
        assert!(bounds["start"].as_f64().unwrap() < 0.01 && bounds["end"].as_f64().unwrap() > 7.73, "{bounds}");
        assert!((bounds["heard"].as_f64().unwrap() - 7.742).abs() < 0.01, "{bounds}");
        assert_eq!(call(&w, "sound_bounds", json!({ "id": 999_999 })), Err(json!("Sample not found")));

        let spans = json!([[0.0, 1.0], [2.0, 2.5]]);
        let bands = call(&w, "cell_spectrum", json!({ "id": bass_id, "spans": spans, "columns": 60, "bands": 22 })).unwrap();
        // Base64 of a byte for each column of each band.
        assert_eq!(bands.as_str().unwrap().len(), 60 * 22 / 3 * 4);

        // Cuts as the editor sends them: a second out of the middle, and a silence that keeps its place.
        let mut with_cuts = params.clone();
        with_cuts["regionStart"] = json!(null);
        with_cuts["regionEnd"] = json!(null);
        with_cuts["cuts"] = json!([{ "start": 1.0, "end": 2.0, "silence": false }, { "start": 3.0, "end": 3.5, "silence": true }]);
        let cut = call(&w, "render_sample", json!({ "id": bass_id, "params": with_cuts, "label": "cut", "keep": false })).unwrap();
        let r = hound::WavReader::open(cut.as_str().unwrap()).unwrap();
        assert!((r.duration() as f64 / 44_100.0 - 6.742 / 1.25).abs() < 0.01, "{}", r.duration());
        assert!(call(&w, "set_params", json!({ "params": with_cuts })).is_ok());

        // Transport commands accept the frontend's arguments without touching an audio device.
        assert_eq!(call(&w, "play", json!({ "id": 999_999, "start": null, "looping": true, "params": params })), Err(json!("Sample not found")));
        assert!(call(&w, "set_params", json!({ "params": params })).is_ok());
        assert!(call(&w, "set_click", json!({ "on": true })).is_ok());
        // An empty list checks the argument names without opening an audio device.
        assert!(call(&w, "play_notes", json!({ "notes": [], "preset": "keys" })).is_ok());
        assert!(call(&w, "stop_notes", json!({})).is_ok());
        assert!(call(&w, "stop_sequence", json!({})).is_ok());
        // The Slicer's pattern. A change to one that isn't playing starts nothing, so it's safe to send with a real sample.
        let pattern = json!({
            "lines": [0, 0.5],
            "steps": [
                { "cell": 1, "position": 0.12, "size": 0.64, "grains": 0.75, "tune": -5, "space": 0.55, "ambient": 0.18, "level": -3, "mute": false, "reverse": true, "skip": false,
                  "envelope": { "target": "highpass", "points": [{ "at": 0, "level": 1, "bend": -0.6 }, { "at": 1, "level": 0, "bend": 0 }] } },
                { "cell": 0, "position": 0, "size": 1, "grains": 0.25, "tune": 0, "space": 0.2, "ambient": 0, "level": 0, "mute": false, "reverse": false, "skip": false,
                  "envelope": { "target": "volume", "points": [] } }
            ],
            "stepBeats": null, "fill": "repeat", "gainDb": 6, "bpm": 174
        });
        assert_eq!(call(&w, "change_pattern", json!({ "id": bass_id, "params": params, "pattern": pattern })), Ok(json!(null)));
        assert_eq!(call(&w, "play_pattern", json!({ "id": 999_999, "params": params, "pattern": pattern, "step": null })), Err(json!("Sample not found")));
        assert_eq!(call(&w, "play_pattern", json!({ "id": 999_999, "params": params, "pattern": pattern, "step": 3 })), Err(json!("Sample not found")));
        assert!(call(&w, "stop_pattern", json!({})).is_ok());
        // Recording it starts it, so only the refusal is safe to check without a sound card.
        let label = "chopped, 174 BPM";
        let gone = json!({ "id": 999_999, "params": params, "pattern": pattern, "label": label });
        assert_eq!(call(&w, "record_pattern", gone), Err(json!("Sample not found")));
        assert!(call(&w, "finish_pattern_take", json!({})).is_ok());
        // A Lab progression as a MIDI clip in Music/Saga/Renders; dragging it twice reuses the file.
        let midi_body = || {
            json!({
                "notes": [{ "note": 57, "start": 0, "length": 3.9, "velocity": 0.7 }, { "note": 60, "start": 4, "length": 3.9 }],
                "beats": 8, "bpm": 124, "name": "Night drive", "label": "124 BPM, A min"
            })
        };
        let midi = midi_body();
        let path = call(&w, "save_midi", midi.clone()).unwrap();
        let path = path.as_str().unwrap();
        assert!(path.ends_with("Night drive (124 BPM, A min).mid"), "{path}");
        assert_eq!(&std::fs::read(path).unwrap()[..4], b"MThd");
        assert_eq!(call(&w, "save_midi", midi).unwrap(), json!(path));
        let progress = call(&w, "index_progress", json!({})).unwrap();
        assert!(progress["refreshing"].is_boolean());
        assert_eq!(progress["slowDrives"], json!([]));
        for (cmd, body) in [
            ("seek", json!({ "position": 1.5 })),
            ("set_loop", json!({ "looping": false })),
            ("set_volume", json!({ "volume": 0.5 })),
            ("pause", json!({})),
            ("resume", json!({})),
            ("stop", json!({})),
            ("index_progress", json!({})),
            ("drag_icon", json!({})),
            ("saved_sounds_dir", json!({})),
            ("rescan_source", json!({ "id": source_id })),
        ] {
            assert!(call(&w, cmd, body).is_ok(), "{cmd}");
        }

        call(&w, "delete_collection", json!({ "id": cid })).unwrap();
        call(&w, "remove_source", json!({ "id": source_id })).unwrap();
        // Only the saved variation is left, indexed with the tempo and key from its name.
        let left = call(&w, "query_samples", request(ui_filters(json!({})))).unwrap();
        assert_eq!(left["total"], 1);
        assert_eq!(left["rows"][0]["name"], "Nightdrive_Bass_Loop_124_Am (155 BPM, Bm, reversed)");
        assert_eq!(left["rows"][0]["bpm"], 155.0);
        assert_eq!(left["rows"][0]["key"], "Bm");

        // The saved sounds folder can be moved; new clips follow it, and the default comes back with null.
        assert_eq!(call(&w, "saved_sounds_dir", json!({})).unwrap()["isDefault"], true);
        let moved = data.path().join("moved");
        // The folder comes from a native picker the mock runtime can't show, so the move is called directly.
        let set = serde_json::to_value(commands::move_saved_root(&w.state::<AppState>(), Some(&moved)).unwrap()).unwrap();
        assert_eq!(set["isDefault"], false);
        assert_eq!(set["path"], json!(moved.to_string_lossy()));
        let mut elsewhere = midi_body();
        elsewhere["name"] = json!("Elsewhere");
        let clip = call(&w, "save_midi", elsewhere).unwrap();
        assert!(Path::new(clip.as_str().unwrap()).starts_with(moved.join("Renders")), "{clip}");
        assert_eq!(call(&w, "reset_saved_sounds_dir", json!({})).unwrap()["isDefault"], true);

        // The Record panel. Sources are only listed, never opened, and a take is stored the way the
        // capture thread stores one. Nothing here touches the real Trash.
        let sources = call(&w, "record_sources", json!({})).unwrap();
        assert!(sources["inputs"].is_array() && sources["apps"].is_array() && sources["systemSupported"].is_boolean(), "{sources}");
        let settings = call(&w, "record_settings", json!({})).unwrap();
        assert_eq!((settings["format"].clone(), settings["retention"].clone(), settings["shortcut"].clone()), (json!("24"), json!("keep"), Value::Null));
        assert!(Path::new(settings["recordings"].as_str().unwrap()).ends_with("Saga/Recordings"), "{settings}");
        let set = call(&w, "set_record_settings", json!({ "format": "float", "retention": "week" })).unwrap();
        assert_eq!((set["format"].clone(), set["retention"].clone()), (json!("float"), json!("week")));
        assert!(call(&w, "set_record_settings", json!({ "format": "mp3", "retention": null })).is_err());
        // The mock app has no global shortcut plugin: clearing is fine, setting one says it isn't available.
        assert!(call(&w, "set_record_shortcut", json!({ "shortcut": null })).is_ok());
        assert!(call(&w, "set_record_shortcut", json!({ "shortcut": "CommandOrControl+Shift+R" })).is_err());
        let options = json!({ "startOnSound": true, "stopAfter": 2, "keepGoing": false, "thresholdDb": null, "utcOffset": 120 });
        for (cmd, body) in [("set_take_options", json!({ "options": options })), ("record_take_now", json!({})), ("stop_take", json!({}))] {
            assert!(call(&w, cmd, body).is_ok(), "{cmd}");
        }
        let problem = call(&w, "arm_take", json!({ "source": { "kind": "input", "device": "No Such Interface", "channels": [2, 3] }, "options": options })).unwrap();
        assert!(problem["message"].as_str().unwrap().contains("No Such Interface"), "{problem}");
        assert!(call(&w, "open_privacy_settings", json!({ "what": "nothing" })).is_err());

        let take = takes_dir.join("Desktop audio 14.32.07.wav");
        write_wav(&take, 1.5);
        let state = w.state::<AppState>();
        let take_id = state.indexer.add_file_now(state.takes.source, "Takes", &takes_dir, &take).unwrap();
        let list = call(&w, "list_takes", json!({})).unwrap();
        assert_eq!((list["sourceId"].clone(), list["rows"][0]["id"].clone()), (json!(state.takes.source), json!(take_id)));
        assert!(list["bytes"].as_u64().unwrap() > 100_000);
        // Unsaved, a take can be played and dragged, but browsing and search don't find it.
        assert_eq!(call(&w, "query_samples", request(ui_filters(json!({ "text": "desktop" })))).unwrap()["total"], 0);
        assert_eq!(call(&w, "get_sample", json!({ "id": take_id })).unwrap()["id"], take_id);
        let saved = call(&w, "save_take", json!({ "id": take_id })).unwrap();
        assert_eq!(Path::new(saved["path"].as_str().unwrap()), data.path().join("Music/Saga/Recordings/Desktop audio 14.32.07.wav"));
        assert_eq!(call(&w, "query_samples", request(ui_filters(json!({ "text": "desktop" })))).unwrap()["total"], 1);
        assert!(call(&w, "list_sources", json!({})).unwrap().as_array().unwrap().iter().any(|s| s["name"] == "Recordings"));
        assert!(call(&w, "list_sources", json!({})).unwrap().as_array().unwrap().iter().all(|s| s["name"] != "Takes"));
        // The Slicer's pattern, rendered, waits with the unsaved takes. Saving it puts it in Variations.
        let chop = call(&w, "render_pattern", json!({ "id": left["rows"][0]["id"], "params": params, "pattern": pattern, "passes": 2, "label": label })).unwrap();
        let takes = call(&w, "list_takes", json!({})).unwrap();
        assert_eq!((takes["rows"][0]["id"].clone(), takes["rows"][0]["dir"].clone()), (chop.clone(), json!("Slicer")));
        let kept = call(&w, "save_take", json!({ "id": chop })).unwrap();
        let kept = Path::new(kept["path"].as_str().unwrap()).to_path_buf();
        assert_eq!(kept.parent(), Some(data.path().join("Music/Saga/Variations").as_path()));
        assert!(kept.file_name().unwrap().to_string_lossy().ends_with("(chopped, 174 BPM).wav"), "{kept:?}");
        // Only takes and recordings ever go to the Trash; with no unsaved takes, clearing them moves nothing.
        assert_eq!(call(&w, "trash_takes", json!({ "ids": [999_999] })), Ok(json!(0)));
        assert_eq!(call(&w, "clear_unsaved_takes", json!({})), Ok(json!(0)));

        // MIDI files: their own tab, read for tempo, key and notes, previewed with the library's
        // one-shots for drums, and dragged out as heard.
        let audio = call(&w, "query_samples", request(ui_filters(json!({})))).unwrap()["total"].clone();
        let stats = call(&w, "library_stats", json!({})).unwrap();
        let note = |note: f32, start: f64, length: f64| sequence::SeqNote { note, start, length, velocity: 0.8 };
        let chords = [57.0, 60.0, 64.0].iter().map(|&n| note(n, 0.0, 4.0)).chain([53.0, 57.0, 60.0].iter().map(|&n| note(n, 4.0, 4.0))).collect::<Vec<_>>();
        std::fs::create_dir_all(lib.path().join("MIDI")).unwrap();
        std::fs::write(lib.path().join("MIDI/Night Chords Am.mid"), midi::write_midi(&chords, 8.0, 100.0, "Night")).unwrap();
        // General MIDI drums on channel 1: the name says they're drums.
        let groove = [36.0, 42.0, 38.0, 42.0].iter().enumerate().map(|(i, &n)| note(n, i as f64, 0.25)).collect::<Vec<_>>();
        std::fs::write(lib.path().join("MIDI/Drum Groove 01.mid"), midi::write_midi(&groove, 4.0, 120.0, "")).unwrap();
        // The library folder was removed above; it comes back with the MIDI folder in it.
        call(&w, "add_sources", json!({ "paths": [lib_path] })).unwrap();
        settle();
        // The library's three audio files are back; the two MIDI files only show in their own tab.
        assert_eq!(call(&w, "query_samples", request(ui_filters(json!({})))).unwrap()["total"], audio.as_i64().unwrap() + 3, "All stays audio");
        let midi_rows = call(&w, "query_samples", json!({ "request": { "filters": ui_filters(json!({ "kind": "midi" })), "sort": "name", "desc": false, "offset": 0, "limit": 10, "seed": 1 } })).unwrap();
        assert_eq!(midi_rows["total"], 2, "{midi_rows}");
        let (groove_row, chords_row) = (midi_rows["rows"][0].clone(), midi_rows["rows"][1].clone());
        assert_eq!((chords_row["kind"].clone(), chords_row["category"].clone(), chords_row["beats"].clone(), chords_row["barBeats"].clone()), (json!("midi"), json!("Chords"), json!(8.0), json!(4.0)));
        assert_eq!((chords_row["bpm"].clone(), chords_row["bpmSource"].clone(), chords_row["key"].clone()), (json!(100.0), json!("metadata"), json!("Am")));
        assert!((chords_row["duration"].as_f64().unwrap() - 4.8).abs() < 1e-9 && chords_row["roll"].is_string() && chords_row["peaks"].is_null());
        assert_eq!(groove_row["category"], "Drums");
        assert_eq!(call(&w, "query_samples", request(ui_filters(json!({ "text": "is:midi chords" })))).unwrap()["total"], 1);
        assert_eq!(call(&w, "query_samples", request(ui_filters(json!({ "text": "cat:chords", "kind": "midi" })))).unwrap()["total"], 1);
        let facets = call(&w, "get_facets", json!({ "filters": ui_filters(json!({ "kind": "midi" })) })).unwrap();
        assert_eq!((facets["midi"].clone(), facets["total"].clone()), (json!(2), json!(2)));
        let after = call(&w, "library_stats", json!({})).unwrap();
        assert_eq!((after["total"].as_i64().unwrap(), after["midi"].clone()), (stats["total"].as_i64().unwrap() + 3, json!(2)));

        let chords_id = chords_row["id"].as_i64().unwrap();
        let clip = call(&w, "midi_clip", json!({ "id": chords_id })).unwrap();
        assert_eq!((clip["notes"].as_array().unwrap().len(), clip["beats"].clone(), clip["channels"].clone()), (6, json!(8.0), json!(1)));
        assert_eq!(clip["notes"][0]["drum"], Value::Null);
        let hits = call(&w, "midi_clip", json!({ "id": groove_row["id"] })).unwrap();
        assert_eq!(hits["notes"][0]["drum"], "kick");

        let kit = call(&w, "midi_kit", json!({})).unwrap();
        let kick = kit.as_array().unwrap().iter().find(|s| s["role"] == "kick").unwrap().clone();
        assert_eq!((kick["sample"]["name"].clone(), kick["chosen"].clone()), (json!("Kick_Dusty_03"), json!(false)));
        let kick_id = kick["sample"]["id"].clone();
        assert!(kit.as_array().unwrap().iter().find(|s| s["role"] == "snare").unwrap()["sample"].is_null(), "no snare in the library");
        let picked = call(&w, "set_midi_kit", json!({ "role": "kick", "sampleId": kick_id })).unwrap();
        assert_eq!(picked[0]["chosen"], true);
        assert_eq!(call(&w, "set_midi_kit", json!({ "role": "kick", "sampleId": null })).unwrap()[0]["chosen"], false);
        assert!(call(&w, "set_midi_voice", json!({ "preset": "pad" })).is_ok());

        // MIDI out: off until it's turned on, with a channel MIDI has and a port that's there.
        let outputs = call(&w, "midi_outputs", json!({})).unwrap();
        assert_eq!(outputs["current"], json!({ "enabled": false, "port": null, "channel": 1 }));
        assert_eq!((outputs["ownPort"].clone(), outputs["ports"].is_array()), (json!(cfg!(unix)), true));
        assert_eq!(call(&w, "test_midi_output", json!({})), Err(json!("Turn on MIDI out first")));
        assert_eq!(call(&w, "set_midi_output", json!({ "output": { "enabled": false, "port": null, "channel": 17 } })), Err(json!("MIDI channels go from 1 to 16")));
        let missing = call(&w, "set_midi_output", json!({ "output": { "enabled": true, "port": "No Such Port", "channel": 1 } })).unwrap_err();
        assert!(missing.as_str().unwrap().contains("“No Such Port”"), "{missing}");
        // Off, any port is remembered, here with the file's own channels.
        let kept = json!({ "enabled": false, "port": "No Such Port", "channel": null });
        call(&w, "set_midi_output", json!({ "output": kept.clone() })).unwrap();
        assert_eq!(call(&w, "midi_outputs", json!({})).unwrap()["current"], kept);

        // Following the DAW's tempo: off until it's turned on, and only on a port that's there.
        let inputs = call(&w, "midi_inputs", json!({})).unwrap();
        assert_eq!(inputs["current"], json!({ "follow": false, "port": null }));
        assert_eq!(inputs["status"], json!({ "state": "off", "bpm": null }), "nothing is heard while it's off");
        assert_eq!((inputs["ownPort"].clone(), inputs["ports"].is_array()), (json!(cfg!(unix)), true));
        let missing = call(&w, "set_midi_clock", json!({ "clock": { "follow": true, "port": "No Such Port" } })).unwrap_err();
        assert!(missing.as_str().unwrap().contains("“No Such Port”"), "{missing}");
        assert_eq!(call(&w, "midi_inputs", json!({})).unwrap()["current"]["follow"], false, "a refused choice isn't saved");
        // Off, any port is remembered.
        let kept = json!({ "follow": false, "port": "No Such Port" });
        call(&w, "set_midi_clock", json!({ "clock": kept.clone() })).unwrap();
        assert_eq!(call(&w, "midi_inputs", json!({})).unwrap()["current"], kept);

        // At 120 BPM (from 100) and up a whole tone, as `computeProcessing` sends it.
        let heard = json!({
            "rate": 1.2, "semitones": 2, "mode": "stretch", "formants": false, "reverse": false,
            "regionStart": null, "regionEnd": null, "fadeIn": 0, "fadeOut": 0, "gainDb": 0,
            "normalize": false, "crossfade": 0.01, "beat": 0.6
        });
        assert!(call(&w, "play", json!({ "id": chords_id, "start": null, "looping": true, "params": heard })).is_ok());
        let dragged = call(&w, "render_sample", json!({ "id": chords_id, "params": heard, "label": "120 BPM, Bm", "keep": true })).unwrap();
        let dragged = dragged.as_str().unwrap();
        assert!(dragged.ends_with("Night Chords Am (120 BPM, Bm).mid"), "{dragged}");
        let out = midi::read_file(Path::new(dragged)).unwrap();
        assert_eq!((out.tempo, out.notes[0].key, out.beats), (Some(120.0), 59, 8.0));
        // The original is only read.
        assert_eq!(midi::read_file(&lib.path().join("MIDI/Night Chords Am.mid")).unwrap().tempo, Some(100.0));

        // The same audio twice is found in the background, and listed once.
        std::fs::copy(&kick_path, lib.path().join("Drums/One Shots/Same kick.wav")).unwrap();
        let source_id = chords_row["sourceId"].as_i64().unwrap();
        call(&w, "rescan_source", json!({ "id": source_id })).unwrap();
        let start = Instant::now();
        let copies = loop {
            let copies = call(&w, "sample_copies", json!({ "id": kick_id })).unwrap();
            if copies != json!([]) {
                break copies;
            }
            assert!(start.elapsed() < Duration::from_secs(20), "the copy wasn't found");
            std::thread::sleep(Duration::from_millis(50));
        };
        assert_eq!((copies.as_array().unwrap().len(), copies[0]["copies"].clone(), copies[1]["copies"].clone()), (2, json!(1), json!(1)));
        let drums = |fold: bool| call(&w, "query_samples", request(ui_filters(json!({ "sourceId": source_id, "dir": "Drums", "foldCopies": fold })))).unwrap();
        assert_eq!((drums(true)["total"].clone(), drums(true)["folded"].clone()), (json!(1), json!(1)));
        assert_eq!((drums(false)["total"].clone(), drums(false)["folded"].clone()), (json!(2), json!(0)));
        // Both files behind the row, the one it shows first, which is what select all and collections go by.
        let shared = |fold: bool| call(&w, "shared_rows", json!({ "filters": ui_filters(json!({ "sourceId": source_id, "dir": "Drums", "foldCopies": fold })) }));
        assert_eq!(shared(true), Ok(json!([[copies[0]["id"], copies[1]["id"]]])));
        assert_eq!(shared(false), Ok(json!([])));
        assert_eq!(
            call(&w, "copies_left", json!({ "ids": [kick_id] })),
            Ok(json!({ "samples": 1, "place": { "sourceId": source_id, "dir": "Drums/One Shots" } }))
        );

        // The Duplicates view: the folder has it twice, and keeping one hides the other until Undo.
        assert_eq!(call(&w, "library_stats", json!({})).unwrap()["copies"], 1);
        let sets = call(&w, "list_copies", json!({})).unwrap();
        assert_eq!(sets.as_array().unwrap().len(), 1, "{sets}");
        let folder = &sets[0]["folders"][0];
        assert_eq!((folder["sourceId"].clone(), folder["dir"].clone(), folder["online"].clone()), (json!(source_id), json!("Drums/One Shots"), json!(true)));
        assert_eq!((folder["files"].clone(), folder["copies"].clone(), folder["inCollections"].is_i64()), (json!(2), json!(2), true));
        let (keep, gone) = (copies[0]["id"].clone(), copies[1]["id"].clone());
        assert_eq!(sets[0]["sounds"][0]["copies"], json!([{ "id": keep, "folder": 0 }, { "id": gone, "folder": 0 }]));
        // The one that goes plays the kick in MIDI previews, so the one that's kept goes on with it.
        call(&w, "set_midi_kit", json!({ "role": "kick", "sampleId": gone })).unwrap();
        let kick = || {
            let kit = call(&w, "midi_kit", json!({})).unwrap();
            (kit[0]["sample"]["id"].clone(), kit[0]["chosen"].clone())
        };
        for trash in [false, true] {
            let kept = call(&w, "keep_copies", json!({ "choices": [{ "keep": keep, "gone": [gone] }], "trash": trash })).unwrap();
            assert_eq!(kept["given"][0]["drums"], json!([{ "role": "kick", "from": gone }]));
            assert_eq!(kick(), (keep.clone(), json!(true)));
            assert_eq!((kept["gone"].clone(), kept["stayed"].clone()), (json!([gone]), json!(0)));
            assert_eq!(call(&w, "list_copies", json!({})), Ok(json!([])));
            call(&w, "undo_keep_copies", json!({ "kept": kept, "trash": trash })).unwrap();
            assert_eq!(call(&w, "list_copies", json!({})), Ok(sets.clone()));
            assert_eq!(kick(), (gone.clone(), json!(true)));
        }
    }
}
