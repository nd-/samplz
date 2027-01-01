[![Tests](https://github.com/nd-/samplz/actions/workflows/tests.yml/badge.svg)](https://github.com/nd-/samplz/actions/workflows/tests.yml)

# <img src="src-tauri/icons/icon-samplz.svg" alt="" width="40" align="center"> samplz

Audio sample manager for Linux and macOS (and Windows, not tried on a real machine yet).  
Scan sample folders, gather them in collections, find them again and listen to them.

[![Watch the video: samplz in 1 min 44 s. The samplz window, a play button over it: the collections and folders on the left, the list of samples with their waveforms, a drum loop playing between two attacks](docs/video.png)](https://samplz.app/video.mp4)

[Watch the video](https://samplz.app/video.mp4) (1 min 44 s, with sound).

## What it does

samplz is for musicians whose sample packs pile up on their disks: it finds a sound again, lets you hear it at once, and drags it into your DAW.

- **Your folders, as they are.** Point samplz at your sample folders: it indexes them and follows them live. Your files never move unless you ask, so your DAW projects keep finding them, and an unplugged disk loses nothing.
- **Worked out from your samples.** Tempo and key from the file names and the WAV files' ACID chunk, loop or one-shot, the kind of sound (Drums › Kick, Bass, Keys…), the length in bars, the loudness and how dense or sparse the sound is.
- **Found in one search box.** Words in the names or the collections, `#collection`, and filters such as `bpm:118-124`, `key:Am`, `loop:yes`, `type:kick` or `ext:wav`; the left column filters by type and by format too. The same sound kept under several names shows under Duplicates.
- **Heard right away.** The arrow keys browse and play, with the pitch and the tempo changed one without the other, to hear a loop in your track's key and tempo, through the speakers, the headphones or the audio interface you choose.
- **One sound leads to another.** Press S on a sample: the list shows the samples that sound most like it, compared on their timbre, S on one of them starts again from it, and Shift+S adds it to look for the sounds like several at once; the Compare by bar above the list sets how much the timbre, the brightness, the attack and the length count.
- **Sorted your way.** Collections gathered by hand, one inside another as folders, favorites and colours.
- **Used with your DAW.** Drag samples into it, rename, move, convert (WAV, AIFF, FLAC, MP3, OGG) or trash their files from samplz, and export a collection's, a folder's or a selection's samples to a folder.

Part of a loop, chosen on its waveform and played alone:

![The playback bar: a region of a bass loop chosen on its waveform and playing](docs/screenshot-regions.png)

Similar, the samples that sound most like a kick, the nearest first:

![The list ranked by likeness to a kick, the Compare by bar above it](docs/images/similar.png)

A graphical interface, and a command line (`samplz`) for scripts. Every feature is described in [the user guide](https://samplz.app/guide.html) ([docs/FEATURES.md](docs/FEATURES.md) here), and every change is listed in [CHANGELOG.md](CHANGELOG.md).

## Installation

### Ready-made packages

Each version's packages are attached to its page of [GitHub Releases](https://github.com/nd-/samplz/releases), ffmpeg included (conversion needs nothing else):

- **Mac**: `samplz_<version>_universal.dmg`, for Apple silicon and Intel, macOS 11 or later. Open it and drag samplz into Applications. It is signed with an Apple Developer ID and notarised by Apple: macOS opens it without a warning.
- **Linux**, x86_64, from Ubuntu 22.04, Debian 12 or Fedora 36 on (glibc 2.35 or later): the `.deb` (Debian, Ubuntu) or the `.rpm` (Fedora), installed with the system's package manager, `sudo apt install ./samplz_*.deb` or `sudo dnf install ./samplz-*.rpm`, once Fedora knows samplz's key (`sudo rpm --import https://samplz.app/samplz.asc`); they use the system's own WebKitGTK. Elsewhere the AppImage, which carries its own: a browser saves it without the right to run, so `chmod +x samplz_*.AppImage`, then run it.
- **Windows**: `samplz_<version>_x64-setup.exe`, experimental: not signed yet (Windows warns before its first run) and never tried on a real machine.

Once installed, samplz tells you when a new version is out and installs it for you (Settings › Options switches the check off).

### From the code

samplz can also be built from its code: the command line, which has no package, is only had this way.

#### Getting the code

```sh
git clone https://github.com/nd-/samplz.git
cd samplz
```

#### Install on Linux

```sh
# 1. git, build tools and the audio outputs' headers (ALSA, JACK)
# Debian / Ubuntu:
sudo apt install git build-essential pkg-config libasound2-dev libjack-jackd2-dev
# Fedora:
sudo dnf install git gcc pkg-config alsa-lib-devel pipewire-jack-audio-connection-kit-devel

# 2. Rust (installs rustup, cargo and rustc in ~/.cargo)
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh

# 3. For the graphical interface only, not the command line: its web view (WebKitGTK)
# Debian / Ubuntu:
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev
# Fedora (gcc-c++ for the pitch and tempo engine, in C++):
sudo dnf install gcc-c++ webkit2gtk4.1-devel gtk3-devel libsoup3-devel javascriptcoregtk4.1-devel

# 4. Optional, to convert samples: ffmpeg
# Debian / Ubuntu:
sudo apt install ffmpeg
# Fedora (or ffmpeg, from RPM Fusion):
sudo dnf install ffmpeg-free
```

Close and reopen the terminal, then check the installation with `cargo --version`.

#### Install on Mac

```sh
# 1. Apple's build tools (clang, git…)
xcode-select --install

# 2. Rust (installs rustup, cargo and rustc in ~/.cargo)
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh

# 3. Optional, to convert samples: ffmpeg, with Homebrew
brew install ffmpeg
```

Close and reopen the terminal. Nothing else to install: sound goes through CoreAudio and the interface through WKWebView, both built into macOS.

## Running

### The app

From the project folder:

```sh
cargo run -p samplz-app
```

The first build takes a few minutes, as every dependency is compiled once; the next ones a few seconds. At the first launch, add your sample folders with **Folders…** › **Add a folder**, or drop them on the window (samplz also offers the folders of Splice, Ableton Live, FL Studio, Logic Pro, Native Instruments, Akai MPC and other sample apps it finds, each with its box; **Folders…** › **Detect sample folders** offers them again). Then the arrow keys browse and play, a double-click on a cell sets a sample's tempo, key, loop or type, and **Settings…** lists every keyboard shortcut.

For an optimised build, faster on a big library: `cargo build --release -p samplz-app`, then `./target/release/samplz-app`.

### The command line

From the project folder:

```sh
cargo run -- scan ~/Samples                         # adds the folder's samples to the database
cargo run -- list                                   # shows the samples in the database
cargo run -- add ~/Samples/kick.wav drums/kicks 808 # puts a sample in collections, made when missing
cargo run -- remove ~/Samples/kick.wav 808          # takes it out of one
cargo run -- collections                            # lists the collections, indented
cargo run -- search '#drums' hard bpm:120           # in drums (or inside it), "hard" in the path or a collection, at 120 BPM
cargo run -- watch                                  # updates the database live when scanned folders change
cargo run -- play ~/Samples/kick.wav                # plays a file
cargo run -- wave ~/Samples/kick.wav                # draws its waveform in the terminal
cargo run -- waveforms                              # computes the missing waveforms
cargo run -- similar ~/Samples/kick.wav             # the samples that sound most like it
cargo run -- help                                   # every command
```

The `--` separates cargo's options from the program's. For an optimised build: `cargo build --release`, then `./target/release/samplz scan ~/Samples`.

### The library

The app and the command line share their database, created on first launch, in `~/.local/share/samplz/samplz.db` on Linux and `~/Library/Application Support/samplz/samplz.db` on Mac. To experiment on a separate database: `SAMPLZ_DB=/tmp/test.db cargo run -- scan ~/Samples`.

## Support samplz

samplz is free and will stay so. If it is of use to you, you can support its making on [Ko-fi](https://ko-fi.com/nicod_), also reached from the app: the Support button at the right of the header, or Settings › About.

## Contributing

How to run the tests, what they cover, and the rules of the project, accessibility among them (WCAG 2.2 level AA, the whole interface with the keyboard): [CONTRIBUTING.md](CONTRIBUTING.md).

## Supported formats

WAV, AIFF (`.aif`, `.aiff`), FLAC, MP3, OGG, M4A, CAF (Apple Loops) holding PCM, ALAC or AAC audio, and ReCycle's loops (`.rex`, `.rx2`), with their slices.

## Credits

samplz stands on the work of others:

- [Tauri](https://github.com/tauri-apps/tauri) for the window around the interface, with its [dialog, window-state, updater and process plugins](https://github.com/tauri-apps/plugins-workspace), and CrabNebula's [drag](https://github.com/crabnebula-dev/drag-rs) to drag samples into a DAW.
- [Symphonia](https://github.com/pdeljanov/Symphonia) reads and decodes the audio files, [rodio](https://github.com/RustAudio/rodio) plays them, through [cpal](https://github.com/RustAudio/cpal).
- [Signalsmith Stretch](https://github.com/Signalsmith-Audio/signalsmith-stretch) changes the tempo and the pitch one without the other, through the [ssstretch](https://github.com/bmisiak/ssstretch) binding.
- [ebur128](https://github.com/sdroege/ebur128) measures the loudness (EBU R128).
- [bpm-key](https://github.com/RootInit/bpm-key) finds the tempo of a piece of music.
- [RustFFT](https://github.com/ejmahler/RustFFT), through [realfft](https://github.com/HEnquist/realfft), computes the spectra that sound alike samples are compared on.
- [SQLite](https://sqlite.org), through [rusqlite](https://github.com/rusqlite/rusqlite), keeps the library.
- [notify](https://github.com/notify-rs/notify) follows the folders, [walkdir](https://github.com/BurntSushi/walkdir) walks them, [trash](https://github.com/ArturKovacs/trash) sends files to the system's trash, and [clap](https://github.com/clap-rs/clap) reads the command line.
- [FFmpeg](https://ffmpeg.org), run as a separate program, converts samples and cuts the regions dragged out; the packages bundle one built for samplz, audio only, under the LGPL, with [LAME](https://lame.sourceforge.io) for MP3 and [libvorbis and libogg](https://xiph.org) for OGG (`packaging/build-ffmpeg.sh`; their licences in the package's `licenses` folder).
- [Geist and Geist Mono](https://github.com/vercel/geist-font), the interface's fonts, under the [SIL Open Font License](ui/fonts/OFL-Geist.txt).
- [Playwright](https://playwright.dev) drives the interface's tests, [axe-core](https://github.com/dequelabs/axe-core) audits its accessibility in them, and [tauri-driver](https://github.com/tauri-apps/tauri) drives the real app's.

## License

Copyright (c) 2026 The samplz contributors.

samplz is free software: you can redistribute it and/or modify it under the terms of [the GNU General Public License](LICENSE) as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. It is distributed in the hope that it will be useful, but without any warranty; without even the implied warranty of merchantability or fitness for a particular purpose.
