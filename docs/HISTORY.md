# samplz: history

What docs/NOTES.md no longer carries: measurements, dates of requests, alternatives tried and
dropped, bugs fixed and how they were found. For the current state, read docs/NOTES.md.

## How we work

- **Interface tests, reload**: under load, Chromium lost the page's `localStorage` writes
  across a reload 6 times in 240; still 2 in 150 once a second page of the same origin had read
  them. Hence `reload` in `helpers.js` writing them again, once, before the reloaded page's
  scripts run. Without pausing Playwright's clock, the real time went on under it.
- **Real app tests**:
  - `xvfb-run -a` is used so that the windows do not open over the desktop.
  - The temporary folder holds the window state, web storage and region files.
  - The window size `tauri-plugin-window-state` keeps is out of reach because it saves when
    Tauri closes the window; WebDriver's own close goes round Tauri, and the page may not close
    it without `core:window:allow-close`.
  - Playwright's own WebKit does not run on Fedora: its fallback Ubuntu build wants
    `libjpeg.so.8`, `libjxl` 0.8 and `libbacktrace`.
- **reset-app.sh**: it refuses while samplz runs because samplz writes its web storage again on
  closing. Its Linux paths were deduced from the tests' `XDG_*` folders.
- **Licence**: GPL-3.0-or-later chosen on 26 November 2026, in place of MIT or Apache-2.0.
- **README screenshot**: `docs/screenshot.png`, taken before the new design, was removed.
- **Accessibility, history**: built this way since 20 November 2026 (tag completion, folders
  tree, the Compare by… window). `accessibility.spec.js` found and had fixed, in what was
  written before: Enter and Space pressing no button outside the windows (see `keepsItsKey`),
  the Folders, Settings, Convert and found-folders windows without a name, the palette's inputs
  without a name, three texts under 4.5:1.
- **Accessibility, criterion check**: a check criterion by criterion (20 November 2026, its
  findings in the working TODO) found the interface not conformant; fixed since, each with its
  test in `accessibility.spec.js`:
  - sortable headers with Tab, Enter, Space and `aria-sort`, Shift+← → widths;
  - Shift+F10 / Menu key menus (`menuFromKeys`);
  - F2 / Shift+F2;
  - `asButton` lines (their `<ul>` a `group`, a list holding only list items);
  - the status line's `role="status"`;
  - `paintSelection`'s reader text;
  - `letterShortcuts`;
  - text boxes outlined at 3:1;
  - a switch on in bold. The switches' lack of an outline was asked for on 21 November 2026.
- **Accessibility, axe-core findings**, all fixed:
  - names worded otherwise than the text shown (the tags listed under the search box and the
    folders, WCAG 2.5.3: now named by their content, with what a count counts said to screen
    readers only, `forReaders`, `.for-readers`);
  - the row menu's `role="menu"` without menu items (taken off: a menu's keys are not written);
  - the Details' `<dl>` holding a heading (now one `<dl>` per run of names and values);
  - the Shortcuts panel scrolling without a stop for the keyboard (`tabindex="0"`);
  - pointer targets too close (the pitch sliders, a reference's ×, the type picker's buttons).

## Current stack

- **dunce**: on Mac and Linux it is identical to `Path::canonicalize`; on Windows the
  `\\?\C:\…` paths it avoids are unreadable.
- **ssstretch vs signalsmith-stretch**: libclang alone does not find its own headers
  ("'stddef.h' file not found" on Fedora).
- **Optimised dependencies in debug**: unoptimised, symphonia decoded an MP3 about 30 times
  slower (waveform of a 54 s MP3: 2.3 s, 0.24 s with this setting, 0.07 s in release). Our own
  code still rebuilds in about a second.
- **SMB share on the Mac**: Cargo's error was "could not create session directory lock file".

## Current state (steps 1 to 7, 9 and 10 done)

- **`samplz scan`**:
  - A file whose codec symphonia names but cannot decode counts as unreadable because
    `read_info` makes the decoder: an ALAC in a CAF was once listed, never played nor measured.
  - Hidden folders are left out because the trash of a disk scanned at its root (`.Trash-1000`
    on Linux, `.Trashes` on Mac) would otherwise bring back every sample moved to the trash,
    and the disk's system folders (`.Spotlight-V100`, `.fseventsd`) are not samples; what an
    older samplz imported from a hidden folder is forgotten at the next catch-up.
- **`samplz list`**: `writeln!` was chosen because `println!` made `samplz list | head` fail
  with "broken pipe" when `head` closed the pipe.
- **`--json`**: `watch` writes one object per line so that a script reads the changes as they
  come.
- **`samplz waveforms`**: about 0.6 s for 10 min of audio in release.
- **Database, `added`**: the Added column shows a date such as "2026-11-20".
- **Database, migrations**: before an up-to-date database was opened without the write lock,
  every command, even a search, waited behind any process writing and failed after 5 s
  ("database is locked"). The walk of `index` can take minutes on a slow disk or a network
  share, hence the batches.
- **Database, loudness**: the `ebur128` values were checked against ffmpeg's `ebur128` filter:
  same values. 2865 of the 3303 samples of the Linux library have a LUFS, all a peak. The crest
  factor is high for a sparse punchy sound, low for a dense or compressed one.
- **Database, measuring again**: measuring the whole library again took 276 s in a debug build
  for the loudness, 372 s with the tempo too, 15 MB at most; in a release build, 147 s without
  the timbre, 165 s with it, about 5 ms a sample.
- **Unplugged disk**: without the rule, unplugging an external disk would erase the tags of all
  its samples. An event outside every scanned folder is typically one queued before its folder
  was removed. For an empty scanned folder, the folder an unplugged disk was mounted on is what
  is left.
- **Audio pitfalls, `sleep_until_end`**: without the 300 ms pause in `play`, a 75 ms kick was
  dropped without being played.
- **Audio pitfalls, HDMI and PipeWire**: an HDMI output suspended by PipeWire takes one to two
  seconds to wake up. Not a samplz bug.
- **Audio pitfalls, SMB share**:
  - On the Mac, with a file on the SMB share, an "audio stream error: A buffer underrun or
    overrun occurred" appeared once (not reproduced in 6 attempts).
  - Likely cause: `Decoder::try_from(file)` reads the file chunk by chunk during playback,
    hence over the network.
  - Edge case (the share is only used for testing): playback keeps streaming from disk. Loading
    the file into memory would delay the start of long files, which would hurt quick previewing
    from one sample to the next.
- **Audio pitfalls, Mac HDMI volume**:
  - With a DELL U2415 monitor, macOS has no volume control for an HDMI output and sound goes
    out at full level.
  - SoundSource adds a software volume but applies it per app: a program launched from the
    command line (`samplz`, `afplay`) is attached to the terminal that launched it.
  - Launched from iTerm2, `samplz` shows up under "iTerm2" in SoundSource and follows its
    volume: not a `cpal`/rodio problem. The loud sound came from launches in another terminal,
    whose SoundSource entry was not attenuated.
- **Audio pitfalls, `.m4r`**: e.g.
  `/System/Library/PrivateFrameworks/ToneLibrary.framework/Versions/A/Resources/Ringtones/Opening.m4r`:
  length found, channels unknown, no sample. The same sound re-encoded by `afconvert` (AAC or
  WAV) plays fine.
- **Audio pitfalls, MP3 and OGG lengths**: read with the encoder's delay and padding, a
  one-second sound lasted 1.045 s (MP3) or 1.012 s (OGG), enough to miss a loop's tempo from
  its length.
- **Audio pitfalls, CAF**: AAC ones could not be tried on Linux, ffmpeg not writing them.
- **ReCycle loops**: `Rex::sound` builds a loop of a few bars. symphonia 0.5's AIFF error
  (`SoundChunk::len` includes the chunk's offset and block size) is 4 frames of a mono 16-bit
  file, which every ".aif" still has. A ".rex" of the two seen says 162.951 BPM for a sound 1.2
  times longer than its WAV, 4.8 beats.
- **ReCycle loops, ".rex"**: the layout was read from two real files, mono, 16 bits. Read as
  the AIFF it also is, the loop stutters on the padding and lasts too long.
- **ReCycle loops, ".rx2"**: schwung-rex's authors worked the format out from Reason Studios'
  library. Checked on a pack of 168 loops sold with their WAV (ModernBeats' free demos): the
  151 having one give the same samples, mono and stereo, 16 and 24 bits.
- **symphonia panics**: a WAV or an AIFF declaring 0 Hz made symphonia 0.5 panic ("TimeBase
  cannot have 0 numerator or denominator"), which stopped a whole scan.

## Roadmap

- **8. Drag and drop into the DAW**: the `drag` crate, unpatched, did not escape file URIs (a
  `#` or a space broke the path) and disconnected its handlers before the receiver asked for
  the file. Under Wayland the drop arrived empty, GTK 3 answering only the first request for
  the file.
- **10. Settings**: the shortcuts used to be listed in the footer. Scale's `devicePixelRatio`
  in WebKitGTK was tried by the app's tests.
- **11. Packaging**:
  - The universal `.app` and `.dmg` were built on the Mac in 2 min 16 s the first time, 45 s
    after; the two ffmpeg builds of the Mac took 1 min 30 s together.
  - `--disable-x86asm` makes ffmpeg slower, unseen on audio. Its Intel half could not be run:
    no Rosetta on the machine.
  - The `.dmg`, signed ad hoc, was tried on the Mac and worked (28 November 2026).
- **11. Packaging**: on 5 December 2026, the Apple Developer account was active.
  - The "Developer ID Application" certificate was made without Xcode (only the Command Line
    Tools are installed, which hold `codesign`, `notarytool` and `stapler`): the key and its
    request made with `openssl`, the request sent on developer.apple.com › Certificates
    (profile G2 Sub-CA).
  - The certificate and Apple's "Developer ID - G2" intermediate put with the key in a `.p12`,
    imported into a keychain of its own (`codesign` allowed through
    `security set-key-partition-list`, so that no window asks), not the login keychain, whose
    password no longer matched the session's and refused the key Keychain Access had made
    there.
  - The files kept out of the repository, the `.p12` the only copy of the key besides that
    keychain, its password kept by the user alone.
  - An App Store Connect API key (Team Keys, the Developer role, the account's API access
    requested once first) in `~/.appstoreconnect/private_keys/AuthKey_<Key ID>.p8`, accepted by
    `notarytool history`.
- **11. Packaging**: the `.dmg` was then built with `APPLE_SIGNING_IDENTITY`,
  `APPLE_API_ISSUER`, `APPLE_API_KEY` (the Key ID) and `APPLE_API_KEY_PATH`.
  - Signed, notarised and stapled, accepted by Gatekeeper (`spctl --assess --type execute`:
    "Notarized Developer ID").
  - A first upload failed ("HTTPClientError.connectTimeout", a passing network fault); the
    first notarisation of the account took about 1 h 45.
  - The `.dmg` Tauri left was signed but not notarised
    (`spctl --assess --type open --context context:primary-signature`: "Unnotarized Developer
    ID"); sent alone to `notarytool` and stapled, it was accepted in a few minutes.
- **11. Packaging**: on 10 December 2026 the release workflow was made to sign and notarise; it
  was not run then.
- **12. Updates**: asked on 28 November 2026; Tauri's updater chosen on 11 December 2026,
  rather than a check that only points to the release's page.
  - Without `serde_json` among the app's dependencies, `tauri::generate_context!` failed with
    "cannot find `serde_json` in the list of imported crates".
  - Opened from About over Settings, Chromium let Esc close neither window (a window shown in
    the same user activation as another closed): hence Settings closed first.
  - The list's keys first stopped for a list of the windows by name, which missed the update
    window: hence `dialog[open]`.
  - The `.deb` and `.rpm` installs came with the plugin's 2.x.
  - Whether the bundler signs the `.deb` and `.rpm` was not documented: the workflow run by
    hand on 11 December 2026, in 16 minutes, left `.AppImage.sig`, `.deb.sig`, `.rpm.sig` and
    `samplz.app.tar.gz.sig`.
- **12. Updates**: on 11 December 2026 the updater's key was made, its `.pub` written into
  `tauri.conf.json`, the two secrets set, and the key's copies kept on the user's own disks. No
  update has been tried for real yet.

## The interface (step 7)

### Setup

- **Tauri version**: 2.12.x at the time of writing.

### Search and tags

- **Fetching the list**: before numbering requests in `fetchSamples`, a slow answer coming last
  replaced the list with results for text no longer in the box.
- **Tags in the inspector**: they were edited in a tag bar under the list before.

### Waveform

- **Waveform canvas**: in the flow of `#wave-box`, the canvas took its bitmap's height scaled
  to its width, and each draw grew it. Without `cssColor`, the System theme's `--wave` written
  as `light-dark(…)` drew the waveform and the drag image in black.
- **Zoom**: decoding the part shown again for finer peaks was left out (a command more, a delay
  at each notch of the wheel); past `maxPeakWidth` the drawing turns into steps.

### Playback bar

- **Playback bar's height**: the handle took the design of the former handle between
  collections and tags.
- **Preview controls**:
  - The playback bar is 104 px at least after the design.
  - Previous, play and next were moved to the left (`#transport-column`) on 2 December 2026,
    which gave the waveform about 84 px.
  - There is no Stop button since play / pause took its place.
  - Before `keepsItsKey`, with the focus left on a slider, a checkbox or a button just used,
    Space ticked the box or pressed the button again, and the list's keys took Enter, Space and
    the arrows from controls, so that nothing outside the windows could be pressed from the
    keyboard.
  - rodio's `build_looped` was dropped: it decides when the decoder is built, and toggling the
    box had to start the sound again.
  - A linear volume slider barely changed the loudness in its top half.
- **Knobs**:
  - The three groups were chosen on 1 December 2026 among five mock-ups; before, the knobs'
    names stood above each, their two ends and values in boxes under them took four rows, and
    the ends touched ("-24+24").
  - BPM's box was removed: it took the Tempo group's width.
  - The range input's own sideways drag was too coarse over 30 px.
  - Without per-block spans, Tape turned on during a stretched sound was ignored, rodio reading
    a source's rate only at a span's start.
  - Without the latency handling, the stretched sound started after a silence.
  - Tape is said to be lighter, and sometimes the sound wanted.

### Regions

- **Regions**:
  - Autoplay off choosing in silence was asked on 25 November 2026, and the same day that what
    is heard is never anything else than the regions chosen.
  - Space and the play button played the whole sample at first, which was taken for a bug.
  - Until 25 November 2026 a press released on the regions chosen kept the one pressed alone;
    with many regions chosen hardly any press fell outside them and no new choice could be
    made, hence moving into another region starting a new one.
  - With several chosen, a press on another region chose that region, which was asked away the
    same day.
  - Playing from the point clicked, and ← → by tenths of the sample, were dropped for regions.
  - `LEVEL_RISE`: in a tail one band may rise while the whole keeps falling.
  - Attacks introduced with `measured` = 5 (the library measured again once).
  - Tried on 12 samples of the Linux library: the sixteenth notes of drum loops (27 attacks in
    3 s at 160 BPM), 8 for 8 horn stabs, none for short hats.
  - A region ends in the sound because the audio thread reads the position only every 100 ms.

### Window

- **Window**:
  - Unwrapped, the header's buttons needed about 1020 px, and below that the whole page
    scrolled sideways with the last buttons out of the window.
  - On a Mac the list scrolling sideways could not be seen with macOS's default (System
    Settings › Appearance › Show scroll bars).
  - The styled bars were measured in Playwright's WebKit on the Mac: 12 px, none without the
    mark; logical sizes honoured on the pseudo-element.

### Library and folders

- **Adding a folder**: "Add a folder" was "+ Folder" in the header, moved to the Folders window
  with a clearer name, next to the folders it adds to.
- **Live following**: a folder that cannot be watched: a subfolder without read permission
  makes inotify refuse the whole folder; too many folders for the system.
- **Sample folders of other apps**: Logic's older folders are links to another disk once
  relocated. Native Access's `installed_products/*.json` name each product's folder once moved.
- **Folders window**: a folder switched off was struck through first, hard to read; those not
  measured meanwhile are measured when ticked again.
- **Background waveforms**: before a wake-up made a running pass list again what is left, a
  folder added during a long pass waited for the next pass, the total staying what it was ("7 /
  342" with 3000 samples just added).

### The list

- **Virtual list**:
  - A row built again, or only moved, between the press and the release of a click lost that
    click (the list scrolled to the row clicked, the redraw of the next frame falling between
    the two).
  - Borders for the current row could add a pixel.
  - With a sticky header, WebKitGTK drew the text of rows passing under it over its top,
    depending on the scroll position (`z-index`, a forced layer, a sticky `thead`, separate
    borders and `contain` did not help; checked in WebKitGTK's MiniBrowser).
  - Measured on 3287 samples (Chromium, fake Tauri API): a search went from 195 ms to 16 ms,
    building the list from 136 ms to 2 ms.
- **Context bar**:
  - Placed above the list's header after the design.
  - The status line keeps "12 sample(s)" while the bar says "12 samples".
  - The design's separate type and tag filters became words of the one search box.
  - Favorites, Untagged and Duplicates were the bar's title only until 5 December 2026, when it
    was asked that they be a chip too.
- **Rows**:
  - Drawn after the design.
  - The fine line under a row is a background gradient because a border, split between two rows
    by the collapsed table, gave heights half a pixel off.
  - Selected rows were the design's 8 % (selected) and 15 % (current) of the accent, hardly
    seen: raised to 18 % and 30 %.
  - The columns shown at the first launch are the design's; Rate, Bits, Size and Added are
    hidden in the interface's tests because with them the table no longer fit the tests'
    window.
- **Column widths**:
  - `contentWidth` keeps the line between columns on each measured cell because without it the
    width was a pixel short, which showed with some fonts only.
  - Tags used to take the rest and never be narrower than every sample's tags, measured over
    the whole library at each change; dropped.
  - One spacer cell more than the columns shown made a phantom column that took a share of the
    free width.
  - A zero-width `<col>` for the × column was shared the free width by WebKit, hence taken out.
  - Striping by `nth-child` alternated differently as the virtual list scrolled.
  - A row without a background of its own had its text smoothed differently by WebKitGTK and
    looked bold next to a striped one.
- **Hiding columns**: `knownColumns` was added for Rate, Bits and Size, which a choice stored
  before them showed because the stored choice never named them.
- **Visual feedback**: the toast is in inverse video because the design's grey box was hardly
  seen over the rows.
- **Multiple selection**: `user-select: none` on `body` was added because a Shift+click
  selected the page's text from the last place clicked.

### Left column

- **Left column**:
  - Done after the design. Recently played, in the design, was left for later.
  - The design opened a new collection; it is not opened here, so that samples can be dragged
    onto it at once.
  - Counts following the list were asked on 5 December 2026; a first version left each
    section's own filter out of its counts, as shops' faceted searches do, and was refused.
  - `NO_COUNT` is "" since 5 December 2026, "-" before.
  - The trash is freedesktop `~/.local/share/Trash` on Linux, the Finder's on Mac.
- **Folders tree**: a folder holding a single folder shares its line because packs are often a
  few empty folders deep. `query::Filters` was introduced because `search_in` and `similar`
  took too many arguments.
- **Tags**: the handle that shared the left column's height between collections and tags went
  with the design, the whole column scrolling.

### Files

- **Show in Finder / file manager**: `gdbus` comes with GLib, which Tauri needs anyway.
- **Export**: a different file of the same name is numbered because two packs' samples are
  often named alike. A sample's own folder chosen as destination copies nothing. An example of
  a file that cannot be copied: a disk unplugged.
- **Conversion**: a pure-Rust encoder (`hound`, `flacenc`) was tried and dropped: two formats
  only, and streaming FLAC needed care ffmpeg already takes. The Homebrew and MacPorts folders
  are searched because an app opened from the Finder or the Dock gets a minimal `PATH`, unlike
  one launched from a terminal.

### Look

- **Colours**: coloured whole rows were tried (a tint after the sample's tags) and dropped: a
  sample with tags of several colours showed only the first one, which misled.
- **Themes**:
  - The six genre palettes of before were dropped for the design made beforehand.
  - A slider for any accent hue was taken out, leaving eight swatches.
  - The accent's contrast measured every 5° of hue: 3.86 at worst on the light background, 9.15
    on the dark.
  - A palette remembered from before is no longer an option and falls back to System.
  - Favorites and Type went from the header to the left column.
- **Spacing**: the stylesheet's comments were taken out on 21 November 2026, as asked.

### Analysis

- **Tempo and key**:
  - The ACID chunk's own tempo field was measured on the Linux library: 120 in 461 of the 466
    files having one, whatever the sample, while beats ÷ length gave the tempo of the name 348
    times out of 348, and the root note the key of the name 348 times out of 348; on that
    library the chunk gives an exact tempo to 118 samples more (113 of them were estimates from
    the length).
  - symphonia's tags were measured too: only 18 files (music MP3 and FLAC, no WAV) have any.
  - Emptying the edit box used to mean automatic, which with the detection gave a tempo back at
    once: "auto" through the row menu replaced it.
  - Clicks on BPM, Key, Loop and Type cells used to play at once, which made editing noisy and,
    once the delay came, silenced a third of the row (Autoplay seemed broken once the Type
    column was added); the first click of a double-click on a row of a multiple selection
    reduced the selection, so an edit "for the whole selection" never reached more than one
    row.
  - A `library-changed` event closed an edited cell at once while the background pass told its
    progress every 5 s.
  - On the 3287 samples of the Linux library: tempo from the name for 51 %, from the length for
    11 %, key for 30 %.
- **Duplicates**:
  - On the Linux library a pack's same loop named after two instruments ("Sax_Jam_1",
    "Trumpet_Jam_Dry": same peaks, same LUFS) differed by 24 bytes of metadata, hence the peaks
    rather than the file's bytes.
  - On its 3248 samples measured, 2 groups at first, both real, then 7 once copies in another
    folder were scanned, none false.
  - A search of that library took 0.15 s, the index doing the work.
  - The folder under the name is there because two samples of one sound often have the same
    name.
- **Timbre**: `timbre::rank` takes 33 ms for 3356 samples in release.
- **Tempo detected from the sound**:
  - Before 25 November 2026 a sound over 64 s got no tempo, which was reported as a tempo not
    detected.
  - A width of 0.4 octave for long pieces was narrower: clicks at 84 were taken for 112.
  - `measured` = 6 measured the library again once; about 0.3 s more for a piece of 4 minutes
    in a release build.
  - Tried on 126 loops of the ModernBeats demos and of `samples/`, each repeated to 100 s:
    right 74 %, twice or half 10 %, 3:2, 4:3 or their inverses 11 % (dotted rhythms), the rest
    parts without drums; laid over one beat only, 60 % right and a third neither right nor an
    octave.
  - An autocorrelation of the envelope at one to four beats was tried first: 56 % right, the
    4:3 errors a third of the set.
  - Not tried on pieces whose tempo is known until 13 December 2026: the five the detection
    was asked for have none written.
  - On 13 December 2026, `steady_tempo` (the attacks of three parts of 30 s laid over one
    another, by tenths of a BPM from 60 to 200, the usual tempos preferred within 0.7 octave)
    was measured on pieces of known tempo, within 4 %: GiantSteps Tempo (664 Beatport previews
    of 2 min, electronic music, the crowd's tempos of `annotations_v2`; audio from JKU's copy)
    right 50.6 %, right or at another octave 76.4 %, its misses mostly half (167) and 2:3 (90,
    a 128 taken for an 85); 198 pieces of the Lakh MIDI Dataset (`clean_midi`, one per artist,
    a single tempo, 4/4, drums, over 150 s) rendered by FluidSynth with FluidR3_GM, right
    76.8 %, 88.4 % at another octave. bpm-key (librosa's method, its default prior) on the same:
    79.6 % and 92.9 %, 80.3 % and 97.5 %, hence its estimator for these sounds.
  - Its prior's centre and width were tried (100 to 140, 0.4 to 1.3 octave): its default, 140
    and 1.3, was best taken over both sets (a centre of 120 gave 84.3 % on the MIDI pieces but
    64.9 % on GiantSteps).
  - Blocks of 30 s voting gave what the whole sound gave (78.5 % and 80.8 %); the first block
    alone, their median or only the three at the quarters did no better. Refining the tempo
    voted to a tenth of a BPM on samplz's attacks (`piled`, within 3 %) did not help: within 1
    BPM 71.1 % against 70.0 % on GiantSteps, 78.3 % against 80.3 % on the MIDI pieces.
  - The MIDI pieces' tempo is the one written in their file, sometimes half or double the one
    counted; neither set is of dub or reggae, where a groove is as much 70 as 140.
  - Then on the user's own music (`~/Musique`, 1578 pieces of dub, electronic, funk, hip-hop,
    jazz and trance), against the BPM tags MusicBrainz Picard wrote (AcousticBrainz, itself an
    estimate): bpm-key agreed far more (dub 89 % against 46 %, electronic 75 % against 63 %),
    but read the dub at twice its tempo: on 29 pieces the user knows to be under 100 BPM, 3
    under 105 with bpm-key's prior (140), 25 with 100, 29 with 80. A prior per genre (the file's
    genre tag, its folder's words) was offered and declined: Double and Halve tempo instead.
  - Measured on the 1670 loops of the Linux library whose name gives the tempo (the experiment
    is not kept in the repository): right 62.9 % of the time, half or double 15.1 %, 63.7 %
    under 4 s; the tempo is among the candidates for 92.1 % of them.
  - Measured again on 15 November 2026, on the 1672 loops (by their ACID chunk, words or tempo)
    whose name gives the tempo: right 57.2 %, within 1 BPM 64.5 %, half or double 11.8 %, 41 %
    under 4 s; the same with the values stored a few days before, so no regression: the first
    set was chosen otherwise (63.7 % under 4 s).
  - The tempo from the length alone was right 44.1 % of the times it answered (64 % of them),
    not the 87 % measured earlier on another set.
  - Moving the likelihood's centre took the "half" errors from 288 to 1 and the "double" ones
    up to 458, a dub groove labelled 140 being as much a 70.
  - On that library: 623 loops get a detected tempo, 376 of them had none.
  - stratum-dsp 1.0 (pure Rust), measured before, found the right tempo for 34 % of the 795
    samples whose name gives it (35 % under 4 s), the right key for 13 % of 974 (mostly a fifth
    off), 158 ms and up to 600 MB per file for two minutes of sound: not used.
- **Loop or one-shot**: on the Linux library, 466 decided by the chunk, 2295 by the words, 540
  guessed from the tempo; effects and fills were taken for loops when their length happened to
  give a whole tempo, hence their words.
- **Kind of sound**: LANDR's and Splice's categories were both compared, then chosen one by
  one. On the Linux library: 3303 samples, 1061 typed from their folders only. Replacing the
  hovered family's button lost the click, hence only the right pane redrawn.

### Inspector and Similar

- **Inspector**:
  - Placed on the right of the list after the design.
  - 2092 of the 3198 WAV files of the Linux library have a `LIST/INFO` chunk, Future Loops and
    Splice among them.
  - Splice's KSHMR loops carry only a URL in an AIFF's `NAME` chunk.
  - A background on the panel itself did not help against the bold-looking text in WebKitGTK;
    checked in MiniBrowser.
- **Similar**: the whole library rather than the 30 nearest costs 0.27 s against 0.15 s for
  3359 samples in a debug build, the ranking being done anyway. Coloured reference rows were
  tried and dropped: inverse video too strong, tints of `--wave` (like the selection) or
  `--signal` not liked.

## Design decisions

- **Named samplz**: the version was numbered again from 1.0.0 when the repository was made
  public.
