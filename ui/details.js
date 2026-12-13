// The current sample's details: the Info panel, the playback bar's line,
// and the waveform loaded for it.

// The inspector, on the right (after the design): for one sample, its type,
// its name (renamed in place), its key, tempo, length, format and folder;
// for several, how many and their first names. Then, for the selection: a
// Favorite and a Play button, its tags, the collections holding it; and for
// one sample the details: where its tempo, loop and type come from, its
// loudness, and what the file says of itself (`file_info`: size, date, its
// own metadata). Drawn again whenever the selection or the samples change,
// with `renderTags`; the file is read again only for another sample.
const infoColumn = document.getElementById("info");
const infoList = document.getElementById("info-list");
const inspectEmpty = document.getElementById("inspect-empty");
const inspectOne = document.getElementById("inspect-one");
const inspectMany = document.getElementById("inspect-many");
const inspectType = document.getElementById("inspect-type");
const inspectName = document.getElementById("inspect-name");
const inspectProps = document.getElementById("inspect-props");
const inspectActions = document.getElementById("inspect-actions");
const inspectFavorite = document.getElementById("inspect-favorite");
const inspectPlay = document.getElementById("inspect-play");
const inspectTags = document.getElementById("inspect-tags");
const inspectCollections = document.getElementById("inspect-collections");
const inspectCollectionList = document.getElementById("inspect-collection-list");
const inspectDetails = document.getElementById("inspect-details");
let infoFor = null;
let infoOfFile = null;

const tempoOrigins = {
  name: "from the name",
  file: "from the file",
  length: "estimated from the length",
  sound: "detected from the sound",
  manual: "set by hand",
};

// A tempo worked out rather than read: shown "≈ 100", greyed.
function tempoEstimated(sample) {
  return sample.bpm_source === "length" || sample.bpm_source === "sound";
}

// Where a sample's tempo comes from, with how it was found when estimated:
// "detected from the sound: 8 beats in 4.00 s".
function tempoOrigin(sample) {
  let origin = tempoOrigins[sample.bpm_source];
  if (sample.bpm_fixed) origin += ", chosen with Detect BPM";
  // The beats of a loop; a longer sound's length says nothing of its tempo.
  if (!tempoEstimated(sample) || !sample.looped || !(sample.duration_secs > 0)) return origin;
  const beats = Math.round((sample.bpm * sample.duration_secs) / 60);
  return `${origin}: ${beats} beats in ${sample.duration_secs.toFixed(2)} s`;
}

async function renderInfo() {
  const sample = samples[selected];
  renderPlayer(sample);
  // Folded, the file is not read: it is when the panel opens again.
  if (infoColumn.classList.contains("collapsed")) {
    infoFor = null;
    return;
  }
  const chosen = selectedSamples();
  const none = !sample || chosen.length === 0;
  inspectEmpty.hidden = !none;
  inspectOne.hidden = none || chosen.length > 1;
  inspectMany.hidden = none || chosen.length < 2;
  for (const section of [inspectActions, inspectTags, inspectCollections]) section.hidden = none;
  inspectDetails.hidden = none || chosen.length > 1;
  if (none) {
    infoFor = null;
    infoOfFile = null;
    infoList.replaceChildren();
    return;
  }
  renderActions(chosen);
  renderInspectCollections(chosen);
  if (chosen.length > 1) {
    drawMany(chosen);
    return;
  }
  drawOne(sample);
  if (infoFor !== sample.path) {
    infoFor = sample.path;
    infoOfFile = null;
    drawInfo(sample);
    try {
      const found = await invoke("file_info", { path: sample.path });
      // The selection may have moved on meanwhile.
      if (infoFor !== sample.path) return;
      infoOfFile = found;
    } catch (error) {
      if (infoFor === sample.path) infoOfFile = { error: String(error) };
    }
  }
  drawInfo(samples[selected] ?? sample);
}

// One sample: its type, its name in a box that renames the file, and what
// a musician looks at first.
function drawOne(sample) {
  const family = sample.sound_type?.split("/")[0];
  inspectType.replaceChildren();
  if (family) {
    const dot = document.createElement("span");
    dot.className = "type-dot";
    dot.style.background = familyColor(family);
    inspectType.append(dot);
  }
  inspectType.append(typeLabel(sample) || "No type");
  const { folder, name } = splitPath(sample.path);
  // Not while it is being typed in.
  if (document.activeElement !== inspectName) inspectName.value = nameWithoutExtension(name);
  const rows = [
    ["Key", keyText(sample.key) || "—"],
    ["BPM", sample.bpm === null ? "—" : `${tempoEstimated(sample) ? "≈ " : ""}${sample.bpm}`],
    ["Length", sample.duration_secs === null ? "—" : [formatDuration(sample.duration_secs), barsText(sample)].filter(Boolean).join(" · ")],
    ["Format", formatOf(sample)],
    ["Folder", folder],
  ];
  inspectProps.replaceChildren(
    ...rows.flatMap(([label, value]) => {
      const term = document.createElement("dt");
      term.textContent = label;
      const description = document.createElement("dd");
      description.textContent = value;
      if (label === "Folder") description.title = folder;
      return [term, description];
    }),
  );
}

// Several samples: how many, and the first names.
function drawMany(chosen) {
  infoFor = null;
  document.getElementById("inspect-count").textContent = `${chosen.length} samples selected`;
  const names = chosen.slice(0, 4).map((sample) => splitPath(sample.path).name);
  const more = chosen.length > 4 ? ` and ${chosen.length - 4} more` : "";
  document.getElementById("inspect-names").textContent = names.join(", ") + more;
}

function nameWithoutExtension(name) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

// Favorite: lit when every sample selected is one. Play: the whole sample,
// Stop while it plays.
function renderActions(chosen) {
  const all = chosen.length > 0 && chosen.every((sample) => sample.favorite);
  inspectFavorite.textContent = all ? "★ Favorited" : "☆ Favorite";
  inspectFavorite.classList.toggle("on", all);
  inspectFavorite.title = shortcut("Favorite (Ctrl+D)");
  const current = samples[selected];
  inspectPlay.textContent = current && playingPath === current.path && !paused ? "Stop" : "Play";
}

inspectFavorite.addEventListener("click", async () => {
  await toggleSelectedFavorites();
  renderInfo();
});

inspectPlay.addEventListener("click", () => {
  const current = samples[selected];
  if (!current) return;
  if (playingPath === current.path && !paused) stop();
  else play(0, current);
});

// The name box: Enter renames the file (its extension kept), Esc or leaving
// the box puts the name back. The list's keys do not reach it.
inspectName.addEventListener("keydown", async (event) => {
  event.stopPropagation();
  const sample = samples[selected];
  if (!sample) return;
  if (event.key === "Escape") {
    inspectName.value = nameWithoutExtension(splitPath(sample.path).name);
    inspectName.blur();
    return;
  }
  if (event.key !== "Enter") return;
  const typed = inspectName.value.trim();
  if (typed === "" || typed === nameWithoutExtension(splitPath(sample.path).name)) {
    inspectName.blur();
    return;
  }
  try {
    const renamed = await invoke("rename_sample", { path: sample.path, name: typed });
    inspectName.blur();
    await pathsChanged(new Map([[sample.path, renamed]]));
  } catch (error) {
    showError(error);
    inspectName.select();
  }
});

inspectName.addEventListener("blur", () => {
  const sample = samples[selected];
  if (sample) inspectName.value = nameWithoutExtension(splitPath(sample.path).name);
});

// A box per collection: ticked when every sample selected is in it, "–"
// when some are. A click adds them all, or takes them all out when they all
// were in it.
function renderInspectCollections(chosen) {
  if (collections.length === 0) {
    const empty = document.createElement("li");
    empty.className = "hint";
    empty.textContent = "No collection yet: + in the left column";
    inspectCollectionList.replaceChildren(empty);
    return;
  }
  inspectCollectionList.replaceChildren(
    ...collections.map((collection) => {
      const holding = chosen.filter((sample) => sample.collections.includes(collection.id)).length;
      const state = holding === 0 ? "none" : holding === chosen.length ? "all" : "some";
      const item = document.createElement("li");
      const box = document.createElement("button");
      box.type = "button";
      box.className = `check-box ${state}`;
      box.setAttribute("role", "checkbox");
      box.setAttribute("aria-checked", state === "all" ? "true" : state === "some" ? "mixed" : "false");
      box.textContent = state === "all" ? "✓" : state === "some" ? "–" : "";
      const label = document.createElement("span");
      label.textContent = collection.name;
      item.append(box, label);
      item.title =
        state === "all"
          ? `Take the selection out of ${collection.name}`
          : `Add the selection to ${collection.name}`;
      item.addEventListener("click", () => {
        const paths = chosen.map((sample) => sample.path);
        if (state === "all") removeFromCollection(paths, collection.id);
        else addToCollection(collection, paths);
      });
      return item;
    }),
  );
}

// The details under the rest, for one sample.
function drawInfo(sample) {
  const items = [];
  const add = (label, value, origin) => {
    if (value === null || value === undefined || value === "") return;
    const term = document.createElement("dt");
    term.textContent = label;
    const description = document.createElement("dd");
    description.textContent = value;
    if (origin) {
      const small = document.createElement("span");
      small.className = "origin";
      small.textContent = ` ${origin}`;
      description.append(small);
    }
    items.push(term, description);
  };
  const heading = (text) => {
    const title = document.createElement("h3");
    title.textContent = text;
    items.push(title);
  };
  const { name } = splitPath(sample.path);
  add("Name", name);
  if (infoOfFile && !infoOfFile.error) {
    add("Size", formatSize(infoOfFile.size));
    if (infoOfFile.modified !== null) {
      add("Modified", new Date(infoOfFile.modified * 1000).toLocaleString());
    }
  }
  add("Tempo", sample.bpm === null ? null : `${sample.bpm} BPM`, tempoOrigin(sample));
  add("Loudness", loudnessText(sample) || null);
  add(
    "Loop",
    sample.loop_source ? (sample.looped ? "Loop" : "One-shot") : null,
    loopOrigins[sample.loop_source],
  );
  add("Type", typeLabel(sample) || null, typeOrigins[sample.type_source]);
  if (infoOfFile?.error) {
    heading("In the file");
    add("Error", infoOfFile.error);
  } else if (infoOfFile && infoOfFile.tags.length > 0) {
    heading("In the file");
    for (const [label, value] of infoOfFile.tags) add(label, value);
  }
  // Each run of names and values in a list of its own: a heading or a hint
  // may not stand inside a `<dl>`.
  const blocks = [];
  for (const item of items) {
    if (!item.matches("dt, dd")) {
      blocks.push(item);
      continue;
    }
    if (blocks.at(-1)?.tagName !== "DL") blocks.push(document.createElement("dl"));
    blocks.at(-1).append(item);
  }
  infoList.replaceChildren(...blocks);
}

// The playback bar: the selected sample's name, then its tempo, key, loop,
// length and loudness on one line.
const nowName = document.getElementById("now-name");
const nowDetails = document.getElementById("now-details");

function renderPlayer(sample) {
  // Its length may have changed with the file, the sample still selected.
  drawRuler();
  showTimeTotal(sample);
  document.getElementById("player").classList.toggle("empty", !sample);
  // A sound left out by the search still plays: its button pauses it.
  document.getElementById("play").disabled = !sample && playingPath === null;
  if (!sample) {
    nowName.textContent = "";
    nowDetails.textContent = "";
    return;
  }
  nowName.textContent = splitPath(sample.path).name;
  nowName.title = sample.path;
  const details = [];
  // Pitched or played at another tempo: the tempo and key heard, the
  // file's own between brackets.
  const shape = shapeFor(sample);
  if (sample.bpm !== null) {
    const estimated = tempoEstimated(sample) ? "≈ " : "";
    const bpm = Math.round(sample.bpm * shape.speed * shape.tempo * 10) / 10;
    details.push(estimated + (bpm === sample.bpm ? `${bpm} BPM` : `${bpm} BPM (${sample.bpm})`));
  }
  if (sample.key) {
    const heard = transpose(sample.key, Math.round(heardSemitones(sample)));
    details.push(heard === sample.key ? keyText(heard) : `${keyText(heard)} (${keyText(sample.key)})`);
  }
  if (sample.loop_source) details.push(sample.looped ? "Loop" : "One-shot");
  if (sample.duration_secs !== null) {
    const bars = barsText(sample);
    details.push(formatDuration(sample.duration_secs) + (bars ? ` (${bars})` : ""));
  }
  if (sample.lufs !== null) details.push(`${sample.lufs.toFixed(1)} LUFS`);
  nowDetails.textContent = details.join(" · ");
}

const notes = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

// "Am" up 2 semitones: "Bm". Keys are written in sharps.
function transpose(key, steps) {
  const match = /^([A-G]#?)(.*)$/.exec(key);
  if (!match || steps === 0) return key;
  const index = notes.indexOf(match[1]);
  return notes[(((index + steps) % 12) + 12) % 12] + match[2];
}

// A loop's length in bars of four beats, from its tempo: "4 bars", "1 bar",
// "2 beats" under a bar, "≈ 4.5 bars" when it is not a whole number (a tail
// of reverb, a tempo estimated wrong). Empty for a one-shot or without a
// tempo.
function barsText(sample) {
  if (!sample.looped || !sample.bpm || !(sample.duration_secs > 0)) return "";
  const beats = (sample.bpm * sample.duration_secs) / 60;
  if (beats < 3.9) {
    const whole = Math.round(beats);
    return Math.abs(beats - whole) < 0.1 && whole > 0
      ? `${whole} beat${whole === 1 ? "" : "s"}`
      : `≈ ${beats.toFixed(1)} beats`;
  }
  const bars = beats / 4;
  const whole = Math.round(bars);
  if (Math.abs(bars - whole) < 0.05) return `${whole} bar${whole === 1 ? "" : "s"}`;
  return `≈ ${bars.toFixed(1)} bars`;
}

// "WAV · pcm_s24le · 24 bit · 44.1 kHz · stereo".
function formatOf(sample) {
  const extension = sample.path.slice(sample.path.lastIndexOf(".") + 1).toUpperCase();
  const parts = [extension];
  if (sample.codec) parts.push(sample.codec);
  if (sample.bits) parts.push(`${sample.bits} bit`);
  if (sample.sample_rate) parts.push(`${sample.sample_rate / 1000} kHz`);
  if (sample.channels) {
    parts.push(sample.channels === 1 ? "mono" : sample.channels === 2 ? "stereo" : `${sample.channels} channels`);
  }
  return parts.join(" · ");
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const infoToggle = document.getElementById("toggle-info");

function setInfoFolded(folded) {
  infoColumn.classList.toggle("collapsed", folded);
  infoToggle.textContent = folded ? "‹" : "›";
  infoToggle.title = shortcut(folded ? "Show the inspector (Ctrl+I)" : "Hide the inspector (Ctrl+I)");
  // The waveform and the list take the width freed or taken.
  drawWaveform();
  applyColumnWidths();
  store("infoFolded", folded);
  if (!folded) renderInfo();
}

function toggleInfo() {
  setInfoFolded(!infoColumn.classList.contains("collapsed"));
}

infoToggle.addEventListener("click", toggleInfo);

// Called after a change with each sample's new tags (same order): the list
// rows and the tag bar show them.
function showTags(changed, allTags) {
  changed.forEach((sample, i) => {
    sample.tags = allTags[i];
  });
  // A tag added may be coloured: the rows are drawn again (a screenful).
  drawRows();
  renderTags();
  // A tag may have appeared, gone, or changed count.
  loadTagList();
}

// A short light on what just changed, so that one sees the action took.
function flash(elements) {
  const shown = elements.filter(Boolean);
  for (const element of shown) element.classList.remove("flash");
  // Reading a size makes the browser apply the removals now: the animation
  // then starts again even if it was still running. Once for all of them.
  void document.body.offsetWidth;
  for (const element of shown) {
    element.classList.add("flash");
    element.addEventListener("animationend", () => element.classList.remove("flash"), {
      once: true,
    });
  }
}

// The rows on screen showing these paths (the others are left out).
function rowsOf(paths) {
  const wanted = new Set(paths);
  const rows = [];
  for (let index = firstDrawn; index <= lastDrawn; index++) {
    if (wanted.has(samples[index].path)) rows.push(rowElement(index));
  }
  return rows;
}

// `given`: tags chosen among the suggestions; by default those typed.
async function addTags(given = null) {
  const chosen = selectedSamples();
  const tags = given ?? tagInput.value.split(/\s+/).filter((tag) => tag !== "");
  if (chosen.length === 0 || tags.length === 0) return;
  try {
    const paths = chosen.map((sample) => sample.path);
    showTags(chosen, await invoke("add_tags", { paths, tags }));
    if (given === null) tagInput.value = "";
    renderTagSuggestions();
    flash([...rowsOf(paths), tagBar]);
  } catch (error) {
    showError(error);
  }
}

async function removeTag(tag) {
  const chosen = selectedSamples();
  if (chosen.length === 0) return;
  try {
    const paths = chosen.map((sample) => sample.path);
    showTags(chosen, await invoke("remove_tag", { paths, tag }));
  } catch (error) {
    showError(error);
  }
}

// While the selected sample is decoded for its waveform, once it lasts
// (`waveform-progress`): how far it is over the waveform, and how far the
// background pass is through the library while it runs.
const waveProgress = document.getElementById("wave-progress");
let decoding = { path: null, fraction: null };

window.__TAURI__.event.listen("waveform-progress", (event) => {
  const { path, fraction } = event.payload;
  // Late, or for a sample no longer selected.
  if (path !== samples[selected]?.path || peaks.length > 0) return;
  decoding = { path, fraction };
  renderWaveProgress();
});

function renderWaveProgress() {
  waveProgress.hidden = decoding.path === null || decoding.path !== samples[selected]?.path;
  if (waveProgress.hidden) return;
  document.getElementById("sample-progress-label").textContent = `Analysing ${splitPath(decoding.path).name}`;
  const bar = document.getElementById("sample-progress");
  const value = document.getElementById("sample-progress-value");
  // A length not known beforehand: a bar going without end.
  if (decoding.fraction === null) {
    bar.removeAttribute("value");
    value.textContent = "";
  } else {
    bar.value = decoding.fraction;
    value.textContent = `${Math.floor(decoding.fraction * 100)} %`;
  }
  const { done, total } = measureProgress;
  for (const part of waveProgress.querySelectorAll(".library-progress")) part.hidden = done >= total;
  const libraryBar = document.getElementById("library-progress");
  libraryBar.max = Math.max(total, 1);
  libraryBar.value = done;
  document.getElementById("library-progress-value").textContent = `${done} / ${total}`;
}

function stopWaveProgress() {
  decoding = { path: null, fraction: null };
  renderWaveProgress();
}

async function loadWaveform() {
  const path = samples[selected]?.path;
  if (path === undefined) return;
  peaks = [];
  stopWaveProgress();
  drawWaveform();
  try {
    const result = await invoke("waveform", { path });
    // While a long file was being decoded, the selection may have moved on:
    // a late answer must not replace the waveform of the new sample.
    if (samples[selected]?.path !== path) return;
    peaks = result;
  } catch (error) {
    if (samples[selected]?.path !== path) return;
    showError(error);
  }
  stopWaveProgress();
  drawWaveform();
  // Measured with the waveform: asked once it is there.
  loadAttacks(path);
}
