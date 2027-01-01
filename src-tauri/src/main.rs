// samplz's graphical interface: a window showing the web page of ui/, which
// calls the Rust functions marked `#[tauri::command]` below.

// On Windows, a release build starts without opening a console window
// next to the app.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod library;
mod looping;
mod report;
mod stretch;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use rodio::Source;
use samplz::output::{self, Driver, Output};
use samplz::waveform::Peak;
use samplz::{SampleInfo, analysis, db};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use library::Library;

/// What the audio thread is asked to do.
enum AudioRequest {
    /// A sound played once or in a loop. `id` is chosen by the page and sent
    /// back when the sound ends.
    Play {
        sound: Box<dyn Source + Send>,
        id: u32,
        looping: bool,
        /// Where to start, in seconds from the beginning.
        start: f64,
        /// Where to stop, in seconds from the beginning (a region of the
        /// waveform played alone); `None`: the end of the sound.
        end: Option<f64>,
        /// Sent with the sound, so that it starts already shaped.
        shape: Playback,
        /// Whether the sound could start: the audio output may not open.
        reply: Sender<Result<(), String>>,
    },
    /// Plays through another output from now on; the sound playing stops.
    /// The reply says why the output asked for did not open, if so.
    Output(Output, Sender<Result<(), String>>),
    /// The output in a line or two, for the debug information.
    Describe(Sender<String>),
    Stop,
    /// Pauses (`true`) or resumes the sound playing, where it was.
    Pause(bool),
    /// The sound playing goes round at its end (`true`) or ends there.
    Looping(bool),
    /// 0.0 is silence, 1.0 the file's own level.
    Volume(rodio::Float),
    Shape(Playback),
}

/// How the preview is played: `speed` as a tape (2.0 an octave up and twice
/// as fast), then a tempo factor and a transposition in semitones changed
/// one without the other (see `stretch`).
#[derive(Clone, Copy)]
struct Playback {
    speed: f32,
    tempo: f32,
    semitones: f32,
}

impl Playback {
    /// Within what the page offers, whatever it sends.
    fn new(speed: f32, tempo: f32, semitones: f32) -> Self {
        Playback {
            speed: speed.clamp(0.25, 4.0),
            tempo: tempo.clamp(0.25, 4.0),
            semitones: semitones.clamp(-24.0, 24.0),
        }
    }
}

/// A time sent by the page. `Duration::from_secs_f64` panics on a time
/// before zero or past what it can hold, and the audio thread would end
/// with it: such a time is the start.
fn seconds(seconds: f64) -> Duration {
    Duration::try_from_secs_f64(seconds).unwrap_or_default()
}

/// Shared by every command through `State`: the way to talk to the audio thread.
struct Audio {
    requests: Sender<AudioRequest>,
}

/// Samples matching the search box. Each word must be found in the path or
/// in the name of a collection holding the sample, or one holding it (`kick`
/// finds `Kick_01.wav` and the samples of `kicks`); a word starting with `#`
/// names a collection the sample must be in, or in one inside it (see
/// `samplz::query`). `favorites`: only the favorites. `collection`: only the
/// samples of that collection and of those inside it (`null` from the page:
/// the whole library).
/// `folder`: only the samples in that folder and below (the left column's
/// Folders; none: wherever they are).
/// `(async)` runs the command outside the main thread: the window stays
/// responsive while the database answers.
/// The error travels to the page as text: `Box<dyn Error>` cannot be turned
/// into JSON, a `String` can.
#[tauri::command(async)]
fn search(
    query: String,
    favorites: bool,
    collection: Option<i64>,
    folder: Option<PathBuf>,
) -> Result<Vec<SampleInfo>, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    samplz::query::search_in(
        &db,
        samplz::query::Filters {
            text: &query,
            favorites_only: favorites,
            collection,
            folder: folder.as_deref(),
        },
    )
    .map_err(|e| e.to_string())
}

/// The counts of the left column for the list as `search` gives it, in the
/// Library's `view` ("all", "favorites", "unsorted", "duplicates"; see
/// `samplz::query::facets`).
#[tauri::command(async)]
fn facets(
    query: String,
    favorites: bool,
    collection: Option<i64>,
    folder: Option<PathBuf>,
    view: String,
) -> Result<samplz::query::Facets, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    let filters = samplz::query::Filters {
        text: &query,
        favorites_only: favorites,
        collection,
        folder: folder.as_deref(),
    };
    samplz::query::facets(&db, filters, &view).map_err(|e| e.to_string())
}

/// The left column's Folders: the scanned folders and those below them
/// holding samples, with their counts (see `samplz::folder_tree`).
#[tauri::command(async)]
fn folder_tree() -> Result<Vec<samplz::FolderNode>, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    samplz::folder_tree(&db).map_err(|e| e.to_string())
}

/// The samples sounding most like all of `paths` (Similar: S, Shift+S adding
/// references), with the same filters as `search`: the references first,
/// then every sample measured, nearest first. The whole library: ranking it
/// is needed anyway, and the list draws only the rows on screen (0.27 s for
/// 3359 samples in a debug build, 0.15 s for 30); the Match column shows
/// where the sounds stop being alike. `weights`: what the page's Compare by…
/// panel makes count more or less; none, every number alike.
#[tauri::command(async)]
fn similar(
    paths: Vec<PathBuf>,
    query: String,
    favorites: bool,
    collection: Option<i64>,
    folder: Option<PathBuf>,
    weights: Option<samplz::timbre::Weights>,
) -> Result<samplz::query::Similar, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    samplz::query::similar(
        &db,
        &paths,
        samplz::query::Filters {
            text: &query,
            favorites_only: favorites,
            collection,
            folder: folder.as_deref(),
        },
        usize::MAX,
        weights.unwrap_or_default(),
    )
    .map_err(|e| e.to_string())
}

/// The tempos a sample can be given by hand.
const TEMPOS: std::ops::RangeInclusive<u32> = samplz::analysis::MANUAL_TEMPOS;

/// The palette, in its order.
#[tauri::command(async)]
fn colors() -> Result<Vec<db::Color>, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    db::colors(&db).map_err(|e| e.to_string())
}

/// Adds a colour at the end of the palette and returns its `id`.
#[tauri::command(async)]
fn add_color(name: String, hex: String) -> Result<i64, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    db::add_color(&db, &name, &hex).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn update_color(id: i64, name: String, hex: String) -> Result<(), String> {
    let db = db::open().map_err(|e| e.to_string())?;
    db::update_color(&db, id, &name, &hex).map_err(|e| e.to_string())
}

/// How many collections use a colour.
#[tauri::command(async)]
fn color_usage(id: i64) -> Result<u32, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    db::color_usage(&db, id).map_err(|e| e.to_string())
}

/// Deletes a colour; its collections are left without colour.
#[tauri::command(async)]
fn delete_color(id: i64) -> Result<(), String> {
    let db = db::open().map_err(|e| e.to_string())?;
    db::delete_color(&db, id).map_err(|e| e.to_string())
}

/// Gives a collection a colour, or none (`null` from the page).
#[tauri::command(async)]
fn set_collection_color(collection: i64, color: Option<i64>) -> Result<(), String> {
    let db = db::open().map_err(|e| e.to_string())?;
    db::set_collection_color(&db, collection, color).map_err(|e| e.to_string())
}

/// The collections, sorted by name, with their number of samples (those
/// inside each counted with it) and the one each is inside.
#[tauri::command(async)]
fn collections() -> Result<Vec<db::Collection>, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    db::collections(&db).map_err(|e| e.to_string())
}

/// Creates an empty collection, inside `parent` or at the top (`null`), and
/// returns its `id`.
#[tauri::command(async)]
fn create_collection(name: String, parent: Option<i64>) -> Result<i64, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    db::create_collection(&db, &name, parent).map_err(|e| e.to_string())
}

/// Puts a collection inside another, or at the top (`null`).
#[tauri::command(async)]
fn move_collection(collection: i64, parent: Option<i64>) -> Result<(), String> {
    let db = db::open().map_err(|e| e.to_string())?;
    db::move_collection(&db, collection, parent).map_err(|e| e.to_string())
}

/// Renames a collection and returns its new name (see `db::normalize_name`).
#[tauri::command(async)]
fn rename_collection(collection: i64, name: String) -> Result<String, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    db::rename_collection(&db, collection, &name).map_err(|e| e.to_string())
}

/// Deletes a collection and those inside it, and returns how many went.
/// The samples are not touched.
#[tauri::command(async)]
fn delete_collection(collection: i64) -> Result<usize, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    db::delete_collection(&db, collection).map_err(|e| e.to_string())
}

/// What `add_to_collection` reports to the page.
#[derive(Serialize)]
struct AddedToCollection {
    /// Samples added (those already in the collection are not counted).
    added: usize,
    /// Paths left out because they are not in the library: files dropped
    /// from a file manager, folders.
    unknown: usize,
}

/// Adds samples to a collection.
#[tauri::command(async)]
fn add_to_collection(collection: i64, paths: Vec<PathBuf>) -> Result<AddedToCollection, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    let mut file_ids = Vec::new();
    for path in &paths {
        if let Some(file_id) = db::file_id(&db, path).map_err(|e| e.to_string())? {
            file_ids.push(file_id);
        }
    }
    // One write for them all: a hundred, one after the other, would each
    // have to win the lock from the scan and the waveforms' pass.
    let transaction = db::begin_write(&db).map_err(|e| e.to_string())?;
    let added =
        db::add_to_collection(&transaction, collection, &file_ids).map_err(|e| e.to_string())?;
    transaction.commit().map_err(|e| e.to_string())?;
    Ok(AddedToCollection {
        added,
        unknown: paths.len() - file_ids.len(),
    })
}

/// The `id`s of the collections that already hold all these samples.
#[tauri::command(async)]
fn collections_holding(paths: Vec<PathBuf>) -> Result<Vec<i64>, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    let file_ids = file_ids(&db, &paths)?;
    db::collections_holding(&db, &file_ids).map_err(|e| e.to_string())
}

/// Takes samples out of a collection; they stay in the library. Returns the
/// number removed.
#[tauri::command(async)]
fn remove_from_collection(collection: i64, paths: Vec<PathBuf>) -> Result<usize, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    let file_ids = file_ids(&db, &paths)?;
    db::remove_from_collection(&db, collection, &file_ids).map_err(|e| e.to_string())
}

/// Marks samples as favorites, or no longer.
#[tauri::command(async)]
fn set_favorite(paths: Vec<PathBuf>, favorite: bool) -> Result<(), String> {
    for_each_sample(&paths, |db, _, file_id| {
        db::set_favorite(db, file_id, favorite)
    })
}

/// Sets the samples' tempo by hand. `value`: a tempo, empty or `"-"` for
/// none, `"auto"` to go back to the one worked out (name, file, sound…).
/// Emptying the box means none: going back to automatic gave a detected
/// tempo, which looked like the box refusing to be emptied.
#[tauri::command(async)]
fn set_tempo(paths: Vec<PathBuf>, value: String) -> Result<(), String> {
    let bpm = tempo_value(&value)?;
    for_each_sample(&paths, |db, _, file_id| db::set_tempo(db, file_id, bpm))
}

/// The tempo `set_tempo` stores for `value`: `None` automatic, `Some(0)`
/// none.
fn tempo_value(value: &str) -> Result<Option<u32>, String> {
    let value = value.trim();
    match value {
        "auto" => Ok(None),
        "" | "-" => Ok(Some(0)),
        _ => match value.parse::<u32>() {
            Ok(bpm) if TEMPOS.contains(&bpm) => Ok(Some(bpm)),
            _ => {
                let (low, high) = (TEMPOS.start(), TEMPOS.end());
                Err(format!("“{value}” is not a tempo between {low} and {high}"))
            }
        },
    }
}

/// What `detect_tempo` did: how many samples got a tempo, and how many gave
/// none (too short, too long, unreadable).
#[derive(Serialize)]
struct Detected {
    detected: u32,
    failed: u32,
}

/// "Detect BPM": works out the samples' tempo by the method chosen
/// ("name", "file", "length" or "sound") and keeps it over any other, even
/// one typed by hand. "sound" decodes each file whole: a few tenths of a
/// second per loop.
#[tauri::command(async)]
fn detect_tempo(paths: Vec<PathBuf>, method: String) -> Result<Detected, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    let mut result = Detected {
        detected: 0,
        failed: 0,
    };
    for (path, file_id) in paths.iter().zip(file_ids(&db, &paths)?) {
        match samplz::detect_tempo(&db, file_id, path, &method) {
            Ok(Some(bpm)) => {
                db::set_detected_tempo(&db, file_id, bpm, &method).map_err(|e| e.to_string())?;
                result.detected += 1;
            }
            _ => result.failed += 1,
        }
    }
    Ok(result)
}

/// What each method of "Detect BPM" but the sound gives for a sample.
#[tauri::command(async)]
fn tempo_methods(path: PathBuf) -> Result<samplz::TempoMethods, String> {
    samplz::tempo_methods(&path).map_err(|e| e.to_string())
}

/// Sets samples as loops (`true`) or one-shots by hand; `None` goes back to
/// the value worked out.
#[tauri::command(async)]
fn set_loop(paths: Vec<PathBuf>, looped: Option<bool>) -> Result<(), String> {
    for_each_sample(&paths, |db, _, file_id| db::set_loop(db, file_id, looped))
}

/// Sets the samples' kind of sound by hand. `value`: `family` or
/// `family/subtype` of `sound_type::FAMILIES`, `"-"` for none, empty to go
/// back to the one worked out. A type equal to the one worked out is not
/// kept as set by hand, so that the sample follows a later rename.
#[tauri::command(async)]
fn set_sound_type(paths: Vec<PathBuf>, value: String) -> Result<(), String> {
    let chosen = sound_type_value(&value)?;
    for_each_sample(&paths, |db, path, file_id| {
        db::set_sound_type(db, file_id, type_kept(chosen, path))
    })
}

/// The type `set_sound_type` was asked for: `None` automatic, `Some("")`
/// none.
fn sound_type_value(value: &str) -> Result<Option<&str>, String> {
    match value.trim() {
        "" => Ok(None),
        "-" => Ok(Some("")),
        text if samplz::sound_type::parse(text).is_some() => Ok(Some(text)),
        text => Err(format!("“{text}” is not a type of sound")),
    }
}

/// What is stored for the sample at `path`: a type equal to the one worked
/// out from its path is not kept as set by hand.
fn type_kept<'a>(chosen: Option<&'a str>, path: &Path) -> Option<&'a str> {
    let worked_out = samplz::sound_type::from_path(path).unwrap_or_default();
    chosen.filter(|chosen| *chosen != worked_out)
}

/// What the left column counts (see `samplz::query::counts`).
#[tauri::command(async)]
fn library_counts() -> Result<samplz::query::Counts, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    samplz::query::counts(&db).map_err(|e| e.to_string())
}

/// The families and their subtypes, for the page's type picker.
#[tauri::command]
fn sound_types() -> &'static [samplz::sound_type::Family] {
    samplz::sound_type::FAMILIES
}

/// Sets the samples' key by hand, in any spelling ("Bbm", "a#min"). `value`:
/// empty or `"-"` for none, `"auto"` to go back to the one read in the name
/// or the file, as for the tempo.
#[tauri::command(async)]
fn set_key(paths: Vec<PathBuf>, value: String) -> Result<(), String> {
    let key = key_value(&value)?;
    for_each_sample(&paths, |db, _, file_id| {
        db::set_key(db, file_id, key.as_deref())
    })
}

/// The key `set_key` stores for `value`: `None` automatic, `Some("")` none,
/// otherwise in sharps.
fn key_value(value: &str) -> Result<Option<String>, String> {
    let value = value.trim();
    match value {
        "auto" => Ok(None),
        "" | "-" => Ok(Some(String::new())),
        _ => match analysis::normalize_key(value) {
            Some(key) => Ok(Some(key)),
            None => Err(format!("“{value}” is not a key (e.g. Am, F#, Bbm, 8A)")),
        },
    }
}

/// Renames a sample's file, in its folder, keeping its extension: `name` is
/// the new name without it. Returns the new path.
#[tauri::command(async)]
fn rename_sample(path: PathBuf, name: String) -> Result<PathBuf, String> {
    let new = renamed_path(&path, &name)?;
    if new == path {
        return Ok(path);
    }
    let db = db::open().map_err(|e| e.to_string())?;
    file_id(&db, &path)?;
    samplz::move_sample(&db, &path, &new).map_err(|e| e.to_string())?;
    Ok(new)
}

/// The path of the sample at `path` named `name`, its extension kept.
fn renamed_path(path: &Path, name: &str) -> Result<PathBuf, String> {
    let name = name.trim();
    // A name, not a path: no separator, nothing that would leave the folder.
    if name.is_empty() || name == "." || name == ".." || name.contains(['/', '\\']) {
        return Err(format!("“{name}” is not a file name"));
    }
    let mut file_name = name.to_string();
    if let Some(extension) = path.extension().and_then(|e| e.to_str()) {
        file_name = format!("{file_name}.{extension}");
    }
    Ok(path.with_file_name(file_name))
}

/// Moves samples into `folder`, which must be inside a scanned folder: moved
/// elsewhere, they would leave the library without anything to follow them.
/// Stops at the first failure (a file of that name already there); the
/// samples moved before it stay moved. Returns the new paths, in order.
#[tauri::command(async)]
fn move_samples(paths: Vec<PathBuf>, folder: PathBuf) -> Result<Vec<PathBuf>, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    let folder = dunce::canonicalize(&folder).map_err(|e| e.to_string())?;
    let scanned = db::folders(&db).map_err(|e| e.to_string())?;
    check_destination(&folder, &scanned)?;
    let mut moved = Vec::new();
    for path in &paths {
        file_id(&db, path)?;
        let name = path.file_name().ok_or("no file name")?;
        let new = folder.join(name);
        if new != *path {
            samplz::move_sample(&db, path, &new)
                .map_err(|e| format!("{e} ({} sample(s) moved before)", moved.len()))?;
        }
        moved.push(new);
    }
    Ok(moved)
}

/// Copies a collection's samples into `folder`, those of the collections
/// inside it into folders of their names: see `samplz::export_collection`.
#[tauri::command(async)]
fn export_collection(collection: i64, folder: PathBuf) -> Result<samplz::Exported, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    samplz::export_collection(&db, collection, &folder).map_err(|e| e.to_string())
}

/// Copies samples' files into `folder` (the selection
/// exported): see `samplz::export_samples`. Only samples of the library, as
/// the other commands on files: a path that is not one counts as not copied.
#[tauri::command(async)]
fn export_samples(paths: Vec<PathBuf>, folder: PathBuf) -> Result<samplz::Exported, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    let (known, unknown): (Vec<PathBuf>, Vec<PathBuf>) = paths
        .into_iter()
        .partition(|path| file_id(&db, path).is_ok());
    let mut exported = samplz::export_samples(&known, &folder).map_err(|e| e.to_string())?;
    exported.failed += unknown.len();
    if let Some(path) = unknown.first() {
        exported
            .first_failure
            .get_or_insert_with(|| format!("{}: not a sample of the library", path.display()));
    }
    Ok(exported)
}

/// Refuses a destination outside the scanned folders, or hidden below one.
fn check_destination(folder: &Path, scanned: &[PathBuf]) -> Result<(), String> {
    if !scanned.iter().any(|root| folder.starts_with(root)) {
        return Err(format!(
            "{} is not in a scanned folder: add it first (Folders…, Add a folder)",
            folder.display()
        ));
    }
    if samplz::is_hidden_below(folder, scanned) {
        return Err(format!(
            "{} is a hidden folder, whose files are not part of the library",
            folder.display()
        ));
    }
    Ok(())
}

/// Sends samples' files to the system's trash. Stops at the first failure;
/// those trashed before it stay in the trash. Returns how many were trashed.
#[tauri::command(async)]
fn trash_samples(paths: Vec<PathBuf>) -> Result<u32, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    let mut trashed = 0;
    for path in &paths {
        file_id(&db, path)?;
        samplz::trash_sample(&db, path).map_err(|e| {
            format!(
                "{}: {e} ({trashed} sample(s) trashed before)",
                path.display()
            )
        })?;
        trashed += 1;
    }
    Ok(trashed)
}

/// The formats samples can be converted to: those the ffmpeg installed can
/// write, none without it.
#[tauri::command(async)]
fn convert_formats() -> Vec<&'static str> {
    samplz::convert::formats()
}

/// Converts samples after `options` (format, depth or bit rate, mono), each
/// next to its original, which is kept. Stops at the first failure; the
/// copies made before it stay. Returns the new paths, in order.
#[tauri::command(async)]
fn convert_samples(
    paths: Vec<PathBuf>,
    options: samplz::convert::Options,
) -> Result<Vec<PathBuf>, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    let mut converted = Vec::new();
    for path in &paths {
        let copy = samplz::convert_sample(&db, path, &options).map_err(|e| {
            format!(
                "{}: {e} ({} sample(s) converted before)",
                path.display(),
                converted.len()
            )
        })?;
        converted.push(copy);
    }
    Ok(converted)
}

/// What went wrong while following the folders since the last call (a
/// folder that cannot be watched, a change on disk not applied), for the
/// page to show. Emptied by the call.
#[tauri::command]
fn library_problems(library: State<Library>) -> Vec<String> {
    library.take_problems()
}

/// The pages of the web the app links to, by name: the page may only name
/// one of them, never give an address, so that it cannot open anything else.
const WEB_PAGES: [(&str, &str); 2] = [
    ("support", "https://ko-fi.com/nicod_"),
    ("source", "https://github.com/nd-/samplz"),
];

/// Opens one of `WEB_PAGES` in the system's browser: `open` on Mac,
/// `xdg-open` on Linux, the Explorer on Windows, which hands an address to
/// the browser chosen.
#[tauri::command(async)]
fn open_web_page(page: String) -> Result<(), String> {
    let (_, address) = WEB_PAGES
        .iter()
        .find(|(name, _)| *name == page)
        .ok_or(format!("no page named {page}"))?;
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(windows)]
    let program = "explorer";
    #[cfg(all(unix, not(target_os = "macos")))]
    let program = "xdg-open";
    std::process::Command::new(program)
        .arg(address)
        .spawn()
        .map_err(|e| format!("the browser could not be opened: {e}"))?;
    Ok(())
}

/// Shows samples' files in the system's file manager, selected: the Finder
/// on Mac (`open -R`); on Linux the file manager answering the freedesktop
/// `FileManager1` D-Bus interface (Nautilus, Dolphin, Nemo…), through
/// `gdbus`, which comes with GLib, already needed by Tauri; failing that,
/// the folder of the first file is opened. On Windows, the Explorer with the
/// first file selected: `explorer /select` takes a single file.
#[tauri::command(async)]
fn reveal(paths: Vec<PathBuf>) -> Result<(), String> {
    let first = paths.first().ok_or("no file to show")?;
    if let Some(missing) = paths.iter().find(|path| !path.exists()) {
        return Err(format!("{} is not on disk", missing.display()));
    }
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("open")
            .arg("-R")
            .args(&paths)
            .status()
            .map_err(|e| e.to_string())?;
        if !status.success() {
            return Err(format!("the Finder could not show {}", first.display()));
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // The Explorer wants `/select,"C:\a b.wav"`, quotes round the path
        // only: Rust's own quoting would wrap the whole argument. Its exit
        // code is 1 even when it worked: only a failure to start counts.
        std::process::Command::new("explorer")
            .raw_arg(format!("/select,\"{}\"", first.display()))
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let uris: Vec<String> = paths
            .iter()
            .map(|path| format!("'{}'", file_uri(path)))
            .collect();
        let shown = std::process::Command::new("gdbus")
            .args([
                "call",
                "--session",
                "--dest",
                "org.freedesktop.FileManager1",
                "--object-path",
                "/org/freedesktop/FileManager1",
                "--method",
                "org.freedesktop.FileManager1.ShowItems",
                &format!("[{}]", uris.join(", ")),
                "",
            ])
            .output()
            .is_ok_and(|output| output.status.success());
        if !shown {
            let folder = first.parent().unwrap_or(first);
            let status = std::process::Command::new("xdg-open")
                .arg(folder)
                .status()
                .map_err(|e| e.to_string())?;
            if !status.success() {
                return Err(format!("no file manager could show {}", folder.display()));
            }
        }
    }
    Ok(())
}

/// Shows the database in the system's file manager, selected in its folder.
#[tauri::command(async)]
fn reveal_database() -> Result<(), String> {
    let path = db::db_path().map_err(|e| e.to_string())?;
    // `SAMPLZ_DB` may be relative, which a `file://` URI cannot be.
    reveal(vec![std::path::absolute(path).map_err(|e| e.to_string())?])
}

/// What a bug report needs (see `report`).
#[tauri::command(async)]
fn debug_report(audio: State<Audio>) -> Result<String, String> {
    let (reply, answer) = mpsc::channel();
    send(&audio, AudioRequest::Describe(reply))?;
    let audio = answer
        .recv()
        .map_err(|_| "the audio thread has stopped".to_string())?;
    Ok(report::report(&audio))
}

/// `file:///home/me/kick%20%231.wav`: every byte but letters, digits, `-._~`
/// and `/` percent-encoded, so that a space, a `#` or a quote in a name
/// cannot break the URI nor the D-Bus argument holding it.
#[cfg(all(unix, not(target_os = "macos")))]
fn file_uri(path: &Path) -> String {
    use std::os::unix::ffi::OsStrExt;
    let mut uri = String::from("file://");
    for &byte in path.as_os_str().as_bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~/".contains(&byte) {
            uri.push(byte as char);
        } else {
            uri.push_str(&format!("%{byte:02X}"));
        }
    }
    uri
}

/// What the Info panel shows of a file besides what the list knows: its
/// size, its modification date and its own metadata (`samplz::info`).
#[derive(Serialize)]
struct FileInfo {
    size: u64,
    /// Seconds since 1970, `None` when the system does not say.
    modified: Option<u64>,
    tags: Vec<(String, String)>,
}

#[tauri::command(async)]
fn file_info(path: PathBuf) -> Result<FileInfo, String> {
    let metadata = std::fs::metadata(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|since| since.as_secs());
    Ok(FileInfo {
        size: metadata.len(),
        modified,
        tags: samplz::info::file_tags(&path),
    })
}

/// The `playback-position` event: where the sound `id` is, in seconds of the
/// file whatever the speed (a loop back to zero at each round).
#[derive(Serialize, Clone)]
struct Position {
    id: u32,
    seconds: f64,
}

/// The scanned folders, in alphabetical order.
#[tauri::command(async)]
fn folders() -> Result<Vec<samplz::Folder>, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    samplz::folders(&db).map_err(|e| e.to_string())
}

/// Removes a folder from the library, like `samplz remove-folder`: no longer
/// followed, its samples hidden but kept in their collections. Returns the number
/// of samples hidden.
#[tauri::command(async)]
fn remove_folder(folder: PathBuf, library: State<Library>) -> Result<usize, String> {
    let mut db = db::open().map_err(|e| e.to_string())?;
    let hidden = samplz::remove_folder(&mut db, &folder).map_err(|e| e.to_string())?;
    if let Err(error) = library.update_watched() {
        eprintln!("Watched folders not updated: {error}");
    }
    // The pass running lists again what is left: no longer this folder's
    // samples, which it would otherwise go on measuring and counting.
    library.update_waveforms();
    Ok(hidden)
}

/// The scanned folders not found that seem renamed, to offer following them
/// there (see `samplz::renamed_folders`).
#[tauri::command(async)]
fn renamed_folders() -> Result<Vec<samplz::Renamed>, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    samplz::renamed_folders(&db).map_err(|e| e.to_string())
}

/// Tells the library where a scanned folder not found now is (see
/// `samplz::locate_folder`), then follows it there and catches up with what
/// changed in it meanwhile.
#[tauri::command(async)]
fn locate_folder(
    folder: PathBuf,
    to: PathBuf,
    library: State<Library>,
) -> Result<samplz::Located, String> {
    let mut db = db::open().map_err(|e| e.to_string())?;
    let located = samplz::locate_folder(&mut db, &folder, &to).map_err(|e| e.to_string())?;
    // Located from here on: what fails below is told, not taken for a refusal.
    if let Err(error) = library.update_watched() {
        eprintln!("Watched folders not updated: {error}");
    }
    if let Err(error) = samplz::watch::catch_up(&mut db, &located.folder, &mut |_| {}) {
        library.problem(format!(
            "{}: what changed in it was not applied ({error})",
            located.folder.display()
        ));
    }
    library.update_waveforms();
    Ok(located)
}

/// Switches a scanned folder on or off (its box in the Folders window): off,
/// it is still followed, its samples left out of every list. On again, the
/// samples not measured meanwhile are.
#[tauri::command(async)]
fn set_folder_enabled(
    folder: PathBuf,
    enabled: bool,
    library: State<Library>,
) -> Result<(), String> {
    let db = db::open().map_err(|e| e.to_string())?;
    db::set_folder_enabled(&db, &folder, enabled).map_err(|e| e.to_string())?;
    // On: its samples not measured meanwhile are. Off: the pass running
    // leaves them out of what is left, and of its total.
    library.update_waveforms();
    Ok(())
}

/// The `scan-progress` event: audio files gone through, out of `total`.
#[derive(Serialize, Clone)]
struct ScanProgress {
    done: usize,
    total: usize,
}

/// What `add_folder` reports to the page.
#[derive(Serialize)]
struct Added {
    samples: usize,
    unreadable: usize,
}

/// The folders where sample apps and DAWs keep their sounds, found on this
/// computer and not followed yet, to offer adding them (see
/// `samplz::sample_folders`).
#[tauri::command(async)]
fn sample_folders() -> Result<Vec<samplz::SampleFolder>, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    let scanned = db::folders(&db).map_err(|e| e.to_string())?;
    Ok(samplz::sample_folders()
        .into_iter()
        .filter(|found| !scanned.iter().any(|folder| found.path.starts_with(folder)))
        .collect())
}

/// The folders among paths dropped on the window: folders from a file
/// manager are added to the library, files (rows of the list dragged back
/// onto it among them) are not.
#[tauri::command]
fn folders_among(paths: Vec<PathBuf>) -> Vec<PathBuf> {
    paths.into_iter().filter(|path| path.is_dir()).collect()
}

/// Adds a folder of samples, like `samplz scan`, and follows it from then
/// on. A big folder takes a while: `(async)` keeps the window responsive
/// meanwhile, and the page receives `scan-progress` events with the number of
/// audio files gone through so far.
#[tauri::command(async)]
fn add_folder(folder: PathBuf, library: State<Library>, app: AppHandle) -> Result<Added, String> {
    let mut db = db::open().map_err(|e| e.to_string())?;
    // Watched before it is scanned, like at startup: a file added or renamed
    // in a part the scan has already gone through is seen by the watcher. The
    // folder must be in the database for `update_watched` to watch it.
    let canonical = dunce::canonicalize(&folder).map_err(|e| e.to_string())?;
    if !canonical.is_dir() {
        return Err(format!("\"{}\" is not a folder", folder.display()));
    }
    db::add_folder(&db, &canonical).map_err(|e| e.to_string())?;
    // A folder that cannot be watched is kept as a problem for the page by
    // `update_watched`; the samples are saved all the same.
    if let Err(error) = library.update_watched() {
        eprintln!("{}: not watched: {error}", canonical.display());
    }
    // At most one event every 100 ms: one per file would flood the page.
    let mut last_report = Instant::now();
    let mut progress = |done: usize, total: usize| {
        if last_report.elapsed() >= Duration::from_millis(100) {
            last_report = Instant::now();
            // Fails only if the window is already closed: nothing to tell.
            let _ = app.emit("scan-progress", ScanProgress { done, total });
        }
    };
    let scan = samplz::scan(&mut db, &canonical, &mut progress).map_err(|e| e.to_string())?;
    library.update_waveforms();
    Ok(Added {
        samples: scan.samples.len(),
        unreadable: scan.unreadable,
    })
}

/// The `waveform-progress` event: how far the decoding of the sample at
/// `path` is, from 0 to 1, `None` when its length is not known beforehand.
#[derive(Serialize, Clone)]
struct WaveformProgress<'a> {
    path: &'a Path,
    fraction: Option<f64>,
}

/// The waveform of a sample of the database, its finer peaks for a long
/// sound (see `samplz::detailed_peaks`), computed and cached first if needed
/// (a long file can take a moment: once it has lasted 200 ms, how far it is
/// goes to the page every 100 ms, `waveform-progress`). Each peak reaches the
/// page as a `[low, high]` pair.
#[tauri::command(async)]
fn waveform(app: AppHandle, path: PathBuf) -> Result<Vec<Peak>, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    let file_id = file_id(&db, &path)?;
    let started = Instant::now();
    let mut told: Option<Instant> = None;
    let mut progress = |fraction: Option<f64>| {
        if started.elapsed() < Duration::from_millis(200)
            || told.is_some_and(|at| at.elapsed() < Duration::from_millis(100))
        {
            return;
        }
        told = Some(Instant::now());
        let _ = app.emit(
            "waveform-progress",
            WaveformProgress {
                path: &path,
                fraction,
            },
        );
    };
    samplz::detailed_peaks(&db, file_id, &path, &mut progress).map_err(|e| e.to_string())
}

/// The small waveforms of the list's rows: for each path, in order, its
/// cached peaks brought down to `bars` values from 0 to 1 (see
/// `waveform::bars`), empty when the sample was never measured or is not in
/// the library. Nothing is decoded: the background pass measures them.
#[tauri::command(async)]
fn mini_waveforms(paths: Vec<PathBuf>, bars: usize) -> Result<Vec<Vec<f32>>, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    let bars = bars.min(256);
    Ok(paths
        .iter()
        .map(|path| {
            db::file_id(&db, path)
                .ok()
                .flatten()
                .and_then(|id| db::cached_peaks(&db, id).ok().flatten())
                .map(|peaks| samplz::waveform::bars(&peaks, bars))
                .unwrap_or_default()
        })
        .collect())
}

/// Where the attacks of a sample of the database are, in seconds from its
/// start (see `samplz::attacks`): they cut its waveform into regions.
#[tauri::command(async)]
fn attacks(path: PathBuf) -> Result<Vec<f32>, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    let file_id = file_id(&db, &path)?;
    samplz::attacks(&db, file_id, &path).map_err(|e| e.to_string())
}

/// The part of a sample of the database from `start` to `end` seconds, cut
/// into a file of its own, whose path is returned: the regions of the
/// waveform dragged out of the app (see `samplz::region_file`).
#[tauri::command(async)]
fn region_file(path: PathBuf, start: f64, end: f64) -> Result<PathBuf, String> {
    let db = db::open().map_err(|e| e.to_string())?;
    file_id(&db, &path)?;
    samplz::region_file(&path, start, end).map_err(|e| e.to_string())
}

/// Puts samples in the collections named as typed in the inspector's box
/// (see `db::collection_by_name`: one named so is made), all of them or
/// none. Returns the `id`s of those collections.
#[tauri::command(async)]
fn add_to_named(paths: Vec<PathBuf>, names: Vec<String>) -> Result<Vec<i64>, String> {
    let mut found = Vec::new();
    let mut resolved = false;
    for_each_sample(&paths, |db, _, file_id| {
        // Inside the transaction, so that a collection made is undone too
        // when a sample fails.
        if !resolved {
            for name in &names {
                found.push(db::collection_by_name(db, name)?);
            }
            resolved = true;
        }
        for &collection in &found {
            db::add_to_collection(db, collection, &[file_id])?;
        }
        Ok(())
    })?;
    Ok(found)
}

/// Applies `change` to each sample of `paths`, all of them or none, in a
/// single write to disk.
fn for_each_sample(
    paths: &[PathBuf],
    mut change: impl FnMut(&rusqlite::Connection, &Path, i64) -> Result<(), Box<dyn std::error::Error>>,
) -> Result<(), String> {
    let db = db::open().map_err(|e| e.to_string())?;
    let transaction = db::begin_write(&db).map_err(|e| e.to_string())?;
    for (path, file_id) in paths.iter().zip(file_ids(&transaction, paths)?) {
        change(&transaction, path, file_id).map_err(|e| e.to_string())?;
    }
    transaction.commit().map_err(|e| e.to_string())
}

/// The `id`s of samples of the database.
fn file_ids(db: &rusqlite::Connection, paths: &[PathBuf]) -> Result<Vec<i64>, String> {
    paths.iter().map(|path| file_id(db, path)).collect()
}

/// The `id` of a sample of the database.
fn file_id(db: &rusqlite::Connection, path: &Path) -> Result<i64, String> {
    db::require_file_id(db, path).map_err(|e| e.to_string())
}

/// Starts playing a file from `start` seconds, to `end` seconds if given (a
/// region of the waveform), once or in a loop, cutting the one that was
/// playing. When a sound played once reaches its end, the page
/// receives a `playback-ended` event carrying `id`; a loop never ends by
/// itself.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
fn play(
    path: PathBuf,
    id: u32,
    looping: bool,
    start: f64,
    end: Option<f64>,
    speed: f32,
    tempo: f32,
    semitones: f32,
    audio: State<Audio>,
) -> Result<(), String> {
    // The file is opened here rather than in the audio thread, so that an
    // unreadable file is reported to the page.
    let error = |e: &dyn std::fmt::Display| format!("{}: {e}", path.display());
    let decoder = samplz::decoder(&path).map_err(|e| error(&e))?;
    let shape = Playback::new(speed, tempo, semitones);
    let (reply, answer) = mpsc::channel();
    send(
        &audio,
        AudioRequest::Play {
            sound: Box::new(decoder),
            id,
            looping,
            start,
            end,
            shape,
            reply,
        },
    )?;
    answered(answer)
}

/// The audio drivers Settings offers; none where there is a single one.
#[tauri::command]
fn audio_drivers() -> Vec<output::Choice> {
    output::drivers()
}

/// The devices connected now that `driver` plays through; none where it
/// leaves no choice.
#[tauri::command(async)]
fn audio_devices(driver: String) -> Result<Vec<output::Choice>, String> {
    Driver::from_id(&driver)
        .devices()
        .map_err(|e| e.to_string())
}

/// Plays through the output chosen in Settings from now on: a driver of
/// `audio_drivers` and a device of `audio_devices`, the system's default one
/// without. An error tells it did not open: the default one is used instead,
/// until the device chosen is connected.
#[tauri::command(async)]
fn set_audio_output(
    driver: String,
    device: Option<String>,
    audio: State<Audio>,
) -> Result<(), String> {
    let output = Output {
        driver: Driver::from_id(&driver),
        device,
    };
    let (reply, answer) = mpsc::channel();
    send(&audio, AudioRequest::Output(output, reply))?;
    answered(answer)
}

/// Waits for the audio thread's reply to a request.
fn answered(answer: Receiver<Result<(), String>>) -> Result<(), String> {
    answer
        .recv()
        .unwrap_or_else(|_| Err("the audio thread has stopped".to_string()))
}

#[tauri::command]
fn stop(audio: State<Audio>) -> Result<(), String> {
    send(&audio, AudioRequest::Stop)
}

#[tauri::command]
fn pause(paused: bool, audio: State<Audio>) -> Result<(), String> {
    send(&audio, AudioRequest::Pause(paused))
}

/// "Play loop" switched: the sound playing goes on where it is, then goes
/// round at its end or ends there.
#[tauri::command]
fn set_looping(looping: bool, audio: State<Audio>) -> Result<(), String> {
    send(&audio, AudioRequest::Looping(looping))
}

/// Sets the preview volume, from 0.0 (silence) to 1.0 (the file's own level),
/// for the sound playing and the next ones.
#[tauri::command]
fn set_volume(volume: rodio::Float, audio: State<Audio>) -> Result<(), String> {
    send(&audio, AudioRequest::Volume(volume.clamp(0.0, 1.0)))
}

/// Sets how the preview is played, for the sound playing and the next ones:
/// `speed` changes pitch and tempo together, as a tape; `tempo` (a factor)
/// and `semitones` change one without the other.
#[tauri::command]
fn set_playback(speed: f32, tempo: f32, semitones: f32, audio: State<Audio>) -> Result<(), String> {
    send(
        &audio,
        AudioRequest::Shape(Playback::new(speed, tempo, semitones)),
    )
}

fn send(audio: &Audio, request: AudioRequest) -> Result<(), String> {
    audio
        .requests
        .send(request)
        .map_err(|_| "the audio thread has stopped".to_string())
}

/// Runs for the whole session: keeps the audio output open and plays what it
/// is asked to. Opening the output once avoids the problems met with `samplz
/// play`, which opens and closes it every time: an output suspended by the
/// system swallows the start of the sound, and closing it too early cuts
/// a short sample. The page names the output at launch, which opens it; one
/// lost since (sound server restarted) is opened again by the next sound. While
/// the device chosen is not connected, the system's default one plays.
fn audio_thread(requests: Receiver<AudioRequest>, app: AppHandle) {
    let mut output = Output::default();
    // Whether the device chosen was there when last looked for, and when.
    let mut connected = true;
    // Why the output chosen did not open, the last time it was asked for.
    let mut refusal: Option<String> = None;
    let mut looked_for = Instant::now();
    let mut lost = Arc::new(AtomicBool::new(false));
    let mut sink: Option<rodio::MixerDeviceSink> = None;
    // A new `Player` per sound: replacing the old one drops it, and a
    // dropped `Player` stops its sound at once.
    let mut current: Option<rodio::Player> = None;
    // The id of the sound playing, until its end has been reported.
    let mut playing_id: Option<u32> = None;
    let mut volume = 1.0;
    let shape = stretch::Shape::new();
    // Where the sound playing is in its file. `Player::get_pos` counts the
    // time played, which no longer matches the file once the speed changes
    // during the sound: the position is tracked under the speed instead.
    let mut position = Arc::new(Mutex::new(Duration::ZERO));
    // Read by the sound playing at its end: round again, or end.
    let mut looping = Arc::new(AtomicBool::new(false));
    loop {
        // Waits for a request, but no more than 100 ms, to report the
        // position of the sound playing and notice its end.
        let request = requests.recv_timeout(Duration::from_millis(100));
        // Before the request: a sound asked for now needs an output opened again.
        if lost.swap(false, Ordering::Relaxed) {
            sink = None;
            current = None;
            if let Some(id) = playing_id.take() {
                let _ = app.emit("playback-ended", id);
            }
        }
        // The device chosen gone or back: the next sound opens the output
        // again. Looked for, as PulseAudio moves the sound to another device
        // without a word. Only in silence, opening it cuts the sound playing.
        if output.device.is_some()
            && playing_id.is_none()
            && matches!(request, Err(RecvTimeoutError::Timeout))
            && looked_for.elapsed() > Duration::from_secs(3)
        {
            if output.is_connected() != connected {
                connected = !connected;
                sink = None;
            }
            looked_for = Instant::now();
        }
        match request {
            Ok(AudioRequest::Play {
                sound,
                id,
                looping: loops,
                start,
                end,
                shape: playback,
                reply,
            }) => {
                if sink.is_none() {
                    let opened;
                    (opened, lost) = open_output(&output);
                    match opened {
                        Ok((opened, refused)) => {
                            sink = Some(opened);
                            connected = refused.is_none() || output.is_connected();
                            refusal.clone_from(&refused);
                            // Not an error of this sound's: it plays.
                            if let Some(refused) = refused {
                                let _ = app.emit("audio-output-replaced", refused);
                            }
                        }
                        Err(error) => {
                            refusal = Some(error.clone());
                            let _ = reply.send(Err(error));
                            continue;
                        }
                    }
                }
                let Some(sink) = &sink else { continue };
                let _ = reply.send(Ok(()));
                shape.set(playback.tempo, playback.semitones);
                let player = rodio::Player::connect_new(sink.mixer());
                player.set_volume(volume);
                player.set_speed(playback.speed);
                position = Arc::new(Mutex::new(Duration::ZERO));
                let shared = Arc::clone(&position);
                looping = Arc::new(AtomicBool::new(loops));
                // The position inside the loop: seeking back to the start
                // at each round brings it back to zero.
                // A region: the sound ends where the region does, cut in
                // the sound itself, to the sample, rather than by stopping
                // the player when its position is read past it.
                let length = end.map(|end| seconds(end - start));
                let limited = looping::Limited::new(sound.track_position(), length);
                // Several regions go round from the first one's start.
                let from = seconds(if end.is_some() { start } else { 0.0 });
                let tracked = looping::Looping::new(limited, Arc::clone(&looping))
                    .starting_at(from)
                    .periodic_access(Duration::from_millis(20), move |source| {
                        *shared.lock().unwrap() = source.inner().inner().get_pos()
                    });
                player.append(stretch::Stretched::new(
                    Box::new(tracked),
                    Arc::clone(&shape),
                ));
                if start > 0.0 {
                    // The player's seek is in time played: at twice the
                    // speed, a second played is two of the file. A format
                    // that cannot seek just plays from the start.
                    let _ = player.try_seek(seconds(start / f64::from(playback.speed)));
                }
                current = Some(player);
                playing_id = Some(id);
            }
            Ok(AudioRequest::Output(chosen, reply)) => {
                output = chosen;
                current = None;
                if let Some(id) = playing_id.take() {
                    let _ = app.emit("playback-ended", id);
                }
                // Closed first: an output can be refused while another
                // holds the card.
                drop(sink.take());
                let opened;
                (opened, lost) = open_output(&output);
                let _ = reply.send(match opened {
                    Ok((opened, refused)) => {
                        sink = Some(opened);
                        connected = refused.is_none() || output.is_connected();
                        refusal.clone_from(&refused);
                        refused.map_or(Ok(()), Err)
                    }
                    Err(error) => {
                        refusal = Some(error.clone());
                        Err(error)
                    }
                });
            }
            Ok(AudioRequest::Describe(reply)) => {
                let _ = reply.send(describe(&output, sink.as_ref(), refusal.as_deref()));
            }
            Ok(AudioRequest::Stop) => {
                current = None;
                playing_id = None;
            }
            Ok(AudioRequest::Pause(paused)) => {
                if let Some(player) = &current {
                    if paused {
                        player.pause();
                    } else {
                        player.play();
                    }
                }
            }
            Ok(AudioRequest::Looping(loops)) => looping.store(loops, Ordering::Relaxed),
            Ok(AudioRequest::Volume(new_volume)) => {
                volume = new_volume;
                if let Some(player) = &current {
                    player.set_volume(volume);
                }
            }
            Ok(AudioRequest::Shape(playback)) => {
                shape.set(playback.tempo, playback.semitones);
                if let Some(player) = &current {
                    player.set_speed(playback.speed);
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            // The app is closing.
            Err(RecvTimeoutError::Disconnected) => break,
        }
        let (Some(player), Some(id)) = (&current, playing_id) else {
            continue;
        };
        // Emitting fails only if the window is already closed: nothing to
        // tell then.
        if player.empty() {
            // The finished `Player` is kept rather than dropped: its last
            // samples may still be on their way to the sound card.
            playing_id = None;
            let _ = app.emit("playback-ended", id);
        } else {
            let seconds = position.lock().unwrap().as_secs_f64();
            let _ = app.emit("playback-position", Position { id, seconds });
        }
    }
}

/// The output for the debug information: a device is not named, its name may
/// hold its owner's.
fn describe(
    output: &Output,
    sink: Option<&rodio::MixerDeviceSink>,
    refusal: Option<&str>,
) -> String {
    let device = match output.device {
        Some(_) => "a device chosen",
        None => "the system's default output",
    };
    let opened = sink.map_or("not open".to_string(), |sink| {
        format!("{:?}", sink.config())
    });
    let refusal = refusal.map_or(String::new(), |refusal| format!("\nAudio error: {refusal}"));
    format!("{:?} driver, {device}, {opened}{refusal}", output.driver)
}

/// An output opened, and why the one asked for was not, if the system's
/// default one had to take its place.
type Opened = (rodio::MixerDeviceSink, Option<String>);

/// Opens `output`, or the system's default one if it does not open. The flag
/// tells when what was opened is lost: one for each, an output closed on
/// purpose may still report its end.
fn open_output(output: &Output) -> (Result<Opened, String>, Arc<AtomicBool>) {
    let lost = Arc::new(AtomicBool::new(false));
    let opened = match output.open(&lost) {
        Ok(sink) => Ok((sink, None)),
        Err(error) if *output != Output::default() => Output::default()
            .open(&lost)
            .map(|sink| {
                let refused = format!("{error}. The system's default output plays instead.");
                (sink, Some(refused))
            })
            .map_err(|_| error.to_string()),
        Err(error) => Err(error.to_string()),
    };
    (opened, lost)
}

// Half a second after the last resize or move, not at every step of a drag.
fn save_window_state_when_still(changes: Receiver<()>, app: AppHandle) {
    use tauri_plugin_window_state::{AppHandleExt, StateFlags};
    while changes.recv().is_ok() {
        while changes.recv_timeout(Duration::from_millis(500)).is_ok() {}
        let _ = app.save_window_state(StateFlags::all());
    }
}

fn main() {
    // GTK 3 under Wayland answers only the first request for the dragged
    // file's path: the drop reaches the receiver empty. Through XWayland the
    // drag goes through X11, which works, and is what most Linux DAWs use.
    // A `GDK_BACKEND` set by the user still wins. Without XWayland (no
    // `DISPLAY`), X11 would open no window at all: Wayland then, without
    // dragging out.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WAYLAND_DISPLAY").is_some()
        && std::env::var_os("DISPLAY").is_some()
        && std::env::var_os("GDK_BACKEND").is_none()
    {
        // SAFETY: no other thread is running yet to read the environment.
        unsafe { std::env::set_var("GDK_BACKEND", "x11") };
    }
    // WebKitGTK's DMA-BUF renderer draws a blank window with NVIDIA's own
    // driver (the file below is its; nouveau has none). The user's setting
    // still wins.
    #[cfg(target_os = "linux")]
    if std::path::Path::new("/proc/driver/nvidia/version").exists()
        && std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none()
    {
        // SAFETY: as above.
        unsafe { std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1") };
    }

    let (requests, receiver) = mpsc::channel();
    let (window_changed, window_changes) = mpsc::channel();

    tauri::Builder::default()
        .plugin(tauri_plugin_drag::init())
        .plugin(tauri_plugin_dialog::init())
        // Saves the window's size, position and maximised state when the
        // app closes, and restores them before the window shows. Saved too
        // after each resize or move (`save_window_state_when_still`): an app
        // stopped by Ctrl+C in a terminal or a crash never closes.
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .on_window_event(move |_, event| {
            if matches!(
                event,
                tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Moved(_)
            ) {
                let _ = window_changed.send(());
            }
        })
        // A newer version, found in the latest GitHub release's latest.json,
        // downloaded, checked against the public key of tauri.conf.json and
        // installed when the user asks (see ui/updates.js); then the app
        // starts again.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // The audio thread starts once the app exists, to get the handle it
        // sends events to the page with. `move` gives it ownership of
        // `receiver`.
        .setup(move |app| {
            let handle = app.handle().clone();
            samplz::clear_region_files();
            thread::spawn(move || audio_thread(receiver, handle));
            let handle = app.handle().clone();
            thread::spawn(move || save_window_state_when_still(window_changes, handle));
            library::start(app.handle().clone());
            Ok(())
        })
        // Stored by Tauri and handed to every command that asks for
        // `State<Audio>` or `State<Library>`.
        .manage(Audio { requests })
        .manage(Library::new())
        .invoke_handler(tauri::generate_handler![
            search,
            folder_tree,
            similar,
            folders_among,
            waveform,
            attacks,
            mini_waveforms,
            region_file,
            set_favorite,
            set_tempo,
            set_key,
            set_loop,
            set_looping,
            detect_tempo,
            sample_folders,
            tempo_methods,
            set_sound_type,
            sound_types,
            library_counts,
            facets,
            rename_sample,
            move_samples,
            export_samples,
            trash_samples,
            convert_formats,
            library_problems,
            reveal,
            reveal_database,
            debug_report,
            open_web_page,
            file_info,
            convert_samples,
            colors,
            add_color,
            update_color,
            color_usage,
            delete_color,
            set_collection_color,
            collections,
            create_collection,
            move_collection,
            add_to_named,
            export_collection,
            rename_collection,
            delete_collection,
            add_to_collection,
            collections_holding,
            remove_from_collection,
            play,
            stop,
            pause,
            set_volume,
            set_playback,
            audio_drivers,
            audio_devices,
            set_audio_output,
            add_folder,
            folders,
            remove_folder,
            locate_folder,
            renamed_folders,
            set_folder_enabled
        ])
        .build(tauri::generate_context!())
        .expect("could not start the interface")
        .run(|_, event| {
            if let tauri::RunEvent::Exit = event {
                library::stop();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_folders_dropped_are_kept() {
        let dir = std::env::temp_dir().join(format!("samplz-drop-{}", std::process::id()));
        let (folder, file) = (dir.join("Drums"), dir.join("kick.wav"));
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(&file, b"").unwrap();
        let gone = dir.join("gone");
        let kept = folders_among(vec![file, folder.clone(), gone]);
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(kept, [folder]);
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    #[test]
    fn file_uris() {
        assert_eq!(
            file_uri(Path::new("/home/me/Été kick #1 'x'.wav")),
            "file:///home/me/%C3%89t%C3%A9%20kick%20%231%20%27x%27.wav"
        );
    }

    #[test]
    fn tempos_typed_by_hand() {
        assert_eq!(tempo_value(" 120 "), Ok(Some(120)));
        assert_eq!(tempo_value("20"), Ok(Some(20)));
        assert_eq!(tempo_value("400"), Ok(Some(400)));
        // Empty or "-": none, to silence a wrong guess; "auto": worked out.
        assert_eq!(tempo_value(""), Ok(Some(0)));
        assert_eq!(tempo_value("-"), Ok(Some(0)));
        assert_eq!(tempo_value("auto"), Ok(None));
        for refused in [
            "19", "401", "0", "12.5", "fast", "-120", "1e2", "0x7F", "120.0",
        ] {
            assert!(tempo_value(refused).is_err(), "{refused}");
        }
    }

    #[test]
    fn keys_typed_by_hand() {
        assert_eq!(key_value("Bbm"), Ok(Some("A#m".to_string())));
        assert_eq!(key_value(" f# "), Ok(Some("F#".to_string())));
        assert_eq!(key_value(""), Ok(Some(String::new())));
        assert_eq!(key_value("-"), Ok(Some(String::new())));
        assert_eq!(key_value("auto"), Ok(None));
        assert!(key_value("H").is_err());
        assert!(key_value("Am7 loop").is_err());
    }

    #[test]
    fn types_chosen_by_hand() {
        assert_eq!(sound_type_value("drums/kick"), Ok(Some("drums/kick")));
        assert_eq!(sound_type_value("bass"), Ok(Some("bass")));
        assert_eq!(sound_type_value("-"), Ok(Some("")));
        assert_eq!(sound_type_value(" "), Ok(None));
        assert!(sound_type_value("drums/flute-of-nothing").is_err());
        assert!(sound_type_value("nothing").is_err());
    }

    #[test]
    fn a_type_equal_to_the_one_worked_out_is_not_kept() {
        let kick = Path::new("/lib/Drums/Kick_01.wav");
        assert_eq!(type_kept(Some("drums/kick"), kick), None);
        assert_eq!(type_kept(Some("drums/snare"), kick), Some("drums/snare"));
        // "None" chosen differs from any type worked out: kept.
        assert_eq!(type_kept(Some(""), kick), Some(""));
        assert_eq!(type_kept(None, kick), None);
    }

    #[test]
    fn renaming_keeps_the_folder_and_extension() {
        let path = Path::new("/lib/drums/Kick 01.WAV");
        assert_eq!(
            renamed_path(path, " Kick dry "),
            Ok(PathBuf::from("/lib/drums/Kick dry.WAV"))
        );
        // A dot inside the name stays: only the old extension is added.
        assert_eq!(
            renamed_path(path, "kick.v2"),
            Ok(PathBuf::from("/lib/drums/kick.v2.WAV"))
        );
        assert_eq!(
            renamed_path(Path::new("/lib/README"), "notes"),
            Ok(PathBuf::from("/lib/notes"))
        );
    }

    #[test]
    fn a_new_name_never_leaves_the_folder() {
        let path = Path::new("/lib/drums/kick.wav");
        for refused in [
            "",
            "  ",
            ".",
            "..",
            "../kick",
            "sub/kick",
            "sub\\kick",
            "/kick",
        ] {
            assert!(renamed_path(path, refused).is_err(), "{refused:?}");
        }
    }

    #[test]
    fn samples_move_only_inside_the_library() {
        let scanned = [PathBuf::from("/lib"), PathBuf::from("/disk/.hidden root")];
        assert!(check_destination(Path::new("/lib"), &scanned).is_ok());
        assert!(check_destination(Path::new("/lib/drums/deep"), &scanned).is_ok());
        assert!(check_destination(Path::new("/elsewhere"), &scanned).is_err());
        // A namesake of a scanned folder is not inside it.
        assert!(check_destination(Path::new("/library"), &scanned).is_err());
        assert!(check_destination(Path::new("/lib/.Trash-1000"), &scanned).is_err());
        assert!(check_destination(Path::new("/lib/drums/.cache"), &scanned).is_err());
        // A scanned folder may itself be hidden: only what lies below counts.
        assert!(check_destination(Path::new("/disk/.hidden root/pads"), &scanned).is_ok());
    }
}
