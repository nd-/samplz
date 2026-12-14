// Helpers shared by the tests that need a database or real files.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

use rusqlite::Connection;

use crate::db;

/// `path` ("/lib/a.wav") with the platform's separator, the one the
/// database tells a folder's samples by: on Windows, `/lib` does not hold
/// `/lib/a.wav`.
pub fn native(path: &str) -> &'static str {
    Box::leak(
        path.replace('/', std::path::MAIN_SEPARATOR_STR)
            .into_boxed_str(),
    )
}

/// `relative` ("drums/kick.wav") below `base`, joined part by part: on
/// Windows, a `/` left inside makes a path other than the one a scan saves.
pub fn below(base: &Path, relative: &str) -> PathBuf {
    relative
        .split('/')
        .fold(base.to_path_buf(), |path, part| path.join(part))
}

/// A database in memory, at the current schema.
pub fn memory_db() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    db::set_up(&db).unwrap();
    db
}

/// Puts a sample in the collection `name` (see `db::collection_by_name`:
/// made when missing).
pub fn put_in(db: &Connection, file_id: i64, name: &str) {
    let collection = db::collection_by_name(db, name).unwrap();
    db::add_to_collection(db, collection, &[file_id]).unwrap();
}

/// Puts a sample in each collection named (see `put_in`). Returns how many
/// it was not in yet.
pub fn put_in_all(db: &Connection, file_id: i64, names: &[&str]) -> Result<usize, String> {
    let mut added = 0;
    for name in names {
        let collection = db::collection_by_name(db, name).map_err(|e| e.to_string())?;
        added += db::add_to_collection(db, collection, &[file_id]).map_err(|e| e.to_string())?;
    }
    Ok(added)
}

/// The collections holding shown samples, with how many, by name.
pub fn held(db: &Connection) -> Vec<(String, u32)> {
    let mut held: Vec<(String, u32)> = db::collections(db)
        .unwrap()
        .into_iter()
        .filter(|c| c.samples > 0)
        .map(|c| (c.name, c.samples))
        .collect();
    held.sort();
    held
}

/// The names of the collections a sample is in itself, sorted.
pub fn collections_of(db: &Connection, file_id: i64) -> Vec<String> {
    let names: std::collections::HashMap<i64, String> = db::collections(db)
        .unwrap()
        .into_iter()
        .map(|c| (c.id, c.name))
        .collect();
    let mut held: Vec<String> = db::collections_holding(db, &[file_id])
        .unwrap()
        .into_iter()
        .map(|id| names[&id].clone())
        .collect();
    held.sort();
    held
}

/// Saves a sample at `path` as a scan would, with nothing read from a file
/// (one second, stereo). Returns its `id`.
pub fn save_sample(db: &Connection, path: &str) -> i64 {
    let info = crate::SampleInfo {
        path: PathBuf::from(path),
        duration_secs: Some(1.0),
        sample_rate: Some(44_100),
        channels: Some(2),
        bits: Some(16),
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
        codec: None,
        duplicate: None,
        added: None,
        size: None,
        acid: None,
    };
    db::save(db, &info).unwrap()
}

/// A folder of its own in the system's temporary folder, deleted with
/// everything inside when the test ends, even when it fails.
pub struct TempDir(PathBuf);

impl TempDir {
    pub fn new() -> TempDir {
        static COUNT: AtomicU32 = AtomicU32::new(0);
        let name = format!(
            "samplz-test-{}-{}",
            std::process::id(),
            COUNT.fetch_add(1, Ordering::Relaxed)
        );
        let path = std::env::temp_dir().join(name);
        fs::create_dir_all(&path).unwrap();
        TempDir(dunce::canonicalize(path).unwrap())
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Writes a short WAV (16 bit, mono, 44.1 kHz, 0.1 s of silence) at `path`,
/// creating its folders: a file `read_info` accepts.
pub fn write_wav(path: &Path) {
    write_sound(path, 1, &[0; 4410]);
}

/// Writes a 16-bit, 44.1 kHz WAV of `channels` channels at `path`, creating
/// its folders. `samples` are interleaved: left, right, left…
pub fn write_sound(path: &Path, channels: u16, samples: &[i16]) {
    let data = (samples.len() * 2) as u32;
    let mut bytes = Vec::new();
    bytes.extend(b"RIFF");
    bytes.extend((36 + data).to_le_bytes());
    bytes.extend(b"WAVEfmt ");
    bytes.extend(16u32.to_le_bytes());
    bytes.extend(1u16.to_le_bytes()); // PCM
    bytes.extend(channels.to_le_bytes());
    bytes.extend(44_100u32.to_le_bytes());
    bytes.extend((44_100 * 2 * u32::from(channels)).to_le_bytes());
    bytes.extend((2 * channels).to_le_bytes());
    bytes.extend(16u16.to_le_bytes());
    bytes.extend(b"data");
    bytes.extend(data.to_le_bytes());
    for sample in samples {
        bytes.extend(sample.to_le_bytes());
    }
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, bytes).unwrap();
}

/// Encodes `source` into `target` with ffmpeg and the given arguments;
/// `false` when ffmpeg is not installed, or was built without the encoder
/// asked (`-c:a`; Homebrew's has no libvorbis), the caller then skipping
/// that file.
pub fn encode(source: &Path, target: &Path, args: &[&str]) -> bool {
    let Some(ffmpeg) = crate::convert::ffmpeg() else {
        eprintln!("ffmpeg not found: {} not tested", target.display());
        return false;
    };
    let asked = args
        .iter()
        .position(|arg| *arg == "-c:a")
        .and_then(|i| args.get(i + 1));
    if let Some(encoder) = asked
        && !crate::convert::encoders()
            .iter()
            .any(|name| name == encoder)
    {
        eprintln!("ffmpeg has no {encoder}: {} not tested", target.display());
        return false;
    }
    let status = Command::new(ffmpeg)
        .args(["-nostdin", "-loglevel", "error", "-y", "-i"])
        .arg(source)
        .args(args)
        .arg(target)
        .status()
        .unwrap();
    assert!(
        status.success(),
        "ffmpeg could not write {}",
        target.display()
    );
    true
}
