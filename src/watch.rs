// Following the scanned folders live, shared by `samplz watch` and the
// graphical interface. What changed is told through `report`: the command
// line prints it, the interface refreshes its list.

use std::collections::{HashMap, HashSet};
use std::error::Error;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use notify_debouncer_full::file_id::{FileId, get_file_id};
use notify_debouncer_full::notify::event::{ModifyKind, RenameMode};
use notify_debouncer_full::notify::{self, Event, EventKind, RecommendedWatcher};
use notify_debouncer_full::{
    Config, DebounceEventResult, DebouncedEvent, Debouncer, FileIdCache, RecommendedCache,
    WatchRoot, new_debouncer_opt,
};
use rusqlite::Connection;

use crate::db::FileStamp;
use crate::{db, index, is_audio, is_hidden_below, read_info, scanned_folder_of, shown, walk};

pub use notify_debouncer_full::notify::RecursiveMode;

/// Watches folders; its events arrive in the `Receiver` given by `new_watcher`.
pub type Watcher = Debouncer<RecommendedWatcher, FileIds>;

/// How long a move is remembered: well over the second its events are held
/// for.
const MOVE_REMEMBERED: Duration = Duration::from_secs(60);

/// The files and folders that just came or went, by file id.
type Moves = Arc<Mutex<HashMap<FileId, Move>>>;

/// Where a file or folder was, and where it was last seen since: a rename
/// once both are known, whichever is told first.
struct Move {
    old: Option<PathBuf>,
    new: Option<PathBuf>,
    since: Instant,
}

/// The debouncer's file ids, remembering what moves: the debouncer loses some
/// renames, put back by `restore_renames`.
/// - macOS reports a file or folder made less than about 30 s ago as created
///   again when it is renamed: only the new path is told.
/// - Renamed twice at once, it has already left its second name when that one
///   is reported: the first and the third are told apart, as two strangers.
/// - Another one made at once under the old name: the old path, still there,
///   seems not to have been left.
///
/// Linux has no ids here: the system itself ties both ends of a rename.
pub struct FileIds {
    ids: RecommendedCache,
    moves: Moves,
}

impl FileIds {
    fn id(&self, path: &Path) -> Option<FileId> {
        self.ids.cached_file_id(path).map(|id| *id.as_ref())
    }

    fn remember(&self, id: FileId, tell: impl FnOnce(&mut Move)) {
        tell(lock(&self.moves).entry(id).or_insert_with(|| Move {
            old: None,
            new: None,
            since: Instant::now(),
        }));
    }

    fn left(&self, id: FileId, path: &Path) {
        // Renamed again before its events are told: the database knows the
        // first path.
        self.remember(id, |moved| {
            moved.old.get_or_insert_with(|| path.to_path_buf());
        });
    }

    /// `before`: the id `path` had until now.
    fn came(&self, path: &Path, before: Option<FileId>) {
        // No id kept (Linux), or that of a path already gone.
        let Some(now) = self.id(path).filter(|id| is_at(id, path)) else {
            return;
        };
        if let Some(id) = before.filter(|id| *id != now) {
            self.left(id, path);
        }
        self.remember(now, |moved| moved.new = Some(path.to_path_buf()));
    }
}

impl FileIdCache for FileIds {
    fn cached_file_id(&self, path: &Path) -> Option<impl AsRef<FileId>> {
        self.ids.cached_file_id(path)
    }

    fn add_path(&mut self, path: &Path, recursive_mode: RecursiveMode) {
        let before = self.id(path);
        self.ids.add_path(path, recursive_mode);
        self.came(path, before);
    }

    fn add_single_path(&mut self, path: &Path) {
        let before = self.id(path);
        self.ids.add_single_path(path);
        self.came(path, before);
    }

    fn remove_path(&mut self, path: &Path) {
        if let Some(id) = self.id(path) {
            self.left(id, path);
        }
        self.ids.remove_path(path);
    }

    fn rescan(&mut self, roots: &[WatchRoot]) {
        self.ids.rescan(roots);
    }
}

fn is_at(id: &FileId, path: &Path) -> bool {
    get_file_id(path).is_ok_and(|there| there == *id)
}

fn lock(moves: &Moves) -> MutexGuard<'_, HashMap<FileId, Move>> {
    moves.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Takes from `moves` the renames the debouncer lost, as (old, new) paths.
fn lost_renames(events: &[DebouncedEvent], moves: &Moves) -> Vec<(PathBuf, PathBuf)> {
    let mut moves = lock(moves);
    // Told by the debouncer, or deleted: some file systems give the id of a
    // deleted file to the next one.
    let settled: HashSet<&PathBuf> = events
        .iter()
        .filter(|event| {
            matches!(
                event.kind,
                EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(RenameMode::Both))
            )
        })
        .filter_map(|event| event.paths.first())
        .collect();
    moves.retain(|_, moved| {
        moved.since.elapsed() < MOVE_REMEMBERED
            && !moved.old.as_ref().is_some_and(|old| settled.contains(old))
    });
    moves
        .extract_if(|id, moved| match (&moved.old, &moved.new) {
            (Some(old), Some(new)) => is_at(id, new) && !is_at(id, old),
            _ => false,
        })
        .filter_map(|(_, moved)| moved.old.zip(moved.new))
        .collect()
}

/// Puts back the renames the debouncer lost, before the first event about
/// either path: the old one's would forget the samples, or take what is now
/// there for them. The events stay, since files copied into a folder just
/// before its rename are only found by walking it.
fn restore_renames(events: Vec<DebouncedEvent>, moves: &Moves) -> Vec<DebouncedEvent> {
    let mut lost = lost_renames(&events, moves);
    if lost.is_empty() {
        return events;
    }
    let mut restored = Vec::with_capacity(events.len() + lost.len());
    for event in events {
        let about = |path: &Path| event.paths.iter().any(|told| told.starts_with(path));
        while let Some(at) = lost.iter().position(|(old, new)| about(old) || about(new)) {
            // `b` renamed to `c`, then `a` to `b`: the first makes room for
            // the second.
            let mut chain = vec![lost.swap_remove(at)];
            while let Some(next) = lost
                .iter()
                .position(|(old, _)| *old == chain[chain.len() - 1].1)
            {
                chain.push(lost.swap_remove(next));
            }
            // Names exchanged: no order would keep both.
            if chain[chain.len() - 1].1 == chain[0].0 {
                continue;
            }
            for (old, new) in chain.into_iter().rev() {
                let rename = Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
                    .add_path(old)
                    .add_path(new);
                restored.push(DebouncedEvent::new(rename, event.time));
            }
        }
        restored.push(event);
    }
    // Their events come in a later batch.
    let mut moves = lock(moves);
    for (old, new) in lost {
        if let Ok(id) = get_file_id(&new) {
            moves.entry(id).or_insert_with(|| Move {
                old: Some(old),
                new: Some(new),
                since: Instant::now(),
            });
        }
    }
    restored
}

/// Starts a watcher, watching nothing yet. Events for the same file are
/// grouped for one second: a copy produces dozens of writes, the file is read
/// again only once it is done.
pub fn new_watcher() -> Result<(Watcher, Receiver<DebounceEventResult>), Box<dyn Error>> {
    // The watcher runs in its own thread and drops its events into a
    // channel: `sender` stays on its side, `receiver` on ours.
    let (sender, receiver) = mpsc::channel();
    let moves = Moves::default();
    let ids = FileIds {
        ids: RecommendedCache::new(),
        moves: Arc::clone(&moves),
    };
    let tell = move |batch: DebounceEventResult| {
        // Fails only once the receiver is gone, when following ends.
        let _ = sender.send(batch.map(|events| restore_renames(events, &moves)));
    };
    let watcher = new_debouncer_opt(
        Config::default().with_timeout(Duration::from_secs(1)),
        tell,
        ids,
    )?;
    Ok((watcher, receiver))
}

/// What to tell the user of the watcher's errors: on Linux, a folder that
/// cannot be read below a scanned one, whose other folders are followed.
/// Hidden folders hold no sample, and are left out.
pub fn not_followed(errors: Vec<notify::Error>, folders: &[PathBuf]) -> Vec<String> {
    errors
        .into_iter()
        .filter_map(|mut error| {
            // Its message would repeat them.
            let paths = std::mem::take(&mut error.paths);
            let reason = shown(error.to_string());
            match paths.first() {
                None => Some(format!("Some changes may not be followed: {reason}")),
                Some(path) if is_hidden_below(path, folders) => None,
                Some(path) => Some(format!(
                    "{}: changes in this folder are not followed ({reason})",
                    shown(path)
                )),
            }
        })
        .collect()
}

/// The folders to watch among `folders`: a folder inside another one is
/// already followed with it, and watching it twice would double every event.
pub fn roots(folders: &[PathBuf]) -> Vec<PathBuf> {
    folders
        .iter()
        .filter(|f| {
            !folders
                .iter()
                .any(|other| other != *f && f.starts_with(other))
        })
        .cloned()
        .collect()
}

/// Updates the database for `root`: follows the samples renamed or moved
/// inside it, removes those gone from the disk, adds the new ones and
/// refreshes the others. The other scanned folders are
/// read from the database: one inside `root` may be a disk of its own, or a
/// hidden folder the walk of `root` skips.
pub fn catch_up(
    db: &mut Connection,
    root: &Path,
    report: &mut dyn FnMut(String),
) -> Result<(), Box<dyn Error>> {
    // Unplugged disk: every sample would look vanished, and forgetting them
    // would lose their collections.
    if !root.is_dir() {
        report(format!("{}: not found, nothing changed", shown(root)));
        return Ok(());
    }
    // The empty folder a disk is mounted on, the disk unplugged: the same.
    if !holds_anything(root) && !db::files_under(db, root)?.is_empty() {
        report(format!(
            "{}: empty (disk unplugged?), nothing changed",
            shown(root)
        ));
        return Ok(());
    }
    let mut folders = db::folders(db)?;
    if !folders.iter().any(|folder| folder == root) {
        folders.push(root.to_path_buf());
    }
    // Which files vanished is found outside any transaction (one disk access
    // per sample); forgetting them is then quick. The folder is read again by
    // `index`, which saves in short transactions of its own.
    let vanished: Vec<PathBuf> = db::files_under(db, root)?
        .into_iter()
        .filter(|path| no_longer_a_sample(path, &folders))
        .collect();
    let moves = moved_meanwhile(db, root, &vanished)?;
    let transaction = db::begin_write(db)?;
    let mut removed = 0;
    for path in vanished.iter().filter(|path| !moves.contains_key(*path)) {
        removed += db::forget(&transaction, path)?;
    }
    let paths = moves.iter().map(|(old, new)| (&**old, &**new));
    let (moved, overwritten) = db::move_files(&transaction, paths)?;
    removed += overwritten;
    transaction.commit()?;
    if moved > 0 {
        report(format!(
            "{}: {moved} sample(s) renamed or moved, their collections kept",
            shown(root)
        ));
    }
    let (samples, mut unreadable) = index(db, root, &mut |_| {});
    let mut found = samples.len();
    let walked = [root.to_path_buf()];
    for folder in &folders {
        if folder != root && is_hidden_below(folder, &walked) && folder.is_dir() {
            let (samples, more_unreadable) = index(db, folder, &mut |_| {});
            found += samples.len();
            unreadable += more_unreadable;
        }
    }

    report(format!(
        "{}: {found} sample(s), {removed} removed, {unreadable} unreadable",
        shown(root),
    ));
    Ok(())
}

/// Where the samples of `root` went inside it: no event tells what was
/// renamed while samplz was closed. A rename changes neither the size nor the
/// modification date, kept with the waveform: a sample never measured is not
/// found. Nothing is guessed between several files alike.
/// `vanished`: the samples about to be forgotten.
fn moved_meanwhile(
    db: &Connection,
    root: &Path,
    vanished: &[PathBuf],
) -> Result<HashMap<PathBuf, PathBuf>, Box<dyn Error>> {
    let vanished: HashSet<&PathBuf> = vanished.iter().collect();
    let measured = db::stamps_under(db, root)?;
    let mut alike: HashMap<FileStamp, Alike> = HashMap::new();
    // The samples whose path holds another file now, or the same one changed.
    let mut replaced: HashSet<&PathBuf> = HashSet::new();
    for (path, stamp) in &measured {
        let alike = alike.entry(*stamp).or_default();
        if vanished.contains(path) {
            if matches!(path.try_exists(), Ok(false)) {
                alike.gone.push(path);
            }
        } else if FileStamp::read(path).is_ok_and(|now| now != *stamp) {
            alike.gone.push(path);
            replaced.insert(path);
        } else {
            alike.there += 1;
        }
    }
    alike.retain(|_, alike| !alike.gone.is_empty());
    if alike.is_empty() {
        return Ok(HashMap::new());
    }
    let known: HashSet<PathBuf> = db::files_under(db, root)?.into_iter().collect();
    for entry in walk(root) {
        let path = entry.path().to_path_buf();
        if entry.file_type().is_file()
            && is_audio(&path)
            && (!known.contains(&path) || replaced.contains(&path))
            && let Ok(stamp) = FileStamp::read(&path)
            && let Some(alike) = alike.get_mut(&stamp)
        {
            alike.new.push(path);
        }
    }

    let mut moves = HashMap::new();
    for Alike { gone, new, there } in alike.values() {
        let (gone_named, new_named) = (by_name(gone.iter().copied()), by_name(new));
        for (name, gone) in &gone_named {
            let Some(new) = new_named.get(name) else {
                continue;
            };
            for old in gone {
                // Each the closest to the other.
                if let Some(to) = closest(old, new)
                    && closest(to, gone) == Some(*old)
                {
                    moves.insert(old.to_path_buf(), to.to_path_buf());
                }
            }
        }
        // Under another name, only the stamp tells: it has to be theirs alone.
        if let ([old], [to], 0) = (gone.as_slice(), new.as_slice(), there) {
            moves.insert(old.to_path_buf(), to.clone());
        }
    }
    // A sample whose path holds a file of its own left it only if that file
    // is another sample, come from elsewhere. Else it may be the same one,
    // changed beside a copy of what it was: it stays.
    loop {
        let taken: HashSet<PathBuf> = moves.values().cloned().collect();
        let before = moves.len();
        moves.retain(|old, _| !replaced.contains(old) || taken.contains(old));
        if moves.len() == before {
            return Ok(moves);
        }
    }
}

/// The files of one same stamp: the samples no longer at their path, the files
/// that may be them, and how many samples are still where they were.
#[derive(Default)]
struct Alike<'a> {
    gone: Vec<&'a PathBuf>,
    new: Vec<PathBuf>,
    there: usize,
}

/// `paths` by file name: a pack may hold thousands of files of one stamp
/// (single-cycle waveforms), too many to compare each with all the others.
fn by_name<'a>(paths: impl IntoIterator<Item = &'a PathBuf>) -> HashMap<&'a OsStr, Vec<&'a Path>> {
    let mut named: HashMap<&OsStr, Vec<&Path>> = HashMap::new();
    for path in paths {
        if let Some(name) = path.file_name() {
            named.entry(name).or_default().push(path);
        }
    }
    named
}

/// The path of `among` sharing the most names with `path`, or `None` when
/// several do as much.
fn closest<'a>(path: &Path, among: &[&'a Path]) -> Option<&'a Path> {
    let shared = among.iter().map(|other| names_shared(path, other));
    let most = shared.max()?;
    let mut closest = among
        .iter()
        .copied()
        .filter(|other| names_shared(path, other) == most);
    closest.next().filter(|_| closest.next().is_none())
}

/// How many names two paths share from their end: 2 for `Pack/deep/kick.wav`
/// and `New/deep/kick.wav`.
fn names_shared(one: &Path, other: &Path) -> usize {
    one.iter()
        .rev()
        .zip(other.iter().rev())
        .take_while(|(one, other)| one == other)
        .count()
}

/// Whether the sample recorded at `path` is to be forgotten: hidden below
/// its scanned folder (an older samplz may have imported a disk's trash, see
/// `is_hidden_below`), turned into a folder, or proven gone. A file that
/// cannot be reached (a folder without permission) or whose scanned folder
/// is missing or empty (a disk unplugged) is kept with its collections.
fn no_longer_a_sample(path: &Path, folders: &[PathBuf]) -> bool {
    if is_hidden_below(path, folders) {
        return true;
    }
    match path.try_exists() {
        Ok(true) => path.is_dir(),
        Ok(false) => scanned_folder_of(path, folders).is_some_and(|folder| holds_anything(folder)),
        Err(_) => false,
    }
}

/// Whether `folder` is there with something in it. Empty, it may be where a
/// disk was mounted: what it held is not proven gone. Only catching up asks:
/// live, the last sample deleted from a folder is an event of its own.
fn holds_anything(folder: &Path) -> bool {
    std::fs::read_dir(folder).is_ok_and(|mut entries| entries.next().is_some())
}

/// Applies a file system event to the database. `folders`: every scanned
/// folder (`db::folders`), not only the watched ones: a scanned folder inside
/// another one has its own hidden files and its own disk.
pub fn handle_event(
    db: &Connection,
    folders: &[PathBuf],
    event: &DebouncedEvent,
    report: &mut dyn FnMut(String),
) -> Result<(), Box<dyn Error>> {
    match event.kind {
        // A rename whose both ends are known: the existing row is moved to
        // keep the collections.
        EventKind::Modify(ModifyKind::Name(RenameMode::Both)) => {
            let (old, new) = (&event.paths[0], &event.paths[1]);
            // Moved into a hidden folder (a disk's trash), out of the scanned
            // folders, or no longer a sample (`kick.wav` turned into
            // `kick.bak`): gone from the library, as if deleted. Unless there
            // is a file at the old path again: a program that saves keeps the
            // previous version aside, and the sample stays where it was.
            if is_hidden_below(new, folders)
                || scanned_folder_of(new, folders).is_none()
                || (new.is_file() && !is_audio(new))
            {
                return sync(db, folders, old, false, report);
            }
            let renamed = db::rename(db, old, new)?;
            if renamed > 0 {
                report(format!("→ {} → {}", shown(old), shown(new)));
            }
            // The new name may change things: `kick.tmp` turned into
            // `kick.wav` or a folder coming from elsewhere: nothing to rename
            // in the database.
            if renamed == 0 {
                sync(db, folders, new, true, report)?;
            }
            Ok(())
        }
        // Reading a file changes nothing for the database.
        EventKind::Access(_) => Ok(()),
        _ => {
            let appeared = matches!(
                event.kind,
                EventKind::Create(_) | EventKind::Modify(ModifyKind::Name(_))
            );
            for path in &event.paths {
                sync(db, folders, path, appeared, report)?;
            }
            Ok(())
        }
    }
}

/// Aligns the database with what currently sits at `path`.
/// `appeared`: the path has just appeared (creation or rename). A folder is
/// only walked in that case; otherwise the slightest change inside a folder
/// would read its whole content again.
fn sync(
    db: &Connection,
    folders: &[PathBuf],
    path: &Path,
    appeared: bool,
    report: &mut dyn FnMut(String),
) -> Result<(), Box<dyn Error>> {
    // Outside the scanned folders: an event queued before its folder was
    // removed would bring the folder's hidden samples back.
    let Some(folder) = scanned_folder_of(path, folders) else {
        return Ok(());
    };
    // Hidden below a scanned folder (see `is_hidden_below`): never a sample.
    // Anything recorded there by an older samplz is forgotten.
    if is_hidden_below(path, folders) {
        let forgotten = db::forget(db, path)?;
        if forgotten > 0 {
            report(format!("- {} ({forgotten} sample(s))", shown(path)));
        }
        return Ok(());
    }
    // Only a proven absence forgets: a path that cannot be reached (no
    // permission) still holds its samples.
    let Ok(exists) = path.try_exists() else {
        return Ok(());
    };
    // As the scan takes them: a link is neither a file nor a folder, save
    // the scanned folder itself, and a pipe named as a sound is not opened,
    // which would wait for its writer for ever.
    let kind = if path == folder {
        path.metadata()
    } else {
        path.symlink_metadata()
    };
    let (is_folder, is_file) = kind.map_or((false, false), |kind| (kind.is_dir(), kind.is_file()));
    if !exists {
        // Unplugged disk: everything disappears at once, but the samples
        // still exist. Forgetting them would lose their collections.
        if !folder.is_dir() {
            return Ok(());
        }
        let forgotten = db::forget(db, path)?;
        if forgotten > 0 {
            report(format!("- {} ({forgotten} sample(s))", shown(path)));
        }
    } else if is_folder {
        // A file replaced by a folder of the same name.
        if db::forget_file(db, path)? > 0 {
            report(format!("- {}", shown(path)));
        }
        if appeared {
            let (samples, _) = index(db, path, &mut |_| {});
            if !samples.is_empty() {
                report(format!("+ {} ({} sample(s))", shown(path), samples.len()));
            }
        }
    } else if is_file && is_audio(path) {
        // A file being copied may still be unreadable: the end of the copy
        // will produce a new event, and it will be tried again.
        if let Ok(info) = read_info(path) {
            db::save(db, &info)?;
            report(format!("+ {}", shown(path)));
        }
    } else if db::forget(db, path)? > 0 {
        // Renamed to a name that is no longer audio (`kick.wav` → `kick.bak`).
        report(format!("- {}", shown(path)));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{TempDir, below, collections_of, memory_db, put_in, write_wav};
    use notify_debouncer_full::notify::event::{CreateKind, RemoveKind};
    use std::fs;

    fn event(kind: EventKind, paths: &[&Path]) -> DebouncedEvent {
        let mut event = Event::new(kind);
        for path in paths {
            event = event.add_path(path.to_path_buf());
        }
        DebouncedEvent::new(event, Instant::now())
    }

    fn known(db: &Connection, root: &Path) -> Vec<PathBuf> {
        let mut paths = db::files_under(db, root).unwrap();
        paths.sort();
        paths
    }

    fn ignore(_: String) {}

    #[test]
    fn a_folder_inside_another_is_watched_once() {
        let folders = [
            PathBuf::from("/lib"),
            PathBuf::from("/lib/drums"),
            PathBuf::from("/other"),
        ];
        assert_eq!(
            roots(&folders),
            [PathBuf::from("/lib"), PathBuf::from("/other")]
        );
    }

    /// A link is no sample for the scan: the watch agrees, and a pipe named
    /// as a sound is not opened, which would wait for its writer for ever.
    #[cfg(unix)]
    #[test]
    fn links_and_pipes_are_not_read() {
        let dir = TempDir::new();
        let (root, elsewhere) = (dir.path().join("lib"), dir.path().join("elsewhere"));
        write_wav(&elsewhere.join("kick.wav"));
        fs::create_dir_all(&root).unwrap();
        let (file, folder) = (root.join("link.wav"), root.join("linked"));
        std::os::unix::fs::symlink(elsewhere.join("kick.wav"), &file).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &folder).unwrap();
        let pipe = root.join("pipe.wav");
        let made = std::process::Command::new("mkfifo").arg(&pipe).status();
        assert!(made.unwrap().success());
        let db = memory_db();
        let folders = [root.clone()];

        for path in [&file, &folder, &pipe] {
            let created = event(EventKind::Create(CreateKind::Any), &[path]);
            apply(&db, &folders, &created);
        }
        assert!(known(&db, &root).is_empty());
        assert!(index(&db, &root, &mut |_| {}).0.is_empty());
    }

    #[test]
    fn catching_up_forgets_deleted_files_and_adds_new_ones() {
        let dir = TempDir::new();
        let root = dir.path();
        let (gone, kept, new) = (root.join("a.wav"), root.join("b.wav"), root.join("c.wav"));
        write_wav(&gone);
        write_wav(&kept);
        let mut db = memory_db();
        index(&db, root, &mut |_| {});
        let kept_id = db::file_id(&db, &kept).unwrap().unwrap();
        put_in(&db, kept_id, "drums");

        // While samplz was closed.
        fs::remove_file(&gone).unwrap();
        write_wav(&new);
        catch_up(&mut db, root, &mut ignore).unwrap();

        assert_eq!(known(&db, root), [kept.clone(), new]);
        assert_eq!(db::file_id(&db, &kept).unwrap(), Some(kept_id));
        assert_eq!(collections_of(&db, kept_id), ["drums"]);
    }

    /// Scans `root` and measures its samples as the app does. `written`: each
    /// file's last change, in seconds: the tests write theirs within the same
    /// few milliseconds, which would make them all alike.
    fn measured(db: &Connection, root: &Path, written: &[(&Path, u64)]) {
        for (path, seconds) in written {
            write_wav(path);
            set_written(path, *seconds);
        }
        index(db, root, &mut |_| {});
        for (id, path) in db::all_files(db).unwrap() {
            crate::update_waveform(db, id, &path).unwrap();
        }
    }

    fn set_written(path: &Path, seconds: u64) {
        let when = std::time::UNIX_EPOCH + Duration::from_secs(seconds);
        let file = fs::File::options().write(true).open(path).unwrap();
        file.set_modified(when).unwrap();
    }

    fn id_of(db: &Connection, path: &Path) -> i64 {
        db::file_id(db, path).unwrap().unwrap()
    }

    #[test]
    fn what_was_renamed_while_closed_keeps_its_collections() {
        let dir = TempDir::new();
        let root = dir.path();
        let (snare, kick) = (below(root, "deep/snare.wav"), root.join("kick.wav"));
        let (tom, hat) = (root.join("tom.wav"), root.join("hat.wav"));
        let mut db = memory_db();
        measured(
            &db,
            root,
            &[
                (&snare, 1_000),
                (&kick, 2_000),
                (&tom, 3_000),
                (&hat, 4_000),
            ],
        );
        let ids = [&snare, &kick, &tom].map(|path| id_of(&db, path));
        for id in ids {
            put_in(&db, id, "drums");
        }

        // A folder renamed, a file renamed, another moved, one deleted.
        fs::rename(root.join("deep"), root.join("zulu")).unwrap();
        fs::rename(&kick, root.join("boom.wav")).unwrap();
        fs::rename(&tom, below(root, "zulu/tom.wav")).unwrap();
        fs::remove_file(&hat).unwrap();
        let mut told = Vec::new();
        catch_up(&mut db, root, &mut |line| told.push(line)).unwrap();

        let now = ["zulu/snare.wav", "boom.wav", "zulu/tom.wav"].map(|path| below(root, path));
        assert_eq!(now.each_ref().map(|path| id_of(&db, path)), ids);
        assert!(ids.iter().all(|id| collections_of(&db, *id) == ["drums"]));
        assert_eq!(known(&db, root).len(), 3);
        assert!(told[0].contains("3 sample(s) renamed or moved"), "{told:?}");
        assert!(told[1].contains("3 sample(s), 1 removed"), "{told:?}");
    }

    /// The files of a pack often share their date, and a sound may be there
    /// twice: the folders it is in tell one from the other.
    #[test]
    fn a_pack_renamed_while_closed_keeps_its_twins_apart() {
        let dir = TempDir::new();
        let root = dir.path();
        let twins = ["Pack/A/kick.wav", "Pack/B/kick.wav"].map(|path| below(root, path));
        let mut db = memory_db();
        measured(&db, root, &[(&twins[0], 1_000), (&twins[1], 1_000)]);
        let ids = twins.each_ref().map(|path| id_of(&db, path));

        fs::rename(root.join("Pack"), root.join("New")).unwrap();
        catch_up(&mut db, root, &mut ignore).unwrap();

        let now = ["New/A/kick.wav", "New/B/kick.wav"].map(|path| below(root, path));
        assert_eq!(now.each_ref().map(|path| id_of(&db, path)), ids);
    }

    #[test]
    fn names_passed_on_while_closed_keep_each_its_collections() {
        let dir = TempDir::new();
        let root = dir.path();
        let at = |name: &str| root.join(name);
        let names = ["a.wav", "b.wav", "one.wav", "two.wav", "new.wav", "old.wav"];
        let paths = names.map(at);
        let mut db = memory_db();
        let written: Vec<(&Path, u64)> = paths
            .iter()
            .zip(1..)
            .map(|(path, day)| (path.as_path(), day * 1_000))
            .collect();
        measured(&db, root, &written);
        let [a, b, one, two, new, old] = paths.each_ref().map(|path| id_of(&db, path));

        // `a` takes the name `b` leaves.
        fs::rename(at("b.wav"), at("c.wav")).unwrap();
        fs::rename(at("a.wav"), at("b.wav")).unwrap();
        // Names exchanged.
        fs::rename(at("one.wav"), at("aside")).unwrap();
        fs::rename(at("two.wav"), at("one.wav")).unwrap();
        fs::rename(at("aside"), at("two.wav")).unwrap();
        // `new` written over `old`.
        fs::rename(at("new.wav"), at("old.wav")).unwrap();
        catch_up(&mut db, root, &mut ignore).unwrap();

        let now = ["b.wav", "c.wav", "two.wav", "one.wav", "old.wav"];
        assert_eq!(now.map(|name| id_of(&db, &at(name))), [a, b, one, two, new]);
        assert_eq!(known(&db, root).len(), 5);
        assert!(!db::all_files(&db).unwrap().iter().any(|(id, _)| *id == old));
    }

    #[test]
    fn a_sample_changed_beside_its_copy_while_closed_keeps_its_collections() {
        let dir = TempDir::new();
        let root = dir.path();
        let (kick, backup) = (root.join("kick.wav"), root.join("kick-old.wav"));
        let mut db = memory_db();
        measured(&db, root, &[(&kick, 1_000)]);
        let id = id_of(&db, &kick);

        fs::rename(&kick, &backup).unwrap();
        write_wav(&kick);
        catch_up(&mut db, root, &mut ignore).unwrap();

        assert_eq!(id_of(&db, &kick), id);
        assert_eq!(known(&db, root), [backup, kick]);
    }

    #[test]
    fn nothing_is_guessed_between_files_alike_while_closed() {
        let dir = TempDir::new();
        let root = dir.path();
        let at = |name: &str| root.join(name);
        let mut db = memory_db();
        let (one, two, three) = (at("one.wav"), at("two.wav"), at("three.wav"));
        measured(&db, root, &[(&one, 1_000), (&two, 1_000), (&three, 2_000)]);
        put_in(&db, id_of(&db, &one), "drums");
        put_in(&db, id_of(&db, &three), "drums");

        // `one` deleted and a file of the same pack added: as much like `two`.
        fs::remove_file(&one).unwrap();
        write_wav(&at("four.wav"));
        set_written(&at("four.wav"), 1_000);
        // `three` replaced by two copies.
        fs::rename(&three, at("copy 1.wav")).unwrap();
        write_wav(&at("copy 2.wav"));
        set_written(&at("copy 2.wav"), 2_000);
        catch_up(&mut db, root, &mut ignore).unwrap();

        for name in ["four.wav", "copy 1.wav", "copy 2.wav"] {
            assert!(collections_of(&db, id_of(&db, &at(name))).is_empty());
        }
        assert_eq!(known(&db, root).len(), 4);
    }

    #[test]
    fn catching_up_forgets_what_lies_in_a_hidden_folder() {
        let dir = TempDir::new();
        let root = dir.path();
        let trashed = root.join(".Trash-1000/files/kick.wav");
        write_wav(&trashed);
        let mut db = memory_db();
        // Imported by an older samplz, which did not skip hidden folders.
        db::save(&db, &crate::read_info(&trashed).unwrap()).unwrap();

        catch_up(&mut db, root, &mut ignore).unwrap();
        assert!(known(&db, root).is_empty());
    }

    #[test]
    fn catching_up_with_an_unplugged_disk_forgets_nothing() {
        let dir = TempDir::new();
        let root = dir.path().join("disk");
        write_wav(&root.join("kick.wav"));
        let mut db = memory_db();
        index(&db, &root, &mut |_| {});
        fs::remove_dir_all(&root).unwrap();

        catch_up(&mut db, &root, &mut ignore).unwrap();
        assert_eq!(known(&db, &root).len(), 1);
    }

    #[test]
    fn catching_up_with_the_empty_folder_of_an_unplugged_disk_forgets_nothing() {
        let dir = TempDir::new();
        let root = dir.path().join("disk");
        write_wav(&root.join("Drums/kick.wav"));
        let mut db = memory_db();
        index(&db, &root, &mut |_| {});
        // The disk unplugged, its mount point left.
        fs::remove_dir_all(&root).unwrap();
        fs::create_dir(&root).unwrap();

        let mut said = Vec::new();
        catch_up(&mut db, &root, &mut |change| said.push(change)).unwrap();
        assert_eq!(known(&db, &root).len(), 1);
        assert_eq!(
            said,
            [format!(
                "{}: empty (disk unplugged?), nothing changed",
                root.display()
            )]
        );
    }

    #[test]
    fn the_empty_folder_of_a_disk_mounted_inside_another_forgets_nothing() {
        let dir = TempDir::new();
        let outer = dir.path().join("lib");
        let disk = outer.join("external");
        let (kick, snare) = (outer.join("kick.wav"), disk.join("snare.wav"));
        write_wav(&kick);
        write_wav(&snare);
        let mut db = memory_db();
        let folders = [outer.clone(), disk.clone()];
        for folder in &folders {
            db::add_folder(&db, folder).unwrap();
            index(&db, folder, &mut |_| {});
        }
        fs::remove_file(&snare).unwrap();

        for root in &roots(&folders) {
            catch_up(&mut db, root, &mut ignore).unwrap();
        }
        assert_eq!(known(&db, &outer), [snare, kick]);
    }

    #[test]
    fn a_file_removed_live_is_forgotten() {
        let dir = TempDir::new();
        let root = dir.path();
        let kick = root.join("kick.wav");
        write_wav(&kick);
        let db = memory_db();
        index(&db, root, &mut |_| {});
        fs::remove_file(&kick).unwrap();

        let removed = event(EventKind::Remove(RemoveKind::File), &[&kick]);
        handle_event(&db, &[root.to_path_buf()], &removed, &mut ignore).unwrap();
        assert!(known(&db, root).is_empty());
    }

    #[test]
    fn a_disk_unplugged_live_forgets_nothing() {
        let dir = TempDir::new();
        let root = dir.path().join("disk");
        let kick = root.join("kick.wav");
        write_wav(&kick);
        let db = memory_db();
        index(&db, &root, &mut |_| {});
        fs::remove_dir_all(&root).unwrap();

        let removed = event(EventKind::Remove(RemoveKind::Any), &[&kick]);
        handle_event(&db, std::slice::from_ref(&root), &removed, &mut ignore).unwrap();
        assert_eq!(known(&db, &root), [kick]);
    }

    #[test]
    fn a_file_created_live_is_added() {
        let dir = TempDir::new();
        let root = dir.path();
        let db = memory_db();
        let kick = root.join("drums/kick.wav");
        write_wav(&kick);

        let created = event(
            EventKind::Create(CreateKind::Folder),
            &[&root.join("drums")],
        );
        handle_event(&db, &[root.to_path_buf()], &created, &mut ignore).unwrap();
        assert_eq!(known(&db, root), [kick]);
    }

    #[test]
    fn a_rename_keeps_the_collections() {
        let dir = TempDir::new();
        let root = dir.path();
        let (old, new) = (root.join("kick.wav"), root.join("deep/kick 2.wav"));
        write_wav(&old);
        let db = memory_db();
        index(&db, root, &mut |_| {});
        let id = db::file_id(&db, &old).unwrap().unwrap();
        put_in(&db, id, "drums");
        fs::create_dir_all(new.parent().unwrap()).unwrap();
        fs::rename(&old, &new).unwrap();

        let renamed = event(
            EventKind::Modify(ModifyKind::Name(RenameMode::Both)),
            &[&old, &new],
        );
        handle_event(&db, &[root.to_path_buf()], &renamed, &mut ignore).unwrap();
        assert_eq!(db::file_id(&db, &new).unwrap(), Some(id));
        assert_eq!(collections_of(&db, id), ["drums"]);
    }

    #[test]
    fn a_file_moved_to_the_trash_is_forgotten() {
        let dir = TempDir::new();
        let root = dir.path();
        let (old, new) = (root.join("kick.wav"), root.join(".Trashes/kick.wav"));
        write_wav(&old);
        let db = memory_db();
        index(&db, root, &mut |_| {});
        fs::create_dir_all(new.parent().unwrap()).unwrap();
        fs::rename(&old, &new).unwrap();

        let moved = event(
            EventKind::Modify(ModifyKind::Name(RenameMode::Both)),
            &[&old, &new],
        );
        handle_event(&db, &[root.to_path_buf()], &moved, &mut ignore).unwrap();
        assert!(known(&db, root).is_empty());
    }

    #[test]
    fn a_sample_renamed_to_another_extension_is_forgotten() {
        let dir = TempDir::new();
        let root = dir.path();
        let (old, new) = (root.join("kick.wav"), root.join("kick.bak"));
        write_wav(&old);
        let db = memory_db();
        index(&db, root, &mut |_| {});
        fs::rename(&old, &new).unwrap();

        let renamed = event(
            EventKind::Modify(ModifyKind::Name(RenameMode::Both)),
            &[&old, &new],
        );
        handle_event(&db, &[root.to_path_buf()], &renamed, &mut ignore).unwrap();
        assert!(known(&db, root).is_empty());
    }

    fn rename_event(old: &Path, new: &Path) -> DebouncedEvent {
        event(
            EventKind::Modify(ModifyKind::Name(RenameMode::Both)),
            &[old, new],
        )
    }

    fn apply(db: &Connection, roots: &[PathBuf], event: &DebouncedEvent) {
        handle_event(db, roots, event, &mut ignore).unwrap();
    }

    /// Indexes `root` and puts `path` in the collection `name`; returns its `id`.
    fn collected(db: &Connection, root: &Path, path: &Path, name: &str) -> i64 {
        index(db, root, &mut |_| {});
        let id = db::file_id(db, path).unwrap().unwrap();
        put_in(db, id, name);
        id
    }

    fn is_hidden(db: &Connection, path: &Path) -> bool {
        db.query_row(
            "SELECT hidden FROM files WHERE path = ?1",
            [path.to_str().unwrap()],
            |row| row.get::<_, i64>(0),
        )
        .unwrap()
            == 1
    }

    /// Takes the read and execute permissions from a folder, and gives them
    /// back when dropped, so that `TempDir` can delete it.
    #[cfg(unix)]
    struct Locked(PathBuf);

    #[cfg(unix)]
    impl Locked {
        /// `None` when the lock does not hold (running as root).
        fn new(folder: &Path) -> Option<Locked> {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(folder, fs::Permissions::from_mode(0o000)).unwrap();
            let locked = Locked(folder.to_path_buf());
            if fs::read_dir(folder).is_ok() {
                eprintln!("running as root: permissions not tested");
                return None;
            }
            Some(locked)
        }
    }

    #[cfg(unix)]
    impl Drop for Locked {
        fn drop(&mut self) {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&self.0, fs::Permissions::from_mode(0o755));
        }
    }

    #[test]
    fn roots_compare_whole_folder_names() {
        let folders = [
            PathBuf::from("/lib"),
            PathBuf::from("/library"),
            PathBuf::from("/lib/drums/deep"),
            PathBuf::from("/lib/drums"),
        ];
        assert_eq!(
            roots(&folders),
            [PathBuf::from("/lib"), PathBuf::from("/library")]
        );
        assert!(roots(&[]).is_empty());
    }

    #[test]
    fn an_unplugged_disk_plugged_back_keeps_its_collections() {
        let dir = TempDir::new();
        let root = dir.path().join("disk");
        let kick = below(&root, "drums/kick.wav");
        write_wav(&kick);
        let mut db = memory_db();
        let id = collected(&db, &root, &kick, "drums");
        let roots = [root.clone()];

        let backup = dir.path().join("elsewhere");
        fs::rename(&root, &backup).unwrap();
        // Live, the disk's going is reported for the root, a folder and a file.
        for path in [&root, &root.join("drums"), &kick] {
            apply(
                &db,
                &roots,
                &event(EventKind::Remove(RemoveKind::Any), &[path]),
            );
        }
        apply(
            &db,
            &roots,
            &event(
                EventKind::Modify(ModifyKind::Name(RenameMode::From)),
                &[&root],
            ),
        );
        catch_up(&mut db, &root, &mut ignore).unwrap();
        assert_eq!(known(&db, &root), std::slice::from_ref(&kick));

        fs::rename(&backup, &root).unwrap();
        catch_up(&mut db, &root, &mut ignore).unwrap();
        assert_eq!(db::file_id(&db, &kick).unwrap(), Some(id));
        assert_eq!(collections_of(&db, id), ["drums"]);
    }

    #[test]
    fn a_subfolder_removed_while_its_root_remains_is_forgotten() {
        let dir = TempDir::new();
        let root = dir.path();
        let (kick, snare) = (root.join("drums/kick.wav"), root.join("snare.wav"));
        write_wav(&kick);
        write_wav(&snare);
        let db = memory_db();
        index(&db, root, &mut |_| {});
        fs::remove_dir_all(root.join("drums")).unwrap();

        // The debouncer reports a folder's removal once, not its files'.
        apply(
            &db,
            &[root.to_path_buf()],
            &event(
                EventKind::Remove(RemoveKind::Folder),
                &[&root.join("drums")],
            ),
        );
        assert_eq!(known(&db, root), [snare]);
    }

    #[test]
    fn a_subfolder_removed_while_closed_is_forgotten_at_catch_up() {
        let dir = TempDir::new();
        let root = dir.path();
        let (kick, snare) = (root.join("drums/kick.wav"), root.join("snare.wav"));
        write_wav(&kick);
        write_wav(&snare);
        let mut db = memory_db();
        index(&db, root, &mut |_| {});
        fs::remove_dir_all(root.join("drums")).unwrap();

        catch_up(&mut db, root, &mut ignore).unwrap();
        assert_eq!(known(&db, root), [snare]);
    }

    #[test]
    fn a_folder_renamed_keeps_the_ids_and_collections_of_its_samples() {
        let dir = TempDir::new();
        let root = dir.path();
        let (old_dir, new_dir) = (root.join("drums"), root.join("Drum Kit #2"));
        let (kick, snare) = (old_dir.join("kick.wav"), below(&old_dir, "sub/snare.wav"));
        write_wav(&kick);
        write_wav(&snare);
        let db = memory_db();
        let kick_id = collected(&db, root, &kick, "kick");
        let snare_id = collected(&db, root, &snare, "snare");
        fs::rename(&old_dir, &new_dir).unwrap();

        apply(
            &db,
            &[root.to_path_buf()],
            &rename_event(&old_dir, &new_dir),
        );
        let (new_kick, new_snare) = (new_dir.join("kick.wav"), below(&new_dir, "sub/snare.wav"));
        assert_eq!(known(&db, root), [new_kick.clone(), new_snare.clone()]);
        assert_eq!(db::file_id(&db, &new_kick).unwrap(), Some(kick_id));
        assert_eq!(db::file_id(&db, &new_snare).unwrap(), Some(snare_id));
        assert_eq!(collections_of(&db, snare_id), ["snare"]);
    }

    #[test]
    fn renames_to_and_from_unusual_names_keep_the_id() {
        let dir = TempDir::new();
        let root = dir.path();
        let names = [
            "kick.wav",
            // "été" composed (NFC), then decomposed (NFD): two names on Linux.
            "\u{e9}t\u{e9}.wav",
            "e\u{301}te\u{301}.wav",
            "drum \u{1F941} loop.wav",
            "kick #1 (copy) 100%.wav",
            "  spaced  .wav",
            "_under_score.wav",
            "kick.wav",
        ];
        let first = root.join(names[0]);
        write_wav(&first);
        let db = memory_db();
        let id = collected(&db, root, &first, "drums");

        for pair in names.windows(2) {
            let (old, new) = (root.join(pair[0]), root.join(pair[1]));
            fs::rename(&old, &new).unwrap();
            apply(&db, &[root.to_path_buf()], &rename_event(&old, &new));
            assert_eq!(
                known(&db, root),
                std::slice::from_ref(&new),
                "{} → {}",
                pair[0],
                pair[1]
            );
            assert_eq!(db::file_id(&db, &new).unwrap(), Some(id));
        }
        assert_eq!(collections_of(&db, id), ["drums"]);
    }

    #[test]
    fn a_folder_with_a_like_wildcard_in_its_name_is_renamed_alone() {
        let dir = TempDir::new();
        let root = dir.path();
        let (wild, plain) = (root.join("a_b%"), root.join("aXbY"));
        write_wav(&wild.join("kick.wav"));
        write_wav(&plain.join("kick.wav"));
        let db = memory_db();
        index(&db, root, &mut |_| {});
        let new = root.join("renamed");
        fs::rename(&wild, &new).unwrap();

        apply(&db, &[root.to_path_buf()], &rename_event(&wild, &new));
        assert_eq!(
            known(&db, root),
            [plain.join("kick.wav"), new.join("kick.wav")]
        );
    }

    #[test]
    fn a_folder_moved_into_a_hidden_folder_is_forgotten() {
        let dir = TempDir::new();
        let root = dir.path();
        let (old, new) = (root.join("drums"), root.join(".Trash-1000/files/drums"));
        let snare = root.join("snare.wav");
        write_wav(&old.join("kick.wav"));
        write_wav(&snare);
        let db = memory_db();
        index(&db, root, &mut |_| {});
        fs::create_dir_all(new.parent().unwrap()).unwrap();
        fs::rename(&old, &new).unwrap();

        apply(&db, &[root.to_path_buf()], &rename_event(&old, &new));
        assert_eq!(known(&db, root), [snare]);
    }

    #[test]
    fn a_file_moved_out_of_a_hidden_folder_is_added() {
        let dir = TempDir::new();
        let root = dir.path();
        let (old, new) = (
            root.join(".Trash-1000/files/kick.wav"),
            root.join("kick.wav"),
        );
        write_wav(&old);
        let db = memory_db();
        index(&db, root, &mut |_| {});
        assert!(known(&db, root).is_empty());
        fs::rename(&old, &new).unwrap();

        apply(&db, &[root.to_path_buf()], &rename_event(&old, &new));
        assert_eq!(known(&db, root), [new]);
    }

    #[test]
    fn a_scanned_folder_that_is_itself_hidden_is_followed() {
        let dir = TempDir::new();
        let root = dir.path().join(".samples");
        let (old, new) = (root.join("kick.wav"), root.join("kick 2.wav"));
        write_wav(&old);
        let mut db = memory_db();
        let id = collected(&db, &root, &old, "drums");
        let roots = [root.clone()];

        fs::rename(&old, &new).unwrap();
        apply(&db, &roots, &rename_event(&old, &new));
        let snare = root.join("snare.wav");
        write_wav(&snare);
        apply(
            &db,
            &roots,
            &event(EventKind::Create(CreateKind::File), &[&snare]),
        );
        catch_up(&mut db, &root, &mut ignore).unwrap();

        assert_eq!(known(&db, &root), [new.clone(), snare]);
        assert_eq!(db::file_id(&db, &new).unwrap(), Some(id));
    }

    #[test]
    fn a_hidden_folder_scanned_inside_another_scanned_folder_is_kept() {
        let dir = TempDir::new();
        let outer = dir.path().join("lib");
        let inner = outer.join(".private");
        let (kick, snare) = (outer.join("kick.wav"), inner.join("snare.wav"));
        write_wav(&kick);
        write_wav(&snare);
        let mut db = memory_db();
        let folders = [outer.clone(), inner.clone()];
        for folder in &folders {
            db::add_folder(&db, folder).unwrap();
            index(&db, folder, &mut |_| {});
        }
        // Both scanned by the user; the app catches up with `roots` only and
        // hands every scanned folder to `handle_event`, as `follow` and
        // `samplz watch` do.
        for root in &roots(&folders) {
            catch_up(&mut db, root, &mut ignore).unwrap();
        }
        let hat = inner.join("hat.wav");
        write_wav(&hat);
        apply(
            &db,
            &folders,
            &event(EventKind::Create(CreateKind::File), &[&hat]),
        );

        // Expected: what lies in a scanned folder is a sample, even when that
        // folder is hidden below another scanned folder.
        assert_eq!(known(&db, &outer), [inner.join("hat.wav"), snare, kick]);
    }

    #[test]
    fn a_rename_onto_a_known_sample_replaces_it() {
        let dir = TempDir::new();
        let root = dir.path();
        let (a, b) = (root.join("a.wav"), root.join("b.wav"));
        write_wav(&a);
        write_wav(&b);
        let db = memory_db();
        let a_id = collected(&db, root, &a, "kept");
        let b_id = collected(&db, root, &b, "overwritten");
        fs::rename(&a, &b).unwrap();

        apply(&db, &[root.to_path_buf()], &rename_event(&a, &b));
        assert_eq!(known(&db, root), std::slice::from_ref(&b));
        assert_eq!(db::file_id(&db, &b).unwrap(), Some(a_id));
        assert_eq!(collections_of(&db, a_id), ["kept"]);
        assert!(collections_of(&db, b_id).is_empty());
    }

    #[test]
    fn the_same_rename_reported_twice_keeps_the_id() {
        let dir = TempDir::new();
        let root = dir.path();
        let (old, new) = (root.join("kick.wav"), root.join("kick 2.wav"));
        write_wav(&old);
        let db = memory_db();
        let id = collected(&db, root, &old, "drums");
        fs::rename(&old, &new).unwrap();

        let renamed = rename_event(&old, &new);
        apply(&db, &[root.to_path_buf()], &renamed);
        apply(&db, &[root.to_path_buf()], &renamed);
        assert_eq!(known(&db, root), std::slice::from_ref(&new));
        assert_eq!(db::file_id(&db, &new).unwrap(), Some(id));
    }

    #[test]
    fn a_file_replaced_by_a_folder_of_the_same_name() {
        let dir = TempDir::new();
        let root = dir.path();
        let path = root.join("kick.wav");
        write_wav(&path);
        let db = memory_db();
        index(&db, root, &mut |_| {});
        fs::remove_file(&path).unwrap();
        let inside = path.join("hit.wav");
        write_wav(&inside);

        apply(
            &db,
            &[root.to_path_buf()],
            &event(EventKind::Remove(RemoveKind::File), &[&path]),
        );
        apply(
            &db,
            &[root.to_path_buf()],
            &event(EventKind::Create(CreateKind::Folder), &[&path]),
        );
        // Expected: the file's row is forgotten; it pointed at what is now a
        // folder, and a catch-up would keep it since the path still exists.
        assert_eq!(known(&db, root), [inside]);
    }

    #[test]
    fn a_folder_replaced_by_a_file_of_the_same_name() {
        let dir = TempDir::new();
        let root = dir.path();
        let path = root.join("drums");
        write_wav(&path.join("kick.wav"));
        let db = memory_db();
        index(&db, root, &mut |_| {});
        fs::remove_dir_all(&path).unwrap();
        fs::write(&path, b"not a folder").unwrap();

        apply(
            &db,
            &[root.to_path_buf()],
            &event(EventKind::Remove(RemoveKind::Folder), &[&path]),
        );
        apply(
            &db,
            &[root.to_path_buf()],
            &event(EventKind::Create(CreateKind::File), &[&path]),
        );
        assert!(known(&db, root).is_empty());
    }

    #[test]
    fn a_disk_mounted_inside_another_scanned_folder_unplugged_forgets_nothing() {
        let dir = TempDir::new();
        let outer = dir.path().join("lib");
        let disk = outer.join("external");
        let (kick, snare) = (outer.join("kick.wav"), disk.join("snare.wav"));
        write_wav(&kick);
        write_wav(&snare);
        let mut db = memory_db();
        let folders = [outer.clone(), disk.clone()];
        for folder in &folders {
            db::add_folder(&db, folder).unwrap();
            index(&db, folder, &mut |_| {});
        }
        fs::remove_dir_all(&disk).unwrap();

        apply(
            &db,
            &folders,
            &event(EventKind::Remove(RemoveKind::Folder), &[&disk]),
        );
        for root in &roots(&folders) {
            catch_up(&mut db, root, &mut ignore).unwrap();
        }
        // Expected: `external` is a scanned folder of its own; its going is
        // an unplugged disk, as for a scanned folder at the top.
        assert_eq!(known(&db, &outer), [disk.join("snare.wav"), kick]);
    }

    #[test]
    fn a_sample_in_a_folder_scanned_twice_is_saved_once() {
        let dir = TempDir::new();
        let outer = dir.path().join("lib");
        let inner = outer.join("drums");
        let kick = inner.join("kick.wav");
        write_wav(&kick);
        let db = memory_db();
        let id = collected(&db, &outer, &kick, "drums");
        index(&db, &inner, &mut |_| {});

        let created = event(EventKind::Create(CreateKind::File), &[&kick]);
        // Even given every scanned folder rather than `roots`.
        apply(&db, &[outer.clone(), inner.clone()], &created);
        apply(&db, &[outer.clone(), inner.clone()], &created);
        assert_eq!(known(&db, &outer), std::slice::from_ref(&kick));
        assert_eq!(db::file_id(&db, &kick).unwrap(), Some(id));
        assert_eq!(collections_of(&db, id), ["drums"]);
    }

    #[test]
    fn an_event_outside_every_watched_folder_is_ignored() {
        let dir = TempDir::new();
        let root = dir.path().join("lib");
        fs::create_dir_all(&root).unwrap();
        let outside = dir.path().join("elsewhere/kick.wav");
        write_wav(&outside);
        let db = memory_db();

        for kind in [
            EventKind::Create(CreateKind::File),
            EventKind::Modify(ModifyKind::Any),
        ] {
            apply(&db, std::slice::from_ref(&root), &event(kind, &[&outside]));
        }
        // Expected: only the watched folders feed the library.
        assert!(known(&db, dir.path()).is_empty());
    }

    #[test]
    fn a_late_event_does_not_bring_back_a_removed_folder() {
        let dir = TempDir::new();
        let root = dir.path().join("lib");
        let kick = root.join("kick.wav");
        write_wav(&kick);
        let mut db = memory_db();
        db::add_folder(&db, &root).unwrap();
        index(&db, &root, &mut |_| {});
        crate::remove_folder(&mut db, &root).unwrap();
        assert!(is_hidden(&db, &kick));

        // A change queued before the folder stopped being watched, handled
        // once the watched folders no longer include it.
        apply(
            &db,
            &[],
            &event(EventKind::Modify(ModifyKind::Any), &[&kick]),
        );
        // Expected: the removed folder's samples stay hidden.
        assert!(is_hidden(&db, &kick));
    }

    #[test]
    fn a_rename_reported_from_one_end_only() {
        let dir = TempDir::new();
        let root = dir.path().join("lib");
        let kick = root.join("kick.wav");
        write_wav(&kick);
        let db = memory_db();
        index(&db, &root, &mut |_| {});
        let roots = [root.clone()];

        // Moved out of the watched folder: only its going is seen.
        let away = dir.path().join("kick.wav");
        fs::rename(&kick, &away).unwrap();
        apply(
            &db,
            &roots,
            &event(
                EventKind::Modify(ModifyKind::Name(RenameMode::From)),
                &[&kick],
            ),
        );
        assert!(known(&db, &root).is_empty());

        // Moved in from elsewhere, a file and a folder: only their coming.
        let back = root.join("back.wav");
        fs::rename(&away, &back).unwrap();
        apply(
            &db,
            &roots,
            &event(
                EventKind::Modify(ModifyKind::Name(RenameMode::To)),
                &[&back],
            ),
        );
        let folder = dir.path().join("pack");
        write_wav(&folder.join("snare.wav"));
        let moved_in = root.join("pack");
        fs::rename(&folder, &moved_in).unwrap();
        apply(
            &db,
            &roots,
            &event(
                EventKind::Modify(ModifyKind::Name(RenameMode::To)),
                &[&moved_in],
            ),
        );
        assert_eq!(known(&db, &root), [back, moved_in.join("snare.wav")]);
    }

    #[test]
    fn a_rename_whose_target_is_gone_by_then_leaves_nothing() {
        let dir = TempDir::new();
        let root = dir.path();
        let (old, new) = (root.join("kick.wav"), root.join("kick 2.wav"));
        write_wav(&old);
        let db = memory_db();
        index(&db, root, &mut |_| {});
        fs::rename(&old, &new).unwrap();
        fs::remove_file(&new).unwrap();

        apply(&db, &[root.to_path_buf()], &rename_event(&old, &new));
        apply(
            &db,
            &[root.to_path_buf()],
            &event(EventKind::Remove(RemoveKind::File), &[&new]),
        );
        assert!(known(&db, root).is_empty());
    }

    #[test]
    fn a_burst_on_one_path_ends_as_the_disk_does() {
        let dir = TempDir::new();
        let root = dir.path();
        let kick = root.join("kick.wav");
        write_wav(&kick);
        let db = memory_db();
        let id = collected(&db, root, &kick, "drums");
        let roots = [root.to_path_buf()];
        let burst = [
            event(EventKind::Remove(RemoveKind::File), &[&kick]),
            event(EventKind::Create(CreateKind::File), &[&kick]),
            event(EventKind::Remove(RemoveKind::File), &[&kick]),
            event(EventKind::Create(CreateKind::File), &[&kick]),
        ];

        // Saved again in place (an editor's atomic save): still on disk at
        // the end, so the row and its collections stay.
        for event in &burst {
            apply(&db, &roots, event);
        }
        assert_eq!(db::file_id(&db, &kick).unwrap(), Some(id));
        assert_eq!(collections_of(&db, id), ["drums"]);

        fs::remove_file(&kick).unwrap();
        for event in &burst {
            apply(&db, &roots, event);
        }
        assert!(known(&db, root).is_empty());
    }

    #[test]
    fn empty_and_non_audio_files_are_not_samples() {
        let dir = TempDir::new();
        let root = dir.path();
        let (empty, text, fake) = (
            root.join("empty.wav"),
            root.join("readme.txt"),
            root.join("fake.wav"),
        );
        fs::write(&empty, b"").unwrap();
        fs::write(&text, b"hello").unwrap();
        fs::write(&fake, b"not a sound at all").unwrap();
        let db = memory_db();
        let roots = [root.to_path_buf()];

        for path in [&empty, &text, &fake] {
            apply(
                &db,
                &roots,
                &event(EventKind::Create(CreateKind::File), &[path]),
            );
        }
        assert!(known(&db, root).is_empty());

        // The copy ends: the empty file now holds a sound.
        write_wav(&empty);
        apply(
            &db,
            &roots,
            &event(EventKind::Modify(ModifyKind::Any), &[&empty]),
        );
        assert_eq!(known(&db, root), [empty]);
    }

    #[test]
    fn a_sample_emptied_on_disk_keeps_its_row() {
        let dir = TempDir::new();
        let root = dir.path();
        let kick = root.join("kick.wav");
        write_wav(&kick);
        let db = memory_db();
        let id = collected(&db, root, &kick, "drums");
        // Truncated by a program about to write it again.
        fs::write(&kick, b"").unwrap();

        apply(
            &db,
            &[root.to_path_buf()],
            &event(EventKind::Modify(ModifyKind::Any), &[&kick]),
        );
        assert_eq!(db::file_id(&db, &kick).unwrap(), Some(id));
    }

    #[test]
    fn access_events_change_nothing() {
        let dir = TempDir::new();
        let root = dir.path();
        let kick = root.join("kick.wav");
        write_wav(&kick);
        let db = memory_db();
        let access = notify_debouncer_full::notify::event::AccessKind::Any;
        apply(
            &db,
            &[root.to_path_buf()],
            &event(EventKind::Access(access), &[&kick]),
        );
        assert!(known(&db, root).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn catching_up_keeps_samples_of_an_unreadable_folder() {
        let dir = TempDir::new();
        let root = dir.path();
        let (locked, kick) = (root.join("locked"), root.join("locked/kick.wav"));
        let snare = root.join("snare.wav");
        write_wav(&kick);
        write_wav(&snare);
        let mut db = memory_db();
        let id = collected(&db, root, &kick, "drums");
        let Some(_lock) = Locked::new(&locked) else {
            return;
        };

        catch_up(&mut db, root, &mut ignore).unwrap();
        // Expected: a sample that cannot be reached is not proven gone, and
        // forgetting it loses its collections (as with an unplugged disk).
        assert_eq!(db::file_id(&db, &kick).unwrap(), Some(id));
        assert_eq!(known(&db, root), [kick, snare]);
    }

    // FSEvents, on a Mac, watches a folder it cannot read all the same.
    #[cfg(target_os = "linux")]
    #[test]
    fn an_unreadable_folder_is_told_and_the_rest_followed() {
        let dir = TempDir::new();
        let (locked, hidden) = (dir.path().join("locked"), dir.path().join(".Trash-0"));
        fs::create_dir_all(&locked).unwrap();
        fs::create_dir_all(&hidden).unwrap();
        let (Some(_lock), Some(_hidden_lock)) = (Locked::new(&locked), Locked::new(&hidden)) else {
            return;
        };
        let (mut watcher, events) = new_watcher().unwrap();
        watcher.watch(dir.path(), RecursiveMode::Recursive).unwrap();

        let db = memory_db();
        let roots = [dir.path().to_path_buf()];
        let snare = dir.path().join("snare.wav");
        write_wav(&snare);
        let mut told = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(20);
        while known(&db, dir.path()).is_empty() || told.is_empty() {
            let left = deadline.saturating_duration_since(Instant::now());
            assert!(!left.is_zero(), "told: {told:?}");
            match events.recv_timeout(left) {
                Ok(Ok(batch)) => batch.iter().for_each(|event| apply(&db, &roots, event)),
                Ok(Err(errors)) => told.extend(not_followed(errors, &roots)),
                Err(_) => {}
            }
        }
        assert_eq!(known(&db, dir.path()), [snare]);
        // Expected: once, and nothing of the hidden folder.
        assert_eq!(told.len(), 1, "{told:?}");
        let start = format!(
            "{}: changes in this folder are not followed",
            locked.display()
        );
        assert!(told[0].starts_with(&start), "{told:?}");
    }

    /// Applies the real watcher's events until `root` holds `expected`.
    fn follow_until(
        db: &Connection,
        root: &Path,
        events: &Receiver<DebounceEventResult>,
        expected: &[PathBuf],
    ) {
        let deadline = Instant::now() + Duration::from_secs(20);
        while known(db, root) != expected {
            let left = deadline.saturating_duration_since(Instant::now());
            assert!(!left.is_zero(), "known: {:?}", known(db, root));
            if let Ok(Ok(batch)) = events.recv_timeout(left) {
                for event in &batch {
                    apply(db, &[root.to_path_buf()], event);
                }
            }
        }
    }

    /// Through the real watcher: macOS tells the rename of what was just made
    /// as a creation.
    #[test]
    fn what_was_just_made_keeps_its_collections_when_renamed() {
        let dir = TempDir::new();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let (snare, kick) = (below(&root, "deep/snare.wav"), root.join("kick.wav"));
        write_wav(&snare);
        write_wav(&kick);
        let db = memory_db();
        let snare_id = collected(&db, &root, &snare, "snares");
        let kick_id = collected(&db, &root, &kick, "kicks");
        let (mut watcher, events) = new_watcher().unwrap();
        watcher.watch(&root, RecursiveMode::Recursive).unwrap();

        fs::rename(root.join("deep"), root.join("zulu")).unwrap();
        fs::rename(&kick, root.join("a kick.wav")).unwrap();

        let renamed = [root.join("a kick.wav"), below(&root, "zulu/snare.wav")];
        follow_until(&db, &root, &events, &renamed);
        assert_eq!(db::file_id(&db, &renamed[0]).unwrap(), Some(kick_id));
        assert_eq!(db::file_id(&db, &renamed[1]).unwrap(), Some(snare_id));
        assert_eq!(collections_of(&db, kick_id), ["kicks"]);
        assert_eq!(collections_of(&db, snare_id), ["snares"]);
    }

    /// Through the real watcher: the second name is already gone when the
    /// system tells it.
    #[test]
    fn a_folder_renamed_twice_at_once_keeps_its_collections() {
        let dir = TempDir::new();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let snare = below(&root, "deep/snare.wav");
        write_wav(&snare);
        let db = memory_db();
        let id = collected(&db, &root, &snare, "snares");
        let (mut watcher, events) = new_watcher().unwrap();
        watcher.watch(&root, RecursiveMode::Recursive).unwrap();

        fs::rename(root.join("deep"), root.join("middle")).unwrap();
        fs::rename(root.join("middle"), root.join("zulu")).unwrap();

        let renamed = [below(&root, "zulu/snare.wav")];
        follow_until(&db, &root, &events, &renamed);
        assert_eq!(db::file_id(&db, &renamed[0]).unwrap(), Some(id));
        assert_eq!(collections_of(&db, id), ["snares"]);
    }

    /// Through the real watcher: the old path, still there, is not the folder
    /// the database knows.
    #[test]
    fn a_folder_made_again_under_the_old_name_leaves_the_renamed_one_its_collections() {
        let dir = TempDir::new();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let snare = below(&root, "deep/snare.wav");
        write_wav(&snare);
        let db = memory_db();
        let id = collected(&db, &root, &snare, "snares");
        let (mut watcher, events) = new_watcher().unwrap();
        watcher.watch(&root, RecursiveMode::Recursive).unwrap();

        fs::rename(root.join("deep"), root.join("zulu")).unwrap();
        // Of the same name as the one that left.
        write_wav(&snare);

        let renamed = below(&root, "zulu/snare.wav");
        follow_until(&db, &root, &events, &[snare.clone(), renamed.clone()]);
        assert_eq!(db::file_id(&db, &renamed).unwrap(), Some(id));
        assert_eq!(collections_of(&db, id), ["snares"]);
        let other = db::file_id(&db, &snare).unwrap().unwrap();
        assert!(collections_of(&db, other).is_empty());
    }

    /// Through the real watcher.
    #[test]
    fn a_sample_saved_again_beside_its_backup_keeps_its_collections() {
        let dir = TempDir::new();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let (kick, hat) = (root.join("kick.wav"), root.join("hat.wav"));
        write_wav(&kick);
        let db = memory_db();
        let id = collected(&db, &root, &kick, "kicks");
        let (mut watcher, events) = new_watcher().unwrap();
        watcher.watch(&root, RecursiveMode::Recursive).unwrap();

        fs::rename(&kick, root.join("kick.bak")).unwrap();
        write_wav(&kick);
        // Told after the others: once it is known, they were applied.
        std::thread::sleep(Duration::from_millis(500));
        write_wav(&hat);

        follow_until(&db, &root, &events, &[hat, kick.clone()]);
        assert_eq!(collections_of(&db, id), ["kicks"]);
        assert_eq!(db::file_id(&db, &kick).unwrap(), Some(id));
    }
}
