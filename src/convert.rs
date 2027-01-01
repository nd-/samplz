// Converting a sample to another format, next to the original, which is
// kept. The encoding is done by ffmpeg, run as a separate program: every
// format, and no sound held in samplz's memory, however long the file.

use std::error::Error;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

use serde::Deserialize;

/// What the conversion window asks for.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    /// "wav", "aiff", "flac", "mp3" or "ogg".
    pub format: String,
    /// WAV, AIFF, FLAC: 16 or 24 bits; `None` keeps the source's depth.
    pub bits: Option<u32>,
    /// MP3: constant bit rate, in kbit/s.
    pub mp3_bitrate: u32,
    /// OGG Vorbis: quality, from 0 to 10.
    pub ogg_quality: u32,
    /// Mixes every channel down to one.
    pub mono: bool,
}

/// The ffmpeg program: `SAMPLZ_FFMPEG` if set, otherwise the one bundled
/// with the app, then the first `ffmpeg` found in the `PATH`, then in the
/// usual install folders. `None` when there is none.
pub fn ffmpeg() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("SAMPLZ_FFMPEG") {
        return Some(PathBuf::from(path));
    }
    if let Some(bundled) = bundled_ffmpeg() {
        return Some(bundled);
    }
    let name = if cfg!(windows) {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .chain(INSTALL_FOLDERS.iter().map(PathBuf::from))
        .map(|folder| folder.join(name))
        .find(|path| path.is_file())
}

/// The ffmpeg bundled with the app (`packaging/build-ffmpeg.sh`), which Tauri
/// puts next to the app's own program: `Contents/MacOS` on a Mac, `/usr/bin`
/// for a `.deb` or an `.rpm`, the AppImage's `usr/bin`. Named
/// `samplz-ffmpeg`, so that a package never clashes with the system's
/// `ffmpeg`.
fn bundled_ffmpeg() -> Option<PathBuf> {
    let name = if cfg!(windows) {
        "samplz-ffmpeg.exe"
    } else {
        "samplz-ffmpeg"
    };
    let program = std::env::current_exe().ok()?;
    let path = program.parent()?.join(name);
    path.is_file().then_some(path)
}

/// Where package managers install ffmpeg, looked at after the `PATH`: an app
/// opened from the Finder or the Dock gets a minimal one
/// (`/usr/bin:/bin:/usr/sbin:/sbin`), without them, unlike one launched from
/// a terminal. Homebrew on Apple silicon, Homebrew on Intel (and manual
/// installs), MacPorts.
const INSTALL_FOLDERS: [&str; 3] = ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"];

/// The encoder each format is written with. ffmpeg always has its own (PCM,
/// FLAC); the MP3 and Vorbis ones are libraries a build may leave out:
/// Homebrew's ffmpeg has no libvorbis.
const ENCODERS: [(&str, &str); 5] = [
    ("wav", "pcm_s16le"),
    ("aiff", "pcm_s16be"),
    ("flac", "flac"),
    ("mp3", "libmp3lame"),
    ("ogg", "libvorbis"),
];

/// The formats the ffmpeg found can write, in the order of the conversion
/// window; none without ffmpeg.
pub fn formats() -> Vec<&'static str> {
    let names = encoders();
    ENCODERS
        .iter()
        .filter(|(_, encoder)| names.iter().any(|name| name == encoder))
        .map(|(format, _)| *format)
        .collect()
}

/// The audio and video encoders the ffmpeg found was built with
/// (`ffmpeg -encoders`); none without ffmpeg.
pub fn encoders() -> Vec<String> {
    let Some(ffmpeg) = ffmpeg() else {
        return Vec::new();
    };
    match Command::new(ffmpeg)
        .args(["-nostdin", "-hide_banner", "-encoders"])
        .output()
    {
        Ok(output) => encoder_names(&String::from_utf8_lossy(&output.stdout)),
        Err(_) => Vec::new(),
    }
}

/// The version of the ffmpeg found, and whether it is the app's own; `None`
/// without ffmpeg.
pub fn version() -> Option<String> {
    let program = ffmpeg()?;
    let output = Command::new(&program).arg("-version").output().ok()?;
    let printed = String::from_utf8_lossy(&output.stdout);
    // "ffmpeg version 8.0 Copyright (c) …"
    let version = printed.split_whitespace().nth(2)?;
    let origin = if Some(program) == bundled_ffmpeg() {
        "bundled"
    } else {
        "the system's"
    };
    Some(format!("{version}, {origin}"))
}

/// The encoders' names in what `ffmpeg -encoders` prints: a legend, a line
/// of dashes, then one encoder a line, its flags and its name first.
fn encoder_names(listing: &str) -> Vec<String> {
    listing
        .lines()
        .skip_while(|line| !line.trim_start().starts_with("---"))
        .skip(1)
        .filter_map(|line| line.split_whitespace().nth(1))
        .map(str::to_string)
        .collect()
}

/// Writes `source` converted after `options`, next to it, and returns the
/// new path: same name, the new extension, " mono" added when mixed down.
/// Never overwrites a file. `source_bits`: the source's bit depth when known
/// (none for MP3 or OGG), for "keep the depth".
pub fn convert(
    source: &Path,
    options: &Options,
    source_bits: Option<u32>,
) -> Result<PathBuf, Box<dyn Error>> {
    let ffmpeg = ffmpeg().ok_or("ffmpeg was not found: install it to convert samples")?;
    let (codec_args, muxer) = codec(options, source_bits)?;
    let target = target(source, options)?;

    // Written under a name the folder watcher ignores (not an audio
    // extension), then renamed: the library never sees a half-written file.
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("converted");
    // A name nothing can have put a link under beforehand (a pack's hidden
    // link named as the copy): ffmpeg would write through it, outside the
    // folder.
    let unique = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.subsec_nanos());
    let partial = target.with_file_name(format!(
        ".{file_name}.{:x}-{unique:x}.part",
        std::process::id()
    ));

    let mut command = Command::new(ffmpeg);
    command.args(["-nostdin", "-hide_banner", "-loglevel", "error", "-n"]);
    let piped = input(&mut command, source)?;
    // Sound only (no cover art), keeping the tags written in the file.
    command.args(["-vn", "-map_metadata", "0"]);
    if options.mono {
        command.args(["-ac", "1"]);
    }
    command.args(&codec_args).args(["-f", muxer]).arg(&partial);
    let output = run(command, piped)?;
    if !output.status.success() {
        let _ = fs::remove_file(&partial);
        let message = String::from_utf8_lossy(&output.stderr);
        return Err(format!("ffmpeg failed: {}", message.trim()).into());
    }
    fs::rename(&partial, &target)?;
    Ok(target)
}

/// Writes the part of `source` from `start` to `end` seconds as a WAV at
/// `target`, replacing what is there: regions of the waveform dragged out
/// of the app. `source_bits`: 24 bits for a source above 16, 16 otherwise.
pub fn cut(
    source: &Path,
    start: f64,
    end: f64,
    target: &Path,
    source_bits: Option<u32>,
) -> Result<(), Box<dyn Error>> {
    if !(start.is_finite() && end.is_finite() && start >= 0.0 && end > start) {
        return Err(format!("no sound between {start} and {end} seconds").into());
    }
    let ffmpeg = ffmpeg().ok_or("ffmpeg was not found: install it to drag regions out")?;
    let codec = match source_bits {
        Some(bits) if bits > 16 => "pcm_s24le",
        _ => "pcm_s16le",
    };
    // `-ss` and `-to` after `-i`: cut to the sample, by decoding from the
    // start, rather than at the nearest packet.
    let mut command = Command::new(ffmpeg);
    command.args(["-nostdin", "-hide_banner", "-loglevel", "error", "-y"]);
    let piped = input(&mut command, source)?;
    command
        .args(["-ss", &format!("{start:.6}"), "-to", &format!("{end:.6}")])
        .args(["-vn", "-c:a", codec, "-f", "wav"])
        .arg(target);
    let output = run(command, piped)?;
    if !output.status.success() {
        let _ = fs::remove_file(target);
        let message = String::from_utf8_lossy(&output.stderr);
        return Err(format!("ffmpeg failed: {}", message.trim()).into());
    }
    Ok(())
}

/// Before an input: it is read from the disk or from samplz, never fetched.
/// A file named as a sound can be a playlist naming addresses; the ffmpeg
/// that comes with samplz has no network, the system's may.
const LOCAL: [&str; 2] = ["-protocol_whitelist", "file,pipe"];

/// Gives ffmpeg its input: the file itself, or for a ReCycle loop its sound
/// as samplz reads it (see `rex`), returned to be written to ffmpeg's
/// standard input: ffmpeg would keep the silence between a ".rex"'s slices,
/// and does not read a ".rx2".
fn input(command: &mut Command, source: &Path) -> Result<Option<Vec<u8>>, Box<dyn Error>> {
    match crate::rex::read(source) {
        Some(rex) => {
            command.args(LOCAL).args(["-f", "wav", "-i", "pipe:0"]);
            Ok(Some(rex.sound(source)?))
        }
        None => {
            command.args(LOCAL).arg("-i").arg(source);
            Ok(None)
        }
    }
}

/// Runs ffmpeg to its end, `piped` written to its standard input.
fn run(mut command: Command, piped: Option<Vec<u8>>) -> std::io::Result<Output> {
    let Some(piped) = piped else {
        return command.output();
    };
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    // Written from another thread: ffmpeg may stop reading to say an error.
    let mut stdin = child.stdin.take().expect("stdin piped");
    let writer = std::thread::spawn(move || stdin.write_all(&piped));
    let output = child.wait_with_output()?;
    // A write cut short is ffmpeg's failure, said by its own message.
    let _ = writer.join();
    Ok(output)
}

/// Where the copy of `source` goes: same name, the new extension, " mono"
/// added when mixed down. Refused when a file is already there.
fn target(source: &Path, options: &Options) -> Result<PathBuf, Box<dyn Error>> {
    let stem = source
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or("file name with invalid characters")?;
    let mono = if options.mono { " mono" } else { "" };
    let target = source.with_file_name(format!("{stem}{mono}.{}", options.format));
    if target == source {
        return Err(format!("{} is already in that format", source.display()).into());
    }
    if target.exists() {
        return Err(format!("{} already exists", target.display()).into());
    }
    Ok(target)
}

/// ffmpeg's codec arguments and output format for `options`.
fn codec(
    options: &Options,
    source_bits: Option<u32>,
) -> Result<(Vec<String>, &'static str), Box<dyn Error>> {
    // Keeping the depth: 24 bits for anything above 16 (FLAC stops at 24),
    // 16 for a lossy source, which has none.
    let bits = options.bits.unwrap_or(match source_bits {
        Some(b) if b > 16 => 24,
        _ => 16,
    });
    if bits != 16 && bits != 24 {
        return Err(format!("{bits} bits is not offered: 16 or 24").into());
    }
    let args = |list: &[&str]| list.iter().map(|a| a.to_string()).collect::<Vec<_>>();
    Ok(match options.format.as_str() {
        "wav" => (
            args(&["-c:a", if bits == 24 { "pcm_s24le" } else { "pcm_s16le" }]),
            "wav",
        ),
        "aiff" => (
            args(&["-c:a", if bits == 24 { "pcm_s24be" } else { "pcm_s16be" }]),
            "aiff",
        ),
        "flac" => {
            // ffmpeg's FLAC encoder takes 16 or 32-bit samples; a 24-bit
            // stream is 32-bit samples of which 24 are used.
            let format = if bits == 24 { "s32" } else { "s16" };
            let mut a = args(&["-c:a", "flac", "-sample_fmt", format]);
            if bits == 24 {
                a.extend(args(&["-bits_per_raw_sample", "24"]));
            }
            (a, "flac")
        }
        "mp3" => {
            if !(32..=320).contains(&options.mp3_bitrate) {
                return Err(
                    format!("{} kbit/s is not an MP3 bit rate", options.mp3_bitrate).into(),
                );
            }
            let rate = format!("{}k", options.mp3_bitrate);
            (args(&["-c:a", "libmp3lame", "-b:a", &rate]), "mp3")
        }
        "ogg" => {
            if options.ogg_quality > 10 {
                return Err("OGG quality goes from 0 to 10".into());
            }
            let quality = options.ogg_quality.to_string();
            (args(&["-c:a", "libvorbis", "-q:a", &quality]), "ogg")
        }
        other => return Err(format!("“{other}” is not a format samplz converts to").into()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{TempDir, write_sound};

    fn options(format: &str) -> Options {
        Options {
            format: format.to_string(),
            bits: None,
            mp3_bitrate: 320,
            ogg_quality: 8,
            mono: false,
        }
    }

    /// The codec arguments as one line, and the output format.
    fn args(options: &Options, source_bits: Option<u32>) -> (String, &'static str) {
        let (args, muxer) = codec(options, source_bits).unwrap();
        (args.join(" "), muxer)
    }

    #[test]
    fn encoders_read_from_ffmpeg_s_listing() {
        let listing = "Encoders:
 V..... = Video
 A..... = Audio
 ------
 A....D aac                  AAC (Advanced Audio Coding)
 A....D libmp3lame           libmp3lame MP3 (MPEG audio layer 3) (codec mp3)
 A..X.D vorbis               Vorbis
";
        assert_eq!(encoder_names(listing), ["aac", "libmp3lame", "vorbis"]);
        assert!(encoder_names("").is_empty());
    }

    #[test]
    fn lossless_formats_at_each_depth() {
        let mut wav = options("wav");
        wav.bits = Some(24);
        assert_eq!(args(&wav, None), ("-c:a pcm_s24le".to_string(), "wav"));
        let mut aiff = options("aiff");
        aiff.bits = Some(16);
        assert_eq!(
            args(&aiff, Some(24)),
            ("-c:a pcm_s16be".to_string(), "aiff")
        );
        let mut flac = options("flac");
        flac.bits = Some(24);
        assert_eq!(
            args(&flac, None),
            (
                "-c:a flac -sample_fmt s32 -bits_per_raw_sample 24".to_string(),
                "flac"
            )
        );
        flac.bits = Some(16);
        assert_eq!(args(&flac, None).0, "-c:a flac -sample_fmt s16");
    }

    #[test]
    fn keeping_the_depth() {
        let wav = options("wav");
        assert_eq!(args(&wav, Some(16)).0, "-c:a pcm_s16le");
        assert_eq!(args(&wav, Some(24)).0, "-c:a pcm_s24le");
        // 32 bits (float) goes down to 24, the most FLAC takes.
        assert_eq!(args(&wav, Some(32)).0, "-c:a pcm_s24le");
        // A lossy source has no depth: 16.
        assert_eq!(args(&wav, None).0, "-c:a pcm_s16le");
    }

    #[test]
    fn lossy_formats() {
        let mut mp3 = options("mp3");
        mp3.mp3_bitrate = 192;
        assert_eq!(
            args(&mp3, Some(24)),
            ("-c:a libmp3lame -b:a 192k".to_string(), "mp3")
        );
        let mut ogg = options("ogg");
        ogg.ogg_quality = 0;
        assert_eq!(
            args(&ogg, None),
            ("-c:a libvorbis -q:a 0".to_string(), "ogg")
        );
    }

    #[test]
    fn settings_not_offered_are_refused() {
        let mut wav = options("wav");
        wav.bits = Some(8);
        assert!(codec(&wav, None).is_err());
        let mut mp3 = options("mp3");
        mp3.mp3_bitrate = 31;
        assert!(codec(&mp3, None).is_err());
        mp3.mp3_bitrate = 321;
        assert!(codec(&mp3, None).is_err());
        let mut ogg = options("ogg");
        ogg.ogg_quality = 11;
        assert!(codec(&ogg, None).is_err());
        assert!(codec(&options("wma"), None).is_err());
    }

    #[test]
    fn the_copy_goes_next_to_the_original() {
        let dir = TempDir::new();
        let source = dir.path().join("Kick 01.wav");
        let mut flac = options("flac");
        assert_eq!(
            target(&source, &flac).unwrap(),
            dir.path().join("Kick 01.flac")
        );
        flac.mono = true;
        assert_eq!(
            target(&source, &flac).unwrap(),
            dir.path().join("Kick 01 mono.flac")
        );
        // Mono in the same format is a new file; as is, it would be the source.
        let mut wav = options("wav");
        assert!(target(&source, &wav).is_err());
        wav.mono = true;
        assert_eq!(
            target(&source, &wav).unwrap(),
            dir.path().join("Kick 01 mono.wav")
        );
    }

    #[test]
    fn the_copy_never_overwrites_a_file() {
        let dir = TempDir::new();
        let source = dir.path().join("kick.wav");
        fs::write(dir.path().join("kick.flac"), "already there").unwrap();
        assert!(target(&source, &options("flac")).is_err());
    }

    /// Runs the real ffmpeg; skipped, saying so, where it is not installed.
    #[test]
    fn converts_with_ffmpeg() {
        if ffmpeg().is_none() {
            eprintln!("ffmpeg not found: conversion not tested");
            return;
        }
        let dir = TempDir::new();
        let source = dir.path().join("kick.wav");
        let samples: Vec<i16> = (0..8820).map(|i| ((i % 100) * 300) as i16).collect();
        write_sound(&source, 2, &samples);

        let mut flac = options("flac");
        flac.mono = true;
        let converted = convert(&source, &flac, Some(16)).unwrap();
        assert_eq!(converted, dir.path().join("kick mono.flac"));
        let info = crate::read_info(&converted).unwrap();
        assert_eq!((info.channels, info.bits), (Some(1), Some(16)));
        assert!(source.is_file());
        // No `.part` left behind.
        let files = fs::read_dir(dir.path()).unwrap().count();
        assert_eq!(files, 2);
    }

    /// Runs the real ffmpeg; skipped, saying so, where it is not installed.
    #[cfg(unix)]
    #[test]
    fn converting_writes_through_no_link() {
        if ffmpeg().is_none() {
            eprintln!("ffmpeg not found: conversion not tested");
            return;
        }
        let dir = TempDir::new();
        let source = dir.path().join("pack/kick.wav");
        let samples: Vec<i16> = (0..8820).map(|i| ((i % 100) * 300) as i16).collect();
        write_sound(&source, 1, &samples);
        // A link a pack came with, named as the copy used to be written.
        let absent = dir.path().join("absent");
        std::os::unix::fs::symlink(&absent, dir.path().join("pack/.kick.flac.part")).unwrap();

        let converted = convert(&source, &options("flac"), Some(16)).unwrap();
        assert!(converted.is_file() && !converted.is_symlink());
        assert!(!absent.exists());
    }

    /// Runs the real ffmpeg; skipped, saying so, where it is not installed.
    #[test]
    fn cuts_a_part_of_the_sound_with_ffmpeg() {
        if ffmpeg().is_none() {
            eprintln!("ffmpeg not found: cutting not tested");
            return;
        }
        let dir = TempDir::new();
        let source = dir.path().join("loop.wav");
        // Two seconds, mono, 44.1 kHz.
        let samples: Vec<i16> = (0..88_200).map(|i| ((i % 100) * 300) as i16).collect();
        write_sound(&source, 1, &samples);
        let target = dir.path().join("part.wav");

        cut(&source, 0.5, 1.25, &target, Some(16)).unwrap();
        let info = crate::read_info(&target).unwrap();
        assert_eq!(
            (info.channels, info.bits, info.sample_rate),
            (Some(1), Some(16), Some(44_100))
        );
        let seconds = info.duration_secs.unwrap();
        assert!((seconds - 0.75).abs() < 0.001, "{seconds} s");
        // Again, over the file already there; the original untouched.
        cut(&source, 0.0, 0.1, &target, Some(24)).unwrap();
        assert_eq!(crate::read_info(&target).unwrap().bits, Some(24));
        assert_eq!(crate::read_info(&source).unwrap().duration_secs, Some(2.0));

        for (start, end) in [
            (1.0, 1.0),
            (1.0, 0.5),
            (-1.0, 1.0),
            (0.0, f64::NAN),
            (0.0, f64::INFINITY),
        ] {
            assert!(
                cut(&source, start, end, &target, None).is_err(),
                "{start} to {end}"
            );
        }
    }
}
