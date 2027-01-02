// The sample list: drawing the rows, columns, widths, sorting, selection,
// and the inspector's collections.

// The list is virtual: only the rows on screen, and `overscan` more above
// and below, are in the table, between two empty rows that give it its full
// height. Building and laying out thousands of rows took a few hundred
// milliseconds at each search; a screenful takes a few. Rows have a fixed
// height (CSS), measured on the first row shown.
const listBox = document.getElementById("list");
// The header is a table of its own above the list, outside its scrolling: a
// `position: sticky` header made WebKitGTK draw the text of the rows passing
// under it over its top. The rows' table gets a copy of its columns.
const listHead = document.getElementById("list-head");
const tables = [listHead.querySelector("table"), listBox.querySelector("table")];
tables[1].prepend(listHead.querySelector("colgroup").cloneNode(true));
const overscan = 10;
let rowHeight = 0;
// The samples whose rows are in the table: `firstDrawn` to `lastDrawn`.
let firstDrawn = 0;
let lastDrawn = -1;

function spacer(height) {
  const tr = document.createElement("tr");
  tr.className = "spacer";
  const td = document.createElement("td");
  // Exactly the columns shown, counted on the header: one more would make a
  // phantom column that takes a share of the free width from Name.
  td.colSpan = document.querySelectorAll("thead th:not([hidden])").length;
  td.style.height = `${height}px`;
  tr.append(td);
  return tr;
}

// Each column's cell for a sample, by column, in the header's order.
function columnCells(sample) {
  const { folder, name } = splitPath(sample.path);
  return {
    play: () => {
      const td = cell("", "play");
      const button = document.createElement("button");
      button.type = "button";
      button.title = "Play or stop this sample, the selection unchanged";
      td.append(button);
      return td;
    },
    wave: () => miniWaveCell(sample),
    name: () => nameCell(name, folder),
    distance: () => distanceCell(sample),
    length: () => {
      const td = cell(formatDuration(sample.duration_secs), "number");
      td.title = barsText(sample);
      return td;
    },
    bpm: () => bpmCell(sample),
    key: () => keyCell(sample),
    loop: () => loopCell(sample),
    type: () => typeCell(sample),
    lufs: () => loudnessCell(sample),
    rms: () => levelCell(sample.rms_db, sample),
    crest: () => levelCell(sample.crest_db, sample),
    channels: () => cell(sample.channels === null ? "" : String(sample.channels), "number"),
    codec: () => cell(sample.codec ?? "", "codec"),
    rate: () => cell(sample.sample_rate ? `${sample.sample_rate / 1000} kHz` : "", "number"),
    bits: () => cell(sample.bits ? String(sample.bits) : "", "number"),
    size: () => {
      const td = cell(sample.size === null ? "" : formatSize(sample.size), "number");
      if (sample.size !== null) td.title = `${sample.size} bytes`;
      return td;
    },
    added: () => addedCell(sample),
    collections: () => collectionsCell(sample.collections),
    folder: () => cell(folder, "folder"),
    favorite: () => {
      const star = cell(sample.favorite ? "★" : "☆", "star");
      star.classList.toggle("off", !sample.favorite);
      star.title = shortcut("Favorite (Ctrl+D)");
      return star;
    },
  };
}

// The day the sample joined the library, as "2026-11-20" (the same on
// every computer, and read in its order); the time in the tooltip.
function addedCell(sample) {
  if (sample.added === null) return cell("", "number");
  const date = new Date(sample.added * 1000);
  const two = (number) => String(number).padStart(2, "0");
  const td = cell(`${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`, "number");
  td.title = `Added ${date.toLocaleString()}`;
  return td;
}

// A sample's name. Among the duplicates, its folder under it: two samples
// of one sound often have the same name, and differ only by where they are.
function nameCell(name, folder) {
  const td = cell(name, "name");
  if (libraryView !== "duplicates") return td;
  const where = document.createElement("span");
  where.className = "where";
  where.textContent = folder;
  where.title = folder;
  td.append(where);
  return td;
}

function buildRow(index) {
  const sample = samples[index];
  const tr = document.createElement("tr");
  tr.dataset.index = index;
  tr.title = sample.path;
  if (selectedPaths.has(sample.path)) tr.classList.add("selected");
  if (index === selected && selectedPaths.size > 1) tr.classList.add("current");
  if (index === selected) tr.classList.add("focus");
  // Similar: the references followed, in the path's colour.
  if (similarPath.some((step) => step.includes(sample.path))) tr.classList.add("in-path");
  if (isReference(sample.path)) tr.classList.add("reference");
  if (sortKey === "distance" && sample.path === similarPath.at(-1)?.at(-1) && index === similarPath.at(-1).length - 1) {
    tr.classList.add("last-reference");
  }
  // Duplicates: a line under the last of each sound's samples, while they
  // are listed one sound after the other.
  if (libraryView === "duplicates" && sortKey === null && index + 1 < samples.length && samples[index + 1].duplicate !== sample.duplicate) {
    tr.classList.add("group-end");
  }
  if (sample.path === playingPath) {
    tr.classList.add("playing");
    if (paused) tr.classList.add("paused");
  }
  // One row in two slightly darker, after the sample's place in the list:
  // the table's own children alternate differently as the virtual list
  // scrolls (the spacer row comes first).
  // A hidden column gets no cell.
  for (const [key, make] of Object.entries(columnCells(sample))) {
    if (columnShown(key)) tr.append(make());
  }
  // In an open collection, a button at the end of the row takes that
  // sample out of it, whether it is selected or not.
  if (currentCollection !== null) {
    const remove = document.createElement("button");
    remove.textContent = "×";
    remove.title = "Remove from this collection";
    const end = cell("", "remove");
    end.append(remove);
    tr.append(end);
  }
  return tr;
}

// The range of samples on screen, without the overscan.
function visibleRange() {
  const height = rowHeight || 26;
  const first = Math.floor(listBox.scrollTop / height);
  const count = Math.ceil(listBox.clientHeight / height);
  return [first, Math.min(samples.length - 1, first + count)];
}

// Scrolling: the rows still in range stay in the table untouched, those
// gone out are taken out, those coming in are built, and the two spacers
// get their new heights. A row taken out and put back (built again, or only
// moved) between the press and the release of a click lost that click: a
// list scrolled to the row clicked, the redraw of the next frame falling
// between the two. Returns false when nothing drawn can be kept.
function scrollRows() {
  const drawn = [...tbody.querySelectorAll("tr[data-index]")];
  if (drawn.length === 0 || rowHeight === 0) return false;
  const [first, last] = visibleRange();
  const from = Math.max(0, first - overscan);
  const to = Math.min(samples.length - 1, last + overscan);
  // No row in common: built anew.
  if (from > lastDrawn || to < firstDrawn) return false;
  for (const row of drawn) {
    const index = Number(row.dataset.index);
    if (index >= from && index <= to) continue;
    // A box being edited leaves with its row, saved (see `drawRows`).
    row.querySelector("input")?.blur();
    row.remove();
  }
  const [top, bottom] = [tbody.firstElementChild, tbody.lastElementChild];
  const before = document.createDocumentFragment();
  for (let index = from; index < firstDrawn; index++) before.append(buildRow(index));
  top.after(before);
  const after = document.createDocumentFragment();
  for (let index = lastDrawn + 1; index <= to; index++) after.append(buildRow(index));
  bottom.before(after);
  firstDrawn = from;
  lastDrawn = to;
  top.firstElementChild.style.height = `${from * rowHeight}px`;
  bottom.firstElementChild.style.height = `${Math.max(0, samples.length - 1 - to) * rowHeight}px`;
  return true;
}

function drawRows() {
  // A box being edited leaves with its row: saved as when leaving it. WebKit
  // sends no `blur` for an element taken out of the page, Chromium does.
  tbody.querySelector("input")?.blur();
  const [first, last] = visibleRange();
  firstDrawn = Math.max(0, first - overscan);
  lastDrawn = Math.min(samples.length - 1, last + overscan);
  const height = rowHeight || 26;
  const rows = document.createDocumentFragment();
  rows.append(spacer(firstDrawn * height));
  for (let index = firstDrawn; index <= lastDrawn; index++) rows.append(buildRow(index));
  rows.append(spacer(Math.max(0, samples.length - 1 - lastDrawn) * height));
  tbody.replaceChildren(rows);
  // The first time, the real height of a row; drawn again if the guess was
  // wrong, so that the spacers are right.
  if (rowHeight === 0 && lastDrawn >= firstDrawn) {
    rowHeight = rowElement(firstDrawn).getBoundingClientRect().height;
    drawRows();
  }
}

// Draws again only when the rows on screen are no longer all in the table.
function drawRowsIfNeeded() {
  const [first, last] = visibleRange();
  if (first < firstDrawn || (last > lastDrawn && lastDrawn < samples.length - 1)) {
    if (!scrollRows()) drawRows();
  }
}

let scrollPending = false;
listBox.addEventListener("scroll", () => {
  // The header follows the list sideways.
  listHead.scrollLeft = listBox.scrollLeft;
  if (scrollPending) return;
  scrollPending = true;
  requestAnimationFrame(() => {
    scrollPending = false;
    drawRowsIfNeeded();
  });
});
window.addEventListener("resize", drawRowsIfNeeded);

// The row of a sample, or `null` if it is off screen (not in the table).
function rowElement(index) {
  if (index < firstDrawn || index > lastDrawn) return null;
  return tbody.children[index - firstDrawn + 1] ?? null;
}

// Scrolls just enough for the row to show.
function ensureVisible(index) {
  if (index < 0 || rowHeight === 0) return;
  const top = index * rowHeight;
  const bottom = top + rowHeight;
  if (top < listBox.scrollTop) listBox.scrollTop = top;
  else if (bottom > listBox.scrollTop + listBox.clientHeight) {
    listBox.scrollTop = bottom - listBox.clientHeight;
  }
  drawRowsIfNeeded();
}

function render() {
  // The duplicates' rows are higher, for the folder under the name: the
  // virtual list measures a row again.
  const root = document.documentElement;
  if ((root.dataset.view === "duplicates") !== (libraryView === "duplicates")) {
    if (libraryView === "duplicates") root.dataset.view = "duplicates";
    else delete root.dataset.view;
    rowHeight = 0;
  }
  applyColumns();
  drawRows();
  applyColumnWidths();
  status.textContent = listStatus();
  renderContextBar();
}

// The small waveform of a row: `miniBars` bars, each the loudest of its
// stretch of the cached peaks, asked of Rust for the rows drawn, in one go
// (`mini_waveforms`), and kept by path. An empty array: never measured yet
// (forgotten at the next refresh, the background pass may have measured
// it). Drawn as SVG, coloured by the stylesheet: a grey shape, and over it
// the same in the accent, cut to the part played (`--played`).
const miniBars = 46;
const miniWidth = 112;
const miniHeight = 22;
const miniWaves = new Map();
const miniWanted = new Set();
let miniRequest = null;

function miniWaveCell(sample) {
  const td = cell("", "wave");
  const bars = miniWaves.get(sample.path);
  if (bars === undefined) wantMiniWave(sample.path);
  else fillMiniWave(td, bars);
  return td;
}

function fillMiniWave(td, bars) {
  if (bars.length === 0) {
    td.replaceChildren();
    return;
  }
  // One path for every bar: a rectangle each, centred on the middle line,
  // its height `p^0.8` of the cell's so that quiet sounds still show.
  const step = miniWidth / bars.length;
  const width = step * 0.6;
  const d = bars
    .map((p, i) => {
      const height = Math.max(1, p ** 0.8 * miniHeight);
      const x = i * step + (step - width) / 2;
      const y = (miniHeight - height) / 2;
      return `M${x.toFixed(1)} ${y.toFixed(1)}h${width.toFixed(1)}v${height.toFixed(1)}h${(-width).toFixed(1)}z`;
    })
    .join("");
  const shape = (className) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", `0 0 ${miniWidth} ${miniHeight}`);
    svg.setAttribute("class", className);
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.append(path);
    return svg;
  };
  td.replaceChildren(shape("mini"), shape("mini played"));
}

function wantMiniWave(path) {
  miniWanted.add(path);
  // Every row of a draw asked together, once it is done.
  miniRequest ??= setTimeout(loadMiniWaves, 0);
}

async function loadMiniWaves() {
  const paths = [...miniWanted];
  miniWanted.clear();
  miniRequest = null;
  if (paths.length === 0) return;
  let found;
  try {
    found = await invoke("mini_waveforms", { paths, bars: miniBars });
  } catch {
    // No small waveforms: the rows stay as they are, the list usable.
    return;
  }
  paths.forEach((path, i) => miniWaves.set(path, found[i]));
  const wanted = new Set(paths);
  for (let index = firstDrawn; index <= lastDrawn; index++) {
    if (!wanted.has(samples[index]?.path)) continue;
    const td = rowElement(index)?.querySelector("td.wave");
    if (td) fillMiniWave(td, miniWaves.get(samples[index].path));
  }
}

// After a refresh: the samples not measured then may be now.
function forgetUnmeasuredMiniWaves() {
  for (const [path, bars] of miniWaves) if (bars.length === 0) miniWaves.delete(path);
}

// What the status line says of the list when nothing else is going on.
function listStatus() {
  return similarOn() ? similarStatus() : `${samples.length} sample(s)`;
}

// The rows are built again on scrolling: their events are listened to once,
// on the table body.
function rowIndex(event) {
  const row = event.target.closest("tr[data-index]");
  return row ? Number(row.dataset.index) : -1;
}

tbody.addEventListener("click", (event) => {
  const index = rowIndex(event);
  // A tempo or a key being edited: clicking in its box selects nothing.
  if (index < 0 || event.target instanceof HTMLInputElement) return;
  // A row's play button plays or stops that sample, the selection left as it
  // is. The star only toggles the favorite: the row is not selected, nothing
  // plays. The same for the × of a collection.
  if (event.target.closest("td.play button")) {
    if (samples[index].path === playingPath) stop();
    else play(0, samples[index]);
    return;
  }
  if (event.target.closest("td.star")) {
    toggleFavorite(index);
    return;
  }
  if (event.target.closest("td.remove button")) {
    removeFromCollection([samples[index].path]);
    return;
  }
  // A tempo, a key, loop / one-shot or a type is edited with a double-click:
  // a click there plays only once no second click has come, so that editing
  // stays silent, and the second click of the double-click does nothing.
  // Elsewhere, quick clicks on a row still retrigger the sound, like a pad.
  clearTimeout(delayedPlay);
  const editable = event.target.closest("td.bpm, td.key, td.loop, td.type") !== null;
  if (editable && event.detail > 1) return;
  const andPlay = autoplayBox.checked && !editable;
  const modified = event.metaKey || event.ctrlKey || event.shiftKey;
  // On a row of a multiple selection, the first click of a double-click
  // must not reduce the selection to that row: the edit is for the whole
  // selection. It is reduced only once no second click has come.
  if (editable && !modified && selectedPaths.size > 1 && selectedPaths.has(samples[index].path)) {
    selected = index;
    paintSelection();
    delayedPlay = setTimeout(() => {
      select(index, "single", autoplayBox.checked);
    }, doubleClickDelay);
    return;
  }
  // Cmd on a Mac, Ctrl elsewhere (Ctrl+click is a right-click on a Mac).
  if (event.metaKey || event.ctrlKey) select(index, "toggle", andPlay);
  else if (event.shiftKey) select(index, "range", andPlay);
  else select(index, "single", andPlay);
  if (editable && autoplayBox.checked && selectedPaths.has(samples[index].path)) {
    delayedPlay = setTimeout(() => {
      if (selected === index) playChosen();
    }, doubleClickDelay);
  }
  // Autoplay off: moving to another sample silences the one playing, so that
  // what is heard is never another sample than the one selected.
  if (!autoplayBox.checked && playingPath !== null && samples[selected]?.path !== playingPath) {
    stop();
  }
});

// GTK's default double-click time: a click on an editable cell waits this
// long before playing, in case a second click makes it an edit.
const doubleClickDelay = 400;
let delayedPlay = null;

tbody.addEventListener("mousedown", (event) => {
  const index = rowIndex(event);
  if (index >= 0 && !(event.target instanceof HTMLInputElement)) watchForDrag(event, samples[index]);
});

const removeHeader = document.querySelector("th.remove");
const sortHeaders = [...document.querySelectorAll("th[data-sort]")];
// Each table's <colgroup> with all its <col>s, to put back those shown.
const columnGroups = tables.map((table) => {
  const group = table.querySelector("colgroup");
  return [group, [...group.children]];
});

// Columns hidden through the header's right-click menu, remembered on this
// computer. Name is always shown.
const columnLabels = {
  wave: "Waveform",
  name: "Name",
  length: "Length",
  bpm: "BPM",
  key: "Key",
  loop: "Loop",
  type: "Type",
  lufs: "LUFS",
  rms: "RMS",
  crest: "Crest (dense or sparse)",
  channels: "Ch (channels)",
  codec: "Codec",
  rate: "Rate (sample rate)",
  bits: "Bits",
  size: "Size",
  added: "Added",
  collections: "Collections",
  folder: "Folder",
  favorite: "★ Favorite",
};
// Shown at first: those of the design; the others are a right-click away.
const defaultHidden = ["loop", "lufs", "rms", "crest", "channels", "codec", "rate", "bits", "size", "folder"];
const hiddenColumns = new Set(storedJson("hiddenColumns", defaultHidden));
hiddenColumns.delete("name");
// A column that came after the choice was stored starts as at a first
// launch: hidden when it is hidden there. The columns the choice was made
// among are stored with it; a choice stored without them was made before
// Rate, Bits and Size.
const knownColumns = new Set(
  storedJson("knownColumns", Object.keys(columnLabels).filter((key) => !["rate", "bits", "size"].includes(key))),
);
const hiddenBefore = hiddenColumns.size;
for (const key of defaultHidden) {
  if (!knownColumns.has(key)) hiddenColumns.add(key);
}
if (hiddenColumns.size > hiddenBefore) store("hiddenColumns", JSON.stringify([...hiddenColumns]));
store("knownColumns", JSON.stringify(Object.keys(columnLabels)));

// Distance is shown in Similar only, and cannot be hidden there; the play
// button is always there.
function columnShown(key) {
  if (key === "play") return true;
  return key === "distance" ? similarOn() : !hiddenColumns.has(key);
}

// Whether Name was given a width by hand: it then keeps it.
let nameWidthChosen = stored("nameWidthChosen") === "yes";

// The column taking the width left: Folder; when it is hidden, Name, or once
// Name has a width of its own, the last column that can be resized.
function restColumn() {
  if (!hiddenColumns.has("folder")) return "folder";
  if (!nameWidthChosen) return "name";
  return Object.keys(columnWidths).findLast(columnShown);
}

// Shows the columns not hidden, and the × one in a collection only. A
// hidden column's <col> is taken out rather than given no width: WebKit
// treats a zero-width <col> as an automatic one, which then shares the free
// width.
function applyColumns() {
  removeHeader.hidden = currentCollection === null;
  for (const header of sortHeaders) header.hidden = !columnShown(header.dataset.sort);
  for (const header of document.querySelectorAll("th[data-col]")) header.hidden = !columnShown(header.dataset.col);
  for (const [group, columns] of columnGroups) {
    group.replaceChildren(
      ...columns.filter((column) =>
        column.classList.contains("col-remove")
          ? currentCollection !== null
          : columnShown(column.dataset.col),
      ),
    );
  }
}

function toggleColumn(key) {
  if (hiddenColumns.has(key)) hiddenColumns.delete(key);
  else hiddenColumns.add(key);
  hiddenColumnsChanged();
}

function hiddenColumnsChanged() {
  store("hiddenColumns", JSON.stringify([...hiddenColumns]));
  render();
}

// The header's right-click menu: every column with a ✓ when shown. Stays
// open, so that several columns can be switched in a row.
function openColumnMenu(x, y) {
  // Shares the menu with the rows: a row's menu still waiting for its
  // answer must not replace this one.
  menuOpening += 1;
  const items = [menuLabel("Columns")];
  const choose = (action) => () => {
    action();
    openColumnMenu(x, y);
  };
  for (const [key, text] of Object.entries(columnLabels)) {
    const button = document.createElement("button");
    const check = document.createElement("span");
    check.className = "tick";
    check.textContent = hiddenColumns.has(key) ? "" : "✓";
    button.append(check, text);
    if (key === "name") {
      button.disabled = true;
      button.title = "Always shown";
    } else {
      button.addEventListener("click", choose(() => toggleColumn(key)));
    }
    items.push(button);
  }
  items.push(document.createElement("hr"));
  const all = document.createElement("button");
  all.textContent = "Show all columns";
  all.disabled = hiddenColumns.size === 0;
  all.addEventListener(
    "click",
    choose(() => {
      hiddenColumns.clear();
      hiddenColumnsChanged();
    }),
  );
  items.push(all);
  showMenu(items, x, y);
}

listHead.addEventListener("contextmenu", (event) => {
  event.preventDefault();
  openColumnMenu(event.clientX, event.clientY);
});

// Column widths, changed by dragging the handle on a header's right edge;
// a double-click on it fits the column to its content. Remembered between
// sessions, on this computer only.
const defaultWidths = {
  name: 280,
  distance: 110,
  length: 90,
  bpm: 70,
  key: 60,
  loop: 60,
  type: 120,
  lufs: 60,
  rms: 60,
  crest: 60,
  channels: 40,
  codec: 90,
  rate: 80,
  bits: 50,
  size: 80,
  added: 100,
  collections: 200,
  // Folder's least width: it takes the rest of the list's.
  folder: 120,
};
const columnWidths = { ...defaultWidths, ...storedJson("columnWidths", {}) };
// The table fills the list's width, one column taking the rest (see
// `restColumn`), at least its own width (set with its handle, 120 px at
// least for Folder). When that does not fit, the table grows
// wider than the list, which then scrolls sideways: widening Folder past the
// list's edge shows long paths whole. The width is set outright: WebKit
// ignores `min-width` on a fixed-layout table.
const minFolderWidth = 120;
const minNameWidth = 160;

function applyColumnWidths() {
  const rest = restColumn();
  let total = 0;
  for (const [name, width] of Object.entries(columnWidths)) {
    // A hidden column's <col> is out of the tables, set anyway for later.
    for (const column of columnGroups.flatMap(([, columns]) => columns)) {
      if (column.dataset.col === name) column.style.width = name === rest ? "" : `${width}px`;
    }
    if (name !== rest && columnShown(name)) total += width;
  }
  // The columns of a fixed width, set in CSS.
  const fixed = [...document.querySelectorAll("th.play, th.wave, th.star, th.remove")]
    .filter((header) => !header.hidden)
    .reduce((sum, header) => sum + header.offsetWidth, 0);
  // Name taking the rest is not held to its own width: the columns of the
  // design fit a window of 1100 px, as in the design.
  const restWidth = rest === "name" ? Math.min(columnWidths.name, minNameWidth) : columnWidths[rest];
  const needed = fixed + total + restWidth;
  for (const table of tables) table.style.width = `${Math.max(listBox.clientWidth, needed)}px`;
}

window.addEventListener("resize", applyColumnWidths);

function saveColumnWidths() {
  store("columnWidths", JSON.stringify(columnWidths));
  store("nameWidthChosen", nameWidthChosen ? "yes" : "no");
}

function setColumnWidth(name, width) {
  if (name === "name") nameWidthChosen = true;
  columnWidths[name] = Math.max(name === "folder" ? minFolderWidth : 40, width);
  applyColumnWidths();
}

// A handle dragged with the mouse: `begin()` is called when it is pressed
// and returns `move(dx, dy)`, called with the distance from the press, and
// `end()`, called when it is released.
function dragHandle(handle, begin) {
  handle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    const { move, end } = begin();
    // The pointer stays with the handle even when it leaves it.
    handle.setPointerCapture(event.pointerId);
    handle.classList.add("dragging");
    const resize = (moved) => move(moved.clientX - event.clientX, moved.clientY - event.clientY);
    handle.addEventListener("pointermove", resize);
    handle.addEventListener(
      "pointerup",
      () => {
        handle.removeEventListener("pointermove", resize);
        handle.classList.remove("dragging");
        end();
      },
      { once: true },
    );
  });
}

// The same handle with the keys, once it has the focus: `steps` gives what
// each arrow does (1 grows, -1 shrinks), Home brings the default back
// (`set(null)`), End the largest.
function handleKeys(handle, steps, { size, largest, set, save }) {
  const step = 16;
  handle.addEventListener("keydown", (event) => {
    let wanted;
    if (steps[event.key] !== undefined) wanted = size() + steps[event.key] * step;
    else if (event.key === "Home") wanted = null;
    else if (event.key === "End") wanted = largest();
    else return;
    // The list's keys (← → choose regions, ↑ ↓ browse) stay out of it.
    event.preventDefault();
    event.stopPropagation();
    set(wanted);
    save(wanted === null ? null : size());
  });
}

// What a handle says of itself to screen readers, in pixels.
function sayHandle(handle, now, smallest, largest) {
  handle.setAttribute("aria-valuenow", Math.round(now));
  handle.setAttribute("aria-valuemin", Math.round(smallest));
  handle.setAttribute("aria-valuemax", Math.round(largest));
  handle.setAttribute("aria-valuetext", `${Math.round(now)} pixels`);
}

for (const handle of document.querySelectorAll("th .resizer")) {
  const name = handle.dataset.col;
  dragHandle(handle, () => {
    // The column taking the rest starts from the width it has on screen,
    // wider than its least one: the handle follows the pointer from there.
    const startWidth = name === restColumn() ? handle.parentElement.offsetWidth : columnWidths[name];
    return {
      move: (dx) => setColumnWidth(name, startWidth + dx),
      end: saveColumnWidths,
    };
  });
  handle.addEventListener("dblclick", () => {
    setColumnWidth(name, Math.min(maxFittedWidth, contentWidth(name)));
    saveColumnWidths();
  });
  // Resizing must not also sort the column.
  handle.addEventListener("click", (event) => event.stopPropagation());
}

applyColumnWidths();

// A double-click on a handle fits the column to its widest content, the
// header's included. The list draws only the rows on screen: every sample's
// cell is built in a table of its own, out of sight, laid out once with the
// widths of its content. A column of collections or paths could need more than any
// screen: capped.
const maxFittedWidth = 1000;

function contentWidth(key) {
  const table = document.createElement("table");
  table.className = "measure";
  const head = document.createElement("thead");
  const headRow = document.createElement("tr");
  headRow.append(listHead.querySelector(`th[data-sort="${key}"]`).cloneNode(true));
  head.append(headRow);
  const body = document.createElement("tbody");
  for (const sample of samples) {
    const tr = document.createElement("tr");
    tr.append(columnCells(sample)[key]());
    body.append(tr);
  }
  table.append(head, body);
  document.body.append(table);
  const width = Math.ceil(table.getBoundingClientRect().width);
  table.remove();
  return width;
}

// Sorting by a column header: a first click sorts, a second one reverses.
// Done in the page, without asking the database again; kept from one search
// to the next. With no column chosen, the list keeps the database's order
// (by path).
let sortKey = null;
let sortAscending = true;

// Names compared like a person would: "kick 2" before "kick 10", case
// ignored.
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

// `null`: no value (unknown length, no collection), always at the end of the list
// whichever the direction.
const sortValues = {
  favorite: (sample) => (sample.favorite ? 0 : 1),
  name: (sample) => splitPath(sample.path).name,
  // The nearer, the higher the match: sorted downwards, the nearest first.
  // The references above all, in the order they were chosen.
  distance: (sample) => {
    const step = similarPath.at(-1) ?? [];
    const at = step.indexOf(sample.path);
    if (at >= 0) return step.length - at;
    return sample.distance === undefined ? null : -sample.distance;
  },
  folder: (sample) => splitPath(sample.path).folder,
  length: (sample) => sample.duration_secs,
  bpm: (sample) => sample.bpm,
  // As shown: Camelot's numbers sort round the fifths, "2A" before "10A".
  key: (sample) => keyText(sample.key) || null,
  loop: (sample) => (sample.looped ? 1 : 0),
  type: (sample) => typeLabel(sample) || null,
  lufs: (sample) => sample.lufs,
  rms: (sample) => sample.rms_db ?? null,
  crest: (sample) => sample.crest_db ?? null,
  channels: (sample) => sample.channels,
  codec: (sample) => sample.codec,
  rate: (sample) => sample.sample_rate,
  bits: (sample) => sample.bits,
  size: (sample) => sample.size,
  added: (sample) => sample.added,
  collections: (sample) => collectionNames(sample.collections).join(" ") || null,
};

// The sort shown on the headers (▲ / ▼); `null`: the database's order.
function setSort(key, ascending) {
  sortKey = key;
  sortAscending = ascending;
  for (const header of sortHeaders) {
    const sorted = header.dataset.sort === key;
    header.classList.toggle("sorted-ascending", sorted && ascending);
    header.classList.toggle("sorted-descending", sorted && !ascending);
    if (sorted) header.setAttribute("aria-sort", ascending ? "ascending" : "descending");
    else header.removeAttribute("aria-sort");
  }
}

function compareValues(x, y) {
  if (x === null || y === null) return 0;
  return typeof x === "number" ? x - y : collator.compare(x, y);
}

function sortSamples() {
  if (sortKey === null) return;
  const value = sortValues[sortKey];
  // Each sample's value worked out once, rather than at each of the many
  // comparisons: some (name, folder, type, collections) are not free.
  const keyed = samples.map((sample) => [value(sample), sample]);
  keyed.sort(([x, a], [y, b]) => {
    if ((x === null) !== (y === null)) return x === null ? 1 : -1;
    const order = compareValues(x, y);
    // Equal values: by path, so that the order stays the same every time.
    return (sortAscending ? order : -order) || collator.compare(a.path, b.path);
  });
  keyed.forEach(([, sample], i) => {
    samples[i] = sample;
  });
}

// A header with the keys: reached with Tab, Enter or Space sorts as a
// click does, Shift+← and Shift+→ make the column narrower or wider (what
// its handle does by dragging).
for (const header of sortHeaders) {
  header.tabIndex = 0;
  header.addEventListener("keydown", (event) => {
    if (event.target !== header) return;
    const name = header.dataset.sort;
    if (event.key === "Enter" || event.key === " ") {
      header.click();
    } else if (event.shiftKey && (event.key === "ArrowRight" || event.key === "ArrowLeft") && name in columnWidths) {
      const width = name === restColumn() ? header.offsetWidth : columnWidths[name];
      setColumnWidth(name, width + (event.key === "ArrowRight" ? 16 : -16));
      saveColumnWidths();
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  });
}

for (const header of sortHeaders) {
  header.addEventListener("click", () => {
    const key = header.dataset.sort;
    setSort(key, sortKey === key ? !sortAscending : true);
    // The selection and the current sample follow their rows.
    const currentPath = samples[selected]?.path;
    sortSamples();
    selected = samples.findIndex((sample) => sample.path === currentPath);
    anchor = selected;
    const statusText = status.textContent;
    render();
    status.textContent = statusText;
    ensureVisible(selected);
  });
}

function paintSelection() {
  for (let index = firstDrawn; index <= lastDrawn; index++) {
    const row = rowElement(index);
    row.classList.toggle("selected", selectedPaths.has(samples[index].path));
    row.classList.toggle("current", index === selected && selectedPaths.size > 1);
    row.classList.toggle("focus", index === selected);
    // Said to screen readers, the classes being only seen.
    const chosen = selectedPaths.has(samples[index].path);
    const told = index === selected ? "Current, selected. " : chosen ? "Selected. " : "";
    const cell = row.querySelector("td.play");
    let state = cell?.querySelector(".for-readers");
    if (cell && !state) state = cell.appendChild(forReaders(""));
    if (state) state.textContent = told;
  }
}

// Every sample of the list, without playing: the current row stays, or
// becomes the first one.
function selectAll() {
  if (samples.length === 0) return;
  selectedPaths = new Set(samples.map((sample) => sample.path));
  const hadCurrent = selected >= 0;
  if (!hadCurrent) selected = 0;
  anchor = selected;
  paintSelection();
  renderCollectionBar();
  if (!hadCurrent) loadWaveform();
}

// The selected samples, in the list's order.
function selectedSamples() {
  return samples.filter((sample) => selectedPaths.has(sample.path));
}

// `mode`: "single" selects only this row, "toggle" adds it to the selection
// or takes it out (Ctrl/Cmd+click), "range" selects from the anchor to it
// (Shift). The row becomes the current one, and plays unless `andPlay` is
// false (right-click) or it was just taken out.
function select(index, mode = "single", andPlay = true) {
  if (index < 0 || index >= samples.length) return;
  const path = samples[index].path;
  if (mode === "toggle") {
    if (selectedPaths.has(path)) {
      selectedPaths.delete(path);
      andPlay = false;
    } else {
      selectedPaths.add(path);
    }
    anchor = index;
  } else if (mode === "range" && anchor >= 0) {
    const [first, last] = [Math.min(anchor, index), Math.max(anchor, index)];
    selectedPaths = new Set(samples.slice(first, last + 1).map((sample) => sample.path));
  } else {
    selectedPaths = new Set([path]);
    anchor = index;
  }
  selected = index;
  ensureVisible(selected);
  paintSelection();
  // The regions chosen of a sample clicked again, the whole of another.
  if (andPlay) playChosen();
  loadWaveform();
  renderCollectionBar();
}

// Esc: nothing selected, as after a search; the arrow keys start again
// from the top.
function deselect() {
  selected = -1;
  selectedPaths = new Set();
  anchor = -1;
  peaks = [];
  drawWaveform();
  paintSelection();
  renderCollectionBar();
}

// The collections all the given samples are in, by `id`.
function commonCollections(chosen) {
  if (chosen.length === 0) return [];
  return chosen[0].collections.filter((id) => chosen.every((sample) => sample.collections.includes(id)));
}

// The inspector's collections: every one the selection is in, each with its
// ×, in the left column's order and named by its path. With several samples
// selected, one holding some of them only is drawn dashed, with how many
// ("2/4"); its × takes them all out.
function renderCollectionBar() {
  const chosen = selectedSamples();
  collectionInput.disabled = chosen.length === 0;
  collectionInput.placeholder =
    chosen.length > 1 ? `Add ${chosen.length} samples to a collection` : "Add to a collection and press Enter";
  const counts = new Map();
  for (const sample of chosen) {
    for (const id of sample.collections) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const chips = collectionsInOrder()
    .filter((collection) => counts.has(collection.id))
    .map((collection) => {
      const count = counts.get(collection.id);
      const label = collectionLabel(collection.id);
      const chip = document.createElement("span");
      chip.className = count < chosen.length ? "held-chip partial" : "held-chip";
      chip.dataset.id = collection.id;
      chip.textContent = label;
      if (count < chosen.length) {
        const share = document.createElement("span");
        share.className = "share";
        share.textContent = ` ${count}/${chosen.length}`;
        chip.append(share);
        chip.title = `${count} of the ${chosen.length} samples. Right-click for its menu`;
      } else {
        paint(chip, colorHex(collection.color_id));
        chip.title = "Right-click for its menu: colour, export, rename…";
      }
      chip.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        openCollectionMenu(collection, event.clientX, event.clientY);
      });
      const remove = document.createElement("button");
      remove.textContent = "×";
      remove.title =
        chosen.length > 1 ? `Take the ${chosen.length} samples out of ${label}` : `Take out of ${label}`;
      remove.setAttribute("aria-label", remove.title);
      remove.addEventListener("click", () =>
        removeFromCollection(
          chosen.map((sample) => sample.path),
          collection.id,
        ),
      );
      chip.append(remove);
      return chip;
    });
  // The chips and the input are children of the same box, so that one gap
  // separates them all alike. Only the chips are replaced: moving the input
  // would take the focus from it while one is typing.
  for (const old of collectionBar.querySelectorAll(".held-chip")) old.remove();
  collectionInput.before(...chips);
  renderCollectionSuggestions();
  renderInfo();
}

// Under the box: the collections the selection is not all in, those
// holding the text typed (its last word), the fullest first; a click adds
// the selection to one, Tab writes the first one in the box. A name typed
// that no collection has is said to be new.
const collectionSuggestions = document.getElementById("collection-suggestions");
const collectionNewHint = document.getElementById("collection-new-hint");
const maxSuggestions = 8;

// The collections whose name or path holds the text typed, by how the
// search box names them (`searchName`), those starting with it first, then
// the fullest; `left` out, by `id`, those the caller has no use for.
function matchingCollections(typed, left = new Set()) {
  return collections
    .filter((collection) => !left.has(collection.id))
    .map((collection) => ({ id: collection.id, name: searchName(collection.id), samples: collection.samples }))
    .filter((found) => found.name.includes(typed))
    .sort(
      (a, b) =>
        b.name.startsWith(typed) - a.name.startsWith(typed) ||
        b.samples - a.samples ||
        collator.compare(a.name, b.name),
    )
    .slice(0, maxSuggestions);
}

// The name Tab completes the word being typed with, or `null`: nothing
// typed, no collection holding it, or the word is that name already.
let collectionCompletion = null;

function completeCollection() {
  if (collectionCompletion === null) return false;
  const words = collectionInput.value.split(/\s+/).filter(Boolean);
  words[words.length - 1] = collectionCompletion;
  collectionInput.value = words.join(" ");
  renderCollectionSuggestions();
  return true;
}

function renderCollectionSuggestions() {
  const chosen = selectedSamples();
  const typed = (collectionInput.value.split(/\s+/).filter(Boolean).at(-1) ?? "").toLowerCase().replace(/^#/, "");
  const known = new Set(collections.map((collection) => searchName(collection.id)));
  const exists = known.has(typed) || collections.some((collection) => collection.name === typed);
  collectionNewHint.hidden = typed === "" || exists;
  collectionNewHint.textContent = `Enter creates the new collection “${typed}”`;
  const suggested = chosen.length === 0 ? [] : matchingCollections(typed, new Set(commonCollections(chosen)));
  const first = suggested[0]?.name;
  collectionCompletion = typed !== "" && first !== undefined && first !== typed ? first : null;
  collectionSuggestions.replaceChildren(
    ...suggested.map(({ id, name }) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = `+ ${name}`;
      const label = collectionLabel(id);
      button.title = chosen.length > 1 ? `Add the ${chosen.length} samples to ${label}` : `Add to ${label}`;
      if (name === collectionCompletion) {
        button.className = "completion";
        button.title += " (Tab writes it in the box)";
      }
      button.addEventListener("click", () => addTypedCollections([name]));
      return button;
    }),
  );
}

collectionInput.addEventListener("input", renderCollectionSuggestions);
