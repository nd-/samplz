//! Settings › About › Debug information: what helps to understand a problem,
//! as text to paste in a bug report. Nothing that names the user or what is
//! theirs: no path, no name of a file, folder, collection or audio device
//! ("Ann's AirPods"), only counts.

use std::collections::BTreeMap;
use std::error::Error;
#[cfg(not(target_os = "linux"))]
use std::process::Command;

use samplz::output::{self, Driver};
use samplz::{convert, db};

/// `audio`: what the audio thread says of its output.
pub fn report(audio: &str) -> String {
    let unknown = || "unknown".to_string();
    let lines = [
        format!("samplz {} ({})", env!("CARGO_PKG_VERSION"), package()),
        format!(
            "System: {}, {}",
            system().unwrap_or_else(unknown),
            std::env::consts::ARCH
        ),
        #[cfg(target_os = "linux")]
        format!("Desktop: {}", desktop()),
        format!(
            "Web view: {}",
            tauri::webview_version().unwrap_or_else(|_| unknown())
        ),
        format!(
            "ffmpeg: {}",
            convert::version().unwrap_or_else(|| "none".to_string())
        ),
        format!("Audio: {audio}"),
        format!("Audio devices: {}", devices()),
        library().unwrap_or_else(|_| "Library: the database could not be read".to_string()),
    ];
    lines.join("\n")
}

fn package() -> String {
    if cfg!(debug_assertions) {
        return "development build".to_string();
    }
    tauri::utils::platform::bundle_type()
        .map_or("no package".to_string(), |package| package.to_string())
}

#[cfg(target_os = "linux")]
fn system() -> Option<String> {
    let release = std::fs::read_to_string("/etc/os-release").ok()?;
    let name = release
        .lines()
        .find_map(|line| line.strip_prefix("PRETTY_NAME="))?;
    let kernel = std::fs::read_to_string("/proc/sys/kernel/osrelease").unwrap_or_default();
    Some(format!(
        "{}, Linux {}",
        name.trim_matches(['"', '\'']),
        kernel.trim()
    ))
}

#[cfg(target_os = "macos")]
fn system() -> Option<String> {
    Some(format!(
        "macOS {}",
        printed(Command::new("sw_vers").arg("-productVersion"))?
    ))
}

#[cfg(target_os = "windows")]
fn system() -> Option<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    printed(
        Command::new("cmd")
            .args(["/c", "ver"])
            .creation_flags(CREATE_NO_WINDOW),
    )
}

#[cfg(not(target_os = "linux"))]
fn printed(command: &mut Command) -> Option<String> {
    let output = command.output().ok()?;
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (!text.is_empty()).then_some(text)
}

/// What decides how the window is drawn and how a drag goes out of it.
#[cfg(target_os = "linux")]
fn desktop() -> String {
    let set = |name| std::env::var(name).unwrap_or_else(|_| "not set".to_string());
    let nvidia = if std::path::Path::new("/proc/driver/nvidia/version").exists() {
        ", NVIDIA driver"
    } else {
        ""
    };
    format!(
        "{}, session {}, GDK_BACKEND {}{nvidia}",
        set("XDG_CURRENT_DESKTOP"),
        set("XDG_SESSION_TYPE"),
        set("GDK_BACKEND")
    )
}

fn devices() -> String {
    let count = |driver: Driver| match driver.devices() {
        Ok(devices) => devices.len().to_string(),
        Err(_) => "not reached".to_string(),
    };
    let drivers = output::drivers();
    if drivers.is_empty() {
        return count(Driver::default());
    }
    let counts: Vec<String> = drivers
        .iter()
        .filter(|driver| Driver::from_id(&driver.id).lists_devices())
        .map(|driver| format!("{} {}", driver.name, count(Driver::from_id(&driver.id))))
        .collect();
    counts.join(", ")
}

fn library() -> Result<String, Box<dyn Error>> {
    let db = db::open()?;
    let files = db::all_files_measured(&db)?;
    let mut formats: BTreeMap<String, usize> = BTreeMap::new();
    for (_, path, _) in &files {
        let extension = path.extension().unwrap_or_default().to_string_lossy();
        *formats.entry(extension.to_lowercase()).or_default() += 1;
    }
    let formats: Vec<String> = formats
        .iter()
        .map(|(format, count)| format!("{format} {count}"))
        .collect();
    let not_measured = files.iter().filter(|(_, _, stamp)| stamp.is_none()).count();
    let folders = db::folders(&db)?;
    let missing = folders.iter().filter(|folder| !folder.is_dir()).count();
    let schema: i64 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    let size = std::fs::metadata(db::db_path()?)?.len() as f64 / 1e6;
    Ok(format!(
        "Library: {} samples ({}), {not_measured} not measured\n\
         Folders: {}, {} switched off, {missing} not found\n\
         Collections: {}\n\
         Database: schema {schema}, {size:.1} MB",
        files.len(),
        formats.join(", "),
        folders.len(),
        db::disabled_folders(&db)?.len(),
        db::collections(&db)?.len(),
    ))
}
