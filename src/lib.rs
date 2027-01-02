// samplz's shared code: what the command line and the graphical interface
// both need (database, waveforms, reading audio files).

pub mod acid;
pub mod analysis;
pub mod convert;
pub mod db;
pub mod info;
mod mended;
pub mod output;
pub mod pulse;
pub mod query;
pub mod rex;
pub mod sound_type;
pub mod timbre;
pub mod watch;
pub mod waveform;

#[cfg(test)]
mod test_support;

use std::error::Error;
use std::fs::File;
use std::io::{self, BufReader, Cursor, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::Serialize;
use symphonia::core::codecs::{CODEC_TYPE_ALAC, CodecParameters, DecoderOptions};
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::{Hint, ProbeResult};
use walkdir::WalkDir;

/// File extensions treated as samples.
pub const AUDIO_EXTENSIONS: [&str; 10] = [
    "wav", "aif", "aiff", "flac", "mp3", "ogg", "m4a", "caf", "rex", "rx2",
];

/// The info extracted from each file.
/// `Option<T>` means "maybe a value, maybe nothing": some files do not
/// declare everything.
/// `Serialize` lets Tauri send it to the web page as JSON; the path becomes
/// a string there.
#[derive(Serialize)]
pub struct SampleInfo {
    pub path: PathBuf,
    pub duration_secs: Option<f64>,
    pub sample_rate: Option<u32>,
    pub channels: Option<u32>,
    pub bits: Option<u32>,
    /// `false` until the sample is read back from the database.
    pub favorite: bool,
    /// The `id`s of the collections holding the sample; empty until it is
    /// read back from the database.
    pub collections: Vec<i64>,
    /// Tempo, from the file name or estimated from the length (see
    /// `analysis`), and where it comes from; `None` when unknown, and until
    /// the sample is read back from the database.
    pub bpm: Option<u32>,
    pub bpm_source: Option<analysis::Source>,
    /// The tempo was chosen with "Detect BPM": stored, it no longer follows
    /// the name or the file.
    pub bpm_fixed: bool,
    /// Key from the file name, in sharps ("A#m"); `None` when unknown.
    pub key: Option<String>,
    /// A loop (`true`) or a one-shot, and where that comes from (see
    /// `analysis::looped`); `false` and `None` until the sample is read back
    /// from the database.
    pub looped: bool,
    pub loop_source: Option<analysis::Source>,
    /// The kind of sound, `family` or `family/subtype` ("drums/kick", see
    /// `sound_type`), and where it comes from: `Name` from the path's words,
    /// `Manual` set by hand.
    pub sound_type: Option<String>,
    pub type_source: Option<analysis::Source>,
    /// Loudness, measured with the waveform: integrated LUFS and peak in
    /// dBFS; `None` until measured, or when it cannot be (too short, silent).
    pub lufs: Option<f64>,
    pub peak_db: Option<f64>,
    /// The RMS level in dBFS, and the crest factor in dB (peak minus RMS):
    /// high for a sparse, punchy sound, low for a dense or compressed one.
    pub rms_db: Option<f64>,
    pub crest_db: Option<f64>,
    /// The codec, as symphonia names it ("pcm_s24le", "flac", "mp3"…).
    pub codec: Option<String>,
    /// The same sound as another sample shown, under another name or in
    /// another folder: a key those samples share (`db::sound_print`); `None`
    /// for a sound of its own, and until measured.
    pub duplicate: Option<String>,
    /// When the sample joined the library, in seconds since 1970; `None`
    /// for one added before the date was kept, and until it is read back
    /// from the database.
    pub added: Option<i64>,
    /// The file's size in bytes, as it was when its waveform was measured;
    /// `None` until then.
    pub size: Option<i64>,
    /// The file's ACID chunk, or what a ReCycle file says of its loop the same
    /// way (`rex::Rex::as_loop`), read with the file (`read_info`) and kept
    /// in the database; not sent to the page.
    #[serde(skip)]
    pub acid: Option<acid::Acid>,
}

/// Moves or renames a sample's file to `new` and its database row with it,
/// keeping its `id` (collections, favorite, waveform). Never
/// overwrites a file already at `new`. Between two disks, where the system
/// cannot rename, the file is copied then the original removed.
///
/// The folder watcher will also see the change: it finds nothing recorded
/// at the old path (see `db::rename`) and leaves the moved row as it is.
pub fn move_sample(db: &Connection, old: &Path, new: &Path) -> Result<(), Box<dyn Error>> {
    if new.exists() {
        return Err(format!("{} already exists", new.display()).into());
    }
    match std::fs::rename(old, new) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::CrossesDevices => {
            std::fs::copy(old, new)?;
            std::fs::remove_file(old)?;
        }
        Err(error) => return Err(error.into()),
    }
    db::rename(db, old, new)?;
    Ok(())
}

/// Sends a sample's file to the system's trash and forgets it in the
/// database (collections, waveform): put back from the trash, it comes
/// back as a new sample, without them.
pub fn trash_sample(db: &Connection, path: &Path) -> Result<(), Box<dyn Error>> {
    trash::delete(path)?;
    db::forget(db, path)?;
    Ok(())
}

/// The folder of the regions dragged out of the app, each a file cut from
/// its sample: in the user's own cache folder (`~/.cache/samplz/regions` on
/// Linux, `~/Library/Caches` on Mac), emptied at each launch
/// (`clear_region_files`). Not the system's temporary folder, which every
/// account of the computer shares: under a name known in advance there,
/// another account could plant a link for ffmpeg to write through.
fn region_folder() -> Result<PathBuf, Box<dyn Error>> {
    let cache = dirs::cache_dir().ok_or("no cache folder on this system")?;
    Ok(cache.join("samplz").join("regions"))
}

/// Forgets the region files of the last session. The app receiving a drag
/// has copied or imported what it wanted by then.
pub fn clear_region_files() {
    if let Ok(folder) = region_folder() {
        let _ = std::fs::remove_dir_all(folder);
    }
}

/// Cuts the part of a sample from `start` to `end` seconds into a WAV file
/// of its own (through ffmpeg, see `convert::cut`), named after the sample
/// and the times, and returns its path: what a drag of regions out of the
/// app hands over. The sample is not touched.
pub fn region_file(path: &Path, start: f64, end: f64) -> Result<PathBuf, Box<dyn Error>> {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or("no file name")?;
    let folder = region_folder()?;
    std::fs::create_dir_all(&folder)?;
    let target = folder.join(format!("{stem} {start:.3}-{end:.3}.wav"));
    convert::cut(path, start, end, &target, read_info(path)?.bits)?;
    Ok(target)
}

/// What `export_samples` did.
#[derive(Serialize, Debug, PartialEq, Default)]
pub struct Exported {
    pub copied: usize,
    /// Already in the folder, under the same name and of the same size: an
    /// export done again copies nothing twice.
    pub already: usize,
    /// Files that could not be copied (missing, an unplugged disk, no
    /// permission), with the reason of the first one.
    pub failed: usize,
    pub first_failure: Option<String>,
}

/// Copies samples' files into `folder`, flat: the originals stay where they
/// are, never moved. Nothing is overwritten: a different file of the same
/// name already there (two samples named alike in different packs) leaves
/// the copy numbered, "kick 2.wav". A file that cannot be copied does not
/// stop the others.
pub fn export_samples(paths: &[PathBuf], folder: &Path) -> Result<Exported, Box<dyn Error>> {
    if !folder.is_dir() {
        return Err(format!("{} is not a folder", folder.display()).into());
    }
    let mut exported = Exported::default();
    for path in paths {
        match export_sample(path, folder) {
            Ok(true) => exported.copied += 1,
            Ok(false) => exported.already += 1,
            Err(error) => {
                exported.failed += 1;
                exported
                    .first_failure
                    .get_or_insert_with(|| format!("{}: {error}", path.display()));
            }
        }
    }
    Ok(exported)
}

/// Exports a collection's samples into `folder` as `export_samples` does,
/// and those of each collection inside it into a folder of its name, made
/// when missing, at any depth.
pub fn export_collection(
    db: &Connection,
    collection_id: i64,
    folder: &Path,
) -> Result<Exported, Box<dyn Error>> {
    let mut exported = export_samples(&db::collection_samples(db, collection_id)?, folder)?;
    let inside: Vec<db::Collection> = db::collections(db)?
        .into_iter()
        .filter(|c| c.parent_id == Some(collection_id))
        .collect();
    for child in inside {
        let below = folder.join(folder_name(&child.name));
        std::fs::create_dir_all(&below)?;
        let more = export_collection(db, child.id, &below)?;
        exported.copied += more.copied;
        exported.already += more.already;
        exported.failed += more.failed;
        if exported.first_failure.is_none() {
            exported.first_failure = more.first_failure;
        }
    }
    Ok(exported)
}

/// The folder a collection inside another is exported into: its name, which
/// must stay one below the folder chosen, and be one Windows can make. ".."
/// would be the folder above, a "\" or a ":" a path of its own on Windows;
/// Windows also refuses `*?"<>|`, drops the dots and spaces ending a name
/// (so "_.." would be made as "_", and what goes inside it not found), and
/// takes "nul" or "com1", whatever follows a dot, for a device.
fn folder_name(name: &str) -> String {
    let name: String = name
        .chars()
        .map(|c| {
            if c.is_control() || r#"/\:*?"<>|"#.contains(c) {
                '-'
            } else {
                c
            }
        })
        .collect();
    let name = name.trim_end_matches(['.', ' ']);
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let device = matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
        || (stem.len() == 4
            && (stem.starts_with("com") || stem.starts_with("lpt"))
            && stem.ends_with(|c: char| c.is_ascii_digit()));
    if name.is_empty() || device {
        format!("_{name}")
    } else {
        name.to_string()
    }
}

/// A path, or an error that may quote one, as written to a terminal or a
/// log: a name can hold control characters, an escape sequence among them,
/// which a terminal would obey (its title changed, its clipboard written,
/// lines made up). Each is shown as U+FFFD.
pub fn shown(path: impl AsRef<Path>) -> String {
    path.as_ref()
        .display()
        .to_string()
        .chars()
        .map(|c| if c.is_control() { '\u{fffd}' } else { c })
        .collect()
}

/// Returns false when the file was already there.
fn export_sample(path: &Path, folder: &Path) -> Result<bool, Box<dyn Error>> {
    let size = std::fs::metadata(path)?.len();
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or("no file name")?;
    let extension = path.extension().and_then(|e| e.to_str());
    let mut number = 1;
    let target = loop {
        let name = match (number, extension) {
            (1, Some(extension)) => format!("{stem}.{extension}"),
            (1, None) => stem.to_string(),
            (_, Some(extension)) => format!("{stem} {number}.{extension}"),
            (_, None) => format!("{stem} {number}"),
        };
        let target = folder.join(name);
        match std::fs::metadata(&target) {
            // The sample itself (its own folder chosen), or exported before.
            Ok(there) if there.len() == size => return Ok(false),
            Ok(_) => number += 1,
            Err(_) => break target,
        }
    };
    // Written under a hidden name, which the folder watcher ignores, then
    // renamed: a folder of the library never shows a file half copied.
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("no file name")?;
    let partial = target.with_file_name(format!(".{name}.part"));
    // What an export cut short left there, or a link a pack came with: the
    // copy would be written through it, over the file it points at.
    // Removing takes the link itself away, and the copy is then only
    // written to a file it has just made.
    let _ = std::fs::remove_file(&partial);
    let copy = || -> io::Result<()> {
        let mut from = File::open(path)?;
        let mut to = File::create_new(&partial)?;
        io::copy(&mut from, &mut to)?;
        to.set_permissions(from.metadata()?.permissions())?;
        drop(to);
        std::fs::rename(&partial, &target)
    };
    if let Err(error) = copy() {
        let _ = std::fs::remove_file(&partial);
        return Err(error.into());
    }
    Ok(true)
}

/// Converts a sample with ffmpeg (see `convert`), next to the original, and
/// adds the copy to the library in the original's collections.
/// Returns its path.
pub fn convert_sample(
    db: &Connection,
    path: &Path,
    options: &convert::Options,
) -> Result<PathBuf, Box<dyn Error>> {
    let original = read_info(path)?;
    // A sample already mono is only converted: in a mixed selection, "mono"
    // concerns the stereo ones.
    let mut options = options.clone();
    if original.channels == Some(1) {
        options.mono = false;
    }
    let converted = convert::convert(path, &options, original.bits)?;
    // Saved at once rather than left to the folder watcher, so that the copy
    // gets the original's collections now.
    let file_id = db::save(db, &read_info(&converted)?)?;
    if let Some(original_id) = db::file_id(db, path)? {
        for collection in db::collections_holding(db, &[original_id])? {
            db::add_to_collection(db, collection, &[file_id])?;
        }
    }
    Ok(converted)
}

/// True for `._kick.wav`: metadata that macOS leaves next to `kick.wav` on a
/// disk that cannot store it (USB stick, network share). Not sound.
pub fn is_mac_metadata(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|name| name.starts_with("._"))
}

/// True for a hidden file or folder (name starting with a dot).
fn is_hidden(name: &std::ffi::OsStr) -> bool {
    name.to_string_lossy().starts_with('.')
}

/// True when `path` is hidden, or inside a hidden folder, below one of the
/// scanned `roots`. Such files are never samples of the library: the trash of
/// a disk scanned at its root (`.Trash-1000` on Linux, `.Trashes` on Mac,
/// where a sample moved to the trash would otherwise come back), the system
/// folders of external disks (`.Spotlight-V100`, `.fseventsd`), a conversion
/// being written (`.kick.wav.part`). A scanned folder may itself be hidden:
/// only what lies below it counts, judged from the deepest scanned folder
/// holding `path` (`lib/.private` scanned on its own inside `lib` is kept).
pub fn is_hidden_below(path: &Path, roots: &[PathBuf]) -> bool {
    scanned_folder_of(path, roots)
        .and_then(|root| path.strip_prefix(root).ok())
        .is_some_and(|below| below.components().any(|part| is_hidden(part.as_os_str())))
}

/// The deepest of `folders` holding `path` (or equal to it), if any.
pub fn scanned_folder_of<'a>(path: &Path, folders: &'a [PathBuf]) -> Option<&'a PathBuf> {
    folders
        .iter()
        .filter(|folder| path.starts_with(folder))
        .max_by_key(|folder| folder.components().count())
}

/// The entries of a walk of `folder` that `index` looks at: hidden files and
/// folders below it are skipped (see `is_hidden_below`).
fn walk(folder: &Path) -> impl Iterator<Item = walkdir::DirEntry> {
    WalkDir::new(folder)
        .sort_by_file_name()
        .into_iter()
        .filter_entry(|entry| entry.depth() == 0 || !is_hidden(entry.file_name()))
        // An unreadable folder (missing permissions…) must not stop everything.
        .filter_map(|entry| entry.ok())
}

/// True if the file has a known audio extension (case-insensitive).
pub fn is_audio(path: &Path) -> bool {
    if is_mac_metadata(path) {
        return false;
    }

    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| AUDIO_EXTENSIONS.contains(&ext.to_lowercase().as_str()))
        .unwrap_or(false)
}

/// The result of `scan`.
pub struct Scan {
    /// The scanned folder, as an absolute path.
    pub folder: PathBuf,
    pub samples: Vec<SampleInfo>,
    pub unreadable: usize,
}

/// Saves the folder (followed by `samplz watch`) and the samples it contains
/// to the database. `progress` is called after each audio file with the
/// number gone through so far and the total, counted first.
pub fn scan(
    db: &mut Connection,
    folder: &Path,
    progress: &mut dyn FnMut(usize, usize),
) -> Result<Scan, Box<dyn Error>> {
    if !folder.is_dir() {
        return Err(format!("\"{}\" is not a folder", folder.display()).into());
    }
    // Absolute path: the database must find the files again whatever folder
    // samplz is run from.
    let folder = dunce::canonicalize(folder)?;

    let total = count_audio_files(&folder);
    db::add_folder(db, &folder)?;
    let (samples, unreadable) = index(db, &folder, &mut |done| progress(done, total));
    Ok(Scan {
        folder,
        samples,
        unreadable,
    })
}

/// A scanned folder, as `samplz folders` and the interface describe it.
#[derive(Serialize)]
pub struct Folder {
    pub path: PathBuf,
    /// Samples shown from this folder.
    pub samples: u32,
    /// `false` when the folder is not on disk (unplugged disk, deleted).
    pub found: bool,
    /// `false` when switched off in the Folders window: still followed, its
    /// samples left out of every list (`samples` still counts them).
    pub enabled: bool,
}

/// The scanned folders, in alphabetical order.
pub fn folders(db: &Connection) -> Result<Vec<Folder>, Box<dyn Error>> {
    let mut list = Vec::new();
    let disabled = db::disabled_folders(db)?;
    for path in db::folders(db)? {
        list.push(Folder {
            samples: db::count_under(db, &path)?,
            found: path.is_dir(),
            enabled: !disabled.contains(&path),
            path,
        });
    }
    Ok(list)
}

/// A folder of the left column's tree: a scanned folder, or one below it
/// holding samples shown.
#[derive(Serialize, Debug, PartialEq)]
pub struct FolderNode {
    pub path: PathBuf,
    /// The folder it is in; `None` for a scanned folder, at the top of the
    /// tree (one scanned inside another is a folder like the others there).
    pub parent: Option<PathBuf>,
    /// Samples shown in it and in the folders below.
    pub samples: usize,
    /// `false` for a scanned folder not on disk (unplugged disk, deleted).
    pub found: bool,
    /// `false` for a scanned folder switched off in the Folders window.
    pub enabled: bool,
}

/// The scanned folders and, below them, every folder holding samples shown,
/// each with how many it holds; a folder before those inside it. Worked out
/// from the samples' paths: nothing is read on disk but whether the scanned
/// folders are there.
pub fn folder_tree(db: &Connection) -> Result<Vec<FolderNode>, Box<dyn Error>> {
    let scanned = db::folders(db)?;
    let disabled = db::disabled_folders(db)?;
    let roots: Vec<&PathBuf> = scanned
        .iter()
        .filter(|folder| {
            !scanned
                .iter()
                .any(|other| other != *folder && folder.starts_with(other))
        })
        .collect();
    // Sorted by path: a folder comes before those inside it.
    let mut counts: std::collections::BTreeMap<PathBuf, usize> =
        roots.iter().map(|root| ((*root).clone(), 0)).collect();
    for (_, path) in db::all_files(db)? {
        let Some(root) = roots.iter().find(|root| path.starts_with(root)) else {
            continue;
        };
        // Every folder from the sample's own up to its scanned folder.
        for folder in path.ancestors().skip(1) {
            *counts.entry(folder.to_path_buf()).or_default() += 1;
            if folder == root.as_path() {
                break;
            }
        }
    }
    Ok(counts
        .into_iter()
        .map(|(path, samples)| {
            let root = roots.contains(&&path);
            FolderNode {
                parent: if root {
                    None
                } else {
                    path.parent().map(Path::to_path_buf)
                },
                samples,
                found: !root || path.is_dir(),
                enabled: !disabled.contains(&path),
                path,
            }
        })
        .collect())
}

/// Removes a scanned folder from the library (see `db::remove_folder`):
/// no longer followed, its samples hidden but kept in their collections. Returns
/// the number of samples hidden. The audio files are not touched.
pub fn remove_folder(db: &mut Connection, folder: &Path) -> Result<usize, Box<dyn Error>> {
    // Scanned folders are saved as absolute paths. An unplugged disk can no
    // longer be resolved: the path is then taken as typed, made absolute.
    let folder = match dunce::canonicalize(folder) {
        Ok(folder) => folder,
        Err(_) => std::path::absolute(folder)?,
    };
    let transaction = db::begin_write(db)?;
    let hidden = db::remove_folder(&transaction, &folder)?;
    transaction.commit()?;
    Ok(hidden)
}

/// What `locate_folder` found.
#[derive(Serialize, Debug, PartialEq)]
pub struct Located {
    /// The folder, as an absolute path.
    pub folder: PathBuf,
    /// Samples of the library found there again.
    pub found: usize,
    /// Samples of the library that are not there.
    pub missing: usize,
}

/// Tells the library that the scanned folder `old`, no longer on disk, is now
/// `new` (renamed, moved, its disk mounted elsewhere): its samples keep their
/// collections and what was set by hand. Refused unless `new` holds at least
/// half of them: catching up then forgets those that are not there, and a
/// folder chosen by mistake would lose the collections of all the others.
pub fn locate_folder(
    db: &mut Connection,
    old: &Path,
    new: &Path,
) -> Result<Located, Box<dyn Error>> {
    let scanned = db::folders(db)?;
    if !scanned.iter().any(|folder| folder == old) {
        return Err(format!("{} is not a scanned folder", old.display()).into());
    }
    if old.is_dir() {
        return Err(format!("{} is still on the disk", old.display()).into());
    }
    if !new.is_dir() {
        return Err(format!("\"{}\" is not a folder", new.display()).into());
    }
    let new = dunce::canonicalize(new)?;
    if !can_take_the_place(&scanned, old, &new) {
        return Err(format!(
            "{} is already in the library, or holds a folder that is",
            new.display()
        )
        .into());
    }
    let known = db::files_under(db, old)?;
    let found = count_found(&known, old, &new);
    if found == 0 || found * 2 < known.len() {
        return Err(format!(
            "{} holds {found} of the {} sample(s) of {}: not the same folder",
            new.display(),
            known.len(),
            old.display()
        )
        .into());
    }
    let transaction = db::begin_write(db)?;
    db::move_folder(&transaction, old, &new)?;
    transaction.commit()?;
    Ok(Located {
        folder: new,
        found,
        missing: known.len() - found,
    })
}

/// Whether `new` may stand for the scanned folder `old`: not in the library
/// already, nor holding a folder that is. One holding `old`'s own place is
/// refused too: what the library knows at the new path gives way to what
/// moves there (`db::rename`), and would take `old`'s samples with it.
fn can_take_the_place(scanned: &[PathBuf], old: &Path, new: &Path) -> bool {
    !old.starts_with(new)
        && !scanned.iter().any(|folder| {
            !folder.starts_with(old)
                && (folder.starts_with(new)
                    || (new.starts_with(folder) && !old.starts_with(folder)))
        })
}

/// How many of the samples `known` below `old` are at the same place below `new`.
fn count_found<'a>(known: impl IntoIterator<Item = &'a PathBuf>, old: &Path, new: &Path) -> usize {
    known
        .into_iter()
        .filter_map(|path| path.strip_prefix(old).ok())
        .filter(|below| new.join(below).is_file())
        .count()
}

/// A scanned folder no longer on disk, and the one beside it that holds its
/// samples.
#[derive(Serialize, Debug, PartialEq)]
pub struct Renamed {
    pub folder: PathBuf,
    pub to: PathBuf,
}

/// How many samples of a missing folder are looked for in each folder beside
/// it: a big library is not gone through once per neighbour.
const SAMPLES_LOOKED_FOR: usize = 100;

/// The scanned folders not found that seem renamed: a folder beside where
/// they were holds at least half of their samples, more than any other. Only
/// a guess, to be confirmed by the user before `locate_folder`: beside an
/// unplugged disk, it may be its backup.
pub fn renamed_folders(db: &Connection) -> Result<Vec<Renamed>, Box<dyn Error>> {
    let scanned = db::folders(db)?;
    let mut renamed = Vec::new();
    for old in scanned.iter().filter(|folder| !folder.is_dir()) {
        let Some(beside) = old.parent().and_then(|parent| parent.read_dir().ok()) else {
            continue;
        };
        let known = db::files_under(db, old)?;
        let step = known.len().div_ceil(SAMPLES_LOOKED_FOR).max(1);
        let looked_for: Vec<&PathBuf> = known.iter().step_by(step).collect();
        let mut candidates: Vec<(usize, PathBuf)> = beside
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
            .filter(|entry| !is_hidden(&entry.file_name()))
            .map(|entry| entry.path())
            .filter(|path| can_take_the_place(&scanned, old, path))
            .map(|path| (count_found(looked_for.iter().copied(), old, &path), path))
            .filter(|(found, _)| *found > 0 && found * 2 >= looked_for.len())
            .collect();
        candidates.sort_by_key(|(found, _)| std::cmp::Reverse(*found));
        // Two folders alike: nothing tells which one it became.
        let alike = matches!(candidates.as_slice(), [first, second, ..] if first.0 == second.0);
        if let Some((_, to)) = candidates.into_iter().next().filter(|_| !alike) {
            renamed.push(Renamed {
                folder: old.clone(),
                to,
            });
        }
    }
    Ok(renamed)
}

/// The number of audio files in `folder` and its subfolders, without reading
/// them: fast, used to show a scan's progress.
pub fn count_audio_files(folder: &Path) -> usize {
    walk(folder)
        .filter(|entry| entry.file_type().is_file() && is_audio(entry.path()))
        .count()
}

/// Walks `folder` and its subfolders and saves each sample to the database.
/// Returns the saved samples and the number of unreadable files. `progress`
/// is called after each audio file, readable or not, with the number of audio
/// files gone through so far.
pub fn index(
    db: &Connection,
    folder: &Path,
    progress: &mut dyn FnMut(usize),
) -> (Vec<SampleInfo>, usize) {
    let mut samples = Vec::new();
    let mut unreadable = 0;
    let mut done = 0;
    // Files are read outside any transaction, and saved by batches, each in
    // a short transaction of its own: the write lock is held a few
    // milliseconds at a time, not for the whole walk (minutes on a slow disk
    // or a network share), during which the interface and the other commands
    // could not write, then failed. A batch still writes to disk once rather
    // than once per sample.
    let mut batch = Vec::with_capacity(SAVE_BATCH);

    for entry in walk(folder) {
        let path = entry.path();

        if !entry.file_type().is_file() || !is_audio(path) {
            continue;
        }

        match read_info(path) {
            Ok(info) => batch.push(info),
            Err(_) => unreadable += 1,
        }
        done += 1;
        progress(done);
        if batch.len() == SAVE_BATCH {
            save_batch(db, &mut batch, &mut samples, &mut unreadable);
        }
    }
    save_batch(db, &mut batch, &mut samples, &mut unreadable);
    (samples, unreadable)
}

/// Samples saved per transaction by `index`.
const SAVE_BATCH: usize = 200;

/// Saves `batch` in one transaction, moving each sample saved into `samples`
/// and counting the others as unreadable. Must not be called inside a
/// transaction.
fn save_batch(
    db: &Connection,
    batch: &mut Vec<SampleInfo>,
    samples: &mut Vec<SampleInfo>,
    unreadable: &mut usize,
) {
    if batch.is_empty() {
        return;
    }
    let saved = (|| -> Result<Vec<SampleInfo>, Box<dyn Error>> {
        let transaction = db::begin_write(db)?;
        let mut saved = Vec::with_capacity(batch.len());
        for info in batch.drain(..) {
            match db::save(&transaction, &info) {
                Ok(_) => saved.push(info),
                Err(error) => {
                    eprintln!("{}: {error}", shown(&info.path));
                    *unreadable += 1;
                }
            }
        }
        transaction.commit()?;
        Ok(saved)
    })();
    match saved {
        Ok(saved) => samples.extend(saved),
        Err(error) => {
            eprintln!("saving {} sample(s): {error}", batch.len());
            *unreadable += batch.len();
            batch.clear();
        }
    }
}

/// Whether the file is a WAV, after its extension.
pub(crate) fn is_wav(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("wav"))
}

/// A sample's sound as the decoders read it: its file, or for a ReCycle loop
/// (".rex", ".rx2") its sound put together or decompressed, held in memory
/// (see `rex`).
pub enum Sound {
    File(BufReader<File>),
    /// A file symphonia would refuse or misread as it is.
    Mended(mended::Mended),
    Memory(Cursor<Vec<u8>>),
}

impl Sound {
    pub fn open(path: &Path) -> io::Result<Sound> {
        match rex::read(path) {
            Some(rex) => Ok(Sound::Memory(Cursor::new(rex.sound(path)?))),
            None => match mended::Mended::open(path)? {
                Some(mended) => Ok(Sound::Mended(mended)),
                None => Ok(Sound::File(BufReader::new(File::open(path)?))),
            },
        }
    }
}

impl Read for Sound {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        match self {
            Sound::File(file) => file.read(buffer),
            Sound::Mended(mended) => mended.read(buffer),
            Sound::Memory(bytes) => bytes.read(buffer),
        }
    }
}

impl Seek for Sound {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        match self {
            Sound::File(file) => file.seek(to),
            Sound::Mended(mended) => mended.seek(to),
            Sound::Memory(bytes) => bytes.seek(to),
        }
    }
}

impl MediaSource for Sound {
    fn is_seekable(&self) -> bool {
        true
    }

    fn byte_len(&self) -> Option<u64> {
        match self {
            Sound::File(file) => file.get_ref().metadata().ok().map(|m| m.len()),
            Sound::Mended(mended) => mended.byte_len(),
            Sound::Memory(bytes) => Some(bytes.get_ref().len() as u64),
        }
    }
}

/// Opens a sample to decode its sound, for playing or measuring. Seekable,
/// so that a loop goes back to its start without the sound being kept in
/// memory: the settings of rodio's own `Decoder::try_from(file)`.
pub fn decoder(path: &Path) -> Result<rodio::Decoder<Sound>, Box<dyn Error>> {
    let sound = Sound::open(path)?;
    let mut builder = rodio::Decoder::builder().with_seekable(true);
    if let Some(length) = sound.byte_len() {
        builder = builder.with_byte_len(length);
    }
    unless_it_panics(|| Ok(builder.with_data(sound).build()?))
}

/// Opens an audio file with symphonia, reading only its headers.
pub(crate) fn probe(path: &Path) -> Result<ProbeResult, Box<dyn Error>> {
    let stream = MediaSourceStream::new(Box::new(Sound::open(path)?), Default::default());

    // The extension is given as a hint to help symphonia recognise the format.
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }

    unless_it_panics(|| {
        Ok(symphonia::default::get_probe().format(
            &hint,
            stream,
            // Without it, an MP3 or an OGG is a few tens of milliseconds too
            // long (the encoder's delay and padding): enough to miss a loop's
            // tempo from its length, which allows 2 %.
            &FormatOptions {
                enable_gapless: true,
                ..Default::default()
            },
            &MetadataOptions::default(),
        )?)
    })
}

/// Runs `open`, a file opened by symphonia (directly or through rodio), with
/// a panic turned into an error: symphonia 0.5 panics on some damaged headers
/// instead of refusing them (a WAV or an AIFF declaring 0 Hz), and one
/// damaged file must not stop a scan, the background pass or the app.
pub fn unless_it_panics<T>(
    open: impl FnOnce() -> Result<T, Box<dyn Error>>,
) -> Result<T, Box<dyn Error>> {
    quiet_panics_while_opening();
    OPENING.set(true);
    let opened = std::panic::catch_unwind(std::panic::AssertUnwindSafe(open));
    OPENING.set(false);
    opened.unwrap_or_else(|_| Err("damaged file, its header cannot be read".into()))
}

thread_local! {
    /// Whether this thread is inside `unless_it_panics`.
    static OPENING: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// The panic hook is the whole program's: it is wrapped once, so that a
/// panic caught by `unless_it_panics` prints nothing (it becomes an error
/// said elsewhere), and any other still prints as before.
fn quiet_panics_while_opening() {
    static WRAPPED: std::sync::Once = std::sync::Once::new();
    WRAPPED.call_once(|| {
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            if !OPENING.get() {
                previous(info);
            }
        }));
    });
}

/// Opens an audio file with symphonia and reads its characteristics without
/// decoding the whole sound (it is fast).
pub fn read_info(path: &Path) -> Result<SampleInfo, Box<dyn Error>> {
    // A ReCycle loop says it all in its headers: its sound, to be put
    // together or decompressed whole, is not read for a scan.
    let rex = rex::read(path);
    let (duration_secs, sample_rate, channels, bits, codec) = if let Some(rex) = &rex {
        (
            Some(rex.seconds()),
            Some(rex.rate),
            Some(u32::from(rex.channels)),
            Some(u32::from(rex.bits)),
            Some(rex.codec()),
        )
    } else {
        let probed = probe(path)?;

        let track = probed
            .format
            .default_track()
            .ok_or("no audio track in the file")?;
        let params = &track.codec_params;
        // A codec known by name but that cannot be decoded in this file (an
        // AAC other than the plain one) would be listed, never played nor
        // measured. Making the decoder reads no sound.
        unless_it_panics(|| {
            symphonia::default::get_codecs().make(params, &DecoderOptions::default())?;
            Ok(())
        })?;

        let (sample_rate, bits) = match alac_rate_and_bits(params) {
            Some((rate, bits)) => (Some(rate), Some(bits)),
            // 0 in a CAF: compressed, without a bit depth.
            None => (
                params.sample_rate,
                params.bits_per_sample.filter(|bits| *bits > 0),
            ),
        };

        // Duration = number of frames / sample rate.
        let duration_secs = match (params.n_frames, sample_rate) {
            (Some(frames), Some(rate)) => Some(frames as f64 / rate as f64),
            _ => None,
        };
        // symphonia's short name for it: "pcm_s24le", "flac", "mp3", "vorbis"…
        let codec = symphonia::default::get_codecs()
            .get_codec(params.codec)
            .map(|descriptor| descriptor.short_name.to_string());
        (
            duration_secs,
            sample_rate,
            params.channels.map(|c| c.count() as u32),
            bits,
            codec,
        )
    };

    Ok(SampleInfo {
        path: path.to_path_buf(),
        duration_secs,
        sample_rate,
        channels,
        bits,
        favorite: false,
        collections: Vec::new(),
        bpm: None,
        bpm_source: None,
        bpm_fixed: false,
        key: None,
        looped: false,
        loop_source: None,
        sound_type: None,
        type_source: None,
        lufs: None,
        peak_db: None,
        rms_db: None,
        crest_db: None,
        codec,
        duplicate: None,
        added: None,
        size: None,
        acid: acid::read(path).or_else(|| rex.map(|rex| rex.as_loop())),
    })
}

/// The sample rate and bit depth in an ALAC's own settings. The header of an
/// M4A has no room for a rate above 65,535 Hz, and Apple writes 44,100 there
/// from 48 kHz on; a CAF gives no bit depth.
fn alac_rate_and_bits(params: &CodecParameters) -> Option<(u32, u32)> {
    if params.codec != CODEC_TYPE_ALAC {
        return None;
    }
    let settings = params.extra_data.as_deref()?;
    let rate = u32::from_be_bytes(settings.get(20..24)?.try_into().ok()?);
    (rate > 0).then_some((rate, u32::from(settings[5])))
}

/// What `update_waveform` did.
pub enum WaveformUpdate {
    Computed,
    UpToDate,
    /// Deleted file, or disk unplugged.
    Missing,
    /// The file could not be decoded: the reason.
    Unreadable(String),
}

/// The samples shown whose waveform is missing or stale, those
/// `update_waveform` would compute: read before a pass, so that it can tell
/// how far it has gone. A file that cannot be reached is left out.
pub fn waveforms_to_compute(db: &Connection) -> Result<Vec<(i64, PathBuf)>, Box<dyn Error>> {
    // One query for all: this runs again at each batch of changes on disk.
    Ok(db::all_files_measured(db)?
        .into_iter()
        .filter(|(_, path, measured)| {
            db::FileStamp::read(path).is_ok_and(|stamp| Some(stamp) != *measured)
        })
        .map(|(file_id, path, _)| (file_id, path))
        .collect())
}

/// Computes and caches the waveform of a sample of the database if it is
/// missing or stale.
pub fn update_waveform(
    db: &Connection,
    file_id: i64,
    path: &Path,
) -> Result<WaveformUpdate, Box<dyn Error>> {
    // The stamp is read before decoding: if the file changes meanwhile, the
    // saved stamp will no longer match and the waveform will be computed
    // again next time.
    let Ok(stamp) = db::FileStamp::read(path) else {
        return Ok(WaveformUpdate::Missing);
    };
    if db::has_waveform(db, file_id, stamp)? {
        return Ok(WaveformUpdate::UpToDate);
    }
    match measure_and_save(db, file_id, stamp, path, &mut |_| {}) {
        Ok(_) => Ok(WaveformUpdate::Computed),
        // Nothing wrong with the file: to be tried again.
        Err(error) if db::is_busy(&*error) => Err(error),
        Err(error) => Ok(WaveformUpdate::Unreadable(error.to_string())),
    }
}

/// The samples shown, ranked by how close their timbre is to the sample
/// `file_id`'s, nearest first, with their distance (see `timbre::rank`); the
/// sample itself left out. Its timbre is measured first if needed; samples
/// not measured yet, or silent, are left out. `weights`: what counts more or
/// less in the comparison.
pub fn similar(
    db: &Connection,
    file_id: i64,
    path: &Path,
    weights: timbre::Weights,
) -> Result<Vec<(PathBuf, f32)>, Box<dyn Error>> {
    match update_waveform(db, file_id, path)? {
        WaveformUpdate::Missing => return Err(format!("{} not found", path.display()).into()),
        WaveformUpdate::Unreadable(error) => return Err(error.into()),
        WaveformUpdate::Computed | WaveformUpdate::UpToDate => {}
    }
    let target = db::timbre(db, file_id)?
        .ok_or_else(|| format!("{}: silent, no timbre to compare", path.display()))?;
    let timbres = db::timbres(db)?;
    let library: Vec<(usize, timbre::Fingerprint)> = timbres
        .iter()
        .enumerate()
        .map(|(index, (_, _, fingerprint))| (index, *fingerprint))
        .collect();
    Ok(timbre::rank(&target, &library, weights)
        .into_iter()
        .filter(|(index, _)| timbres[*index].0 != file_id)
        .map(|(index, distance)| (timbres[index].1.clone(), distance))
        .collect())
}

/// A folder where an app keeps its sounds, found on this computer: what the
/// app offers to add to the library.
#[derive(Serialize, Debug, PartialEq)]
pub struct SampleFolder {
    /// The app, as shown to the user: "Splice", "Ableton Live"…
    pub source: &'static str,
    pub path: PathBuf,
}

/// The folders where sample apps and DAWs keep their sounds, those present
/// on this computer: Splice, Ableton Live, FL Studio, Apple Loops, Logic
/// Pro, GarageBand, Native Instruments, Akai MPC, Loopcloud. Each is where
/// the app puts them by default; one moved elsewhere is not found, but
/// Ableton Live's, read from its settings.
pub fn sample_folders() -> Vec<SampleFolder> {
    sample_folders_among(sample_folder_candidates())
}

/// The candidates present, in their order: one inside a folder already
/// kept is left out, so that `~/Splice/sounds` comes before `~/Splice`
/// (which also holds presets and projects) and `~/Splice` is not offered too.
fn sample_folders_among(candidates: Vec<(&'static str, PathBuf)>) -> Vec<SampleFolder> {
    let mut found: Vec<SampleFolder> = Vec::new();
    for (source, candidate) in candidates {
        if !candidate.is_dir() {
            continue;
        }
        let path = dunce::canonicalize(&candidate).unwrap_or(candidate);
        if found
            .iter()
            .any(|kept| kept.path.starts_with(&path) || path.starts_with(&kept.path))
        {
            continue;
        }
        found.push(SampleFolder { source, path });
    }
    found
}

/// The folders of `parent` whose name starts with `prefix`, each followed
/// by `inside`: an app's folder named after its version ("Ableton Live 12
/// Suite").
#[cfg_attr(any(target_os = "linux", target_os = "ios"), allow(dead_code))]
fn versioned(parent: &Path, prefix: &str, inside: &str) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(parent) else {
        return Vec::new();
    };
    let mut paths: Vec<PathBuf> = entries
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().starts_with(prefix))
        .map(|entry| entry.path().join(inside))
        .collect();
    paths.sort();
    paths
}

/// The values of `attribute` in each `<element …>` of an XML text. Not an
/// XML parser: enough for the flat settings files read here.
fn attribute_values(text: &str, element: &str, attribute: &str) -> Vec<String> {
    let (open, name) = (format!("<{element} "), format!(" {attribute}=\""));
    let mut values = Vec::new();
    let mut rest = text;
    while let Some(at) = rest.find(&open) {
        // The tag from the space before its attributes.
        let tag = &rest[at + open.len() - 1..];
        let tag = &tag[..tag.find('>').unwrap_or(tag.len())];
        if let Some(value) = tag.find(&name).map(|start| &tag[start + name.len()..])
            && let Some(end) = value.find('"')
        {
            values.push(
                value[..end]
                    .replace("&quot;", "\"")
                    .replace("&apos;", "'")
                    .replace("&lt;", "<")
                    .replace("&gt;", ">")
                    .replace("&amp;", "&"),
            );
        }
        rest = &rest[at + open.len()..];
    }
    values
}

/// The folders Ableton Live's `Library.cfg` names: the User Library, the
/// packs, and the folders the user added to Live's browser (Places),
/// wherever they were moved. Element names as in Live 9 and 10's files; a
/// file without them gives nothing.
fn ableton_library_folders(cfg: &str) -> Vec<PathBuf> {
    let mut folders = Vec::new();
    if let Some(start) = cfg.find("<UserLibrary>") {
        let library = &cfg[start..];
        let library = &library[..library.find("</UserLibrary>").unwrap_or(library.len())];
        // The full path, or the folder holding it and its name.
        folders.extend(
            attribute_values(library, "DisplayName", "Value")
                .into_iter()
                .map(PathBuf::from),
        );
        let parents = attribute_values(library, "ProjectPath", "Value");
        let names = attribute_values(library, "ProjectName", "Value");
        if let (Some(parent), Some(name)) = (parents.first(), names.first()) {
            folders.push(Path::new(parent).join(name));
        }
    }
    folders.extend(
        attribute_values(cfg, "PreferredFactoryPacksInstallationPath", "Value")
            .into_iter()
            .map(PathBuf::from),
    );
    folders.extend(
        attribute_values(cfg, "UserFolderInfo", "Path")
            .into_iter()
            .map(PathBuf::from),
    );
    folders
}

fn sample_folder_candidates() -> Vec<(&'static str, PathBuf)> {
    let mut candidates = Vec::new();
    let home = dirs::home_dir();
    let documents = dirs::document_dir();
    let music = dirs::audio_dir();
    // Splice documents its folder as `~/Splice` on the Mac and in Documents
    // on Windows, the sounds inside; its plugin keeps its own elsewhere.
    // There is no Splice for Linux: none is found there, unless copied by
    // hand.
    for base in [&home, &documents].into_iter().flatten() {
        candidates.push(("Splice", base.join("Splice/sounds")));
        candidates.push(("Splice", base.join("Splice")));
    }
    // Ableton Live: where its settings say the User Library, the packs and
    // the folders added to its browser are (`Library.cfg`, one per version),
    // then their default places, in Music on the Mac, in Documents on
    // Windows.
    #[cfg(target_os = "macos")]
    let live_settings = home.as_ref().map(|home| {
        versioned(
            &home.join("Library/Preferences/Ableton"),
            "Live",
            "Library.cfg",
        )
    });
    #[cfg(target_os = "windows")]
    let live_settings = dirs::config_dir()
        .map(|config| versioned(&config.join("Ableton"), "Live", "Preferences/Library.cfg"));
    #[cfg(any(target_os = "linux", target_os = "ios"))]
    let live_settings: Option<Vec<PathBuf>> = None;
    for cfg in live_settings.into_iter().flatten() {
        if let Ok(text) = std::fs::read_to_string(cfg) {
            for folder in ableton_library_folders(&text) {
                candidates.push(("Ableton Live", folder));
            }
        }
    }
    for base in [&music, &documents].into_iter().flatten() {
        candidates.push(("Ableton Live", base.join("Ableton/User Library")));
        candidates.push(("Ableton Live", base.join("Ableton/Factory Packs")));
    }
    if let Some(documents) = &documents {
        // FL Studio: the sounds downloaded from FL Cloud, then the user's
        // data folder.
        candidates.push((
            "FL Studio",
            documents.join("Image-Line/Downloads/FL Cloud Sounds"),
        ));
        candidates.push(("FL Studio", documents.join("Image-Line/FL Studio")));
        // Native Instruments: what Maschine and Komplete keep for the user.
        candidates.push(("Native Instruments", documents.join("Native Instruments")));
        // Akai MPC: the user's MPC folder.
        candidates.push(("Akai MPC", documents.join("MPC")));
    }
    #[cfg(target_os = "macos")]
    {
        let shared = Path::new("/Library/Application Support");
        if let Some(home) = &home {
            candidates.push(("Splice", home.join("Library/Splice/Plug-in/samples")));
        }
        // Live's own library, inside the app.
        for core in versioned(
            Path::new("/Applications"),
            "Ableton Live",
            "Contents/App-Resources/Core Library",
        ) {
            candidates.push(("Ableton Live", core));
        }
        for packs in versioned(
            Path::new("/Applications"),
            "FL Studio",
            "Contents/Resources/FL/Data/Patches/Packs",
        ) {
            candidates.push(("FL Studio", packs));
        }
        candidates.push(("Apple Loops", PathBuf::from("/Library/Audio/Apple Loops")));
        if let Some(home) = &home {
            candidates.push(("Apple Loops", home.join("Library/Audio/Apple Loops")));
        }
        // Logic Pro 12 keeps everything in one bundle, in Music; before,
        // under the system's Application Support (links to another disk
        // once relocated, which `is_dir` follows).
        if let Some(music) = &music {
            candidates.push(("Logic Pro", music.join("Logic Pro Library.bundle")));
        }
        for samples in [
            "EXS Factory Samples",
            "Alchemy Samples",
            "Ultrabeat Samples",
        ] {
            candidates.push(("Logic Pro", shared.join("Logic").join(samples)));
        }
        candidates.push(("GarageBand", shared.join("GarageBand/Instrument Library")));
        // Native Access installs the libraries and expansions under
        // `/Users/Shared`, each named "… Library".
        for library in named_library(Path::new("/Users/Shared")) {
            candidates.push(("Native Instruments", library));
        }
        for version in ["MPC", "MPC 3"] {
            for content in ["Expansions", "Content"] {
                candidates.push(("Akai MPC", shared.join("Akai").join(version).join(content)));
            }
        }
        if let Some(home) = &home {
            candidates.push(("Loopcloud", home.join("Library/Loopcloud/library")));
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(config) = dirs::config_dir() {
            candidates.push(("Splice", config.join("Splice/Plug-in/samples")));
        }
        // `Ableton/Live` or `Ableton/Live 12 Suite`: both are documented.
        for core in versioned(
            Path::new("C:/ProgramData/Ableton"),
            "Live",
            "Resources/Core Library",
        ) {
            candidates.push(("Ableton Live", core));
        }
        for programs in [
            "C:/Program Files/Image-Line",
            "C:/Program Files (x86)/Image-Line",
        ] {
            for packs in versioned(Path::new(programs), "FL Studio", "Data/Patches/Packs") {
                candidates.push(("FL Studio", packs));
            }
        }
        for library in named_library(Path::new("C:/Users/Public/Documents")) {
            candidates.push(("Native Instruments", library));
        }
        for version in ["MPC", "MPC 3"] {
            for content in ["Expansions", "Content"] {
                candidates.push((
                    "Akai MPC",
                    Path::new("C:/ProgramData/Akai").join(version).join(content),
                ));
            }
        }
    }
    candidates
}

/// The folders of `parent` named "… Library": how Native Access names what
/// it installs.
#[cfg_attr(any(target_os = "linux", target_os = "ios"), allow(dead_code))]
fn named_library(parent: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(parent) else {
        return Vec::new();
    };
    let mut libraries: Vec<PathBuf> = entries
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().ends_with(" Library"))
        .map(|entry| entry.path())
        .collect();
    libraries.sort();
    libraries
}

/// The tempos a sample's name, ACID chunk and length give (see
/// `analysis`), whatever is used for it: what "Detect BPM" offers.
#[derive(Serialize)]
pub struct TempoMethods {
    pub name: Option<u32>,
    pub file: Option<u32>,
    pub length: Option<u32>,
}

/// Reads the file's headers only, never the sound.
pub fn tempo_methods(path: &Path) -> Result<TempoMethods, Box<dyn Error>> {
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
    let info = read_info(path)?;
    let seconds = info.duration_secs;
    Ok(TempoMethods {
        name: analysis::tempo_from_name(stem),
        file: info
            .acid
            .as_ref()
            .zip(seconds)
            .and_then(|(acid, seconds)| acid::tempo(acid.beats, seconds)),
        length: seconds.and_then(analysis::tempo_from_length),
    })
}

/// A sample's tempo by the method asked ("name", "file", "length" or
/// "sound"), whatever the others say. "sound" decodes the file again (see
/// `pulse`) and caches its waveform on the way. `None` when the method gives
/// none: no tempo in the name, no ACID chunk, a length of no whole tempo, a
/// sound too short or longer than a loop can be.
pub fn detect_tempo(
    db: &Connection,
    file_id: i64,
    path: &Path,
    method: &str,
) -> Result<Option<u32>, Box<dyn Error>> {
    let methods = || tempo_methods(path);
    match analysis::Source::from_name(method) {
        Some(analysis::Source::Name) => return Ok(methods()?.name),
        Some(analysis::Source::File) => return Ok(methods()?.file),
        Some(analysis::Source::Length) => return Ok(methods()?.length),
        Some(analysis::Source::Sound) => {}
        _ => return Err(format!("unknown method “{method}”").into()),
    }
    let stamp = db::FileStamp::read(path)?;
    Ok(measure_and_save(db, file_id, stamp, path, &mut |_| {})?
        .measures
        .tempo)
}

/// Decodes a sample and caches everything measured on the way: waveform,
/// loudness, tempo, timbre, attacks, finer peaks. `progress`: see
/// `waveform::measure_telling`.
fn measure_and_save(
    db: &Connection,
    file_id: i64,
    stamp: db::FileStamp,
    path: &Path,
    progress: &mut dyn FnMut(Option<f64>),
) -> Result<waveform::Measured, Box<dyn Error>> {
    let measured = waveform::measure_telling(path, progress)?;
    let transaction = db::begin_write(db)?;
    db::save_waveform(
        &transaction,
        file_id,
        stamp,
        &measured.peaks,
        measured.measures,
    )?;
    db::save_attacks(&transaction, file_id, &measured.attacks)?;
    db::save_detail(&transaction, file_id, measured.detail.as_deref())?;
    transaction.commit()?;
    Ok(measured)
}

/// Where the attacks of a sample of the database are, in seconds from its
/// start: the cached ones if the file has not changed since, otherwise
/// measured now with its waveform, and cached.
pub fn attacks(db: &Connection, file_id: i64, path: &Path) -> Result<Vec<f32>, Box<dyn Error>> {
    let stamp = db::FileStamp::read(path)?;
    if let Some(attacks) = db::attacks(db, file_id, stamp)? {
        return Ok(attacks);
    }
    Ok(measure_and_save(db, file_id, stamp, path, &mut |_| {})?.attacks)
}

/// The waveform of a sample of the database: the cached one if the file has
/// not changed since, otherwise computed now and cached.
pub fn peaks(
    db: &Connection,
    file_id: i64,
    path: &Path,
) -> Result<Vec<waveform::Peak>, Box<dyn Error>> {
    let stamp = db::FileStamp::read(path)?;
    if let Some(peaks) = db::waveform(db, file_id, stamp)? {
        return Ok(peaks);
    }
    Ok(measure_and_save(db, file_id, stamp, path, &mut |_| {})?.peaks)
}

/// The finest waveform of a sample of the database, the one the interface
/// draws: its finer peaks when it has some (see `waveform::DETAIL_SECONDS`),
/// else its peaks; the cached ones if the file has not changed since,
/// otherwise computed now and cached, `progress` told how far the decoding
/// is (see `waveform::measure_telling`).
pub fn detailed_peaks(
    db: &Connection,
    file_id: i64,
    path: &Path,
    progress: &mut dyn FnMut(Option<f64>),
) -> Result<Vec<waveform::Peak>, Box<dyn Error>> {
    let stamp = db::FileStamp::read(path)?;
    if let Some(detail) = db::detail(db, file_id, stamp)? {
        if let Some(detail) = detail {
            return Ok(detail);
        }
        if let Some(peaks) = db::waveform(db, file_id, stamp)? {
            return Ok(peaks);
        }
    }
    let measured = measure_and_save(db, file_id, stamp, path, progress)?;
    Ok(measured.detail.unwrap_or(measured.peaks))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{
        TempDir, collections_of, encode, memory_db, put_in, write_sound, write_wav,
    };
    use std::fs;

    #[test]
    fn moving_a_sample_keeps_its_id_and_collections() {
        let dir = TempDir::new();
        let (old, new) = (
            dir.path().join("kick.wav"),
            dir.path().join("drums/kick.wav"),
        );
        write_wav(&old);
        fs::create_dir(new.parent().unwrap()).unwrap();
        let db = memory_db();
        let id = db::save(&db, &read_info(&old).unwrap()).unwrap();
        put_in(&db, id, "drums");

        move_sample(&db, &old, &new).unwrap();
        assert!(!old.exists() && new.is_file());
        assert_eq!(db::file_id(&db, &old).unwrap(), None);
        assert_eq!(db::file_id(&db, &new).unwrap(), Some(id));
        assert_eq!(collections_of(&db, id), ["drums"]);
    }

    #[test]
    fn moving_a_sample_never_overwrites_a_file() {
        let dir = TempDir::new();
        let (old, new) = (dir.path().join("a.wav"), dir.path().join("b.wav"));
        write_wav(&old);
        fs::write(&new, b"not to be lost").unwrap();
        let db = memory_db();
        let id = db::save(&db, &read_info(&old).unwrap()).unwrap();

        assert!(move_sample(&db, &old, &new).is_err());
        assert!(old.is_file());
        assert_eq!(fs::read(&new).unwrap(), b"not to be lost");
        assert_eq!(db::file_id(&db, &old).unwrap(), Some(id));
    }

    #[test]
    fn a_failed_move_leaves_the_database_alone() {
        let dir = TempDir::new();
        let (old, new) = (dir.path().join("a.wav"), dir.path().join("missing/a.wav"));
        write_wav(&old);
        let db = memory_db();
        let id = db::save(&db, &read_info(&old).unwrap()).unwrap();

        // The destination folder does not exist: the rename fails.
        assert!(move_sample(&db, &old, &new).is_err());
        assert!(old.is_file());
        assert_eq!(db::file_id(&db, &old).unwrap(), Some(id));
    }

    #[test]
    fn which_files_are_samples() {
        assert!(is_audio(Path::new("/lib/kick.WAV")));
        assert!(is_audio(Path::new("/lib/pad.aiff")));
        assert!(!is_audio(Path::new("/lib/notes.txt")));
        assert!(!is_audio(Path::new("/lib/kick")));
        // Left by macOS next to `kick.wav`.
        assert!(!is_audio(Path::new("/lib/._kick.wav")));

        let roots = [PathBuf::from("/lib"), PathBuf::from("/disk/.samples")];
        assert!(is_hidden_below(
            Path::new("/lib/.Trash-1000/kick.wav"),
            &roots
        ));
        assert!(is_hidden_below(
            Path::new("/lib/drums/.kick.wav.part"),
            &roots
        ));
        assert!(!is_hidden_below(Path::new("/lib/drums/kick.wav"), &roots));
        // A scanned folder may itself be hidden: only what lies below counts.
        assert!(!is_hidden_below(
            Path::new("/disk/.samples/kick.wav"),
            &roots
        ));
        // Outside every scanned folder: not this function's concern.
        assert!(!is_hidden_below(
            Path::new("/elsewhere/.x/kick.wav"),
            &roots
        ));
    }

    #[test]
    fn scanning_counts_first_then_reports_each_file() {
        let dir = TempDir::new();
        write_wav(&dir.path().join("a.wav"));
        write_wav(&dir.path().join("drums/b.wav"));
        fs::write(dir.path().join("broken.wav"), "not a sound").unwrap();
        fs::write(dir.path().join("notes.txt"), "not audio").unwrap();
        let mut db = memory_db();

        let mut calls = Vec::new();
        let scan = scan(&mut db, dir.path(), &mut |done, total| {
            calls.push((done, total))
        })
        .unwrap();
        // Every audio file, readable or not, the total known from the start.
        assert_eq!(calls, [(1, 3), (2, 3), (3, 3)]);
        assert_eq!(scan.folder, dir.path());
        assert_eq!((scan.samples.len(), scan.unreadable), (2, 1));
        assert_eq!(db::folders(&db).unwrap(), [dir.path().to_path_buf()]);
    }

    #[test]
    fn scanning_a_file_is_refused() {
        let dir = TempDir::new();
        let file = dir.path().join("a.wav");
        write_wav(&file);
        assert!(scan(&mut memory_db(), &file, &mut |_, _| {}).is_err());
    }

    #[test]
    fn indexing_saves_beyond_one_batch() {
        let dir = TempDir::new();
        // More than two batches: the last one, incomplete, is saved too.
        let count = 2 * SAVE_BATCH + 50;
        for i in 0..count {
            write_sound(&dir.path().join(format!("{i:04}.wav")), 1, &[0; 10]);
        }
        let db = memory_db();
        let (samples, unreadable) = index(&db, dir.path(), &mut |_| {});
        assert_eq!((samples.len(), unreadable), (count, 0));
        assert_eq!(db::all_files(&db).unwrap().len(), count);
    }

    #[test]
    fn a_folder_on_an_unplugged_disk_can_still_be_removed() {
        let dir = TempDir::new();
        let disk = dir.path().join("disk");
        write_wav(&disk.join("kick.wav"));
        let mut db = memory_db();
        scan(&mut db, &disk, &mut |_, _| {}).unwrap();
        fs::remove_dir_all(&disk).unwrap();

        // The path no longer resolves: taken as given.
        assert_eq!(remove_folder(&mut db, &disk).unwrap(), 1);
        assert!(db::folders(&db).unwrap().is_empty());
    }

    /// `Packs` scanned, `kick.wav` (in a collection) and `deep/snare.wav`.
    fn packs(db: &mut Connection, dir: &TempDir) -> (PathBuf, i64) {
        let old = dir.path().join("Packs");
        write_wav(&old.join("kick.wav"));
        write_wav(&old.join("deep").join("snare.wav"));
        scan(db, &old, &mut |_, _| {}).unwrap();
        let id = db::file_id(db, &old.join("kick.wav")).unwrap().unwrap();
        put_in(db, id, "drums");
        (old, id)
    }

    #[test]
    fn a_folder_renamed_is_located_with_its_collections() {
        let dir = TempDir::new();
        let mut db = memory_db();
        let (old, id) = packs(&mut db, &dir);
        // Scanned on its own too, and switched off: it follows, still off.
        db::add_folder(&db, &old.join("deep")).unwrap();
        db::set_folder_enabled(&db, &old.join("deep"), false).unwrap();
        // Its name starts alike, but it is another folder.
        let alike = dir.path().join("Packs 2");
        write_wav(&alike.join("hat.wav"));
        scan(&mut db, &alike, &mut |_, _| {}).unwrap();
        let new = dir.path().join("Sounds");
        fs::rename(&old, &new).unwrap();

        let located = locate_folder(&mut db, &old, &new).unwrap();
        assert_eq!(
            located,
            Located {
                folder: new.clone(),
                found: 2,
                missing: 0
            }
        );
        assert_eq!(
            db::folders(&db).unwrap(),
            [alike.clone(), new.clone(), new.join("deep")]
        );
        assert_eq!(db::disabled_folders(&db).unwrap(), [new.join("deep")]);
        assert_eq!(db::file_id(&db, &new.join("kick.wav")).unwrap(), Some(id));
        assert_eq!(collections_of(&db, id), ["drums"]);
        assert_eq!(db::files_under(&db, &alike).unwrap().len(), 1);
        assert!(db::files_under(&db, &old).unwrap().is_empty());
    }

    #[test]
    fn a_folder_renamed_is_guessed_from_the_folders_beside_it() {
        let dir = TempDir::new();
        let mut db = memory_db();
        let (old, _) = packs(&mut db, &dir);
        assert_eq!(renamed_folders(&db).unwrap(), []);
        // Beside it, a folder of other sounds and a file.
        write_wav(&dir.path().join("Other").join("tom.wav"));
        write_wav(&dir.path().join("kick.wav"));
        let new = dir.path().join("Sounds");
        fs::rename(&old, &new).unwrap();
        let guessed = Renamed {
            folder: old.clone(),
            to: new.clone(),
        };
        assert_eq!(renamed_folders(&db).unwrap(), [guessed]);

        // A copy of it: nothing tells which one it became.
        let copy = dir.path().join("Copy");
        write_wav(&copy.join("kick.wav"));
        write_wav(&copy.join("deep").join("snare.wav"));
        assert_eq!(renamed_folders(&db).unwrap(), []);
        // The copy is a folder of the library: it is the other one.
        db::add_folder(&db, &copy).unwrap();
        assert_eq!(renamed_folders(&db).unwrap().len(), 1);

        locate_folder(&mut db, &old, &new).unwrap();
        assert_eq!(renamed_folders(&db).unwrap(), []);
        // Gone with nothing in its place: an unplugged disk.
        fs::remove_dir_all(&new).unwrap();
        assert_eq!(renamed_folders(&db).unwrap(), []);
    }

    #[test]
    fn a_folder_located_says_how_many_samples_are_missing() {
        let dir = TempDir::new();
        let mut db = memory_db();
        let (old, _) = packs(&mut db, &dir);
        let new = dir.path().join("Sounds");
        fs::rename(&old, &new).unwrap();
        fs::remove_file(new.join("deep").join("snare.wav")).unwrap();
        let located = locate_folder(&mut db, &old, &new).unwrap();
        assert_eq!((located.found, located.missing), (1, 1));
    }

    #[test]
    fn a_folder_is_not_located_at_the_wrong_place() {
        let dir = TempDir::new();
        let mut db = memory_db();
        let (old, id) = packs(&mut db, &dir);
        write_wav(&old.join("hat.wav"));
        index(&db, &old, &mut |_| {});
        // Still there.
        let new = dir.path().join("Sounds");
        write_wav(&new.join("kick.wav"));
        assert!(locate_folder(&mut db, &old, &new).is_err());

        fs::remove_dir_all(&old).unwrap();
        // One of its three samples only, a folder without any, none at all.
        let other = dir.path().join("Other");
        write_wav(&other.join("tom.wav"));
        for wrong in [&new, &other, &dir.path().join("nowhere")] {
            assert!(locate_folder(&mut db, &old, wrong).is_err());
        }
        // The folder it was in, though its samples would be there.
        for name in ["kick.wav", "hat.wav"] {
            write_wav(&dir.path().join(name));
        }
        assert!(locate_folder(&mut db, &old, dir.path()).is_err());
        // Already followed, itself or with the folder holding it.
        for name in ["hat.wav", "deep/snare.wav"] {
            write_wav(&new.join(name));
        }
        scan(&mut db, &new, &mut |_, _| {}).unwrap();
        assert!(locate_folder(&mut db, &old, &new).is_err());
        // Not a scanned folder.
        assert!(locate_folder(&mut db, &other, &new).is_err());

        assert_eq!(db::file_id(&db, &old.join("kick.wav")).unwrap(), Some(id));
        assert_eq!(collections_of(&db, id), ["drums"]);
    }

    #[test]
    fn a_converted_copy_gets_the_collections() {
        if convert::ffmpeg().is_none() {
            eprintln!("ffmpeg not found: conversion not tested");
            return;
        }
        let dir = TempDir::new();
        // Already mono: "mono" is ignored, and not added to the name.
        let source = dir.path().join("kick.wav");
        write_wav(&source);
        let db = memory_db();
        let id = db::save(&db, &read_info(&source).unwrap()).unwrap();
        put_in(&db, id, "drums");
        put_in(&db, id, "set");

        let options = convert::Options {
            format: "flac".to_string(),
            bits: None,
            mp3_bitrate: 320,
            ogg_quality: 8,
            mono: true,
        };
        let copy = convert_sample(&db, &source, &options).unwrap();
        assert_eq!(copy, dir.path().join("kick.flac"));
        let copy_id = db::file_id(&db, &copy).unwrap().unwrap();
        assert_eq!(collections_of(&db, copy_id), ["drums", "set"]);
    }

    /// A second in three slices, two beats at 120 (see `rex::tests`).
    fn rex_loop(dir: &TempDir) -> PathBuf {
        let path = dir.path().join("Break.rex");
        fs::write(
            &path,
            rex::tests::rex_file(120_000, &[11_025, 11_025, 22_050]),
        )
        .unwrap();
        path
    }

    #[test]
    fn a_rex_is_its_slices_end_to_end_cut_where_they_start() {
        let dir = TempDir::new();
        let path = rex_loop(&dir);
        assert!(is_audio(&path));
        // The length without the silence padding each slice in the file.
        let info = read_info(&path).unwrap();
        assert_eq!(info.duration_secs, Some(1.0));
        assert_eq!(
            (info.sample_rate, info.channels, info.bits),
            (Some(44_100), Some(1), Some(16))
        );
        assert_eq!(decoder(&path).unwrap().count(), 44_100);
        let regions = waveform::measure(&path).unwrap().attacks;
        assert_eq!(regions, [0.25, 0.5]);

        // A loop, at the tempo the file says.
        let db = memory_db();
        db::save(&db, &info).unwrap();
        let found = db::search(&db, &[], &[], false, None).unwrap();
        assert_eq!(
            (found[0].bpm, found[0].bpm_source),
            (Some(120), Some(analysis::Source::File))
        );
        assert_eq!(
            (found[0].looped, found[0].loop_source),
            (true, Some(analysis::Source::File))
        );
        assert_eq!(tempo_methods(&path).unwrap().file, Some(120));
    }

    #[test]
    fn a_rex2_is_listed_without_its_sound_being_read() {
        let dir = TempDir::new();
        let path = dir.path().join("Break.rx2");
        // Sound that cannot be decoded: its headers are enough for a scan.
        let file = rex::tests::rx2_file(
            120_000,
            &[(0, 22_050), (22_050, 22_050)],
            (2, 3, 44_100),
            &[0; 20_000],
        );
        fs::write(&path, file).unwrap();
        assert!(is_audio(&path));
        let info = read_info(&path).unwrap();
        assert_eq!(info.duration_secs, Some(1.0));
        assert_eq!(
            (
                info.sample_rate,
                info.channels,
                info.bits,
                info.codec.as_deref()
            ),
            (Some(44_100), Some(2), Some(16), Some("dwop"))
        );
        assert_eq!(info.acid.unwrap().beats, 2);
        assert!(decoder(&path).is_err());
        assert!(waveform::measure(&path).is_err());
    }

    #[test]
    fn ffmpeg_is_given_a_rex_without_its_padding() {
        if convert::ffmpeg().is_none() {
            eprintln!("ffmpeg not found: conversion of a .rex not tested");
            return;
        }
        let dir = TempDir::new();
        let path = rex_loop(&dir);
        // The second slice, which holds 2 on every frame: cut from the file
        // itself, it would start with the first slice's padding.
        let region = dir.path().join("region.wav");
        convert::cut(&path, 0.25, 0.5, &region, Some(16)).unwrap();
        let samples: Vec<f32> = decoder(&region).unwrap().collect();
        assert_eq!(samples.len(), 11_025);
        assert!(
            samples.iter().all(|s| *s == 2.0 / 32_768.0),
            "{:?}",
            &samples[..4]
        );

        let options = convert::Options {
            format: "wav".to_string(),
            bits: None,
            mp3_bitrate: 320,
            ogg_quality: 8,
            mono: false,
        };
        let copy = convert::convert(&path, &options, Some(16)).unwrap();
        assert_eq!(copy, dir.path().join("Break.wav"));
        assert_eq!(read_info(&copy).unwrap().duration_secs, Some(1.0));
    }

    /// 2.4 s of silence named for 90 BPM: its length says 100 (4 beats).
    fn loop_90(dir: &TempDir) -> PathBuf {
        let path = dir.path().join("Loop 90BPM.wav");
        write_sound(&path, 1, &vec![0; 105_840]);
        path
    }

    #[test]
    fn each_tempo_method_on_its_own() {
        let dir = TempDir::new();
        let path = loop_90(&dir);
        let methods = tempo_methods(&path).unwrap();
        assert_eq!(
            (methods.name, methods.file, methods.length),
            (Some(90), None, Some(100))
        );

        let db = memory_db();
        let id = db::save(&db, &read_info(&path).unwrap()).unwrap();
        assert_eq!(detect_tempo(&db, id, &path, "name").unwrap(), Some(90));
        assert_eq!(detect_tempo(&db, id, &path, "length").unwrap(), Some(100));
        assert_eq!(detect_tempo(&db, id, &path, "file").unwrap(), None);
        assert!(detect_tempo(&db, id, &path, "guess").is_err());
    }

    #[test]
    fn detecting_from_the_sound_caches_the_waveform() {
        let dir = TempDir::new();
        let path = loop_90(&dir);
        let db = memory_db();
        let id = db::save(&db, &read_info(&path).unwrap()).unwrap();
        let stamp = db::FileStamp::read(&path).unwrap();
        assert!(!db::has_waveform(&db, id, stamp).unwrap());
        // Silence has no pulse.
        assert_eq!(detect_tempo(&db, id, &path, "sound").unwrap(), None);
        assert!(db::has_waveform(&db, id, stamp).unwrap());
    }

    #[test]
    fn the_timbre_is_stored_with_the_waveform() {
        let dir = TempDir::new();
        let db = memory_db();
        let tone = dir.path().join("tone.wav");
        let samples: Vec<i16> = (0..44_100)
            .map(|i| (8000.0 * (i as f32 * 0.0627).sin()) as i16)
            .collect();
        write_sound(&tone, 1, &samples);
        let silent = dir.path().join("silent.wav");
        write_wav(&silent);
        let tone_id = db::save(&db, &read_info(&tone).unwrap()).unwrap();
        let silent_id = db::save(&db, &read_info(&silent).unwrap()).unwrap();
        assert_eq!(db::timbre(&db, tone_id).unwrap(), None);
        update_waveform(&db, tone_id, &tone).unwrap();
        update_waveform(&db, silent_id, &silent).unwrap();
        let timbre = db::timbre(&db, tone_id).unwrap().unwrap();
        assert!(timbre.0[timbre::FLATNESS] < 0.1);
        assert_eq!(db::timbre(&db, silent_id).unwrap(), None);
    }

    #[test]
    fn peaks_come_from_the_cache_until_the_file_changes() {
        let dir = TempDir::new();
        let path = dir.path().join("kick.wav");
        write_wav(&path);
        let db = memory_db();
        let id = db::save(&db, &read_info(&path).unwrap()).unwrap();
        assert_eq!(peaks(&db, id, &path).unwrap().len(), 1024);

        // A cached waveform that could not come from the file: read back as
        // it is, so the file was not decoded again.
        let stamp = db::FileStamp::read(&path).unwrap();
        let marked = vec![(-1.0, 1.0); 3];
        db::save_waveform(&db, id, stamp, &marked, waveform::Measures::default()).unwrap();
        assert_eq!(peaks(&db, id, &path).unwrap(), marked);

        // Another size: the cache is stale, the file decoded again.
        write_sound(&path, 1, &[0; 20]);
        assert_eq!(peaks(&db, id, &path).unwrap(), vec![(0.0, 0.0); 20]);
    }

    /// One second of stereo at 44.1 kHz, then encoded with ffmpeg as
    /// `name`; `None` when ffmpeg is not installed.
    fn encoded(dir: &TempDir, name: &str, args: &[&str]) -> Option<SampleInfo> {
        let source = dir.path().join("source.wav");
        let samples: Vec<i16> = (0..88_200).map(|i| ((i % 200) * 100) as i16).collect();
        write_sound(&source, 2, &samples);
        let target = dir.path().join(name);
        encode(&source, &target, args).then(|| read_info(&target).unwrap())
    }

    #[test]
    fn every_format_read_without_decoding() {
        let dir = TempDir::new();
        let formats: [(&str, &[&str], &str, Option<u32>); 4] = [
            ("a.aiff", &["-c:a", "pcm_s24be"], "pcm_s24be", Some(24)),
            (
                "a.flac",
                &[
                    "-c:a",
                    "flac",
                    "-sample_fmt",
                    "s32",
                    "-bits_per_raw_sample",
                    "24",
                ],
                "flac",
                Some(24),
            ),
            // Lossy: no bit depth.
            (
                "a.mp3",
                &["-c:a", "libmp3lame", "-b:a", "192k"],
                "mp3",
                None,
            ),
            ("a.ogg", &["-c:a", "libvorbis", "-q:a", "5"], "vorbis", None),
        ];
        for (name, args, codec, bits) in formats {
            let Some(info) = encoded(&dir, name, args) else {
                continue;
            };
            assert_eq!(info.codec.as_deref(), Some(codec), "{name}");
            assert_eq!(info.bits, bits, "{name}");
            assert_eq!(
                (info.channels, info.sample_rate),
                (Some(2), Some(44_100)),
                "{name}"
            );
            let seconds = info.duration_secs.unwrap();
            // Lossy too, without the encoder's delay and padding; symphonia
            // counts one frame too many in an AIFF.
            assert!((1.0..=1.001).contains(&seconds), "{name}: {seconds} s");
        }
    }
}

/// Reading damaged, odd or tiny files: never a panic, at worst an error.
#[cfg(test)]
mod reading_tests {
    use super::*;
    use crate::test_support::{TempDir, memory_db, write_sound, write_wav};
    use std::fs;
    use std::panic::{AssertUnwindSafe, catch_unwind};

    /// A `fmt ` chunk's body; byte rate and block align worked out from the
    /// others, wrapping, so that absurd values can be written.
    fn fmt(format: u16, channels: u16, rate: u32, bits: u16) -> Vec<u8> {
        let align = channels.wrapping_mul(bits / 8);
        let mut body = Vec::new();
        body.extend(format.to_le_bytes());
        body.extend(channels.to_le_bytes());
        body.extend(rate.to_le_bytes());
        body.extend(rate.wrapping_mul(u32::from(align)).to_le_bytes());
        body.extend(align.to_le_bytes());
        body.extend(bits.to_le_bytes());
        body
    }

    /// Quarters of a second of a 441 Hz sine at half volume, made with Apple's
    /// `afconvert`: ffmpeg writes none of the three this way.
    #[test]
    fn apple_s_files_are_read_and_decoded() {
        let files = [
            ("aac.caf", "aac", 44_100, None),
            ("alac.caf", "alac", 48_000, Some(16)),
            // 44,100 in the M4A's own header.
            ("alac-48k.m4a", "alac", 48_000, Some(16)),
        ];
        for (name, codec, rate, bits) in files {
            let path = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("tests")
                .join("sounds")
                .join(name);
            let info = read_info(&path).unwrap_or_else(|error| panic!("{name}: {error}"));
            assert_eq!(info.codec.as_deref(), Some(codec), "{name}");
            assert_eq!((info.sample_rate, info.bits), (Some(rate), bits), "{name}");
            let seconds = info.duration_secs.unwrap();
            assert!((0.249..0.251).contains(&seconds), "{name}: {seconds} s");

            let sound = decoder(&path).unwrap_or_else(|error| panic!("{name}: {error}"));
            assert_eq!(rodio::Source::sample_rate(&sound).get(), rate, "{name}");
            let samples: Vec<f32> = sound.collect();
            let highest = samples.iter().fold(0.0_f32, |high, s| high.max(s.abs()));
            assert!((0.45..0.6).contains(&highest), "{name}: {highest}");
            // The file gives its true rate to the decoder too: the sine
            // crosses zero 882 times a second.
            let middle = &samples[2048..2048 + rate as usize / 10];
            let crossings = middle.windows(2).filter(|w| (w[0] < 0.0) != (w[1] < 0.0));
            assert!((86..=90).contains(&crossings.count()), "{name}");
        }
    }

    /// As in some of Apple's loops: no channel described, room for one.
    #[test]
    fn a_caf_whose_channel_layout_is_too_long_is_read() {
        let dir = TempDir::new();
        let path = dir.path().join("layout.caf");
        let mut bytes = b"caff\0\x01\0\0".to_vec();
        let mut chunk = |id: &[u8], body: &[u8]| {
            bytes.extend(id);
            bytes.extend((body.len() as u64).to_be_bytes());
            bytes.extend(body);
        };
        let mut description = 44_100_f64.to_be_bytes().to_vec();
        description.extend(b"lpcm");
        // Integers, high byte first: 4 bytes and 1 frame a packet, 2 channels.
        for value in [0_u32, 4, 1, 2, 16] {
            description.extend(value.to_be_bytes());
        }
        chunk(b"desc", &description);
        let mut layout = vec![0; 32];
        layout[..4].copy_from_slice(&0x0065_0002_u32.to_be_bytes());
        layout[7] = 3;
        chunk(b"chan", &layout);
        let mut sound = vec![0; 4];
        sound.extend(0x4000_4000_u32.to_be_bytes().repeat(4_410));
        chunk(b"data", &sound);
        fs::write(&path, &bytes).unwrap();

        let info = read_info(&path).unwrap();
        assert_eq!((info.channels, info.bits), (Some(2), Some(16)));
        let sound: Vec<f32> = decoder(&path).unwrap().collect();
        assert_eq!(sound.len(), 8_820);
        assert!(sound.iter().all(|sample| (sample - 0.5).abs() < 0.001));
    }

    /// symphonia counts an AIFF's sound 8 bytes too long, and played what
    /// follows it as sound.
    #[test]
    fn an_aiff_ends_where_its_sound_does() {
        let dir = TempDir::new();
        let path = dir.path().join("marked.aif");
        let mut body = b"AIFF".to_vec();
        let mut chunk = |id: &[u8], content: &[u8]| {
            body.extend(id);
            body.extend((content.len() as u32).to_be_bytes());
            body.extend(content);
            body.resize(body.len().next_multiple_of(2), 0);
        };
        // An odd size, padded: the walk goes on at the right byte.
        chunk(b"NAME", b"pad");
        let mut common = 1_u16.to_be_bytes().to_vec();
        common.extend(1_000_u32.to_be_bytes());
        common.extend(16_u16.to_be_bytes());
        // 44,100 Hz, as an 80-bit float.
        common.extend([0x40, 0x0e, 0xac, 0x44, 0, 0, 0, 0, 0, 0]);
        chunk(b"COMM", &common);
        let mut sound = vec![0; 8];
        sound.extend(0x4000_u16.to_be_bytes().repeat(1_000));
        chunk(b"SSND", &sound);
        chunk(b"ANNO", &[0x7f; 64]);
        let mut bytes = b"FORM".to_vec();
        bytes.extend((body.len() as u32).to_be_bytes());
        bytes.extend(body);
        fs::write(&path, bytes).unwrap();

        let sound: Vec<f32> = decoder(&path).unwrap().collect();
        assert_eq!(sound.len(), 1_000);
        assert!(sound.iter().all(|sample| (sample - 0.5).abs() < 0.001));
        let duration = read_info(&path).unwrap().duration_secs.unwrap();
        assert!((duration - 1_000.0 / 44_100.0).abs() < 1e-9, "{duration}");
    }

    /// Cut anywhere in its headers, or with any of their bytes damaged, an
    /// AAC in a CAF is at worst refused: symphonia alone asked for more memory
    /// than there is, which ends the program.
    #[test]
    fn a_damaged_caf_never_panics() {
        let dir = TempDir::new();
        let path = dir.path().join("damaged.caf");
        let whole = include_bytes!("../tests/sounds/aac.caf");
        for at in 0..400 {
            fs::write(&path, &whole[..at]).unwrap();
            let _ = read_info(&path);
            // The top bit too: a negative size is met on its own path.
            for damage in [0xff, 0x7f, 0x01] {
                let mut damaged = whole.to_vec();
                damaged[at] ^= damage;
                fs::write(&path, &damaged).unwrap();
                let _ = read_info(&path);
            }
        }
    }

    /// A RIFF/WAVE file of the given chunks, each padded to an even size.
    fn riff(chunks: &[(&[u8; 4], Vec<u8>)]) -> Vec<u8> {
        let mut bytes = b"RIFF\0\0\0\0WAVE".to_vec();
        for (id, body) in chunks {
            bytes.extend(*id);
            bytes.extend((body.len() as u32).to_le_bytes());
            bytes.extend(body);
            if body.len() % 2 == 1 {
                bytes.push(0);
            }
        }
        let size = (bytes.len() - 8) as u32;
        bytes[4..8].copy_from_slice(&size.to_le_bytes());
        bytes
    }

    fn pcm16(samples: &[i16]) -> Vec<u8> {
        samples.iter().flat_map(|s| s.to_le_bytes()).collect()
    }

    /// A stereo WAV carrying a LIST/INFO and an acid chunk, as sample packs
    /// write them.
    fn rich_wav(frames: usize) -> Vec<u8> {
        let mut info = b"INFO".to_vec();
        for (id, text) in [(b"INAM", &b"Kick 01\0"[..]), (b"IGNR", b"Dub\0")] {
            info.extend(id);
            info.extend((text.len() as u32).to_le_bytes());
            info.extend(text);
            if text.len() % 2 == 1 {
                info.push(0);
            }
        }
        let mut acid = Vec::new();
        acid.extend(2u32.to_le_bytes());
        acid.extend(57u16.to_le_bytes());
        acid.extend([0u8; 6]);
        acid.extend(8u32.to_le_bytes());
        acid.extend([4, 0, 4, 0]);
        acid.extend(120f32.to_le_bytes());
        let samples: Vec<i16> = (0..frames * 2)
            .map(|i| (i as i16).wrapping_mul(997))
            .collect();
        riff(&[
            (b"fmt ", fmt(1, 2, 44_100, 16)),
            (b"LIST", info),
            (b"acid", acid),
            (b"data", pcm16(&samples)),
        ])
    }

    /// Runs every reader on `path`; the name of each one that panicked.
    fn panicking_readers(path: &Path) -> Vec<&'static str> {
        let mut panicked = Vec::new();
        let mut check = |name, run: &dyn Fn()| {
            if catch_unwind(AssertUnwindSafe(run)).is_err() {
                panicked.push(name);
            }
        };
        check("read_info", &|| drop(read_info(path)));
        check("waveform::compute", &|| drop(waveform::compute(path)));
        check("acid::read", &|| drop(acid::read(path)));
        check("info::file_tags", &|| drop(info::file_tags(path)));
        panicked
    }

    /// A small deterministic generator (xorshift): the same bytes at each run.
    struct Random(u64);

    impl Random {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0
        }
    }

    #[test]
    fn the_rich_wav_reads_whole() {
        let dir = TempDir::new();
        let path = dir.path().join("rich.wav");
        fs::write(&path, rich_wav(300)).unwrap();
        let info = read_info(&path).unwrap();
        assert_eq!((info.channels, info.sample_rate), (Some(2), Some(44_100)));
        assert_eq!(info.acid.unwrap().root.as_deref(), Some("A"));
        assert_eq!(waveform::compute(&path).unwrap().0.len(), 300);
        assert!(info::file_tags(&path).contains(&("Genre".to_string(), "Dub".to_string())));
    }

    #[test]
    fn no_prefix_of_a_wav_makes_a_reader_panic() {
        let dir = TempDir::new();
        let path = dir.path().join("cut.wav");
        let whole = rich_wav(50);
        let mut failures = Vec::new();
        for length in 0..=whole.len() {
            fs::write(&path, &whole[..length]).unwrap();
            let panicked = panicking_readers(&path);
            if !panicked.is_empty() {
                failures.push((length, panicked));
            }
        }
        assert!(failures.is_empty(), "panics at lengths: {failures:?}");
    }

    /// Expected: a sample rate of 0 is an error, not a panic in symphonia.
    #[test]
    fn no_corrupted_header_makes_a_reader_panic() {
        let dir = TempDir::new();
        let path = dir.path().join("corrupt.wav");
        let whole = rich_wav(50);
        // Only the headers: the sound itself is any bytes anyway.
        let header = whole.len() - 50 * 4;
        let mut random = Random(0x5eed);
        let mut failures = Vec::new();
        for round in 0..1500 {
            let mut bytes = whole.clone();
            for _ in 0..1 + random.next() % 3 {
                let at = (random.next() % header as u64) as usize;
                if random.next().is_multiple_of(2) {
                    bytes[at] = random.next() as u8;
                } else {
                    // A whole field at once: sizes, rates and counts are
                    // 32 bits, and their edge values are the ones that bite.
                    let at = at.min(header - 4) & !1;
                    let value = [0, 1, u32::MAX, random.next() as u32][random.next() as usize % 4];
                    bytes[at..at + 4].copy_from_slice(&value.to_le_bytes());
                }
            }
            fs::write(&path, &bytes).unwrap();
            let panicked = panicking_readers(&path);
            if !panicked.is_empty() {
                failures.push((round, panicked));
            }
        }
        assert!(failures.is_empty(), "panics in rounds: {failures:?}");
    }

    /// Expected: a sample rate of 0 is an error, not a panic in symphonia.
    #[test]
    fn absurd_fmt_values_are_refused_or_read_without_panic() {
        let dir = TempDir::new();
        let path = dir.path().join("absurd.wav");
        let data = pcm16(&[1000; 64]);
        let cases = [
            ("no channel", fmt(1, 0, 44_100, 16)),
            ("no sample rate", fmt(1, 1, 0, 16)),
            ("no bits", fmt(1, 1, 44_100, 0)),
            ("7 bits", fmt(1, 1, 44_100, 7)),
            ("65535 channels", fmt(1, u16::MAX, 44_100, 16)),
            ("highest rate", fmt(1, 1, u32::MAX, 16)),
            ("unknown format", fmt(0x1234, 1, 44_100, 16)),
            ("float of 16 bits", fmt(3, 1, 44_100, 16)),
            ("fmt too short", fmt(1, 1, 44_100, 16)[..10].to_vec()),
        ];
        let mut failures = Vec::new();
        for (name, body) in cases {
            fs::write(&path, riff(&[(b"fmt ", body), (b"data", data.clone())])).unwrap();
            let panicked = panicking_readers(&path);
            if !panicked.is_empty() {
                failures.push((name, panicked));
            }
        }
        assert!(failures.is_empty(), "{failures:?}");
    }

    /// An AIFF of 16-bit mono frames; `rate` is the 80-bit extended float
    /// of the COMM chunk.
    fn aiff(rate: [u8; 10], samples: &[i16]) -> Vec<u8> {
        let mut comm = Vec::new();
        comm.extend(1u16.to_be_bytes());
        comm.extend((samples.len() as u32).to_be_bytes());
        comm.extend(16u16.to_be_bytes());
        comm.extend(rate);
        let mut ssnd = vec![0u8; 8];
        ssnd.extend(samples.iter().flat_map(|s| s.to_be_bytes()));
        let mut bytes = b"FORM\0\0\0\0AIFF".to_vec();
        for (id, body) in [(b"COMM", comm), (b"SSND", ssnd)] {
            bytes.extend(id);
            bytes.extend((body.len() as u32).to_be_bytes());
            bytes.extend(body);
        }
        let size = (bytes.len() - 8) as u32;
        bytes[4..8].copy_from_slice(&size.to_be_bytes());
        bytes
    }

    /// Expected: a sample rate of 0 is an error, not a panic in symphonia.
    #[test]
    fn an_aiff_with_no_sample_rate_does_not_panic() {
        let dir = TempDir::new();
        let path = dir.path().join("rate.aiff");
        let rate_44100 = [0x40, 0x0e, 0xac, 0x44, 0, 0, 0, 0, 0, 0];
        fs::write(&path, aiff(rate_44100, &[1000; 64])).unwrap();
        assert_eq!(read_info(&path).unwrap().sample_rate, Some(44_100));
        fs::write(&path, aiff([0; 10], &[1000; 64])).unwrap();
        assert!(panicking_readers(&path).is_empty());
    }

    #[test]
    fn a_length_read_is_never_infinite_nor_negative() {
        let dir = TempDir::new();
        let path = dir.path().join("rate.wav");
        for rate in [1, 8_000, u32::MAX] {
            fs::write(
                &path,
                riff(&[(b"fmt ", fmt(1, 1, rate, 16)), (b"data", pcm16(&[1; 64]))]),
            )
            .unwrap();
            // A length that is not a number would reach the database and
            // the page (JSON has no infinity).
            if let Ok(info) = read_info(&path)
                && let Some(seconds) = info.duration_secs
            {
                assert!(
                    seconds.is_finite() && seconds >= 0.0,
                    "{rate} Hz: {seconds}"
                );
            }
        }
    }

    #[test]
    fn an_empty_file_is_refused() {
        let dir = TempDir::new();
        let path = dir.path().join("empty.wav");
        fs::write(&path, b"").unwrap();
        assert!(read_info(&path).is_err());
        assert!(waveform::compute(&path).is_err());
        assert_eq!(acid::read(&path), None);
        assert!(info::file_tags(&path).is_empty());
    }

    #[test]
    fn a_missing_file_is_refused() {
        let path = Path::new("/nonexistent/samplz/kick.wav");
        assert!(read_info(path).is_err());
        assert!(waveform::compute(path).is_err());
        assert_eq!(acid::read(path), None);
        assert!(info::file_tags(path).is_empty());
    }

    #[test]
    fn a_header_without_sound_reads_but_has_no_waveform() {
        let dir = TempDir::new();
        let path = dir.path().join("nothing.wav");
        write_sound(&path, 2, &[]);
        let info = read_info(&path).unwrap();
        assert_eq!(info.duration_secs.unwrap_or(0.0), 0.0);
        assert!(waveform::compute(&path).is_err());
    }

    #[test]
    fn a_truncated_wav_gives_the_sound_that_is_there() {
        let dir = TempDir::new();
        let path = dir.path().join("truncated.wav");
        // The header promises one second; 1000 frames are there.
        let mut bytes = riff(&[
            (b"fmt ", fmt(1, 1, 44_100, 16)),
            (b"data", pcm16(&[8000; 44_100])),
        ]);
        bytes.truncate(bytes.len() - 2 * (44_100 - 1000));
        fs::write(&path, bytes).unwrap();
        assert!(read_info(&path).is_ok());
        let (peaks, _) = waveform::compute(&path).unwrap();
        assert_eq!(peaks.len(), 1000);
    }

    #[test]
    fn a_stereo_wav_cut_in_the_middle_of_a_frame() {
        let dir = TempDir::new();
        let path = dir.path().join("half.wav");
        // 11 samples: 5 whole frames and a left sample alone.
        let mut bytes = riff(&[
            (b"fmt ", fmt(1, 2, 44_100, 16)),
            (b"data", pcm16(&[4000; 12])),
        ]);
        bytes.truncate(bytes.len() - 2);
        fs::write(&path, bytes).unwrap();
        if let Ok((peaks, _)) = waveform::compute(&path) {
            assert!((5..=6).contains(&peaks.len()), "{}", peaks.len());
        }
    }

    #[test]
    fn a_riff_size_that_lies_does_not_matter() {
        let dir = TempDir::new();
        let path = dir.path().join("liar.wav");
        let good = riff(&[
            (b"fmt ", fmt(1, 1, 44_100, 16)),
            (b"data", pcm16(&[2000; 100])),
        ]);
        for size in [0u32, 4, 1000, u32::MAX] {
            let mut bytes = good.clone();
            bytes[4..8].copy_from_slice(&size.to_le_bytes());
            fs::write(&path, bytes).unwrap();
            assert!(panicking_readers(&path).is_empty(), "RIFF size {size}");
        }
    }

    #[test]
    fn what_is_not_sound_is_refused_whatever_its_extension() {
        let dir = TempDir::new();
        let mut random = Random(42);
        let noise: Vec<u8> = (0..4096).map(|_| random.next() as u8).collect();
        for extension in AUDIO_EXTENSIONS {
            for (what, bytes) in [
                ("text", &b"just some notes, not a sound\n"[..]),
                ("noise", &noise[..]),
                ("a RIFF header alone", b"RIFF"),
            ] {
                let path = dir.path().join(format!("x.{extension}"));
                fs::write(&path, bytes).unwrap();
                assert!(panicking_readers(&path).is_empty(), "{what} as {extension}");
                if what != "noise" {
                    assert!(read_info(&path).is_err(), "{what} as {extension}");
                }
            }
        }
    }

    #[test]
    fn many_channels() {
        let dir = TempDir::new();
        for channels in [1u16, 2, 6, 8] {
            let path = dir.path().join(format!("{channels}.wav"));
            // Each channel at its own level: the peaks take the loudest.
            let samples: Vec<i16> = (0..44_100)
                .flat_map(|i| {
                    (0..channels).map(move |c| {
                        let level = 1000 * (c as i16 + 1);
                        if i % 2 == 0 { level } else { -level }
                    })
                })
                .collect();
            write_sound(&path, channels, &samples);
            let info = read_info(&path).unwrap();
            assert_eq!(info.channels, Some(u32::from(channels)));
            assert!((info.duration_secs.unwrap() - 1.0).abs() < 1e-9);
            let (peaks, measures) = waveform::compute(&path).unwrap();
            let loudest = 1000.0 * f32::from(channels) / 32_768.0;
            assert!(
                peaks
                    .iter()
                    .all(|&(low, high)| (high - loudest).abs() < 1e-3
                        && (low + loudest).abs() < 1e-3),
                "{channels} channels"
            );
            let peak_db = measures.peak_db.unwrap();
            assert!(
                (peak_db - 20.0 * f64::from(loudest).log10()).abs() < 0.05,
                "{peak_db}"
            );
        }
    }

    #[test]
    fn odd_paths_are_read() {
        let dir = TempDir::new();
        let names = [
            "été kick.wav",
            "Kick #1 (dry).wav",
            "🥁 snare.wav",
            "  spaced  .wav",
            // NFD: "e" then a combining acute accent, as HFS+ writes it.
            "cafe\u{301}.wav",
            "UPPER.WAV",
            "a.b.c.wav",
            // Windows takes no `"` in a name.
            if cfg!(windows) {
                "%20 & ; ' '.wav"
            } else {
                "%20 & ; ' \".wav"
            },
        ];
        for name in names {
            let path = dir.path().join("dossier ñ #2").join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, rich_wav(20)).unwrap();
            let info = read_info(&path).unwrap_or_else(|e| panic!("{name}: {e}"));
            assert_eq!(info.path, path);
            assert!(info.acid.is_some(), "{name}");
            assert!(waveform::compute(&path).is_ok(), "{name}");
            assert!(!info::file_tags(&path).is_empty(), "{name}");
        }
        // Every one indexed, none taken for unreadable.
        let (samples, unreadable) = index(&memory_db(), dir.path(), &mut |_| {});
        assert_eq!((samples.len(), unreadable), (names.len(), 0));
    }

    #[test]
    fn indexing_counts_damaged_files_as_unreadable() {
        let dir = TempDir::new();
        write_wav(&dir.path().join("good.wav"));
        fs::write(dir.path().join("empty.wav"), b"").unwrap();
        fs::write(dir.path().join("text.flac"), b"not a sound").unwrap();
        fs::write(dir.path().join("cut.wav"), &rich_wav(10)[..20]).unwrap();
        let (samples, unreadable) = index(&memory_db(), dir.path(), &mut |_| {});
        assert_eq!((samples.len(), unreadable), (1, 3));
    }
}

#[cfg(test)]
mod edge_case_tests {
    use super::*;
    use crate::test_support::{
        TempDir, below, collections_of, memory_db, native, put_in, write_sound, write_wav,
    };
    use crate::timbre::{DIMENSIONS, Fingerprint};
    use std::fs;

    fn scan_quietly(db: &mut Connection, folder: &Path) -> Scan {
        scan(db, folder, &mut |_, _| {}).unwrap()
    }

    fn shown(db: &Connection) -> Vec<PathBuf> {
        db::all_files(db)
            .unwrap()
            .into_iter()
            .map(|(_, path)| path)
            .collect()
    }

    const ODD_NAMES: [&str; 8] = [
        "Été/caisse claire.wav",
        // Not "Été" again: on a Mac both forms name the same folder.
        "Cafe\u{301}/nfd.wav",
        "🥁 kits/boom.wav",
        "鼓/キック.wav",
        "100% wet.wav",
        "a_b.wav",
        "#1 snare.wav",
        // Windows takes no `"` in a name.
        if cfg!(windows) {
            "it's 'loud'.wav"
        } else {
            "it's \"loud\".wav"
        },
    ];

    #[test]
    fn odd_file_names_go_through_scan_tag_search_move_and_removal() {
        let dir = TempDir::new();
        let library = dir.path().join("lib");
        for name in ODD_NAMES {
            write_wav(&below(&library, name));
        }
        let mut db = memory_db();
        let scan = scan_quietly(&mut db, &library);
        assert_eq!((scan.samples.len(), scan.unreadable), (ODD_NAMES.len(), 0));

        for name in ODD_NAMES {
            let path = below(&library, name);
            let id = db::require_file_id(&db, &path).unwrap();
            put_in(&db, id, "odd");
            let stem = path.file_stem().unwrap().to_str().unwrap();
            let found = db::search(&db, &[], &[stem], false, None).unwrap();
            assert!(found.iter().any(|s| s.path == path), "{name}");
        }

        let old = below(&library, "🥁 kits/boom.wav");
        let new = below(&library, "鼓/ドン 💥.wav");
        let id = db::require_file_id(&db, &old).unwrap();
        move_sample(&db, &old, &new).unwrap();
        assert_eq!(db::file_id(&db, &new).unwrap(), Some(id));
        assert_eq!(collections_of(&db, id), ["odd"]);

        // A second scan finds the same files and keeps every row.
        let again = scan_quietly(&mut db, &library);
        assert_eq!(again.samples.len(), ODD_NAMES.len());
        assert_eq!(shown(&db).len(), ODD_NAMES.len());

        assert_eq!(remove_folder(&mut db, &library).unwrap(), ODD_NAMES.len());
        assert!(shown(&db).is_empty());
        assert_eq!(db::collections(&db).unwrap()[0].samples, 0);
    }

    fn write_many(folder: &Path, count: usize) {
        for i in 0..count {
            write_sound(&folder.join(format!("{i:04}.wav")), 1, &[0; 4]);
        }
    }

    #[test]
    fn indexing_around_one_batch() {
        for count in [SAVE_BATCH - 1, SAVE_BATCH, SAVE_BATCH + 1] {
            let dir = TempDir::new();
            write_many(dir.path(), count);
            let db = memory_db();
            let mut reported = Vec::new();
            let (samples, unreadable) = index(&db, dir.path(), &mut |done| reported.push(done));
            assert_eq!((samples.len(), unreadable), (count, 0), "{count}");
            assert_eq!(reported, (1..=count).collect::<Vec<_>>(), "{count}");
            assert_eq!(shown(&db).len(), count, "{count}");
        }
    }

    #[test]
    fn indexing_inside_a_transaction_counts_every_file_unreadable() {
        // `save_batch` must not be called inside a transaction: when it is,
        // nothing is lost silently, every file is counted.
        let dir = TempDir::new();
        write_many(dir.path(), 3);
        let db = memory_db();
        db.execute_batch("BEGIN").unwrap();
        let (samples, unreadable) = index(&db, dir.path(), &mut |_| {});
        assert_eq!(samples.len() + unreadable, 3);
    }

    #[test]
    fn an_empty_folder_and_a_folder_of_unreadable_files() {
        let dir = TempDir::new();
        let empty = dir.path().join("empty");
        fs::create_dir(&empty).unwrap();
        let broken = dir.path().join("broken");
        fs::create_dir(&broken).unwrap();
        fs::write(broken.join("a.wav"), "").unwrap();
        fs::write(broken.join("b.flac"), "not a sound").unwrap();
        fs::write(broken.join("c.MP3"), [0xff; 64]).unwrap();
        let mut db = memory_db();

        let scan = scan_quietly(&mut db, &empty);
        assert_eq!((scan.samples.len(), scan.unreadable), (0, 0));
        assert_eq!(count_audio_files(&broken), 3);
        let scan = scan_quietly(&mut db, &broken);
        assert_eq!((scan.samples.len(), scan.unreadable), (0, 3));
        // Both are followed all the same, without a sample.
        assert_eq!(db::folders(&db).unwrap(), [broken, empty]);
        assert!(shown(&db).is_empty());
    }

    #[test]
    fn scanning_twice_and_nested_folders_keep_one_row_per_file() {
        let dir = TempDir::new();
        let lib = dir.path().join("lib");
        write_wav(&lib.join("top.wav"));
        write_wav(&below(&lib, "inner/deep.wav"));
        let mut db = memory_db();
        let id = db::save(&db, &read_info(&below(&lib, "inner/deep.wav")).unwrap()).unwrap();

        scan_quietly(&mut db, &lib);
        scan_quietly(&mut db, &lib);
        scan_quietly(&mut db, &lib.join("inner"));
        assert_eq!(shown(&db).len(), 2);
        assert_eq!(
            db::file_id(&db, &below(&lib, "inner/deep.wav")).unwrap(),
            Some(id)
        );
        assert_eq!(db::folders(&db).unwrap(), [lib.clone(), lib.join("inner")]);
        let counts: Vec<u32> = folders(&db).unwrap().iter().map(|f| f.samples).collect();
        assert_eq!(counts, [2, 1]);
    }

    #[test]
    fn a_relative_or_dotted_folder_is_saved_absolute() {
        let dir = TempDir::new();
        write_wav(&dir.path().join("lib/kick.wav"));
        let mut db = memory_db();
        let scan = scan_quietly(&mut db, &dir.path().join("lib/../lib/."));
        assert_eq!(scan.folder, dir.path().join("lib"));
        assert_eq!(db::folders(&db).unwrap(), [dir.path().join("lib")]);
    }

    #[test]
    fn hidden_things_below_a_scanned_folder_are_skipped_but_a_hidden_scanned_folder_is_not() {
        let dir = TempDir::new();
        let hidden_root = dir.path().join(".stash");
        write_wav(&hidden_root.join("kick.wav"));
        write_wav(&hidden_root.join(".Trash-1000/files/old.wav"));
        write_wav(&hidden_root.join("drums/.kick.wav.part"));
        write_wav(&hidden_root.join("drums/._snare.wav"));
        write_wav(&hidden_root.join("drums/snare.wav"));
        let mut db = memory_db();

        assert_eq!(count_audio_files(&hidden_root), 2);
        let scan = scan_quietly(&mut db, &hidden_root);
        assert_eq!((scan.samples.len(), scan.unreadable), (2, 0));
        assert_eq!(
            shown(&db),
            [
                hidden_root.join("drums/snare.wav"),
                hidden_root.join("kick.wav")
            ]
        );
    }

    #[test]
    fn scanning_a_missing_folder_is_refused_and_saves_nothing() {
        let dir = TempDir::new();
        let mut db = memory_db();
        assert!(scan(&mut db, &dir.path().join("unplugged"), &mut |_, _| {}).is_err());
        assert!(db::folders(&db).unwrap().is_empty());
    }

    #[test]
    fn an_unplugged_folder_keeps_its_samples_and_says_so() {
        let dir = TempDir::new();
        let disk = dir.path().join("disk");
        write_wav(&disk.join("kick.wav"));
        let mut db = memory_db();
        scan_quietly(&mut db, &disk);
        let id = db::require_file_id(&db, &disk.join("kick.wav")).unwrap();
        put_in(&db, id, "kept");
        fs::rename(&disk, dir.path().join("elsewhere")).unwrap();

        let listed = folders(&db).unwrap();
        assert_eq!((listed[0].samples, listed[0].found), (1, false));
        assert_eq!(collections_of(&db, id), ["kept"]);
        // The waveform pass leaves it alone.
        assert!(matches!(
            update_waveform(&db, id, &disk.join("kick.wav")).unwrap(),
            WaveformUpdate::Missing
        ));
        assert_eq!(shown(&db).len(), 1);
    }

    #[test]
    fn hidden_below_compares_whole_names() {
        let roots = [PathBuf::from("/lib")];
        // `/lib.old` is not inside `/lib`, whatever its dots.
        assert!(!is_hidden_below(Path::new("/lib.old/.x/kick.wav"), &roots));
        assert!(!is_hidden_below(Path::new("/lib/kick.wav"), &roots));
        assert!(!is_hidden_below(Path::new("/lib/a.b/kick.wav"), &roots));
        assert!(is_hidden_below(Path::new("/lib/.a/b/kick.wav"), &roots));
        assert!(!is_hidden_below(Path::new("/lib"), &roots));
        assert!(!is_hidden_below(Path::new("/lib/kick.wav"), &[]));
    }

    #[test]
    fn moving_never_overwrites_a_folder_nor_onto_itself() {
        let dir = TempDir::new();
        let old = dir.path().join("kick.wav");
        write_wav(&old);
        let folder = dir.path().join("taken.wav");
        fs::create_dir(&folder).unwrap();
        let db = memory_db();
        let id = db::save(&db, &read_info(&old).unwrap()).unwrap();

        assert!(move_sample(&db, &old, &folder).is_err());
        // Onto itself: refused, nothing lost.
        assert!(move_sample(&db, &old, &old).is_err());
        assert!(old.is_file() && folder.is_dir());
        assert_eq!(db::file_id(&db, &old).unwrap(), Some(id));
    }

    #[test]
    fn moving_a_file_the_database_does_not_know() {
        let dir = TempDir::new();
        let (old, new) = (dir.path().join("a.wav"), dir.path().join("b.wav"));
        write_wav(&old);
        let db = memory_db();
        move_sample(&db, &old, &new).unwrap();
        assert!(new.is_file());
        assert!(shown(&db).is_empty());
    }

    #[test]
    fn moving_keeps_the_waveform_and_collections() {
        let dir = TempDir::new();
        let (old, new) = (dir.path().join("a.wav"), dir.path().join("sub/é.wav"));
        write_wav(&old);
        fs::create_dir(dir.path().join("sub")).unwrap();
        let db = memory_db();
        let id = db::save(&db, &read_info(&old).unwrap()).unwrap();
        let drums = db::create_collection(&db, "drums", None).unwrap();
        db::add_to_collection(&db, drums, &[id]).unwrap();
        db::set_favorite(&db, id, true).unwrap();
        assert!(matches!(
            update_waveform(&db, id, &old).unwrap(),
            WaveformUpdate::Computed
        ));

        move_sample(&db, &old, &new).unwrap();
        // A rename keeps the modification date: nothing to compute again.
        assert!(matches!(
            update_waveform(&db, id, &new).unwrap(),
            WaveformUpdate::UpToDate
        ));
        assert_eq!(db::collections_holding(&db, &[id]).unwrap(), [drums]);
        let found = db::search(&db, &[], &[], true, Some(drums)).unwrap();
        assert_eq!(found[0].path, new);
    }

    /// A sample whose timbre is stored as `values`, its waveform up to date
    /// for the file written at `path`.
    fn with_timbre(db: &Connection, path: &Path, values: Option<[f32; DIMENSIONS]>) -> i64 {
        write_wav(path);
        let id = db::save(db, &read_info(path).unwrap()).unwrap();
        let measures = waveform::Measures {
            timbre: values.map(Fingerprint),
            ..Default::default()
        };
        let stamp = db::FileStamp::read(path).unwrap();
        db::save_waveform(db, id, stamp, &[(0.0, 0.0)], measures).unwrap();
        id
    }

    fn ramp(offset: f32) -> [f32; DIMENSIONS] {
        std::array::from_fn(|i| i as f32 + offset)
    }

    fn names(found: &query::Similar) -> Vec<String> {
        found
            .samples
            .iter()
            .map(|n| {
                n.sample
                    .path
                    .file_name()
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .to_string()
            })
            .collect()
    }

    #[test]
    fn similar_for_the_list_reference_first_then_nearest_within_the_search() {
        let dir = TempDir::new();
        let db = memory_db();
        let reference = dir.path().join("kick 1.wav");
        with_timbre(&db, &reference, Some(ramp(0.0)));
        with_timbre(&db, &dir.path().join("kick far.wav"), Some(ramp(9.0)));
        with_timbre(&db, &dir.path().join("kick near.wav"), Some(ramp(1.0)));
        with_timbre(&db, &dir.path().join("snare near.wav"), Some(ramp(0.5)));
        // Saved, never measured: the background pass has not reached it.
        let unmeasured = dir.path().join("kick new.wav");
        write_wav(&unmeasured);
        db::save(&db, &read_info(&unmeasured).unwrap()).unwrap();

        let all = query::similar(
            &db,
            std::slice::from_ref(&reference),
            query::Filters::default(),
            10,
            timbre::Weights::default(),
        )
        .unwrap();
        assert_eq!(
            names(&all),
            [
                "kick 1.wav",
                "snare near.wav",
                "kick near.wav",
                "kick far.wav"
            ]
        );
        assert_eq!(all.samples[0].distance, 0.0);
        assert!(
            all.samples
                .windows(2)
                .all(|w| w[0].distance <= w[1].distance)
        );
        assert_eq!(all.unmeasured, 1);

        // The search keeps the neighbours; `count` of them at most.
        let kicks = query::similar(
            &db,
            std::slice::from_ref(&reference),
            query::Filters {
                text: "kick",
                ..Default::default()
            },
            1,
            timbre::Weights::default(),
        )
        .unwrap();
        assert_eq!(names(&kicks), ["kick 1.wav", "kick near.wav"]);
        // Left out by the search, the reference still comes first.
        let snares = query::similar(
            &db,
            std::slice::from_ref(&reference),
            query::Filters {
                text: "snare",
                ..Default::default()
            },
            10,
            timbre::Weights::default(),
        )
        .unwrap();
        assert_eq!(names(&snares), ["kick 1.wav", "snare near.wav"]);
        assert_eq!(snares.unmeasured, 0);
    }

    #[test]
    fn similar_within_a_folder_keeps_its_neighbours_only() {
        let dir = TempDir::new();
        let db = memory_db();
        let (kicks, snares) = (dir.path().join("Kicks"), dir.path().join("Snares"));
        fs::create_dir_all(&kicks).unwrap();
        fs::create_dir_all(&snares).unwrap();
        let reference = kicks.join("kick.wav");
        with_timbre(&db, &reference, Some(ramp(0.0)));
        with_timbre(&db, &kicks.join("near.wav"), Some(ramp(1.0)));
        with_timbre(&db, &snares.join("nearest.wav"), Some(ramp(0.5)));
        // Not measured yet, in the other folder: not counted either.
        let unmeasured = snares.join("new.wav");
        write_wav(&unmeasured);
        db::save(&db, &read_info(&unmeasured).unwrap()).unwrap();

        let within = |folder: &Path| {
            query::similar(
                &db,
                std::slice::from_ref(&reference),
                query::Filters {
                    folder: Some(folder),
                    ..Default::default()
                },
                10,
                timbre::Weights::default(),
            )
            .unwrap()
        };
        let found = within(&kicks);
        assert_eq!(names(&found), ["kick.wav", "near.wav"]);
        assert_eq!(found.unmeasured, 0);
        // The reference comes first even from outside the folder.
        let found = within(&snares);
        assert_eq!(names(&found), ["kick.wav", "nearest.wav"]);
        assert_eq!(found.unmeasured, 1);
    }

    #[test]
    fn the_folder_tree_counts_each_folder_and_those_below() {
        let db = memory_db();
        for folder in [
            native("/no-such-disk/lib"),
            native("/no-such-disk/lib/Loops"),
            native("/no-such-disk/off"),
            native("/no-such-disk/gone"),
        ] {
            db::add_folder(&db, Path::new(folder)).unwrap();
        }
        for path in [
            native("/no-such-disk/lib/Drums/Kicks/a.wav"),
            native("/no-such-disk/lib/Drums/Kicks/b.wav"),
            native("/no-such-disk/lib/Drums/snare.wav"),
            native("/no-such-disk/lib/Loops/bass.wav"),
            native("/no-such-disk/lib/top.wav"),
            native("/no-such-disk/off/pad.wav"),
            native("/no-such-disk/elsewhere/lost.wav"),
        ] {
            crate::test_support::save_sample(&db, path);
        }
        db::set_folder_enabled(&db, Path::new(native("/no-such-disk/off")), false).unwrap();

        let tree: Vec<(String, Option<String>, usize, bool, bool)> = folder_tree(&db)
            .unwrap()
            .into_iter()
            .map(|node| {
                (
                    node.path.display().to_string(),
                    node.parent.map(|parent| parent.display().to_string()),
                    node.samples,
                    node.found,
                    node.enabled,
                )
            })
            .collect();
        let lib = Some(native("/no-such-disk/lib").to_string());
        assert_eq!(
            tree,
            [
                // None of them is on disk. A scanned folder without a sample
                // shown is still listed.
                (
                    native("/no-such-disk/gone").to_string(),
                    None,
                    0,
                    false,
                    true
                ),
                (
                    native("/no-such-disk/lib").to_string(),
                    None,
                    5,
                    false,
                    true
                ),
                (
                    native("/no-such-disk/lib/Drums").to_string(),
                    lib.clone(),
                    3,
                    true,
                    true
                ),
                (
                    native("/no-such-disk/lib/Drums/Kicks").to_string(),
                    Some(native("/no-such-disk/lib/Drums").to_string()),
                    2,
                    true,
                    true
                ),
                // Scanned inside another: a folder like the others there.
                (
                    native("/no-such-disk/lib/Loops").to_string(),
                    lib,
                    1,
                    true,
                    true
                ),
                // Switched off: its samples are not shown, hence not counted.
                (
                    native("/no-such-disk/off").to_string(),
                    None,
                    0,
                    false,
                    false
                ),
            ]
        );
    }

    #[test]
    fn similar_to_several_references_is_near_all_of_them() {
        let dir = TempDir::new();
        let db = memory_db();
        let (low, high) = (dir.path().join("low.wav"), dir.path().join("high.wav"));
        with_timbre(&db, &low, Some(ramp(0.0)));
        with_timbre(&db, &high, Some(ramp(4.0)));
        with_timbre(&db, &dir.path().join("near low.wav"), Some(ramp(0.5)));
        with_timbre(&db, &dir.path().join("between.wav"), Some(ramp(2.0)));
        with_timbre(&db, &dir.path().join("near high.wav"), Some(ramp(3.5)));

        let both = [low.clone(), high.clone()];
        let found = query::similar(
            &db,
            &both,
            query::Filters::default(),
            10,
            timbre::Weights::default(),
        )
        .unwrap();
        // Each a sound as far as from the reference it is least like: the one
        // between them first, the references at the top in their order.
        assert_eq!(names(&found)[..3], ["low.wav", "high.wav", "between.wav"]);
        assert_eq!(found.samples[1].distance, 0.0);
        let between = found.samples[2].distance;
        let alone = query::similar(
            &db,
            std::slice::from_ref(&low),
            query::Filters::default(),
            10,
            timbre::Weights::default(),
        )
        .unwrap();
        let near_low = alone
            .samples
            .iter()
            .find(|n| n.sample.path.ends_with("near low.wav"));
        // Alone, "near low" is nearer than "between" is to both.
        assert!(near_low.unwrap().distance < between);
    }

    #[test]
    fn similar_for_the_list_of_a_silent_or_unknown_sample_is_an_error() {
        let dir = TempDir::new();
        let db = memory_db();
        let silent = dir.path().join("silent.wav");
        with_timbre(&db, &silent, None);
        assert!(
            query::similar(
                &db,
                std::slice::from_ref(&silent),
                query::Filters::default(),
                10,
                timbre::Weights::default()
            )
            .is_err()
        );
        let unknown = dir.path().join("unknown.wav");
        assert!(
            query::similar(
                &db,
                std::slice::from_ref(&unknown),
                query::Filters::default(),
                10,
                timbre::Weights::default()
            )
            .is_err()
        );
    }

    #[test]
    fn a_waveform_that_a_busy_database_refuses_is_not_an_unreadable_file() {
        let dir = TempDir::new();
        let path = dir.path().join("samplz.db");
        let db = Connection::open(&path).unwrap();
        db::set_up(&db).unwrap();
        db.busy_timeout(std::time::Duration::ZERO).unwrap();
        let kick = dir.path().join("kick.wav");
        write_wav(&kick);
        let id = db::save(&db, &read_info(&kick).unwrap()).unwrap();

        let other = Connection::open(&path).unwrap();
        other.execute_batch("BEGIN IMMEDIATE").unwrap();
        let refused = update_waveform(&db, id, &kick).err().unwrap();
        assert!(db::is_busy(&*refused), "{refused}");
        other.execute_batch("COMMIT").unwrap();
        assert!(matches!(
            update_waveform(&db, id, &kick),
            Ok(WaveformUpdate::Computed)
        ));
    }

    #[test]
    fn waveforms_to_compute_are_the_missing_and_stale_ones() {
        let dir = TempDir::new();
        let db = memory_db();
        let measured = dir.path().join("measured.wav");
        with_timbre(&db, &measured, Some(ramp(0.0)));
        let changed = dir.path().join("changed.wav");
        with_timbre(&db, &changed, Some(ramp(1.0)));
        // Written again, longer: its stamp no longer matches.
        write_sound(&changed, 1, &[0; 9000]);
        let new = dir.path().join("new.wav");
        write_wav(&new);
        let new_id = db::save(&db, &read_info(&new).unwrap()).unwrap();
        let gone = dir.path().join("gone.wav");
        write_wav(&gone);
        db::save(&db, &read_info(&gone).unwrap()).unwrap();
        std::fs::remove_file(&gone).unwrap();

        let ids: Vec<i64> = waveforms_to_compute(&db)
            .unwrap()
            .into_iter()
            .map(|(id, _)| id)
            .collect();
        let changed_id = db::file_id(&db, &changed).unwrap().unwrap();
        assert_eq!(ids, [changed_id, new_id]);
    }

    #[test]
    fn similar_alone_in_the_library() {
        let dir = TempDir::new();
        let db = memory_db();
        let path = dir.path().join("only.wav");
        let id = with_timbre(&db, &path, Some(ramp(0.0)));
        assert!(
            similar(&db, id, &path, timbre::Weights::default())
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn similar_without_a_timbre_of_its_own_is_an_error() {
        let dir = TempDir::new();
        let db = memory_db();
        let path = dir.path().join("silent.wav");
        let id = with_timbre(&db, &path, None);
        with_timbre(&db, &dir.path().join("other.wav"), Some(ramp(0.0)));
        assert!(similar(&db, id, &path, timbre::Weights::default()).is_err());
        assert!(
            similar(
                &db,
                id,
                &dir.path().join("gone.wav"),
                timbre::Weights::default()
            )
            .is_err()
        );
    }

    #[test]
    fn similar_with_identical_fingerprints() {
        let dir = TempDir::new();
        let db = memory_db();
        let path = dir.path().join("a.wav");
        let id = with_timbre(&db, &path, Some(ramp(1.0)));
        for name in ["b.wav", "c.wav"] {
            with_timbre(&db, &dir.path().join(name), Some(ramp(1.0)));
        }
        let ranked = similar(&db, id, &path, timbre::Weights::default()).unwrap();
        let names: Vec<_> = ranked.iter().map(|(p, _)| p.file_name().unwrap()).collect();
        assert_eq!(names, ["b.wav", "c.wav"]);
        // No spread at all: every distance 0, never NaN.
        assert!(ranked.iter().all(|(_, distance)| *distance == 0.0));
    }

    #[test]
    fn similar_leaves_out_hidden_samples_and_ranks_the_rest() {
        let dir = TempDir::new();
        let db = memory_db();
        let path = below(dir.path(), "lib/a.wav");
        let id = with_timbre(&db, &path, Some(ramp(0.0)));
        with_timbre(&db, &below(dir.path(), "lib/near.wav"), Some(ramp(0.1)));
        with_timbre(&db, &below(dir.path(), "lib/far.wav"), Some(ramp(5.0)));
        with_timbre(&db, &below(dir.path(), "gone/x.wav"), Some(ramp(0.0)));
        db::add_folder(&db, &dir.path().join("lib")).unwrap();
        db::add_folder(&db, &dir.path().join("gone")).unwrap();
        db::remove_folder(&db, &dir.path().join("gone")).unwrap();

        let ranked = similar(&db, id, &path, timbre::Weights::default()).unwrap();
        let names: Vec<_> = ranked.iter().map(|(p, _)| p.file_name().unwrap()).collect();
        assert_eq!(names, ["near.wav", "far.wav"]);
        assert!(ranked.iter().all(|(_, distance)| distance.is_finite()));
        assert!(ranked[0].1 < ranked[1].1);
    }

    #[test]
    fn sample_folders_found_in_order_one_inside_another_left_out() {
        let dir = TempDir::new();
        let root = dunce::canonicalize(dir.path()).unwrap();
        for folder in ["Splice/sounds", "Ableton/User Library", "MPC"] {
            fs::create_dir_all(root.join(folder)).unwrap();
        }
        let found = sample_folders_among(vec![
            ("Splice", root.join("Splice/sounds")),
            // The folder above the one kept: presets and projects too.
            ("Splice", root.join("Splice")),
            ("Ableton Live", root.join("Ableton/Factory Packs")),
            ("Ableton Live", root.join("Ableton/User Library")),
            ("Akai MPC", root.join("MPC")),
            // Inside one kept: already offered with it.
            ("Akai MPC", root.join("MPC")),
        ]);
        assert_eq!(
            found,
            [
                SampleFolder {
                    source: "Splice",
                    path: root.join("Splice/sounds")
                },
                SampleFolder {
                    source: "Ableton Live",
                    path: root.join("Ableton/User Library")
                },
                SampleFolder {
                    source: "Akai MPC",
                    path: root.join("MPC")
                },
            ]
        );
    }

    #[test]
    fn versioned_folders_each_with_the_folder_inside() {
        let dir = TempDir::new();
        for app in [
            "Ableton Live 11 Suite.app",
            "Ableton Live 12 Lite.app",
            "Other.app",
        ] {
            fs::create_dir(dir.path().join(app)).unwrap();
        }
        let found = versioned(dir.path(), "Ableton Live", "Contents/Core Library");
        assert_eq!(
            found,
            [
                dir.path()
                    .join("Ableton Live 11 Suite.app/Contents/Core Library"),
                dir.path()
                    .join("Ableton Live 12 Lite.app/Contents/Core Library"),
            ]
        );
    }

    #[test]
    fn ableton_settings_name_the_library_the_packs_and_the_places() {
        // As Live 9 and 10 write it, cut down.
        let cfg = r#"<?xml version="1.0" encoding="UTF-8"?>
<Ableton MajorVersion="4">
    <ContentLibrary>
        <UserLibrary>
            <LibraryProject>
                <ProjectName Value="User Library" />
                <DisplayName Value="/Volumes/Sons/Ableton/User Library" />
                <ProjectPath Value="/Volumes/Sons/Ableton/" />
            </LibraryProject>
        </UserLibrary>
        <PreferredFactoryPacksInstallationPath Value="/Volumes/Sons/Packs" />
        <UserFolderInfoList>
            <UserFolderInfo Path="/Volumes/Sons/Drums &amp; Breaks/" DisplayName="Drums" />
            <UserFolderInfo DisplayName="Loops" Path="E:\_samples\_Loops\" />
        </UserFolderInfoList>
    </ContentLibrary>
</Ableton>"#;
        assert_eq!(
            ableton_library_folders(cfg),
            [
                PathBuf::from("/Volumes/Sons/Ableton/User Library"),
                PathBuf::from("/Volumes/Sons/Ableton/User Library"),
                PathBuf::from("/Volumes/Sons/Packs"),
                PathBuf::from("/Volumes/Sons/Drums & Breaks/"),
                PathBuf::from("E:\\_samples\\_Loops\\"),
            ]
        );
        assert!(ableton_library_folders("<Ableton></Ableton>").is_empty());
        assert!(ableton_library_folders("not XML at all <UserFolderInfo").is_empty());
    }

    #[test]
    fn exporting_copies_without_overwriting_and_only_once() {
        let dir = TempDir::new();
        let (packs, out) = (dir.path().join("packs"), dir.path().join("out"));
        for folder in ["a", "b"] {
            fs::create_dir_all(packs.join(folder)).unwrap();
        }
        fs::create_dir(&out).unwrap();
        // Two samples of the same name, of different sizes.
        fs::write(packs.join("a/kick.wav"), b"first").unwrap();
        fs::write(packs.join("b/kick.wav"), b"the second one").unwrap();
        let paths = [
            packs.join("a/kick.wav"),
            packs.join("b/kick.wav"),
            packs.join("gone.wav"),
        ];

        let exported = export_samples(&paths, &out).unwrap();
        assert_eq!(
            (exported.copied, exported.already, exported.failed),
            (2, 0, 1)
        );
        assert!(exported.first_failure.unwrap().contains("gone.wav"));
        assert_eq!(fs::read(out.join("kick.wav")).unwrap(), b"first");
        assert_eq!(fs::read(out.join("kick 2.wav")).unwrap(), b"the second one");
        // The originals stay, and nothing half copied is left.
        assert!(packs.join("a/kick.wav").is_file());
        let mut names: Vec<_> = fs::read_dir(&out)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        assert_eq!(names, ["kick 2.wav", "kick.wav"]);

        // Again: both are there already.
        let again = export_samples(&paths[..2], &out).unwrap();
        assert_eq!((again.copied, again.already, again.failed), (0, 2, 0));
        assert!(export_samples(&paths, &packs.join("nowhere")).is_err());
    }

    #[test]
    fn a_collection_is_exported_below_the_folder_whatever_its_name() {
        let dir = TempDir::new();
        let (packs, out) = (dir.path().join("packs"), dir.path().join("out/chosen"));
        fs::create_dir_all(&out).unwrap();
        let db = memory_db();
        let top = db::create_collection(&db, "top", None).unwrap();
        let names = [
            ("..", "_"),
            ("a\\b:c", "a-b-c"),
            ("nul.x", "_nul.x"),
            ("hats.", "hats"),
        ];
        for (pack, (name, _)) in names.iter().enumerate() {
            let sample = packs.join(pack.to_string()).join("kick.wav");
            write_wav(&sample);
            let id = db::save(&db, &read_info(&sample).unwrap()).unwrap();
            let inside = db::create_collection(&db, name, Some(top)).unwrap();
            db::add_to_collection(&db, inside, &[id]).unwrap();
        }

        let exported = export_collection(&db, top, &out).unwrap();
        assert_eq!((exported.copied, exported.failed), (4, 0));
        for (_, folder) in names {
            assert!(out.join(folder).join("kick.wav").is_file(), "{folder}");
        }
        assert!(!dir.path().join("out/kick.wav").exists());
    }

    /// A pack can hold a hidden link named as the copy being written.
    #[cfg(unix)]
    #[test]
    fn exporting_writes_through_no_link() {
        let dir = TempDir::new();
        let (sample, out) = (dir.path().join("packs/kick.wav"), dir.path().join("out"));
        fs::create_dir_all(&out).unwrap();
        fs::create_dir_all(sample.parent().unwrap()).unwrap();
        fs::write(&sample, b"the sample").unwrap();
        let (kept, absent) = (dir.path().join("kept.txt"), dir.path().join("absent.txt"));
        fs::write(&kept, b"the user's own").unwrap();

        for aimed in [&kept, &absent] {
            let _ = fs::remove_file(out.join("kick.wav"));
            std::os::unix::fs::symlink(aimed, out.join(".kick.wav.part")).unwrap();
            let exported = export_samples(std::slice::from_ref(&sample), &out).unwrap();
            assert_eq!((exported.copied, exported.failed), (1, 0));
            assert_eq!(fs::read(out.join("kick.wav")).unwrap(), b"the sample");
            assert!(!out.join("kick.wav").is_symlink());
        }
        assert_eq!(fs::read(&kept).unwrap(), b"the user's own");
        assert!(!absent.exists());
    }

    #[test]
    fn a_path_is_shown_without_its_control_characters() {
        let path = Path::new("packs/\u{1b}]0;title\u{7}kick\n\u{9b}2J.wav");
        assert_eq!(
            crate::shown(path),
            "packs/\u{fffd}]0;title\u{fffd}kick\u{fffd}\u{fffd}2J.wav"
        );
        assert_eq!(crate::shown("Été/キック 01.wav"), "Été/キック 01.wav");
    }
}
