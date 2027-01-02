# Changelog

All notable changes to samplz are written here, after [Keep a Changelog](https://keepachangelog.com/en/1.0.0/). Version numbers follow [Semantic Versioning](https://semver.org).

## [Unreleased]

## [1.7.0] - 2027-01-02

### Added

- More of the interface works with the keyboard: F4 chooses a sample's type and Shift+F4 switches loop or one-shot, + and - zoom the waveform, Shift+← → move along it and 0 shows it whole, and the arrows resize the left column and the playback bar once their edge has the focus.
- Screen readers are told what the waveform shows, when the samples begin and end being analysed, when a tempo or a key is refused, and whether the side columns are folded.

### Fixed

- Screen readers say "no samples" for a collection, a type, a format or a view of the left column holding none of those listed, instead of its name alone.
- Detect BPM no longer gives a sound longer than 64 s as a reason for finding no tempo: theirs is looked for too.
- On Linux, a scanned folder holding one that cannot be read is followed, in the app and by `samplz watch`: the unreadable folder alone is reported, where the whole scanned folder was left out.
- The search finds a file whose name holds its accents apart from their letters, as names written on an old Mac disk do: typing "été" missed it.
- An AIFF file no longer plays a few bytes of what follows its sound, which could click at its end.

## [1.6.0] - 2027-01-01

### Added

- The audio device sounds play through can be chosen in Settings › Audio: speakers, headphones, an audio interface. While it is not connected, the system's default output plays.
- Linux: the driver can be chosen there too: ALSA, PulseAudio or PipeWire, or JACK.
- Settings › About › Debug information: versions, audio output and counts, to copy into a bug report. It holds no path and no name of a file, folder, collection or device.

### Changed

- The volume knob is in decibels, and at 0 dB by default: sounds play at their file's own level, as in a DAW, instead of 3.9 dB below. A volume you had set is kept.

### Fixed

- Linux: samplz plays through PulseAudio when ALSA does not open, instead of staying silent.
- An audio output lost while samplz runs (sound server restarted, sound card unplugged) is opened again by the next sound played, instead of staying silent until the next launch.

## [1.5.0] - 2027-01-01

### Added

- Apple Loops are read: CAF files holding AAC, refused until now, and the few whose channel layout is badly written.

### Changed

- The handles that resize the columns show as short lines in the list's header.

### Fixed

- The Name column has its handle whichever columns are shown: with Folder hidden, it could not be widened, and long names stayed cut short.
- samplz no longer takes every core of the processor while another app fills a scanned folder, as GarageBand and Logic Pro do when they download their sounds: the list is refreshed once at a time.
- Searching a large library with many samples in collections is much faster: 0.2 s instead of 5.6 s of computing for 38,000 samples.
- M4A files holding ALAC above 44.1 kHz show their true sample rate and length, and CAF files holding ALAC their bit depth, instead of 0.
- A damaged CAF file no longer makes samplz quit.
- The file `samplz.db-wal`, beside the database, no longer grows to several times its size while samples are measured, and is emptied when samplz quits.

## [1.4.0] - 2026-12-29

### Added

- Settings › About has a link that opens the folder of the database, where collections, favorites and what was set by hand are kept.

### Changed

- The window of a new version shows what changes with its formatting (headings, lists, code), no longer as raw Markdown.
- A scan and the measuring of the samples show how far they are above the list, no longer at the bottom of the window. The list is no longer dimmed during a scan.

### Fixed

- Using samplz while samples are being measured no longer fails with "database is locked", nor stops the measuring until the next launch.

## [1.3.0] - 2026-12-29

### Added

- A scanned folder renamed or moved, "not found" until now, is told where it is with Locate…, in the Folders window: its samples keep their collections, favorites and what was set by hand. Renamed where it was, samplz finds it by itself and asks at launch whether to follow it.

### Fixed

- On the Mac, a file or folder renamed within seconds of being made (a pack just unzipped) keeps its collections, favorite and what was set by hand: it came back as a new sample. So does one renamed twice in a row, or whose old name is taken at once by another.
- A file or folder renamed or moved inside a scanned folder while samplz was closed keeps its collections, favorite and what was set by hand: it came back as a new sample at the next launch.
- A sample saved by a program that first renames the previous version (`kick.wav` to `kick.bak`) keeps its collections.

### Security

- The command line shows its error messages without their control characters too, as it does a file's name.

## [1.2.2] - 2026-12-21

Thanx Nodens for the tests!

### Added

- A Windows installer, ffmpeg included, updated by samplz itself like the Mac's and Linux's packages. Not yet signed: Windows warns before its first run.
- Scanned folders with the same name ("samples") are told apart in the Folders tree by the folders above them: "samples — Splice", "samples — Music".
- The inspector can be widened by dragging its left edge, or with the arrow keys, and remembers its width. A value cut short at its top (Format, Folder…) shows whole in its tooltip.

### Changed

- The collections and folders that unfold, in the left column, show a chevron that turns down when unfolded, rather than a small triangle that read as a dot.

### Security

- A ReCycle loop (.rex, .rx2) saying it holds more sound than its file does is no longer read: a file of a few kilobytes could ask for gigabytes of memory.
- A sound whose header says a sample rate no sound has (a few hertz, or millions) plays untouched instead of crashing samplz when its tempo or pitch is changed.
- The folders followed while samplz runs no longer take a link for a sample, as the scan never did, and a pipe named as a sound no longer stops them being followed.
- A collection inside another is always exported below the folder chosen, whatever its name ("..").
- The interface runs under a content security policy: only samplz's own scripts and styles are loaded.
- Exporting or converting a sample no longer writes through a hidden link a pack came with, which could replace a file elsewhere on the disk.
- The command line shows a file's name without its control characters, which a terminal would have obeyed.
- An update is refused when its signature is not that of the version announced.
- ffmpeg is told to read a sample from the disk only, never from an address a file named as a sound would give.

## [1.2.1] - 2026-12-15

### Fixed

- The .rpm is signed, as Fedora requires: it installs with a double-click, and samplz updates itself, once the key is imported with `sudo rpm --import https://samplz.app/samplz.asc` ([how](https://samplz.app/faq.html#rpm)).

## [1.2.0] - 2026-12-14

### Added

- Before an update changes the library's database, a copy of it is made in `backups/` beside it; the two latest are kept.

### Changed

- Similar's Compare by sliders are now a bar above the list, shown as soon as Similar is on, rather than a window behind a button.
- In Similar, the references' rows stand out on a background of their own, a 2 px line in the accent under the last one.
- The app's icon has its amber bars on a black tile, on the Mac, Linux and Windows alike.
- The app's identifier is now `app.samplz.desktop`, after the site's domain. On updating, the interface's settings (theme, columns, volume…) and the window's size and place start afresh; the library is kept.

### Fixed

- The window's size and place are kept even when the app is stopped without closing its window (Ctrl+C in a terminal, a crash).
- On Linux, the window declares its icon, shown by desktops other than GNOME when the app has no menu entry (an AppImage run as it is, `cargo run`).
- Putting samples in a collection, marking them as favorites or loops, or changing their tempo, key or type while a scan or the waveforms' pass runs no longer fails with "database is locked".

## [1.1.0] - 2026-12-13

Thanks to Païkan for the first feedback.

### Added

- Rename a collection: "Rename…" in its right-click menu, or F2 on it; its samples and its colour stay.
- While a sample is analysed, the middle of its waveform shows how far it is, and how many samples are left to analyse.
- Double tempo and Halve tempo, in the row menu's Detect BPM…, for the whole selection: a piece read at twice or half its tempo is put right at once.
- Collections go one inside another, as folders, one level deep: "New collection inside…" and "Move to…" in a collection's menu, or a collection dragged onto another; opening one lists the samples of those inside it too, and each counts them all. They fold with their arrow, or ← and →.

### Changed

- The tempo of a sound over 64 seconds, a piece of music, is found far more often: right about 4 times in 5 on pieces of known tempo, against 1 in 2 to 3 in 4 before. Those sounds are measured again once, in the background.
- Collections replace tags, which were too close to them to tell apart. The inspector's box (Ctrl+T) now puts the selection in collections, made when missing (`track-12/drops` makes one inside the other); `#name` in the search box finds a collection's samples, and several combine; the left column's Untagged is now Unsorted, the samples in no collection.
- A collection's name is lowercase with a dash for each space ("Track 12" is `track-12`); two collections side by side cannot share a name, in different places they can.
- Exporting a collection puts the samples of those inside it into folders of their names.
- The command line's `samplz add`, `samplz remove` and `samplz collections` replace `tag`, `untag` and `tags`.

### Removed

- Tags, the left column's Tags section and the list's Tags column. The tags and collections of a library made with 1.0.0 are not kept.

### Fixed

- On Linux under Wayland without XWayland, the window opens (it did not open at all); dragging samples out then does not work.
- With NVIDIA's own driver on Linux, the window is no longer blank.
- The AppImage can be added to the system's menu by AppImageLauncher 2, which refused it ("Failed to register AppImage in system via libappimage").
- A file name holding "DM" or "CM" (often a pack's initials, as "DM_Booms_&_Impacts") no longer gives the sample a minor key.
- A sound over 64 seconds is cut into regions to its end, not only in its first minute, and regions too close to tell apart on screen are joined until you zoom in.
- The waveform of a sound over 10 seconds zooms in down to a few seconds, where it stopped at about a third of the sound. The sounds concerned are measured again once, in the background.

## [1.0.0] - 2026-12-11

The first version published, under the name samplz: it was called samplr before, and never published under that name. A samplr library (tags, collections, favorites) is taken over at the first launch; the settings of its interface and its window's size start again from their defaults, and the samplr app, if installed, is to be uninstalled.

### Added

#### Packages

- Packages: a universal `.dmg` for the Mac (Apple silicon and Intel, macOS 11 or later), an AppImage, a `.deb` and an `.rpm` for Linux, built for each version by GitHub Actions, the Mac's signed with an Apple Developer ID and notarised by Apple, so that macOS opens it at once; each bundles an ffmpeg of its own, audio only, under the LGPL, which writes every format, OGG Vorbis included.

#### Library

- Scan a sample folder and its subfolders (WAV, AIFF, FLAC, MP3, OGG, M4A, CAF holding PCM audio, and ReCycle's `.rex` and `.rx2`) into a SQLite database, in the system's data folder; a new scan updates without duplicates and keeps tags.
- Follow the scanned folders live: added, renamed, moved and deleted files follow, renames keep the tags; the changes made while samplz was closed are caught up with at startup.
- An unplugged disk loses nothing: its samples and their tags stay until it comes back.
- Hidden files and folders below a scanned folder (a disk's trash, `._*` files left by macOS) are never samples.
- Folders, in the left column: the scanned folders as a tree, each folder with its count; a folder opened lists its samples and those of the folders below, the search box, the filters and Similar working within it; used with the keys as a tree is.
- Remove a scanned folder: its samples leave the list but keep their tags, back if the folder is scanned again. The audio files are never touched.
- Switch a scanned folder off with its box in the Folders window: its samples leave the lists until it is ticked again, the folder still followed.
- Waveforms computed once and cached, in the background for the whole library, its progress shown in the status line.
- Loudness of each sample (integrated LUFS, peak and RMS), and its crest factor, dense or sparse, measured with its waveform.
- Exact length of MP3 and OGG files, without the encoder's delay and padding.
- ReCycle's loops, `.rex` (ReCycle 1) and `.rx2` (REX2): their slices are the regions of the waveform, and each is a loop at the tempo the file says. A `.rex` plays without the silence the file keeps between its slices.
- Duplicates: the samples that are the same sound under another name or in another folder, listed together under Duplicates in the left column, each with its folder under its name, and searched with `dup:yes`.

#### Tags, favorites and collections

- Tags, lowercase, added and removed for a whole selection; a tag no sample carries goes.
- Tags completed while typed: Tab writes the first suggestion in the tag box, and a `#` word in the search box lists the tags holding it: ← and → choose one, Tab, Enter or a click writes it, Esc closes the list; the list is announced to screen readers.
- Favorites, and a filter showing them only.
- Collections: samples gathered by hand, by the row menu or by dropping rows or files on them; names lowercase, as tags.
- A palette of colours, editable, for tags and collections.

#### Tempo, key and kind of sound

- Tempo and key from the file name, from the WAV files' ACID chunk, else the tempo from a loop's length, or detected from its sound as a last resort; set by hand, or chosen by method with Detect BPM.
- Tempo of a long sound, a piece of music rather than a loop, detected from its pulse.
- Loop or one-shot, from the ACID chunk, the words of the path or the tempo, switchable by hand.
- A loop's length in bars.
- Keys shown in Camelot notation (8A, 8B) when chosen in Settings; a Camelot key typed in a Key cell or searched (`key:8A`) is understood either way.
- The kind of sound in two levels (Drums › Kick), worked out from the path, after LANDR's and Splice's categories; set or searched with a type picker.

#### Searching

- One search box: words found in the path or the tags, `#tag`, and the filters `bpm:120`, `bpm:118-124`, `key:Am`, `loop:yes`, `type:kick`, `dup:yes`, `ext:wav`; accents and case ignored.
- The same syntax for `samplz search` on the command line.

#### Interface

- A window built with Tauri: the sample list, the collections and tags on the left, an Info panel on the right with the file's own metadata, a playback bar at the bottom.
- Preview played by samplz itself: the arrow keys browse and play, Space or the play button plays and pauses, Esc stops and selects nothing, L switches the loop without starting the sound again, the waveform cut into regions at the sound's attacks: a click plays one alone, once, a drag along the waveform several, looping with Loop, ← and → the one before or after, Enter, Space or the play button the same again, Esc forgetting them; several chosen, a click on one of them keeps them and a click on another region chooses none and stops the sound; with Autoplay off, the pointer chooses regions without playing them; once chosen they are what plays, by Space, the play button or a click on the sample's row, anything else playing being stopped; dragged out by the top or the bottom of the waveform, the regions chosen go to the DAW or the file manager as a file of their own; dragged along it, other regions are chosen.
- The time written above the waveform, and the playback bar made higher or lower by dragging its top edge, the waveform with it.
- The wheel over the waveform zooms on the time under the pointer; sideways or with Shift it moves along the sound; a double-click on the ruler shows the whole sample again.
- Pitch in semitones and cents, a target tempo and the volume, each set with a knob, changed one without the other (Signalsmith Stretch) or together as a tape.
- Drag samples into a DAW or a file manager, offered as copies.
- Similar (S): the samples that sound most like the current one, nearest first with how much each one is like it, filtered by the search box, Favorites and the open collection or folder; S on another sample makes it the reference, Shift+S adds it (or the selection) to the references, the neighbours then sounding like all of them; the references shown before the search box and at the top of the list, set apart by a line, each dropped by its × or S on its row; R plays each reference in turn; Compare by… sets how much the timbre, the brightness, the attack and the length count in the comparison.
- Multiple selection with Ctrl, Shift and Ctrl+A; a double-click edits the tempo, key, loop or type of the whole selection.
- Columns Added (the day a sample joined the library: sorted by it, the last packs added come first), and Rate, Bits and Size, hidden until chosen from the header's menu.
- Sort by any column, in natural order; resize, hide and show the columns, Folder widened past the list's edge to read long paths; a double-click on a column's edge fits it to its widest content.
- Rename a sample's file, move it to another folder, convert it with ffmpeg (WAV, AIFF, FLAC, MP3, OGG, optionally to mono, the copy keeping the tags and collections), move it to the system's trash, show it in the Finder or the file manager, or copy its path.
- Export the samples of a collection, of a tag (right-click, Export to…) or of the selection (row menu) to a folder: copies, the originals staying where they are, nothing overwritten.
- Add a folder with a progress bar, the list dimmed under a spinning wheel meanwhile, chosen with Folders… › Add a folder or dropped on the window; the folders where Splice, Ableton Live (wherever its library was moved), FL Studio, Logic Pro, GarageBand, Apple Loops, Native Instruments, Akai MPC and Loopcloud keep their sounds are offered at launch, each with its box, and again from Folders… › Detect sample folders.
- A light and a dark theme, and a System one that follows the computer, in the Geist fonts; the accent colour chosen in Settings, among eight; a header with the app's name and its search box, `/` going to it.
- The left column after the new design: All samples, Favorites, Untagged and Duplicates counted, the collections, the folders as a tree (a "+" to name a new one), the kinds of sound the library holds with their colour and count, its formats (WAV, MP3, AIFF, REX…) with their count, and the tags as chips.
- Every count of the left column follows the list: a type, a format, a tag, a view, a collection or a folder chosen, and each view, collection, folder, type, format and tag counts the samples listed that are in it; the type picker opened from the Type section counts the same way. What would give nothing is greyed, without a count.
- The list after the new design: a play button and a small waveform on each row, the part played lit; compact or comfortable rows; the columns of the design shown at first, the others a right-click on the header away.
- The inspector after the new design: the name renamed in place, Favorite and Play, the selection's tags (those of some samples only dashed, with how many carry them) with suggestions, and a box per collection; the tag bar under the list went into it.
- The playback bar after the new design: previous and next around a round play button, the waveform grey with the part played lit, the time played and the length under it, Loop and Auto as switches; an icon on Folders…, Settings…, Loop and Auto.
- A bar above the list: the view open, how many samples it lists, and what narrows them as chips, the view (Favorites, Untagged, Duplicates), the open collection or folder and the search's words, each taken out by its ×, all by Clear.
- Settings in tabs (Display, Colours, Options, Shortcuts, About), with the scale of the whole interface, from 50 to 200 %; the Folders window as wide as the window allows, for long paths.
- The keyboard shortcuts listed in Settings, with the Mac's keys on a Mac.
- Accessibility (WCAG 2.2 level AA as the aim): a button, a switch or a slider reached with Tab is used with its own keys, every window and control has a name for screen readers, and text keeps its contrast on both themes; menus open with Shift+F10, a column's header sorts with Enter and resizes with Shift+← →, F2 edits a tempo, the left column's lines are pressed with Enter, and the single-key shortcuts can be switched off.
- F makes the selection favorites, as Ctrl+D; adding samples to a collection, or taking them out, is told for a moment above the playback bar.
- The window's size, the theme, the columns and the playback settings remembered between launches.
- Converting: a format the ffmpeg installed cannot write (OGG Vorbis with Homebrew's, built without libvorbis) is greyed in the Convert window, the encoder it lacks said, instead of failing once asked.
- On a Mac, the scroll bars always shown, in the theme's colours, whatever the system's "Show scroll bars" setting: the list scrolling sideways could not be seen.
- Updates: at each launch samplz asks GitHub whether a newer version is out, and offers it in the header; Install and restart downloads it, checks its signature, installs it and starts samplz again, for the Mac's package, the AppImage, the `.deb` and the `.rpm`. Switched off in Settings › Options; Settings › About › Check for updates looks when asked.
- samplz is free: a Support button at the right end of the header, and an About tab in Settings (the version, the licence, the source code), open its Ko-fi page in your browser.

#### Command line

- `samplz scan`, `list`, `search`, `tag`, `untag`, `tags`, `fav`, `unfav`, `folders`, `remove-folder`, `watch`, `play`, `wave` and `waveforms`; `--json` for scripts on any command.
- `samplz similar`: the samples that sound most like a given one (timbre, brightness, noise, attack, length), nearest first.

[Unreleased]: https://github.com/nd-/samplz/compare/v1.7.0...HEAD
[1.7.0]: https://github.com/nd-/samplz/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/nd-/samplz/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/nd-/samplz/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/nd-/samplz/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/nd-/samplz/compare/v1.2.2...v1.3.0
[1.2.2]: https://github.com/nd-/samplz/compare/v1.2.1...v1.2.2
[1.2.1]: https://github.com/nd-/samplz/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/nd-/samplz/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/nd-/samplz/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/nd-/samplz/releases/tag/v1.0.0
