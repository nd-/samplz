# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

samplz is a desktop audio sample manager (Linux, macOS, Windows built by CI but never run on a real machine): a Rust library with a command line, and a Tauri 2 app whose page is plain HTML, CSS and JavaScript.

`docs/NOTES.md` (2000 lines) holds the current state, rules and decisions, section by section: read the section about what you touch before changing it, and keep it in step with the change. What no longer describes the code moves to `docs/HISTORY.md`.

## Commands

```sh
cargo run -p samplz-app            # the app
cargo run -- scan ~/Samples        # the command line (`cargo run -- help` lists every command)
SAMPLZ_DB=/tmp/test.db cargo run -- list   # on a throwaway database, not the user's library
cargo build && cargo clippy && cargo fmt   # all three without warnings before handing back
```

Tests (`./tests/run.sh` runs every suite in this order and stops at the first that fails; it takes minutes, and is what `.githooks/pre-push` runs):

| What                       | Where                | Run alone                             |
|----------------------------|----------------------|---------------------------------------|
| The library, unit tests    | `src/*.rs`           | `cargo test -p samplz --lib`          |
| The interface's commands   | `src-tauri/src/*.rs` | `cargo test -p samplz-app`            |
| The command line           | `tests/cli.rs`       | `cargo test -p samplz --test cli`     |
| The README's Credits       | `tests/credits.rs`   | `cargo test -p samplz --test credits` |
| The interface, in Chromium | `tests/ui/*.spec.js` | `cd tests/ui && npx playwright test`  |
| The real app, in WebKitGTK | `tests/app/*.mjs`    | `node --test tests/app/app.test.mjs`  |

A single test: `cargo test -p samplz --lib watch::`, or in `tests/ui`, `npx playwright test list.spec.js -g "the arrow keys move and play"`.

- The real app's tests run on Linux only, need `tauri-driver`, `WebKitWebDriver` and a display (`xvfb-run -a` when installed), and a fresh `cargo build -p samplz -p samplz-app`. Never run them alongside the Playwright suite: the apps hang.
- The hooks are enabled per clone with `git config core.hooksPath .githooks`. `pre-commit` pipes the staged diff into betterleaks and refuses the commit without it. `pre-push` refuses uncommitted changes, and, when `docs/FEATURES.md` or `docs/images` are newer than `docs/FEATURES.pdf` or `site/guide.html`, cancels a push made without a terminal unless `SAMPLZ_PUSH_OLD_PDF=1` is set.

## Architecture

A Cargo workspace of two packages sharing one `Cargo.lock` and one `target/`:

- **`samplz`** (root, `src/`): the library, and the command line in `src/main.rs` (clap, the `enum Command`; its `///` comments are the help text). Everything about samples lives here: reading and indexing files (`lib.rs`), SQLite (`db.rs`), the search box's language (`query.rs`, shared by the command line and the app), folder following (`watch.rs`), waveform, loudness, tempo and timbre measured in one decoding pass (`waveform.rs`, `pulse.rs`, `timbre.rs`), what is worked out from names and ACID chunks (`analysis.rs`, `acid.rs`, `sound_type.rs`), ReCycle files (`rex.rs`), Apple Loops and AIFF files that symphonia refuses or misreads (`mended.rs`), conversion through an external ffmpeg (`convert.rs`), the audio output (`output.rs`: ALSA, PulseAudio or JACK on Linux).
- **`samplz-app`** (`src-tauri/`): the window. `main.rs` holds the `#[tauri::command]` functions, thin wrappers over the library, and the audio thread (rodio, driven by `AudioRequest` messages); `library.rs` the live following and the background measuring pass; `stretch.rs` and `looping.rs` the playback shaping (Signalsmith Stretch through `ssstretch`, C++); `report.rs` the debug information of Settings › About, which never names a file, a folder or a device.
- **`ui/`**: the page, served as is (`frontendDist`), with no build tool and no module: classic scripts loaded in order by `index.html`: `theme.js` in the head, then `base.js` (shared state, `invoke` from `window.__TAURI__`), `main.js` last. Code run at load time may only call what earlier files declare; any script error fails the interface tests.
- **`site/`**: the website (`samplz.app`, GitHub Pages). `site/guide.html` and `docs/FEATURES.pdf` are generated from `docs/FEATURES.md` by `scripts/features-*.mjs`, by hand.
- **`vendor/drag`**: a patched copy of the `drag` crate (`[patch.crates-io]`), outside the workspace.
- **`ipad/`**: a prototype (SwiftUI calling the library through C functions), outside the workspace, with its own `Cargo.lock`. Built by hand on a Mac, by neither the tests nor the releases: a change to the library's public functions can break it unseen. See `ipad/README.md`.

Adding a command the page can call takes four places: the `#[tauri::command]` function returning `Result<T, String>`, its name in `generate_handler!`, the `invoke` in `ui/`, and its stand-in in `tests/ui/fake-tauri.js`. The Playwright tests open `ui/index.html` as a file against that fake (50 samples, `window.__calls` records the commands), so they prove nothing about the Rust side: what crosses to Rust, the audio thread, the watcher and WebKitGTK's rendering are the real app's tests' job.

### Database

- `samplz.db` in the system data folder, shared by the app and the command line, which may run together. `SAMPLZ_DB` points elsewhere.
- A schema change is a new step in `db::migrate` with `SCHEMA_VERSION` raised, never an edit of the `CREATE TABLE`s (a new database runs every step too). The database is backed up before the first step.
- A writing transaction is opened with `db::begin_write` (`BEGIN IMMEDIATE`), never rusqlite's `transaction()`: a deferred one that reads then writes fails with "database is locked" while the scan or the background pass writes. Several rows changed by one command go in one transaction. No `usize` in queries.
- Raising `MEASURED` in `db.rs` makes every sample be measured again in the background: do it when what `waveform::compute` stores changes meaning.
- A sample is forgotten only when its absence is proven (`try_exists`) and its scanned folder is still there: an unplugged disk must lose nothing.

## Rules of the project

- **Everything in the repository is in English**: identifiers, comments, user-facing text, documentation, commit messages (Conventional Commits; the history's titles describe the result, as in `fix(cli): errors shown without their control characters`).
- **Audio files are never moved, renamed or changed without an explicit user action**, and collections stay in the database, never written into the files.
- **Accessibility is part of every interface change**: WCAG 2.2 AA, everything usable with the keyboard, native elements first, else the WAI-ARIA pattern. Test by role and keys (`getByRole`, `page.keyboard`); a new window or state of the page goes into `tests/ui/accessibility.spec.js`. Errors shown to the user go through `showError` (`base.js`).
- **Three systems for every choice**: `dunce::canonicalize`, never `Path::canonicalize`; never a hard-coded `/` in a path; system-specific code under `#[cfg(target_os = "…")]` for each of the three (`not(target_os = "macos")` is Windows too). The Rust tests write paths through `test_support::native`.
- **Keep symphonia at 0.5**, the version rodio uses: 0.6 would compile two.
- A dependency added (a crate, or a package of `tests/ui/package.json`) goes into the README's Credits and into `CREDITED` (or `UNCREDITED`) of `tests/credits.rs`, which fails until it does. Each one carries a comment in `Cargo.toml` saying what it is for.
- A change users can see goes under `## [Unreleased]` of `CHANGELOG.md`, in the same commit, and into `docs/FEATURES.md` when it changes a feature. The version (both `Cargo.toml` and `src-tauri/tauri.conf.json`) is never raised without asking.
- In the Playwright tests: reload through `reload` of `helpers.js`, press shortcuts with `ControlOrMeta`, and pause Playwright's clock in a test that moves time.

## Releases

A tag `v1.2.3` pushed makes `.github/workflows/release.yml` build the packages (dmg, AppImage, deb, rpm, NSIS), sign them for the updater and attach them to a draft release with `latest.json`, published by hand. `tauri.bundle.json` (the bundled ffmpeg) and `tauri.updater.json` (the signature) are kept apart from `tauri.conf.json` so that `cargo run -p samplz-app` and the tests need neither.
