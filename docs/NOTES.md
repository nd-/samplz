# samplz: notes for contributors

The current state, rules and decisions. Measurements, alternatives tried and dropped, dated
requests and old bugs are in `docs/HISTORY.md`: add there what no longer describes the code,
rather than here.

## The project

Desktop audio sample manager for **Linux and macOS** (and Windows, experimental): listen to,
gather and organise samples (for musicians, alongside a DAW). Windows is built and tested by the
continuous integration, its installer made by the release workflow, but never run on a real
machine yet (see "Known limitations").

## How we work

### Workflow

- Move forward in **small steps that compile and run**: each step must be testable with
  `cargo run`.
- **Everything in the repository is in English**: identifiers, comments, user-facing messages,
  command names, documentation and commit messages.
- Keep the code simple and readable rather than advanced-idiomatic. No premature abstraction.
- When a compiler error is pasted, explain it before fixing it.
- Before handing back: `cargo build`, `cargo clippy` and `cargo fmt` without warnings.
- Starting the app from scratch: `packaging/reset-app.sh`.
  - It lists samplz's own data on this machine (the database or `SAMPLZ_DB`, the window state,
    the web view's storage, the caches, for both `app.samplz.desktop` and `samplz-app`).
  - `--apply` moves it to the trash (`~/.Trash` on Mac, `gio trash` on Linux), never deleting;
    it refuses while samplz runs.
  - Its Linux paths are deduced, not tried yet.

### Tests

- Tests: all of them with `./tests/run.sh` (Rust, then the interface, then the real app where
  it can run; installs the interface's test tools on a fresh clone). Each suite alone:
  - Rust, `cargo test --workspace`:
    - the unit tests;
    - `tests/cli.rs`, which runs the `samplz` binary on generated WAV files and a throwaway
      `SAMPLZ_DB`;
    - `tests/credits.rs`, which keeps the README's Credits in step with the dependencies (both
      `Cargo.toml`, `tests/ui/package.json`): a dependency added goes into the Credits and the
      test's `CREDITED` table, or into its `UNCREDITED` list for a small helper.
  - Interface, `cd tests/ui && npm install && npx playwright test`:
    - In Chromium, the page opened from `ui/index.html` with the Tauri API faked by
      `tests/ui/fake-tauri.js` (a library of 50 samples; `window.__calls` records the
      commands).
    - A test reloading the page goes through `reload` of `helpers.js`, which writes the page's
      `localStorage` again before the reloaded page's scripts run (`addInitScript`): Chromium
      sometimes loses those writes across a reload.
    - A test that moves time installs Playwright's clock and pauses it (`pauseAt`).
    - The page believes it runs on Linux whatever the machine (`navigator.platform`, set by
      `helpers.js`; `mac.spec.js` sets the Mac), and shortcuts are pressed with
      `ControlOrMeta`: on a Mac, Ctrl+click is a right-click.
    - Node is for these tests only: the interface itself has no build tool.
  - The real app, `node --test tests/app/app.test.mjs` (no dependency: WebDriver over `fetch`):
    - Through `tauri-driver` and WebKitGTK's `WebKitWebDriver` (the `webkitgtk6.0` package's
      drives the app's `webkit2gtk4.1` too), Linux only, with a display (`run.sh` runs it under
      `xvfb-run -a` when installed; skips it without either).
    - Each test starts an app of its own (`tests/app/webdriver.mjs`): a throwaway library and
      `SAMPLZ_DB`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `XDG_CACHE_HOME` in a temporary
      folder, so that the user's own are never touched; the volume set to zero before playing.
    - Four apps at once (`SAMPLZ_APP_TESTS` to change it), each with its own tauri-driver and
      WebKitWebDriver on ports the system gives: the suite takes about 23 s instead of 56 s
      one by one. Not alongside the interface's tests, which keep the processor busy: the
      apps then hang ("page crash or hang").
    - The folder is removed until it stays gone: the app, closing, writes its web storage
      again.
    - An app that does not start fails its test with what the drivers and the app said.
    - For what Chromium cannot show: the page's way to Rust and back, the audio thread, the
      folder watcher, files renamed and converted, the background pass, WebKitGTK's layout and
      canvas colours, what is remembered at the next launch (`restart()`).
    - Out of WebDriver's reach: native drag and drop, the system's dialogs, and the window size
      `tauri-plugin-window-state` keeps. Playwright's own WebKit does not run on Fedora.
- Before each commit: `.githooks/pre-commit` (the same `core.hooksPath`) pipes the staged diff
  into betterleaks (`git diff --cached … | betterleaks stdin --git-diff --redact`, v2 having
  no `--staged`), and refuses the commit on a finding, or when betterleaks is not installed
  (`brew install betterleaks`; the hook adds Homebrew's folders to the short `PATH` of a commit
  from an IDE).
  - False positives: `betterleaks:allow` on the line, or the SHA-256 of the text in
    `.betterleaksignore` (`betterleaks fingerprint`; never the text itself), which betterleaks
    reads only when given (`--ignore-file`). It holds "YCE_120_Gm_Horns" (`src/analysis.rs`),
    taken for a generic API key.
  - The continuous integration's `secrets` job (`tests.yml`) scans the whole history the same
    way (`betterleaks git .`, a few tenths of a second), since a hook can be skipped: its Linux
    binary pinned by version and SHA-256 (`BETTERLEAKS_VERSION`, `BETTERLEAKS_SHA256`, from the
    release's `checksums.txt`), raised by hand, Dependabot not following it.
- Before each push: `.githooks/pre-push` runs `./tests/run.sh`, once
  `git config core.hooksPath .githooks` is set in the clone. It refuses a push while tracked
  files have changes not committed, the tests running on the working tree. Before the tests, when
  `docs/FEATURES.md` or `docs/images` were committed after `docs/FEATURES.pdf` or
  `site/guide.html`, it asks whether to push without making them again; without a terminal to ask in (an IDE, an agent), it
  cancels the push, unless `SAMPLZ_PUSH_OLD_PDF=1` is set.
- Continuous integration: `.github/workflows/tests.yml` runs `./tests/run.sh` at each push to
  `main` and each pull request.
  - On Ubuntu 24.04: every suite; the real app's under `xvfb-run`, `webkit2gtk-driver` for
    `WebKitWebDriver`, a PulseAudio null sink as the audio output, without which no sound
    could play and the playback tests would fail.
  - On the latest macOS: Rust and interface.
  - On the latest Windows: Clippy, then Rust and interface; ffmpeg from Chocolatey for the
    conversion's tests. First run green on 14 December 2026, after the Rust tests were made to
    write their paths the Windows way (`test_support::native`, `below`).
  - Its badge stands above the README's title.

### Documentation

- Documentation:
  - `README.md` for users (what samplz does, installing, running, credits, licence),
    `CONTRIBUTING.md` for contributors (proposing a change, code rules, commit messages, the
    tests); keep both in step with a change they describe.
  - `docs/FEATURES.md`: every feature in detail, for users, the source for the website and the
    user documentation; a feature added or changed goes there too, with what is unfinished or
    untried said. Three parts (`##`: Welcome, Quick start, Using samplz), their chapters
    (`###`) and the chapters' sections (`####`); "see *Regions*" names a section by its exact
    title, which the site's page turns into a link.
  - `docs/FEATURES.pdf`: that file printed, made by hand, not at each change.
    - pandoc (`-f gfm`) to HTML, set in Geist and laid out as a booklet, printed to A4 by the
      interface tests' Chromium (`page.pdf`): a dark cover with the logo of
      `src-tauri/icons/icon-samplz.svg` and the version, the contents with their page numbers,
      then the chapters, each opening a page under a dark band that reaches the paper's edges.
      The chapters are Welcome, Quick start and each chapter of "Using samplz", numbered
      from Quick start on; a running title names the chapter on its other pages.
    - Chromium draws nothing of the text in a page's margins, has no running titles and
      cannot say the page a heading falls on. So the pages have no margin but the bottom
      one; each chapter is a table, whose cells' sides are the side margins and whose head,
      repeated on every page, is the top one and holds the running title; and the guide is
      printed twice, the first time with a numbered mark at each heading, which `pdftotext`
      (poppler) finds page by page to fill the contents of the second.
    - Its captures, in `docs/images/`, are taken in that Chromium on the fake library, dressed
      with collections and colours: the whole window with numbered badges, explained one
      by one in "The window, part by part", and parts of it.
    - Made by `node scripts/features-shots.mjs` (the captures) then
      `node scripts/features-pdf.mjs` (the PDF, which needs pandoc and poppler). After a change of the
      interface, make both again and check the list's numbers against the badges.
  - `site/guide.html`: that file as a page of the site, made by hand too, after the PDF
    (whose size it says): `node scripts/features-site.mjs` (pandoc, and ImageMagick for the
    WebP copies of the captures, `site/images/guide/`).
    - One page rather than one per chapter, so that the browser's own search covers the
      whole guide. Its menu, made of the headings, stays beside the text (above it, down to
      the chapters, on a narrow screen); `guide.js` marks where the reader is.
    - The version it shows is `tauri.conf.json`'s, as the PDF's: both are made again at each
      release.
  - `CHANGELOG.md` (Keep a Changelog): what users can see change, under `## [Unreleased]` until
    a release; committed in the same commit as the change it describes. No version number is
    raised without asking.
  - The README opens on `docs/video.png`, a frame of the site's video with a play button drawn
    over it, which leads to `https://samplz.app/video.mp4` (GitHub plays no video by its address).
  - The README's screenshot, `docs/screenshot-regions.png`: the real
    app driven through `tauri-driver` (as `tests/app`), on a demo library of synthesised samples
    named as packs name them (one-shots under a "One Shots" folder, kept in `demo/Samples`, out
    of the repository), isolated in `/tmp`: `scripts/screenshot.mjs`, whose head gives the
    command. Not in `docs/images`, whose changes ask for the PDF to be made again; the README's
    third capture, Similar, is the guide's.
- Licence: GPL-3.0-or-later (`LICENSE`, the FSF's text unchanged; "The samplz contributors" in
  the README; `license` in both `Cargo.toml`), contributions under the same terms, so that no
  one can make a closed version of it.

### Accessibility

- **Accessibility is a constraint of the project, not an extra**: the interface aims at WCAG
  2.2 level AA, must be wholly usable with the keyboard, and uses ARIA wherever HTML alone does
  not say what an element is or does. It is part of every interface change, in the same change:
  - Keyboard: every control is reached and used with the keys, its focus is shown
    (`:focus-visible`, see Focus), and nothing traps the focus: Esc closes what was opened. A
    gesture of the pointer (a drag, a right-click, a double-click) has a way with the keys too.
  - Native elements first (`<button>`, `<input>`, `<dialog>` through `openDialog`). A composite
    one follows its WAI-ARIA pattern, roles, states and keys together: the collections under the
    search box a combobox and its listbox, the folders a tree, the settings' tabs a tablist.
  - Names:
    - an element whose content is no name (an arrow, a ×, a glyph) gets an `aria-label`;
    - a name says what a count or a state shows ("dry, 2 samples", "lib, switched off");
    - a name is worded as the text shown (WCAG 2.5.3), what a count counts said to screen
      readers only (`forReaders`, `.for-readers`).
  - Seeing: a state is never told by colour alone (an outline, a mark, a word with it), text
    keeps 4.5:1 against its background and what is not text 3:1 (see Themes), and a pointer
    target is 24 px at least.
  - Tests:
    - A new element is tested by its role and its name (`getByRole`) and by its keys, as
      `collection-box.spec.js` and `tree.spec.js` do.
    - `tests/ui/accessibility.spec.js` checks the whole page with Playwright: every control
      shown has a name, every window has a name, takes the focus, keeps it and gives it back,
      Tab goes round the page's controls showing the focus, pointer targets are 24 px or spaced
      enough, text keeps 4.5:1 on both themes (colours read as painted).
    - Then axe-core (`@axe-core/playwright`, WCAG A and AA of 2.0, 2.1 and 2.2) on the page and
      each window, menu and tab, on both themes, which must find nothing.
    - A new window or state of the page goes into both.
  - In place:
    - headers reached with Tab, Enter or Space sorting (`aria-sort`), Shift+← → resizing;
    - Shift+F10 or the Menu key opening the right-click menu for what the keyboard is on, else
      the current row (`menuFromKeys`: the menu takes the focus, ↑ ↓ go through it, Esc gives
      the focus back);
    - F2 edits the current row's tempo, Shift+F2 its key; F4 opens the type picker for it,
      which gives the focus back when opened from the keyboard, Shift+F4 switches its loop;
    - the edges of the left column, the inspector and the playback bar resized with the arrows,
      each a focusable `separator` (`handleKeys`, `sayHandle` in `list.js`);
    - the waveform zoomed with + and -, moved along with Shift+← →, whole again with 0;
    - the waveform an image named by what it shows (`nameWaveform`): the sample, its length, its
      regions, those chosen, the part shown;
    - the background pass announced when it begins and ends (`#measure-news`);
    - a tempo or a key refused is `aria-invalid`; the buttons folding the columns say
      `aria-expanded`;
    - the left column's lines pressed with Enter or Space (`asButton` in
      `base.js`: `role="button"`, a tab stop, their `<ul>` a `group`);
    - Enter and Space press a button reached with Tab (`keepsItsKey`);
    - the status line a `role="status"`;
    - a row says "Selected" or "Current, selected" (`paintSelection`, a `.for-readers` text in
      its first cell: `aria-selected` is not allowed on a table's row);
    - single-key shortcuts (S, L, F, R, /, + and -, 0) can be switched off in Settings › Options
      (`letterShortcuts`, WCAG 2.1.4);
    - text boxes outlined at 3:1;
    - a switch on in bold too (the switches have no outline: their icon and word stand for it).
  - Still not met: 200 % in a small window and reflow at 320 px. The type picker's entries
    reached with the arrows are not told to screen readers. Nothing was ever heard through a
    screen reader.

### Platforms

- Think Mac, Linux **and** Windows for every choice (paths, audio, drag and drop, packaging).
  Code for one system goes under `#[cfg(target_os = "…")]` for each of the three:
  `not(target_os = "macos")` is not Linux, it is Windows too.

## Current stack

### Rust and its crates

- Rust edition 2024, a Cargo workspace: the `samplz` library and command line (root), and the
  `samplz-app` interface (Tauri 2, `src-tauri/`, see "The interface (step 7)").
- `symphonia` 0.5 (feature `all`): file info and decoding. **Keep 0.5**, the version `rodio`
  uses; 0.6 would compile two versions.
- `rodio` 0.23 (feature `symphonia-all`): audio playback. API:
  `DeviceSinkBuilder::from_device(device)` (`src/output.rs`), `Player::connect_new(mixer)`,
  `Decoder::builder()` (through `samplz::decoder`).
- `walkdir`: recursive folder walking.
- `rusqlite` 0.44 (feature `bundled`: SQLite compiled with the project). No `usize` in queries:
  use `u32` or `i64`.
- `dirs`: the system's standard data folder.
- `dunce`: use `dunce::canonicalize`, never `Path::canonicalize` (on Windows it avoids
  `\\?\C:\…` paths, different from the ones `notify` reports). Never hard-code `/` as a
  separator (`std::path::MAIN_SEPARATOR`).
- `notify-debouncer-full` 0.8 (re-exports `notify` 9): folder watching. Groups the events of a
  single file for 1 s, and matches both ends of a rename (`RenameMode::Both`), on the Mac by
  file id, FSEvents sending them apart.
  - FSEvents reports what was made less than about 30 s ago as created again when it is renamed,
    and the debouncer then drops the old path: the sample came back as a new one, without its
    collections. Renamed twice at once, a file or folder has already left its second name when
    that one is reported, and lost them too; so did one whose old name is taken at once by
    another. `watch::FileIds` remembers by file id the paths that are left and where they are
    seen again, and `restore_renames` puts the rename back before the first event about either
    path.
  - Left: names passed on within a second (`b` to `c`, then `a` to `b`), or exchanged, may give a
    sample the collections of the other, or lose them.
- `clap` 4 (feature `derive`): subcommands are the `enum Command` in `main.rs`; the `///`
  comments become `samplz help`.
- `trash` 5: "Move file(s) to the trash" (freedesktop trash on Linux, the Finder's on Mac, the
  Recycle Bin on Windows).
- `ebur128` 0.1: a sample's loudness (LUFS, peak), measured with its waveform.
- `realfft` 3.5 (over RustFFT): the spectra of a sample's timbre (`src/timbre.rs`).
- `bpm-key` 0.1 (MIT or Apache-2.0, without its `decode` feature, so that it adds no crate):
  the tempo of a sound over 64 s, through its `advanced` module (`pulse::block_tempo`); a
  version of it that changes its results means a new `MEASURED` (it says so with its
  `ALGORITHM_VERSION`).
- rusqlite's `functions` feature: `unicode_lower`, the search's case folding (see
  `samplz search`).
- Interface (`src-tauri/Cargo.toml`):
  - `tauri` 2;
  - `tauri-plugin-drag` (native drag into a DAW, patched in `vendor/drag`);
  - `tauri-plugin-dialog` (folder chooser, questions);
  - `tauri-plugin-window-state` (window size and position kept);
  - `tauri-plugin-updater` and `tauri-plugin-process` (updates, see Roadmap 12);
  - `ssstretch` (Signalsmith Stretch, MIT, C++ compiled through `cxx`: tempo and pitch changed
    one without the other). Not `signalsmith-stretch`: its bindgen needs the `clang` program
    installed.
- **ffmpeg**, an external program rather than a crate: conversion and regions cut
  (`src/convert.rs`).
  - Found through `SAMPLZ_FFMPEG`, then the one bundled with the app (`samplz-ffmpeg` next to
    the app's program, `bundled_ffmpeg`), the `PATH`, then the Homebrew and MacPorts folders.
  - The bundled one is built by `packaging/build-ffmpeg.sh` (see step 11).
- Debug builds compile the **dependencies with optimisations** (`[profile.dev.package."*"]` in
  the root `Cargo.toml`): unoptimised, symphonia decodes far too slowly. Costs a few minutes
  once after a `cargo clean` or a dependency update.

### Building

Linux system dependencies: `build-essential pkg-config libasound2-dev libjack-jackd2-dev`
(ALSA, JACK).

On the Mac, the project is opened from the Linux machine's SMB share (under `/Volumes/`), which
lacks the file locking Cargo needs: the Mac's `~/.cargo/config.toml` sends the build to its own
disk (`build.target-dir`, an absolute path such as `/Users/<you>/cargo-target`), which also
keeps macOS and Linux binaries apart. Not in the project's `.cargo/config.toml`: the path does
not exist on Linux.

The iPad prototype (`ipad/`, see its `README.md`) is outside the workspace, with a `Cargo.lock`
of its own: SwiftUI calls the library through a few C functions. Two things did not compile for
iOS: `trash`, replaced there by `ipad/trash-stub`, which deletes nothing, and the lookup of
Ableton's settings, which now does on iOS what it does on Linux. A folder is found again
through an iOS bookmark, which follows the folder itself and not its path: one deleted then made
again under the same name has to be chosen again. Tried in the simulator only.

## Current state (steps 1 to 7, 9 and 10 done)

### Source files

- The library and the command line, in `src/`:
  - `src/main.rs`: the commands.
  - `src/lib.rs`: the shared code (file reading and indexing).
  - `src/db.rs`: the database access.
  - `src/waveform.rs`: the waveform computation and drawing.
  - `src/watch.rs`: the folder following.
  - `src/analysis.rs`: the tempo, key and loop or one-shot of a sample.
  - `src/acid.rs`: the ACID chunk of WAV files.
  - `src/mended.rs`: the CAF (Apple Loops) and AIFF files symphonia refuses or misreads.
  - `src/output.rs`: the audio output, its drivers and devices.
  - `src/rex.rs`: ReCycle's loops (".rex", ".rx2").
  - `src/info.rs`: a file's own metadata (the inspector's Details).
  - `src/convert.rs`: the conversion through ffmpeg.
  - `src/timbre.rs`: the fingerprint of a sample's timbre (to find the samples that sound
    alike).
  - `src/pulse.rs`: the tempo detected from the sound and its attacks.
  - `src/sound_type.rs`: the kind of sound.
  - `src/query.rs`: the search box's text and filters, shared by the command line and the
    interface.
  - `src/test_support.rs`: what the tests share (paths written the system's way).
- The interface's Rust side: `src-tauri/src/main.rs` (commands, audio thread),
  `src-tauri/src/library.rs` (live following, background waveforms),
  `src-tauri/src/looping.rs` (a sound going round), `src-tauri/src/stretch.rs` (tempo and
  pitch) and `src-tauri/src/report.rs` (the debug information).
- Its page, in `ui/`:
  - `index.html`, `style.css`, `theme.js` (the theme, applied before the first paint).
  - The scripts, classic ones loaded in order by `index.html` (`base.js` shared helpers and
    state, `list.js`, `details.js`, `player.js`, `library.js`, `collections.js`, `tree.js`,
    `menus.js`, `keys.js`, `similar.js`, `cells.js`, `settings.js`, `updates.js`, then
    `main.js` the start).
  - A function exists only once its file has run: code run while loading calls only what
    earlier files declare (an interface test fails on any script error).

### Commands

- `samplz scan <folder>`: lists the audio files (wav, aif, aiff, flac, mp3, ogg, m4a, caf:
  Apple Loops, rex and rx2: ReCycle) with length, sample rate, bits and channels, and saves
  them to the database.
  - Absolute paths; a new scan updates without duplicates and keeps the `id`, hence the
    collections.
  - Unreadable files are counted, without crashing; a file whose codec symphonia names but
    cannot decode counts as one (`read_info` makes the decoder, which reads no sound).
  - AppleDouble `._*` files are ignored, and so is anything hidden below a scanned folder
    (`is_hidden_below`: a name starting with a dot, file or folder), by the scan, the startup
    catch-up and the live following alike: a disk's trash (`.Trash-1000`, `.Trashes`) and
    system folders are not samples.
  - A file moved into a hidden folder is forgotten like a deleted one, and "Move file(s) to
    folder…" refuses a hidden folder.
  - A scanned folder may itself be hidden: only what lies below it counts.
- `samplz list`: shows the samples in the database, with the paths of their collections between
  brackets. Output
  goes through `writeln!` rather than `println!`, so that a closed pipe (`| head`) ends quietly
  and `scan` runs to the end even if its output is cut off.
- `samplz add <file> <collection>...` / `samplz remove <file> <collection>...`: puts a sample in
  collections or takes it out. A collection is named as in the inspector's box (its name, or its
  path when several share it, `track-12/drops`); `add` makes those missing (`db::collection_by_name`)
  and reads the file again, adding it to the database if it was not there; `remove` makes
  nothing, and takes the sample out of every collection of that name.
- `samplz collections`: the collections, each indented under the one holding it, and how many
  samples each holds with those inside it.
- `samplz fav <file>...` / `samplz unfav <file>...`: marks samples as favorites or no longer
  (`fav` adds a file to the database if needed, like `add`). `samplz search --fav` keeps only
  the favorites; `list` and `search` show a ★ before a favorite.
- `samplz folders`: the scanned folders and how many samples each holds.
- `samplz remove-folder <folder>`: the folder is no longer followed and its samples are
  **hidden**, not deleted.
  - They leave the list (search, `list`, `collections`' counts, waveform computing) but keep
    their row and their collections, which come back if the folder is scanned again (`db::save` sets `hidden` back
    to 0).
  - Their waveforms are deleted.
  - A sample still inside another scanned folder stays shown.
  - The audio files are never touched.
- `samplz watch`: first catches up with the changes made while it was not running (vanished
  samples removed, new ones added), then follows the scanned folders live until Ctrl+C.
  - A rename or a move, of a file or a folder, keeps the `id` hence the collections.
  - A scanned folder inside another one is watched only once.
  - As in the app, a folder that cannot be watched is reported on stderr and left out, the
    others still followed. An unreadable folder below a scanned one is reported alone, the rest
    of the scanned folder followed.
- `samplz search [word]... [--fav]`: the interface's search box (`samplz::query`,
  `src/query.rs`, shared by both).
  - Each word must be in the path or in the name of a collection holding the sample, or holding
    that one (case-insensitive, accents included,
    `_` taken literally).
  - `#name` the samples of a collection and of those inside it, `#parent/name` when several
    share the name (`Tree::named`: the paths ending so; quoted in a shell, where `#` starts a
    comment); several combine.
  - The filters `bpm:`, `key:`, `loop:`, `type:`, `dup:`, `ext:` (the file's extension, any
    case, a dot before it allowed, one of `AUDIO_EXTENSIONS` or it filters nothing, as a word
    still being typed).
  - SQLite's `lower` only knows ASCII: the search compares through `unicode_lower`, Rust's
    `to_lowercase` registered in `db::set_up` (rusqlite feature `functions`). It composes the
    accents too (NFC, `icu_normalizer`, which Tauri compiles anyway): a name written by HFS+
    holds "é" as an "e" and an accent, where the keyboard types one character.
- `--json` (any command, before or after it, `global` in clap): the result as one JSON document
  on stdout, for scripts.
  - `list` and `search`: the samples as the interface gets them (`SampleInfo`: tempo and its
    origin, key, loop, type, LUFS…).
  - `collections` (name, path, count), `folders`: arrays of objects.
  - `scan`, `remove-folder`, `add`, `remove`, `fav`, `unfav`, `waveforms`, `play`: what they
    did.
  - `similar`: an object, `file` (the reference) and `similar`, the samples as `search` gives
    them, each with its `distance`.
  - `wave`: the 1024 cached peaks (`--width` only concerns the drawing).
  - `watch`: one object per line and per change (`{"change": …}`).
  - Errors stay text on stderr, exit code 1.
  - Written through `writeln!` (`print_json`), so that `| head` ends quietly like the tables.
- `samplz play <file>`: plays a file on the default output.
- `samplz wave <file> [--width N]`: draws the waveform in the terminal, computing and caching
  it first if needed.
- `samplz waveforms`: computes every missing or stale waveform. `scan` does not compute
  waveforms: decoding every file would make it much slower on a big library.
- `samplz similar <file> [-n 20]`: the samples sounding most like a sample of the library,
  nearest first, with their distance (`samplz::similar`, see Timbre below). The sample's own
  timbre is measured if needed; the others must be already (`waveforms`, or the app's
  background pass).

### Database

`samplz.db` in the system data folder (`~/.local/share/samplz` on Linux,
`~/Library/Application Support/samplz` on Mac). The `SAMPLZ_DB` variable points to another
database, for experiments.

Tables:

- `files`:
  - `hidden` (see `remove-folder`), `favorite`.
  - `bpm`, `key`, `looped` and `sound_type` set by hand.
  - `acid_beats`, `acid_root` and `acid_loop` from the file's ACID chunk.
  - `codec` as symphonia names it ("pcm_s24le", "flac", "mp3"…).
  - `added` (migration 19), the second the sample joined the library, written by `db::save`
    with a new row only, so that a new scan, a rename or a folder removed then scanned again
    keep it; NULL for samples older than the migration, shown empty and sorted last (the Added
    column, the time in its tooltip).
  - The Size column is `waveforms.size`, empty until measured.
- `folders`: the folders given to `scan`, followed by `watch`; `enabled` (migration 16), 0 for
  one switched off in the Folders window.
- `waveforms`.
- `collections` and `collection_files`: samples gathered by hand (migration 23 made them again,
  with `parent_id`, and dropped the tags; the tags and collections of before were not carried
  over).
  - `parent_id` the collection holding it, NULL at the top, `ON DELETE CASCADE`: deleting one
    deletes those inside it. A unique index on `(COALESCE(parent_id, 0), name)`: siblings never
    share a name, collections in different places may.
  - Names lowercase, runs of spaces made a dash, `/` refused (`db::normalize_name`), so that
    `#name` reads in the search and the inspector's box takes names separated by spaces.
  - The tree is read whole by `db::Tree` (the collections are few) to work out paths, those
    inside one and the `#name`s; `db::search` then names the `id`s in its query.
  - A sample forgotten by the database leaves its collections, a hidden one stays in them and
    comes back with its folder.
- `colors`: the palette (name, `#rrggbb`, position; 10 colours from migration 4).
  `collections` have a `color_id` (`ON DELETE SET NULL`).

Schema changes:

- They go through `db::migrate`: SQLite keeps the schema version (`PRAGMA user_version`, 23 so
  far), each step runs once, under `BEGIN IMMEDIATE` so that the app and a command opening the
  database together do not both run it.
- Before the first step, a database on disk is copied into `backups/` beside it (`db::back_up`,
  `VACUUM INTO`, which cannot run inside a transaction, hence before the lock), named after the
  version it leaves (`samplz-v22.db`, not made twice), written aside then renamed; the two
  latest kept (`BACKUPS_KEPT`). A copy that fails stops the opening: no migration without it.
  Migration 23 dropped a tester's collections made with 1.0.0.
- A new database goes through every step too (the `CREATE TABLE`s are version 0): add a column
  with a migration step, not in the `CREATE TABLE`, and raise `SCHEMA_VERSION` with it, so that
  an up-to-date database is opened without taking the write lock (otherwise every command waits
  behind any writer and fails with "database is locked").
- For the same reason `index` (scan, startup catch-up, a folder appearing) reads the files
  outside any transaction and saves them by batches of 200, each in a short transaction: the
  lock is never held for the whole walk.
- A transaction that writes is opened by `db::begin_write` (`BEGIN IMMEDIATE`), never by
  `transaction()`: a deferred one that reads before writing (the `id`s of the samples, then the
  change) fails at once with "database is locked" while the scan or the waveforms' pass writes,
  SQLite not waiting then, to avoid a deadlock. Taking the lock first waits for the other
  writer, up to rusqlite's 5 s. Several rows changed by one command go in one transaction
  (`add_to_collection`), not one write each that would each have to win the lock.
- The database is in WAL mode (`db::use_wal`, tried at each opening until it takes, the file
  keeping it): reads and writes do not wait for each other. In SQLite's default mode a write
  waits for every read to end; the page's, overlapping during the waveforms' pass, held writes
  up past the 5 s (measured on a library of 23 000 samples).
  - `samplz.db-wal` and `samplz.db-shm` sit beside the database while it is open; the first
    holds the latest changes: `samplz.db` copied alone, the app open, may miss them.
  - `db::empty_log` moves the log into the database and empties its file: in the waveforms' pass
    above 32 MB (`LOG_LIMIT`), and when the app quits (`library::stop`, the pass stopped first),
    the process ending without closing its connections. SQLite starts the log again only when no
    read uses it, and never shrinks the file: with overlapping reads (a search takes seconds on
    23 000 samples) it reached 291 MB for a database of 107 MB. It tries again and again rather
    than let SQLite wait, which would hold the write lock.
  - Not for a database shared by several computers over a network (`SAMPLZ_DB`): SQLite does
    not support WAL there.
- A write that still waits too long (`db::is_busy`): the pass tries again a second later
  (`compute_waveforms` in `library.rs`) instead of ending, the file not counted as unreadable;
  the page says "The library is busy" (`readable` in `base.js`), not SQLite's own words.

Waveforms:

- A waveform is 1024 (min, max) peaks over all channels, stored as signed bytes (2 KB), with
  the file's size and modification date: if either has changed, the waveform is stale and
  computed again.
- A sound over 10.24 s also gets finer peaks, one every 10 ms (`waveform::DETAIL_SECONDS`), in
  `waveforms.detail` (migration 22; NULL for a shorter sound, whose 1024 are finer already),
  merged two by two on reaching 65 536 (`DETAIL_MAX`, 128 KB), so coarser past 11 minutes. The
  page's `waveform` command sends them in place of the 1024 (`samplz::detailed_peaks`), so
  that zooming goes down to a few seconds; the list's small waveforms, `samplz wave` and the
  sound's print keep the 1024.
- Its row also holds, measured during the same decoding (`waveform::compute`):
  - the loudness: `lufs`, integrated per EBU R128 through the `ebur128` crate, none under 0.4
    s, the standard's block; `peak_db`, the sample peak; `rms_db` (migration 15), every sample
    and channel together; the crest factor, peak minus RMS, is worked out by `db::search`,
    `SampleInfo::crest_db`, shown in the RMS and Crest columns and the inspector's Details;
  - the tempo detected from the sound (`detected_bpm`, see `pulse` below);
  - the timbre (`timbre`, see `src/timbre.rs` below);
  - `measured` = 9 (`MEASURED` in `db.rs`; migration 22 took the sounds of 10.24 s or
    less to 9 as they were, the others measured again for their finer peaks).
- A row with `measured` below `MEASURED` is stale: the background thread measures it again
  once, telling the page every 5 s so that the columns fill in; the older
  loudness is shown meanwhile.
- Peaks are built on the fly by merging buckets two by two, so memory use does not depend on
  the file length, which is not always known in advance (some MP3s).


### Unplugged disks

Only a proven absence forgets (`try_exists`).

- If the scanned folder itself has disappeared, nothing is removed from the database, at
  startup or live, so that unplugging an external disk never takes its samples out of their
  collections.
- The same for a scanned folder inside another scanned one (a disk mounted there) and for a
  file that cannot be reached (a folder without permission).
- Catching up also takes a scanned folder found empty while the database knows samples in it
  for an unplugged disk: nothing is forgotten, so a folder emptied while samplz was closed
  keeps its samples until it is removed; live, deleting the last sample of a folder is still
  followed.
- What was renamed or moved while samplz was closed is followed by `catch_up`
  (`moved_meanwhile`), before anything is forgotten: a sample gone and a file unknown to the
  database with the same size and modification date (`FileStamp`, kept with the waveform) are
  one, under the same file name (among several, the one whose folders are named alike), or
  under another when no other sample of the scanned folder has that stamp.
  - A sample whose path holds another file is followed too when that file is another sample
    (`b` to `c`, then `a` to `b`; names exchanged). When it is an unknown one, the sample stays
    at its path: a program that saved it may have kept the previous version beside it.
  - Left: a sample never measured (`samplz watch` alone measures none), a move from one scanned
    folder to another, and a file renamed among others of the same size and date lose their
    collections; a folder renamed, then another made under its old name with files of the same
    names, leaves its collections to these. `samplz scan` run before the app or `samplz watch`
    records what was renamed as new samples, which catching up then no longer looks for.
- `catch_up` and `handle_event` judge each path from the deepest scanned folder holding it
  (`scanned_folder_of`, every folder of `db::folders`, not only the watched roots): a hidden
  folder scanned on its own inside another one is followed, and an event outside every scanned
  folder is ignored.

Scanning and playback have been tested on Linux and on the Mac (files read from the SMB share).

### Audio output

`src/output.rs`, used by the app and by `samplz play`:

- cpal (under rodio) reaches ALSA, PulseAudio and JACK on Linux, through the features the root
  `Cargo.toml` switches on. Mac and Windows have a single driver: only the device is asked.
- **Devices** (`Driver::devices`): cpal's `DeviceId` is what is kept, steady from one launch to
  the next (CoreAudio's UID, PulseAudio's sink name, WASAPI's id). ALSA's card numbers are not:
  of its twenty or so names for a card, only `sysdefault:`, `hdmi:` and `iec958:`, which hold
  the card's name, are offered. `Automatic` on Linux and JACK offer none. Without a device
  chosen, the system's default output is followed.
- **PulseAudio**: the `pulseaudio` crate speaks to the server's socket in Rust, PipeWire
  answers too: nothing to install nor to link. cpal names the program `cpal-pulseaudio-<pid>`,
  so that the system's mixer forgets its volume at each launch: hence ALSA first in
  `Automatic`, although cpal's own default is then PulseAudio.
- **JACK**: its library is needed to compile (`pkg-config`), and loaded at run time only: the
  packages do not depend on it. It refuses any buffer size but the server's, hence
  `BufferSize::Default` there. Never elsewhere: PulseAudio then keeps 2 s of sound ahead. rodio
  asks for 50 ms. The client is named `cpal_client_<pid>_out`: cpal 0.18.2 ignores the name
  given to `output_device_with_name`, so that a saved patch does not find it again.
- **PipeWire's own API** is left out: it needs clang to compile and PipeWire 0.3.53, newer than
  the Ubuntu 22.04 the AppImage is built on, for nothing PulseAudio's does not give.
- The app (`audio_thread`): the page sends `set_audio_output` at each launch, which opens the
  output, and keeps the choice in `localStorage` (`audioDriver`, and `audioDevice` as
  `{ id, name }`). When the output is lost
  (`lost`, set by cpal's error callback), the sound playing ends and the next one opens it
  again. `play` waits for the thread's reply, so that an output that does not open is shown.
- While the output chosen does not open, the default one plays (`open_output`), told by
  `set_audio_output`'s error or, during a play, by the `audio-output-replaced` event: an error
  of `play` would show the sound as stopped. In silence, `audio_thread` looks
  every 3 s whether the device chosen is there, and once it is gone or back, the next sound
  opens the output again. Looking is needed: when a device goes, PulseAudio and PipeWire move
  the sound to the default one without an error, and never bring it back. A device connected
  that does not open, or a driver without a device (JACK's server stopped), is not tried again
  until the default output is lost, the setting changes or samplz is started again: each try
  would show the error anew.
- ALSA over PipeWire does not tell the end of the server as such: cpal reports a `BackendError`
  without end, a core kept busy. `on_error` counts ten of them as an output lost.

### Audio pitfalls

Met so far:

- A player is `empty()` before the sound card's buffer is drained: `play` pauses 300 ms
  after it, or a very short sample is dropped.
- An HDMI output suspended by PipeWire swallows a short sample while waking up: a system
  matter, fixed with a WirePlumber rule `session.suspend-timeout-seconds = 0` on that output.
- Playback streams from disk (`samplz::decoder` reads as it plays; a ReCycle loop is built in memory), so that previewing
  starts at once; a file on a network share may underrun.
- Mac, HDMI output: macOS has no volume for it, and SoundSource's volume applies per app (a
  command-line `samplz` follows its terminal's entry). The interface has its own volume
  (`Player::set_volume`).
- Apple `.m4r` ringtones (AAC in MP4) are not decoded by symphonia 0.5 (no sample; the files'
  structure, not AAC, is the problem).
- MP3 and OGG lengths: `probe` turns on symphonia's `enable_gapless`, so that the encoder's
  delay and padding do not lengthen them and spoil a loop's tempo from its length (checked by
  `every_format_read_without_decoding`). Playback and waveforms go through rodio and are not
  concerned.
- AIFF: symphonia 0.5 counts the 8 bytes before the sound (in `SSND`) as sound, and played up
  to 8 bytes of what follows it: the size is mended as it is read (`src/mended.rs`). The
  lengths stored before (90 µs too long in mono) are not worked out again.
- CAF files (Apple Loops, `src/mended.rs`): PCM and ALAC ones are read by symphonia as they are.
  The others go through `mended::Mended`, which replaces a few bytes as they are read, never in
  the file:
  - AAC: Apple wraps the codec's settings in MPEG-4 descriptors ("esds"), where symphonia
    expects them alone. Only the plain AAC (LC, two channels at most) is decoded.
  - A `chan` chunk not as long as its channels say (14 of Apple's loops) is read as `free`.
  - A `kuki` size or a number of packets larger than the file is refused: symphonia allocates
    what is declared, and a failed allocation ends the program (`unless_it_panics` cannot
    catch it).
  - Tried on the 15,659 loops of GarageBand and Logic Pro (December 2026): all read, nearly
    all AAC; 240 of them measured, with the lengths Apple's `afconvert` gives.
  - `tests/sounds` holds three files made with `afconvert`: ffmpeg writes none of them alike.
- ALAC: the rate and the bit depth come from the codec's own settings (`alac_rate_and_bits`).
  An M4A's header says 44,100 Hz from 48 kHz on, a CAF's says 0 bit.
- When the decoder produces no sample, `play` reports it ("no sound decoded"): it checks this
  on a throwaway decoder before opening the audio output.
- symphonia 0.5 panics on some damaged headers instead of returning an error: every opening of
  a file by symphonia or rodio goes through `samplz::unless_it_panics`, which turns the panic
  into an error (the file counts as unreadable) and keeps its message off stderr: the program's
  panic hook is wrapped once, silent only on a thread inside `unless_it_panics`.

### ReCycle loops

`src/rex.rs`, unit-tested: two formats told apart by the file's first bytes, whatever its
extension (".rex", ".rx2").

- Every opening of a sample's sound goes through `samplz::Sound::open` (`samplz::decoder` for
  rodio, `probe` for symphonia), which gives for a ReCycle loop a WAV built in memory
  (`Rex::sound`), so that length, waveform, playing and positions all count the same sound.
- ffmpeg gets the same bytes on its standard input (`convert::input`, `run`), for a conversion
  or a region cut.
- A WAV, not an AIFF: symphonia 0.5 counts an AIFF's sound 8 bytes too long
  (`SoundChunk::len`).
- `read_info` takes length, rate, channels and bits from the headers (`rex::read`), without
  building the sound: a scan stays a reading of headers, so a file whose sound is damaged is
  listed, and unreadable when played or measured.
- The regions are the slices' starts (`waveform::measure` → `Rex::starts`, kept in
  `waveforms.attacks`).
- The loop is kept as an ACID chunk would say it (`Rex::as_loop` → `SampleInfo::acid`, no
  column added): a loop, of the whole number of beats its tempo and length give, none when they
  give no whole number, the tempo then worked out as for any loop; the tempo written is the one
  ReCycle was set to play at, not always the sound's own.
- Dragging the sample out hands over the file itself.

The two formats:

- ".rex" (ReCycle 1; no published specification, read from real files, mono, 16 bits):
  - An AIFF whose `SSND` holds the slices one after the other, each padded with silence up to a
    multiple of 256 frames, then an `APPL` chunk signed "REX " (slice count as u16 at byte 14,
    tempo in thousandths of a BPM as u32 at 16, then from byte 1020 twelve bytes a slice: first
    frame, frames, position in ticks, 3840 a bar; 1000 slices at most), then `COMM`.
  - The sound is the slices end to end (read as a plain AIFF, the loop stutters on the
    padding).
  - One whose table does not fit its sound is read as a plain AIFF.
  - Stereo never tried: slices are taken as counted in frames.
- ".rx2" (REX2):
  - IFF chunks, big-endian, in a `CAT ` of type `REX2` (nested `CAT `s walked flat).
  - `GLOB`: tempo in thousandths of a BPM at byte 16.
  - `SINF`: channels, a code for the bits, 3 for 16 and 5 for 24, rate as u32 at 2, frames at
    6.
  - One `SLCE` a slice (first frame, frames; one frame or none is a mark of ReCycle's own, left
    out).
  - `SDAT` the whole sound compressed without loss ("DWOP": for each sample, the smallest
    lately of the sample and its first four differences is corrected by a value written as a
    count of steps in unary then a truncated binary rest, the step following that difference's
    size; a stereo sound holds the left channel and right minus left).
  - Written after the description published with schwung-rex
    (github.com/charlesvestal/schwung-rex, `REX2_FORMAT.md`, MIT; worked out for
    interoperability: no code of theirs nor of Reason Studios' library is here).
  - The sound is the whole of `SDAT`, slices being regions of it.

## Roadmap

1. ✅ Scan a folder and list the samples.
2. ✅ Preview: `play` tested on Linux and on the Mac. Volume: in the interface only (step 7).
3. ✅ **SQLite** database (`rusqlite`): files, collections and link tables. They stay in the database,
   never in the audio files.
4. ✅ CLI commands to search and fill collections, with `clap`.
5. ✅ Folder watching (`samplz watch`, and the interface while it is open).
   - Tested on Linux and on the Mac (macOS 27: files and folders renamed with `mv`, not yet from
     the Finder).
   - Removing a folder: `samplz remove-folder` and the interface's Folders window.
6. ✅ Waveform computation and cache in the database. The interface computes the missing ones in
   the background; `samplz watch` does not.
7. ✅ Graphical interface with **Tauri** (Rust backend + web interface), keyboard preview. See
   "The interface (step 7)" below.
8. ⏳ Drag and drop of samples into the DAW.
   - With `tauri-plugin-drag` (native on Mac, Linux and Windows). Tested on Linux (Nautilus, a
     terminal, Bitwig); to test on the Mac.
   - **Linux**: the `drag` crate is patched in `vendor/drag` (`[patch.crates-io]` in the root
     `Cargo.toml`: file URIs escaped, handlers kept until the receiver asks for the file;
     upstream issue crabnebula-dev/drag-rs#84).
   - Under Wayland, GTK 3 answers only the first request for the file, so the app sets
     `GDK_BACKEND=x11` at startup (XWayland) unless the variable is already set, and only when
     `DISPLAY` says XWayland is there: without it X11 would open no window, and the app stays
     on Wayland, without dragging out.
   - With NVIDIA's own driver (`/proc/driver/nvidia/version`, which nouveau does not make),
     the app sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` unless already set: WebKitGTK's DMA-BUF
     renderer draws a blank window there (known from Tauri's issues, not seen here: no NVIDIA
     machine).
   - The page cancels `dragstart`, otherwise WebKit starts its own drag too.
   - A drag starts after the mouse moves 5 pixels with the button held, so a click still
     selects and plays; the file is offered as a copy (`mode: "copy"`), never moved; the drag
     image is the sample's name drawn on a canvas.
   - The plugin's JavaScript API is `window.__TAURI__.drag` (global API script, no npm),
     allowed by `drag:default` in `src-tauri/capabilities/default.json`.
9. ✅ Favorites, collections, tempo and key.
   - Favorites: a `favorite` column, not a collection (a decision taken).
   - Collections: samples gathered by hand (not saved searches: a decision taken), with
     multiple selection and dragging rows onto a collection.
   - Tags merged into collections, which nest (December 2026, a decision taken): users could not
     tell tags from collections, both gathering samples by hand; one concept, a collection, can
     describe a sound (`dark`) or file it for a use (`track-12`), and holds others as folders,
     one level deep (a decision taken: a collection inside another holds none).
   - Tempo and key: from the file name and the length, or set by hand.
10. ✅ Settings panel ("Settings…" button).
    - Six tabs down its left side (`#settings-tabs`, `showSettingsTab` in `settings.js`:
      Display, Colours, Options, Audio, Shortcuts, About; one panel shown at a time, ↑ and ↓ moving
      between tabs; the window keeps one height, a long panel scrolling inside).
    - Display: theme, accent, rows, Keys (notes or Camelot, see Tempo and key) and Scale (the
      whole interface from 50 to 200 %, `setScale`, the web view's zoom through Tauri's
      `setZoom`, allowed by `core:webview:allow-set-webview-zoom`, kept in `localStorage` as
      `scale` and applied at startup; as a browser's zoom, so the page's pixel measures hold;
      in WebKitGTK it multiplies `devicePixelRatio`, so a drop's position divided by it stays
      right; not tried on the Mac).
    - Colours: the palette.
    - Options: confirmations (one checkbox, on by default: ask before deleting a collection,
      removing a folder or deleting a colour, the question saying what uses it; removing
      samples from a collection is never confirmed, moving files to the trash always is;
      `confirmAction` in `base.js`, kept in `localStorage` as `askBeforeDeleting`).
    - Audio: the driver (Linux only) and the device (`renderAudioDevices`), see "Audio output".
    - Shortcuts (`shortcutList`, drawn as `<kbd>`, not in the footer).
    - About: the version (`window.__TAURI__.app.getVersion`, allowed by `core:default`), the
      licence, the source code, Support, and the database's folder (`#about-database` →
      `reveal_database`: `reveal` on `db::db_path`, so `SAMPLZ_DB` is followed). The page's
      settings are not there: `localStorage` is in the web view's own folder.
    - About › Debug information (`debug_report`, `src-tauri/src/report.rs`, and
      `reportedSettings` in `settings.js`): text shown before it is copied, sent nowhere.
      Nothing personal goes in: counts instead of names, a list of the settings allowed rather
      than of those left out, and no errors shown before, as most name a file. The one of the
      audio output is there: it comes from the sound system and names no device.
    - The window closes with its ×, Esc, or a press outside it (only the press counts, so
      selecting text and releasing outside does not close it); the Folders window too
      (`closeOnPressOutside`, `.dialog-head`).
    - On a Mac the shortcuts and the tooltips naming one show the Mac's keys (`shortcut()`: ⌘
      for Ctrl, ⇧ for Shift, ⌫ for Del); they are written for Linux in the code, which listens
      to `metaKey` as well as `ctrlKey`.
11. ⏳ Packaging.
    - Build: `src-tauri/tauri.bundle.json` is merged by
      `cargo tauri build --config tauri.bundle.json`, apart from `tauri.conf.json` because
      Tauri's build script refuses a missing `externalBin`, and `cargo run` and the tests have
      no ffmpeg built.
    - Mac: a universal `.app` and `.dmg` (`--target universal-apple-darwin`, macOS 11 at least,
      hardened runtime).
    - Signing and notarisation: `signingIdentity: "-"` (ad hoc) in `tauri.bundle.json` is the
      fallback of a local build without `APPLE_SIGNING_IDENTITY`: an app with no signature at
      all is said to be damaged on Apple silicon. Signed with a Developer ID, notarised and
      stapled, accepted by Gatekeeper. Tauri notarises and staples the `.app` only: the `.dmg`
      is sent to `xcrun notarytool submit <dmg> --key … --key-id … --issuer … --wait`, then
      `xcrun stapler staple <dmg>`.
    - ffmpeg bundled (`externalBin`: `src-tauri/binaries/samplz-ffmpeg-<target>`, out of the
      repository, its licences as `resources` in `licenses/`), built by
      `packaging/build-ffmpeg.sh` from ffmpeg 9.1, LAME 3.100, libogg 1.3.6 and libvorbis
      1.3.7, downloaded into `target/ffmpeg/` and checked against their SHA-256 (ffmpeg's GPG
      signature not checked).
    - ffmpeg's build: static, LGPL (no `--enable-gpl`), `--disable-everything` then only the
      demuxers, decoders, encoders, muxers and filters `src/convert.rs` uses,
      `--disable-autodetect` (links only the system's libraries), `--disable-x86asm` (no nasm
      needed); on a Mac one per processor, cross-compiled with `-arch` and joined by `lipo`;
      libogg's old `config.sub` wants `aarch64`, not `arm64`, and `-force_cpusubtype_ALL` is
      taken out of libvorbis 1.3.7's `configure` (Apple's linker refuses it, as Homebrew does).
    - ffmpeg is named `samplz-ffmpeg` so that a `.deb`, which puts it in `/usr/bin`, never
      clashes with the system's `ffmpeg`. Its Intel half was never run.
    - Release workflow, `.github/workflows/release.yml`: at each tag `v*`, a draft release with
      the changelog's section as notes, then the Linux packages (AppImage, `.deb`, `.rpm`, on
      Ubuntu 22.04, the oldest runner, for the AppImage's sake), the Mac's and Windows', attached
      to it; run by hand (`workflow_dispatch`), no release, the packages kept as the run's
      artifacts.
    - Windows: an NSIS installer (`samplz_<version>_x64-setup.exe`, Tauri's default per-user
      install, no administrator needed, so that the updater replaces it without asking), signed
      for the updater (`windows-x86_64` in `latest.json`), not with a code signing certificate:
      SmartScreen warns before the first run. Its ffmpeg is cross-compiled on Ubuntu with
      MinGW-w64 (`packaging/build-ffmpeg.sh windows`, static with `-static`, so no MinGW DLL),
      passed to the Windows job as an artifact: ffmpeg's `configure` runs several times slower
      on Windows. A Windows job failing leaves `latest.json` to the Mac and Linux.
    - The AppImage is compressed again with gzip after Tauri's build
      (`packaging/appimage-gzip.sh`: the runtime kept, its files through `unsquashfs` and
      `mksquashfs -comp gzip`), then signed again for the updater (`cargo tauri signer sign
      --app-version`, as Tauri binds it): AppImageLauncher 2.x (2020, still packaged) reads gzip
      and xz only, and failed to add the zstd one to the menu ("Failed to register AppImage in
      system via libappimage"). `LDAI_COMP=gzip` does not do it: the `mksquashfs` of
      appimagetool knows zstd only. About 10 % larger; tried with `ail-cli integrate` on 1.0.0's
      AppImage, and the runtime reads it.
    - The Mac job signs and notarises: Tauri imports the certificate into a keychain of its
      own, signs, notarises and staples the `.app`, then the job notarises and staples the
      `.dmg`, and `spctl` checks both.
    - Secrets, in the repository's `release` environment (open to the tags `v*` and to `main`
      only, each run waiting for an approval): `APPLE_CERTIFICATE` (the `.p12` in base64),
      `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY` ("Developer ID Application: <name>
      (<Team ID>)"), `APPLE_API_ISSUER`, `APPLE_API_KEY` (the App Store Connect API key's Key
      ID) and `APPLE_API_PRIVATE_KEY` (the `.p8`'s text, written to a file of the job,
      `APPLE_API_KEY_PATH`). Never paste the `.p8`, the `.p12` or their passwords anywhere:
      they stay on the machine.
    - The `.rpm` is signed with an OpenPGP key of its own (RSA 4096, no expiry, "samplz
      packages <contact@samplz.app>", fingerprint `4924 C481 F202 B206 E533 73A8 7968 CA6A C210
      46BD`): Tauri's bundler signs it when `TAURI_SIGNING_RPM_KEY` (the secret key, armoured)
      and `TAURI_SIGNING_RPM_KEY_PASSPHRASE` are set, and builds it unsigned without a word
      otherwise, so the job checks the signature (`rpm -qp --qf '%{RSAHEADER:pgpsig}'`).
      RPM 6 (Fedora) refuses an unsigned package, and a signed one whose key is not imported
      (`NOKEY`), double-click and the updater's `rpm -U` alike: 1.2.0 and before, unsigned,
      install only with `dnf install --nogpgcheck`. The public key is `site/samplz.asc`,
      imported once with `sudo rpm --import https://samplz.app/samplz.asc` (`faq.html#rpm`).
      Tried before the first signed release: a package built by the `rpm` crate 0.30.2, as the
      bundler 2.11.1 does, refused by RPM 6.1 unsigned or without the key, installed with it.
      RPM 6 names the imported key `gpg-pubkey-<whole fingerprint>`, RPM 4 by its last eight
      digits.
    - Remaining: the packages tried on a real Linux and on a Mac that never built samplz, the
      `.deb`'s and `.rpm`'s dependencies checked, the Windows installer tried on a real Windows,
      a code signing certificate for it (or Azure Trusted Signing).
12. ⏳ Updates, through Tauri's updater.
    - A decision taken: it installs the update, rather than pointing to the release's page.
    - Plugins: `tauri-plugin-updater` and `tauri-plugin-process` (to start again), registered
      in `src-tauri/src/main.rs`, allowed by `updater:default` and `process:allow-restart`;
      `serde_json` is a dependency of the app because `tauri::generate_context!` names it as
      soon as `tauri.conf.json` has a `plugins` section.
    - `tauri.conf.json` › `plugins.updater`: the endpoint
      `https://github.com/nd-/samplz/releases/latest/download/latest.json` (a draft release is
      not "latest": nothing is offered until it is published) and `pubkey`, the content of the
      updater's `.pub` file (not a path).
    - Looking (`ui/updates.js`): at launch, unless Settings › Options › "Look for a new
      version" is unticked (`checkUpdates` in `localStorage`, on by default),
      `window.__TAURI__.updater.check()`; a failure then says nothing (a computer offline),
      while Settings › About › Check for updates says what came of it (a failure in
      `#about-update` and through `showError`, whose box is behind the open window).
      `cargo run -p samplz-app` and the real app's tests look for an update too, at each
      launch.
    - Offering: an update found shows `#update` in the header ("Update to 1.1.0", its own
      `[hidden]` rule since it has a `display`), which opens `#update-window`: the version, the
      one installed, the notes (the release's changelog section, its Markdown made into elements
      by `formattedNotes`: headings, lists, code, bold, a link as its text then its address,
      never through `innerHTML`; in a region scrolled with the keys) and Install and restart (`downloadAndInstall`, its `Started`, `Progress`
      and `Finished` events driving a `<progress>`, then `process.relaunch()`); a failure
      closes the window and is told.
    - Opened from About, it stands over Settings: Esc closes it first, then Settings.
      The list's keys stop for any window open (`dialog[open]` in `keys.js`).
    - Tests: faked in `tests/ui/fake-tauri.js` (`window.__update`, `__updateError`,
      `__installError`), tested by `updates.spec.js` and in `accessibility.spec.js`.
    - Installing: the plugin (2.14) installs the Mac's `.app` (from a `.app.tar.gz`), the
      AppImage, a `.deb` or an `.rpm` (`dpkg -i` or `rpm -U` through `pkexec`, else zenity or
      kdialog asking the password, else `sudo`): it looks for `{os}-{arch}-{bundle}` in
      `latest.json` (`linux-x86_64-deb`), then `{os}-{arch}`; the bundle is the one Tauri's
      bundler marked the program with.
    - Release workflow (`.github/workflows/release.yml`): `src-tauri/tauri.updater.json`
      (`bundle.createUpdaterArtifacts`) is merged by the workflow only (`--config` given
      twice), so that a build without the private key still works; the builds get
      `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (the same
      environment's secrets) and leave a `.sig` beside each package (`.AppImage.sig`,
      `.deb.sig`, `.rpm.sig`, `samplz.app.tar.gz.sig`, the `.tar.gz` made after the `.app` is
      notarised); the Mac's `samplz.app.tar.gz` is attached as
      `samplz_<version>_universal.app.tar.gz`.
    - Manifest: the job `manifest` downloads the release's `.sig` files and writes
      `latest.json` (the changelog's section as notes; the universal `.app` for
      `darwin-aarch64` and `darwin-x86_64`, the AppImage for `linux-x86_64` and
      `linux-x86_64-appimage`, the `.deb` and `.rpm` for their own keys).
    - The key: made with `cargo tauri signer generate -w
      ~/.tauri/samplz/updater/samplz-updater.key`, its `.pub` in `tauri.conf.json`, the two
      secrets set (`gh secret set TAURI_SIGNING_PRIVATE_KEY --env release <
      ~/.tauri/samplz/updater/samplz-updater.key`). Its password is kept by the user alone; the
      key is never in the repository nor pasted anywhere, and copies are kept: losing it means
      the installed versions can no longer be updated.
    - Tried for real on the Mac: 1.0.0, installed from its `.dmg`, offered 1.1.0 and installed
      it (13 December 2026). Remaining: on Linux, with each package.
13. ⏳ The presentation site, `site/`, for `https://samplz.app`.
    - One page in English, the user guide (`guide.html`, see `docs/FEATURES.md` above), its
      questions and answers (`faq.html`: where the library is, how to
      put a backup of the database back; each question a `<details>`, which a link to its `id`
      opens, `faq.js`) and its legal notice, plain HTML and CSS without a build. The look
      of a hardware panel in the app's colours: dark only, as the app is by default, the
      features as tiles of a six-column grid (two, then one, on narrower screens), the amber of
      the icon for what lights up; the Geist fonts copied into `site/fonts`.
    - Images: WebP copies of `docs/images`, and the real app on a demo library in the
      dark theme at 2x (`hero-1440.webp`; `GDK_SCALE=2`), and its playback bar with two
      regions chosen (`regions.webp`), the same sound, in a window 1000 px wide and cut from the
      waveform on, so that it reads in its tile (the search's too, the search box
      and its list only, 650 px wide; the left column's down to the folders).
    - `video.mp4`: the presentation video (1 min 44 s, 8 MB), in the hero with the browser's
      own controls. Only its start is loaded before it is played (`preload="metadata"`: with `none`,
      Chromium ignores a click on the poster); its poster, `images/video.webp`, is
      a frame of it with a play button drawn over. `hero-1440.webp` stays as the picture shown
      when the site is shared (`og:image`). The real app filmed on demo samples, captions in the picture, no
      voice. Made by hand from 1.5.0; a new one weighs on the repository for good, so replace it
      only when the interface has changed enough.
    - `download.js`: on a Mac or Linux, the visitor's box is lit and says "Your system" (in
      words too, not by colour alone), and the hero's button downloads the `.dmg`, or on
      Linux the `.deb` or `.rpm` when the browser names the distribution (Firefox on Ubuntu,
      Debian, Mint or Fedora); otherwise ("Choose your Linux package" on Linux), or without
      the script, it leads to the Download section. On Windows too: its box, "experimental",
      says to read first that samplz was never tried there and that the installer is not signed.
    - Behind the hero, three waveforms like mountain ranges (`images/ranges-*.svg`, one
      period of 1920 px each, repeated), standing on the video's frame. `ranges.js` makes
      them drift, each at its own speed, and shows a pause button (WCAG 2.2.2: moving more
      than five seconds); still at first under `prefers-reduced-motion`, and without the
      script. The choice is not kept, so that the site stores nothing.
    - Linux offers the `.deb` and the `.rpm` first, which use the system's WebKitGTK, and the
      AppImage after, which carries Ubuntu 22.04's (it may draw nothing on a much newer
      system), with `chmod +x` since a browser saves it without the right to run. The minimum,
      glibc 2.35 (`samplz-ffmpeg`; `samplz-app` 2.34), is said: Ubuntu 22.04, Debian 12,
      Fedora 36.
    - Credits and licence in `legal.html`, as the README's: a dependency credited there is
      credited here too, by hand (`tests/credits.rs` checks the README only). The fonts'
      licences are copied into `site/fonts`.
    - At each release, the version in `site/index.html` is changed (the packages' links name
      it): `grep -n 1.3.0 site/index.html`, with the version replaced, finds every place.
      `guide.html` takes its own from `tauri.conf.json` when made again.
    - `matomo.js`: the publisher's Matomo (`stats.samplz.app`, site 7), without cookies;
      Matomo's own settings shorten the IP addresses. The AppImage counts as a download
      (`addDownloadExtensions`); the opt-out is in `legal.html`.
    - Published by `.github/workflows/site.yml` on GitHub Pages at each push to `main` that
      changes `site/` or `docs/FEATURES.pdf`, which it copies in as `guide.pdf` (the guide's, the home page's
      and the FAQ's link; one copy in the repository, at a stable address); in the repository's settings, Pages takes its source from GitHub
      Actions, its custom domain `samplz.app`.
    - Remaining: `contact@samplz.app` forwarded.

## The interface (step 7)

### Setup

- Tauri 2 stable (3.x is only in alpha).
- Fedora packages the interface needs: `gcc-c++` (Signalsmith Stretch is C++),
  `webkit2gtk4.1-devel libsoup3-devel gtk3-devel javascriptcoregtk4.1-devel`. Not needed,
  though Tauri's general list has them: `libappindicator-gtk3-devel` (no tray icon),
  `librsvg2-devel`, `openssl-devel` (none is linked: `cargo tree`). Node and npm are available
  through nvm.
- Layout: the crate is a library (`src/lib.rs`: `db`, `waveform`, `SampleInfo`, `read_info`,
  `index`) plus the CLI binary (`src/main.rs`, `use samplz::…`). The Tauri app lives in
  `src-tauri/`, in a Cargo workspace declared in the root `Cargo.toml` (one `Cargo.lock`, one
  `target/`).
- Preview is played on the Rust side with rodio, not by the web view: every format symphonia
  reads is supported (WebKitGTK lacks some, e.g. AIFF), and an output kept open between
  sounds avoids the short-sample problems listed above.
- Sub-steps, all done: 7a library + CLI + workspace, then a first Tauri window; 7b sample list,
  search, keyboard navigation, preview played by Rust; 7c waveform from the cached peaks; 7d
  tags from the interface (since merged into collections).
- Decisions taken: plain HTML, CSS and JavaScript in `ui/`, no build tool and no Node
  (`withGlobalTauri` exposes the API as `window.__TAURI__`); waveform drawn on a `<canvas>`
  from the cached peaks, no wavesurfer.js.
- Running and icons:
  - Run the interface with `cargo run -p samplz-app`; `cargo run` alone runs the CLI. No Tauri
    CLI needed for development.
  - The logo is `src-tauri/icons/icon-samplz.svg` (five amber bars, `#f5a524`, on no
    background: the header's, the README's, the site's).
  - The app's icon is `src-tauri/icons/icon-app.svg`: the same bars on a black rounded tile of
    824 px in a 1024 px canvas, the margin transparent, after macOS's grid; the Mac, Linux and
    Windows packages all take it.
  - Tauri takes PNG icons: `icon.png` (512 × 512) is exported with
    `cd src-tauri/icons && inkscape icon-app.svg --export-type=png --export-filename=icon.png -w 512 -h 512`.
  - The packages' icons (`32x32.png`, `128x128.png`, `128x128@2x.png`, `icon.icns`, `icon.ico`)
    are made by `cargo tauri icon icons/icon.png -o <a scratch folder>`, those five copied into
    `src-tauri/icons/` (the Android, iOS and Windows Store ones not kept).
  - The window's own icon is the first PNG of `bundle.icon` in `tauri.conf.json`, hence
    `128x128@2x.png` (256 × 256) before `icon.png`: GTK 3 under X11 sets no icon larger than
    256 px. KDE and Xfce show it for an app with no `.desktop` file (`cargo run`); GNOME
    does not, taking icons from `.desktop` files only.

### Search and the collections' box

- 7b, search and preview:
  - One search box (each word in the path or a collection's name; `#name` a collection), the list of
    results, ↑ ↓ to move and play, Enter to replay, Esc to stop, close a menu and select
    nothing (`deselect`, the arrows starting again from the top), a click plays.
  - An audio thread keeps the output open between sounds (opened again when lost or changed,
    see "Audio output") and gets the sounds through a channel; each sound gets a new `rodio::Player`, dropping the previous one cuts it.
  - The file is opened by the `play` command, so an unreadable file is reported to the page.
  - Every query of the list goes through `fetchSamples` (`search` for a new search, `refresh`
    after a change): requests are numbered and an answer overtaken by a newer one is dropped.
  - `db::search` gathers the collections of every sample once, in a join: a subquery per sample
    read the whole of `collection_files` each time, which has no index on `file_id` (5.6 s for
    38,000 samples and 8,000 entries, 0.2 s since).
- The inspector's box (`#collection-bar`, `#collection-input`, `renderCollectionBar` and
  `completeCollection` in `list.js`, `addTypedCollections` in `details.js`):
  - The collections holding the selection, as chips named by their path ("drums › kicks",
    `collectionLabel`), each with a ×; one holding some of the samples only dashed, with how
    many, "2/4", its × taking them all out; a right-click opens the collection's menu.
  - Ctrl+T (Cmd+T) moves to the box, unfolding the inspector; there Enter puts the selection in
    the collections typed (space-separated, `add_to_named` → `db::collection_by_name` for each,
    in one transaction: the only one named so, or the one at that path; none, it is made with
    the collections of its path; several, refused asking for the path), Backspace on an empty
    box takes the selection out of the last collection holding it all (`commonCollections`),
    Esc goes back to the search box.
  - Suggestions: up to 8 collections not holding the whole selection, those starting with the
    text first, then the fullest (`matchingCollections`, shared with the search box), each by
    its `searchName`; Tab writes the first in place of the word (`collectionCompletion`,
    outlined in the accent, `.completion`); nothing typed, or the word already that name, leaves
    Tab to move the focus. "Enter creates the new collection …" when no collection has the name.
- `#` in the search box (`#search-collections`, `renderSearchCollections` in `keys.js`):
  - While the word at the caret starts with `#`, matching collections are listed under it, each
    with its count, the first active; each written as `searchName` (`collections.js`: its name,
    or as much of its path as tells it apart, `track-12/drops`):
    - ← → move round (`searchCollectionsKey`; the caret stays, ↑ ↓ remain the list's);
    - Tab or Enter writes the active one, a click any, followed by a space, and the search
      runs;
    - Esc closes the list only, which stays closed until the text changes
      (`searchCollectionsDismissed`).
  - ARIA combobox pattern: the box a `combobox` (`aria-autocomplete="list"`, `aria-expanded`,
    `aria-controls`), the list a `listbox` named "Collections", each an `option` named by what
    it shows ("#dry 2 samples", the last word for screen readers only), no tab stop; the focus
    stays in the box (`aria-activedescendant`, `aria-selected`).
  - The active option is outlined, options 24 px high (WCAG 2.5.8). The list has its own
    `[hidden]` rule, as every element given a `display` in the stylesheet.

### Waveform

- 7c, the waveform (`#wave-played`, `placePlayhead`, `samplz::peaks`):
  - The selected sample's waveform is drawn on a `<canvas>` in the playback bar in grey
    (`--wave-rest`), and again in the accent on a second canvas over it (`#wave-played`, clicks
    going through), cut at the playhead by `clip-path` (`placePlayhead`): the part played, from
    where the sound started (`playedFrom`: regions played alone light nothing before their
    start, in the row's small waveform too, `--played-from`).
  - Under it the time played and the length (`#wave-times`, `clockTime`: "0:01.25").
  - The canvas is drawn at the screen's real resolution, as high as the bar, out of the flow
    under the ruler in `#wave-box` (in the flow, each draw grew it).
  - `samplz::peaks` (`src/lib.rs`, shared with `samplz wave`) returns the cached peaks or
    computes and caches them. A late answer for a sample no longer selected is ignored.
  - A sample decoded for its waveform (not measured yet, or stale): `waveform::measure_telling`
    tells how far it is every 16 384 frames, as a share of the length rodio's decoder gives
    (`None` without one); the `waveform` command sends it as `waveform-progress` (`path`,
    `fraction`) once the decoding has lasted 200 ms, then every 100 ms at most.
  - The page shows it in a box in the middle of the waveform (`#wave-progress`,
    `renderWaveProgress` in `details.js`): "Analysing <name>", a `<progress>` (without a value
    when the length is unknown) and the percentage; under it, while the background pass runs,
    "Samples to analyse" and its count (`measureProgress`, kept by `library.js` from
    `measure-progress`). The bars named by their text (`aria-labelledby`), the box not a live
    region (the status line tells the pass already); gone with the waveform's answer or another
    sample selected (`drawWaveform` calls `renderWaveProgress`), an event for another path
    ignored.
  - Canvas colours go through `cssColor` (a probe element resolves the variable): a canvas
    cannot read `light-dark(…)`.
- Ruler (`#wave-ruler`, `drawRuler` in `player.js`):
  - The time above the waveform, a tick and its seconds at the first step of `rulerSteps`
    leaving the labels 64 px (0.01 s to an hour; "0.2", "1.25" under a minute, "1:05" beyond),
    four smaller ticks between (a repeated gradient).
  - Elements placed in percent, so they take the theme's colours; drawn again with the waveform
    and by `renderPlayer` (a length that changed); nothing when the length is unknown.
  - The playhead and the canvas start under it (`--ruler`).
- Zoom (`waveView`, `setWaveView` in `player.js`):
  - The wheel over the waveform zooms on the time under the pointer, which stays put; sideways
    (touchpad, or Shift) it moves along the sound, never past its ends.
  - From the keyboard (`zoomWave`, `slideWave`): + and - zoom on the regions chosen, else on the
    playhead, else on the middle; Shift+← → move by a quarter of the part shown, only when
    zoomed in. ← → bring the region chosen back in sight (`showChosenRegion`).
  - A double-click on the ruler, 0, zooming all the way out, or selecting another sample shows the
    whole sample (the part shown is kept with its sample's path).
  - Everything placed along the waveform goes through `viewPercent`: the canvas's columns, the
    ruler (finer steps when zoomed, small ticks shifted to start at a whole one), the attacks'
    marks, the region lit, the playhead (`placePlayhead`), and the pointer back to a time
    (`timeAt`); what is outside the part shown is placed past `#wave-box`'s edges, which cut
    it.
  - Zoom stops where one of the peaks the page got would be wider than 4 px (`maxPeakWidth`):
    the 1024, or a long sound's finer ones (one every 10 ms, see Waveforms), down to about 4 s
    across 1500 px; the part shown is not decoded again.
  - The playhead does not make the view follow it. The wheel is taken (`preventDefault`, a
    non-passive listener) so it does not reach the list.
- Playhead: a `<div>` over the waveform moved in CSS.
  - The audio thread sends `playback-position` every 100 ms; between, the page moves it on the
    clock (`requestAnimationFrame`) times the speed.
  - The position is in seconds of the file: the sound is wrapped in a `track_position` of its
    own, read every 20 ms, under the player's speed (`Player::get_pos` counts time played,
    wrong once the speed changes).
  - In loop mode, modulo the length. No playhead when the length is unknown.

### Playback bar

- Playback bar's height: a handle above it (`#player-resizer`) changes it by dragging, or
  with ↑ ↓, Home and End once it has the focus, the waveform taking the height (`setPlayerHeight`): never under what its controls need, nor over
  half the window (`max-block-size: 50vh`); a double-click restores its own height; kept in
  `localStorage` (`playerHeight`).
- Preview controls, in the playback bar (`#player`, `playOrPause`, `Looping`, `AudioRequest`):
  - Layout: `#player` sits above the status line, 104 px at least, about 137 px with its two
    rows of controls. Previous and next (`#previous`, `#next`, as ↑ ↓) around the round play /
    pause button (in the accent; ⏸ or ▶ as hidden text, glyphs drawn in CSS), at the left
    (`#transport-column`); the selected sample's name and, on one line, tempo, key, loop,
    length and loudness (`renderPlayer`, called by `renderInfo`); its waveform.
  - Space (`playOrPause`, as the play button): the sound playing pauses and resumes (`pause`
    command → `AudioRequest::Pause`, `Player::pause` / `play`, playhead frozen); nothing
    playing, or a one-shot played to its end, the selected sample plays from the start, or its
    regions chosen (see Regions).
  - Esc stops (selects nothing, forgets the regions); no Stop button.
  - Space works anywhere but in a text box (`isTextEntry`), but a control the keyboard is on,
    its focus shown, keeps its own keys (`keepsItsKey` in `keys.js`: Enter and Space press a
    button reached with Tab, Space ticks a box, ↑ ↓ move a slider or a list; `:focus-visible`
    tells a keyboard focus from a click's). L switches Loop.
  - Switches: LOOP, AUTO and TAPE are switches (`.toggle`, the box transparent over its label)
    in the Play row (`#player-switches`, a one-line `.knob-group`, title left, switches right)
    above the knobs, at the right of the bar; no outline, their icon and word telling them
    apart, one switched on in the accent on a tint of it and in bold. The volume knob is at the
    right (`#player-options`).
  - Autoplay off: a click on a row selects without playing and stops another sample's sound;
    arrows, Enter and Play still play; kept in `localStorage` (`autoplay`).
  - Loop on: every sample played loops until unticked (Esc leaves it); kept in `localStorage`
    (`loop`).
    - Switching it leaves the sound playing, which goes round or ends (`set_looping` →
      `AudioRequest::Looping`).
    - Every sound is wrapped in `Looping` (`src-tauri/src/looping.rs`, unit-tested), which at
      the end seeks the decoder back to the start while a shared switch is on, rather than
      keeping the sound in memory; the position tracked under it comes back to zero each round.
    - Not rodio's `build_looped`: it fixes looping when the decoder is built.
  - Volume: the slider's position is squared before rodio (`set_volume`, 0.0 to 1.0) so it acts
    evenly, and shown in decibels (40 log10 of the position). 100 by default, the file's own
    level, as a DAW plays it. Kept in `localStorage` as `volumePosition`; up to 1.5.0 it was
    `volume`, written at each launch, so that its 80, the default of then, is not read back.
  - The audio thread receives `AudioRequest::Play`, `Stop`, `Pause`, `Looping`, `Volume`,
    `Shape`, `Output` (the one chosen in Settings) or `Describe` (for the debug information), the volume applying to the sound playing and the next. It waits at most 100 ms per
    request to notice a sound's end, then sends `playback-ended` with the number the page gave
    the sound (`play`'s `id`); the page ignores the end of a sound already replaced. The thread
    is started in Tauri's `setup`, for its `AppHandle`.
  - The header holds the search box, Update when a version is found, Folders…, Settings… and
    Support; these buttons and the LOOP, AUTO and TAPE switches have an icon before their word
    (`.icon`: inline SVG in the text's colour, `aria-hidden`, the word naming the control; no
    icon font nor library).
- Pitch and tempo (`#pitch-options`, `makeKnob`, `src-tauri/src/stretch.rs`):
  - Groups: knobs in three groups (`#player-knobs`, `.knob-group`, a box of `--surface` titled
    in small capitals over a line, `.knob-head`):
    - Transpose (`role="group"`: Pitch in semitones, -24 to +24, a large 48 px knob, and Fine
      in cents, ±50, a small 32 px one beside it, lower);
    - Tempo (`role="group"`: BPM alone; TAPE sits in the Play row);
    - Vol, its title the slider's label.
  - Knob names are for screen readers only (`.for-readers` labels, tooltips giving unit and
    range); each value is written inside its ring without unit (`#pitch-value`, `#fine-value`,
    `#bpm-value`, `#volume-value`).
  - `makeKnob` in `player.js`, `.knob`: a ring (a `conic-gradient` masked by a
    `radial-gradient`, `.dial::before`) filled in the accent from rest to the value, from the
    top for Pitch and Fine (`--from: 135deg`), from 7 o'clock for the others, and a mark
    turning from 7 to 5 o'clock (`--turn`); dragged up or down (3 px a semitone, 2 px a cent, a
    pixel a BPM; the pointer free to leave it) or turned with the wheel.
  - The `<input type="range">` stays, unseen over the dial, for the keys and screen readers
    (arrows, Home, End, name, `aria-valuetext` "+7 semitones", focus drawn round the dial); its
    own sideways drag is prevented.
  - Pitch and Fine: a double-click back to 0, the value in `--signal` when not 0.
  - BPM (20 to 400): the tempo samples with a known tempo play at.
    - A double-click sets it back to each sample's own (`targetTempo` null, "—" in the empty
      ring, mark greyed, `.knob.off`, `showTargetTempo`).
    - Typed on the knob once focused, digits shown underlined inside (`typedTempo`, `.typing`),
      Enter or leaving sets them (brought into 20 to 400), Esc gives up, Backspace or Del with
      nothing typed asks for none; these keys stop at the knob (`typeTempo` in the tests'
      `helpers.js`).
  - Vol: in decibels, from -∞ to 0 (the slider's position, 0 to 100), a double-click back to 0 dB.
  - Tape off: pitch and tempo change separately through Signalsmith Stretch
    (`src-tauri/src/stretch.rs`, unit-tested):
    - a rodio source around the decoder, reading `Shape` (tempo factor and semitones, atomics
      shared with the audio thread) every block of 512 frames, so a change is heard at once;
    - a sound starts untouched; the stretcher comes in when the settings leave neutral, then
      stays for that sound; it is primed with its input latency (`seek`) and its output latency
      dropped, as Signalsmith's `exact` does, so the sound starts on time;
    - it reports a span per block (`current_span_len`): rodio reads a source's rate only at a
      span's start, and a later change of speed would be ignored
      (`player_speed_changes_while_stretched`).
  - Tape on: a varispeed (`Player::set_speed`), speed = tempo factor × 2^(semitones / 12).
  - The page works out the shape per sound (`shapeFor`, sent with `play` and by `set_playback`
    on a change) and moves the playhead at speed × tempo. A seek is divided by the player's
    speed.
  - The bar shows the tempo and key heard, the file's own in brackets ("100 BPM (120) · Bm
    (Am)").
  - Tape and Vol are remembered (`localStorage`), never Pitch, Fine nor BPM: a library heard
    out of tune at the next start would mislead.

### Regions

- Regions (`regions`, `chooseRegions`, `playChosen` in `player.js`):
  - The sound's attacks cut the waveform into regions, a dashed line before each
    (`#wave-marks`), the chosen ones lit (`#wave-region`); a sound without a clear attack is
    one region; one of unknown length has none.
  - Choosing: a click chooses a region; pressed and dragged, the neighbours too (pointer
    capture on the canvas, `regionPress`); Shift+click chooses up to the one clicked from the
    anchor (`anchor`).
  - Released, the regions chosen play alone, from the first's start to the last's end (`play`'s
    `start` and `end`), unless Autoplay is off: then the pointer chooses in silence, and what
    is heard is only ever the regions chosen (a sound that is not them stops; Space and the
    play button then play them rather than pause, `playingChosen`; the row clicked again plays
    them, `select` going through `playChosen`; tests clicking the waveform switch Autoplay back
    on).
  - Looping: a single region plays once whatever Loop says (`looping` false, no `set_looping`
    meanwhile); several go round from the first's start while Loop is on, switched live
    (`Looping::starting_at`; `heardAt` moves the playhead round).
  - Keys: ← → play the region before the first chosen or after the last (the first or last when
    none; not in a text box or on a slider); Enter, Space and the play button (once nothing
    plays, `playOrPause` → `playChosen`) play the chosen ones (the sample when none); Esc
    forgets them (`forgetRegions`); the row's play button and the inspector's Play always play
    the whole sample.
  - Pressing again:
    - a press on regions already chosen: released there, nothing changes and they play again;
      moved into another region, a new choice from the one pressed;
    - with several chosen, a press on another region (`regionPress.outside`) released there
      chooses none and stops the sound (the sample stays selected); moved, a new choice;
    - with one or none chosen, a click chooses the one clicked.
  - Dragging out: moved out of the waveform (by its top or bottom, or past an end), the press drags the regions
    chosen to another app (`dragRegions`: the native drag of `startDrag`, a file cut from the
    sample, offered as a copy).
    - The file is cut by ffmpeg (`region_file` command, library samples only →
      `samplz::region_file` → `convert::cut`: `-ss` and `-to` after `-i`, to the sample; WAV,
      24 bits for a source above 16, else 16) into `samplz/regions` in the user's cache folder
      (`dirs::cache_dir`; not the shared temporary folder, where another account could plant a
      link), named after the sample and times ("Bass 0.500-1.500.wav"), emptied at each launch
      (`clear_region_files`).
    - It is asked as soon as the press begins on the regions chosen (`prepareRegionFile`, once
      per choice).
    - The native drag itself is untested (out of WebDriver's reach).
  - Decision: no playing from the point clicked, no ← → by tenths of the sample.
  - Attacks come from `pulse::Onsets::attacks` during the waveform's decoding: steps of the
    attack envelope (5.8 ms) with a clear rise (`CLEAR_ATTACK`), where the level rises about 6
    dB over the three steps before (`LEVEL_RISE`), within 40 dB of the loudest step
    (`ATTACK_FLOOR`), 60 ms apart at least, none in the first 60 ms, over the whole sound up to
    the envelope's 20 minutes (16 384 at most, `MAX_ATTACKS`); stored as `f32` seconds in
    `waveforms.attacks` (migration 17), asked by the page after the waveform (`attacks`
    command → `samplz::attacks`, measured and cached like `peaks`). Dub echoes count as
    attacks.
  - A piece of music has about 4 or 5 a second, a mark a pixel or less when it is seen whole:
    the regions follow the zoom (`regions` in `player.js`), an attack
    cutting one only at 6 px at least from the cut before and the next kept
    (`minRegionWidth`), so that zooming in parts them again. The regions chosen are kept in
    seconds (`chosenRegion`: `start`, `end`, `anchor`), their ends always cuts, so that they
    stay chosen whatever the zoom; a press is followed in seconds too (`timeAt`,
    `sameRegion`).
  - Until migration 21 (`measured` = 8), they stopped at 64 s and at 256; the migration leaves
    the sounds of 64 s or less with fewer than 256 as they are, the others measured again.
  - In Rust a region ends in the sound itself, to the sample (`looping::Limited`, between the
    decoder and `Looping`, counted from the player's seek to the region's start), not by
    stopping the player (polled only every 100 ms). The playhead stops at the region's end
    (`playingEnd`) or goes back to their start (`playingStart`).

### Window

- Window: the page never scrolls (`overflow: hidden` on `body`); the list, the collections and
  the windows scroll inside. The header wraps its buttons in a narrow window (`flex-wrap`,
  search box at least 12rem).
  - Mac scroll bars: macOS hides them except while scrolling, so `theme.js` marks the page
    `data-platform="mac"` before the first paint and `style.css` styles `::-webkit-scrollbar`
    under it (12 px, thumb `--muted`, `--fg` under the pointer, no track): always shown and
    taking their room. Linux and Windows keep their own. Headless Chromium hides scroll bars,
    so the tests check the mark only (`mac.spec.js`, `layout.spec.js`).
  - Window size, position and maximised state are saved on closing and restored before showing
    by `tauri-plugin-window-state` (`~/.config/app.samplz.desktop/.window-state.json` on Linux,
    the system's config folder on Mac), which copes with an unplugged screen. Saved too half a
    second after the last resize or move (`save_window_state_when_still` in `main.rs`): an app
    stopped by Ctrl+C in the terminal of a `cargo run`, killed or crashed never closes, and
    started again at its old size.

### Library and folders

- Adding a folder (`add_folder`, `samplz::scan`, `#activity`):
  - A folder dropped on the window from a file manager, anywhere but on a collection, is
    scanned (`folders_among` keeps the folders among the paths; asked as the drag comes in too,
    to outline the list, `folder-drop`; a drop during a scan is refused with an error).
  - "Add a folder" in the Folders window opens the system's folder chooser
    (`tauri-plugin-dialog`, `window.__TAURI__.dialog`, `dialog:default`); the window stays
    open, lists the new folder and tells the scan's progress (`#folders-status`, its veil
    dimming the strip above the list).
  - `add_folder` scans like `samplz scan`, both through `samplz::scan` (`src/lib.rs`).
  - Progress: `samplz::scan` counts the audio files first (`count_audio_files`, reading none),
    then `index` calls back after each file; `add_folder` sends `scan-progress` events (`done`,
    `total`, at most every 100 ms), shown as a `<progress>`, without a value until the first.
  - It shows in `#activity`, a strip above the columns' names, over the waveforms' pass when
    both run (`showScan` in `library.js`): "Scanning <folder's name>…", the count and the
    percentage over the bar, 24 px high; no height when nothing runs. The list stays usable,
    hence neither dimmed nor covered. Only the name is a `role="status"`, always in the page so that it is announced; the count, ten
    times a second, is not.
  - The folder is saved and watched before the scan starts, so a change during a long scan is
    seen.
- Sample folders of other apps (`offerSampleFolders` in `library.js`,
  `samplz::sample_folders`):
  - At launch, the folders where Splice, Ableton Live, FL Studio, Logic Pro, GarageBand, Native
    Instruments, Akai MPC and Loopcloud keep their sounds (and Apple Loops), found and not
    followed yet, are offered in a window (`#found-folders`), each ticked; Add scans the ticked
    ones one after the other (`scanFolder`); those left unticked, or all after "Not now", × or
    Esc, are kept in `localStorage` (`declinedFolders`) and not offered again at launch.
  - "Detect sample folders" in the Folders window offers them all again, and says when there is
    none.
  - `sample_folders` command → `samplz::sample_folders` (`SampleFolder`: `source`, `path`),
    leaving out a candidate inside another kept, or holding one; the
    command leaves out those inside a scanned folder.
  - Candidates (`sample_folder_candidates`), from each vendor's documentation unless said:
    - Splice: `~/Splice/sounds`, the same under Documents, its plugin's
      `~/Library/Splice/Plug-in/samples` (Mac) or `AppData/Roaming/Splice/Plug-in/samples`
      (Windows), none on Linux;
    - Ableton Live: first what its settings name (`ableton_library_folders` reads each
      `Library.cfg`, `~/Library/Preferences/Ableton/Live x.x.x/` on Mac,
      `AppData/Roaming/Ableton/Live x.x.x/Preferences/` on Windows: User Library, packs'
      folder, folders added to the browser; element names as in Live 9 and 10, unconfirmed for
      Live 12), then `Ableton/User Library` and `Ableton/Factory Packs` under Music (Mac) or
      Documents (Windows), and the Core Library
      (`/Applications/Ableton Live*.app/Contents/App-Resources/Core Library`,
      `C:/ProgramData/Ableton/Live*/Resources/Core Library`);
    - FL Studio: `Documents/Image-Line/Downloads/FL Cloud Sounds`,
      `Documents/Image-Line/FL Studio`, and its packs
      (`/Applications/FL Studio*.app/Contents/Resources/FL/Data/Patches/Packs`, from a forum;
      `C:/Program Files/Image-Line/FL Studio*/Data/Patches/Packs`, deduced);
    - Apple Loops: `/Library/Audio/Apple Loops` and the user's own;
    - Logic Pro: `~/Music/Logic Pro Library.bundle` (version 12) and `EXS Factory Samples`,
      `Alchemy Samples`, `Ultrabeat Samples` under `/Library/Application Support/Logic`
      (earlier);
    - GarageBand: `/Library/Application Support/GarageBand/Instrument Library`;
    - Native Instruments: `Documents/Native Instruments` and the `… Library` folders under
      `/Users/Shared` or `C:/Users/Public/Documents` (`installed_products/*.json` not read:
      keys undocumented);
    - Akai MPC: `Documents/MPC` (from forums), `Expansions` and `Content` under `Akai/MPC` and
      `Akai/MPC 3` in `/Library/Application Support` or `C:/ProgramData`;
    - Loopcloud: `~/Library/Loopcloud/library` (Mac, from a third-party guide; no Windows path
      known).
  - None tried on a real installation: to check on a Mac.
  - Left out: Cubase (`.vstsound`), Studio One (`.soundset`), Reason (ReFills): closed
    archives; Reaper (`reaper.ini`, keys undocumented). Splice's tempo, key and tags stay in its app: the window says so.
- Live following (`src/watch.rs`, `src-tauri/src/library.rs`, `Library`):
  - While the app is open, the scanned folders are followed like `samplz watch` (catch-up at
    startup, then live; renames keep the collections; an unplugged disk is left alone).
  - Shared code in `src/watch.rs` (`roots`, `new_watcher`, `catch_up`, `handle_event`),
    reporting through a callback; the app (`src-tauri/src/library.rs`) sends `library-changed`
    after each batch, and the page searches again, keeping the selection and the sound playing.
  - The page follows one refresh at a time (`followLibrary`), counts of the left column
    included; the events met meanwhile get one refresh together, after a rest of three times
    what the last one took (ten seconds at most). GarageBand downloading its sounds made ten
    searches run at once.
  - If the selected sample left the library and is the one playing, its sound stops; one only
    left out by the search keeps playing.
  - `Library` (in `State`) holds the watcher and the watched folders, so `add_folder` watches
    at once (`update_watched`). Running `samplz watch` alongside works but is useless.
  - A failure never stops the others: a folder that cannot be watched is left out and tried
    again at the next `update_watched`, one that cannot be caught up with is still followed
    live, a change that cannot be applied is skipped.
  - On Linux, an unreadable folder below a scanned one does not fail `watch`: it comes later,
    among the events, as an error (`watch::not_followed`). Hidden folders are not reported, and
    five at most are named at once.
  - Each is kept as a problem (`Library::problem`), shown in the red error box: the page asks
    for them (`library_problems`, which empties the list) at startup, after adding or removing
    a folder, and on `library-problem`.
- Folders window ("Folders…", a `<dialog>` as wide as the window allows, up to 70 rem):
  - The scanned folders with their sample count, "(not found)" when missing, a box each
    (`setFolderEnabled` → `set_folder_enabled`).
  - Unticked, the folder stays listed, greyed and dimmed (`--muted`, `opacity: 0.8`), its
    samples still counted and followed on disk, but left out of every list, search,
    collections' counts, Similar, the background pass, `samplz list`; ticked again they are
    back at once, nothing scanned again.
  - `db::shown` is the condition every query of samples shares: not hidden with a removed
    folder, and not inside a folder switched off, whichever holds the other; worked out at each
    query, so changes on disk need nothing more.
  - `samplz folders` says "(off)", `enabled` in its JSON; no CLI command to switch one yet.
  - Not found, a folder also has "Locate…" (`locateFolder` → `locate_folder` →
    `samplz::locate_folder`): the folder chosen takes its place in `folders` and in the
    samples' paths (`db::move_folder`, the scanned folders inside it too), so the `id`s stay;
    then it is followed and caught up with. Refused when it holds less than half of the
    samples known, `catch_up` forgetting the others, and when it is in the library already or
    holds a folder that is. No CLI command yet.
  - Its new name is guessed (`samplz::renamed_folders`): the folder beside it holding the most
    of its samples, half at least, on 100 of them (`SAMPLES_LOOKED_FOR`); none when two are
    alike. Asked at launch, after the sample folders (`offerRenamedFolders`; a refusal kept in
    `localStorage`, `declinedRenames`), and offered as a "Use …" button in the window
    (`showRenamed`). Never followed without asking: beside an unplugged disk, it may be its
    backup.
  - A Remove button each, confirmed through `window.__TAURI__.dialog.ask` (`dialog:default`).
    Commands `folders` and `remove_folder` (which stops watching through
    `Library::update_watched`).
  - While the window is open, the list's keys are off.
- Dropping on a collection (`onDragDropEvent`, `add_to_collection`):
  - Rows dragged out of the list (the native drag of `startDrag`) or files from a file manager,
    dropped on a collection of the left column, are added to it.
  - The page sees the drag only through Tauri's events (`getCurrentWebview().onDragDropEvent`:
    enter, over, drop, leave), positions in physical pixels (divided by `devicePixelRatio` for
    `elementFromPoint`); each collection's `<li>` carries `data-id`, the one under the cursor
    outlined.
  - `add_to_collection` leaves out paths not in the library and reports how many (`unknown`).

### The list

- Virtual list: only the rows on screen, plus 10 above and below, are in the table
  (`drawRows`).
  - They stand between two empty `spacer` rows giving its full height.
  - Scrolling draws again only when the screen leaves the rows drawn, at most once per frame,
    keeping the rows still in range untouched (`scrollRows`: rows rebuilt or moved between a
    press and its release lost the click).
  - Rows have a fixed height (`--row-height`, 30 or 40 px after the density, measured on the
    first row shown); the bar of the selected rows is an inner shadow, not a border,
    which would change it.
  - `rowElement(index)` gives a row or `null` off screen; `ensureVisible(index)` scrolls just
    enough. Anything that changes a row goes through `rowElement`, never
    `tbody.children[index]`.
  - The header is a table of its own above the list (`#list-head`), not `position: sticky`:
    WebKitGTK drew rows over a sticky header. The rows' table gets a copy of the header's
    `<colgroup>` at startup, every width set on both, the header following the list sideways
    (`scrollLeft`).
  - Rows' events (click, star, ×, drag, right-click) are listened to once on the `<tbody>`,
    each row carrying `data-index`.
- Context bar (`#context-bar`, above the list's header; `renderContextBar` in `collections.js`,
  called by `render`):
  - The Library's view (All samples, Favorites, Unsorted, Duplicates; All samples while a
    collection or a folder is open), then the count of the samples listed ("12 samples").
  - Then what narrows the list as chips (`filterChip`): the view (Favorites, Unsorted,
    Duplicates: the first chip, its × back to All samples, `openView("all")`,
    `.filter-chip.view`); the open collection after its colour's dot, its × closing it
    (`openCollection(null)`; redrawn with the collections); the open folder, its × closing it;
    and each word of the search box written
    as typed ("bpm:120", "#kick", so that the chips teach the box's writing), its × taking it
    out (`setSearchWords`).
  - Clear goes back to All samples and empties the box.
  - At the right the hints ("↑↓ browse · space play…"), which give way first in a narrow
    window.
  - Not done: the design's empty state ("No samples match").
- Collections column: for each sample, the collections holding it, each after its colour's dot.
  - `search` gives each sample's collection `id`s (`SampleInfo::collections`); the page takes
    names and colours from its `collections` list, so a colour change needs no new search.
  - After adding to, removing from or deleting a collection, the list is refreshed
    (`refresh({ stopIfGone: false })`, selection and scroll kept).
- Sorting: a click on a column header sorts the list, a second click reverses it (▲/▼).
  - Done in the page (`sortSamples`), kept across searches and refreshes; with no column
    chosen, the database's order (by path).
  - Natural order, case ignored (`Intl.Collator` with `numeric`). Missing values stay last
    whichever the direction; equal values fall back to the path.
- Rows:
  - A play button (`td.play`: plays or stops that sample, the selection left as it is; two bars
    in the accent while it plays, `tr.playing`, its name in the accent too).
  - The small waveform (`td.wave`, `miniWaveCell`): 46 bars, each the loudest of its stretch of
    the cached peaks, asked of Rust for the rows drawn in one go, `mini_waveforms` →
    `waveform::bars`, nothing decoded; kept by path in the page, those not measured yet asked
    again after a refresh; SVG coloured by the stylesheet, a grey shape and the same in the
    accent over it, cut by `clip-path` to the part played, `--played`, moved by
    `trackPlayedRow`.
  - The name in 500, the numbers in Geist Mono, the ★ at the row's end.
  - A row is 30 px (compact) or 40 px (comfortable, Settings › Display › Rows; `data-density`
    on the page, applied by `theme.js` before the first paint, the virtual list measuring a row
    again), with a fine line under it drawn as a background gradient (a border gives half-pixel
    heights).
  - No lines between columns, every row on the same background; selected rows
    in the accent at 18 % with a 3 px bar at their left edge, the current one at 30 %
    (`tr.focus`); the pointer over a row lightens it.
  - The header in small capitals of the mono face, the column sorted in the text's colour.
  - At the first launch only Play, Waveform, Name, Length, BPM, Key, Type, Added, Collections and ★
    are shown (`defaultHidden`), Name taking the rest, at least 160 px; the others are a
    right-click on the header away (the interface's tests show them all but Rate, Bits, Size
    and Added, `helpers.js`, so that the table fits the tests' window; `columns.spec.js` shows
    them).
- Column widths: the table has a fixed layout (`table-layout: fixed`), its widths come from the
  `<col>` elements.
  - Columns in this order: play button and waveform (fixed widths), Name, Match (Similar only),
    Length, BPM, Key, Loop, Type, LUFS, RMS, Crest, Ch (channels), Codec, Rate ("44.1 kHz"),
    Bits, Size, Added, Collections, Folder, ★, then the × in a collection.
  - A handle on the right edge of every header changes the width by dragging (pointer capture;
    a click on it does not sort). A short line shows it (`th .resizer`), thicker and in the
    accent under the pointer.
  - A double-click fits the column to its widest content, header included (`contentWidth`:
    every sample's cell of that column built in an out-of-sight table, `table.measure`, laid
    out once with automatic widths, each cell with a transparent border of 1 px; capped at 1000
    px, `maxFittedWidth`; the defaults, Collections 200 px, are only first widths).
  - Folder takes the rest, at least its own width (its handle sets that least width, never
    under 120 px, `minFolderWidth`; widened past the list's edge, the list scrolls sideways); ★
    and × have fixed widths; Collections is narrowed like any other column, its names ending
    with an ellipsis.
  - When the widths plus Folder's minimum do not fit, the table grows wider than the list,
    which scrolls sideways. `applyColumnWidths` sets the tables' `width` in pixels (the larger
    of the list's width and what the columns need), recomputed on window resize and folding:
    WebKit ignores `min-width` on a fixed-layout table.
  - The virtual list's spacer rows span exactly the columns shown, counted on the header (one
    more makes a phantom column).
  - Widths are never shrunk to fit; kept in `localStorage` (`columnWidths`, Folder's least
    width with them).
  - Outside a collection the × column's `<col>` is taken out of the tables: WebKit treats a
    zero-width `<col>` as automatic.
  - Text too long for its cell ends with an ellipsis.
  - Every row has a background of its own (`--bg`): WebKitGTK smooths text without one differently.
- Hiding columns: a right-click on the list's header opens a menu of the columns, each with a ✓
  when shown (`openColumnMenu`, it stays open to switch several), and "Show all columns".
  - Name is always shown; with Folder hidden, Name takes the rest, at least 160 px, until it is
    given a width by hand (`nameWidthChosen`, in `localStorage`): the last column that can be
    resized then takes the rest (`restColumn`). Its handle was hidden meanwhile until 1.4.0:
    held at 160 px by wide columns beside it, Name could not be widened.
  - Kept in `localStorage` (`hiddenColumns`), with the columns the choice was made among
    (`knownColumns`): a column added since starts as at a first launch, hidden when
    `defaultHidden` has it.
  - A hidden column's `<col>` is taken out of both tables like the × one (`applyColumns`), and
    `buildRow` makes no cell for it.
- Visual feedback: after adding samples to a collection (menu or drop), their rows and the
  collection flash; after the inspector's box, the rows and its bar (`flash` in `details.js`, a CSS
  animation from the waveform colour back to the element's background).
  - Adding to or taking out of a collection is also told in a toast (`showToast` in `base.js`,
    `#toast`: "Added 3 samples to keepers", 2.2 s), in inverse video, sliding in, centred 2 rem
    above the playback bar, whose top it measures each time; the status line keeps the message
    too.
- Multiple selection:
  - Click selects one row, Ctrl/Cmd+click adds or takes out a row, Shift+click and Shift+↑↓
    select from the anchor (the last row clicked without Shift) to the row, Ctrl/Cmd+A selects
    every sample of the list, rows off screen included (`selectAll`, no sound; in a text box it
    selects the text).
  - No text of the page can be selected (`user-select: none` on `body`, prefixed for WebKitGTK;
    text boxes and error messages excepted), so that Shift+click selects rows, not text.
  - The page keeps `selected` (the current row: played, waveform shown, in a stronger tint than
    the others selected), `selectedPaths` (paths, so that a refresh keeps the selection) and `anchor`.
  - The inspector's collections (those holding some of the selection), Ctrl+D (all become favorites,
    unless all already are), the collection commands and Del act on the whole selection; a
    row's ★ and its × in a collection act on that row only.
  - Dragging a selected row drags the whole selection to the DAW (the drag image says how
    many); dragging a row outside the selection drags that row alone. A right-click inside the
    selection keeps it.
  - `add_to_named` and `set_favorite` take a list of paths and work in one
    transaction.
- Favorites: a ★/☆ column at the end of each row (a click toggles it without selecting nor
  playing), Ctrl+D / Cmd+D, or F (not in a text box), toggles the selected sample, and
  Favorites in the left column's Library shows them only (`search` command's `favorites`).
  - Command `set_favorite`. With the filter on, a sample no longer a favorite stays in the list
    until the next search.

### Left column

- Left column (`#collections`, `#sidebar`: sections titled in small capitals of the mono face,
  the whole column scrolling): Library, Collections, Folders (see Folders tree), Type, Format.
  - Library (`renderLibrary`, `openView`): All samples, Favorites, Unsorted and Duplicates (see
    Duplicates), each with its count (`library_counts` command → `samplz::query::counts`: the
    samples shown, the favorites, those in no collection, those of each family;
    `loadLibraryCounts`, after a favorite or a collection changes).
    - One of them or a collection is open in the list, never two (`libraryView`,
      `currentCollection`: the favorites' filter does not apply within a collection).
    - Unsorted is filtered in the page, after `search` or `similar` (`viewFilters`; Similar's
      references kept at the head).
    - Not done: the design's Recently played.
  - Collections: a tree, each with its number of samples, those inside it counted once; a click
    opens one in the list with those inside it (the search box applies within it).
    - Drawn by `renderCollections` (`childrenOf`, `collectionsInOrder` in `collections.js`, from
      each one's `parent_id`): siblings by name, each `li` indented by `--depth`, a fold arrow
      first (`.fold`, for the pointer only, `aria-hidden`: the `li`, itself a button, carries
      `aria-expanded`; `.leaf`, hidden, keeps the names aligned), folded ones kept in `localStorage` (`foldedCollections`); ← and →
      on a collection fold and unfold it. Not the ARIA tree pattern of the folders: each line
      stays a button of the `group`, Tab going through them.
    - One whose `#name` is in the search box is underlined (`.searched`).
    - Its menu (right-click, Shift+F10, `openCollectionMenu`): Export to…, Rename…, New
      collection inside… (`newInsideButton`, a box as Rename's; at the top only), Move to…
      (`openMoveMenu`, for a collection holding none: the top and the other collections at the
      top, its place now greyed; `canGoInside`, as `db::Tree::can_hold`, which
      `create_collection`, `move_collection` and `collection_by_name` go through), Add to the
      search (`toggleSearchedCollection`: `#searchName` in the box, so that collections
      combine), Delete… (the keyboard's way, the × being for the pointer), then the colours.
    - Dragged with the pointer (`dragToNest`: pointer capture, 5 px before it counts, the click
      after the release swallowed) onto another collection, it goes inside; onto the section's
      title (`#collections-title`), back to the top; the same rule as Move to…. Within the
      page: rows dragged to the DAW go through the system (`startDrag`), which a collection
      does not.
    - Deleting one asks first, saying how many go with it (`db::delete_collection` returns it).
    - The section's "+" opens a box to name a new one (`#new-collection`, hidden otherwise):
      Enter creates it, Esc gives up, leaving the box creates it if a name was typed (a name
      refused is not asked again on leaving).
    - The new collection is not opened, so that samples of the list can be dragged onto it at
      once; its × shows under the pointer.
    - Renaming: "Rename…" in its right-click menu, under "Export to…", turns into a box holding
      its name (`collectionRenameButton` in `collections.js`); Enter renames
      (`rename_collection` → `db::rename_collection`: normalised as at its creation, a name a
      sibling has refused, the box then kept; samples, colour and those inside it stay), Esc closes
      the menu. F2 on a collection opens the menu on that box, stopped there so that the list's
      F2 does not edit its row's tempo; the focus comes back to the collection after.
  - Type (`renderTypes`): the families the library holds, each with its count and a dot of its
    colour (`familyColor`: a hue per family, `oklch`, deeper on the light theme).
    - A click puts `type:family` in the search box in place of any other `type:` word
      (`searchType`), again takes it out; the family searched is marked.
    - The subtypes (about 120) stay in the type picker, opened by the section's "…" button, and
      in the search (`type:kick`).
  - Format (`renderFormats` in `collections.js`, `#format-list`): the extensions the library
    holds, upper case ("WAV", "RX2"), most used first then by name, each with its count
    (`library_counts`' `extensions`, `query::extension_of`: `aif` and `aiff` apart).
    - A click puts `ext:wav` in the search box in place of any other `ext:` word
      (`searchFormat`), again takes it out; the one searched, clicked or typed, is marked
      (redrawn with the types after each search, `updateTypeFilterButton`).
  - Counts: every count of the left column follows the list, each section's own filter included
    (a decision taken).
    - `facets` command → `query::facets`, asked by `fetchSamples` beside each search or Similar
      (`loadFacets` in `keys.js`, an answer overtaken by a newer search dropped; `facets` and
      `countsNow` in `collections.js`), and asked again when the library changes without a new
      search (`refreshFacets`, from `loadLibraryCounts`: a favorite, a collection's samples).
    - Each view of the Library, collection, folder (with those below it), family and
      extension counts the samples listed now that are in it (a collection those of the ones
      inside it too, once: `db::collections_up`), every filter applied: the search box
      with its `type:`, `ext:`, `#name` and others, Favorites, the open view (`query::in_view`),
      collection or folder; with `ext:mp3`, WAV counts none, and with a collection open, the
      other collections and the folders count its samples only.
    - One query of the database, the filters it cannot apply then applied in Rust.
    - The items stay those of the whole library (`library_counts`, `collections`,
      `folder_tree`), Type in its fixed order,
      Format by its counts now.
    - One at 0 is greyed (`.none`: `--muted` in the sections and the tree, `.folder-row.none`,
      4.5:1 kept), its count shown as `NO_COUNT` (`base.js`,
      through `countText`, now ""; every count of 0 in the left column, heard by screen readers
      as "no samples", `forReaders`; the tests read its value from `base.js`, `NO_COUNT` in `helpers.js`),
      and stays, so that nothing vanishes under the pointer.
  - Row menu: a right-click on a row selects it without playing and opens a menu
    (`#context-menu`, built in the page).
    - Add to a collection: those already holding the sample shown with ✓, greyed and not
      clickable, with a × that takes the selection out (`collections_holding` command, which
      returns the collections holding **all** the given samples; a big selection is asked by
      parts of 10 000, SQLite taking at most 32 766 values per query).
    - Add to a new collection named in the menu. Adding, × and a new collection keep the menu
      open and redraw it; only a click elsewhere or Esc closes it.
    - The menu waits for `collections_holding` before showing, and Esc or a press elsewhere
      meanwhile cancels it: each opening is numbered in `menuOpening`, which closing moves on.
    - In an open collection, remove from it.
  - File actions of the row menu (an explicit action, see the design decisions):
    - "Rename file…" (one sample: the button turns into a box holding the name without its
      extension, which is kept; `rename_sample`).
    - "Move file(s) to the trash…" (the selection, always asked first, whatever the Settings
      checkbox says; `trash_samples` → `samplz::trash_sample`: the `trash` crate sends the file
      to the system's trash, with its original path to put it back; the row is forgotten, so
      collections and favorite are lost even if the file is put back).
    - "Move file(s) to folder…" (the selection, into a folder picked with the system's chooser,
      which must be inside a scanned folder, so that the samples stay followed; `move_samples`,
      stops at the first failure).
    - Both moves go through `samplz::move_sample`: never overwrites, copies then removes
      between two disks (`ErrorKind::CrossesDevices`), and moves the database row with
      `db::rename`, keeping the `id` hence collections, favorite and waveform; the folder
      watcher then finds the row already moved. The page follows the new paths (`pathsChanged`:
      selection and sound playing kept).
  - Removing from a collection: Del (Backspace on a Mac keyboard), when the focus is not in a
    text box, also removes from the open collection, and so does the × at the end of each row
    (that row's sample, selected or not); the list is then refreshed keeping the selection, the
    sound playing on (`refresh({ stopIfGone: false })`).
    - Removing is not confirmed (only links go); deleting a collection (× or Delete…) is.
    - Commands `collections`, `create_collection`, `delete_collection`, `add_to_collection`,
      `remove_from_collection`; `search` takes the open `collection`. On the command
      line `samplz add`, `remove` and `collections`; none to rename or delete one yet.
  - Folding and width: the column folds into a thin strip (‹ / › button, Ctrl+B / Cmd+B),
    remembered in `localStorage`.
    - Its width changes by dragging its right edge (`#collections-resizer`, 120 px to half the
      window, double-click for the default 13rem), or with ← →, Home and End once it has the
      focus, remembered in `localStorage`
      (`collectionsWidth`); a name too long ends with an ellipsis and shows whole in its
      tooltip.
- Folders tree (`#folder-tree`, `ui/tree.js`, the left column's section between Collections and
  Type):
  - The scanned folders and, below each, every folder holding samples shown, each with how many
    it and the folders below hold (`folder_tree` command → `samplz::folder_tree`: worked out
    from the samples' paths, nothing read on disk but whether the scanned folders are there; a
    folder scanned inside another is a folder like the others there; asked with the counts,
    `loadLibraryCounts`, hence after every change).
  - Folded at first, a folder's arrow unfolding it (`expandedFolders` in `localStorage`; the
    arrow, as a collection's, is `chevron` of `base.js`, an SVG chevron pointing right and
    turned down while unfolded, `aria-expanded="true"`: the glyphs "▸" "▾" read as a dot at
    1em); a
    folder holding nothing but one folder shares its line ("Future Loops · Dub",
    `folderLines`), the line opening the deepest; a scanned folder not on disk says "not
    found", one switched off is greyed, says "off" and cannot be opened.
  - Scanned folders named alike (case ignored) are told apart by as many folders above them as
    it takes, after a dash ("samples — Splice", "samples — a/Packs"; `rootNames`, worked out at
    each drawing, nothing stored), in the tree and the open folder's chip (`folderName`); the
    full path stays in the tooltip. Not yet a name of one's choosing (TODO: a `label` column).
  - A click on a folder's line opens it in the list, the folders below included, as a
    collection (`openFolder` in `tree.js`, `currentFolder` in `collections.js`): one of the
    Library's views, a collection or a folder is open, never two; its chip in the context bar
    closes it, Clear too.
  - `search` and `similar` are sent `folder` only then (`query::Filters`, which gathers the
    text, the favorites, the collection and the folder; whole folder names compared,
    `Path::starts_with`, after the SQL query like `bpm:`), so that the search box, the filters
    and Similar apply within it; the open folder gone from the tree (removed, emptied), the
    whole library is shown again.
  - A right-click: Show in Finder / file manager (`reveal`) and Export to… (`exportSamples`).
  - No dropping rows onto a folder: files are never moved without an explicit action (the row
    menu's "Move file(s) to folder…").
  - The section folds with the arrow in its title (`foldersFolded`).
  - The ARIA tree pattern: `role="tree"`, each folder a `treeitem` (`aria-level`,
    `aria-expanded`, `aria-selected` on the open one, `aria-disabled` when switched off), its
    line, `.folder-row`, being the item: the `<li>` is `role="none"` and the folders inside it
    a `group` next to the line, which owns it (`aria-owns`, as the WAI-ARIA navigation tree),
    so that an item's name is its own line, "lib 50 samples" (`aria-owns` not tried with
    VoiceOver).
  - Keys: one folder only takes the focus from Tab (`focusedFolder`), ↑ ↓ go from a folder to
    the next, → unfolds then goes in, ← folds then goes to the folder above, Home and End,
    Enter or Space opens; these keys stop in the tree (`stopPropagation`); the focus is drawn
    on the folder's line, which holds it.

### Files

- Support (samplz is free; a decision taken: a Ko-fi page, `https://ko-fi.com/nicod_`, also in
  `.github/FUNDING.yml` and the README):
  - The header's last button (`#support`, a heart in the accent) and Settings › About's
    (`#about-support`), with About's link to the source code (`#about-source`, a `button.link`,
    24 px high), open their page in the system's browser (`openWebPage` in `settings.js` →
    `open_web_page`: `open` on Mac, `xdg-open` on Linux, `explorer` on Windows).
  - The page names the page, `"support"` or `"source"`, never an address: Rust holds them
    (`WEB_PAGES` in `src-tauri/src/main.rs`), so that the page cannot open anything else. No
    plugin (`tauri-plugin-opener` would do the same).
- Copy path (row menu, under Show in…; `copyChosenPaths` in `menus.js`): the selection's paths
  to the clipboard, one per line, told in a toast.
  - `navigator.clipboard.writeText`, else a text box selected and `execCommand("copy")`; no
    Rust command nor clipboard plugin. Tried in Chromium only: to check in WebKitGTK and on the
    Mac.
- Show in Finder / file manager (row menu, the selection; `reveal`):
  - `open -R` on Mac.
  - On Linux the freedesktop `org.freedesktop.FileManager1.ShowItems` D-Bus method through
    `gdbus` (part of GLib; Nautilus, Dolphin, Nemo answer it), with the files as `file://` URIs
    percent-encoded byte by byte (`file_uri`, unit-tested), and the first file's folder opened
    with `xdg-open` when nothing answers.
  - On Windows `explorer /select`, which selects the first file only.
  - No crate added: `tauri-plugin-opener` would do the same.
- Export: "Export to…" at the top of a collection's right-click menu (left column, inspector)
  copies all its samples, whatever the list shows, those of the collections inside it into
  folders of their names, made when missing (`export_collection` →
  `samplz::export_collection`); a folder's (`exportSamples` asks `search` for them) and
  "Export file(s) to…" in the row menu the
  selection (`exportPaths`), into a folder picked with the system's chooser.
  - `export_samples` (samples of the library only, as the other commands on files: any other
    path counts as not copied) → `samplz::export_samples`: copies, flat, the originals never
    moved.
  - Nothing overwritten: a file of the same name and size already there is left and counted as
    already there (an export done again copies nothing twice), a different one of the same name
    leaves the copy numbered ("kick 2.wav").
  - Written under a hidden `.name.part` then renamed, so that a folder of the library never
    shows a half-copied file.
  - A file that cannot be copied does not stop the others, and the first reason is shown with
    how many failed.
  - The copies are plain files: collections stay in the database, and a destination
    inside a scanned folder makes them new samples.
- Conversion: "Convert file(s)…" in the row menu (the selection; greyed when ffmpeg is not
  found) opens a window (`#convert`).
  - The format: WAV, AIFF, FLAC, MP3, OGG Vorbis, only those the ffmpeg found can write
    (`convert_formats` → `convert::formats`, from the encoders `ffmpeg -encoders` lists,
    `ENCODERS`; MP3 needs `libmp3lame` and OGG `libvorbis`, which a build may leave out,
    Homebrew's having no libvorbis); the others greyed, "OGG Vorbis (ffmpeg has no libvorbis)",
    a format remembered that cannot be written replaced by the first that can
    (`offerConvertFormats`); the tests skip a file whose encoder ffmpeg lacks,
    `test_support::encode`, as they skip without ffmpeg.
  - Its settings (bit depth 16, 24 or as the original for the lossless ones, MP3 bit rate, OGG
    quality) and "Mix down to mono", offered only when a selected sample is stereo (or of
    unknown channels); in a mixed selection the mono ones are only converted.
  - The choices are remembered in `localStorage` (`convertOptions`).
  - `convert_samples` → `samplz::convert_sample` writes a copy next to each original, which is
    kept (same name, the new extension, " mono" when mixed down; never overwrites), and adds it
    to the library in the original's collections.
  - The encoding is done by **ffmpeg**, a separate program (`src/convert.rs`: `SAMPLZ_FFMPEG`,
    else the `samplz-ffmpeg` bundled next to the app's program, else `ffmpeg` in the `PATH`,
    then in `/opt/homebrew/bin`, `/usr/local/bin` and `/opt/local/bin`, since an app opened
    from the Finder or the Dock gets a minimal `PATH`; written to a hidden
    `.name.ext.<unique>.part` the folder watcher ignores, then renamed): every format, and no
    sound held in samplz's memory.
  - The packages bundle an LGPL, audio-only ffmpeg as a Tauri sidecar (`externalBin`), signed
    with the app on Mac (step 11).

### Background pass

- Background waveforms: a thread of `Library` computes every missing or stale waveform
  (`samplz::update_waveform`, shared with `samplz waveforms`).
  - It runs after the startup catch-up, after each batch of changes on disk, after
    `add_folder`, and after a folder is located, removed or switched on or off (the pass running then
    leaves its samples out of what is left to measure, and of its total).
  - A wake-up during a pass makes it list again what is left to measure (those gone through are
    not tried twice), so its total follows the library at once.
  - Unreadable files are tried again at each pass (nothing is cached for them).
  - A pass first lists the samples to measure (`samplz::waveforms_to_compute`: a stat per
    sample and one query; listings are spaced by ten times what the last one took, `Listing`),
    then sends `measure-progress` events (`done`, `total`, at most every 250
    ms, and `done == total` at the end), once it has lasted a second, so that the unreadable
    files tried again do not make it flash; the page shows them in the strip above the list
    (`#measuring` in `#activity`, "Analysing your samples…", the count and the percentage
    over a `<progress>` as wide as the list).
  - The page's `waveform` command still computes a waveform not ready yet; both may compute the
    same one, harmlessly (`INSERT OR REPLACE`).

### Look

- Colours: the Settings window lists the palette (colour picker, name, ✎, ×; "+ Add colour").
  - A name is read only until its ✎ is pressed (`editColorName`: Enter or leaving the box
    saves, Esc puts it back without closing the window), a new colour's name opens ready to
    edit; each change saved at once (`change` events).
  - A new colour takes the hue farthest from the palette's and a name after its hue and
    lightness (`colorName`: "Lime", "Dark teal", "Grey 2"); a name still automatic follows the
    colour when it changes (`isAutomaticName`), one typed by hand stays.
  - Deleting a colour asks first (unless turned off in Settings), saying how many collections
    use it.
  - A right-click on a collection (left column, inspector) opens its menu, the palette's colours
    plus "No colour" under its own items (`openColorMenu`, in `#context-menu`).
  - Shown as a chip's colour in the inspector (text black or white after the colour's
    brightness, `textOn`) and a dot before a collection (left column, row menu, Collections
    column). No tint on whole rows: a sample in collections of several colours would show only
    one (a decision taken).
  - The page keeps `palette`. Commands `colors`, `add_color`, `update_color`, `color_usage`,
    `delete_color`, `set_collection_color`; `collections` gives each one's `color_id`.
  - While the Settings window is open, the list's keys are off.
- Themes: every colour of `ui/style.css` comes from variables of `:root`, each written
  `light-dark(light, dark)`.
  - System (no `data-theme`) follows the computer, Light and Dark (Settings, `data-theme`
    `light` or `dark`) only set `color-scheme`, which picks one or the other; the colours are
    those of the design made beforehand (`Stash sample manager prototype/`, kept out of the
    repository), light ones made after its dark ones.
  - One accent, `--wave` (`#f2b54a` dark, `#a86a00` light, deepened to keep 3:1 on the light
    background), or a hue chosen in Settings › Display › Accent (`setAccent` in `settings.js`:
    eight swatches, Amber the default; `data-accent` and `--accent-hue` on the page, kept in
    `localStorage` as `accent`, applied by `theme.js` before the first paint).
    - `--wave` is then `oklch` at the amber's lightness on each theme (0.56 light, 0.82 dark),
      only the hue changing, so that the contrast holds whatever the hue; `cssColor` reads such
      a colour by painting a pixel, the computed value being `oklch(…)`, not `rgb(…)`; the logo
      keeps its amber.
  - `--signal` is the same accent, for what is switched on; `--selected` is the accent at 15 %
    over the background (the regions chosen on the waveform, the type picker's open family, the
    suggestion chosen under the search box, the Settings' tab shown; the list's selected rows
    have their own mix, at 18 %); `--surface` the side columns
    and windows, `--header` the header, the list's header and the playback bar, `--field` text
    boxes; `--hover`, `--signal-soft`, `--button`, `--button-hover` derived with
    `color-mix`.
  - Contrast against WCAG: text 4.5 on the background, the surfaces and the selection, muted
    text 4.5, the accent 3.
  - The choice is kept in `localStorage` (`theme`) and applied before the first paint by
    `ui/theme.js`; an unknown value falls back to System.
  - Fonts: Geist (interface, 13 px) and Geist Mono (`--font-mono`, numbers and small labels),
    from Fontsource's packages, in `ui/fonts/` as woff2 (latin and latin-ext, 400 to 600, mono
    400, 500 and 700: the left column's titles; version 5.3.0 of `@fontsource/geist` and
    `@fontsource/geist-mono`), with their OFL licences; anything else falls back to the
    system's font.
  - The header (48 px): the app's name and its logo (the five bars of
    `src-tauri/icons/icon-samplz.svg`, inline), as wide as the collections column
    (`--collections-width`, set on the page by `setCollectionsWidth`), the search box with its
    `/` hint (the key goes to it, its text selected), then at the right end
    Update when a version is found, Folders…, Settings… and Support.
- Focus: nothing is styled on `:focus` (`outline: none`, no border nor background of its own).
  - `:focus-visible` gets a 2 px line in the accent, 1 px off, for every control alike: a text
    box always (it matches whenever focused), a button, a slider or a switch only when reached
    with the keys.
  - A window opening gives the focus to its ×, its first control (but Convert to its format, and the sample
    folders found to Add), so that the keyboard starts
    inside it, but without the line (`openDialog` in `base.js`, which every window opens
    through: the class `opened`, taken off when the focus leaves the ×); come back to with the
    keys, it is outlined like any button.
  - The list (`main`), focused only to get the keys, shows nothing; a tempo or a key being
    edited keeps its own inner line, the cell cutting anything drawn outside it.
- Spacing: most paddings, margins and gaps of `ui/style.css` come from the `--space-1` …
  `--space-12` variables of `:root` (named after tenths of a rem: 0.1, 0.2, 0.3, 0.4, 0.6, 0.8,
  1.2 rem); some, in the inspector and the left column mostly, are still raw pixels. Use the
  scale for any new spacing rather than a new value.
  - Sides are written as logical properties: `margin-inline-start`, `padding-block-end`,
    `border-inline-end`, `text-align: start`, and `padding-block` / `padding-inline` rather
    than a four-value shorthand, never `-left`, `-right`, `-top` or `-bottom` (in JavaScript
    too: `paddingInlineStart`), offsets as `inset-inline-start`, `inset-block-end`, never
    `left` or `bottom`, and sizes as `inline-size`, `block-size`, `min-inline-size`,
    `max-block-size`, never `width` or `height`.
  - The stylesheet carries few comments: why a rule is as it is is written in this
    file.
  - What stays physical, on purpose: `background-position: left bottom` on the ruler, which has
    no logical form the web views know, and `right center` on the columns' handles; and the positions the scripts set (`style.left` of the
    playhead, the regions, the ruler's labels and a menu, `style.top` of a menu, `style.bottom` of the toast), which are
    places on the screen or along a time axis, not sides of a text.
  - The inspector's chips and its input are siblings in `#collection-bar`, so that one gap separates them
    all; only the chips are replaced when the selection changes (moving the input would take
    the focus from it).

### Analysis

- Tempo and key (`src/analysis.rs`, unit-tested: `cargo test -p samplz --lib analysis`):
  - From the file name, in the two conventions of sample packs ("Djembe 100BPM D#m",
    "YCE_120_Gm_Horns": a bare number right before a key), else from the file's ACID chunk
    (`src/acid.rs`, unit-tested: its length in beats × 60 ÷ the length, shown without "≈",
    tooltip "From the file"; its root note for the key, a note without major or minor), else
    the tempo from the length when a loop's length gives a whole tempo (60 × beats ÷ seconds
    for 4 to 128 beats, between 70 and 180, nearest 120).
  - A one-shot (by hand, its chunk or its words) gets no tempo from its length; a sample
    nothing describes keeps it, and that tempo makes it a guessed loop (`db::search`).
  - A lone letter is a key only next to a tempo ("Kick_A" is not in A) or with a quality
    ("Cmaj", "F#m"); the note's letter must be upper case, and an upper-case "M" alone is no
    quality ("DM", a pack's initials; "CM" written for major and minor alike). Keys in sharps
    ("A#m" for "Bbm").
  - Camelot (Settings › Display › Keys, `keyNotation` in `localStorage`):
    - Keys shown as on Camelot's wheel ("8A" for Am, "8B" for C), a conversion at display only
      (`keyText` in `base.js`: the Key cell, the note in its tooltip, the inspector, the
      playback bar, the box editing a key, and the sort by Key, which then goes round the
      fifths); stored and searched in sharps.
    - Typed, a Camelot key is understood whatever the setting (`analysis::camelot_key`, through
      `normalize_key`: the Key cell, `key:8A`, `samplz search`); never read from a file name,
      where "1A" or "2B" number variants; a root note without major or minor (ACID chunk) shows
      as a major key.
  - Worked out at each search (`db::search` fills `SampleInfo::bpm`, `bpm_source` "name",
    "file", "length", "sound" or "manual", `key`), not stored: a renamed file needs nothing;
    the ACID chunk is read with the file (`read_info`, chunk headers only, never the sound) and
    kept in `files`.
  - The chunk's own tempo field is not used: it is nearly always 120 whatever the sample, while
    beats ÷ length gives the tempo. Splice's samples carry no such chunk: their tempo, key and
    tags stay in the Splice app.
  - Set by hand: a double-click on a BPM or Key cell edits it, for the whole selection when the
    row is in it:
    - Enter or leaving the box saves, Esc cancels; a value refused after Enter keeps the box
      open, outlined in `--error` red, the reason in its tooltip and the status line; refused
      on leaving the box, the old value comes back.
    - Empty or `-` means none, to silence a wrong guess; back to automatic through the row
      menu, "Automatic" at the top of Detect BPM… and "Automatic key", `"auto"` for `set_tempo`
      and `set_key`.
    - A click on these cells (and on Loop and Type) selects the row and, with Autoplay, plays
      it only after `doubleClickDelay` (400 ms, GTK's double-click time) if no second click
      came, so that editing stays silent. The second click of the double-click does nothing
      (`event.detail`); elsewhere quick clicks on a row still retrigger the sound, like a pad.
    - On a row of a multiple selection, such a click reduces the selection to the row only
      after the same delay, so that an edit reaches the whole selection.
    - Stored in `files.bpm` and `files.key` (migration 5): NULL automatic, 0 and '' none;
      commands `set_tempo` (20 to 400) and `set_key` (any spelling, kept in sharps).
    - The edit box has no border nor vertical padding: a taller row would break the virtual
      list's fixed height.
    - A `library-changed` event while a cell is edited or the type picker is open waits for the
      edit to end (`refreshWaiting`, `refreshIfWaiting`): drawing the rows again would close
      the box.
  - Columns BPM ("≈ 100" muted for an estimate) and Key, sortable and resizable.
  - Search filters `bpm:120`, `bpm:118-124` (either order, 20 to 400 like a tempo set by hand:
    `analysis::MANUAL_TEMPOS`), `key:Am` (any spelling: `key:bbm`), applied after the SQL query
    by `samplz::query` (`Query::keeps`), which the interface's `search` command and
    `samplz search` share.
- Duplicates: the samples that are the same sound under another name or in another folder.
  - `db::sound_print`: FNV-1a (64 bits, written by hand: no crate, and `DefaultHasher` is not
    promised to stay the same) over the waveform's peaks as stored and the length to the
    millisecond, kept in `waveforms.sound` (migration 18, indexed; worked out by the migration
    itself for the waveforms already saved, then by `save_waveform`).
  - The peaks rather than the file's bytes: the same sound often differs only by its metadata.
    A lossy copy has other peaks: another sound.
  - `db::search` gives each sample its `duplicate` (`SampleInfo`): the print in hexadecimal
    when another sample **shown** has the same one (a twin in a folder switched off does not
    count), else `None`. Searched with `dup:yes` / `dup:no` (`Query::duplicate`), counted by
    `library_counts` (`Counts::duplicates`).
  - In the page: Duplicates in the left column's Library, a view filtered in the page like
    Unsorted (`viewFilters`, `inView` in `keys.js`):
    - The samples of one sound one under the other (in the order their first one came) with a
      line under the last of each (`group-end`, thinner than the references') while no column sorts the
      list.
    - Each has its folder under its name (`nameCell`, `.where`), the rows 46 px high for it
      (`data-view="duplicates"` on the page, set by `render`, the virtual list measuring a row
      again).
  - Nothing is deleted for the user (files are only touched on an explicit action): the row
    menu trashes the copies.
  - Not done: naming a sample's twins in the inspector, a "keep one" action,
    `samplz duplicates` on the command line (`samplz search dup:yes` lists them, ungrouped).
- Timbre (`src/timbre.rs`, unit-tested), to find samples that sound alike (`samplz similar`,
  and Similar in the interface):
  - Fed during the waveform's decoding, like the pulse, by frames of 2048 samples overlapping
    by half, the first 64 s only; on each frame not silent (-60 dBFS), 12 MFCC (32 mel bands,
    40 Hz to 16 kHz, the first coefficient, the level, left out), the spectral centroid (log2
    of Hz) and the flatness.
  - The fingerprint is their means and standard deviations, the attack (to 3 dB of the loudest
    frame) and the length, 30 `f32` in `waveforms.timbre` (120 bytes; migration 14).
  - Floors in the logarithms are relative to each frame's level, so that the fingerprint does
    not change with it. A silent sound has none.
  - Compared by `timbre::rank`: each number brought to the library's scale (mean and standard
    deviation over the samples measured, worked out at each query), then the root mean square
    of the differences.
  - Weights (`timbre::Weights`, the last argument of `rank`, of `samplz::similar` and of
    `query::similar`): four families of the 30 numbers, timbre (the 12 MFCC, means and
    deviations: 24), brightness (centroid and flatness, means and deviations: 4), attack (1)
    and length (1), each with a weight, 1 by default; the distance is the weighted mean of the
    squares, so that every weight at 1 is the plain ranking, the timbre being then 80 % of it;
    a weight that is no number or below 0 counts for 0, and all of them at 0 are the plain
    weights again.
- Tempo detected from the sound (`src/pulse.rs`, unit-tested), the last resort, for a loop only
  (manual, name, ACID chunk first; it replaces the estimate from the length, and a one-shot
  keeps no tempo, nor becomes a loop through it):
  - A loop lasts a whole number of beats, so its length gives a short list of tempos (1 to 64
    beats, 60 to 200 BPM), and the one whose pulse best matches the attacks wins (attack
    envelope: rises of energy in three bands, below 200 Hz, to 2 kHz, above, by steps of 256
    samples; score: circular autocorrelation at the beat and the half beat, plus the strength
    on the beat grid, times a likelihood: tempos around 110 within about half an octave, beats
    in whole bars of four, better a power of two).
  - Fed during the waveform's decoding (`Onsets`), stored in `waveforms.detected_bpm`.
  - A sound over 64 s (`pulse::MAX_SECONDS`) is no loop but a piece of music, whose length says
    nothing of its tempo: it is found from its pulse alone (`Onsets::steady_tempo`):
    - Each block of 30 s, its channels mixed, goes through bpm-key's estimator (`block_tempo`:
      resampled to 22 050 Hz, its onset envelope, `estimate_tempo` with bpm-key's own
      preference between octaves, around 140 and 1.3 octave wide) as it is decoded, so that the
      sound is never kept whole; the first 20 minutes only.
    - The blocks vote (`vote`): each counts for bpm-key's confidence, the tempos within 2 % of
      one another together; an introduction or a break without a beat is outvoted.
    - A sound with fewer than 24 attacks (a drone, silence) gets none.
    - Measured within 4 % on GiantSteps Tempo (664 two-minute pieces of electronic music) and
      on 198 pieces rendered from MIDI files of the Lakh MIDI Dataset at a steady tempo:
      right 78.5 % and 80.8 %, right or at another octave 93.2 % and 98.0 % (see
      `docs/HISTORY.md`).
    - `db::search` shows the tempo of a sound over 64 s as it does a loop's, without making it
      a loop.
    - Migration 20 left the waveforms of the sounds of 64 s or less at `measured` = 7: only the
      longer ones are measured again for it.
  - The octave is the hard part, decided by the likelihood.
  - Shown "≈ 100" like any estimate; the inspector's Details and the cell's tooltip say how it
    was found ("detected from the sound: 8 beats in 4.00 s", `tempoOrigin`).
  - "Detect BPM…" in the row menu opens its methods there (`detectButton`), after "Automatic":
    from the name, from the file (ACID chunk), from the length, from the sound:
    - With a single sample each shows what it gives (`tempo_methods`, the file's headers only),
      greyed when nothing, the sound being known only once decoded.
    - The tempo the method gives (`detect_tempo`, the selection; "sound" decodes each file
      again) is kept over any other, even one typed by hand: stored in `files.bpm` with the
      method in `files.bpm_origin` (migration 12; NULL typed by hand, which `set_tempo` writes
      back), shown as coming from that method plus ", chosen with Detect BPM"
      (`SampleInfo::bpm_fixed`: stored, it no longer follows a rename).
    - Then "Double tempo" and "Halve tempo" (`scaleChosenTempo` in `menus.js`): each sample's
      tempo shown, doubled or halved and rounded, sent through `set_tempo` (one call per tempo,
      kept as typed by hand); a sample without one, or leaving 20 to 400, keeps its own and is
      counted in an error. Greyed when no sample of the selection has a tempo.
    - A decision taken: the octave of a piece's tempo is not chosen after its name, its folder
      or its genre; bpm-key's prior stays at 140, which reads a dub at twice the tempo it is
      counted at (measured on the user's dub: 3 of 29 under 105 BPM, all 29 with a prior of
      80, which gave 10 % on GiantSteps), and these two actions put an album right.
  - The detection from the sound never overrides a stored tempo.
  - Never decode a whole file into memory for an analysis: a 3-hour recording took the
    machine's memory.
- Bars (`barsText`): a loop's length in bars of four beats, tempo × length ÷ 240, shown after
  the length in the inspector, in the playback bar ("2.00 s (1 bar)") and in the Length cell's
  tooltip: "4 bars", "1 bar", "2 beats" under a bar, "≈ 4.5 bars" when not whole (a tail of
  reverb, a tempo estimated wrong). Nothing for a one-shot or without a tempo; not stored.
- Loop or one-shot (`analysis::looped`, unit-tested):
  - Set by hand first (`files.looped`), else the ACID chunk's flag, else the words of the file
    name then of its folders from the deepest up, the first that says it winning
    (`loop_from_words`: "loop", "loops"; "one shot", "oneshot", "hit", "hits", "fx", "sfx",
    "fill", "fills", so that `… Loops/HITS/Kick/kick.wav` is a one-shot), else a loop when a
    tempo is known (a guess, greyed).
  - Worked out at each search (`SampleInfo::looped`, `loop_source`), shown in the Loop column
    as ✓ or —, sortable, searched with `loop:yes` / `loop:no`.
  - A double-click switches it for the selection (`switchLoop`, `set_loop`); a value equal to
    the one worked out is not kept as set by hand, so switching twice goes back to automatic.
- Kind of sound (`src/sound_type.rs`, unit-tested): two levels, a family and, when the words
  say it, a subtype.
  - The list merges LANDR's and Splice's instrument categories: Drums, Bass, Brass & Woodwinds,
    Guitar, Keys, Synth, Strings, Percussion, Pitched Percussion, Vocals, FX, plus Music for a
    whole piece (Freesound's Broad Sound Taxonomy), about 120 subtypes; Splice's "character"
    subtypes (clean, riffs, chords…) left out, but breaks and fills.
  - A type is stored as `family` or `family/subtype` ("drums/kick"): a subtype's id may be in
    several families (synth in Guitar and Strings, texture in Synth and FX).
  - From the words of the file name, then of its folders from the deepest up, two-word phrases
    taken whole ("closed hat", "thumb piano"): in a name the last word saying a type wins
    ("Atmos Flute" is a flute), weak words (drum, skank, chords, lead, pluck, stab, riff, hit,
    mix…) count only when no other one says anything ("Horns_Skank" is a horn), and a family
    found may still get a subtype from a qualifier of the same name (`QUALIFIERS`: "Elec_Gtr"
    is an electric guitar) or from the folders above (`HITS/Kick/MP2_Drums_1.wav` is a kick).
    Worked out at each search, not stored.
  - Column Type ("Drums › Kick", greyed when worked out), sortable, hideable, searched with
    `type:drums` (the family), `type:kick` (the subtype in any family) or
    `type:guitar/electric`.
  - A double-click opens the type picker (`openTypePicker`, `#type-picker`):
    - A search box (typing lists the families and subtypes matching, accents ignored), the five
      types chosen last (`recentTypes` in `localStorage`), the families on the left and the
      subtypes of the one pointed at on the right; ↑ ↓ → ← and Enter, Esc closes.
    - Automatic and No type above the families; for the selection when the row is in it
      (`set_sound_type`).
    - The Type section's "…" button opens the same picker to filter: it writes `type:…` in the
      search box, lit while a type is searched, its name in the tooltip; opened so
      (`counted: true`), each family and subtype shows how many samples of the list it holds
      (`typeCount`: `facets`' `families`, a family with its subtypes, and `types`, each type as
      stored, a subtype alone; `NO_COUNT` greyed for none, the text back to `--fg` on a lit
      button, to keep 4.5:1), as the left column counts; setting a sample's type, it counts
      nothing.
    - Hovering a family redraws only the right pane: replacing the button under the pointer
      would lose the click.
  - Set by hand in `files.sound_type` (migration 10): NULL automatic, '' none, a value no
    longer in the list counts as automatic; a type equal to the one worked out is not kept, so
    that a renamed file follows its new name.

### Inspector and Similar

- Inspector (`#info`, on the right of the list; folds with its › button or Ctrl+I, remembered
  in `localStorage`, `infoFolded`; `renderInfo` in `details.js`, called by `renderCollectionBar`, the
  file read again only for another sample):
  - Width: 320 px by default, changed by dragging its left edge (`#info-resizer`, `setInfoWidth`:
    240 px to half the window, double-click for the default), remembered in `localStorage`
    (`infoWidth`, applied by `settings.js`, after `player.js`, since it redraws the waveform).
    The edge is a focusable `separator` (`aria-valuenow` in pixels): ← widens and → narrows by
    16 px, Home the default, End the widest, these keys stopping there. `#info` does not
    scroll: `#inspector` does, so that the edge stays put.
  - A value of the top (`#inspect-props dd`) cut short gets its whole text as tooltip, worked out
    when the pointer comes over it (`pointerover`), the width having maybe changed since.
  - Nothing selected: a line saying what to do.
  - One sample (`drawOne`): its type (the family's dot, small capitals), its name without its
    extension in a box that renames the file (Enter, through `rename_sample` and
    `pathsChanged`; Esc or leaving the box puts it back; the list's keys do not reach it), then
    Key, BPM, Length, Format and Folder.
  - Several (`drawMany`): "Batch edit", how many, the first four names and how many more.
  - For the selection:
    - Favorite ("★ Favorited" when all are, a click as Ctrl+D) and Play (the whole sample, from
      its start; Stop while it plays, `renderActions`, kept up to date by `markPlayingRow`).
    - Its collections and their box (see "Search and the collections' box").
  - One sample also gets its Details (`drawInfo`, `#info-list`):
    - Its full name, size and modification date, tempo and where it comes from, loudness, loop
      and type with where they come from, then under "In the file" what the file says of itself
      (`file_info` command → `samplz::info::file_tags`, not stored).
    - WAV: the `LIST/INFO` chunk, read by samplz since symphonia does not (title, album = the
      pack, artist, album artist, genre, comment, copyright, software, source…). Other formats:
      symphonia's tags (ID3 of MP3, Vorbis comments of FLAC and OGG).
    - symphonia 0.5 reads neither the `ID3 ` nor the `NAME` chunk of an AIFF
      (`no_tags_read_from_an_aiff` says when it does): not read yet.
    - Its labels and values have a background of their own (`--surface`): WebKitGTK draws an
      overflowing panel on a scrolling layer of its own, where text on no background looks
      bold.
- Similar (`ui/similar.js`, S, Shift+S or the row menu):
  - The list shows the references first ("reference" in the Match column, in the order chosen),
    then every sample measured that the filters keep, nearest by timbre first (`similar`
    command → `samplz::query::similar`, shared with `samplz similar`; the whole library, the
    virtual list drawing only the rows on screen).
  - With several references, a sample is as far as it is from the one it sounds least like (an
    AND), so that the list holds the sounds like all of them.
  - The Match column is shown only then (a thin bar and a percentage, 1 − distance ÷ (1.25 ×
    the farthest listed, worked out once per list), so that the farthest keeps a fifth; the
    distance itself in the tooltip).
  - The search box, Favorites and the open collection or folder filter the neighbours; the
    search box is emptied on entering, the words that found the references would keep only
    their kind.
  - S makes the current sample the only reference, in place of the others (no history: a
    decision taken); Shift+S adds it (or the selected samples, outside Similar too) to the
    references, each as a step of its own (`similarPath` in `base.js`, each step the paths of
    the references so far), so that they are dropped one by one.
  - The references are shown before the search box in the order added, joined by "+", each with
    its × (`#similar-trail`). Their rows: names in bold (`in-path`), a background of their own
    (`reference`, the text's colour at 8 %, so that it differs from the current row's accent)
    and, while they head the list (sorted by Match), a 2 px line in the accent under the last
    one (`last-reference`, a gradient as background rather than a border, which would change
    the virtual list's fixed row height).
  - One clicked drops those added after it, its × or S on its row drops it alone
    (`dropReference`, the others kept in their order), and dropping the only one gives the list
    back as it was (search text, sort, scroll, current sample).
  - R plays the references one after the other, the current row kept (`play(start, sample)`, no
    playhead over another sample's waveform).
  - The status line counts the samples the filters keep but that could not be compared (not
    measured yet by the background pass). A silent reference is refused with an error, nothing
    changing.
  - Weights (`#weights`, `ui/similar.js`):
    - A bar between the context bar and the list's header (`<section>` named "Compare by", a
      region), shown with Similar and hidden with it (`renderSimilarTrail`, which draws the
      rows again for the list's new height), without taking the focus: the list keeps its
      keys, Tab reaches the sliders. It was a window opened by a "Compare by…" button, which
      nobody found; opening it by itself would have taken the list's keys.
    - Four sliders, Timbre, Brightness, Attack, Length, from 0 to 200 % by steps of 10
      (`aria-valuetext` "150 %", the value beside in `--signal` when not 100), a double-click
      bringing one back to 100 %, Reset all of them; on one line, the sliders sharing the
      width (up to 8 rem each), wrapping in a narrow window.
    - On `--surface` with the accent's bar at its left, as a selected row: a tint of the
      accent as background left the muted text under 4.5:1 on the dark theme.
    - The list is asked again 150 ms after the last move (`refresh`: the current sample and the
      references kept), `similar` being sent `weights` only when one is not plain.
    - Kept in `localStorage` (`similarWeights`).
    - Not done: weights for `samplz similar` on the command line.

### Errors and commands

- Errors: `showError` in `base.js` shows them in a red box above the status line (`#error-box`,
  `--error` the same red in every theme, closed by its × or after 10 s, not while the pointer
  is on it; its text can be selected and copied) and in the status line; every failure reported
  to the user goes through it, never through the status line alone, which nobody notices.
- Rust functions called from the page are marked `#[tauri::command]` in `src-tauri/src/main.rs`
  and listed in `generate_handler!`. They return `Result<T, String>`: the error must be
  serialisable to reach JavaScript, `Box<dyn Error>` is not.

## Known limitations

- Windows: built and tested by the continuous integration (Rust, Clippy, interface), never run
  on a real machine. Not tried: playing sound, dragging samples into a DAW, watching folders,
  `reveal` (`explorer /select`, the first file of the selection only), the DAWs' folders, the
  installer and its updates.
- Path case: on Mac (by default) and on Windows, `Kick.wav` and `kick.wav` are the same file,
  but the database compares paths as case-sensitive text. A rename that only changes case, or a
  path typed with another case in `add`, may not find the sample. Needs a design decision.

## Design decisions

- **Named samplz** since 10 December 2026 (samplr before, never published; the repository made
  public the same day, numbered from 1.0.0, the first version published):
  - Every name changed, the identifier too (so the web view's storage and the window state of
    samplr are not taken over), and `SAMPLZ_DB`, `SAMPLZ_FFMPEG`.
  - The database is taken over: `db::take_over_old_name` renames the data folder `samplr` and
    its `samplr.db` (with `-wal` and `-shm`) when no `samplz` folder is there yet.
  - What keeps the old name on purpose: the signing files, out of the repository; the local
    clone's folder may still be called `samplr`.
- **Identifier `app.samplz.desktop`** since 13 December 2026, after the site's domain
  `samplz.app` (another one in 1.0.0 and 1.1.0):
  - The web view's storage, the caches and the window state of those versions are not taken
    over: an updated app starts with the default settings and window.
  - The database is kept: its folder, `samplz`, does not depend on the identifier.
- **Never move audio files without an explicit user action**: DAW projects point to their
  paths. Prefer virtual collections (collections, favourites, smart folders).
- App data in the system's standard folder (`~/.local/share` on Linux,
  `~/Library/Application Support` on Mac), through the `dirs` crate.
- **Accessible to everyone**: WCAG 2.2 level AA, the whole interface with the keyboard, ARIA
  where needed (see "How we work"). A feature that cannot be used with the keys is not
  finished.
