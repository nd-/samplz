//! What the iPad prototype asks of samplz, as C functions for Swift.
//! Each returns JSON, `{"ok": …}` or `{"error": "…"}`, freed by `proto_free`.
use std::cell::RefCell;
use std::error::Error;
use std::ffi::{CStr, CString, c_char};
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

type Answer = Result<Value, Box<dyn Error>>;

thread_local! {
    /// The audio output and what plays: Swift calls play and stop from its
    /// main thread only.
    static PLAYING: RefCell<Option<(rodio::MixerDeviceSink, rodio::Player)>> =
        const { RefCell::new(None) };
}

/// Chooses the database file. Called once, before anything else.
pub fn init(database: &Path) -> Answer {
    // SAFETY: called at launch, before any other thread uses the environment.
    unsafe { std::env::set_var("SAMPLZ_DB", database) };
    samplz::db::open()?;
    Ok(Value::Null)
}

pub fn scan(folder: &Path) -> Answer {
    let mut db = samplz::db::open()?;
    let scan = samplz::scan(&mut db, folder, &mut |_, _| {})?;
    Ok(json!({
        "folder": scan.folder,
        "samples": scan.samples.len(),
        "unreadable": scan.unreadable,
    }))
}

/// A folder found again at launch: `old` is its path in the database, `new`
/// the one the system gives now. The library is told when they differ.
pub fn restore(old: &Path, new: &Path) -> Answer {
    // Read, not only resolved: a folder without access still has a path.
    let entries = std::fs::read_dir(new)?.count();
    let now = std::fs::canonicalize(new)?;
    let moved = now != old;
    if moved {
        let mut db = samplz::db::open()?;
        samplz::locate_folder(&mut db, old, &now)?;
    }
    Ok(json!({ "folder": now, "moved": moved, "entries": entries }))
}

pub fn files(folder: &Path) -> Answer {
    let db = samplz::db::open()?;
    let files: Vec<PathBuf> = samplz::db::all_files(&db)?
        .into_iter()
        .map(|(_, path)| path)
        .filter(|path| path.starts_with(folder))
        .collect();
    Ok(json!(files))
}

pub fn play(path: &Path) -> Answer {
    stop();
    let source = samplz::decoder(path)?;
    let sink = rodio::DeviceSinkBuilder::open_default_sink()?;
    let player = rodio::Player::connect_new(sink.mixer());
    player.append(source);
    PLAYING.set(Some((sink, player)));
    Ok(Value::Null)
}

pub fn stop() {
    PLAYING.set(None);
}

/// SAFETY: `text` is a valid C string.
unsafe fn path(text: *const c_char) -> PathBuf {
    PathBuf::from(
        unsafe { CStr::from_ptr(text) }
            .to_string_lossy()
            .into_owned(),
    )
}

fn answer(run: impl FnOnce() -> Answer) -> *mut c_char {
    let value = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(run)) {
        Ok(Ok(value)) => json!({ "ok": value }),
        Ok(Err(error)) => json!({ "error": error.to_string() }),
        Err(_) => json!({ "error": "panic in Rust" }),
    };
    // JSON escapes the NUL character: there is none left in the text.
    CString::new(value.to_string())
        .unwrap_or_default()
        .into_raw()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn proto_init(database: *const c_char) -> *mut c_char {
    let database = unsafe { path(database) };
    answer(|| init(&database))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn proto_scan(folder: *const c_char) -> *mut c_char {
    let folder = unsafe { path(folder) };
    answer(|| scan(&folder))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn proto_restore(old: *const c_char, new: *const c_char) -> *mut c_char {
    let (old, new) = unsafe { (path(old), path(new)) };
    answer(|| restore(&old, &new))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn proto_files(folder: *const c_char) -> *mut c_char {
    let folder = unsafe { path(folder) };
    answer(|| files(&folder))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn proto_play(file: *const c_char) -> *mut c_char {
    let file = unsafe { path(file) };
    answer(|| play(&file))
}

#[unsafe(no_mangle)]
pub extern "C" fn proto_stop() {
    stop();
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn proto_free(text: *mut c_char) {
    if !text.is_null() {
        drop(unsafe { CString::from_raw(text) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wav(path: &Path) {
        let data = vec![0u8; 4410 * 2];
        let mut bytes = b"RIFF".to_vec();
        bytes.extend((36 + data.len() as u32).to_le_bytes());
        bytes.extend(b"WAVEfmt ");
        bytes.extend(16u32.to_le_bytes());
        bytes.extend(1u16.to_le_bytes());
        bytes.extend(1u16.to_le_bytes());
        bytes.extend(44100u32.to_le_bytes());
        bytes.extend(88200u32.to_le_bytes());
        bytes.extend(2u16.to_le_bytes());
        bytes.extend(16u16.to_le_bytes());
        bytes.extend(b"data");
        bytes.extend((data.len() as u32).to_le_bytes());
        bytes.extend(data);
        std::fs::write(path, bytes).unwrap();
    }

    /// One test, since the database's place is the whole process's.
    #[test]
    fn a_folder_is_scanned_then_found_again_elsewhere() {
        let dir = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        init(&root.join("proto.db")).unwrap();

        let old = root.join("Samples");
        std::fs::create_dir(&old).unwrap();
        wav(&old.join("kick é.wav"));
        let scanned = scan(&old).unwrap();
        assert_eq!(scanned["samples"], 1);
        assert_eq!(files(&old).unwrap(), json!([old.join("kick é.wav")]));
        assert!(samplz::decoder(&old.join("kick é.wav")).unwrap().count() > 0);

        assert_eq!(restore(&old, &old).unwrap()["moved"], false);

        let new = root.join("Moved");
        std::fs::rename(&old, &new).unwrap();
        assert_eq!(restore(&old, &new).unwrap()["moved"], true);
        assert_eq!(files(&new).unwrap(), json!([new.join("kick é.wav")]));
        assert!(restore(&new, &root.join("absent")).is_err());
    }
}
