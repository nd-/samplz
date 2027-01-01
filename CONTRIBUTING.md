# Contributing to samplz

Install what the [README](README.md#installation) lists for your system, then work from the
project folder. Before handing a change back: `cargo build`, `cargo clippy` and `cargo fmt`
without warnings, and every test passing (see [Tests](#tests)).

## Proposing a change

- **A bug or an idea: open an issue first.** For a bug, say what you did, what you expected and
  what happened, on which system (Linux distribution, macOS or Windows version), with
  what samplz printed if anything. Settings › About › Debug information gathers the versions,
  the audio output and the counts to paste in the issue, without a path or a name.
- **Then a pull request**, from a branch of your own, about one thing only. A small change that
  builds and runs is easier to review than a big one; split a big one into steps that each
  build and run.
- **Keep samplz's promises**: audio files are never moved, renamed or changed without an
  explicit action of the user (DAW projects point to their paths), collections stay in samplz's
  database, never written into the files, and the interface stays usable by everyone
  (see [Code](#code)).

## Code

- **Everything in English**: identifiers, comments, messages shown to the user, documentation
  and commit messages.
- **Simple and readable** rather than clever: no abstraction before it is needed. A comment
  says why, when the code cannot; the code says what.
- **Linux, macOS and Windows for every choice**: paths through `dunce::canonicalize`, never a
  `/` written in a path, code for one system under `#[cfg(target_os = "…")]`
  (`not(target_os = "macos")` is Windows too).
- **The interface** (`ui/`) is plain HTML, CSS and JavaScript, with no build tool: its scripts
  are classic ones, loaded in order by `index.html`.
- **Accessible, as a rule of the project**: samplz aims
  at [WCAG 2.2](https://www.w3.org/TR/WCAG22/) level AA. Whatever you add to the interface must
  be usable with the keyboard alone, show where the focus is, and say what it is to a screen
  reader: a native element (`<button>`, `<input>`, `<dialog>`) when one fits, else the
  matching [WAI-ARIA pattern](https://www.w3.org/WAI/ARIA/apg/patterns/) with its roles, states
  and keys. A state is never told by colour alone, and a pointer target is 24 px at least. Test
  it by its role and its keys (`getByRole`, `page.keyboard`), as `tests/ui/tree.spec.js` does;
  `tests/ui/accessibility.spec.js` checks the whole page (names, focus, windows, target sizes,
  contrast, then [axe-core](https://github.com/dequelabs/axe-core)'s audit of each window and
  menu). A change to the interface that cannot be used with the keys is not ready to merge.

## Useful cargo commands

| Command        | Effect                                           |
|----------------|--------------------------------------------------|
| `cargo build`  | compiles                                         |
| `cargo run`    | compiles and runs                                |
| `cargo check`  | checks the code without building a binary (fast) |
| `cargo clippy` | suggestions to improve the code                  |
| `cargo fmt`    | formats the code automatically                   |

## Commit messages

[Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/): a prefix, an optional
scope, then a short title; a body only for what the change does not show and would still matter
in six months.

```text
feat: drop samples on a collection to add them
fix: no tempo detected from a sound without attacks
docs(readme): how to run the app
```

Prefixes: `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `style`, `build`, `ci`, `chore`,
`revert`.

## Tests

Every test, from the project folder:

```sh
./tests/run.sh
```

It runs the Rust tests first, then the interface's, then the real app's, and stops at the first
suite that fails. To have it run before each push, once per clone:

```sh
git config core.hooksPath .githooks
```

The push is then cancelled when a test fails, or when changes are not committed (the tests
would run on them instead of on what is pushed); `git push --no-verify` skips the tests.
Before them, when `docs/FEATURES.md` or its images were committed after `docs/FEATURES.pdf` or
`site/guide.html`, it asks whether to push without making those again
(`node scripts/features-pdf.mjs`, then `node scripts/features-site.mjs`); with no terminal to
ask in, the push is cancelled unless `SAMPLZ_PUSH_OLD_PDF=1` is set.

The same setting turns on a check before each
commit: [betterleaks](https://github.com/betterleaks/betterleaks) looks for secrets (keys,
tokens, passwords) in the changes staged, and the commit is refused when it finds one, or when
betterleaks is not installed (`brew install betterleaks`, on Mac and Linux). A false positive:
add `betterleaks:allow` to its line, or its fingerprint
(`printf '%s' "$TEXT" | betterleaks fingerprint`) to `.betterleaksignore`. The continuous
integration scans every commit too, so skipping the hook (`--no-verify`) only moves the refusal
to the pull request.

The interface's need Node (any install: nvm, Homebrew, the system's packages); on the first run
the script installs their tools and the browser they drive (`tests/ui/node_modules`, and
Playwright's Chromium in its own cache).

The real app's run on Linux only, with `tauri-driver` (`cargo install tauri-driver`) and
WebKitGTK's `WebKitWebDriver`, and a display: a virtual one when `xvfb-run` is installed
(package `xvfb` on Debian and Ubuntu, `xorg-x11-server-Xvfb` on Fedora), so that no window
opens over your desktop, otherwise your screen; elsewhere the script says they were skipped.
Each opens the app's window for a few seconds, on a library of its own: your samples, database
and settings are left alone, and nothing is heard (the volume is set to zero). Run
alone, they need the programs built first (`cargo build -p samplz -p samplz-app`); never run
them alongside the interface's, which keep the processor busy: the apps hang.

The tests never touch your library: they work on WAV files they generate in a temporary folder
and on a throwaway database. Those that convert samples run ffmpeg if it is installed, and say
they were skipped otherwise; so does a file whose encoder that ffmpeg lacks (Homebrew's has no
libvorbis: no OGG).

| What                       | Where                | Run alone                             |
|----------------------------|----------------------|---------------------------------------|
| The library, unit tests    | `src/*.rs`           | `cargo test -p samplz --lib`          |
| The interface's commands   | `src-tauri/src/*.rs` | `cargo test -p samplz-app`            |
| The command line           | `tests/cli.rs`       | `cargo test -p samplz --test cli`     |
| The interface, in Chromium | `tests/ui/*.spec.js` | `cd tests/ui && npx playwright test`  |
| The README's Credits       | `tests/credits.rs`   | `cargo test -p samplz --test credits` |
| The real app, in WebKitGTK | `tests/app/*.mjs`    | `node --test tests/app/app.test.mjs`  |

The interface is tested in a plain browser: `tests/ui/fake-tauri.js` stands in for the Rust
side, with a library of 50 samples. To run a single test: `cargo test -p samplz --lib watch::`,
or `npx playwright test -g "the arrow keys move and play"` in `tests/ui`.

To try the app as on a fresh install, its database, window state, settings and caches are moved
to the trash by `packaging/reset-app.sh --apply` (without `--apply`, it only lists them; macOS
and Linux; close samplz first). Your audio files are never touched.

A dependency added (a crate, or a package of `tests/ui/package.json`) goes into the README's
Credits, and into the `CREDITED` table of `tests/credits.rs`, or its `UNCREDITED` list for a
small helper: the test fails until it does.

## Continuous integration

`.github/workflows/tests.yml` runs `./tests/run.sh` at each push to `main` and each pull
request: on Linux every suite, the real app's included (in a virtual display, with a silent
audio output); on macOS the Rust and interface tests; on Windows Clippy (warnings refused),
then the Rust and interface tests. A fourth job looks for secrets in every commit. A pull
request is merged once the three systems pass.

## License of contributions

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion
in samplz by you shall be licensed under the GNU General Public License, version 3 or (at your
option) any later version, without any additional terms or conditions.

## Building the packages

The packages of a version are built by GitHub Actions when its tag (`v1.0.0`) is pushed
(`.github/workflows/release.yml`), and attached to a draft release, published by hand once
tried. To build them yourself, with Tauri's command line
(`cargo install tauri-cli --version "^2" --locked`):

```sh
# The bundled ffmpeg, once (needs pkg-config: `brew install pkgconf` on a Mac;
# in a clone whose path has no space)
./packaging/build-ffmpeg.sh
cd src-tauri
# Mac, Apple silicon and Intel (rustup target add aarch64-apple-darwin x86_64-apple-darwin)
cargo tauri build --target universal-apple-darwin --config tauri.bundle.json --bundles app,dmg
# Linux
cargo tauri build --config tauri.bundle.json --bundles appimage,deb,rpm
# Windows: its ffmpeg built on Linux (./packaging/build-ffmpeg.sh windows)
# and copied into src-tauri/binaries/ on the Windows machine
cargo tauri build --config tauri.bundle.json --bundles nsis
```

`tauri.bundle.json` is kept apart from `tauri.conf.json` because it names the bundled ffmpeg,
which `cargo run -p samplz-app` and the tests do without. The release workflow also merges
`tauri.updater.json`, which signs each package for the updater: it needs the updater's private
key (`TAURI_SIGNING_PRIVATE_KEY`, and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`), which only the
repository's `release` environment holds, so a build of your own leaves it out. The workflow then writes
`latest.json`, which the app reads from the latest release to offer a new version: the
version's tag, its changelog section and each package with its signature.

### The iPad prototype

`ipad/` holds a prototype, built by hand on a Mac with Xcode: `ipad/README.md` says how, and
what was tried. The release workflow does not build it: an iPad installs no package downloaded
from a release, only apps signed for it by Xcode, TestFlight or the App Store.
