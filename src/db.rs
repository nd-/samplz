// samplz's SQLite database: the known samples and their collections.
// Collections live here, never inside the audio files.

use std::collections::HashMap;
use std::env;
use std::error::Error;
use std::fs;
use std::path::{MAIN_SEPARATOR, Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant, UNIX_EPOCH};

use icu_normalizer::ComposingNormalizerBorrowed;
use rusqlite::functions::FunctionFlags;
use rusqlite::{
    Connection, OptionalExtension, Transaction, TransactionBehavior, named_params, params,
    params_from_iter,
};
use serde::Serialize;

use crate::timbre::Fingerprint;
use crate::waveform::{self, Peak};
use crate::{SampleInfo, acid, analysis, sound_type};

/// Location of the database file: the system's data folder
/// (`~/.local/share/samplz` on Linux, `~/Library/Application Support/samplz`
/// on Mac). The `SAMPLZ_DB` environment variable points to another file, to
/// experiment without touching the real one.
pub fn db_path() -> Result<PathBuf, Box<dyn Error>> {
    if let Some(path) = env::var_os("SAMPLZ_DB") {
        return Ok(PathBuf::from(path));
    }
    let data = dirs::data_dir().ok_or("system data folder not found")?;
    take_over_old_name(&data)?;
    let folder = data.join("samplz");
    fs::create_dir_all(&folder)?;
    Ok(folder.join("samplz.db"))
}

/// samplz was called samplr until version 1.1: its folder and database,
/// found in the system's data folder with none of the new name, are renamed,
/// so that collections and favorites are kept. The database's `-wal`
/// and `-shm` files go with it, or the changes they hold would be lost.
fn take_over_old_name(data: &Path) -> Result<(), Box<dyn Error>> {
    let old = data.join("samplr");
    let new = data.join("samplz");
    if new.exists() || !old.is_dir() {
        return Ok(());
    }
    fs::rename(&old, &new)?;
    for suffix in ["", "-wal", "-shm"] {
        let file = new.join(format!("samplr.db{suffix}"));
        if file.exists() {
            fs::rename(&file, new.join(format!("samplz.db{suffix}")))?;
        }
    }
    Ok(())
}

/// A transaction that writes, holding the write lock from its start. A
/// default (deferred) one that reads before writing, while another
/// connection writes (a scan, the waveforms' pass), fails at once with
/// "database is locked": SQLite does not wait then, to avoid a deadlock.
/// Taking the lock first waits for the other writer, up to the busy timeout.
pub fn begin_write(db: &Connection) -> rusqlite::Result<Transaction<'_>> {
    Transaction::new_unchecked(db, TransactionBehavior::Immediate)
}

/// Opens the database (creating it on first launch) and makes sure the tables exist.
pub fn open() -> Result<Connection, Box<dyn Error>> {
    open_at(&db_path()?)
}

fn open_at(path: &Path) -> Result<Connection, Box<dyn Error>> {
    let db = Connection::open(path)?;
    use_wal(&db)?;
    set_up(&db)?;
    Ok(db)
}

/// Switches the database to SQLite's write-ahead log, once: the file keeps
/// the mode. In the default one a write waits for every read to end, and the
/// page's reads, overlapping while samples are measured, made it give up
/// with "database is locked". Not possible while another connection uses the
/// database, nor on some network disks: it then works as before, and the
/// next opening tries again.
fn use_wal(db: &Connection) -> rusqlite::Result<()> {
    let mode: String = db.query_row("PRAGMA journal_mode", [], |row| row.get(0))?;
    if mode == "wal" {
        return Ok(());
    }
    // Without waiting: an opening is never held up for this.
    db.busy_timeout(Duration::ZERO)?;
    let _ = db.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()));
    db.busy_timeout(BUSY_TIMEOUT)
}

/// Moves what the write-ahead log holds into the database, and empties its
/// file. SQLite does it as it goes, but starts the log again only when no
/// read is using it: reads that overlap while samples are measured made it
/// grow to several times the database, and it never shrinks by itself.
/// Tried until the reads in progress end, for `patience` at most: returns
/// whether the log was emptied. The caller must not write meanwhile: a read
/// that begins once the log is copied no longer uses it.
pub fn empty_log(db: &Connection, patience: Duration) -> rusqlite::Result<bool> {
    let started = Instant::now();
    // SQLite's own wait would hold the write lock, and it has none for a log
    // another connection is copying.
    db.busy_timeout(Duration::ZERO)?;
    let emptied = loop {
        let busy = db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| {
            row.get::<_, bool>(0)
        });
        match busy {
            Ok(true) if started.elapsed() < patience => thread::sleep(Duration::from_millis(50)),
            Ok(busy) => break Ok(!busy),
            Err(error) => break Err(error),
        }
    };
    db.busy_timeout(BUSY_TIMEOUT)?;
    emptied
}

/// The size in bytes of the write-ahead log's file: 0 without one.
pub fn log_size(db: &Connection) -> u64 {
    db.path()
        .and_then(|path| fs::metadata(format!("{path}-wal")).ok())
        .map_or(0, |file| file.len())
}

/// How long a write waits for another one: rusqlite's own default.
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

/// Whether `error` is SQLite giving up on a database another connection
/// holds: the same call may succeed a moment later.
pub fn is_busy(error: &(dyn Error + 'static)) -> bool {
    error
        .downcast_ref::<rusqlite::Error>()
        .and_then(rusqlite::Error::sqlite_error_code)
        .is_some_and(|code| code == rusqlite::ErrorCode::DatabaseBusy)
}

/// Brings an open database to the current schema and registers the
/// functions the queries use. Separate from `open` so that the tests run it
/// on a database in memory.
pub(crate) fn set_up(db: &Connection) -> Result<(), Box<dyn Error>> {
    // SQLite only checks foreign keys when asked to, and the setting has to
    // be repeated every time the database is opened.
    db.execute_batch(
        "PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS files (
            id            INTEGER PRIMARY KEY,
            path          TEXT NOT NULL UNIQUE,
            duration_secs REAL,
            sample_rate   INTEGER,
            channels      INTEGER,
            bits          INTEGER
        );

        CREATE TABLE IF NOT EXISTS folders (
            id   INTEGER PRIMARY KEY,
            path TEXT NOT NULL UNIQUE
        );

        CREATE TABLE IF NOT EXISTS waveforms (
            file_id  INTEGER PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
            size     INTEGER NOT NULL,
            modified INTEGER NOT NULL,
            peaks    BLOB NOT NULL
        );",
    )?;

    // SQLite's `lower` only knows ASCII: "Été" stays "Été", and a search for
    // "été" missed it. The search compares through this one. Registered before `migrate`, which uses it.
    db.create_scalar_function(
        "unicode_lower",
        1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |context| Ok(folded(&context.get::<String>(0)?)),
    )?;
    migrate(db)
}

/// `text` as the search compares it: in lowercase, for every alphabet, and
/// with its accents composed. A name from an old Mac disk may hold "é" as an
/// "e" and an accent, where the keyboard types one character.
fn folded(text: &str) -> String {
    let lower = text.to_lowercase();
    ComposingNormalizerBorrowed::new_nfc()
        .normalize(&lower)
        .into_owned()
}

/// The schema version `migrate` brings a database to: the last step's.
const SCHEMA_VERSION: i64 = 23;

/// What a waveform's row holds, in `waveforms.measured`: 1 the loudness, 2
/// the tempo detected too, 3 the timbre too, 4 the RMS too, 5 the attacks
/// too, 6 the tempo of the sounds too long to be loops, 7 that tempo found
/// through bpm-key, 8 the attacks of the whole sound, 9 the finer peaks. A
/// row of an older version is stale: computed again, once, in the
/// background, its loudness shown meanwhile.
const MEASURED: i64 = 9;

/// Brings a database created by an older samplz up to date. Its version is
/// kept by SQLite (`user_version`, 0 for a new database); each step runs once.
/// A new database goes through every step too: the tables above are those of
/// version 0.
fn migrate(db: &Connection) -> Result<(), Box<dyn Error>> {
    // Up to date, the usual case: no lock taken. Taking the write lock at
    // every opening made every command, even a search, wait behind any other
    // process writing (a long scan), then fail after 5 s.
    let version: i64 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version >= SCHEMA_VERSION {
        return Ok(());
    }
    if version > 0 {
        back_up(db, version)
            .map_err(|e| format!("could not back up the database before updating it: {e}"))?;
    }
    // `IMMEDIATE` takes the write lock before reading the version again: the
    // app and a `samplz` command opening the database together cannot both
    // run the same step.
    db.execute_batch("BEGIN IMMEDIATE")?;
    let version: i64 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version < 1 {
        // Samples of a folder removed from the library: hidden, but kept with
        // their collections in case the folder is added again.
        db.execute_batch(
            "ALTER TABLE files ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
             PRAGMA user_version = 1;",
        )?;
    }
    if version < 2 {
        db.execute_batch(
            "ALTER TABLE files ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;
             PRAGMA user_version = 2;",
        )?;
    }
    if version < 3 {
        db.execute_batch(
            "CREATE TABLE collections (
                 id   INTEGER PRIMARY KEY,
                 name TEXT NOT NULL UNIQUE
             );
             CREATE TABLE collection_files (
                 collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
                 file_id       INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
                 PRIMARY KEY (collection_id, file_id)
             );
             PRAGMA user_version = 3;",
        )?;
    }
    if version < 4 {
        // A palette to colour collections, filled with a first set of
        // colours that the settings panel lets one change. Deleting a colour
        // leaves its collections without colour.
        db.execute_batch(
            "CREATE TABLE colors (
                 id       INTEGER PRIMARY KEY,
                 name     TEXT NOT NULL,
                 hex      TEXT NOT NULL,
                 position INTEGER NOT NULL
             );
             INSERT INTO colors (name, hex, position) VALUES
                 ('Red', '#e5484d', 1), ('Orange', '#f76b15', 2), ('Amber', '#ffc53d', 3),
                 ('Green', '#30a46c', 4), ('Teal', '#12a594', 5), ('Blue', '#0090ff', 6),
                 ('Indigo', '#3e63dd', 7), ('Purple', '#8e4ec6', 8), ('Pink', '#d6409f', 9),
                 ('Grey', '#8b8d98', 10);
             ALTER TABLE collections ADD COLUMN color_id INTEGER REFERENCES colors(id) ON DELETE SET NULL;
             PRAGMA user_version = 4;",
        )?;
    }
    if version < 5 {
        // Tempo and key set by hand. NULL: worked out from the name and the
        // length (see `analysis`); 0 and '' mean "none", to silence a wrong
        // guess.
        db.execute_batch(
            "ALTER TABLE files ADD COLUMN bpm INTEGER;
             ALTER TABLE files ADD COLUMN key TEXT;
             PRAGMA user_version = 5;",
        )?;
    }
    if version < 6 {
        // The file's ACID chunk (see `acid`), read when the file is indexed:
        // its length in beats, its root note, loop (1) or one-shot (0). NULL
        // when the file has none. Filled for existing samples by the next
        // catch-up, which reads every file again.
        db.execute_batch(
            "ALTER TABLE files ADD COLUMN acid_beats INTEGER;
             ALTER TABLE files ADD COLUMN acid_root TEXT;
             ALTER TABLE files ADD COLUMN acid_loop INTEGER;
             PRAGMA user_version = 6;",
        )?;
    }
    if version < 7 {
        // Loop (1) or one-shot (0) set by hand; NULL: worked out (see
        // `analysis::looped`).
        db.execute_batch(
            "ALTER TABLE files ADD COLUMN looped INTEGER;
             PRAGMA user_version = 7;",
        )?;
    }
    if version < 8 {
        // Loudness, measured with the waveform (see `waveform::compute`):
        // integrated LUFS and peak in dBFS, NULL when they cannot be
        // measured. `measured` is 0 for a waveform saved before: it counts
        // as stale and is computed again, once, in the background.
        db.execute_batch(
            "ALTER TABLE waveforms ADD COLUMN lufs REAL;
             ALTER TABLE waveforms ADD COLUMN peak_db REAL;
             ALTER TABLE waveforms ADD COLUMN measured INTEGER NOT NULL DEFAULT 0;
             PRAGMA user_version = 8;",
        )?;
    }
    if version < 9 {
        // The codec (`read_info`), filled for existing samples by the next
        // catch-up, which reads every file again.
        db.execute_batch(
            "ALTER TABLE files ADD COLUMN codec TEXT;
             PRAGMA user_version = 9;",
        )?;
    }
    if version < 10 {
        // The kind of sound set by hand: `family` or `family/subtype` of
        // `sound_type::FAMILIES`, '' for none; NULL: worked out from the
        // path.
        db.execute_batch(
            "ALTER TABLE files ADD COLUMN sound_type TEXT;
             PRAGMA user_version = 10;",
        )?;
    }
    if version < 11 {
        // The tempo detected from the sound (see `pulse`), filled as the
        // waveforms are computed again (`MEASURED`).
        db.execute_batch(
            "ALTER TABLE waveforms ADD COLUMN detected_bpm INTEGER;
             PRAGMA user_version = 11;",
        )?;
    }
    if version < 12 {
        // How a tempo stored in `files.bpm` was found: NULL typed by hand,
        // else the method chosen in "Detect BPM": 'name', 'file', 'length'
        // or 'sound'.
        db.execute_batch(
            "ALTER TABLE files ADD COLUMN bpm_origin TEXT;
             PRAGMA user_version = 12;",
        )?;
    }
    if version < 13 {
        // Collection names lowercase: "Drums" and "drums" are the
        // same collection. Two that were apart are merged first, the oldest
        // kept with its colour, so that lowercasing breaks no UNIQUE.
        db.execute_batch(
            "INSERT OR IGNORE INTO collection_files (collection_id, file_id)
                 SELECT kept.id, cf.file_id
                 FROM collection_files cf
                 JOIN collections c ON c.id = cf.collection_id
                 JOIN (SELECT MIN(id) AS id, unicode_lower(name) AS name
                       FROM collections GROUP BY unicode_lower(name)) kept
                   ON kept.name = unicode_lower(c.name);
             DELETE FROM collections
                 WHERE id NOT IN (SELECT MIN(id) FROM collections GROUP BY unicode_lower(name));
             UPDATE collections SET name = unicode_lower(name);
             PRAGMA user_version = 13;",
        )?;
    }
    if version < 14 {
        // The timbre's fingerprint (see `timbre`), filled as the waveforms
        // are computed again (`MEASURED`).
        db.execute_batch(
            "ALTER TABLE waveforms ADD COLUMN timbre BLOB;
             PRAGMA user_version = 14;",
        )?;
    }
    if version < 15 {
        // The RMS level, for the crest factor, filled as the waveforms are
        // computed again (`MEASURED`).
        db.execute_batch(
            "ALTER TABLE waveforms ADD COLUMN rms_db REAL;
             PRAGMA user_version = 15;",
        )?;
    }
    if version < 16 {
        // A scanned folder switched off in the Folders window: still
        // followed, its samples left out of every list (see `shown`).
        db.execute_batch(
            "ALTER TABLE folders ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;
             PRAGMA user_version = 16;",
        )?;
    }
    if version < 17 {
        // Where the sound's attacks are (see `pulse::Onsets::attacks`), as
        // `f32` seconds: the regions of the waveform. Filled as the
        // waveforms are computed again (`MEASURED`).
        db.execute_batch(
            "ALTER TABLE waveforms ADD COLUMN attacks BLOB;
             PRAGMA user_version = 17;",
        )?;
    }
    if version < 18 {
        // A print of each sound (see `sound_print`): the samples sharing one
        // are the same sound under several names. Worked out here for the
        // waveforms already saved, their peaks being all it needs.
        db.execute_batch(
            "ALTER TABLE waveforms ADD COLUMN sound INTEGER;
             CREATE INDEX waveforms_sound ON waveforms (sound);",
        )?;
        let prints: Vec<(i64, i64)> = {
            let mut saved = db.prepare(
                "SELECT w.file_id, w.peaks, f.duration_secs
                 FROM waveforms w JOIN files f ON f.id = w.file_id",
            )?;
            let rows = saved.query_map([], |row| {
                let peaks: Vec<u8> = row.get(1)?;
                Ok((row.get(0)?, sound_print(&peaks, row.get(2)?)))
            })?;
            rows.collect::<Result<_, _>>()?
        };
        for (file_id, sound) in prints {
            db.execute(
                "UPDATE waveforms SET sound = ?1 WHERE file_id = ?2",
                params![sound, file_id],
            )?;
        }
        db.execute_batch("PRAGMA user_version = 18;")?;
    }
    if version < 19 {
        // When each sample joined the library, in seconds since 1970 (see
        // `save`). Unknown for those already there: left NULL rather than
        // given the day of the migration.
        db.execute_batch(
            "ALTER TABLE files ADD COLUMN added INTEGER;
             PRAGMA user_version = 19;",
        )?;
    }
    if version < 20 {
        // `MEASURED` 7 changes the tempo of the sounds too long to be loops
        // only: the others are up to date as they are, so that only those
        // are decoded again, not the whole library. A length unknown is
        // measured again.
        db.execute_batch(
            "UPDATE waveforms SET measured = 7
             WHERE measured = 6
               AND file_id IN (SELECT id FROM files WHERE duration_secs <= 64);
             PRAGMA user_version = 20;",
        )?;
    }
    if version < 21 {
        // `MEASURED` 8 finds the attacks past 64 s and past the 256 kept
        // before: a shorter sound with fewer is up to date as it is.
        db.execute_batch(
            "UPDATE waveforms SET measured = 8
             WHERE measured = 7
               AND coalesce(length(attacks), 0) < 256 * 4
               AND file_id IN (SELECT id FROM files WHERE duration_secs <= 64);
             PRAGMA user_version = 21;",
        )?;
    }
    if version < 22 {
        // The finer peaks of a sound (see `waveform::DETAIL_SECONDS`), NULL
        // for one too short to have any: those are up to date as they are.
        db.execute_batch(
            "ALTER TABLE waveforms ADD COLUMN detail BLOB;
             UPDATE waveforms SET measured = 9
             WHERE measured = 8
               AND file_id IN (SELECT id FROM files WHERE duration_secs <= 10.24);
             PRAGMA user_version = 22;",
        )?;
    }
    if version < 23 {
        // Collections replace the tags, and go inside one another. The tags
        // and collections are dropped rather than carried over, which lost
        // those of libraries made by 1.0.0: a later step must carry the
        // user's data over. A name is unique among its siblings, `parent_id`
        // NULL counting as one parent.
        db.execute_batch(
            "DROP TABLE IF EXISTS file_tags;
             DROP TABLE IF EXISTS tags;
             DROP TABLE collection_files;
             DROP TABLE collections;
             CREATE TABLE collections (
                 id        INTEGER PRIMARY KEY,
                 name      TEXT NOT NULL,
                 parent_id INTEGER REFERENCES collections(id) ON DELETE CASCADE,
                 color_id  INTEGER REFERENCES colors(id) ON DELETE SET NULL
             );
             CREATE UNIQUE INDEX collections_name ON collections (COALESCE(parent_id, 0), name);
             CREATE TABLE collection_files (
                 collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
                 file_id       INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
                 PRIMARY KEY (collection_id, file_id)
             );
             PRAGMA user_version = 23;",
        )?;
    }
    db.execute_batch("COMMIT")?;
    Ok(())
}

/// How many copies `back_up` keeps.
const BACKUPS_KEPT: usize = 2;

/// Copies a database about to change schema into `backups/` beside it, named
/// after the schema it leaves (`samplz-v22.db`), so that a migration that
/// loses data can be undone by hand; the two latest copies are kept. Nothing
/// for a database in memory. `VACUUM INTO` gives a consistent copy while
/// another process has it open, but cannot run inside a transaction: hence
/// before `migrate` takes its lock.
fn back_up(db: &Connection, version: i64) -> Result<(), Box<dyn Error>> {
    let Some(path) = db.path().filter(|path| !path.is_empty()) else {
        return Ok(());
    };
    let path = Path::new(path);
    let folder = path.parent().unwrap_or(Path::new(".")).join("backups");
    fs::create_dir_all(&folder)?;
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("samplz");
    let copy = folder.join(format!("{stem}-v{version}.db"));
    if !copy.exists() {
        // Written aside then renamed, so that a copy cut short never counts
        // as one; the process id keeps two processes from sharing it.
        let part = folder.join(format!("{stem}-v{version}.db.{}.part", std::process::id()));
        let _ = fs::remove_file(&part);
        db.execute("VACUUM INTO ?1", [path_as_text(&part)?])?;
        fs::rename(&part, &copy)?;
    }

    let prefix = format!("{stem}-v");
    let mut copies: Vec<(i64, PathBuf)> = fs::read_dir(&folder)?
        .filter_map(|entry| {
            let path = entry.ok()?.path();
            let name = path.file_name()?.to_str()?;
            let version = name
                .strip_prefix(&prefix)?
                .strip_suffix(".db")?
                .parse()
                .ok()?;
            Some((version, path))
        })
        .collect();
    copies.sort();
    let older = copies.len().saturating_sub(BACKUPS_KEPT);
    for (_, old) in &copies[..older] {
        fs::remove_file(old)?;
    }
    Ok(())
}

/// Remembers a scanned folder, so that `samplz watch` follows it.
pub fn add_folder(db: &Connection, path: &Path) -> Result<(), Box<dyn Error>> {
    db.execute(
        "INSERT INTO folders (path) VALUES (?1) ON CONFLICT (path) DO NOTHING",
        [path_as_text(path)?],
    )?;
    Ok(())
}

/// The condition that keeps the samples shown, on the `files` table named
/// `files` in the query: not hidden with a folder removed, and not inside a
/// scanned folder switched off. Worked out at each query rather than kept
/// on each sample: a folder switched off is still followed, and what
/// changes on disk meanwhile needs nothing more to stay out of the lists.
fn shown(files: &str) -> String {
    // What every path inside a folder starts with: its path and the
    // separator, a drive root (`/`, `C:\`) already ending with one.
    let sep = MAIN_SEPARATOR;
    format!(
        "{files}.hidden = 0 AND NOT EXISTS (
             SELECT 1 FROM folders off
             WHERE off.enabled = 0
               AND ({files}.path = off.path
                    OR substr({files}.path, 1, length(rtrim(off.path, '{sep}')) + 1)
                       = rtrim(off.path, '{sep}') || '{sep}'))"
    )
}

/// Switches a scanned folder on or off (see `shown`).
pub fn set_folder_enabled(
    db: &Connection,
    folder: &Path,
    enabled: bool,
) -> Result<(), Box<dyn Error>> {
    let changed = db.execute(
        "UPDATE folders SET enabled = ?2 WHERE path = ?1",
        params![path_as_text(folder)?, enabled],
    )?;
    if changed == 0 {
        return Err(format!("{} is not a scanned folder", folder.display()).into());
    }
    Ok(())
}

/// The scanned folders switched off.
pub fn disabled_folders(db: &Connection) -> Result<Vec<PathBuf>, Box<dyn Error>> {
    let mut query = db.prepare("SELECT path FROM folders WHERE enabled = 0 ORDER BY path")?;
    let rows = query.query_map([], |row| Ok(PathBuf::from(row.get::<_, String>(0)?)))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// The folders scanned so far, in alphabetical order.
pub fn folders(db: &Connection) -> Result<Vec<PathBuf>, Box<dyn Error>> {
    let mut query = db.prepare("SELECT path FROM folders ORDER BY path")?;
    let rows = query.query_map([], |row| Ok(PathBuf::from(row.get::<_, String>(0)?)))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Removes a folder from the library: it is no longer followed, and its
/// samples are hidden, unless another scanned folder still contains them.
/// Their tags and info are kept, in case the folder is added again; their
/// waveforms are deleted. Returns the number of samples hidden.
pub fn remove_folder(db: &Connection, folder: &Path) -> Result<usize, Box<dyn Error>> {
    let removed = db.execute(
        "DELETE FROM folders WHERE path = ?1",
        [path_as_text(folder)?],
    )?;
    if removed == 0 {
        return Err(format!("{} is not a scanned folder", folder.display()).into());
    }
    let others = folders(db)?;

    let mut hidden = 0;
    for path in files_under(db, folder)? {
        if others.iter().any(|other| path.starts_with(other)) {
            continue;
        }
        let text = path_as_text(&path)?;
        db.execute("UPDATE files SET hidden = 1 WHERE path = ?1", [text])?;
        db.execute(
            "DELETE FROM waveforms WHERE file_id = (SELECT id FROM files WHERE path = ?1)",
            [text],
        )?;
        hidden += 1;
    }
    Ok(hidden)
}

/// Moves the scanned folder `old` to `new`, with the scanned folders inside
/// it, its samples keeping their `id` (see `rename`). Returns the number of
/// samples moved.
pub fn move_folder(db: &Connection, old: &Path, new: &Path) -> Result<usize, Box<dyn Error>> {
    let moved = rename(db, old, new)?;
    let from = path_as_text(old)?;
    db.execute(
        &format!(
            "UPDATE folders SET path = :new || substr(path, length(:path) + 1) WHERE {UNDER_PATH}"
        ),
        named_params! {
            ":path": from,
            ":prefix": folder_prefix(from),
            ":new": path_as_text(new)?,
        },
    )?;
    Ok(moved)
}

/// The number of samples shown (not hidden) in `folder` or its subfolders.
pub fn count_under(db: &Connection, folder: &Path) -> Result<u32, Box<dyn Error>> {
    let folder = path_as_text(folder)?;
    let count = db.query_row(
        &format!("SELECT COUNT(*) FROM files WHERE hidden = 0 AND {UNDER_PATH}"),
        named_params! { ":path": folder, ":prefix": folder_prefix(folder) },
        |row| row.get(0),
    )?;
    Ok(count)
}

/// The samples in the database located in `folder` or its subfolders.
pub fn files_under(db: &Connection, folder: &Path) -> Result<Vec<PathBuf>, Box<dyn Error>> {
    let folder = path_as_text(folder)?;
    let mut query = db.prepare(&format!("SELECT path FROM files WHERE {UNDER_PATH}"))?;
    let rows = query.query_map(
        named_params! { ":path": folder, ":prefix": folder_prefix(folder) },
        |row| Ok(PathBuf::from(row.get::<_, String>(0)?)),
    )?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// The samples located in `folder` or its subfolders whose waveform was
/// measured, with the stamp their file had then.
pub fn stamps_under(
    db: &Connection,
    folder: &Path,
) -> Result<Vec<(PathBuf, FileStamp)>, Box<dyn Error>> {
    let folder = path_as_text(folder)?;
    let mut query = db.prepare(&format!(
        "SELECT path, size, modified FROM files JOIN waveforms ON file_id = files.id
         WHERE {UNDER_PATH}"
    ))?;
    let rows = query.query_map(
        named_params! { ":path": folder, ":prefix": folder_prefix(folder) },
        |row| {
            let stamp = FileStamp {
                size: row.get(1)?,
                modified: row.get(2)?,
            };
            Ok((PathBuf::from(row.get::<_, String>(0)?), stamp))
        },
    )?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Removes the sample at `path` from the database, or every sample it
/// contains if it is a folder, along with their tags. Returns the number of
/// samples removed.
pub fn forget(db: &Connection, path: &Path) -> Result<usize, Box<dyn Error>> {
    let path = path_as_text(path)?;
    let forgotten = db.execute(
        &format!("DELETE FROM files WHERE {UNDER_PATH}"),
        named_params! { ":path": path, ":prefix": folder_prefix(path) },
    )?;
    Ok(forgotten)
}

/// Forgets the sample recorded at exactly `path`, not those below it.
pub fn forget_file(db: &Connection, path: &Path) -> Result<usize, Box<dyn Error>> {
    let forgotten = db.execute("DELETE FROM files WHERE path = ?1", [path_as_text(path)?])?;
    Ok(forgotten)
}

/// Applies a rename or a move to the database: the sample (or every sample in
/// the folder) changes path but keeps its `id`, hence its tags. Returns the
/// number of samples renamed.
pub fn rename(db: &Connection, old: &Path, new: &Path) -> Result<usize, Box<dyn Error>> {
    let old = path_as_text(old)?;
    // Nothing recorded at the old path: nothing to rename. This is the case
    // when the move was already applied (`move_sample`, then the watcher
    // reporting the same rename) or for a file coming from outside (a
    // converted copy renamed from its `.part`): the row already at the new
    // path is the right one, and must not be forgotten below.
    let recorded: u32 = db.query_row(
        &format!("SELECT COUNT(*) FROM files WHERE {UNDER_PATH}"),
        named_params! { ":path": old, ":prefix": folder_prefix(old) },
        |row| row.get(0),
    )?;
    if recorded == 0 {
        return Ok(0);
    }
    // If a sample already sat at the new path (overwritten file), it is
    // replaced: otherwise the UNIQUE constraint would make the update fail.
    forget(db, new)?;
    // Replaces the start of the path: `/a/kick.wav` becomes `/b/kick.wav`,
    // `/a/drums/kick.wav` becomes `/b/drums/kick.wav`.
    let renamed = db.execute(
        &format!(
            "UPDATE files SET path = :new || substr(path, length(:path) + 1) WHERE {UNDER_PATH}"
        ),
        named_params! {
            ":path": old,
            ":prefix": folder_prefix(old),
            ":new": path_as_text(new)?,
        },
    )?;
    Ok(renamed)
}

/// Moves samples, each from exactly the first path to the second, keeping
/// their `id`: all at once, since one may take the path another leaves. A
/// sample at the end of a move and not moved itself was overwritten, and is
/// removed. Unlike `rename`, it goes through the index on `path`, for the
/// thousands of samples of a pack. Returns how many were moved, and removed.
pub fn move_files<'a>(
    db: &Connection,
    moves: impl IntoIterator<Item = (&'a Path, &'a Path)>,
) -> Result<(usize, usize), Box<dyn Error>> {
    let mut leaving = db.prepare("UPDATE files SET path = ?2 WHERE path = ?1")?;
    let mut moving = Vec::new();
    for (old, new) in moves {
        // Out of the way of the others: no path of a file starts so.
        let aside = format!("moving:{}", moving.len());
        if leaving.execute(params![path_as_text(old)?, aside])? > 0 {
            moving.push((aside, new));
        }
    }
    let mut overwritten = 0;
    for (aside, new) in &moving {
        overwritten += forget_file(db, new)?;
        leaving.execute(params![aside, path_as_text(new)?])?;
    }
    Ok((moving.len(), overwritten))
}

/// "The `path` column is `:path`, or starts with `:prefix`", where `:prefix`
/// is `:path` seen as a folder (see `folder_prefix`). No `LIKE`: a `_` or a
/// `%` in a folder name would act as a wildcard.
const UNDER_PATH: &str = "(path = :path OR substr(path, 1, length(:prefix)) = :prefix)";

/// `path` followed by the system's separator (`/` on Mac and Linux, `\` on
/// Windows): what every path inside that folder starts with. Without the
/// separator, `/samples/kick` would also match `/samples/kicks/…`. A drive
/// root (`/`, `C:\`) already ends with one.
fn folder_prefix(path: &str) -> String {
    if path.ends_with(MAIN_SEPARATOR) {
        path.to_string()
    } else {
        format!("{path}{MAIN_SEPARATOR}")
    }
}

/// Adds a sample to the database, or updates its info if it is already there.
/// Returns the sample's `id`.
pub fn save(db: &Connection, info: &SampleInfo) -> Result<i64, Box<dyn Error>> {
    let path = path_as_text(&info.path)?;

    // `ON CONFLICT … DO UPDATE` updates the existing row instead of replacing
    // it: the sample keeps its `id`, hence its tags. `RETURNING id` gives
    // that `id` in both cases, insert or update. A sample hidden with its
    // folder shows again when found again. `added` is only written with a
    // new row: a sample scanned again keeps the day it joined the library.
    let id = db.query_row(
        "INSERT INTO files (path, duration_secs, sample_rate, channels, bits,
                            acid_beats, acid_root, acid_loop, codec, added)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, CAST(strftime('%s', 'now') AS INTEGER))
         ON CONFLICT (path) DO UPDATE SET
             duration_secs = excluded.duration_secs,
             sample_rate   = excluded.sample_rate,
             channels      = excluded.channels,
             bits          = excluded.bits,
             codec         = excluded.codec,
             acid_beats    = excluded.acid_beats,
             acid_root     = excluded.acid_root,
             acid_loop     = excluded.acid_loop,
             hidden        = 0
         RETURNING id",
        params![
            path,
            info.duration_secs,
            info.sample_rate,
            info.channels,
            info.bits,
            info.acid.as_ref().map(|a| a.beats),
            info.acid.as_ref().and_then(|a| a.root.clone()),
            info.acid.as_ref().map(|a| a.looped),
            info.codec,
        ],
        |row| row.get(0),
    )?;
    Ok(id)
}

/// Every sample shown (not hidden): its `id` and its path, sorted by path.
pub fn all_files(db: &Connection) -> Result<Vec<(i64, PathBuf)>, Box<dyn Error>> {
    let mut query = db.prepare(&format!(
        "SELECT id, path FROM files WHERE {} ORDER BY path",
        shown("files")
    ))?;
    let rows = query.query_map([], |row| {
        Ok((row.get(0)?, PathBuf::from(row.get::<_, String>(1)?)))
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Like `all_files`, with the stamp each file had when it was last measured,
/// `None` when it never was, or by an older version measuring less.
#[allow(clippy::type_complexity)]
pub fn all_files_measured(
    db: &Connection,
) -> Result<Vec<(i64, PathBuf, Option<FileStamp>)>, Box<dyn Error>> {
    let mut query = db.prepare(&format!(
        "SELECT files.id, files.path, waveforms.size, waveforms.modified
         FROM files LEFT JOIN waveforms
             ON waveforms.file_id = files.id AND waveforms.measured = ?1
         WHERE {} ORDER BY files.path",
        shown("files")
    ))?;
    let rows = query.query_map([MEASURED], |row| {
        let stamp = match (row.get(2)?, row.get(3)?) {
            (Some(size), Some(modified)) => Some(FileStamp { size, modified }),
            _ => None,
        };
        Ok((row.get(0)?, PathBuf::from(row.get::<_, String>(1)?), stamp))
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// The cached waveform of a sample, or `None` if there is none or if it is
/// stale. The file's size and modification date are saved with the
/// waveform: if either has changed, the file has changed and the waveform
/// must be computed again.
pub fn waveform(
    db: &Connection,
    file_id: i64,
    stamp: FileStamp,
) -> Result<Option<Vec<Peak>>, Box<dyn Error>> {
    let bytes: Option<Vec<u8>> = db
        .query_row(
            "SELECT peaks FROM waveforms
             WHERE file_id = ?1 AND size = ?2 AND modified = ?3 AND measured = ?4",
            params![file_id, stamp.size, stamp.modified, MEASURED],
            |row| row.get(0),
        )
        .optional()?;
    Ok(bytes.map(|b| waveform::from_bytes(&b)))
}

/// The cached peaks of a sample, up to date or not (the file is not looked
/// at): what the list draws in a row, before the background pass measures
/// it again. `None` when never measured.
pub fn cached_peaks(db: &Connection, file_id: i64) -> Result<Option<Vec<Peak>>, Box<dyn Error>> {
    let bytes: Option<Vec<u8>> = db
        .query_row(
            "SELECT peaks FROM waveforms WHERE file_id = ?1",
            [file_id],
            |row| row.get(0),
        )
        .optional()?;
    Ok(bytes.map(|b| waveform::from_bytes(&b)))
}

/// Whether the cached waveform of a sample is up to date, without reading
/// its peaks.
pub fn has_waveform(
    db: &Connection,
    file_id: i64,
    stamp: FileStamp,
) -> Result<bool, Box<dyn Error>> {
    let found = db
        .query_row(
            "SELECT 1 FROM waveforms
             WHERE file_id = ?1 AND size = ?2 AND modified = ?3 AND measured = ?4",
            params![file_id, stamp.size, stamp.modified, MEASURED],
            |_| Ok(()),
        )
        .optional()?;
    Ok(found.is_some())
}

/// A print of a sound, from its waveform's peaks as stored and its length to
/// the millisecond: two samples with the same one are the same sound, under
/// another name or in another folder (FNV-1a, 64 bits). The peaks rather
/// than the file's bytes: on the Linux library, a pack's same loop named
/// after two instruments differed by 24 bytes of metadata.
pub fn sound_print(peaks: &[u8], duration_secs: Option<f64>) -> i64 {
    let millis = duration_secs.map_or(-1, |secs| (secs * 1000.0).round() as i64);
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in peaks.iter().chain(&millis.to_le_bytes()) {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash as i64
}

/// Saves a sample's waveform, replacing the previous one.
pub fn save_waveform(
    db: &Connection,
    file_id: i64,
    stamp: FileStamp,
    peaks: &[Peak],
    measures: waveform::Measures,
) -> Result<(), Box<dyn Error>> {
    let bytes = waveform::to_bytes(peaks);
    let duration_secs: Option<f64> = db.query_row(
        "SELECT duration_secs FROM files WHERE id = ?1",
        [file_id],
        |row| row.get(0),
    )?;
    db.execute(
        "INSERT OR REPLACE INTO waveforms
             (file_id, size, modified, peaks, lufs, peak_db, detected_bpm, timbre, measured, rms_db,
              sound)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            file_id,
            stamp.size,
            stamp.modified,
            &bytes,
            measures.lufs,
            measures.peak_db,
            measures.tempo,
            measures.timbre.map(|timbre| timbre.to_bytes()),
            MEASURED,
            measures.rms_db,
            sound_print(&bytes, duration_secs),
        ],
    )?;
    Ok(())
}

/// Saves where a sound's attacks are, in its waveform's row (written just
/// before by `save_waveform`).
pub fn save_attacks(db: &Connection, file_id: i64, attacks: &[f32]) -> Result<(), Box<dyn Error>> {
    let bytes: Vec<u8> = attacks
        .iter()
        .flat_map(|seconds| seconds.to_le_bytes())
        .collect();
    db.execute(
        "UPDATE waveforms SET attacks = ?2 WHERE file_id = ?1",
        params![file_id, bytes],
    )?;
    Ok(())
}

/// Saves a sound's finer peaks, or none, in its waveform's row (written just
/// before by `save_waveform`).
pub fn save_detail(
    db: &Connection,
    file_id: i64,
    detail: Option<&[Peak]>,
) -> Result<(), Box<dyn Error>> {
    db.execute(
        "UPDATE waveforms SET detail = ?2 WHERE file_id = ?1",
        params![file_id, detail.map(waveform::to_bytes)],
    )?;
    Ok(())
}

/// A sample's finer peaks if its waveform is up to date: `Some(None)` for a
/// sound too short to have any.
pub fn detail(
    db: &Connection,
    file_id: i64,
    stamp: FileStamp,
) -> Result<Option<Option<Vec<Peak>>>, Box<dyn Error>> {
    let bytes: Option<Option<Vec<u8>>> = db
        .query_row(
            "SELECT detail FROM waveforms
             WHERE file_id = ?1 AND size = ?2 AND modified = ?3 AND measured = ?4",
            params![file_id, stamp.size, stamp.modified, MEASURED],
            |row| row.get(0),
        )
        .optional()?;
    Ok(bytes.map(|bytes| bytes.map(|bytes| waveform::from_bytes(&bytes))))
}

/// Where a sample's attacks are, in seconds, if its waveform is up to date.
pub fn attacks(
    db: &Connection,
    file_id: i64,
    stamp: FileStamp,
) -> Result<Option<Vec<f32>>, Box<dyn Error>> {
    let bytes: Option<Option<Vec<u8>>> = db
        .query_row(
            "SELECT attacks FROM waveforms
             WHERE file_id = ?1 AND size = ?2 AND modified = ?3 AND measured = ?4",
            params![file_id, stamp.size, stamp.modified, MEASURED],
            |row| row.get(0),
        )
        .optional()?;
    Ok(bytes.map(|bytes| {
        bytes
            .unwrap_or_default()
            .as_chunks::<4>()
            .0
            .iter()
            .map(|chunk| f32::from_le_bytes(*chunk))
            .collect()
    }))
}

/// A sample's `id`, path and timbre.
pub type SampleTimbre = (i64, PathBuf, Fingerprint);

/// The timbre of every sample shown that has one.
pub fn timbres(db: &Connection) -> Result<Vec<SampleTimbre>, Box<dyn Error>> {
    let mut query = db.prepare(&format!(
        "SELECT f.id, f.path, w.timbre FROM files f JOIN waveforms w ON w.file_id = f.id
         WHERE {} AND w.timbre IS NOT NULL ORDER BY f.path",
        shown("f")
    ))?;
    let rows = query.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            PathBuf::from(row.get::<_, String>(1)?),
            row.get::<_, Vec<u8>>(2)?,
        ))
    })?;
    let mut timbres = Vec::new();
    for row in rows {
        let (id, path, bytes) = row?;
        if let Some(fingerprint) = Fingerprint::from_bytes(&bytes) {
            timbres.push((id, path, fingerprint));
        }
    }
    Ok(timbres)
}

/// A sample's timbre, from its waveform's row, whatever its age: `None`
/// until measured, or for a silent sound.
pub fn timbre(db: &Connection, file_id: i64) -> Result<Option<Fingerprint>, Box<dyn Error>> {
    let bytes: Option<Option<Vec<u8>>> = db
        .query_row(
            "SELECT timbre FROM waveforms WHERE file_id = ?1",
            [file_id],
            |row| row.get(0),
        )
        .optional()?;
    Ok(bytes.flatten().and_then(|b| Fingerprint::from_bytes(&b)))
}

/// What tells whether a file has changed since a waveform was computed:
/// its size in bytes and its modification date (milliseconds since 1970).
/// `#[derive(Clone, Copy)]` lets it be passed around by value, like a number.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct FileStamp {
    pub size: i64,
    pub modified: i64,
}

impl FileStamp {
    /// Reads the stamp of the file at `path` from the file system.
    pub fn read(path: &Path) -> Result<FileStamp, Box<dyn Error>> {
        let metadata = fs::metadata(path)?;
        let modified = metadata.modified()?.duration_since(UNIX_EPOCH)?;
        Ok(FileStamp {
            size: metadata.len() as i64,
            modified: modified.as_millis() as i64,
        })
    }
}

/// A sample's `id` from its path, or `None` if it is not in the database.
pub fn file_id(db: &Connection, path: &Path) -> Result<Option<i64>, Box<dyn Error>> {
    let path = path_as_text(path)?;
    // `optional()` turns "no row found", which would be an error for
    // `query_row`, into a plain `None`.
    let id = db
        .query_row("SELECT id FROM files WHERE path = ?1", [path], |row| {
            row.get(0)
        })
        .optional()?;
    Ok(id)
}

/// The `id` of a sample, an error when it is not in the database.
pub fn require_file_id(db: &Connection, path: &Path) -> Result<i64, Box<dyn Error>> {
    file_id(db, path)?.ok_or_else(|| format!("{} is not in the database", path.display()).into())
}

/// A colour of the palette: `hex` is `#rrggbb`.
#[derive(Serialize)]
pub struct Color {
    pub id: i64,
    pub name: String,
    pub hex: String,
}

/// The palette, in its order.
pub fn colors(db: &Connection) -> Result<Vec<Color>, Box<dyn Error>> {
    let mut query = db.prepare("SELECT id, name, hex FROM colors ORDER BY position, id")?;
    let rows = query.query_map([], |row| {
        Ok(Color {
            id: row.get(0)?,
            name: row.get(1)?,
            hex: row.get(2)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// `#rrggbb`, lowercase, as an `<input type="color">` gives it.
fn check_hex(hex: &str) -> Result<String, Box<dyn Error>> {
    let hex = hex.trim().to_lowercase();
    let digits = hex.strip_prefix('#').unwrap_or("");
    if digits.len() != 6 || !digits.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!("invalid colour: \"{hex}\" (expected #rrggbb)").into());
    }
    Ok(hex)
}

/// Adds a colour at the end of the palette and returns its `id`.
pub fn add_color(db: &Connection, name: &str, hex: &str) -> Result<i64, Box<dyn Error>> {
    let id = db.query_row(
        "INSERT INTO colors (name, hex, position)
         VALUES (?1, ?2, (SELECT COALESCE(MAX(position), 0) + 1 FROM colors))
         RETURNING id",
        params![name.trim(), check_hex(hex)?],
        |row| row.get(0),
    )?;
    Ok(id)
}

/// Renames a colour or changes its value.
pub fn update_color(db: &Connection, id: i64, name: &str, hex: &str) -> Result<(), Box<dyn Error>> {
    db.execute(
        "UPDATE colors SET name = ?1, hex = ?2 WHERE id = ?3",
        params![name.trim(), check_hex(hex)?, id],
    )?;
    Ok(())
}

/// How many collections use a colour.
pub fn color_usage(db: &Connection, id: i64) -> Result<u32, Box<dyn Error>> {
    let usage = db.query_row(
        "SELECT COUNT(*) FROM collections WHERE color_id = ?1",
        [id],
        |row| row.get(0),
    )?;
    Ok(usage)
}

/// Deletes a colour; its collections are left without colour.
pub fn delete_color(db: &Connection, id: i64) -> Result<(), Box<dyn Error>> {
    db.execute("DELETE FROM colors WHERE id = ?1", [id])?;
    Ok(())
}

/// Gives a collection a colour, or none (`None`).
pub fn set_collection_color(
    db: &Connection,
    collection_id: i64,
    color_id: Option<i64>,
) -> Result<(), Box<dyn Error>> {
    db.execute(
        "UPDATE collections SET color_id = ?1 WHERE id = ?2",
        params![color_id, collection_id],
    )?;
    Ok(())
}

/// Marks a sample as a favorite, or no longer.
pub fn set_favorite(db: &Connection, file_id: i64, favorite: bool) -> Result<(), Box<dyn Error>> {
    db.execute(
        "UPDATE files SET favorite = ?1 WHERE id = ?2",
        params![favorite, file_id],
    )?;
    Ok(())
}

/// Sets a sample's tempo by hand: `Some(0)` for none, `None` to go back to
/// the one worked out from the name or the length.
pub fn set_tempo(db: &Connection, file_id: i64, bpm: Option<u32>) -> Result<(), Box<dyn Error>> {
    db.execute(
        "UPDATE files SET bpm = ?1, bpm_origin = NULL WHERE id = ?2",
        params![bpm, file_id],
    )?;
    Ok(())
}

/// Sets a sample's tempo to the one a method found on request ("Detect
/// BPM"), over any other, even one typed by hand. `origin`: the method,
/// "name", "file", "length" or "sound".
pub fn set_detected_tempo(
    db: &Connection,
    file_id: i64,
    bpm: u32,
    origin: &str,
) -> Result<(), Box<dyn Error>> {
    db.execute(
        "UPDATE files SET bpm = ?1, bpm_origin = ?2 WHERE id = ?3",
        params![bpm, origin, file_id],
    )?;
    Ok(())
}

/// Sets a sample's key by hand, in sharps ("A#m"): `Some("")` for none,
/// `None` to go back to the one read in the name.
pub fn set_key(db: &Connection, file_id: i64, key: Option<&str>) -> Result<(), Box<dyn Error>> {
    db.execute(
        "UPDATE files SET key = ?1 WHERE id = ?2",
        params![key, file_id],
    )?;
    Ok(())
}

/// Sets a sample as a loop or a one-shot by hand; `None` goes back to the
/// value worked out.
pub fn set_loop(db: &Connection, file_id: i64, looped: Option<bool>) -> Result<(), Box<dyn Error>> {
    db.execute(
        "UPDATE files SET looped = ?1 WHERE id = ?2",
        params![looped, file_id],
    )?;
    Ok(())
}

/// Sets a sample's kind of sound by hand: `Some("")` for none, `None` to go
/// back to the one worked out from the path.
pub fn set_sound_type(
    db: &Connection,
    file_id: i64,
    sound_type: Option<&str>,
) -> Result<(), Box<dyn Error>> {
    db.execute(
        "UPDATE files SET sound_type = ?1 WHERE id = ?2",
        params![sound_type, file_id],
    )?;
    Ok(())
}

/// A collection: samples gathered by hand. A sample can be in several, and
/// a collection inside another.
#[derive(Serialize)]
pub struct Collection {
    pub id: i64,
    pub name: String,
    /// The collection it is inside, `None` at the top.
    pub parent_id: Option<i64>,
    /// Samples shown (not hidden) in the collection or in those inside it.
    pub samples: u32,
    /// Its colour in the palette, if it has one.
    pub color_id: Option<i64>,
}

/// The collections, sorted by name; each one's `parent_id` places it in the
/// tree.
pub fn collections(db: &Connection) -> Result<Vec<Collection>, Box<dyn Error>> {
    let mut query = db.prepare(&format!(
        "WITH RECURSIVE under (top, id) AS (
             SELECT id, id FROM collections
             UNION ALL
             SELECT under.top, c.id FROM under JOIN collections c ON c.parent_id = under.id
         )
         SELECT c.id, c.name, c.parent_id, c.color_id,
                (SELECT COUNT(DISTINCT cf.file_id)
                 FROM under
                 JOIN collection_files cf ON cf.collection_id = under.id
                 JOIN files f ON f.id = cf.file_id
                 WHERE under.top = c.id AND {})
         FROM collections c
         ORDER BY c.name",
        shown("f")
    ))?;
    let rows = query.query_map([], |row| {
        Ok(Collection {
            id: row.get(0)?,
            name: row.get(1)?,
            parent_id: row.get(2)?,
            color_id: row.get(3)?,
            samples: row.get(4)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// The tree of the collections: each one's parent and name.
struct Tree {
    parents: HashMap<i64, Option<i64>>,
    names: HashMap<i64, String>,
}

impl Tree {
    fn read(db: &Connection) -> Result<Tree, Box<dyn Error>> {
        let mut query = db.prepare("SELECT id, parent_id, name FROM collections")?;
        let mut tree = Tree {
            parents: HashMap::new(),
            names: HashMap::new(),
        };
        let rows = query.query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, Option<i64>>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;
        for row in rows {
            let (id, parent, name) = row?;
            tree.parents.insert(id, parent);
            tree.names.insert(id, name);
        }
        Ok(tree)
    }

    /// The names from the top down to `id`.
    fn path(&self, id: i64) -> Vec<&str> {
        let mut path = Vec::new();
        let mut at = Some(id);
        // A loop in the tree cannot be made (see `move_collection`); the
        // bound only keeps a damaged database from hanging the search.
        while let Some(id) = at {
            if path.len() > self.names.len() {
                break;
            }
            match self.names.get(&id) {
                Some(name) => path.push(name.as_str()),
                None => break,
            }
            at = self.parents.get(&id).copied().flatten();
        }
        path.reverse();
        path
    }

    /// `ids` and every collection inside them, at any depth.
    fn with_descendants(&self, ids: &[i64]) -> Vec<i64> {
        let mut found: Vec<i64> = ids.to_vec();
        let mut at = 0;
        while at < found.len() {
            let parent = found[at];
            for (&id, &its_parent) in &self.parents {
                if its_parent == Some(parent) && !found.contains(&id) {
                    found.push(id);
                }
            }
            at += 1;
        }
        found
    }

    /// The collections a `#` of the search names: `drops` every one named
    /// so, `track-12/drops` those whose path ends so.
    fn named(&self, text: &str) -> Vec<i64> {
        let wanted: Vec<String> = text
            .split('/')
            .filter(|part| !part.trim().is_empty())
            .map(normalize_name_part)
            .collect();
        if wanted.is_empty() {
            return Vec::new();
        }
        let mut ids: Vec<i64> = self
            .names
            .keys()
            .copied()
            .filter(|&id| {
                self.path(id)
                    .ends_with(&wanted.iter().map(String::as_str).collect::<Vec<_>>())
            })
            .collect();
        ids.sort_unstable();
        ids
    }

    /// Whether `parent` can take a collection: one level only under a
    /// collection at the top, so a collection inside another holds none.
    fn can_hold(&self, parent: i64) -> Result<(), Box<dyn Error>> {
        match self.parents.get(&parent) {
            None => Err("this collection no longer exists".into()),
            Some(Some(_)) => Err("a collection inside another cannot hold any".into()),
            Some(None) => Ok(()),
        }
    }

    /// The sibling of `parent` named `name`, if there is one.
    fn child(&self, parent: Option<i64>, name: &str) -> Option<i64> {
        self.names
            .iter()
            .find(|&(id, its_name)| its_name == name && self.parents.get(id) == Some(&parent))
            .map(|(&id, _)| id)
    }
}

/// A collection's name: lowercase, a run of spaces made a dash ("Track 12"
/// is `track-12`), so that `#track-12` finds it in the search and the
/// inspector's box takes several names separated by spaces. A `/` is
/// refused: it separates the names of a path.
pub fn normalize_name(name: &str) -> Result<String, Box<dyn Error>> {
    let name = normalize_name_part(name);
    if name.is_empty() {
        return Err("a collection needs a name".into());
    }
    if name.contains('/') {
        return Err(format!("a collection's name cannot hold \"/\": \"{name}\"").into());
    }
    Ok(name)
}

fn normalize_name_part(name: &str) -> String {
    name.split_whitespace()
        .collect::<Vec<_>>()
        .join("-")
        .to_lowercase()
}

/// Creates an empty collection, inside `parent` or at the top, and returns
/// its `id`. Two collections side by side cannot have the same name.
pub fn create_collection(
    db: &Connection,
    name: &str,
    parent: Option<i64>,
) -> Result<i64, Box<dyn Error>> {
    let name = normalize_name(name)?;
    let tree = Tree::read(db)?;
    if let Some(parent) = parent {
        tree.can_hold(parent)?;
    }
    if tree.child(parent, &name).is_some() {
        return Err(format!("a collection named \"{name}\" is already there").into());
    }
    let id = db.query_row(
        "INSERT INTO collections (name, parent_id) VALUES (?1, ?2) RETURNING id",
        params![name, parent],
        |row| row.get(0),
    )?;
    Ok(id)
}

/// The collection a name typed in the inspector's box stands for: the only
/// one named so (`drops`), or the one at that path (`track-12/drops`). None
/// named so, it is created, the collections of its path with it. Several
/// named so is an error asking for the path.
pub fn collection_by_name(db: &Connection, text: &str) -> Result<i64, Box<dyn Error>> {
    let text = text.trim().trim_start_matches('#');
    if text
        .split('/')
        .filter(|part| !part.trim().is_empty())
        .count()
        > 2
    {
        return Err(format!("one level only inside a collection: \"{text}\"").into());
    }
    let tree = Tree::read(db)?;
    let found = tree.named(text);
    match found.as_slice() {
        [id] => Ok(*id),
        [] => {
            let mut parent = None;
            for part in text.split('/').filter(|part| !part.trim().is_empty()) {
                let name = normalize_name(part)?;
                parent = Some(match Tree::read(db)?.child(parent, &name) {
                    Some(id) => id,
                    None => create_collection(db, &name, parent)?,
                });
            }
            parent.ok_or_else(|| "a collection needs a name".into())
        }
        several => {
            let paths: Vec<String> = several.iter().map(|&id| tree.path(id).join("/")).collect();
            Err(format!(
                "several collections are named \"{text}\": write one of {}",
                paths.join(", ")
            )
            .into())
        }
    }
}

/// Each collection with itself and those it is inside, up to the top.
pub fn collections_up(db: &Connection) -> Result<HashMap<i64, Vec<i64>>, Box<dyn Error>> {
    let tree = Tree::read(db)?;
    let mut up = HashMap::new();
    for &id in tree.names.keys() {
        let mut chain = vec![id];
        let mut at = tree.parents.get(&id).copied().flatten();
        while let Some(parent) = at {
            if chain.contains(&parent) {
                break;
            }
            chain.push(parent);
            at = tree.parents.get(&parent).copied().flatten();
        }
        up.insert(id, chain);
    }
    Ok(up)
}

/// The samples shown that are in a collection itself, not in those inside
/// it, sorted by path.
pub fn collection_samples(
    db: &Connection,
    collection_id: i64,
) -> Result<Vec<PathBuf>, Box<dyn Error>> {
    let mut query = db.prepare(&format!(
        "SELECT f.path FROM collection_files cf JOIN files f ON f.id = cf.file_id
         WHERE cf.collection_id = ?1 AND {}
         ORDER BY f.path",
        shown("f")
    ))?;
    let rows = query.query_map([collection_id], |row| {
        Ok(PathBuf::from(row.get::<_, String>(0)?))
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// The path of each collection, from the top, its names joined by `/`.
pub fn collection_paths(db: &Connection) -> Result<HashMap<i64, String>, Box<dyn Error>> {
    let tree = Tree::read(db)?;
    Ok(tree
        .names
        .keys()
        .map(|&id| (id, tree.path(id).join("/")))
        .collect())
}

/// Renames a collection and returns its new name. Its samples, its colour
/// and the collections inside it stay.
pub fn rename_collection(
    db: &Connection,
    collection_id: i64,
    name: &str,
) -> Result<String, Box<dyn Error>> {
    let name = normalize_name(name)?;
    let tree = Tree::read(db)?;
    let Some(&parent) = tree.parents.get(&collection_id) else {
        return Err("this collection no longer exists".into());
    };
    match tree.child(parent, &name) {
        Some(id) if id == collection_id => return Ok(name),
        Some(_) => return Err(format!("a collection named \"{name}\" is already there").into()),
        None => {}
    }
    db.execute(
        "UPDATE collections SET name = ?1 WHERE id = ?2",
        params![name, collection_id],
    )?;
    Ok(name)
}

/// Puts a collection inside another, or at the top (`None`), with the
/// collections inside it. Only a collection holding none goes inside one at
/// the top.
pub fn move_collection(
    db: &Connection,
    collection_id: i64,
    parent: Option<i64>,
) -> Result<(), Box<dyn Error>> {
    let tree = Tree::read(db)?;
    let Some(name) = tree.names.get(&collection_id) else {
        return Err("this collection no longer exists".into());
    };
    if let Some(parent) = parent {
        if parent == collection_id {
            return Err("a collection cannot go inside itself".into());
        }
        tree.can_hold(parent)?;
        if tree.parents.values().any(|&its| its == Some(collection_id)) {
            return Err("a collection holding others cannot go inside one".into());
        }
    }
    match tree.child(parent, name) {
        Some(id) if id == collection_id => return Ok(()),
        Some(_) => return Err(format!("a collection named \"{name}\" is already there").into()),
        None => {}
    }
    db.execute(
        "UPDATE collections SET parent_id = ?1 WHERE id = ?2",
        params![parent, collection_id],
    )?;
    Ok(())
}

/// Deletes a collection and those inside it. The samples are not touched.
/// Returns how many collections went.
pub fn delete_collection(db: &Connection, collection_id: i64) -> Result<usize, Box<dyn Error>> {
    let gone = Tree::read(db)?.with_descendants(&[collection_id]).len();
    // `ON DELETE CASCADE` on `parent_id` takes those inside it.
    db.execute("DELETE FROM collections WHERE id = ?1", [collection_id])?;
    Ok(gone)
}

/// The `id`s of the collections inside `collection_id`, at any depth, with
/// it first.
pub fn collection_and_inside(
    db: &Connection,
    collection_id: i64,
) -> Result<Vec<i64>, Box<dyn Error>> {
    Ok(Tree::read(db)?.with_descendants(&[collection_id]))
}

/// Adds samples to a collection; those already in it are left as they are.
/// Returns the number added.
pub fn add_to_collection(
    db: &Connection,
    collection_id: i64,
    file_ids: &[i64],
) -> Result<usize, Box<dyn Error>> {
    let mut added = 0;
    for file_id in file_ids {
        added += db.execute(
            "INSERT OR IGNORE INTO collection_files (collection_id, file_id) VALUES (?1, ?2)",
            [collection_id, *file_id],
        )?;
    }
    Ok(added)
}

/// The `id`s of the collections that already hold every one of `file_ids`.
pub fn collections_holding(db: &Connection, file_ids: &[i64]) -> Result<Vec<i64>, Box<dyn Error>> {
    // One `?` per sample, and SQLite takes at most 32766 of them in a query:
    // a big selection is asked by parts, and only the collections holding
    // every part are kept.
    // A sample named twice would be counted twice by `HAVING`.
    let mut file_ids = file_ids.to_vec();
    file_ids.sort_unstable();
    file_ids.dedup();
    let mut holding: Option<Vec<i64>> = None;
    for part in file_ids.chunks(10_000) {
        let marks = vec!["?"; part.len()].join(", ");
        let mut query = db.prepare(&format!(
            "SELECT collection_id FROM collection_files
             WHERE file_id IN ({marks})
             GROUP BY collection_id
             HAVING COUNT(*) = {}",
            part.len()
        ))?;
        let ids: Vec<i64> = query
            .query_map(params_from_iter(part), |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        holding = Some(match holding {
            None => ids,
            Some(before) => before.into_iter().filter(|id| ids.contains(id)).collect(),
        });
    }
    Ok(holding.unwrap_or_default())
}

/// Takes samples out of a collection (only the links: the samples stay in
/// the library). Returns the number removed.
pub fn remove_from_collection(
    db: &Connection,
    collection_id: i64,
    file_ids: &[i64],
) -> Result<usize, Box<dyn Error>> {
    let mut removed = 0;
    for file_id in file_ids {
        removed += db.execute(
            "DELETE FROM collection_files WHERE collection_id = ?1 AND file_id = ?2",
            [collection_id, *file_id],
        )?;
    }
    Ok(removed)
}

/// The samples in **all** the collections `named` (see `Tree::named`: a
/// sample in a collection inside one counts as in it), and where each of the
/// `words` is found in the path or in the name of a collection holding it
/// (case-insensitive), sorted by path. With no name and no word, every
/// sample shown. Hidden samples (see `remove_folder`) and those of a folder
/// switched off (see `shown`) are left out. `favorites_only`: only the
/// favorites. `collection`: only the samples of that collection and of
/// those inside it.
pub fn search(
    db: &Connection,
    named: &[String],
    words: &[&str],
    favorites_only: bool,
    collection: Option<i64>,
) -> Result<Vec<SampleInfo>, Box<dyn Error>> {
    // The last column: the sound's print, when another sample shown has the
    // same one (see `sound_print`).
    let mut sql = format!(
        "SELECT f.path, f.duration_secs, f.sample_rate, f.channels, f.bits,
                NULL, -- where the tags were: the columns after keep their place
                f.favorite,
                held.collections,
                f.bpm, f.key, f.acid_beats, f.acid_root, f.acid_loop, f.looped,
                w.lufs, w.peak_db, f.codec, f.sound_type, w.detected_bpm, f.bpm_origin,
                w.rms_db,
                CASE WHEN EXISTS (
                    SELECT 1 FROM waveforms w2 JOIN files f2 ON f2.id = w2.file_id
                    WHERE w2.sound = w.sound AND w2.file_id <> f.id AND {})
                THEN w.sound END,
                f.added, w.size
         FROM files f
         LEFT JOIN waveforms w ON w.file_id = f.id AND w.measured >= 1
         -- Gathered once: looked for sample by sample, without an index on
         -- `file_id`, the whole table was read again for each one.
         LEFT JOIN (
             SELECT file_id, group_concat(collection_id ORDER BY collection_id) AS collections
             FROM collection_files GROUP BY file_id
         ) held ON held.file_id = f.id
         WHERE ",
        shown("f2")
    );
    sql.push_str(&shown("f"));
    if favorites_only {
        sql.push_str(" AND f.favorite = 1");
    }
    let tree = Tree::read(db)?;
    // The collections are few: each condition names their `id`s in the
    // query, worked out here from the tree, rather than walking the tree in
    // SQL for every sample.
    let held_in = |ids: &[i64]| {
        let ids = tree.with_descendants(ids);
        if ids.is_empty() {
            return "0".to_string();
        }
        let list: Vec<String> = ids.iter().map(i64::to_string).collect();
        format!(
            "EXISTS (SELECT 1 FROM collection_files cf
                     WHERE cf.file_id = f.id AND cf.collection_id IN ({}))",
            list.join(", ")
        )
    };
    if let Some(collection) = collection {
        sql.push_str(&format!(" AND {}", held_in(&[collection])));
    }
    for name in named {
        sql.push_str(&format!(" AND {}", held_in(&tree.named(name))));
    }
    // `instr` looks for the word as is: with `LIKE`, a `_` (common in sample
    // names) would act as a wildcard. The word is folded here, as the
    // paths are by `unicode_lower`, once per search rather than once per row.
    let mut values = Vec::new();
    for word in words {
        let word = folded(word);
        let naming: Vec<i64> = tree
            .names
            .keys()
            .copied()
            .filter(|&id| {
                tree.path(id)
                    .iter()
                    .any(|name| folded(name).contains(&word))
            })
            .collect();
        values.push(word);
        sql.push_str(&format!(
            " AND (instr(unicode_lower(f.path), ?{}) > 0 OR {})",
            values.len(),
            held_in(&naming)
        ));
    }
    sql.push_str(" ORDER BY f.path");

    let mut query = db.prepare(&sql)?;
    let rows = query.query_map(params_from_iter(&values), |row| {
        let path = PathBuf::from(row.get::<_, String>(0)?);
        let duration_secs: Option<f64> = row.get(1)?;
        // Worked out from the name, the ACID chunk and the length at each
        // search, rather than stored: a renamed file needs nothing more.
        // What was set by hand comes first, then the name, then the chunk.
        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
        let acid_beats: Option<u32> = row.get(10)?;
        let acid_root: Option<String> = row.get(11)?;
        let acid_loop: Option<bool> = row.get(12)?;
        let stored_source = row
            .get::<_, Option<String>>(19)?
            .as_deref()
            .and_then(analysis::Source::from_name)
            .unwrap_or(analysis::Source::Manual);
        let stored_tempo: Option<u32> = row.get(8)?;
        let tempo = match stored_tempo {
            Some(0) => None,
            Some(bpm) => Some((bpm, stored_source)),
            None => analysis::tempo(stem, duration_secs, acid_beats),
        };
        let key = match row.get::<_, Option<String>>(9)? {
            Some(key) if key.is_empty() => None,
            Some(key) => Some(key),
            None => analysis::key_from_name(stem).or(acid_root.clone()),
        };
        let (looped, loop_source) = match row.get::<_, Option<bool>>(13)? {
            Some(looped) => (looped, analysis::Source::Manual),
            None => analysis::looped(&path, acid_loop, tempo.is_some()),
        };
        // The length gives a tempo to a loop only: a one-shot (by hand, its
        // chunk or its words) whose length happens to give a whole tempo
        // keeps none. Nothing else saying it, that tempo is what made it a
        // guessed loop, and stays.
        let tempo = match tempo {
            Some((_, analysis::Source::Length)) if !looped => None,
            tempo => tempo,
        };
        // Last resort, for a loop, or a sound too long to be one (a piece
        // of music): the tempo detected from the sound, better than the one
        // from the length alone (see `pulse`). A one-shot keeps none, and
        // the detection does not make it a loop.
        let detected: Option<u32> = row.get(18)?;
        let long = duration_secs.is_some_and(|seconds| seconds > crate::pulse::MAX_SECONDS);
        let tempo = match (tempo, detected) {
            (None | Some((_, analysis::Source::Length)), Some(bpm))
                if (looped || long) && stored_tempo.is_none() =>
            {
                Some((bpm, analysis::Source::Sound))
            }
            (tempo, _) => tempo,
        };
        // A value no longer in the list counts as not set.
        let chosen = row
            .get::<_, Option<String>>(17)?
            .filter(|chosen| chosen.is_empty() || sound_type::parse(chosen).is_some());
        let (sound_type, type_source) = match chosen {
            Some(chosen) if chosen.is_empty() => (None, Some(analysis::Source::Manual)),
            Some(chosen) => (Some(chosen), Some(analysis::Source::Manual)),
            None => match sound_type::from_path(&path) {
                Some(found) => (Some(found), Some(analysis::Source::Name)),
                None => (None, None),
            },
        };
        Ok(SampleInfo {
            duration_secs,
            sample_rate: row.get(2)?,
            channels: row.get(3)?,
            bits: row.get(4)?,
            favorite: row.get(6)?,
            collections: row
                .get::<_, Option<String>>(7)?
                .map(|ids| ids.split(',').filter_map(|id| id.parse().ok()).collect())
                .unwrap_or_default(),
            bpm: tempo.map(|(bpm, _)| bpm),
            bpm_source: tempo.map(|(_, source)| source),
            bpm_fixed: stored_tempo.is_some_and(|bpm| bpm > 0)
                && stored_source != analysis::Source::Manual,
            key,
            looped,
            loop_source: Some(loop_source),
            sound_type,
            type_source,
            lufs: row.get(14)?,
            peak_db: row.get(15)?,
            rms_db: row.get(20)?,
            crest_db: match (
                row.get::<_, Option<f64>>(15)?,
                row.get::<_, Option<f64>>(20)?,
            ) {
                (Some(peak), Some(rms)) => Some(peak - rms),
                _ => None,
            },
            codec: row.get(16)?,
            duplicate: row
                .get::<_, Option<i64>>(21)?
                .map(|sound| format!("{sound:016x}")),
            added: row.get(22)?,
            size: row.get(23)?,
            acid: acid_loop.map(|looped| acid::Acid {
                beats: acid_beats.unwrap_or(0),
                root: acid_root,
                looped,
            }),
            path,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Paths are stored as text: a file name that is not valid UTF-8 (possible
/// on Linux) could not be found again.
fn path_as_text(path: &Path) -> Result<&str, Box<dyn Error>> {
    Ok(path.to_str().ok_or("file name with invalid characters")?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{collections_of, held, native, put_in};

    /// A new database in memory, at the current schema.
    fn new_db() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        set_up(&db).unwrap();
        db
    }

    /// Saves a sample as `scan` would, with nothing read from a file.
    fn add(db: &Connection, path: &str) -> i64 {
        let info = SampleInfo {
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
        save(db, &info).unwrap()
    }

    fn tag(db: &Connection, file_id: i64, names: &[&str]) {
        for name in names {
            put_in(db, file_id, name);
        }
    }

    /// The paths a search finds, by words typed in the search box.
    fn found(db: &Connection, words: &[&str]) -> Vec<String> {
        search(db, &[], words, false, None)
            .unwrap()
            .into_iter()
            .map(|sample| sample.path.display().to_string())
            .collect()
    }

    #[test]
    fn new_database_reaches_the_current_version() {
        let db = new_db();
        let version: i64 = db
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        assert_eq!(colors(&db).unwrap().len(), 10);
        // Opening it again changes nothing: no step runs twice.
        set_up(&db).unwrap();
        assert_eq!(colors(&db).unwrap().len(), 10);
    }

    #[test]
    fn a_new_scan_keeps_the_id_and_the_tags() {
        let db = new_db();
        let id = add(&db, "/lib/kick.wav");
        tag(&db, id, &["drums"]);
        assert_eq!(add(&db, "/lib/kick.wav"), id);
        assert_eq!(collections_of(&db, id), ["drums"]);
    }

    #[test]
    fn the_day_a_sample_joined_is_kept_and_its_size_comes_with_its_waveform() {
        let db = new_db();
        let id = add(&db, "/lib/kick.wav");
        let before = shown(&db, "/lib/kick.wav");
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs() as i64;
        let added = before.added.unwrap();
        assert!((now - 60..=now).contains(&added), "{added} against {now}");
        assert_eq!(before.size, None);

        // Scanned again later: the same day; a sample of before the
        // migration (no date) gets none either.
        db.execute("UPDATE files SET added = 1000 WHERE id = ?1", [id])
            .unwrap();
        add(&db, "/lib/kick.wav");
        assert_eq!(shown(&db, "/lib/kick.wav").added, Some(1000));
        db.execute("UPDATE files SET added = NULL WHERE id = ?1", [id])
            .unwrap();
        add(&db, "/lib/kick.wav");
        assert_eq!(shown(&db, "/lib/kick.wav").added, None);

        let stamp = FileStamp {
            size: 4321,
            modified: 5,
        };
        save_waveform(&db, id, stamp, &[], waveform::Measures::default()).unwrap();
        assert_eq!(shown(&db, "/lib/kick.wav").size, Some(4321));
    }

    #[test]
    fn collection_names_are_lowercase_with_dashes() {
        let db = new_db();
        let id = add(&db, "/lib/kick.wav");
        tag(&db, id, &["Kick", " kick ", "KICK"]);
        assert_eq!(collections_of(&db, id), ["kick"]);
        assert_eq!(normalize_name("  Track   12 ").unwrap(), "track-12");
        assert!(normalize_name(" ").is_err());
        assert!(normalize_name("a/b").is_err());
    }

    #[test]
    fn a_collection_inside_another_counts_and_is_found_with_it() {
        let db = new_db();
        let kick = add(&db, "/lib/kick.wav");
        let snare = add(&db, "/lib/snare.wav");
        let pad = add(&db, "/lib/pad.wav");
        let drums = create_collection(&db, "drums", None).unwrap();
        let kicks = create_collection(&db, "kicks", Some(drums)).unwrap();
        add_to_collection(&db, drums, &[snare]).unwrap();
        add_to_collection(&db, kicks, &[kick]).unwrap();
        // In both: counted once in the one holding the other.
        add_to_collection(&db, drums, &[kick]).unwrap();
        tag(&db, pad, &["pads"]);

        let counts: HashMap<String, u32> = collections(&db)
            .unwrap()
            .into_iter()
            .map(|c| (c.name, c.samples))
            .collect();
        assert_eq!(counts["drums"], 2);
        assert_eq!(counts["kicks"], 1);
        let mut in_drums: Vec<PathBuf> = search(&db, &[], &[], false, Some(drums))
            .unwrap()
            .into_iter()
            .map(|s| s.path)
            .collect();
        in_drums.sort();
        assert_eq!(
            in_drums,
            [Path::new("/lib/kick.wav"), Path::new("/lib/snare.wav")]
        );
        // `#drums` the same; a word finds a collection's name, its parent's
        // too.
        assert_eq!(
            search(&db, &["drums".into()], &[], false, None)
                .unwrap()
                .len(),
            2
        );
        assert_eq!(found(&db, &["kicks"]), ["/lib/kick.wav"]);
        assert_eq!(found(&db, &["drum"]).len(), 2);
        // A name no collection has finds nothing.
        assert!(
            search(&db, &["nothing".into()], &[], false, None)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn a_name_typed_finds_its_collection_or_makes_it() {
        let db = new_db();
        let set = collection_by_name(&db, "Track 12/Drops").unwrap();
        let paths = collection_paths(&db).unwrap();
        assert_eq!(paths[&set], "track-12/drops");
        assert_eq!(collection_by_name(&db, "#drops").unwrap(), set);
        // Two of the same name: the path is asked for.
        let other = collection_by_name(&db, "track-13/drops").unwrap();
        assert!(collection_by_name(&db, "drops").is_err());
        assert_eq!(collection_by_name(&db, "track-13/drops").unwrap(), other);
        // Side by side, two names cannot be the same; apart, they can.
        let track = collection_by_name(&db, "track-12").unwrap();
        assert!(create_collection(&db, "Drops", Some(track)).is_err());
        assert!(create_collection(&db, "drops", None).is_ok());
    }

    #[test]
    fn collections_go_one_level_deep_only() {
        let db = new_db();
        let drums = create_collection(&db, "drums", None).unwrap();
        let kicks = create_collection(&db, "kicks", Some(drums)).unwrap();
        assert!(create_collection(&db, "deep", Some(kicks)).is_err());
        assert!(collection_by_name(&db, "drums/kicks/deep").is_err());
        assert_eq!(collections(&db).unwrap().len(), 2);
        let deep = create_collection(&db, "deep", None).unwrap();
        assert!(move_collection(&db, deep, Some(kicks)).is_err());
        assert!(move_collection(&db, drums, Some(deep)).is_err());
        assert!(move_collection(&db, drums, Some(drums)).is_err());
        assert_eq!(collection_paths(&db).unwrap()[&deep], "deep");
        // Not beside one of the same name.
        let other = create_collection(&db, "kicks", None).unwrap();
        assert!(move_collection(&db, other, Some(drums)).is_err());
        move_collection(&db, deep, Some(drums)).unwrap();
        assert_eq!(collection_paths(&db).unwrap()[&deep], "drums/deep");
    }

    #[test]
    fn deleting_a_collection_deletes_those_inside_it() {
        let db = new_db();
        let id = add(&db, "/lib/kick.wav");
        let drums = create_collection(&db, "drums", None).unwrap();
        let kicks = create_collection(&db, "kicks", Some(drums)).unwrap();
        create_collection(&db, "keep", None).unwrap();
        add_to_collection(&db, kicks, &[id]).unwrap();
        assert_eq!(delete_collection(&db, drums).unwrap(), 2);
        let left: Vec<String> = collections(&db)
            .unwrap()
            .into_iter()
            .map(|c| c.name)
            .collect();
        assert_eq!(left, ["keep"]);
        assert_eq!(found(&db, &[]), ["/lib/kick.wav"]);
    }

    #[test]
    fn removing_a_folder_hides_its_samples_and_keeps_their_tags() {
        let db = new_db();
        add_folder(&db, Path::new(native("/lib"))).unwrap();
        let id = add(&db, native("/lib/kick.wav"));
        tag(&db, id, &["drums"]);

        assert_eq!(remove_folder(&db, Path::new(native("/lib"))).unwrap(), 1);
        assert!(found(&db, &[]).is_empty());
        assert!(held(&db).is_empty());

        // Scanned again: back, with the same id and its tags.
        add_folder(&db, Path::new(native("/lib"))).unwrap();
        assert_eq!(add(&db, native("/lib/kick.wav")), id);
        assert_eq!(found(&db, &[]), [native("/lib/kick.wav")]);
        assert_eq!(collections_of(&db, id), ["drums"]);
    }

    #[test]
    fn a_sample_inside_another_scanned_folder_stays_shown() {
        let db = new_db();
        add_folder(&db, Path::new(native("/lib"))).unwrap();
        add_folder(&db, Path::new(native("/lib/drums"))).unwrap();
        add(&db, native("/lib/drums/kick.wav"));
        add(&db, native("/lib/pad.wav"));
        assert_eq!(remove_folder(&db, Path::new(native("/lib"))).unwrap(), 1);
        assert_eq!(found(&db, &[]), [native("/lib/drums/kick.wav")]);
    }

    #[test]
    fn removing_a_folder_not_scanned_is_refused() {
        let db = new_db();
        assert!(remove_folder(&db, Path::new("/elsewhere")).is_err());
    }

    #[test]
    fn a_folder_does_not_hold_its_namesakes() {
        let db = new_db();
        add(&db, native("/lib/kick/a.wav"));
        add(&db, native("/lib/kicks/b.wav"));
        assert_eq!(count_under(&db, Path::new(native("/lib/kick"))).unwrap(), 1);
        assert_eq!(forget(&db, Path::new(native("/lib/kick"))).unwrap(), 1);
        assert_eq!(found(&db, &[]), [native("/lib/kicks/b.wav")]);
    }

    #[test]
    fn forgetting_a_sample_deletes_its_last_tags() {
        let db = new_db();
        let id = add(&db, "/lib/kick.wav");
        tag(&db, id, &["drums"]);
        assert_eq!(forget(&db, Path::new("/lib/kick.wav")).unwrap(), 1);
        assert!(held(&db).is_empty());
    }

    #[test]
    fn renaming_a_folder_keeps_the_ids_and_tags() {
        let db = new_db();
        let kick = add(&db, native("/lib/drums/kick.wav"));
        let snare = add(&db, native("/lib/drums/deep/snare.wav"));
        tag(&db, kick, &["drums"]);

        let renamed = rename(
            &db,
            Path::new(native("/lib/drums")),
            Path::new(native("/lib/perc")),
        )
        .unwrap();
        assert_eq!(renamed, 2);
        assert_eq!(
            file_id(&db, Path::new(native("/lib/perc/kick.wav"))).unwrap(),
            Some(kick)
        );
        assert_eq!(
            file_id(&db, Path::new(native("/lib/perc/deep/snare.wav"))).unwrap(),
            Some(snare)
        );
        assert_eq!(collections_of(&db, kick), ["drums"]);
    }

    #[test]
    fn a_rename_already_applied_changes_nothing() {
        let db = new_db();
        let id = add(&db, "/lib/new.wav");
        tag(&db, id, &["drums"]);
        // The watcher reporting a move `move_sample` already applied.
        let renamed = rename(&db, Path::new("/lib/old.wav"), Path::new("/lib/new.wav")).unwrap();
        assert_eq!(renamed, 0);
        assert_eq!(collections_of(&db, id), ["drums"]);
    }

    #[test]
    fn a_rename_over_a_sample_replaces_it() {
        let db = new_db();
        let kept = add(&db, "/lib/a.wav");
        add(&db, "/lib/b.wav");
        rename(&db, Path::new("/lib/a.wav"), Path::new("/lib/b.wav")).unwrap();
        assert_eq!(file_id(&db, Path::new("/lib/b.wav")).unwrap(), Some(kept));
        assert_eq!(found(&db, &[]), ["/lib/b.wav"]);
    }

    #[test]
    fn search_words_match_the_path_or_a_tag() {
        let db = new_db();
        let kick = add(&db, "/lib/Kick_01.wav");
        add(&db, "/lib/Snare_01.wav");
        tag(&db, kick, &["punchy"]);
        assert_eq!(found(&db, &["kick"]), ["/lib/Kick_01.wav"]);
        assert_eq!(found(&db, &["PUNCH"]), ["/lib/Kick_01.wav"]);
        // Every word must be found.
        assert!(found(&db, &["kick", "snare"]).is_empty());
    }

    #[test]
    fn search_folds_case_beyond_ascii() {
        let db = new_db();
        add(&db, "/lib/Été/pad.wav");
        assert_eq!(found(&db, &["été"]), ["/lib/Été/pad.wav"]);
        assert_eq!(found(&db, &["ÉTÉ"]), ["/lib/Été/pad.wav"]);
        // Decomposed, as a file name copied from an old Mac disk has it.
        assert_eq!(found(&db, &["e\u{301}te\u{301}"]), ["/lib/Été/pad.wav"]);
        add(&db, "/mac/E\u{301}te\u{301}/pad.wav");
        assert_eq!(found(&db, &["/mac", "été"]).len(), 1);
    }

    #[test]
    fn search_takes_an_underscore_literally() {
        let db = new_db();
        add(&db, "/lib/kick_1.wav");
        add(&db, "/lib/kickA1.wav");
        // As a `LIKE` wildcard, `_` would also match the `A`.
        assert_eq!(found(&db, &["k_1"]), ["/lib/kick_1.wav"]);
    }

    #[test]
    fn search_by_tags_needs_all_of_them() {
        let db = new_db();
        let both = add(&db, "/lib/a.wav");
        let one = add(&db, "/lib/b.wav");
        tag(&db, both, &["drums", "dry"]);
        tag(&db, one, &["drums"]);
        let tags = ["Drums".to_string(), "dry".to_string()];
        let samples = search(&db, &tags, &[], false, None).unwrap();
        assert_eq!(samples.len(), 1);
        assert_eq!(samples[0].path, Path::new("/lib/a.wav"));
    }

    #[test]
    fn search_filters_favorites_and_collections() {
        let db = new_db();
        let a = add(&db, "/lib/a.wav");
        let b = add(&db, "/lib/b.wav");
        set_favorite(&db, a, true).unwrap();
        let collection = create_collection(&db, "Set", None).unwrap();
        add_to_collection(&db, collection, &[b]).unwrap();

        let favorites = search(&db, &[], &[], true, None).unwrap();
        assert_eq!(favorites.len(), 1);
        assert!(favorites[0].favorite);
        let held = search(&db, &[], &[], false, Some(collection)).unwrap();
        assert_eq!(held.len(), 1);
        assert_eq!(held[0].path, Path::new("/lib/b.wav"));
        assert_eq!(held[0].collections, [collection]);
    }

    #[test]
    fn collections_holding_keeps_those_holding_every_sample() {
        let db = new_db();
        let a = add(&db, "/lib/a.wav");
        let b = add(&db, "/lib/b.wav");
        let both = create_collection(&db, "Both", None).unwrap();
        let only_a = create_collection(&db, "Only a", None).unwrap();
        add_to_collection(&db, both, &[a, b]).unwrap();
        add_to_collection(&db, only_a, &[a]).unwrap();
        // Adding twice adds nothing.
        assert_eq!(add_to_collection(&db, both, &[a]).unwrap(), 0);

        assert_eq!(collections_holding(&db, &[a, b]).unwrap(), [both]);
        let mut holding_a = collections_holding(&db, &[a]).unwrap();
        holding_a.sort();
        assert_eq!(holding_a, [both, only_a]);
    }

    #[test]
    fn a_forgotten_sample_leaves_its_collections() {
        let db = new_db();
        let id = add(&db, "/lib/a.wav");
        let collection = create_collection(&db, "Set", None).unwrap();
        add_to_collection(&db, collection, &[id]).unwrap();
        forget(&db, Path::new("/lib/a.wav")).unwrap();
        assert_eq!(collections(&db).unwrap()[0].samples, 0);
    }

    /// The paths of the samples that are the same sound as another one.
    fn duplicates(db: &Connection) -> Vec<String> {
        search(db, &[], &[], false, None)
            .unwrap()
            .into_iter()
            .filter(|sample| sample.duplicate.is_some())
            .map(|sample| sample.path.to_string_lossy().into_owned())
            .collect()
    }

    /// A kick under two names, in two folders, and a snare.
    fn library_with_a_duplicate() -> Connection {
        let db = new_db();
        add_folder(&db, Path::new(native("/lib"))).unwrap();
        add_folder(&db, Path::new(native("/packs"))).unwrap();
        let stamp = FileStamp {
            size: 100,
            modified: 1_000,
        };
        let kick = vec![(-0.5, 0.5), (-0.2, 0.3)];
        let snare = vec![(-0.5, 0.5), (-0.2, 0.4)];
        for (path, peaks) in [
            (native("/lib/kick.wav"), &kick),
            (native("/packs/Kick copy.wav"), &kick),
            (native("/lib/snare.wav"), &snare),
        ] {
            let id = add(&db, path);
            // Another size on disk: the print is of the sound, not the file.
            let stamp = FileStamp {
                size: stamp.size + id,
                ..stamp
            };
            save_waveform(&db, id, stamp, peaks, waveform::Measures::default()).unwrap();
        }
        // Not measured yet: no print, no duplicate.
        add(&db, native("/lib/new.wav"));
        db
    }

    #[test]
    fn the_same_sound_under_two_names_is_a_duplicate() {
        let db = library_with_a_duplicate();
        assert_eq!(
            duplicates(&db),
            [native("/lib/kick.wav"), native("/packs/Kick copy.wav")]
        );
        let samples = search(&db, &[], &[], false, None).unwrap();
        assert_eq!(samples[0].duplicate, samples[3].duplicate);

        // The same peaks over another length are another sound.
        db.execute(
            "UPDATE files SET duration_secs = 2.0 WHERE path = ?1",
            [native("/lib/snare.wav")],
        )
        .unwrap();
        let stamp = FileStamp {
            size: 1,
            modified: 1,
        };
        let snare = require_file_id(&db, Path::new(native("/lib/snare.wav"))).unwrap();
        save_waveform(
            &db,
            snare,
            stamp,
            &[(-0.5, 0.5), (-0.2, 0.3)],
            waveform::Measures::default(),
        )
        .unwrap();
        assert_eq!(duplicates(&db).len(), 2);

        // Its twin in a folder switched off: a sound of its own again.
        set_folder_enabled(&db, Path::new(native("/packs")), false).unwrap();
        assert!(duplicates(&db).is_empty());
    }

    #[test]
    fn waveforms_saved_before_get_their_print_at_the_migration() {
        let db = library_with_a_duplicate();
        db.execute_batch(
            "DROP INDEX waveforms_sound;
             ALTER TABLE waveforms DROP COLUMN sound;
             ALTER TABLE files DROP COLUMN added;
             ALTER TABLE waveforms DROP COLUMN detail;
             PRAGMA user_version = 17;",
        )
        .unwrap();
        set_up(&db).unwrap();
        assert_eq!(
            duplicates(&db),
            [native("/lib/kick.wav"), native("/packs/Kick copy.wav")]
        );
    }

    #[test]
    fn only_long_sounds_are_measured_again_for_their_tempo() {
        let db = new_db();
        let stamp = FileStamp {
            size: 100,
            modified: 1_000,
        };
        let short = add(&db, "/lib/loop.wav");
        let long = add(&db, "/lib/piece.wav");
        db.execute("UPDATE files SET duration_secs = 200 WHERE id = ?1", [long])
            .unwrap();
        for id in [short, long] {
            save_waveform(
                &db,
                id,
                stamp,
                &[(-0.5, 0.5); 4],
                waveform::Measures::default(),
            )
            .unwrap();
        }
        db.execute_batch(
            "UPDATE waveforms SET measured = 6;
             ALTER TABLE waveforms DROP COLUMN detail;
             PRAGMA user_version = 19;",
        )
        .unwrap();
        set_up(&db).unwrap();
        assert!(has_waveform(&db, short, stamp).unwrap());
        assert!(!has_waveform(&db, long, stamp).unwrap());
    }

    #[test]
    fn only_sounds_whose_attacks_were_cut_short_are_measured_again() {
        let db = new_db();
        let stamp = FileStamp {
            size: 100,
            modified: 1_000,
        };
        let few = add(&db, "/lib/loop.wav");
        let many = add(&db, "/lib/busy.wav");
        let long = add(&db, "/lib/piece.wav");
        db.execute("UPDATE files SET duration_secs = 200 WHERE id = ?1", [long])
            .unwrap();
        for (id, count) in [(few, 10), (many, 256), (long, 100)] {
            save_waveform(
                &db,
                id,
                stamp,
                &[(-0.5, 0.5); 4],
                waveform::Measures::default(),
            )
            .unwrap();
            save_attacks(&db, id, &vec![0.5; count]).unwrap();
        }
        db.execute_batch(
            "UPDATE waveforms SET measured = 7;
             ALTER TABLE waveforms DROP COLUMN detail;
             PRAGMA user_version = 20;",
        )
        .unwrap();
        set_up(&db).unwrap();
        assert!(has_waveform(&db, few, stamp).unwrap());
        assert!(!has_waveform(&db, many, stamp).unwrap());
        assert!(!has_waveform(&db, long, stamp).unwrap());
    }

    #[test]
    fn only_sounds_over_ten_seconds_are_measured_again_for_their_finer_peaks() {
        let db = new_db();
        let stamp = FileStamp {
            size: 100,
            modified: 1_000,
        };
        let short = add(&db, "/lib/loop.wav");
        let long = add(&db, "/lib/phrase.wav");
        db.execute("UPDATE files SET duration_secs = 30 WHERE id = ?1", [long])
            .unwrap();
        for id in [short, long] {
            save_waveform(
                &db,
                id,
                stamp,
                &[(-0.5, 0.5); 4],
                waveform::Measures::default(),
            )
            .unwrap();
        }
        db.execute_batch(
            "UPDATE waveforms SET measured = 8;
             ALTER TABLE waveforms DROP COLUMN detail;
             PRAGMA user_version = 21;",
        )
        .unwrap();
        set_up(&db).unwrap();
        assert!(has_waveform(&db, short, stamp).unwrap());
        assert_eq!(detail(&db, short, stamp).unwrap(), Some(None));
        assert!(!has_waveform(&db, long, stamp).unwrap());
    }

    #[test]
    fn a_waveform_is_stale_once_the_file_changes() {
        let db = new_db();
        let id = add(&db, "/lib/a.wav");
        let stamp = FileStamp {
            size: 100,
            modified: 1_000,
        };
        let peaks = vec![(-0.5, 0.5); 4];
        save_waveform(&db, id, stamp, &peaks, waveform::Measures::default()).unwrap();
        assert!(has_waveform(&db, id, stamp).unwrap());
        assert!(waveform(&db, id, stamp).unwrap().is_some());
        let changed = FileStamp {
            size: 100,
            modified: 2_000,
        };
        assert!(!has_waveform(&db, id, changed).unwrap());
        assert!(waveform(&db, id, changed).unwrap().is_none());
    }

    /// The only sample found by `words`, as the interface gets it.
    fn shown(db: &Connection, path: &str) -> SampleInfo {
        let mut samples = search(db, &[], &[path], false, None).unwrap();
        assert_eq!(samples.len(), 1);
        samples.remove(0)
    }

    /// Tempo 120 and key Am from its name, a loop from its folder.
    const BASS: &str = "/lib/Loops/Bass 120BPM Am.wav";

    #[test]
    fn a_tempo_set_by_hand() {
        let db = new_db();
        let id = add(&db, BASS);
        let tempo = |db: &Connection| {
            let sample = shown(db, BASS);
            (sample.bpm, sample.bpm_source, sample.bpm_fixed)
        };
        assert_eq!(tempo(&db), (Some(120), Some(analysis::Source::Name), false));
        set_tempo(&db, id, Some(90)).unwrap();
        assert_eq!(
            tempo(&db),
            (Some(90), Some(analysis::Source::Manual), false)
        );
        // 0: none, to silence a wrong guess.
        set_tempo(&db, id, Some(0)).unwrap();
        assert_eq!(tempo(&db), (None, None, false));
        set_tempo(&db, id, None).unwrap();
        assert_eq!(tempo(&db), (Some(120), Some(analysis::Source::Name), false));
    }

    #[test]
    fn a_tempo_chosen_with_detect_bpm_stays_until_typed_over() {
        let db = new_db();
        let id = add(&db, BASS);
        set_detected_tempo(&db, id, 100, "sound").unwrap();
        let sample = shown(&db, BASS);
        assert_eq!(sample.bpm, Some(100));
        assert_eq!(sample.bpm_source, Some(analysis::Source::Sound));
        assert!(sample.bpm_fixed);
        // Typed by hand afterwards: no longer "chosen with Detect BPM".
        set_tempo(&db, id, Some(95)).unwrap();
        let sample = shown(&db, BASS);
        assert_eq!(sample.bpm_source, Some(analysis::Source::Manual));
        assert!(!sample.bpm_fixed);
    }

    #[test]
    fn the_tempo_detected_from_the_sound_is_a_loop_s_last_resort() {
        let db = new_db();
        let measures = waveform::Measures {
            tempo: Some(97),
            ..Default::default()
        };
        let stamp = FileStamp {
            size: 1,
            modified: 1,
        };
        // A loop without a tempo in its name: the detected one replaces the
        // estimate from the length.
        let groove = add(&db, "/lib/Loops/Groove.wav");
        // Two seconds: four beats at 120, the estimate from the length.
        db.execute(
            "UPDATE files SET duration_secs = 2.0 WHERE id = ?1",
            [groove],
        )
        .unwrap();
        let before = shown(&db, "Groove");
        assert_eq!(before.bpm, Some(120));
        assert_eq!(before.bpm_source, Some(analysis::Source::Length));
        save_waveform(&db, groove, stamp, &[], measures).unwrap();
        let sample = shown(&db, "Groove");
        assert_eq!(sample.bpm, Some(97));
        assert_eq!(sample.bpm_source, Some(analysis::Source::Sound));
        // The name comes first.
        let bass = add(&db, BASS);
        save_waveform(&db, bass, stamp, &[], measures).unwrap();
        assert_eq!(shown(&db, BASS).bpm, Some(120));
        // A tempo silenced by hand stays silent.
        set_tempo(&db, groove, Some(0)).unwrap();
        assert_eq!(shown(&db, "Groove").bpm, None);
        // A one-shot gets none, and does not become a loop.
        let kick = add(&db, "/lib/One Shots/Kick.wav");
        save_waveform(&db, kick, stamp, &[], measures).unwrap();
        let sample = shown(&db, "Kick");
        assert_ne!(sample.bpm, Some(97));
        assert!(!sample.looped);
    }

    #[test]
    fn a_key_set_by_hand() {
        let db = new_db();
        let id = add(&db, BASS);
        assert_eq!(shown(&db, BASS).key.as_deref(), Some("Am"));
        set_key(&db, id, Some("C")).unwrap();
        assert_eq!(shown(&db, BASS).key.as_deref(), Some("C"));
        set_key(&db, id, Some("")).unwrap();
        assert_eq!(shown(&db, BASS).key, None);
        set_key(&db, id, None).unwrap();
        assert_eq!(shown(&db, BASS).key.as_deref(), Some("Am"));
    }

    #[test]
    fn a_loop_set_by_hand() {
        let db = new_db();
        let id = add(&db, BASS);
        let looped = |db: &Connection| {
            let sample = shown(db, BASS);
            (sample.looped, sample.loop_source)
        };
        assert_eq!(looped(&db), (true, Some(analysis::Source::Name)));
        set_loop(&db, id, Some(false)).unwrap();
        assert_eq!(looped(&db), (false, Some(analysis::Source::Manual)));
        set_loop(&db, id, None).unwrap();
        assert_eq!(looped(&db), (true, Some(analysis::Source::Name)));
    }

    #[test]
    fn a_type_set_by_hand() {
        let db = new_db();
        let id = add(&db, BASS);
        let kind = |db: &Connection| {
            let sample = shown(db, BASS);
            (sample.sound_type, sample.type_source)
        };
        assert_eq!(
            kind(&db),
            (Some("bass".to_string()), Some(analysis::Source::Name))
        );
        set_sound_type(&db, id, Some("keys/piano")).unwrap();
        assert_eq!(
            kind(&db),
            (
                Some("keys/piano".to_string()),
                Some(analysis::Source::Manual)
            )
        );
        // '': no type, set by hand.
        set_sound_type(&db, id, Some("")).unwrap();
        assert_eq!(kind(&db), (None, Some(analysis::Source::Manual)));
        // A type no longer in the list counts as not set.
        set_sound_type(&db, id, Some("drums/theremin")).unwrap();
        assert_eq!(
            kind(&db),
            (Some("bass".to_string()), Some(analysis::Source::Name))
        );
        set_sound_type(&db, id, None).unwrap();
        assert_eq!(
            kind(&db),
            (Some("bass".to_string()), Some(analysis::Source::Name))
        );
    }

    #[test]
    fn a_new_colour_goes_at_the_end_of_the_palette() {
        let db = new_db();
        let id = add_color(&db, "  Lime ", " #A0E040 ").unwrap();
        let palette = colors(&db).unwrap();
        assert_eq!(palette.len(), 11);
        let last = palette.last().unwrap();
        assert_eq!(
            (last.id, last.name.as_str(), last.hex.as_str()),
            (id, "Lime", "#a0e040")
        );
    }

    #[test]
    fn a_colour_must_be_rrggbb() {
        let db = new_db();
        for refused in ["red", "a0e040", "#a0e04", "#a0e0400", "#g0e040", ""] {
            assert!(add_color(&db, "Bad", refused).is_err(), "{refused:?}");
        }
        assert_eq!(colors(&db).unwrap().len(), 10);
    }

    #[test]
    fn a_colour_is_renamed_and_changed() {
        let db = new_db();
        let id = colors(&db).unwrap()[0].id;
        update_color(&db, id, "Brick", "#B03020").unwrap();
        let first = &colors(&db).unwrap()[0];
        assert_eq!(
            (first.name.as_str(), first.hex.as_str()),
            ("Brick", "#b03020")
        );
        // A refused value changes nothing.
        assert!(update_color(&db, id, "Other", "brick").is_err());
        assert_eq!(colors(&db).unwrap()[0].name, "Brick");
    }

    #[test]
    fn a_colour_s_use_is_counted_before_deleting_it() {
        let db = new_db();
        let color = colors(&db).unwrap()[0].id;
        let id = add(&db, "/lib/a.wav");
        tag(&db, id, &["set"]);
        let collection = collections(&db).unwrap()[0].id;
        set_collection_color(&db, collection, Some(color)).unwrap();
        assert_eq!(collections(&db).unwrap()[0].color_id, Some(color));
        assert_eq!(color_usage(&db, color).unwrap(), 1);

        delete_color(&db, color).unwrap();
        assert_eq!(collections(&db).unwrap()[0].color_id, None);
        assert_eq!(color_usage(&db, color).unwrap(), 0);
        assert_eq!(collections_of(&db, id), ["set"]);
        // Taken off by hand too.
        let other = colors(&db).unwrap()[0].id;
        set_collection_color(&db, collection, Some(other)).unwrap();
        set_collection_color(&db, collection, None).unwrap();
        assert_eq!(collections(&db).unwrap()[0].color_id, None);
    }

    #[test]
    fn collection_names() {
        let db = new_db();
        create_collection(&db, "  drums ", None).unwrap();
        create_collection(&db, "Été Ambient", None).unwrap();
        assert!(create_collection(&db, "   ", None).is_err());
        // Lowercase: the same collection whatever the case.
        assert!(create_collection(&db, "Drums", None).is_err());
        let names: Vec<String> = collections(&db)
            .unwrap()
            .into_iter()
            .map(|c| c.name)
            .collect();
        assert_eq!(names, ["drums", "été-ambient"]);
    }

    #[test]
    fn renaming_a_collection_keeps_its_samples_and_colour() {
        let db = new_db();
        let kick = add(&db, "/lib/kick.wav");
        let drums = create_collection(&db, "drums", None).unwrap();
        create_collection(&db, "keepers", None).unwrap();
        add_to_collection(&db, drums, &[kick]).unwrap();
        let color = colors(&db).unwrap()[0].id;
        set_collection_color(&db, drums, Some(color)).unwrap();

        assert_eq!(
            rename_collection(&db, drums, " Été Drums ").unwrap(),
            "été-drums"
        );
        let renamed = collections(&db)
            .unwrap()
            .into_iter()
            .find(|c| c.id == drums)
            .unwrap();
        assert_eq!(renamed.name, "été-drums");
        assert_eq!(renamed.samples, 1);
        assert_eq!(renamed.color_id, Some(color));

        // Another collection's name, whatever the case, is refused; its own,
        // in another case, is no change.
        assert!(rename_collection(&db, drums, "Keepers").is_err());
        assert_eq!(
            rename_collection(&db, drums, "ÉTÉ DRUMS").unwrap(),
            "été-drums"
        );
        assert!(rename_collection(&db, drums, "  ").is_err());
        assert!(rename_collection(&db, 999, "gone").is_err());
    }

    #[test]
    fn a_folder_switched_off_leaves_its_samples_out_of_every_list() {
        let db = new_db();
        let kick = add(&db, native("/lib/drums/kick.wav"));
        let pad = add(&db, native("/lib/pads/pad.wav"));
        // Not inside `/lib/drums`, though its path starts alike.
        add(&db, native("/lib/drums2/snare.wav"));
        for folder in [native("/lib"), native("/lib/drums")] {
            add_folder(&db, Path::new(folder)).unwrap();
        }
        tag(&db, kick, &["punchy"]);
        tag(&db, pad, &["punchy"]);
        let paths = |db: &Connection| -> Vec<String> {
            search(db, &[], &[], false, None)
                .unwrap()
                .into_iter()
                .map(|sample| sample.path.to_string_lossy().into_owned())
                .collect()
        };

        // The folder inside the other one, off: its samples alone leave.
        set_folder_enabled(&db, Path::new(native("/lib/drums")), false).unwrap();
        assert_eq!(
            paths(&db),
            [native("/lib/drums2/snare.wav"), native("/lib/pads/pad.wav")]
        );
        assert_eq!(all_files(&db).unwrap().len(), 2);
        assert_eq!(held(&db), [("punchy".to_string(), 1)]);
        assert_eq!(
            disabled_folders(&db).unwrap(),
            [PathBuf::from(native("/lib/drums"))]
        );
        // Still counted in its folder, and still in its collection.
        assert_eq!(
            count_under(&db, Path::new(native("/lib/drums"))).unwrap(),
            1
        );

        // The folder holding everything, off: nothing is shown.
        set_folder_enabled(&db, Path::new(native("/lib")), false).unwrap();
        assert!(paths(&db).is_empty());

        // Both on again: everything back as it was.
        set_folder_enabled(&db, Path::new(native("/lib")), true).unwrap();
        set_folder_enabled(&db, Path::new(native("/lib/drums")), true).unwrap();
        assert_eq!(paths(&db).len(), 3);
        assert_eq!(held(&db), [("punchy".to_string(), 2)]);
        assert!(set_folder_enabled(&db, Path::new(native("/elsewhere")), false).is_err());
    }

    #[test]
    fn deleting_a_collection_keeps_its_samples() {
        let db = new_db();
        let id = add(&db, "/lib/a.wav");
        tag(&db, id, &["drums"]);
        let collection = create_collection(&db, "Set", None).unwrap();
        add_to_collection(&db, collection, &[id]).unwrap();

        delete_collection(&db, collection).unwrap();
        assert_eq!(collections(&db).unwrap().len(), 1);
        assert_eq!(collections_holding(&db, &[id]).unwrap().len(), 1);
        assert_eq!(found(&db, &[]), ["/lib/a.wav"]);
        assert_eq!(collections_of(&db, id), ["drums"]);
    }

    #[test]
    fn taking_samples_out_of_a_collection() {
        let db = new_db();
        let a = add(&db, "/lib/a.wav");
        let b = add(&db, "/lib/b.wav");
        let collection = create_collection(&db, "Set", None).unwrap();
        add_to_collection(&db, collection, &[a, b]).unwrap();

        assert_eq!(remove_from_collection(&db, collection, &[a]).unwrap(), 1);
        // Not in it any more: nothing to take out.
        assert_eq!(remove_from_collection(&db, collection, &[a]).unwrap(), 0);
        assert_eq!(collections(&db).unwrap()[0].samples, 1);
        assert_eq!(found(&db, &[]).len(), 2);
    }

    #[test]
    fn a_hidden_sample_stays_in_its_collections() {
        let db = new_db();
        add_folder(&db, Path::new(native("/lib"))).unwrap();
        let id = add(&db, native("/lib/a.wav"));
        let collection = create_collection(&db, "Set", None).unwrap();
        add_to_collection(&db, collection, &[id]).unwrap();

        remove_folder(&db, Path::new(native("/lib"))).unwrap();
        // Not counted while hidden, but still there.
        assert_eq!(collections(&db).unwrap()[0].samples, 0);
        add_folder(&db, Path::new(native("/lib"))).unwrap();
        add(&db, native("/lib/a.wav"));
        assert_eq!(collections(&db).unwrap()[0].samples, 1);
    }

    /// A sample of `seconds`, to work out a tempo from its length.
    fn add_lasting(db: &Connection, path: &str, seconds: f64) -> i64 {
        let id = add(db, path);
        db.execute(
            "UPDATE files SET duration_secs = ?1 WHERE id = ?2",
            params![seconds, id],
        )
        .unwrap();
        id
    }

    #[test]
    fn a_one_shot_gets_no_tempo_from_its_length() {
        let db = new_db();
        // 1.5 s: four beats at 160, but its folder says it is a one-shot.
        add_lasting(&db, "/lib/One Shots/FX/Impact.wav", 1.5);
        let impact = shown(&db, "Impact");
        assert!(!impact.looped);
        assert_eq!((impact.bpm, impact.bpm_source), (None, None));

        // Set as a one-shot by hand: no tempo from its length either.
        let id = add_lasting(&db, "/lib/Boom.wav", 1.5);
        set_loop(&db, id, Some(false)).unwrap();
        assert_eq!(shown(&db, "Boom").bpm, None);
    }

    #[test]
    fn nothing_else_saying_it_the_length_still_guesses_a_loop() {
        let db = new_db();
        // No word, no chunk: the whole tempo of its length makes it a loop,
        // a guess shown as such.
        add_lasting(&db, "/lib/Groove.wav", 1.5);
        let groove = shown(&db, "Groove");
        assert_eq!(groove.bpm, Some(160));
        assert_eq!(groove.bpm_source, Some(analysis::Source::Length));
        assert_eq!(
            (groove.looped, groove.loop_source),
            (true, Some(analysis::Source::Length))
        );
    }

    #[test]
    fn a_one_shot_keeps_a_tempo_from_its_name() {
        let db = new_db();
        add_lasting(&db, "/lib/One Shots/Stab 128BPM Am.wav", 1.5);
        let stab = shown(&db, "Stab");
        assert!(!stab.looped);
        assert_eq!(
            (stab.bpm, stab.bpm_source),
            (Some(128), Some(analysis::Source::Name))
        );
    }
}

#[cfg(test)]
mod edge_case_tests {
    use super::*;
    use crate::test_support::{
        TempDir, collections_of, held, memory_db, native, put_in_all, save_sample,
    };

    fn strings(words: &[&str]) -> Vec<String> {
        words.iter().map(|w| w.to_string()).collect()
    }

    fn found(db: &Connection, tags: &[&str], words: &[&str]) -> Vec<String> {
        search(db, &strings(tags), words, false, None)
            .unwrap()
            .into_iter()
            .map(|sample| sample.path.display().to_string())
            .collect()
    }

    /// File names a sample pack or a user could give, each with a word that
    /// only it holds.
    const ODD_NAMES: [(&str, &str); 9] = [
        ("/lib/Été/caisse claire.wav", "claire"),
        ("/lib/E\u{301}te\u{301}/nfd.wav", "e\u{301}te\u{301}"),
        ("/lib/🥁 kits/boom.wav", "🥁"),
        ("/lib/鼓/キック.wav", "キック"),
        ("/lib/100% wet.wav", "100%"),
        ("/lib/a_b.wav", "a_b"),
        ("/lib/#1 snare.wav", "#1"),
        ("/lib/it's \"loud\".wav", "\"loud\""),
        ("/lib/back\\slash.wav", "back\\"),
    ];

    #[test]
    fn odd_characters_in_paths_are_saved_and_found_literally() {
        let db = memory_db();
        for (path, _) in ODD_NAMES {
            save_sample(&db, path);
        }
        for (path, word) in ODD_NAMES {
            // "été" finds both ways of writing it.
            let expected = match word {
                "e\u{301}te\u{301}" => vec![path, "/lib/Été/caisse claire.wav"],
                _ => vec![path],
            };
            assert_eq!(found(&db, &[], &[word]), expected, "{word}");
            assert!(file_id(&db, Path::new(path)).unwrap().is_some());
        }
        // Neither `%` nor `_` acts as a wildcard.
        assert_eq!(found(&db, &[], &["%"]), ["/lib/100% wet.wav"]);
        assert_eq!(found(&db, &[], &["_"]), ["/lib/a_b.wav"]);
        assert!(found(&db, &[], &["a%b"]).is_empty());
    }

    #[test]
    fn odd_characters_survive_collections_and_counting() {
        let db = memory_db();
        for (path, _) in ODD_NAMES {
            let id = save_sample(&db, native(path));
            put_in_all(&db, id, &["odd"]).unwrap();
        }
        assert_eq!(held(&db), [("odd".to_string(), 9)]);
        assert_eq!(found(&db, &["odd"], &[]).len(), 9);
        assert_eq!(
            count_under(&db, Path::new(native("/lib/🥁 kits"))).unwrap(),
            1
        );
        assert_eq!(count_under(&db, Path::new(native("/lib/鼓"))).unwrap(), 1);
    }

    #[test]
    fn renaming_a_folder_with_multibyte_names_keeps_ids_and_namesakes() {
        let db = memory_db();
        let inside = save_sample(&db, native("/lib/Été 🥁/ß.wav"));
        let deeper = save_sample(&db, native("/lib/Été 🥁/鼓/kick.wav"));
        let namesake = save_sample(&db, native("/lib/Été 🥁x/a.wav"));
        put_in_all(&db, inside, &["kept"]).unwrap();

        let renamed = rename(
            &db,
            Path::new(native("/lib/Été 🥁")),
            Path::new(native("/lib/S")),
        )
        .unwrap();
        assert_eq!(renamed, 2);
        // `length` and `substr` count characters, not bytes: the new paths
        // must not lose or keep a byte of the old folder's name.
        assert_eq!(
            file_id(&db, Path::new(native("/lib/S/ß.wav"))).unwrap(),
            Some(inside)
        );
        assert_eq!(
            file_id(&db, Path::new(native("/lib/S/鼓/kick.wav"))).unwrap(),
            Some(deeper)
        );
        assert_eq!(
            file_id(&db, Path::new(native("/lib/Été 🥁x/a.wav"))).unwrap(),
            Some(namesake)
        );
        assert_eq!(collections_of(&db, inside), ["kept"]);

        // And back, to a longer multibyte name.
        rename(
            &db,
            Path::new(native("/lib/S")),
            Path::new(native("/lib/日本語のフォルダ")),
        )
        .unwrap();
        assert_eq!(
            file_id(&db, Path::new(native("/lib/日本語のフォルダ/鼓/kick.wav"))).unwrap(),
            Some(deeper)
        );
    }

    #[test]
    fn renaming_a_single_file_keeps_its_id() {
        let db = memory_db();
        let id = save_sample(&db, "/lib/kick.wav");
        // `kick.wav` is not a folder: `kick.wav2` is not inside it.
        let other = save_sample(&db, "/lib/kick.wav2/x.wav");
        assert_eq!(
            rename(&db, Path::new("/lib/kick.wav"), Path::new("/lib/🥁.wav")).unwrap(),
            1
        );
        assert_eq!(file_id(&db, Path::new("/lib/🥁.wav")).unwrap(), Some(id));
        assert_eq!(
            file_id(&db, Path::new("/lib/kick.wav2/x.wav")).unwrap(),
            Some(other)
        );
    }

    #[test]
    fn removing_a_folder_with_wildcard_characters_hides_only_its_samples() {
        let db = memory_db();
        save_sample(&db, native("/lib/100%_drums/kick.wav"));
        save_sample(&db, native("/lib/100x-drums/kick.wav"));
        save_sample(&db, native("/lib/100%_drums2/kick.wav"));
        add_folder(&db, Path::new(native("/lib/100%_drums"))).unwrap();
        add_folder(&db, Path::new(native("/lib/100x-drums"))).unwrap();

        assert_eq!(
            remove_folder(&db, Path::new(native("/lib/100%_drums"))).unwrap(),
            1
        );
        assert_eq!(
            found(&db, &[], &[]),
            [
                native("/lib/100%_drums2/kick.wav"),
                native("/lib/100x-drums/kick.wav")
            ]
        );
        // Removed already: refused the second time.
        assert!(remove_folder(&db, Path::new(native("/lib/100%_drums"))).is_err());
    }

    #[test]
    fn nested_scanned_folders_are_removed_one_at_a_time() {
        let db = memory_db();
        save_sample(&db, native("/lib/top.wav"));
        save_sample(&db, native("/lib/inner/deep.wav"));
        add_folder(&db, Path::new(native("/lib"))).unwrap();
        add_folder(&db, Path::new(native("/lib/inner"))).unwrap();

        // Still inside `/lib`: nothing hidden.
        assert_eq!(
            remove_folder(&db, Path::new(native("/lib/inner"))).unwrap(),
            0
        );
        assert_eq!(found(&db, &[], &[]).len(), 2);

        add_folder(&db, Path::new(native("/lib/inner"))).unwrap();
        // `/lib/inner` stays scanned: only `top.wav` goes.
        assert_eq!(remove_folder(&db, Path::new(native("/lib"))).unwrap(), 1);
        assert_eq!(found(&db, &[], &[]), [native("/lib/inner/deep.wav")]);
        assert_eq!(folders(&db).unwrap(), [PathBuf::from(native("/lib/inner"))]);
    }

    #[test]
    fn saving_the_same_path_twice_keeps_one_row_and_shows_it_again() {
        let db = memory_db();
        let id = save_sample(&db, native("/lib/x/kick.wav"));
        add_folder(&db, Path::new(native("/lib/x"))).unwrap();
        remove_folder(&db, Path::new(native("/lib/x"))).unwrap();
        assert!(found(&db, &[], &[]).is_empty());
        assert_eq!(save_sample(&db, native("/lib/x/kick.wav")), id);
        assert_eq!(found(&db, &[], &[]), [native("/lib/x/kick.wav")]);
        assert_eq!(all_files(&db).unwrap().len(), 1);
    }

    #[test]
    fn names_fold_case_beyond_ascii() {
        let db = memory_db();
        let id = save_sample(&db, "/lib/kick.wav");
        assert_eq!(put_in_all(&db, id, &["Été", "ÉTÉ", "été"]).unwrap(), 1);
        assert_eq!(collections_of(&db, id), ["été"]);
        // `ß` has no single upper-case letter: `SS` is another collection.
        put_in_all(&db, id, &["Straße", "STRASSE"]).unwrap();
        assert_eq!(collections_of(&db, id), ["strasse", "straße", "été"]);
        assert_eq!(found(&db, &["ÉTÉ"], &[]), ["/lib/kick.wav"]);
        assert_eq!(found(&db, &[], &["ÉT"]), ["/lib/kick.wav"]);
        assert_eq!(found(&db, &[], &["STRAßE"]), ["/lib/kick.wav"]);
    }

    #[test]
    fn blank_names_are_refused_and_change_nothing() {
        let db = memory_db();
        let id = save_sample(&db, "/lib/kick.wav");
        for bad in ["", "   ", "\t", "/", " / "] {
            assert!(put_in_all(&db, id, &[bad]).is_err(), "{bad:?}");
            assert!(
                search(&db, &strings(&[bad]), &[], false, None)
                    .unwrap()
                    .is_empty()
            );
        }
        assert!(collections_of(&db, id).is_empty());
        assert!(held(&db).is_empty());
    }

    #[test]
    fn collection_names_fold_case_beyond_ascii() {
        let db = memory_db();
        create_collection(&db, "  Été ", None).unwrap();
        assert!(create_collection(&db, "ÉTÉ", None).is_err());
        assert!(create_collection(&db, " \t ", None).is_err());
        let names: Vec<String> = collections(&db)
            .unwrap()
            .into_iter()
            .map(|c| c.name)
            .collect();
        assert_eq!(names, ["été"]);
    }

    /// `count` samples, saved in one transaction to stay quick.
    fn many_samples(db: &mut Connection, count: usize) -> Vec<i64> {
        let transaction = db.transaction().unwrap();
        let ids = (0..count)
            .map(|i| save_sample(&transaction, &format!("/lib/{i:06}.wav")))
            .collect();
        transaction.commit().unwrap();
        ids
    }

    #[test]
    fn collections_holding_across_its_parts() {
        let mut db = memory_db();
        let ids = many_samples(&mut db, 10_001);
        let all = create_collection(&db, "all", None).unwrap();
        let first_part = create_collection(&db, "first part", None).unwrap();
        let last_only = create_collection(&db, "last only", None).unwrap();
        add_to_collection(&db, all, &ids).unwrap();
        add_to_collection(&db, first_part, &ids[..10_000]).unwrap();
        add_to_collection(&db, last_only, &ids[10_000..]).unwrap();

        assert_eq!(collections_holding(&db, &ids).unwrap(), [all]);
        let mut holding = collections_holding(&db, &ids[..10_000]).unwrap();
        holding.sort();
        assert_eq!(holding, [all, first_part]);
        assert!(collections_holding(&db, &[]).unwrap().is_empty());
    }

    #[test]
    fn collections_holding_beyond_sqlite_s_parameter_limit() {
        let mut db = memory_db();
        let ids = many_samples(&mut db, 32_767);
        let all = create_collection(&db, "all", None).unwrap();
        add_to_collection(&db, all, &ids).unwrap();
        assert_eq!(collections_holding(&db, &ids).unwrap(), [all]);
    }

    #[test]
    fn collections_holding_a_sample_named_twice() {
        let db = memory_db();
        let id = save_sample(&db, "/lib/kick.wav");
        let drums = create_collection(&db, "drums", None).unwrap();
        add_to_collection(&db, drums, &[id]).unwrap();
        // Expected: a collection holding the sample holds "every one" of
        // `[id, id]`; `HAVING COUNT(*) = part.len()` counts the duplicate.
        assert_eq!(collections_holding(&db, &[id, id]).unwrap(), [drums]);
    }

    /// A database on disk at schema `version`, holding one sample.
    fn old_database(path: &Path, version: i64) {
        let db = Connection::open(path).unwrap();
        set_up(&db).unwrap();
        save_sample(&db, "/lib/kick.wav");
        db.pragma_update(None, "user_version", version).unwrap();
    }

    fn backups(dir: &TempDir) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir.path().join("backups"))
            .map(|entries| {
                entries
                    .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                    .collect()
            })
            .unwrap_or_default();
        names.sort();
        names
    }

    #[test]
    fn a_database_is_copied_before_its_schema_changes() {
        let dir = TempDir::new();
        let path = dir.path().join("samplz.db");
        old_database(&path, SCHEMA_VERSION - 1);

        set_up(&Connection::open(&path).unwrap()).unwrap();

        let name = format!("samplz-v{}.db", SCHEMA_VERSION - 1);
        assert_eq!(backups(&dir), std::slice::from_ref(&name));
        let copy = Connection::open(dir.path().join("backups").join(name)).unwrap();
        let version: i64 = copy
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION - 1);
        let files: i64 = copy
            .query_row("SELECT COUNT(*) FROM files", [], |row| row.get(0))
            .unwrap();
        assert_eq!(files, 1);

        // Up to date, opened again: no copy made.
        set_up(&Connection::open(&path).unwrap()).unwrap();
        assert_eq!(backups(&dir).len(), 1);
    }

    #[test]
    fn only_the_two_latest_copies_are_kept() {
        let dir = TempDir::new();
        fs::create_dir(dir.path().join("backups")).unwrap();
        // v9 before v20: by number, not by name.
        for old in ["samplz-v9.db", "samplz-v20.db", "samplz-v5.db", "other.txt"] {
            fs::write(dir.path().join("backups").join(old), old).unwrap();
        }
        let path = dir.path().join("samplz.db");
        old_database(&path, SCHEMA_VERSION - 1);

        set_up(&Connection::open(&path).unwrap()).unwrap();

        let latest = format!("samplz-v{}.db", SCHEMA_VERSION - 1);
        assert_eq!(
            backups(&dir),
            ["other.txt", "samplz-v20.db", latest.as_str()]
        );
    }

    #[test]
    fn a_new_database_and_one_in_memory_are_not_copied() {
        let dir = TempDir::new();
        set_up(&Connection::open(dir.path().join("samplz.db")).unwrap()).unwrap();
        assert!(!dir.path().join("backups").exists());
        set_up(&Connection::open_in_memory().unwrap()).unwrap();
    }

    #[test]
    fn the_data_of_samplr_is_taken_over_under_the_new_name() {
        let dir = TempDir::new();
        let old = dir.path().join("samplr");
        fs::create_dir(&old).unwrap();
        for file in ["samplr.db", "samplr.db-wal", "other.txt"] {
            fs::write(old.join(file), file).unwrap();
        }

        take_over_old_name(dir.path()).unwrap();

        let new = dir.path().join("samplz");
        assert!(!old.exists());
        assert_eq!(
            fs::read_to_string(new.join("samplz.db")).unwrap(),
            "samplr.db"
        );
        assert_eq!(
            fs::read_to_string(new.join("samplz.db-wal")).unwrap(),
            "samplr.db-wal"
        );
        assert!(new.join("other.txt").exists());
        assert!(!new.join("samplz.db-shm").exists());
    }

    #[test]
    fn the_new_name_s_data_is_never_replaced_by_the_old() {
        let dir = TempDir::new();
        for folder in ["samplr", "samplz"] {
            fs::create_dir(dir.path().join(folder)).unwrap();
            fs::write(dir.path().join(folder).join(format!("{folder}.db")), folder).unwrap();
        }

        take_over_old_name(dir.path()).unwrap();

        assert!(dir.path().join("samplr").exists());
        let kept = fs::read_to_string(dir.path().join("samplz").join("samplz.db")).unwrap();
        assert_eq!(kept, "samplz");
    }

    #[test]
    fn a_write_that_reads_first_waits_for_another_writer() {
        let dir = TempDir::new();
        let path = dir.path().join("samplz.db");
        let writer = Connection::open(&path).unwrap();
        set_up(&writer).unwrap();
        save_sample(&writer, "/lib/kick.wav");
        // Another connection in the middle of a write, done a moment later.
        writer.execute_batch("BEGIN IMMEDIATE").unwrap();
        save_sample(&writer, "/lib/snare.wav");
        let done = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            writer.execute_batch("COMMIT").unwrap();
        });

        let db = Connection::open(&path).unwrap();
        let transaction = begin_write(&db).unwrap();
        let kick = require_file_id(&transaction, Path::new("/lib/kick.wav")).unwrap();
        let collection = create_collection(&transaction, "drums", None).unwrap();
        add_to_collection(&transaction, collection, &[kick]).unwrap();
        transaction.commit().unwrap();
        done.join().unwrap();
        assert_eq!(collections_of(&db, kick), ["drums"]);
    }

    #[test]
    fn a_read_under_way_does_not_hold_up_a_write() {
        let dir = TempDir::new();
        let path = dir.path().join("samplz.db");
        let writer = open_at(&path).unwrap();
        save_sample(&writer, "/lib/kick.wav");
        let reader = open_at(&path).unwrap();
        reader.execute_batch("BEGIN").unwrap();
        assert_eq!(found(&reader, &[], &[]), ["/lib/kick.wav"]);

        // Without waiting at all: a write held up would fail at once.
        writer.busy_timeout(Duration::ZERO).unwrap();
        save_sample(&writer, "/lib/snare.wav");
        reader.execute_batch("COMMIT").unwrap();
        assert_eq!(found(&reader, &[], &[]).len(), 2);
    }

    #[test]
    fn a_database_of_an_older_samplz_goes_to_wal_once_free() {
        let mode = |db: &Connection| -> String {
            db.query_row("PRAGMA journal_mode", [], |row| row.get(0))
                .unwrap()
        };
        let dir = TempDir::new();
        let path = dir.path().join("samplz.db");
        let older = Connection::open(&path).unwrap();
        set_up(&older).unwrap();
        save_sample(&older, "/lib/kick.wav");
        assert_eq!(mode(&older), "delete");

        // In use: opened all the same, as it is.
        older.execute_batch("BEGIN IMMEDIATE").unwrap();
        assert_eq!(mode(&open_at(&path).unwrap()), "delete");
        older.execute_batch("COMMIT").unwrap();

        let db = open_at(&path).unwrap();
        assert_eq!(mode(&db), "wal");
        assert_eq!(found(&db, &[], &[]), ["/lib/kick.wav"]);
    }

    #[test]
    fn the_log_is_emptied_once_no_read_uses_it() {
        let dir = TempDir::new();
        let path = dir.path().join("samplz.db");
        let db = open_at(&path).unwrap();
        save_sample(&db, "/lib/kick.wav");

        let reader = open_at(&path).unwrap();
        reader.execute_batch("BEGIN").unwrap();
        assert_eq!(found(&reader, &[], &[]), ["/lib/kick.wav"]);
        save_sample(&db, "/lib/snare.wav");
        assert!(!empty_log(&db, Duration::ZERO).unwrap());
        assert!(log_size(&db) > 0);

        reader.execute_batch("COMMIT").unwrap();
        assert!(empty_log(&db, Duration::ZERO).unwrap());
        assert_eq!(log_size(&db), 0);
        assert_eq!(found(&reader, &[], &[]).len(), 2);
    }

    #[test]
    fn opening_an_up_to_date_database_needs_no_write_lock() {
        let dir = TempDir::new();
        let path = dir.path().join("samplz.db");
        let writer = Connection::open(&path).unwrap();
        set_up(&writer).unwrap();
        save_sample(&writer, "/lib/kick.wav");
        // Another process in the middle of a long write (a scan's batch).
        writer.execute_batch("BEGIN IMMEDIATE").unwrap();
        save_sample(&writer, "/lib/snare.wav");

        // Without waiting at all: any write lock asked for would fail at once.
        let reader = Connection::open(&path).unwrap();
        reader.busy_timeout(Duration::ZERO).unwrap();
        set_up(&reader).unwrap();
        assert_eq!(found(&reader, &[], &[]), ["/lib/kick.wav"]);
        writer.execute_batch("COMMIT").unwrap();
    }

    #[test]
    fn two_connections_migrating_a_new_database_together() {
        let dir = TempDir::new();
        let path = dir.path().join("samplz.db");
        let openers: Vec<_> = (0..4)
            .map(|_| {
                let path = path.clone();
                std::thread::spawn(move || {
                    let db = Connection::open(&path).unwrap();
                    set_up(&db).map_err(|e| e.to_string())
                })
            })
            .collect();
        for opener in openers {
            assert_eq!(opener.join().unwrap(), Ok(()));
        }
        let db = Connection::open(&path).unwrap();
        set_up(&db).unwrap();
        let version: i64 = db
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        // Each step ran once: the palette was filled once.
        assert_eq!(colors(&db).unwrap().len(), 10);
    }

    #[cfg(unix)]
    #[test]
    fn a_path_that_is_not_utf8_is_refused_without_panicking() {
        use std::ffi::OsStr;
        use std::os::unix::ffi::OsStrExt;
        let db = memory_db();
        let path = Path::new(OsStr::from_bytes(b"/lib/k\xffck.wav"));
        assert!(file_id(&db, path).is_err());
        assert!(add_folder(&db, path).is_err());
        let id = save_sample(&db, "/lib/a.wav");
        assert!(rename(&db, Path::new("/lib/a.wav"), path).is_err());
        assert_eq!(file_id(&db, Path::new("/lib/a.wav")).unwrap(), Some(id));
    }
}
