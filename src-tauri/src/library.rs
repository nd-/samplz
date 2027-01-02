// Follows the scanned folders while the app is open, like `samplz watch`:
// samples added, renamed (collections kept) or deleted on disk show up in the list.
// The page is told with a `library-changed` event and searches again.
// New samples get their waveform computed in the background, so that it shows
// at once when they are selected.

use std::collections::{HashSet, VecDeque};
use std::error::Error;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use samplz::watch::{self, RecursiveMode, Watcher};
use samplz::{WaveformUpdate, db};
use tauri::{AppHandle, Emitter, Manager};

/// How many unreadable folders are named at once.
const SHOWN_AT_ONCE: usize = 5;

/// Shared through `State`: the watcher and the folders it watches, so that
/// `add_folder` can watch a new folder at once.
pub struct Library {
    watching: Mutex<Option<Watching>>,
    /// Wakes up the thread that computes the missing waveforms.
    waveforms: Sender<()>,
    /// What went wrong while following the folders, not yet shown to the
    /// user: the page takes them with the `library_problems` command.
    problems: Mutex<Vec<String>>,
    /// To tell the page, from the waveforms' thread, that waveforms and
    /// loudness were computed; set by `start`, once the app exists.
    app: Arc<Mutex<Option<AppHandle>>>,
}

struct Watching {
    watcher: Watcher,
    roots: Vec<PathBuf>,
}

impl Library {
    pub fn new() -> Self {
        let (waveforms, wake_ups) = mpsc::channel();
        let app = Arc::new(Mutex::new(None));
        let app_for_thread = Arc::clone(&app);
        thread::spawn(move || compute_waveforms(wake_ups, app_for_thread));
        Library {
            watching: Mutex::new(None),
            waveforms,
            problems: Mutex::new(Vec::new()),
            app,
        }
    }

    /// Keeps a problem for the page; following goes on regardless.
    pub fn problem(&self, message: String) {
        eprintln!("{message}");
        if let Ok(mut problems) = self.problems.lock() {
            problems.push(message);
        }
    }

    /// The problems not yet shown, emptied.
    pub fn take_problems(&self) -> Vec<String> {
        match self.problems.lock() {
            Ok(mut problems) => std::mem::take(&mut *problems),
            Err(_) => Vec::new(),
        }
    }

    /// Asks for the missing or stale waveforms to be computed, in the
    /// background.
    pub fn update_waveforms(&self) {
        // Fails only if the thread has stopped, when the app closes.
        let _ = self.waveforms.send(());
    }

    /// Watches the folders of the database that are not watched yet, and
    /// stops watching those now inside another one. Returns the folders
    /// newly watched. A folder that cannot be watched (too many folders for
    /// the system, no permission) is reported as a problem and left out, the
    /// others are watched all the same; it is tried again at the next call.
    pub fn update_watched(&self) -> Result<Vec<PathBuf>, Box<dyn Error>> {
        let db = db::open()?;
        // An unplugged disk cannot be watched: it is watched again at the
        // next start, or when its folder is added again.
        let wanted: Vec<PathBuf> = watch::roots(&db::folders(&db)?)
            .into_iter()
            .filter(|root| root.is_dir())
            .collect();

        let mut guard = self.watching.lock().map_err(|_| "watcher unavailable")?;
        let Some(watching) = guard.as_mut() else {
            return Ok(Vec::new());
        };
        for root in &watching.roots {
            if !wanted.contains(root) {
                // Already gone if the folder was deleted: nothing to undo.
                let _ = watching.watcher.unwatch(root);
            }
        }
        let mut added = Vec::new();
        let mut watched = Vec::new();
        for root in wanted {
            if watching.roots.contains(&root) {
                watched.push(root);
                continue;
            }
            match watching.watcher.watch(&root, RecursiveMode::Recursive) {
                Ok(()) => {
                    added.push(root.clone());
                    watched.push(root);
                }
                Err(error) => self.problem(format!(
                    "{}: changes in this folder are not followed ({error})",
                    root.display()
                )),
            }
        }
        watching.roots = watched;
        Ok(added)
    }
}

/// Starts following the folders, in a thread of its own: first catches up
/// with what changed while the app was closed, then applies the changes as
/// they come.
pub fn start(app: AppHandle) {
    if let Ok(mut slot) = app.state::<Library>().app.lock() {
        *slot = Some(app.clone());
    }
    thread::spawn(move || {
        if let Err(error) = follow(&app) {
            app.state::<Library>()
                .problem(format!("The folders are not followed: {error}"));
            tell_problems(&app, &app.state::<Library>());
        }
    });
}

fn follow(app: &AppHandle) -> Result<(), Box<dyn Error>> {
    let library = app.state::<Library>();
    let (watcher, events) = watch::new_watcher()?;
    *library.watching.lock().map_err(|_| "watcher unavailable")? = Some(Watching {
        watcher,
        roots: Vec::new(),
    });

    // Watching starts before catching up: a file added meanwhile cannot
    // slip between the two.
    let mut db = db::open()?;
    let mut changed = false;
    let mut note = |_: String| changed = true;
    // A folder that cannot be caught up with is reported, the others still
    // are, and all are followed live afterwards.
    for root in library.update_watched()? {
        if let Err(error) = watch::catch_up(&mut db, &root, &mut note) {
            library.problem(format!(
                "{}: changes made while samplz was closed were not applied ({error})",
                root.display()
            ));
        }
    }
    if changed {
        tell_page(app);
    }
    tell_problems(app, &library);
    library.update_waveforms();

    // Ends when the watcher is dropped, that is when the app closes.
    for batch in events {
        let mut changed = false;
        let mut note = |_: String| changed = true;
        match batch {
            Ok(batch) => {
                // Read at each batch: a folder may have been added or removed.
                let folders = db::folders(&db).unwrap_or_default();
                for event in &batch {
                    if let Err(error) = watch::handle_event(&db, &folders, event, &mut note) {
                        let paths: Vec<String> = event
                            .paths
                            .iter()
                            .map(|p| p.display().to_string())
                            .collect();
                        library.problem(format!(
                            "A change on disk was not applied ({}): {error}",
                            paths.join(", ")
                        ));
                    }
                }
            }
            Err(errors) => {
                let folders = db::folders(&db).unwrap_or_default();
                let messages = watch::not_followed(errors, &folders);
                // The error box would not hold a whole disk of them.
                let more = messages.len().saturating_sub(SHOWN_AT_ONCE);
                for message in messages.into_iter().take(SHOWN_AT_ONCE) {
                    library.problem(message);
                }
                if more > 0 {
                    library.problem(format!("{more} more folders are not followed"));
                }
            }
        }
        if changed {
            tell_page(app);
            library.update_waveforms();
        }
        tell_problems(app, &library);
    }
    Ok(())
}

/// Runs for the whole session: at each wake-up, computes every missing or
/// stale waveform, like `samplz waveforms`.
fn compute_waveforms(wake_ups: Receiver<()>, app: Arc<Mutex<Option<AppHandle>>>) {
    let mut listing = Listing::default();
    // Ends when the app closes.
    while wake_ups.recv().is_ok() {
        thread::sleep(listing.rest());
        // Several wake-ups waiting need only one pass.
        while wake_ups.try_recv().is_ok() {}
        while let Err(error) = update_all_waveforms(&app, &wake_ups, &mut listing) {
            eprintln!("Waveforms: {error}");
            // Held by another writer: the pass goes on with what is left,
            // rather than stopping until the next wake-up.
            if !db::is_busy(&*error) {
                break;
            }
            thread::sleep(Duration::from_secs(1));
        }
    }
}

/// Computes every missing or stale waveform, with its loudness, tempo and
/// timbre. The page is told every few seconds while some were computed, and
/// at the end, so that the columns fill in as it goes (a version measuring
/// something more measures every sample again). It also gets the pass's
/// progress (`measure-progress`), once the pass has lasted a second: a few
/// unreadable files, tried again at each pass, would make the bar flash.
/// A wake-up during the pass (a folder added, files changed on disk) lists
/// again what is left to measure: the total told follows the library,
/// instead of staying what it was when the pass began until its end.
fn update_all_waveforms(
    app: &Mutex<Option<AppHandle>>,
    wake_ups: &Receiver<()>,
    listing: &mut Listing,
) -> Result<(), Box<dyn Error>> {
    let db = db::open()?;
    let mut computed = false;
    let mut last_told = Instant::now();
    let tell = |computed: &mut bool| {
        if *computed {
            emit(app, "library-changed", ());
            *computed = false;
        }
    };
    let mut to_compute: VecDeque<(i64, PathBuf)> = listing.list(&db)?.into();
    // Those gone through in this pass: an unreadable file, listed again, is
    // not tried twice.
    let mut tried: HashSet<i64> = HashSet::new();
    let mut total = to_compute.len();
    let started = Instant::now();
    let mut last_progress: Option<Instant> = None;
    loop {
        // Too soon after the last listing, the wake-up waits in the channel.
        if listing.rest().is_zero() && wake_ups.try_recv().is_ok() {
            while wake_ups.try_recv().is_ok() {}
            to_compute = listing
                .list(&db)?
                .into_iter()
                .filter(|(file_id, _)| !tried.contains(file_id))
                .collect();
            total = tried.len() + to_compute.len();
        }
        let Some((file_id, path)) = to_compute.pop_front() else {
            break;
        };
        if STOPPING.load(Ordering::Relaxed) {
            return Ok(());
        }
        let done = tried.len();
        tried.insert(file_id);
        if started.elapsed() >= Duration::from_secs(1)
            && last_progress.is_none_or(|at| at.elapsed() >= Duration::from_millis(250))
        {
            emit(app, "measure-progress", MeasureProgress { done, total });
            last_progress = Some(Instant::now());
        }
        match samplz::update_waveform(&db, file_id, &path)? {
            WaveformUpdate::Computed => computed = true,
            WaveformUpdate::Unreadable(error) => eprintln!("{}: {error}", path.display()),
            WaveformUpdate::UpToDate | WaveformUpdate::Missing => {}
        }
        if last_told.elapsed() >= Duration::from_secs(5) {
            // Before the page is told, and reads the database again.
            if db::log_size(&db) > LOG_LIMIT {
                empty_log(&db, Duration::from_secs(10));
            }
            tell(&mut computed);
            last_told = Instant::now();
        }
    }
    if last_progress.is_some() {
        emit(
            app,
            "measure-progress",
            MeasureProgress { done: total, total },
        );
    }
    tell(&mut computed);
    Ok(())
}

/// Listing what is left to measure looks at every file of the library, and a
/// DAW downloading its sounds into a scanned folder wakes the pass up every
/// second for an hour: the listings are spaced after what the last one took.
#[derive(Default)]
struct Listing {
    last: Option<(Instant, Duration)>,
}

impl Listing {
    fn list(&mut self, db: &rusqlite::Connection) -> Result<Vec<(i64, PathBuf)>, Box<dyn Error>> {
        let started = Instant::now();
        let found = samplz::waveforms_to_compute(db);
        self.last = Some((Instant::now(), started.elapsed()));
        found
    }

    /// How long to wait before the next one: ten times what the last took,
    /// ten seconds at most.
    fn rest(&self) -> Duration {
        self.last.map_or(Duration::ZERO, |(ended, took)| {
            (took * 10)
                .min(Duration::from_secs(10))
                .saturating_sub(ended.elapsed())
        })
    }
}

/// The size of the database's log above which the pass stops for a moment to
/// empty it. SQLite starts it again at 4 MB when no read is in the way.
const LOG_LIMIT: u64 = 32_000_000;

/// Nothing is lost when it fails: the log is emptied another time.
fn empty_log(db: &rusqlite::Connection, patience: Duration) {
    if let Err(error) = db::empty_log(db, patience) {
        eprintln!("Database log: {error}");
    }
}

/// Set when the app quits: the pass, writing sample after sample, would keep
/// the log from being emptied.
static STOPPING: AtomicBool = AtomicBool::new(false);

/// When the app quits: the process ends without closing the threads'
/// connections, the last of which would have emptied the log.
pub fn stop() {
    STOPPING.store(true, Ordering::Relaxed);
    match db::open() {
        Ok(db) => empty_log(&db, Duration::from_secs(3)),
        Err(error) => eprintln!("Database log: {error}"),
    }
}

/// How far the background pass has gone: `done` of the `total` samples it
/// measures; `done == total` when it ends.
#[derive(Clone, serde::Serialize)]
struct MeasureProgress {
    done: usize,
    total: usize,
}

/// An event for the page, once the app has started.
fn emit<P: serde::Serialize + Clone>(app: &Mutex<Option<AppHandle>>, event: &str, payload: P) {
    if let Ok(slot) = app.lock()
        && let Some(app) = slot.as_ref()
    {
        // Fails only if the window is already closed: nothing to tell then.
        let _ = app.emit(event, payload);
    }
}

fn tell_page(app: &AppHandle) {
    // Fails only if the window is already closed: nothing to tell then.
    let _ = app.emit("library-changed", ());
}

/// Tells the page there are problems to show, if any. The page also asks at
/// startup: problems met before it was listening are not lost.
fn tell_problems(app: &AppHandle, library: &Library) {
    let pending = library
        .problems
        .lock()
        .map(|p| !p.is_empty())
        .unwrap_or(false);
    if pending {
        let _ = app.emit("library-problem", ());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_listings_are_spaced_after_what_the_last_one_took() {
        let ago = |ended: u64, took: u64| Listing {
            last: Some((
                Instant::now() - Duration::from_millis(ended),
                Duration::from_millis(took),
            )),
        };
        assert!(Listing::default().rest().is_zero());
        assert!(ago(100, 5).rest().is_zero());
        let rest = ago(1000, 200).rest();
        assert!((900..=1000).contains(&rest.as_millis()), "{rest:?}");
        // A library on a slow disk: ten seconds, no more.
        assert!(ago(0, 60_000).rest() <= Duration::from_secs(10));
    }
}
