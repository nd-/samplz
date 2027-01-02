# samplz - sample manager

What samplz does, feature by feature, written for users. The app is still a work in progress,
so a feature that is not finished or not tried everywhere says so.

## Welcome

### Meet samplz

samplz is a desktop sample manager for Linux and macOS, for musicians whose sample packs pile
up on their disks. It finds a sound again, plays it at once and drags it into your DAW, without
ever moving your files unless you ask.

- **Your folders, as they are.** samplz indexes your sample folders and follows them live.
  Files stay where they are, so your DAW projects keep finding them.
- **Worked out from your samples.** Tempo, key, loop or one-shot, the kind of sound, the length
  in bars and the loudness are read from names, file headers and the sound itself.
- **One search box.** Words, collections and filters such as `bpm:118-124`, `key:Am`, `loop:yes` or
  `type:kick`.
- **Heard right away.** The arrow keys browse and play. Pitch and tempo can be changed
  separately, so you hear a loop in your track's key and tempo.
- **One sound leads to another.** Similar lists the samples that sound most like the one you
  are listening to.
- **Sorted your way.** Collections, one inside another as folders, favorites and colours,
  kept in samplz's database and never written into your audio files.
- **Made for your DAW.** Drag samples or parts of them into it, and rename, move, convert,
  export or trash files from samplz.
- **A command line too.** Scanning, searching, collections and Similar are also `samplz` commands,
  with JSON output for scripts.

## Quick start

### System requirements

- **Mac:** macOS 11 or later, on Apple silicon or Intel.
- **Linux:** a 64-bit Intel or AMD computer (x86_64) with glibc 2.35 or later: Ubuntu 22.04,
  Debian 12, Fedora 36 and later.
- **Windows, experimental:** each version has an installer, for 64-bit Windows (x64), not signed
  yet (Windows warns before its first run) and never tried on a real machine.
- **Nothing else to install:** each package carries its own ffmpeg, for conversions.
- **No account, no licence key:** samplz is free software, and works without the network.

### Installation

The packages of each version are on [samplz.app](https://samplz.app/#download) and on
[GitHub Releases](https://github.com/nd-/samplz/releases).

- **Mac:** open the `.dmg` and drag samplz into Applications. It is signed with an Apple
  Developer ID and notarised by Apple: macOS opens it without a warning.
- **Debian, Ubuntu:** the `.deb`, with a double-click or `sudo apt install ./samplz_*.deb`.
- **Fedora:** the `.rpm`. Fedora installs only a package signed by a key it knows: tell it
  samplz's once, with `sudo rpm --import https://samplz.app/samplz.asc`, then double-click the
  `.rpm` or run `sudo dnf install ./samplz-*.rpm`.
- **Another Linux distribution:** the AppImage. A browser saves it without the right to run:
  `chmod +x samplz_*.AppImage`, then run it. The `.deb` and the `.rpm` use the system's
  WebKitGTK; the AppImage carries an older one of its own, which a much newer system may not
  draw with.
- **Updates:** once installed, samplz tells you when a new version is out and installs it for
  you (see *The interface*).
- **From its code:** samplz can also be built from its code, as its
  [README](https://github.com/nd-/samplz#from-the-code) tells. The command line has no package:
  it is only had this way.
- **At the first launch,** add your sample folders: see *Adding folders*.

## Using samplz

### The window, part by part

![The samplz window, each part numbered from 1 to 16](images/interface.png)

1. **Search box:** words, `#collections` and filters such as `bpm:120`. See *Searching*.
2. **Library:** All samples, Favorites, Unsorted and Duplicates, each with its count.
3. **Collections:** samples gathered by hand, one collection inside another as folders. Rows
   of the list can be dropped on one.
4. **Folders:** the scanned folders as a tree. A click on one lists its samples.
5. **Type:** the kinds of sound the library holds. The "…" button opens every type.
6. **Format:** the files' formats (WAV, MP3, REX…). A click shows one only.
7. **The bar above the list:** the view open, how many samples it lists, and the filters in
   use, as chips.
8. **Column headers:** click one to sort, drag its edge to resize it, right-click to show or
   hide columns.
9. **A row:** its play button, its small waveform, its name and its values. The selected row
    is lit.
10. **The inspector:** the selected sample's name, key, tempo, length and format, then
    Favorite and Play, its collections and its details.
11. **Transport:** previous, play or pause, next.
12. **The waveform:** the time ruler above it, a dashed line before each attack, and the
    playhead. See *Regions*.
13. **Play** (the LOOP, AUTO and TAPE switches) above **Transpose** (Pitch and Fine) and
    **Tempo** (BPM). See *Pitch and tempo*.
14. **Volume** knob.
15. **Folders…**, **Settings…** and **Support**, which opens samplz's Ko-fi page in your
    browser.
16. **Status line:** how many samples are listed, and the sound playing.

### Your library

#### Adding folders

- **Folders… › Add a folder** opens the system's folder chooser. You can also drop a folder
  from your file manager anywhere on the window.
- A strip above the list shows how far the scan has gone, with the folder's name and how many
  files are done; the list stays usable. Files added or renamed during a long scan are not
  missed.
- **Sample folders of other apps.** At first launch, samplz offers the folders where these apps
  keep their sounds, when it finds them on your computer, each with a box to tick:
    - Splice;
    - Ableton Live (its User Library, packs and browser folders, wherever they were moved);
    - FL Studio;
    - Logic Pro, GarageBand and Apple Loops;
    - Native Instruments;
    - Akai MPC;
    - Loopcloud.

  The folders you leave unticked are not offered again. **Folders… › Detect sample folders**
  offers them all again later. These locations come from each vendor's documentation and have
  not all been checked on a real installation yet.
- **Not covered:** Splice keeps the tempo, key and tags of its samples inside its own app, so
  samplz cannot read them. Cubase, Studio One and Reason keep their sounds in closed archives.

#### Audio formats

- **Read:** WAV, AIFF (`.aif`, `.aiff`), FLAC, MP3, OGG, M4A, CAF (Apple Loops)
  holding PCM, ALAC or AAC audio, and ReCycle's loops, `.rex` and `.rx2` (see *ReCycle loops*).
- **Exact lengths:** MP3 and OGG lengths are read without the encoder's added silence, so a
  one-second loop really lasts one second.
- **Unreadable files** are counted and skipped, and never stop a scan.

#### Following your folders live

- While samplz is open, the scanned folders are followed: samples added, deleted, renamed or
  moved show up at once.
- **A rename or a move keeps the sample's collections and favorite**, for a file or a
  whole folder below a scanned one. A scanned folder itself renamed is "not found":
  at the next launch, samplz looks beside it for a folder holding its samples, and asks whether
  to follow it there. Moved elsewhere, tell samplz where with Locate… (see *The Folders
  window*).
- **Changes made while samplz was closed** are caught up with at the next launch. A file or
  folder renamed or moved meanwhile, inside the same scanned folder, keeps its collections and
  favorites too: samplz knows its samples by their size and date, once their waveform was
  measured. Between several files alike, it does not guess, and takes them for new ones. Open
  samplz before running `samplz scan` on such a folder, which would add them as new ones too.
- **An unplugged disk loses nothing.** When a scanned folder disappears, its samples stay in the
  library, in their collections, until it comes back.
- **What is never a sample:** hidden files and folders below a scanned folder, such as a disk's
  trash or the `._*` files macOS leaves on shared drives.

#### The Folders window

- As wide as the window allows, so that long paths can be read. It lists the scanned folders,
  each with its number of samples, and "(not found)" when a folder is missing from the disk.
- **Switch a folder off** with its box: its samples leave every list and search, but the folder
  is still followed. Tick it again and they are back at once, with nothing scanned again.
- **Locate a folder not found:** renamed, moved, or its disk under another name, it has a
  **Locate…** button. Choose where it is now, and its samples follow with their collections,
  favorites and what you set by hand. When a folder beside it holds its samples, a **Use**
  button with its name spares you the choosing. A folder holding less than half of its samples
  is refused. Do not remove it to add it under its new name: its samples would be out of their collections.
- **Remove a folder:** its samples leave the library but stay in their collections, and come
  back if the folder is scanned again. The audio files are never touched.

#### Measured in the background

samplz measures every sample once, in the background, and keeps the result. The strip
above the list shows the progress ("Analysing your samples…"). Changing a file measures it
again. The measurements are:

- **its waveform;**
- **its loudness:** integrated LUFS (EBU R128, the broadcast standard), sample peak and RMS;
- **its crest factor**, the gap between peak and RMS: high for a sparse, punchy sound, low for
  a dense or compressed one;
- **its attacks**, which cut the waveform into regions (see *Regions*);
- **a tempo detected from the sound,** for loops (see *Tempo*);
- **a fingerprint of its timbre**, used by Similar.

On a release build, this takes about 5 ms per sample.

### What samplz works out

Each value below is worked out automatically, and each can be set by hand. A value set by hand
always wins; a value that was guessed is shown greyed or with "≈". Nothing is written into your
audio files.

#### Tempo

samplz takes the tempo from the first of these sources that gives one:

1. **The file name**, in the conventions sample packs use: "Djembe 100BPM D#m",
   "YCE_120_Gm_Horns".
2. **The WAV file's ACID chunk:** its length in beats, divided by the duration. A ReCycle
   loop's own tempo counts the same way.
3. **The loop's length**, when it gives a whole tempo between 70 and 180 BPM ("≈ 120").
4. **The sound itself**, as a last resort, for loops and for long sounds. On a test library of
   1,672 loops whose name gave the tempo, this was right about 6 times in 10. Most of the misses
   were half or double the tempo. A sound over 64 seconds, a piece of music rather than a loop,
   has its tempo found from its pulse alone, each half minute of it voting: on 664 pieces of
   electronic music and 198 pieces of pop and rock of known tempo, right about 4 times in 5,
   and right or at half or double the tempo more than 9 times in 10.

Other ways to set it:

- **By hand:** double-click a BPM cell and type the tempo. Empty or `-` means no tempo, to
  silence a wrong guess.
- **Detect BPM…** in the row menu picks one method (name, file, length or sound) and shows what
  each one gives for the sample.
- **Double tempo** and **Halve tempo**, at the end of Detect BPM…, double or halve each selected
  sample's own tempo, kept as set by hand. The sound says the beat more surely than whether a
  groove is counted at 80 or at 160 (a dub is often read at twice its tempo): an album read at
  the wrong octave is put right in two clicks.
- **Automatic** goes back to the guess.

#### Key

- From the file name ("Am", "F#m", "Cmaj"; a lone letter counts only next to a tempo, so
  "Kick_A" is not in A, and "DM" or "CM" give no key, being as often initials or major as
  minor), else from the ACID chunk's root note.
- Double-click a Key cell to set it, in any spelling: it is shown in sharps.
- **Camelot notation** (Settings › Display › Keys): keys are shown as on the Camelot wheel DJs
  use, "8A" for A minor, "8B" for C major. Two keys mix well when their numbers are the same or
  next to each other, and sorting by Key puts them in that order. A Camelot key can be typed in
  a Key cell or searched (`key:8A`) whatever the setting.

#### Bars

A loop's length in bars of four beats: "4 bars", "1 bar", or "2 beats" under a bar. "≈ 4.5
bars" means the length is not a whole number of bars, for instance because of a reverb tail. It
is shown in the inspector, the playback bar and the Length cell's tooltip.

#### Loop or one-shot

- Decided by the ACID chunk, else by the words of the file name, then of its folders: "loop",
  "loops"; "one shot", "hit", "fx", "fill"…
- Else a sample with a known tempo is guessed to be a loop.
- Double-click the Loop cell to switch it, or press Shift+F4.

#### Kind of sound

![The type picker: a search box, the families on the left, the subtypes of the one pointed at
on the right](images/type-picker.png)

- Two levels, a family and a subtype: "Drums › Kick", "Guitar › Electric", "Vocals › Chop".
  There are 12 families and about 120 subtypes, after LANDR's and Splice's categories.
- Worked out from the words of the file name and its folders: "Atmos Flute" is a flute, and
  `HITS/Kick/MP2_Drums_1.wav` is a kick.
- Double-click the Type cell, or press F4, to open the **type picker**:
    - type to search;
    - your five last types are listed first;
    - the families sit on the left, the subtypes on the right;
    - it works with the keyboard.
- The Type section's **"…"** opens the same picker to filter the list by any type or subtype.
  There, each family and subtype shows how many samples of the list it holds; one holding
  none is greyed, without a count.

#### From inside the file

The inspector's Details list what the file says about itself: the title, the album (often the
pack's name), the artist, the genre, the comment, the copyright and the software. It reads the
`LIST/INFO` chunk of WAV files, ID3 tags of MP3, and Vorbis comments of FLAC and OGG.

#### Duplicates

- samplz finds the samples that are **the same sound** under another name or in another folder:
  a pack copied twice, a download kept next to its sorted copy, or one loop a pack sells under
  two names.
- **Duplicates**, in the left column, lists them with their count. The samples of one sound are
  listed together, each with its folder under its name, a line between two sounds.
- Sounds are compared on their waveform and their length, not on the file's bytes, so two files
  that differ only by their metadata are still found. A copy converted to a lossy format (MP3,
  OGG) is another sound.
- samplz only shows them. Nothing is deleted for you: trash the copies you do not want from the
  row menu.
- A sample counts once it has been measured by the background pass.

### Searching

![The search box with a tempo filter, then "#" typed: the collections are listed under it,
the first one active](images/search-collections.png)

- **One search box** at the top. Press `/` to reach it from anywhere.
- **Every word must match,** in the file's path or in the name of a collection holding the
  sample (or holding that collection). Case and accents are
  ignored.
- **Filters**, which combine with each other and with words:

| Filter                 | Finds                                                                                                                                                                |
|------------------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `#kicks`               | the samples of the collection "kicks" and of those inside it; `#track-12/drops` when several are named "drops". Type `#` and your collections are listed under the box: **← →** choose one, **Tab**, **Enter** or a click writes it, **Esc** closes the list. Several combine: `#kicks #dark` lists the samples in both |
| `bpm:120`              | a tempo of 120                                                                                                                                                       |
| `bpm:118-124`          | a tempo between 118 and 124                                                                                                                                          |
| `key:Am`               | the key of A minor, in any spelling (`key:bbm`) or in Camelot (`key:8A`)                                                                                             |
| `loop:yes`, `loop:no`  | loops, or one-shots                                                                                                                                                  |
| `dup:yes`, `dup:no`    | samples that are the same sound as another one, or not                                                                                                               |
| `type:drums`           | a family                                                                                                                                                             |
| `type:kick`            | a subtype, in any family                                                                                                                                             |
| `type:guitar/electric` | a subtype of one family                                                                                                                                              |
| `ext:wav`              | files of one format, by their extension (`ext:mp3`, `ext:rx2`…)                                                                                                     |

- **Left column:**
    - **All samples**, **Favorites**, **Unsorted** (in no collection) and **Duplicates**, each
      with its count;
    - your **collections**, as a tree (see *Collections*);
    - your **folders**, as a tree: the scanned folders and the folders below them, each with
      its count. Two scanned folders with the same name are told apart by the folders above
      them ("samples — Splice", "samples — Music"). Click a folder to list its samples and those of the folders below; the search
      box, the filters and Similar then work within it. Unfold a folder with its arrow, or with
      the keys: ↑ ↓ move, → unfolds, ← folds, Enter opens. A right-click shows it in the file
      manager or exports its samples;
    - the **types** your library holds, each with its colour and count: a click filters, a
      second click clears;
    - the **formats** your library holds (WAV, MP3, AIFF, REX…), by their extension, most
      used first, each with its count: a click filters (`ext:wav`), a second click clears.
    - **Every count follows the list.** Click or type a filter, open a view, a collection or a
      folder, and each view, collection, folder, type and format counts the samples listed
      that are in it: with MP3 chosen, WAV counts none; with a collection open, the folders
      count its samples only. What would give nothing is greyed, without a count, and stays
      where it is.
- **The bar above the list** names the view (All samples, Favorites, Unsorted or Duplicates)
  and counts the samples listed. What narrows the list shows there as chips: Favorites,
  Unsorted or Duplicates, the open collection or folder, and each word of the search. A
  chip's × takes it out, and **Clear** takes them all out.
- **Sorting:** click any column header, and click again to reverse. The order is natural, so
  "kick 2" comes before "kick 10". Missing values always go last.

### Listening

samplz plays the sound itself rather than through the web view, so every format it reads plays,
and short sounds are never cut.

#### Browsing

- **↑ and ↓** move through the list and play each sample.
- **Space** or the round play button plays and pauses, wherever the focus is: the regions you
  chose on the waveform, or the whole sample when none is chosen. **Esc** stops, selects
  nothing and forgets the regions chosen.
- **Autoplay** (the AUTO switch) on: a click on a row plays it. Off: a click only selects, so
  you can sort or drag in silence.
- **Loop** (the LOOP switch, or L) loops every sample played. Switching it never restarts the
  sound playing.
- **Previous and next** buttons sit around the play button.
- **Volume** knob, in decibels: at 0, the default, a sound plays at its file's own level. Its
  travel is tuned to sound even; a double-click brings it back to 0 dB.
- **Audio device** (Settings › Audio): the system's default output, or one of those connected
  (speakers, headphones, an audio interface). Unplugged, it stays chosen: samplz says so,
  plays through the system's default output, and goes back to it once it is plugged in again.
- **Audio driver** (Linux, Settings › Audio): Automatic, ALSA, PulseAudio or PipeWire, or
  JACK. Automatic goes through ALSA, and through PulseAudio when ALSA does not open, to the
  system's default output. The device is chosen with ALSA and PulseAudio; JACK's connections
  are made in JACK. A driver that does not open is told, and the automatic one is used.
- **Each row has its own play button**, which plays or stops that sample without changing the
  selection.

#### The playback bar

- **The selected sample's details:** its name, tempo, key, loop, length and loudness.
- **Its waveform**, in grey, with the part already played lit in the accent colour, and a
  playhead.
- **The time played** and the total length under the waveform, and a **time ruler** above it.
- **While a sample is analysed** (its waveform, loudness, tempo and attacks, measured the first
  time it is shown, or when the background pass has not reached it yet), a box in the middle of
  the waveform shows how far it is, and how many samples the background pass has left.
- **Make the bar taller** by dragging its top edge, or with ↑ ↓ once the edge has the focus: the
  waveform grows with it. A double-click on that edge, or Home, gives the bar its own height
  back.
- **Zoom:** the mouse wheel over the waveform zooms on the time under the pointer. Sideways
  scrolling (a touchpad, or Shift with the wheel) moves along the sound. A double-click on the
  ruler shows the whole sample again. With the keys, + and - zoom on the region chosen or the
  playhead, Shift+← → move along, and 0 shows it whole. A sound over 10 seconds keeps a peak every 10
  milliseconds, so that zooming goes down to a few seconds of a piece of music.

#### Regions

![The playback bar: two regions chosen on the waveform, lit, the part already played in the
accent colour](images/regions.png)

samplz cuts each sound into **regions** at its attacks: each drum hit of a loop, each stab of a
phrase, the whole length of a piece of music. A dashed line marks the start of each region.
Attacks too close to tell apart on screen make one region: on a piece seen whole, a region
holds a few hits, and zooming in parts them, down to each one. Regions chosen stay chosen
while you zoom.

- **Click a region** to play it alone, once.
- **Drag along the waveform** to choose several regions: they play from the first one's start
  to the last one's end, and loop when Loop is on.
- **Shift+click** extends the choice from the first region chosen.
- **With several regions chosen**, a click on one of them keeps them all, and a click on any
  other region chooses none and stops the sound: click again to choose that one, or drag to
  choose others.
- **With Autoplay off**, clicking and dragging on the waveform choose regions without playing
  them, as a click on a row selects it in silence. The keys below still play.
- **Once regions are chosen, they are what plays:** Space, the play button and a click on the
  sample's row play them alone. Whatever else was playing stops when you choose them, and
  Space then plays them rather than pausing.
- **← and →** play the region before or after.
- **Enter**, **Space** or the play button plays the chosen regions again. **Esc** forgets them:
  the whole sample plays again. The play button of a row always plays the whole sample.
- **Drag the chosen regions out of the waveform**, upwards or downwards, into your DAW or file
  manager. Dragging along the waveform chooses other regions instead. They arrive as a WAV file
  of their own, cut to the sample.

Sounds without a clear attack, such as pads or short hats, are a single region. Cutting regions
into a file needs ffmpeg, bundled with the packages.

#### ReCycle loops

A ReCycle file is a loop already cut into slices by its author. samplz reads both of its
formats: `.rex` (ReCycle 1) and `.rx2` (REX2).

- **Its regions are its slices**, where ReCycle cut them, rather than the attacks samplz finds.
- **It is a loop**, at the tempo the file says when that tempo gives its length a whole number of
  beats; otherwise the tempo is worked out as for any other loop.
- **A `.rex` plays as the loop it was:** the file keeps a short silence after each slice, which
  samplz leaves out, when playing, measuring, converting and dragging regions out alike.
- **A `.rx2`'s sound is compressed** without loss; samplz decompresses it. Its codec shows as
  "dwop".
- Dragged whole into a DAW, it is the ReCycle file itself that is handed over. Converted, it
  becomes an ordinary sound file, without its slices.

Neither format is published. `.rx2` is read after a description of the format published by
another project, and was checked on a pack of 168 loops sold with their WAV: the same samples,
mono and stereo, 16 and 24 bits. `.rex` was worked out from two files written by ReCycle 1, both
mono and 16 bits; stereo `.rex` files were never tried.

#### Pitch and tempo

- **Three groups**, each under its title: Transpose (Pitch and Fine), Tempo (BPM) and Vol, under
  the Play row of switches (LOOP, AUTO, TAPE). Each knob is a ring that fills from its rest
  position, its value written inside.
- **Pitch** in semitones (±24), the large knob of Transpose, and **Fine** in cents (±50), the
  small one beside it: drag a knob up or down, turn it with the mouse wheel, or use the arrow
  keys once it has the focus. Double-click it to reset it.
- **BPM:** a target tempo, written inside the Tempo knob. Turn the knob, or type the tempo on
  it once it has the focus and press Enter (Esc gives up). Every sample whose tempo is known
  plays at it. Double-click the knob, or press Backspace on it, to play each sample at its own
  tempo: the ring then stays empty and shows "—".
- **Pitch and tempo change one without the other**, through Signalsmith Stretch, and a change
  is heard at once.
- **Tape** (the TAPE switch, in the Play row) links them instead, like a tape or a
  turntable: faster is higher.
- **The playback bar shows what you hear**, with the file's own values in brackets: "100 BPM
  (120) · Bm (Am)".
- **Pitch, Fine and BPM are not remembered between launches** (Tape and the volume are), so the
  next session never starts out of tune or out of tempo.

### Similar: sounds like this one

![Similar: the Compare by bar and its four sliders above the list, the reference at its top,
and the Match column](images/similar.png)

- **S** on a sample lists the whole library, the sounds most like it first. Each sample has a
  Match percentage, and its exact distance in the tooltip.
- **Compared on timbre:** the tone colour (MFCC), brightness, noisiness, attack and length. No
  AI model or GPU is needed: a library of 3,000 samples ranks in a fraction of a second.
- **Compare by:** while Similar is on, a bar above the list shows four sliders, Timbre,
  Brightness, Attack and Length, from 0 to 200 %; the keys stay with the list, Tab reaches
  them. Raise what matters to you, or set one to 0 to leave it
  out: with Length at 0, a loop can be found that sounds like a one-shot. The list is ranked
  again as you move them, and they are remembered. At 100 % everywhere, the timbre counts for
  most of the comparison. Not available on the command line yet.
- **Shift+S adds a reference.** The list then shows the sounds like all the references at once,
  for instance a kick both punchy and dark.
- **The references are shown before the search box,** joined by "+". Each one has its ×. A
  click on one drops the references added after it. In the list, their rows stand on a
  background of their own, names in bold, with a line in the accent under the last one.
  **R** plays the references in turn.
- **The search box, Favorites and the open collection or folder** filter the neighbours: for
  instance, the snares that sound like this one, in this collection.
- **Dropping the last reference** gives you your list back as it was: search, sort and
  position.
- **Samples not yet measured** by the background pass are counted in the status line.

### Organising

#### Selection

![The inspector with four samples selected: Batch edit, a collection holding some of them
only shown dashed](images/inspector.png)

- **Click** selects one sample. **Ctrl+click** (⌘+click on Mac) adds or removes one.
  **Shift+click** or **Shift+↑ ↓** selects a range. **Ctrl+A** selects the whole list.
- **Every action applies to the whole selection:** collections, favorites, tempo, key,
  loop, type, and the file actions.

#### Favorites

- Click the ☆ of a row, or press **F** or **Ctrl+D** for the selection. If the whole selection
  is already favorite, it no longer is; otherwise it all becomes favorite.
- **Favorites** in the left column shows them only.

#### Collections

- **Collections** are samples gathered by hand: what a sound is (`dark`, `vinyl`), where it
  goes (a track, a live set), anything. A sample can be in any number of them. They are not
  saved searches.
- **One inside another, as folders, one level deep:** "Textures › Dark", "Track 12 › Drops".
  A collection inside another holds none. Opening a collection lists its samples and those of
  the collections inside it, and each counts them all, once.
- **Names** are lowercase, a space becoming a dash: "Track 12" is `track-12`. Two collections
  side by side cannot share a name; in different places they can.
- **Create one** with the "+" of the Collections section, with "New collection inside…" in a
  collection's right-click menu, or by typing a name that does not exist yet in the inspector's
  box or the row menu (`track-12/drops` makes both, one inside the other).
- **Add samples** by:
    - the inspector's box: **Ctrl+T** goes to it; type one or more names, separated by spaces,
      then **Enter**. Up to 8 suggestions, the fullest first, filtered by what you type: a click
      adds one, and **Tab** completes the word you are typing with the first one;
    - the row menu, where the collections are listed as in the left column;
    - dragging rows onto a collection;
    - dropping files from your file manager.

  A toast confirms "Added 3 samples to keepers".
- **Take samples out** with the row's × in an open collection, Del, the × of a collection in
  the inspector, or **Backspace** in its empty box (the last collection). The samples stay in
  the library.
- **Several samples selected:** a collection holding only some of them is dashed in the
  inspector, with how many it holds ("2/4"). Its × takes them all out.
- **Right-click a collection** (or Shift+F10 on it) for its menu:
    - **Export to…**;
    - **Rename…** (or F2 on it): its samples, its colour and the collections inside it stay;
    - **New collection inside…**, for a collection at the top;
    - **Move to…**, for a collection holding none: the top, or another collection at the top;
    - **Add to the search**: `#name` in the search box, to combine it with others;
    - its colour.
- **Move a collection** by dragging it onto another at the top, or onto the section's title
  to bring it back to the top. With the keys: "Move to…" in its menu.
- **Fold and unfold** a collection with its arrow, or ← and → on it. Remembered.
- **Delete a collection** with its × or "Delete…" in its menu, confirmed (unless Settings ›
  Options says not to ask): those inside it go with it, the samples stay in the library.
- The **Collections column** of the list shows each sample's collections, their paths in the
  tooltip.

#### Colours

- **A palette of colours,** editable in Settings: add, rename, change, delete. A new colour
  gets a name after its hue ("Dark teal").
- **Right-click a collection** to give it a colour: a dot before its name, and its chip in the
  inspector coloured.

### Working with files

samplz never moves, renames or deletes a file unless you ask for it.

- **Drag into your DAW** or a file manager: the selection is offered as copies, never moved.
  Dragging a single row that is not selected drags that row alone.
- **Rename** a file, from the inspector's name box or the row menu. The extension is kept, and
  so are the collections.
- **Move to a folder** inside your scanned folders. Collections and favorite follow, even
  across disks.
- **Move to the trash**, always confirmed. The file goes to the system's trash and can be put
  back, but its collections are lost.
- **Show in Finder** or in the file manager.
- **Copy path:** the selection's file paths go to the clipboard, one per line.
- **Export** a collection, a folder or the selection to a folder:
    - files are copied, and the originals stay where they are;
    - flat, except a collection's: those inside it go into folders of their names;
    - nothing is overwritten: a different file with the same name gets a number, an identical
      one is left;
    - exporting again copies nothing twice.
- **Convert** to WAV, AIFF, FLAC, MP3 or OGG:
    - with the bit depth, bit rate or quality, and an optional mixdown to mono;
    - the copy is written next to the original, which is kept;
    - the copy goes into the original's collections.

  The packages bundle their own ffmpeg, which writes every format. Built from the code,
  samplz needs ffmpeg installed; a format your ffmpeg cannot write is greyed, with the
  encoder it lacks: Homebrew's ffmpeg, on a Mac, has no OGG Vorbis (libvorbis).

### The interface

![The left column: Library, Collections (one folded, one holding another) and Folders](images/left-column.png)

![Settings, the Display tab: theme, accent, rows, keys and scale](images/settings.png)

- **Three columns:** library, collections, folders and filters on the left, the sample list in
  the middle, the inspector on the right. The playback bar is at the bottom.
- **The list:**
    - each row has a play button, a small waveform with the part played lit, the name, and the
      values in a monospaced face;
    - rows are **compact or comfortable** (Settings);
    - only the rows on screen are drawn, so a long list stays fast: a search over 3,000 samples
      shows in a few milliseconds.
- **Columns:**
    - Play, Waveform and Name;
    - Length, BPM, Key, Loop and Type;
    - LUFS, RMS and Crest;
    - Channels, Codec, sample Rate, Bits and Size;
    - Added, the day the sample joined the library: sort by it to find the last packs you
      added;
    - Collections and Folder;
    - Favorite.

  At first, the list shows Play, Waveform, Name, Length, BPM, Key, Type, Added, Collections
  and Favorite. Right-click the header to show or hide the others. Drag a header's edge to resize a
  column, and double-click the edge to fit the column to its content.
- **The inspector:**
    - one sample: its type, its name (editable, which renames the file), key, tempo, length,
      format and folder, then the details and the file's own metadata;
    - several samples: "Batch edit" and how many;
    - always: Favorite, Play and collections.

  Fold it with Ctrl+I, or drag its left edge to widen it (or, once the edge has the focus, ← to
  widen, → to narrow, Home for the default width; a double-click also brings it back). A value
  cut short at its top shows whole in its tooltip. Fold the left column with Ctrl+B, or drag its
  edge to widen it (→ and ← once it has the focus).
- **Themes:** light, dark, or System, which follows the computer. Contrast is checked against
  WCAG.
- **Scale:** the whole interface from 50 % to 200 % (Settings), for a small or a very dense
  screen.
- **Accent colour:** amber by default, or one of seven other colours (Settings). Only the hue
  changes, so the accent stays readable on both themes.
- **Fonts:** Geist and Geist Mono, bundled with the app.
- **Scroll bars:** on a Mac, always shown, in the theme's colours, even when macOS is set to
  show them only while scrolling; so you can see when the list is wider than the window.
  Elsewhere, the system's own.
- **Errors** appear in a red box that stays 10 seconds, and longer while the pointer is on it.
  Its text can be copied.
- **About** (Settings): the version, the licence, a link to the source code, a link that
  opens the folder of the database, a button to support samplz on Ko-fi, and **Check for
  updates**. **Debug information** shows what helps to understand a problem (versions, system,
  audio output, how many samples and in which formats, some settings), with a button to copy
  it into a bug report. It holds no path and no name of a file, folder, collection or audio
  device, and samplz sends it nowhere.
- **Updates:** at each launch samplz asks GitHub whether a newer version is out. When one is,
  an **Update to 1.1.0** button appears in the header; it opens a window saying what changes,
  where **Install and restart** downloads the new version, checks its signature, installs it in
  place of this one and starts samplz again. Your library, collections and settings stay as
  they are. It is made for every package: the Mac's `.dmg`, the AppImage, the `.deb` and
  `.rpm`, which ask for your password to install, and the Windows installer. Settings › Options
  switches the check at launch off; Settings › About › Check for updates still looks when
  asked. Tried on a Mac, from 1.0.0 to 1.1.0; not yet on Linux with each package, nor on
  Windows.
- **Remembered between launches:** window size and position, theme, accent colour, scale, row
  density, key notation, columns and their widths, panel sizes, the folders unfolded, what
  Similar compares by, volume, audio device, Loop, Autoplay and Tape.

### Accessibility

samplz aims at WCAG 2.2 level AA, and at an interface that can be used wholly with the
keyboard. This is a rule of the project: every new part of the interface is built and tested
for it.

- **Keyboard:** browsing, playing, searching, sorting into collections, the regions of the waveform, the folders
  and the windows all have their keys (see *Keyboard shortcuts*). The focus is shown by a line
  in the accent colour, and Esc closes what was opened.
- **Screen readers:** the collections listed under the search box, the folders tree, the settings'
  tabs and the windows say what they are and what state they are in.
- **Seeing:** text contrast is checked on both themes, with any accent colour; a state is never
  shown by colour alone; the whole interface scales from 50 % to 200 %.
- **Checked by the tests:** every control has a name, every window takes the focus and gives it
  back, Tab reaches the controls and shows where it is, and Enter or Space presses the button
  it is on.
- **Menus, sorting and editing with the keys:** Shift+F10 opens the menu of the current row, or
  of the header, folder or collection the keyboard is on; Enter on a column's header sorts
  by it, and Shift+← → make the column narrower or wider; F2 edits the current row's tempo,
  Shift+F2 its key, and renames the collection the keyboard is on; F4 chooses its type, and
  Shift+F4 switches it between loop and one-shot.
- **Single-key shortcuts** (S, L, F, R, /, + and -, 0) can be switched off in Settings › Options, if they
  get in the way of a screen reader or of dictation.
- **Not conformant yet.** A check against WCAG 2.2 AA on 20 November 2026 leaves these open:
  the layout does not hold at 200 % in a small window, and the types listed by the type picker
  are not read aloud as the arrows go through them. The interface has never been tried with a
  screen reader.

### Keyboard shortcuts

On a Mac, Ctrl is ⌘. Settings lists every shortcut with the keys of your system.

| Keys                               | Action                                                                        |
|------------------------------------|-------------------------------------------------------------------------------|
| ↑ ↓                                | Browse the list and play                                                      |
| Space                              | Play or pause: the chosen regions, or the sample                              |
| Enter                              | Play the chosen regions again, or the sample                                  |
| ← →                                | Play the region before or after                                               |
| Esc                                | Stop, close a menu, select nothing, forget the chosen regions                 |
| L                                  | Loop on or off                                                                |
| F, Ctrl+D                          | Favorite the selection, or no longer                                          |
| /                                  | Go to the search box                                                          |
| S                                  | Similar: sounds like the current sample                                       |
| Shift+S                            | Similar: add the current sample or the selection to the references            |
| R                                  | Similar: play the references in turn                                          |
| Ctrl+A                             | Select the whole list                                                         |
| Ctrl+click, Shift+click, Shift+↑ ↓ | Add to the selection, select a range                                          |
| Shift+F10                          | The menu of the current row, or of what the keyboard is on                    |
| F2, Shift+F2                       | Edit the current row's tempo, its key; on a collection, rename it             |
| F4, Shift+F4                       | Choose the type of the current row; switch loop or one-shot                   |
| + -, 0                             | Zoom the waveform in or out; show it whole                                    |
| Shift+← →                          | Zoomed in, move along the waveform                                            |
| ← →, ↑ ↓, Home                     | On an edge of a column or of the playback bar: resize it, its own size        |
| Ctrl+T                             | Go to the inspector's Collections box                                         |
| Tab                                | Complete the collection being typed, in that box or after `#` in the search   |
| ← →, Enter, Esc                    | In the collections listed under the search box: choose, write, close the list |
| ↑ ↓, → ←, Enter                    | In the folders of the left column: move, unfold or fold, open                 |
| → ←                                | On a collection: unfold or fold it                                            |
| Ctrl+B                             | Show or hide the left column                                                  |
| Ctrl+I                             | Show or hide the inspector                                                    |
| Del                                | Take the selection out of the open collection                                 |
| Double-click a cell                | Edit the tempo, key, loop or type                                             |
| Right-click a row                  | Collections, tempo detection, rename, move, convert, export, trash            |
| Right-click the header             | Show or hide columns                                                          |

### Command line

`samplz` works on the same library as the app, in the same database. It is useful for scripts,
or to scan a large disk from a terminal.

| Command                             | What it does                                        |
|-------------------------------------|-----------------------------------------------------|
| `samplz scan <folder>`              | Add a folder's samples to the library               |
| `samplz list`                       | List the samples, with their collections            |
| `samplz search <words> [--fav]`     | Search, with the same words and filters as the app  |
| `samplz add <file> <collection>…`   | Put a sample in collections, made when missing      |
| `samplz remove <file> <collection>…`| Take a sample out of collections                    |
| `samplz collections`                | The collections, indented, and their sample counts  |
| `samplz fav <file>…`, `unfav`       | Mark favorites                                      |
| `samplz folders`                    | The scanned folders and their sample counts         |
| `samplz remove-folder <folder>`     | Stop following a folder, its samples hidden         |
| `samplz watch`                      | Catch up, then follow the folders live until Ctrl+C |
| `samplz waveforms`                  | Measure every sample not yet measured               |
| `samplz similar <file> [-n 20]`     | The samples that sound most like a file             |
| `samplz play <file>`                | Play a file                                         |
| `samplz wave <file>`                | Draw its waveform in the terminal                   |

- **`--json`** on any command gives one JSON document for scripts. `watch` writes one object
  per change, as it happens.
- **Errors** go to stderr, with exit code 1.
- **Piping** into `head` ends quietly.
- **`SAMPLZ_DB`** points samplz at another database, for experiments.

### Privacy and data

- **Everything stays on your computer.** There is no account and no telemetry. samplz reaches
  the network for one thing only: at launch, it asks GitHub for the latest version's
  description (`latest.json` of its releases), and downloads the new version when you ask it
  to install it. The request carries nothing about you or your library; it can be switched off
  in Settings › Options. The Support button and the links of Settings › About open their page
  in your browser, only when you press them.
- **Collections, favorites and the values set by hand** live in a SQLite database:
  `~/.local/share/samplz/samplz.db` on Linux, `~/Library/Application Support/samplz/samplz.db`
  on Mac, `%APPDATA%\samplz\samplz.db` on Windows. They are never written into your audio files.
- **A copy of the database** is made before an update changes its layout, in `backups/` beside
  it (`samplz-v22.db`, after the layout it leaves); the two latest are kept. If an update lost
  something, quit samplz, put the copy in place of `samplz.db` (its `-wal` and `-shm` files set
  aside with it) and install the version you had: step by step in https://samplz.app/faq.html.
- **Licence:** samplz is free software, under the GNU General Public License, version 3 or any
  later version.

### Known limitations

- **Windows:** the installer is built and the automated tests pass there, but samplz has never
  been tried on a real machine: playing, dragging into a DAW and following folders are
  untested.
- **Apple's `.m4r` ringtones** cannot be decoded yet.
- **Case of file names:** on Mac, the library compares file paths case-sensitively, so a rename
  that only changes upper or lower case may not be followed.
- **Accented file names on Mac:** some file names on Mac may not be found by an accented
  search.
- **Tempo from the sound** is an estimate: it often lands on half or double the tempo.
