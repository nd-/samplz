// A stand-in for the Tauri API, injected before the page's scripts: the
// page runs in a plain browser, its commands answered from a small library
// held here. Not the Rust side: each command does just enough for the page
// to behave as with the real one.
//
// For the tests: `window.__calls` records every command with its arguments,
// `window.__emit(name, payload)` sends an event as Rust would, and
// `window.__answer` is what `dialog.ask` answers (true by default), each
// question kept in `window.__asked`; `window.__chosenFolder` is what the
// folder chooser gives (`null`: cancelled), its options kept in
// `window.__opened`, `window.__renamed` the folders not found that seem
// renamed (`{ folder, to }`), `window.__sampleFolders` the
// folders of sample apps found (`{ source, path }`), `window.__ffmpeg` whether ffmpeg is installed,
// `window.__convertFormats` the formats it can write,
// `window.__unreadable` the paths whose file cannot be read.
// `window.__update` the new version the updater finds (see `updater`).
// `window.__drags` keeps each drag started towards another app, and
// `window.__dragDrop(payload)` plays a drag over the window as Tauri
// reports it (enter, over, drop, leave; position in physical pixels).
// `window.__pending` counts the commands not answered yet.
// `window.__library` changes the library as the folder watcher would (the
// test then emits `library-changed`), `window.__delay(command, args)` gives
// an answer's delay in milliseconds, and `window.__problems` holds what
// `library_problems` reports.

(() => {
  const names = [];
  for (let i = 1; i <= 12; i++) names.push(`Drums/Kick ${i}.wav`);
  for (let i = 1; i <= 12; i++) names.push(`Drums/Snare ${i}.wav`);
  for (let i = 1; i <= 13; i++) names.push(`Loops/Bass ${i} 120BPM Am.wav`);
  for (let i = 1; i <= 13; i++) names.push(`Pads/Pad ${i}.wav`);

  // The same sound under several names: a snare also sold as a pad, and a
  // pad three times.
  const sameSounds = {
    "Drums/Snare 3.wav": "0a",
    "Pads/Pad 3.wav": "0a",
    "Pads/Pad 7.wav": "0b",
    "Pads/Pad 8.wav": "0b",
    "Pads/Pad 9.wav": "0b",
  };

  const samples = names.map((name, i) => {
    const loop = name.startsWith("Loops/");
    return {
      path: `/lib/${name}`,
      duration_secs: loop ? 2 : 0.5 + (i % 7) / 10,
      sample_rate: 44100,
      channels: i % 3 === 0 ? 1 : 2,
      bits: 24,
      favorite: false,
      collections: [],
      bpm: loop ? 120 : null,
      bpm_source: loop ? "name" : null,
      bpm_fixed: false,
      key: loop ? "Am" : null,
      looped: loop,
      loop_source: "name",
      sound_type: name.startsWith("Drums/Kick") ? "drums/kick" : null,
      type_source: name.startsWith("Drums/Kick") ? "name" : null,
      lufs: -12 - (i % 10),
      peak_db: -1,
      // A loop dense, a hit sparse: crest 4 to 18 dB.
      rms_db: loop ? -5 - (i % 3) : -11 - (i % 8),
      crest_db: loop ? 4 + (i % 3) : 10 + (i % 8),
      codec: "pcm_s24le",
      // Added a day apart, the last of the list first; the last one of
      // before the date was kept.
      added: i === 49 ? null : 1_763_600_000 - i * 86_400,
      size: 100_000 + i * 2_048,
      duplicate: sameSounds[name] ?? null,
    };
  });
  const byPath = new Map(samples.map((sample) => [sample.path, sample]));
  // What each sample's name gives, what "Automatic" goes back to.
  const automaticType = new Map(samples.map((sample) => [sample.path, sample.sound_type]));
  const automaticLoop = new Map(samples.map((sample) => [sample.path, sample.looped]));
  const automaticKey = new Map(samples.map((sample) => [sample.path, sample.key]));

  // "bbm", "A#min" or "Bb minor": the key in sharps ("A#m"), as Rust's
  // `normalize_key`; `null` when it is not one.
  // As Rust's `normalize_key`: the flat a lower-case "b", nothing between
  // the note and its quality.
  function normalizeKey(text) {
    const notes = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
    // Camelot's "8A", as Rust's `camelot_key`.
    const camelot = /^(\d{1,2})([abAB])$/.exec(text);
    if (camelot && camelot[1] >= 1 && camelot[1] <= 12) {
      const minor = camelot[2].toLowerCase() === "a";
      return notes[((minor ? 9 : 0) + 7 * (Number(camelot[1]) + 4)) % 12] + (minor ? "m" : "");
    }
    const found = /^([a-gA-G])([#b]?)(.*)$/.exec(text);
    const quality = found?.[3].toLowerCase();
    if (!found || !["", "m", "min", "minor", "maj", "major"].includes(quality)) return null;
    const shift = { "#": 1, b: -1, "": 0 }[found[2]];
    const note = notes[(notes.indexOf(found[1].toUpperCase()) + shift + 12) % 12];
    return quality.startsWith("mi") || quality === "m" ? `${note}m` : note;
  }
  const collections = [];
  const palette = [
    { id: 1, name: "Red", hex: "#e5484d" },
    { id: 2, name: "Blue", hex: "#0090ff" },
  ];
  // The scanned folders; an unplugged disk's is not found. Removing one
  // hides its samples.
  const folders = [
    { path: "/lib", found: true, enabled: true },
    { path: "/Volumes/Old disk", found: false, enabled: true },
  ];
  const hidden = new Set();
  const under = (folder, sample) => sample.path.startsWith(`${folder}/`);
  // Not hidden with a folder removed, nor inside a folder switched off.
  const kept = () => samples.filter((sample) => !hidden.has(sample.path));
  const shown = () =>
    kept().filter((sample) => !folders.some((folder) => !folder.enabled && under(folder.path, sample)));

  // The tree of the collections, as `db.rs` reads it.
  const pathOf = (id) => {
    const names = [];
    let at = collections.find((c) => c.id === id);
    while (at) {
      names.unshift(at.name);
      at = collections.find((c) => c.id === at.parent_id);
    }
    return names;
  };
  const withInside = (ids) => {
    const found = [...ids];
    for (let at = 0; at < found.length; at += 1) {
      for (const c of collections) if (c.parent_id === found[at] && !found.includes(c.id)) found.push(c.id);
    }
    return found;
  };
  const normalize = (name) => name.trim().split(/\s+/).join("-").toLowerCase();
  // `drops` every collection named so, `track-12/drops` those whose path
  // ends so.
  const named = (text) => {
    const wanted = text.split("/").filter((part) => part.trim() !== "").map(normalize);
    if (wanted.length === 0) return [];
    return collections
      .filter((c) => pathOf(c.id).slice(-wanted.length).join("/") === wanted.join("/") && pathOf(c.id).length >= wanted.length)
      .map((c) => c.id);
  };
  const checkName = (typed) => {
    const name = normalize(typed);
    if (!name) throw "a collection needs a name";
    if (name.includes("/")) throw `a collection's name cannot hold "/": "${name}"`;
    return name;
  };
  const sibling = (parent, name) => collections.find((c) => c.parent_id === parent && c.name === name);
  // One level only under a collection at the top, as `db::Tree::can_hold`.
  const canHold = (parent) => {
    const place = collections.find((c) => c.id === parent);
    if (!place) throw "this collection no longer exists";
    if ((place.parent_id ?? null) !== null) throw "a collection inside another cannot hold any";
  };
  function createCollection(typed, parent) {
    const name = checkName(typed);
    if (parent !== null) canHold(parent);
    if (sibling(parent, name)) throw `a collection named "${name}" is already there`;
    const id = Math.max(0, ...collections.map((c) => c.id)) + 1;
    collections.push({ id, name, parent_id: parent, color_id: null });
    return id;
  }
  function collectionByName(typed) {
    const text = typed.trim().replace(/^#+/, "");
    if (text.split("/").filter((p) => p.trim() !== "").length > 2) throw `one level only inside a collection: "${text}"`;
    const found = named(text);
    if (found.length === 1) return found[0];
    if (found.length > 1) throw `several collections are named "${text}": write one of ${found.map((id) => pathOf(id).join("/")).join(", ")}`;
    let parent = null;
    for (const part of text.split("/").filter((p) => p.trim() !== "")) {
      const name = checkName(part);
      parent = sibling(parent, name)?.id ?? createCollection(name, parent);
    }
    if (parent === null) throw "a collection needs a name";
    return parent;
  }
  const holdingUp = (sample) => withInsideUp(sample.collections);
  // A sample's collections and those holding them, each once.
  function withInsideUp(ids) {
    const found = new Set();
    for (const id of ids) {
      let at = collections.find((c) => c.id === id);
      while (at && !found.has(at.id)) {
        found.add(at.id);
        at = collections.find((c) => c.id === at.parent_id);
      }
    }
    return [...found];
  }

  function color(id) {
    const found = palette.find((c) => c.id === id);
    if (!found) throw `no colour ${id}`;
    return found;
  }

  function checkHex(hex) {
    if (!/^#[0-9a-f]{6}$/i.test(hex.trim())) throw `invalid colour: "${hex}" (expected #rrggbb)`;
    return hex.trim().toLowerCase();
  }

  function chosen(paths) {
    return paths.map((path) => {
      const sample = byPath.get(path);
      if (!sample) throw `${path} is not in the database`;
      return sample;
    });
  }

  function move(from, to) {
    const sample = byPath.get(from);
    byPath.delete(from);
    sample.path = to;
    byPath.set(to, sample);
  }

  // Words in the path or a collection's name (or one holding it), `#name`
  // a collection (or one inside it), `type:` a family or a subtype,
  // `ext:` the file's extension;
  // the other filters (bpm:, key:…) belong to the Rust side and are not
  // imitated.
  function search({ query, favorites, collection, folder = null }) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return shown()
      .filter((sample) => folder === null || under(folder, sample))
      .filter((sample) => !favorites || sample.favorite)
      .filter((sample) => collection === null || sample.collections.some((id) => withInside([collection]).includes(id)))
      .filter((sample) =>
        words.every((word) =>
          word.startsWith("type:")
            ? typeMatches(sample.sound_type, word.slice(5))
            : word.startsWith("ext:")
            ? extensionOf(sample.path) === word.slice(4).replace(/^\./, "")
            : word.startsWith("#")
            ? sample.collections.some((id) => withInside(named(word.slice(1))).includes(id))
            : sample.path.toLowerCase().includes(word) ||
              holdingUp(sample).some((id) => collections.find((c) => c.id === id).name.includes(word)),
        ),
      )
      .map((sample) => structuredClone(sample));
  }

  function extensionOf(path) {
    const name = path.split("/").pop();
    return name.includes(".") ? name.split(".").pop().toLowerCase() : null;
  }

  function typeMatches(value, wanted) {
    if (!value) return false;
    const [family, subtype] = value.split("/");
    return wanted === value || wanted === family || wanted === subtype;
  }

  const commands = {
    sound_types: () => [
      {
        id: "drums",
        label: "Drums",
        subtypes: [
          { id: "kick", label: "Kick" },
          { id: "snare", label: "Snare" },
        ],
      },
      { id: "bass", label: "Bass", subtypes: [{ id: "electric", label: "Electric" }] },
      {
        id: "guitar",
        label: "Guitar",
        subtypes: [
          { id: "acoustic", label: "Acoustic" },
          { id: "electric", label: "Electric" },
        ],
      },
    ],
    search,
    // The sounds like all of `paths`: in the fake, the nearer in the
    // library's order, the nearer the sound, and another folder is farther;
    // with several references, as far as from the farthest. The references
    // first, then all those the filters keep, nearest first. A sample
    // set `silent` has no timbre; one set `unmeasured` is not compared.
    // `weights` is only recorded with the call: the fake's order is the same.
    similar: ({ paths, query, favorites, collection, folder: within = null }) => {
      const references = paths.map((path) => {
        const reference = shown().find((sample) => sample.path === path);
        if (!reference) throw `${path} is not in the database`;
        if (reference.silent) throw `${path}: silent, no timbre to compare`;
        return reference;
      });
      const order = (sample) => samples.findIndex((s) => s.path === sample.path);
      const folder = (sample) => sample.path.slice(0, sample.path.lastIndexOf("/"));
      const from = (reference, sample) =>
        (folder(sample) === folder(reference) ? 0 : 1) + Math.abs(order(sample) - order(reference)) * 0.05;
      const distance = (sample) => Math.max(...references.map((reference) => from(reference, sample)));
      const kept = search({ query, favorites, collection, folder: within }).filter(
        (sample) => !paths.includes(sample.path),
      );
      const compared = kept.filter((sample) => !sample.unmeasured && !sample.silent);
      const nearest = compared
        .map((sample) => ({ ...sample, distance: distance(sample) }))
        .sort((a, b) => a.distance - b.distance || a.path.localeCompare(b.path));
      return {
        samples: [...references.map((reference) => ({ ...structuredClone(reference), distance: 0 })), ...nearest],
        unmeasured: kept.length - compared.length,
      };
    },
    // Sorted by name, as the database does; each counts the samples of
    // those inside it too.
    collections: () =>
      [...collections].sort((a, b) => a.name.localeCompare(b.name)).map((c) => ({
        ...c,
        samples: shown().filter((s) => s.collections.some((id) => withInside([c.id]).includes(id))).length,
      })),
    colors: () => palette,
    add_color: ({ name, hex }) => {
      const id = Math.max(0, ...palette.map((c) => c.id)) + 1;
      palette.push({ id, name: name.trim(), hex: checkHex(hex) });
      return id;
    },
    update_color: ({ id, name, hex }) => {
      Object.assign(color(id), { name: name.trim(), hex: checkHex(hex) });
      return null;
    },
    color_usage: ({ id }) => collections.filter((c) => c.color_id === id).length,
    delete_color: ({ id }) => {
      palette.splice(palette.indexOf(color(id)), 1);
      for (const collection of collections) if (collection.color_id === id) collection.color_id = null;
      return null;
    },
    set_collection_color: ({ collection, color }) => {
      collections.find((c) => c.id === collection).color_id = color;
      return null;
    },
    // Those already followed left out, as Rust does.
    library_counts: () => {
      const all = shown();
      const families = new Map();
      const extensions = new Map();
      for (const sample of all) {
        const family = sample.sound_type?.split("/")[0];
        if (family) families.set(family, (families.get(family) ?? 0) + 1);
        const extension = extensionOf(sample.path);
        if (extension) extensions.set(extension, (extensions.get(extension) ?? 0) + 1);
      }
      return {
        all: all.length,
        favorites: all.filter((sample) => sample.favorite).length,
        unsorted: all.filter((sample) => sample.collections.length === 0).length,
        duplicates: all.filter((sample) => sample.duplicate !== null).length,
        families: [...families],
        extensions: [...extensions].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)),
      };
    },
    // What the left column counts: each view, collection, folder, family,
    // and extension among the samples listed now, every filter applied,
    // as Rust does.
    facets: ({ query, favorites, collection, folder = null, view }) => {
      const inView = (sample) =>
        view === "unsorted" ? sample.collections.length === 0 : view === "duplicates" ? sample.duplicate !== null : true;
      const listed = search({ query, favorites, collection, folder }).filter(inView);
      const count = (keyOf) => {
        const counts = new Map();
        for (const sample of listed) {
          for (const key of keyOf(sample)) counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        return [...counts];
      };
      const folders = (sample) => {
        const parts = sample.path.split("/");
        return parts.slice(1, -1).map((_, i) => parts.slice(0, i + 2).join("/"));
      };
      return {
        families: count((sample) => (sample.sound_type ? [sample.sound_type.split("/")[0]] : [])),
        types: count((sample) => (sample.sound_type ? [sample.sound_type] : [])),
        extensions: count((sample) => [extensionOf(sample.path)].filter(Boolean)),
        library: {
          all: listed.length,
          favorites: listed.filter((sample) => sample.favorite).length,
          unsorted: listed.filter((sample) => sample.collections.length === 0).length,
          duplicates: listed.filter((sample) => sample.duplicate !== null).length,
        },
        collections: count(holdingUp),
        folders: count(folders),
      };
    },
    sample_folders: () =>
      window.__sampleFolders.filter((found) => !folders.some((f) => found.path.startsWith(f.path))),
    library_problems: () => window.__problems.splice(0),
    convert_formats: () => (window.__ffmpeg ? window.__convertFormats : []),
    reveal: () => null,
    reveal_database: () => null,
    debug_report: () => "samplz 1.0.0 (AppImage)\nLibrary: 50 samples (wav 50), 0 not measured",
    open_web_page: () => null,
    // The rules of the Rust commands: the extension kept, a name with a
    // separator refused, a folder outside the library refused.
    rename_sample: ({ path, name }) => {
      const trimmed = name.trim();
      if (!trimmed || /[/\\]/.test(trimmed)) throw `“${trimmed}” is not a file name`;
      const dot = path.lastIndexOf(".");
      const renamed = `${path.slice(0, path.lastIndexOf("/") + 1)}${trimmed}${path.slice(dot)}`;
      move(path, renamed);
      return renamed;
    },
    move_samples: ({ paths, folder }) => {
      if (!folders.some((f) => folder === f.path || folder.startsWith(`${f.path}/`))) {
        throw `${folder} is not in a scanned folder: add it first (Folders…, Add a folder)`;
      }
      return chosen(paths).map((sample) => {
        const moved = `${folder}/${sample.path.slice(sample.path.lastIndexOf("/") + 1)}`;
        move(sample.path, moved);
        return moved;
      });
    },
    // `__exported` is the answer when a test wants another one.
    export_samples: ({ paths }) =>
      window.__exported ?? { copied: paths.length, already: 0, failed: 0, first_failure: null },
    trash_samples: ({ paths }) => {
      for (const sample of chosen(paths)) window.__library.remove(sample.path);
      return paths.length;
    },
    // A copy next to each original, in its collections.
    convert_samples: ({ paths, options }) =>
      chosen(paths).map((sample) => {
        const mono = options.mono && sample.channels !== 1 ? " mono" : "";
        const copy = `${sample.path.slice(0, sample.path.lastIndexOf("."))}${mono}.${options.format}`;
        window.__library.add(copy);
        Object.assign(byPath.get(copy), {
          collections: [...sample.collections],
        });
        return copy;
      }),
    // What each method gives: the tempo in the name, no ACID chunk, and the
    // length's for the loops only.
    tempo_methods: ({ path }) => {
      const sample = chosen([path])[0];
      const named = /(\d+)BPM/.exec(path);
      return {
        name: named ? Number(named[1]) : null,
        file: null,
        length: sample.looped ? 120 : null,
      };
    },
    detect_tempo: ({ paths, method }) => {
      let detected = 0;
      for (const sample of chosen(paths)) {
        const bpm = commands.tempo_methods({ path: sample.path })[method] ?? null;
        if (bpm === null) continue;
        Object.assign(sample, { bpm, bpm_source: method, bpm_fixed: true });
        detected += 1;
      }
      return { detected, failed: paths.length - detected };
    },
    // As Rust's `folder_tree`: the scanned folders, then every folder below
    // them holding samples shown, each with how many it holds.
    folder_tree: () => {
      const counts = new Map(folders.map((folder) => [folder.path, 0]));
      for (const sample of shown()) {
        const root = folders.find((folder) => under(folder.path, sample));
        if (!root) continue;
        let folder = sample.path;
        do {
          folder = folder.slice(0, folder.lastIndexOf("/"));
          counts.set(folder, (counts.get(folder) ?? 0) + 1);
        } while (folder !== root.path);
      }
      return [...counts]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([path, samples]) => {
          const root = folders.find((folder) => folder.path === path);
          return {
            path,
            parent: root ? null : path.slice(0, path.lastIndexOf("/")),
            samples,
            found: root ? root.found : true,
            enabled: root ? root.enabled : true,
          };
        });
    },
    folders: () =>
      folders.map((folder) => ({
        ...folder,
        samples: kept().filter((sample) => under(folder.path, sample)).length,
      })),
    set_folder_enabled: ({ folder, enabled }) => {
      folders.find((f) => f.path === folder).enabled = enabled;
      return null;
    },
    remove_folder: ({ folder }) => {
      folders.splice(folders.findIndex((f) => f.path === folder), 1);
      const leaving = shown().filter((sample) => under(folder, sample));
      for (const sample of leaving) hidden.add(sample.path);
      return leaving.length;
    },
    renamed_folders: () => window.__renamed.filter(({ folder }) => folders.some((f) => f.path === folder && !f.found)),
    locate_folder: ({ folder, to }) => {
      if (folders.some((f) => f.path === to)) throw `${to} is already in the library, or holds a folder that is`;
      Object.assign(folders.find((f) => f.path === folder), { path: to, found: true });
      const moved = samples.filter((sample) => under(folder, sample));
      for (const sample of moved) sample.path = to + sample.path.slice(folder.length);
      return { folder: to, found: moved.length, missing: 0 };
    },
    // Three new samples, the progress told as a scan does.
    // In the fake, a path without an extension is a folder.
    folders_among: ({ paths }) => paths.filter((path) => !/\.[^/]+$/.test(path)),
    add_folder: ({ folder }) => {
      folders.push({ path: folder, found: true, enabled: true });
      for (let i = 1; i <= 3; i++) {
        window.__library.add(`${folder}/Hit ${i}.wav`);
        window.__emit("scan-progress", { done: i, total: 3 });
      }
      return { samples: 3, unreadable: 0 };
    },
    // Kick 1 carries its own metadata; a path in `__unreadable` fails.
    file_info: ({ path }) => {
      if (window.__unreadable.includes(path)) throw `${path}: permission denied`;
      const tags = path.endsWith("/Kick 1.wav")
        ? [
            ["Artist", "Hutch"],
            ["Genre", "Dub"],
          ]
        : [];
      return { size: 2_500_000, modified: 1_700_000_000, tags };
    },
    // `__peakCount`: how many peaks a test wants, as a long sound's finer ones.
    waveform: () =>
      Array.from({ length: window.__peakCount ?? 1024 }, (_, i) => [-Math.abs(Math.sin(i / 20)), Math.abs(Math.sin(i / 20))]),
    // A decaying shape for every sample, the first two never measured.
    mini_waveforms: ({ paths, bars }) =>
      paths.map((path) =>
        /Kick (1|2)\.wav$/.test(path)
          ? []
          : Array.from({ length: bars }, (_, i) => Math.abs(Math.sin(i / 2 + path.length)) * (1 - i / bars)),
      ),
    play: () => null,
    stop: () => null,
    pause: () => null,
    // `__attacksFor(path)`: where a test puts a sample's attacks, in seconds.
    attacks: ({ path }) => window.__attacksFor?.(path) ?? [],
    region_file: ({ path, start, end }) => {
      if (!window.__ffmpeg) throw "ffmpeg was not found: install it to drag regions out";
      return `/home/me/.cache/samplz/regions/${path.split("/").pop().replace(/\.[^.]+$/, "")} ${start.toFixed(3)}-${end.toFixed(3)}.wav`;
    },
    set_looping: () => null,
    set_volume: () => null,
    // `window.__drivers`: none on a Mac or Windows. `window.__devices`: those
    // plugged in, by driver. `window.__outputFails`: why the output chosen
    // does not open.
    audio_drivers: () =>
      window.__drivers ?? [
        { id: "automatic", name: "Automatic" },
        { id: "alsa", name: "ALSA" },
        { id: "pulseaudio", name: "PulseAudio or PipeWire" },
        { id: "jack", name: "JACK" },
      ],
    audio_devices: ({ driver }) =>
      (window.__devices ?? {
        alsa: [{ id: "alsa:sysdefault:CARD=PCH", name: "HDA Intel PCH" }],
        pulseaudio: [
          { id: "pulseaudio:pci", name: "Built-in Audio" },
          { id: "pulseaudio:usb", name: "Scarlett 2i2" },
        ],
      })[driver] ?? [],
    set_audio_output: ({ driver, device }) => {
      if ((driver !== "automatic" || device) && window.__outputFails) throw window.__outputFails;
      return null;
    },
    set_playback: () => null,
    // The collections holding every one of the samples.
    collections_holding: ({ paths }) => {
      const held = chosen(paths);
      return collections
        .map((c) => c.id)
        .filter((id) => held.length > 0 && held.every((sample) => sample.collections.includes(id)));
    },
    set_favorite: ({ paths, favorite }) => {
      for (const sample of chosen(paths)) sample.favorite = favorite;
      return null;
    },
    // Inside one transaction in Rust: a name refused adds nothing.
    add_to_named: ({ paths, names }) => {
      const held = chosen(paths);
      const ids = names.map(collectionByName);
      for (const sample of held) {
        for (const id of ids) if (!sample.collections.includes(id)) sample.collections.push(id);
      }
      return ids;
    },
    set_tempo: ({ paths, value }) => {
      const text = value.trim();
      // As Rust's `tempo_value`, a `u32`: "1e2" or "120.0" is no tempo.
      const bpm = /^\+?[0-9]+$/.test(text) ? Number(text) : NaN;
      if (!["", "-", "auto"].includes(text) && !(bpm >= 20 && bpm <= 400)) {
        throw `“${text}” is not a tempo between 20 and 400`;
      }
      for (const sample of chosen(paths)) {
        sample.bpm = text === "" || text === "-" ? null : text === "auto" ? sample.bpm : bpm;
        sample.bpm_source = sample.bpm === null ? null : "manual";
      }
      return null;
    },
    // `null` back to the value worked out, else set by hand.
    set_loop: ({ paths, looped }) => {
      for (const sample of chosen(paths)) {
        sample.looped = looped ?? automaticLoop.get(sample.path);
        sample.loop_source = looped === null ? "name" : "manual";
      }
      return null;
    },
    set_key: ({ paths, value }) => {
      const text = value.trim();
      let key;
      if (text === "auto") key = undefined;
      else if (text === "" || text === "-") key = null;
      else {
        key = normalizeKey(text);
        if (key === null) throw `“${text}” is not a key (e.g. Am, F#, Bbm, 8A)`;
      }
      for (const sample of chosen(paths)) {
        sample.key = key === undefined ? automaticKey.get(sample.path) : key;
      }
      return null;
    },
    // "" back to the type worked out, "-" none, else a type set by hand.
    set_sound_type: ({ paths, value }) => {
      for (const sample of chosen(paths)) {
        if (value === "") {
          sample.sound_type = automaticType.get(sample.path);
          sample.type_source = sample.sound_type ? "name" : null;
        } else {
          sample.sound_type = value === "-" ? null : value;
          sample.type_source = "manual";
        }
      }
      return null;
    },
    // Lowercase, spaces made dashes: "Track 12" is `track-12`.
    create_collection: ({ name, parent = null }) => createCollection(name, parent),
    rename_collection: ({ collection, name: typed }) => {
      const name = checkName(typed);
      const self = collections.find((c) => c.id === collection);
      const other = sibling(self.parent_id, name);
      if (other && other.id !== collection) throw `a collection named "${name}" is already there`;
      self.name = name;
      return name;
    },
    move_collection: ({ collection, parent }) => {
      const self = collections.find((c) => c.id === collection);
      if (parent !== null) {
        if (parent === collection) throw "a collection cannot go inside itself";
        canHold(parent);
        if (collections.some((c) => c.parent_id === collection)) throw "a collection holding others cannot go inside one";
      }
      const other = sibling(parent, self.name);
      if (other && other.id !== collection) throw `a collection named "${self.name}" is already there`;
      self.parent_id = parent;
      return null;
    },
    delete_collection: ({ collection }) => {
      const gone = withInside([collection]);
      for (const id of gone) collections.splice(collections.findIndex((c) => c.id === id), 1);
      for (const sample of samples) {
        sample.collections = sample.collections.filter((id) => !gone.includes(id));
      }
      return gone.length;
    },
    export_collection: ({ collection }) => ({
      copied: shown().filter((s) => s.collections.some((id) => withInside([collection]).includes(id))).length,
      already: 0,
      failed: 0,
      first_failure: null,
    }),
    remove_from_collection: ({ collection, paths }) => {
      let removed = 0;
      for (const sample of chosen(paths)) {
        if (sample.collections.includes(collection)) {
          sample.collections = sample.collections.filter((id) => id !== collection);
          removed += 1;
        }
      }
      return removed;
    },
    // Paths not in the library (files from a file manager) are left out
    // and counted, not refused.
    add_to_collection: ({ collection, paths }) => {
      let added = 0;
      for (const sample of chosen(paths.filter((path) => byPath.has(path)))) {
        if (!sample.collections.includes(collection)) {
          sample.collections.push(collection);
          added += 1;
        }
      }
      return { added, unknown: paths.filter((path) => !byPath.has(path)).length };
    },
  };

  window.__library = {
    add(path) {
      const sample = structuredClone(samples[0]);
      Object.assign(sample, { path, favorite: false, collections: [] });
      samples.push(sample);
      byPath.set(path, sample);
    },
    remove(path) {
      samples.splice(samples.indexOf(byPath.get(path)), 1);
      byPath.delete(path);
    },
    // Puts a sample in the collection `name`, made when missing
    // ("drums/kicks" inside another).
    collect(path, name) {
      const id = collectionByName(name);
      const sample = byPath.get(path);
      if (!sample.collections.includes(id)) sample.collections.push(id);
    },
    set(path, fields) {
      Object.assign(byPath.get(path), fields);
    },
  };
  window.__problems = [];
  window.__zooms = [];
  window.__delay = () => 0;

  const listeners = new Map();
  window.__calls = [];
  window.__pending = 0;
  window.__answer = true;
  window.__asked = [];
  window.__chosenFolder = null;
  window.__opened = [];
  window.__ffmpeg = true;
  window.__convertFormats = ["wav", "aiff", "flac", "mp3", "ogg"];
  window.__unreadable = [];
  window.__drags = [];
  let dragDrop = () => {};
  window.__dragDrop = (payload) => dragDrop({ payload });
  window.__sampleFolders = [];
  window.__renamed = [];
  window.__emit = (name, payload) => {
    for (const handler of listeners.get(name) ?? []) handler({ event: name, payload });
  };

  window.__TAURI__ = {
    core: {
      invoke: async (command, args = {}) => {
        window.__calls.push({ command, args: structuredClone(args) });
        const run = commands[command];
        if (!run) throw `the fake Tauri API has no command “${command}”`;
        window.__pending += 1;
        try {
          const answer = structuredClone(run(args));
          const delay = window.__delay(command, args);
          if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
          return answer;
        } finally {
          window.__pending -= 1;
        }
      },
    },
    event: {
      listen: async (name, handler) => {
        if (!listeners.has(name)) listeners.set(name, []);
        listeners.get(name).push(handler);
        return () => {};
      },
    },
    dialog: {
      ask: async (message) => {
        window.__asked.push(message);
        return window.__answer;
      },
      open: async (options) => {
        window.__opened.push(options);
        return window.__chosenFolder;
      },
    },
    drag: {
      startDrag: async (options) => {
        window.__drags.push(options);
        return null;
      },
    },
    app: {
      getVersion: async () => "1.0.0",
    },
    // The updater plugin: `check` answers `window.__update` (`{ version,
    // body }`, null: none), or fails with `window.__updateError`. Each check,
    // download and restart is recorded in `__calls`, as a command.
    updater: {
      check: async () => {
        window.__calls.push({ command: "plugin:updater|check", args: {} });
        if (window.__updateError) throw window.__updateError;
        if (!window.__update) return null;
        return {
          currentVersion: "1.0.0",
          version: window.__update.version,
          body: window.__update.body ?? null,
          date: null,
          downloadAndInstall: async (onEvent) => {
            window.__calls.push({ command: "plugin:updater|download_and_install", args: {} });
            onEvent({ event: "Started", data: { contentLength: 1000 } });
            onEvent({ event: "Progress", data: { chunkLength: 400 } });
            onEvent({ event: "Progress", data: { chunkLength: 600 } });
            onEvent({ event: "Finished" });
            if (window.__installError) throw window.__installError;
          },
        };
      },
    },
    process: {
      relaunch: async () => {
        window.__calls.push({ command: "plugin:process|restart", args: {} });
      },
    },
    webview: {
      getCurrentWebview: () => ({
        // The interface's scale: what the page asked for, in `__zooms`.
        setZoom: async (factor) => {
          window.__zooms.push(factor);
        },
        onDragDropEvent: async (handler) => {
          dragDrop = handler;
          return () => {};
        },
      }),
    },
  };
})();
