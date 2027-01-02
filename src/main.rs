// samplz: scan sample folders, gather the samples in collections, find them
// again and listen to them.
//
// Examples:
//   cargo run -- scan ~/Samples              → adds the folder's samples to the database
//   cargo run -- add ~/Samples/kick.wav 808  → puts a sample in the collection "808"
//   cargo run -- search '#808' kick          → the samples of 808 whose path holds "kick"
//   cargo run -- search 808 --json           → the same, as JSON, for scripts
//   cargo run -- help                        → every command

use std::collections::HashMap;
use std::error::Error;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use clap::{Parser, Subcommand};
use rusqlite::Connection;
use serde::Serialize;
use serde_json::json;
// The shared code lives in the `samplz` library (src/lib.rs), which the
// graphical interface will use too.
use samplz::db;
use samplz::{SampleInfo, WaveformUpdate, is_audio, is_mac_metadata, read_info, shown, waveform};

// clap reads this description to parse the command line: each variant of
// `Command` becomes a subcommand (`Scan` → `samplz scan`), its fields become
// the arguments, and the `///` comments become the help shown by `samplz help`.

/// Audio sample manager: scan, gather, search, listen.
#[derive(Parser)]
#[command(version)]
struct Args {
    #[command(subcommand)]
    command: Command,
    /// Prints the result as JSON, for scripts (`watch`: one line per change)
    #[arg(long, global = true)]
    json: bool,
}

#[derive(Subcommand)]
enum Command {
    /// Adds the samples of a folder and its subfolders to the database
    Scan { folder: PathBuf },
    /// Shows every sample in the database, with its collections
    List,
    /// Lists the scanned folders and how many samples each holds
    Folders,
    /// Removes a scanned folder: no longer followed, its samples leave the
    /// list. They stay in their collections and come back if the folder is scanned
    /// again. The audio files are not touched
    RemoveFolder { folder: PathBuf },
    /// Follows the scanned folders and updates the database live (Ctrl+C to stop)
    Watch,
    /// Plays a file on the default audio output
    Play { file: PathBuf },
    /// Puts a sample in collections (and adds the sample to the database if
    /// needed). A collection is named by its name, or by its path when
    /// several have that name ('track-12/drops'); one that does not exist
    /// is made, at the top
    Add {
        file: PathBuf,
        #[arg(required = true)]
        collections: Vec<String>,
    },
    /// Marks samples as favorites (and adds them to the database if needed)
    Fav {
        #[arg(required = true)]
        files: Vec<PathBuf>,
    },
    /// Removes samples from the favorites
    Unfav {
        #[arg(required = true)]
        files: Vec<PathBuf>,
    },
    /// Takes a sample out of collections
    Remove {
        file: PathBuf,
        #[arg(required = true)]
        collections: Vec<String>,
    },
    /// Lists the collections, those inside one indented below it, and how
    /// many samples each holds with those inside it
    Collections,
    /// Draws a sample's waveform in the terminal
    Wave {
        file: PathBuf,
        /// Width of the drawing, in characters
        #[arg(long, default_value_t = 80)]
        width: usize,
    },
    /// Computes the waveforms missing from the database, or out of date
    Waveforms,
    /// Finds samples, with the syntax of the interface's search box
    Search {
        /// Each word must be in the path or a collection's name; '#name'
        /// the samples of a collection and of those inside it, 'name' or
        /// 'parent/name' (quoted: the shell takes '#' for a comment); filters bpm:120,
        /// bpm:118-124, key:Am, loop:yes, type:kick, dup:yes, ext:wav
        words: Vec<String>,
        /// Only keep the favorites
        #[arg(long)]
        fav: bool,
    },
    /// Finds the samples that sound most like a sample of the library (its
    /// timbre: brightness, noise, attack…), nearest first
    Similar {
        file: PathBuf,
        /// How many to show
        #[arg(short = 'n', long, default_value_t = 20)]
        count: usize,
    },
}

fn main() {
    // On invalid arguments, clap prints the help and stops the program.
    let args = Args::parse();

    // `match` compares a value against several patterns, a bit like a switch.
    // Each pattern "opens" the variant and names its fields.
    let json = args.json;
    let result = match args.command {
        Command::Scan { folder } => scan(&folder, json),
        Command::List => search(&[], false, json),
        Command::Folders => list_folders(json),
        Command::RemoveFolder { folder } => remove_folder(&folder, json),
        Command::Watch => watch(json),
        Command::Play { file } => play(&file, json),
        Command::Add { file, collections } => add(&file, &collections, json),
        Command::Fav { files } => set_favorite(&files, true, json),
        Command::Unfav { files } => set_favorite(&files, false, json),
        Command::Remove { file, collections } => remove(&file, &collections, json),
        Command::Collections => list_collections(json),
        Command::Search { words, fav } => search(&words, fav, json),
        Command::Wave { file, width } => wave(&file, width, json),
        Command::Waveforms => compute_waveforms(json),
        Command::Similar { file, count } => similar(&file, count, json),
    };

    // If a function returned an error, print it cleanly.
    if let Err(error) = result {
        // `samplz list | head`: `head` closes the pipe as soon as it has its
        // lines, and the next write fails ("broken pipe"). Not samplz's
        // fault: stop silently, like `ls` or `grep`. `downcast_ref` checks
        // whether the error, of unknown type here, is an I/O error.
        if let Some(io_error) = error.downcast_ref::<io::Error>()
            && io_error.kind() == io::ErrorKind::BrokenPipe
        {
            process::exit(0);
        }
        eprintln!("Error: {}", shown(error.to_string()));
        process::exit(1);
    }
}

/// Saves the folder and the samples it contains to the database, then shows
/// them as a table.
fn scan(folder: &Path, json: bool) -> Result<(), Box<dyn Error>> {
    let mut db = db::open()?;
    let samplz::Scan {
        folder,
        samples,
        unreadable,
    } = samplz::scan(&mut db, folder, &mut |_, _| {})?;
    if json {
        return print_json(&json!({
            "folder": folder,
            "samples": samples,
            "unreadable": unreadable,
        }));
    }

    // The output is only a report: if it is closed (`samplz scan … | head`),
    // write failures are ignored (`let _ =`).
    let mut out = io::stdout().lock();
    let _ = print_header(&mut out);
    for info in &samples {
        // Path shown relative to the scanned folder, easier to read.
        let relative = info.path.strip_prefix(&folder).unwrap_or(&info.path);
        let _ = print_row(&mut out, info, relative, &HashMap::new());
    }
    let _ = writeln!(
        out,
        "\n{} sample(s) saved, {unreadable} unreadable.",
        samples.len()
    );
    Ok(())
}

/// Catches up with the changes made while samplz was not running, then
/// follows the scanned folders live until Ctrl+C.
fn watch(json: bool) -> Result<(), Box<dyn Error>> {
    let mut db = db::open()?;
    let roots = samplz::watch::roots(&db::folders(&db)?);
    if roots.is_empty() {
        return Err("no folder to watch: run \"samplz scan <folder>\" first".into());
    }

    let (mut watcher, receiver) = samplz::watch::new_watcher()?;
    // As JSON, one object per line, so that a script reads them as they come.
    let mut print = |message: String| {
        if json {
            println!("{}", json!({ "change": message }));
        } else {
            println!("{message}");
        }
    };
    let mut watched = 0;
    for root in &roots {
        if !root.is_dir() {
            eprintln!("{} not found (disk unplugged?): not watched", shown(root));
            continue;
        }
        // Watching starts before catching up: a file added meanwhile cannot
        // slip between the two. As in the app, one folder failing leaves the
        // others followed.
        if let Err(error) = watcher.watch(root, samplz::watch::RecursiveMode::Recursive) {
            eprintln!(
                "{}: changes in this folder are not followed ({})",
                shown(root),
                shown(error.to_string())
            );
            continue;
        }
        if let Err(error) = samplz::watch::catch_up(&mut db, root, &mut print) {
            eprintln!(
                "{}: changes made while samplz was not running are not caught up with ({})",
                shown(root),
                shown(error.to_string())
            );
        }
        watched += 1;
    }
    if watched == 0 {
        return Err("none of the scanned folders is available".into());
    }

    if !json {
        println!("Watching. Ctrl+C to stop.");
    }
    // The loop waits for the next batch of events; it never ends on its
    // own, Ctrl+C stops the program.
    for batch in receiver {
        match batch {
            Ok(events) => {
                // Read at each batch: `remove-folder` may have run meanwhile.
                let folders = db::folders(&db).unwrap_or_default();
                for event in &events {
                    if let Err(error) =
                        samplz::watch::handle_event(&db, &folders, event, &mut print)
                    {
                        eprintln!("Error: {}", shown(error.to_string()));
                    }
                }
            }
            Err(errors) => {
                let folders = db::folders(&db).unwrap_or_default();
                for message in samplz::watch::not_followed(errors, &folders) {
                    eprintln!("{message}");
                }
            }
        }
    }
    Ok(())
}

fn list_folders(json: bool) -> Result<(), Box<dyn Error>> {
    let folders = samplz::folders(&db::open()?)?;
    if json {
        return print_json(&folders);
    }
    let mut out = io::stdout().lock();
    for folder in folders {
        let missing = if folder.found { "" } else { "  (not found)" };
        // Switched off in the app's Folders window.
        let off = if folder.enabled { "" } else { "  (off)" };
        writeln!(
            out,
            "{:>6}  {}{missing}{off}",
            folder.samples,
            shown(&folder.path)
        )?;
    }
    Ok(())
}

fn remove_folder(folder: &Path, json: bool) -> Result<(), Box<dyn Error>> {
    let mut db = db::open()?;
    let hidden = samplz::remove_folder(&mut db, folder)?;
    if json {
        return print_json(&json!({ "folder": folder, "hidden": hidden }));
    }
    println!("Folder removed, {hidden} sample(s) hidden (kept in their collections).");
    Ok(())
}

/// Shows the samples matching `words`, read as the interface's search box
/// reads them (see `samplz::query`); with no word, every sample.
fn search(words: &[String], favorites_only: bool, json: bool) -> Result<(), Box<dyn Error>> {
    let db = db::open()?;
    let samples = samplz::query::search(&db, &words.join(" "), favorites_only, None)?;
    if json {
        return print_json(&samples);
    }

    let names = db::collection_paths(&db)?;
    let mut out = io::stdout().lock();
    print_header(&mut out)?;
    for info in &samples {
        print_row(&mut out, info, &info.path, &names)?;
    }
    writeln!(out, "\n{} sample(s) found.", samples.len())?;
    Ok(())
}

/// The samples nearest a sample's timbre, as a table with their distance.
fn similar(file: &Path, count: usize, json: bool) -> Result<(), Box<dyn Error>> {
    let db = db::open()?;
    let file = dunce::canonicalize(file)?;
    let found = samplz::query::similar(
        &db,
        std::slice::from_ref(&file),
        samplz::query::Filters::default(),
        count,
        samplz::timbre::Weights::default(),
    )?;
    // The reference itself comes first.
    let nearest: Vec<(f32, SampleInfo)> = found
        .samples
        .into_iter()
        .skip(1)
        .map(|neighbour| (neighbour.distance, neighbour.sample))
        .collect();
    if json {
        let mut list = Vec::new();
        for (distance, info) in &nearest {
            let mut value = serde_json::to_value(info)?;
            value["distance"] = json!(distance);
            list.push(value);
        }
        return print_json(&json!({ "file": file, "similar": list }));
    }

    let mut out = io::stdout().lock();
    writeln!(out, "Sounding like {}:\n", shown(&file))?;
    write!(out, "{:>5}  ", "DIST.")?;
    print_header(&mut out)?;
    for (distance, info) in &nearest {
        write!(out, "{distance:>5.2}  ")?;
        print_row(&mut out, info, &info.path, &db::collection_paths(&db)?)?;
    }
    Ok(())
}

/// Puts a sample in collections. The file is read again every time: if it
/// was not in the database yet, it gets added; otherwise its info is
/// refreshed.
fn add(file: &Path, collections: &[String], json: bool) -> Result<(), Box<dyn Error>> {
    let db = db::open()?;
    let (file, file_id) = ensure_saved(&db, file)?;
    let mut added = 0;
    for name in collections {
        let collection = db::collection_by_name(&db, name)?;
        added += db::add_to_collection(&db, collection, &[file_id])?;
    }
    if json {
        return print_json(&json!({ "file": file, "added": added }));
    }

    println!("Put in {added} collection(s): {}", shown(&file));
    Ok(())
}

/// Marks samples as favorites, or no longer. Like `add`, adds a file to the
/// database if it was not there yet; `unfav` only needs it to be there.
fn set_favorite(files: &[PathBuf], favorite: bool, json: bool) -> Result<(), Box<dyn Error>> {
    let db = db::open()?;
    let mut changed = Vec::new();
    for file in files {
        let (file, file_id) = if favorite {
            ensure_saved(&db, file)?
        } else {
            let file = dunce::canonicalize(file)?;
            let file_id = db::require_file_id(&db, &file)?;
            (file, file_id)
        };
        db::set_favorite(&db, file_id, favorite)?;
        if json {
            changed.push(json!({ "file": file, "favorite": favorite }));
            continue;
        }
        let state = if favorite {
            "★"
        } else {
            "no longer a favorite:"
        };
        println!("{state} {}", shown(&file));
    }
    if json {
        return print_json(&changed);
    }
    Ok(())
}

/// Makes sure an audio file is in the database, and returns its absolute
/// path and its `id`. The file is read again every time: if it was not in the
/// database yet, it gets added; otherwise its info is refreshed.
fn ensure_saved(db: &Connection, file: &Path) -> Result<(PathBuf, i64), Box<dyn Error>> {
    let file = dunce::canonicalize(file)?;
    if !is_audio(&file) {
        return Err(format!("{} is not a known audio file", shown(&file)).into());
    }
    let info = read_info(&file)?;
    let file_id = db::save(db, &info)?;
    Ok((file, file_id))
}

/// Draws a sample's waveform in the terminal, computing it first if it is
/// not in the database or out of date.
fn wave(file: &Path, width: usize, json: bool) -> Result<(), Box<dyn Error>> {
    let db = db::open()?;
    let (file, file_id) = ensure_saved(&db, file)?;
    let peaks = samplz::peaks(&db, file_id, &file)?;
    if json {
        // The cached peaks, lowest and highest value (-1 to 1) of each slice
        // of the file; `--width` only concerns the drawing.
        return print_json(&json!({ "file": file, "peaks": peaks }));
    }

    print!("{}", waveform::draw(&peaks, width, 6));
    println!("{}", shown(&file));
    Ok(())
}

/// Computes every waveform missing from the database or out of date.
fn compute_waveforms(json: bool) -> Result<(), Box<dyn Error>> {
    let db = db::open()?;
    let (mut computed, mut up_to_date, mut unreadable, mut missing) = (0, 0, 0, 0);
    let mut errors = Vec::new();

    // No transaction here, unlike `scan`: decoding takes far longer than
    // writing, and each waveform saved right away is kept even if the
    // command is stopped halfway with Ctrl+C.
    for (file_id, path) in db::all_files(&db)? {
        match samplz::update_waveform(&db, file_id, &path)? {
            WaveformUpdate::Computed => {
                computed += 1;
                if !json {
                    println!("+ {}", shown(&path));
                }
            }
            WaveformUpdate::UpToDate => up_to_date += 1,
            WaveformUpdate::Missing => missing += 1,
            WaveformUpdate::Unreadable(error) => {
                if json {
                    errors.push(json!({ "file": path, "error": error }));
                } else {
                    eprintln!("{}: {error}", shown(&path));
                }
                unreadable += 1;
            }
        }
    }
    if json {
        return print_json(&json!({
            "computed": computed,
            "up_to_date": up_to_date,
            "unreadable": unreadable,
            "missing": missing,
            "errors": errors,
        }));
    }

    println!(
        "\n{computed} computed, {up_to_date} already up to date, {unreadable} unreadable, {missing} missing."
    );
    Ok(())
}

fn remove(file: &Path, collections: &[String], json: bool) -> Result<(), Box<dyn Error>> {
    let file = dunce::canonicalize(file)?;

    let db = db::open()?;
    let file_id = db::require_file_id(&db, &file)?;
    let paths = db::collection_paths(&db)?;
    let mut removed = 0;
    for name in collections {
        let wanted = db::normalize_name(name.trim_start_matches('#'))?;
        // A name or a path, as `add` takes it, but never made.
        let found: Vec<i64> = paths
            .iter()
            .filter(|(_, path)| **path == wanted || path.ends_with(&format!("/{wanted}")))
            .map(|(&id, _)| id)
            .collect();
        if found.is_empty() {
            return Err(format!("no collection named \"{wanted}\"").into());
        }
        for collection in found {
            removed += db::remove_from_collection(&db, collection, &[file_id])?;
        }
    }
    if json {
        return print_json(&json!({ "file": file, "removed": removed }));
    }

    println!("Taken out of {removed} collection(s): {}", shown(&file));
    Ok(())
}

fn list_collections(json: bool) -> Result<(), Box<dyn Error>> {
    let db = db::open()?;
    let collections = db::collections(&db)?;
    let paths = db::collection_paths(&db)?;
    if json {
        let collections: Vec<_> = collections
            .iter()
            .map(|c| json!({ "name": c.name, "path": paths[&c.id], "count": c.samples }))
            .collect();
        return print_json(&collections);
    }

    let mut out = io::stdout().lock();
    let mut sorted: Vec<&db::Collection> = collections.iter().collect();
    sorted.sort_by(|a, b| paths[&a.id].cmp(&paths[&b.id]));
    for collection in &sorted {
        let depth = paths[&collection.id].matches('/').count();
        writeln!(
            out,
            "{:>5}  {}{}",
            collection.samples,
            "  ".repeat(depth),
            shown(&collection.name)
        )?;
    }
    writeln!(out, "\n{} collection(s).", collections.len())?;
    Ok(())
}

/// Prints a value as JSON on its own line. Written through `writeln!` like
/// the tables, so that a closed pipe (`samplz list --json | head`) is an
/// I/O error, which `main` ignores.
fn print_json(value: &impl Serialize) -> Result<(), Box<dyn Error>> {
    let text = serde_json::to_string_pretty(value)?;
    writeln!(io::stdout().lock(), "{text}")?;
    Ok(())
}

// The display functions write with `writeln!` into the `out` they receive
// rather than with `println!`: `println!` stops the program on a write error,
// `writeln!` returns it and lets the caller decide.

fn print_header(out: &mut impl Write) -> io::Result<()> {
    writeln!(
        out,
        "{:>8}  {:>7}  {:>4}  {:>5}  FILE",
        "LENGTH", "RATE", "BITS", "CHAN."
    )
}

/// One table row; `path` is the path to show, full or shortened.
/// The collections holding the sample, if any, follow the path between
/// brackets, by their path (`names`, see `db::collection_paths`).
fn print_row(
    out: &mut impl Write,
    info: &SampleInfo,
    path: &Path,
    names: &HashMap<i64, String>,
) -> io::Result<()> {
    let mut held: Vec<&str> = info
        .collections
        .iter()
        .filter_map(|id| names.get(id).map(String::as_str))
        .collect();
    held.sort();
    let held = if held.is_empty() {
        String::new()
    } else {
        format!("  [{}]", shown(held.join(" ")))
    };
    let star = if info.favorite { "★ " } else { "" };
    writeln!(
        out,
        "{:>8}  {:>7}  {:>4}  {:>5}  {star}{}{held}",
        format_duration(info.duration_secs),
        info.sample_rate
            .map(|r| format!("{r}"))
            .unwrap_or("?".into()),
        info.bits.map(|b| format!("{b}")).unwrap_or("-".into()),
        info.channels.map(|c| format!("{c}")).unwrap_or("?".into()),
        shown(path)
    )
}

/// 1.234 → "1.23 s", 75.0 → "1:15"
fn format_duration(duration: Option<f64>) -> String {
    match duration {
        Some(s) if s < 60.0 => format!("{s:.2} s"),
        Some(s) => format!("{}:{:02}", (s / 60.0) as u64, (s % 60.0) as u64),
        None => "?".to_string(),
    }
}

/// Plays a file on the default audio output and waits until it ends.
fn play(path: &Path, json: bool) -> Result<(), Box<dyn Error>> {
    if is_mac_metadata(path) {
        return Err(format!("{}: macOS metadata, not an audio file", shown(path)).into());
    }

    // Some files open without error but produce no sample at all (Apple
    // `.m4r` ringtones). This is checked on a throwaway decoder: reading the
    // first sample on the one that plays would consume it, and would swap
    // the left and right channels of a stereo file.
    let mut probe = samplz::decoder(path)?;
    if probe.next().is_none() {
        return Err("no sound decoded (format recognised, but content unreadable)".into());
    }

    let lost = Arc::new(AtomicBool::new(false));
    let sink = samplz::output::Output::default().open(&lost)?;

    let player = rodio::Player::connect_new(sink.mixer());
    player.append(samplz::decoder(path)?);

    if !json {
        println!("▶ Playing {}", shown(path));
    }
    while !player.empty() {
        // Nothing takes the sound any more: it would never end.
        if lost.load(Ordering::Relaxed) {
            return Err("the audio output was lost".into());
        }
        thread::sleep(Duration::from_millis(5));
    }
    // `empty` is true once rodio has handed over every sample, not
    // once they have left the speakers: some are still in the sound card's
    // buffer. Closing the output right away would drop them, and a very
    // short sample (a 75 ms kick) would vanish entirely.
    thread::sleep(Duration::from_millis(300));
    if json {
        return print_json(&json!({ "played": path }));
    }
    Ok(())
}
