// The library: dragging samples out, adding and removing folders, and the
// list kept up to date with the disk.

// The web view would otherwise start its own drag (of the text under the
// mouse) alongside the native one, and take its place.
document.addEventListener("dragstart", (event) => event.preventDefault());

// A drag starts once the mouse has moved a few pixels with the button held
// down, so that a plain click still selects and plays.
function watchForDrag(event, sample) {
  if (event.button !== 0) return;
  const startX = event.clientX;
  const startY = event.clientY;

  function onMove(move) {
    if (Math.hypot(move.clientX - startX, move.clientY - startY) < 5) return;
    stopWatching();
    // A refresh since the button went down may have taken the sample out of
    // the list (deleted, renamed): its old path would be dragged.
    const current = samples.find((s) => s.path === sample.path);
    if (current) startDrag(current);
  }
  function stopWatching() {
    document.removeEventListener("mousemove", onMove);
    document.removeEventListener("mouseup", stopWatching);
  }
  document.addEventListener("mousemove", onMove);
  document.addEventListener("mouseup", stopWatching);
}

// The web page alone cannot hand a file to another application: the drag
// goes through the system's native drag and drop (tauri-plugin-drag). The
// files are offered as copies, so the receiving app never moves the
// originals. Dragging a selected row takes the whole selection along.
async function startDrag(sample) {
  const paths = pathsFor(sample);
  const label = paths.length > 1 ? `${paths.length} samples` : splitPath(sample.path).name;
  try {
    await window.__TAURI__.drag.startDrag({
      item: paths,
      icon: dragImage(label),
      mode: "copy",
    });
  } catch (error) {
    showError(error);
  }
}

// The image under the cursor while dragging: the sample's name, or how
// many samples go.
function dragImage(label) {
  const image = document.createElement("canvas");
  const context = image.getContext("2d");
  context.font = "14px system-ui, sans-serif";
  image.width = Math.ceil(context.measureText(label).width) + 20;
  image.height = 28;
  // Resizing a canvas resets its settings: the font is set again.
  context.font = "14px system-ui, sans-serif";
  // In the theme's accent colour, the text black or white to read on it.
  const accent = cssColor("--wave");
  context.fillStyle = accent;
  context.fillRect(0, 0, image.width, image.height);
  context.fillStyle = textOn(accent);
  context.textBaseline = "middle";
  context.fillText(label, 10, image.height / 2);
  return image.toDataURL("image/png");
}

// "Add a folder", in the Folders window: the folder is chosen in the
// system's own window; scanning a big folder takes a while, during which the
// button stays disabled.
const addFolderButton = document.getElementById("add-folder");
// What is told in the Folders window too: its veil dims the rest of the page.
const foldersStatus = document.getElementById("folders-status");

function scanStatus(text) {
  status.textContent = text;
  foldersStatus.textContent = text;
}

// The folder being scanned, or `null`: progress events arriving after the
// end of the scan are ignored. Without a value, the bar shows an activity
// (the files are being counted); then it fills up.
let scanning = null;
const scanBar = document.getElementById("scan-bar");
// Above the list, which stays usable. Only the folder's name is announced,
// not each step of the count.
const scanName = document.getElementById("scan-name");
const scanCount = document.getElementById("scan-count");
const scanPercent = document.getElementById("scan-percent");

// Rounded down: 100 % only once all is done.
const percent = (done, total) => (total > 0 ? `${Math.floor((done / total) * 100)} %` : "");

function showScan(folder) {
  const name = folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;
  scanName.textContent = `Scanning ${name}…`;
  scanName.title = folder;
  scanCount.textContent = "";
  scanPercent.textContent = "";
  scanBar.removeAttribute("value");
  scanBar.hidden = false;
  foldersStatus.textContent = `Scanning ${folder}…`;
}

function hideScan() {
  scanName.textContent = "";
  scanName.title = "";
  scanCount.textContent = "";
  scanPercent.textContent = "";
  scanBar.hidden = true;
}

window.__TAURI__.event.listen("scan-progress", (event) => {
  if (scanning === null) return;
  const { done, total } = event.payload;
  scanBar.max = total;
  scanBar.value = done;
  scanCount.textContent = `${done} / ${total}`;
  scanPercent.textContent = percent(done, total);
  foldersStatus.textContent = `Scanning ${scanning}… ${done} / ${total}`;
});

async function addFolder() {
  const folder = await window.__TAURI__.dialog.open({
    directory: true,
    title: "Add a folder of samples",
  });
  if (folder === null) return;
  await scanFolder(folder);
  // The folder added, in the list of the window the button is in.
  if (foldersDialog.open) await showFolders();
}

async function scanFolder(folder) {
  addFolderButton.disabled = true;
  scanning = folder;
  showScan(folder);
  try {
    const added = await invoke("add_folder", { folder });
    await search();
    scanStatus(`${added.samples} sample(s) saved, ${added.unreadable} unreadable.`);
    // The folder may be saved but not followed (too many folders for the
    // system, no permission).
    await showLibraryProblems();
  } catch (error) {
    foldersStatus.textContent = `Error: ${readable(error)}`;
    showError(error);
  } finally {
    scanning = null;
    hideScan();
    addFolderButton.disabled = false;
  }
}

addFolderButton.addEventListener("click", addFolder);

// The background pass measuring the samples (waveform, loudness, tempo,
// timbre), above the list while it runs.
const measuring = document.getElementById("measuring");
const measureBar = document.getElementById("measure-bar");
const measureCount = document.getElementById("measure-count");
const measurePercent = document.getElementById("measure-percent");
const measureNews = document.getElementById("measure-news");

// The pass's last news: also told over the waveform of a sample being
// decoded (`renderWaveProgress`).
let measureProgress = { done: 0, total: 0 };

window.__TAURI__.event.listen("measure-progress", (event) => {
  const { done, total } = event.payload;
  measureProgress = { done, total };
  // Screen readers hear it begin and end, not every step.
  const ended = done >= total;
  if (measuring.hidden !== ended) {
    measureNews.textContent = ended ? "Your samples are analysed" : `Analysing ${samplesCount(total)}`;
  }
  measuring.hidden = ended;
  measureBar.max = total;
  measureBar.value = done;
  measureCount.textContent = `${done} / ${total}`;
  measurePercent.textContent = percent(done, total);
  renderWaveProgress();
});

// Folders dropped on the window (not on a collection) are added like those
// chosen with "Add a folder". Whether a path is a folder only Rust can tell: it
// is asked when the drag comes in, to outline the list, and again at the
// drop. Files dropped there, rows of the list among them, are left alone.
let foldersDragged = false;

async function draggingFolders(paths) {
  foldersDragged = false;
  try {
    foldersDragged = (await invoke("folders_among", { paths })).length > 0;
  } catch {
    // No outline: the drop still asks.
  }
}

function showFolderDrop(on) {
  listBox.classList.toggle("folder-drop", on && foldersDragged);
}

async function addDroppedFolders(paths) {
  let folders;
  try {
    folders = await invoke("folders_among", { paths });
  } catch (error) {
    showError(error);
    return;
  }
  if (folders.length === 0) return;
  if (scanning !== null) {
    showError(`${scanning} is still being scanned: drop the folder again once it is done.`);
    return;
  }
  for (const folder of folders) await scanFolder(folder);
}

// The folders where sample apps and DAWs keep their sounds (Splice, Ableton
// Live, FL Studio, Logic Pro, Native Instruments, Akai MPC…), found on this computer
// and not followed yet, offered in a window, each with its box. At launch,
// those left unticked once (or the window closed) are not offered again;
// Folders… › Detect sample folders offers them all again.
const foundDialog = document.getElementById("found-folders");
const foundList = document.getElementById("found-list");

// Returns the number of folders offered.
async function offerSampleFolders(again = false) {
  let found;
  try {
    found = await invoke("sample_folders");
  } catch (error) {
    showError(error);
    return 0;
  }
  const declined = storedJson("declinedFolders", []);
  if (!again) found = found.filter((folder) => !declined.includes(folder.path));
  if (found.length === 0) return 0;
  foundList.replaceChildren(
    ...found.map((folder) => {
      const item = document.createElement("li");
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = true;
      box.value = folder.path;
      const source = document.createElement("strong");
      source.textContent = folder.source;
      const path = document.createElement("span");
      path.className = "path";
      path.textContent = folder.path;
      label.append(box, source, path);
      item.append(label);
      return item;
    }),
  );
  foundDialog.returnValue = "";
  openDialog(foundDialog);
  const answer = await new Promise((resolve) =>
    foundDialog.addEventListener("close", () => resolve(foundDialog.returnValue), { once: true }),
  );
  const boxes = [...foundList.querySelectorAll("input")];
  const chosen = answer === "add" ? boxes.filter((box) => box.checked).map((box) => box.value) : [];
  const refused = boxes.map((box) => box.value).filter((path) => !chosen.includes(path));
  store("declinedFolders", JSON.stringify([...new Set([...declined.filter((path) => !chosen.includes(path)), ...refused])]));
  for (const folder of chosen) await scanFolder(folder);
  return found.length;
}

document.getElementById("found-add").addEventListener("click", (event) => {
  // Nothing ticked: as "Not now".
  if (!foundList.querySelector("input:checked")) {
    event.preventDefault();
    foundDialog.close("cancel");
  }
});

closeOnPressOutside(foundDialog);

document.getElementById("detect-folders").addEventListener("click", async () => {
  foldersStatus.textContent = "";
  const offered = await offerSampleFolders(true);
  if (offered === 0) foldersStatus.textContent = "No other sample folder found.";
  else if (foldersDialog.open) await showFolders();
});

// The scanned folders, each with the number of samples it holds and a button
// to remove it from the library.
const foldersDialog = document.getElementById("folders");
const folderList = document.getElementById("folder-list");

async function showFolders() {
  let folders;
  try {
    folders = await invoke("folders");
  } catch (error) {
    showError(error);
    return;
  }
  const items = folders.map((folder) => {
    const item = document.createElement("li");
    item.classList.toggle("off", !folder.enabled);
    // Its box: off, the folder stays here and is still followed, its
    // samples left out of the list until it is ticked again.
    const enabled = document.createElement("input");
    enabled.type = "checkbox";
    enabled.checked = folder.enabled;
    enabled.title = folder.enabled
      ? "Untick to leave this folder's samples out of the list. Nothing is removed"
      : "Tick to show this folder's samples again";
    enabled.setAttribute("aria-label", `Show the samples of ${folder.path}`);
    enabled.addEventListener("change", () => setFolderEnabled(folder, enabled.checked));
    const path = document.createElement("span");
    path.className = "path";
    path.textContent = folder.path;
    if (!folder.found) {
      const missing = document.createElement("span");
      missing.className = "missing";
      missing.textContent = " (not found)";
      path.append(missing);
    }
    const count = document.createElement("span");
    count.className = "count";
    count.textContent = `${folder.samples} sample(s)`;
    const remove = document.createElement("button");
    remove.textContent = "Remove";
    remove.addEventListener("click", () => removeFolder(folder));
    item.append(enabled, path, count);
    if (!folder.found) {
      const locate = document.createElement("button");
      locate.className = "locate";
      locate.textContent = "Locate…";
      locate.title = "Renamed or moved? Choose where it is now: its samples keep their collections";
      locate.setAttribute("aria-label", `Locate… ${folder.path}`);
      locate.addEventListener("click", () => locateFolder(folder, locate));
      item.append(locate);
    }
    item.append(remove);
    return item;
  });
  if (items.length === 0) {
    const empty = document.createElement("li");
    empty.textContent = "No folder yet: add one below, or drop it on the window.";
    items.push(empty);
  }
  folderList.replaceChildren(...items);
  if (!foldersDialog.open) {
    foldersStatus.textContent = "";
    openDialog(foldersDialog);
  }
  if (folders.some((folder) => !folder.found)) await showRenamed(folders, items);
}

// Once the window is open, since the disk is looked through: beside
// "Locate…", the folder a missing one seems to have become.
async function showRenamed(folders, items) {
  let renamed;
  try {
    renamed = await invoke("renamed_folders");
  } catch {
    // Only a guess: Locate… is there without it.
    return;
  }
  for (const { folder: path, to } of renamed) {
    const index = folders.findIndex((folder) => folder.path === path);
    if (index < 0) continue;
    const { name } = splitPath(to);
    items[index].querySelector(".missing").textContent = ` (not found, renamed to ${name}?)`;
    const use = document.createElement("button");
    use.textContent = `Use ${name}`;
    use.title = `${to} holds its samples: they keep their collections`;
    use.addEventListener("click", () => followFolder(folders[index], to, use));
    items[index].querySelector(".locate").before(use);
  }
}

// At launch, a folder that seems renamed is asked about, once for each new
// name: refused, it is still offered in the Folders window. Never followed
// without asking: beside an unplugged disk, it may be its backup.
async function offerRenamedFolders() {
  let renamed;
  try {
    renamed = await invoke("renamed_folders");
  } catch (error) {
    showError(error);
    return;
  }
  const declined = storedJson("declinedRenames", []);
  for (const { folder, to } of renamed) {
    const rename = `${folder}\n${to}`;
    if (declined.includes(rename)) continue;
    const same = await window.__TAURI__.dialog.ask(
      `${folder} is not found, but ${to} holds its samples.\n\n` +
        "Was it renamed? Its samples then keep their collections, favorites and what you set by hand.",
      { title: "Folder renamed?", kind: "info" },
    );
    if (same) await followFolder({ path: folder }, to);
    else declined.push(rename);
  }
  store("declinedRenames", JSON.stringify(declined));
}

async function setFolderEnabled(folder, enabled) {
  try {
    await invoke("set_folder_enabled", { folder: folder.path, enabled });
    await refresh();
    await loadCollections();
    await showFolders();
    foldersStatus.textContent = enabled
      ? `${folder.path}: its ${folder.samples} sample(s) are shown again.`
      : `${folder.path}: its ${folder.samples} sample(s) are left out of the list.`;
  } catch (error) {
    showError(error);
    await showFolders();
  }
}

// A folder renamed or moved: its samples follow it to where it now is, with
// their collections. Rust refuses a folder that does not hold them.
async function locateFolder(folder, button) {
  const to = await window.__TAURI__.dialog.open({
    directory: true,
    title: `Where is ${folder.path} now?`,
    defaultPath: folder.path,
  });
  if (to !== null) await followFolder(folder, to, button);
}

// `button`: the one pressed in the Folders window, none at launch.
async function followFolder(folder, to, button = null) {
  if (button) button.disabled = true;
  scanStatus(`Looking for its samples in ${to}…`);
  try {
    const located = await invoke("locate_folder", { folder: folder.path, to });
    await refresh();
    if (foldersDialog.open) {
      await showFolders();
      // The button is gone with its line: the focus stays in the window.
      addFolderButton.focus();
    }
    const missing = located.missing > 0 ? `, ${located.missing} no longer there` : "";
    scanStatus(`${located.folder}: ${located.found} sample(s) found again${missing}.`);
    await showLibraryProblems();
  } catch (error) {
    foldersStatus.textContent = `Error: ${error}`;
    if (button) {
      button.disabled = false;
      button.focus();
    }
    showError(error);
  }
}

async function removeFolder(folder) {
  const confirmed = await confirmAction(
    `Remove ${folder.path} from the library?\n\n` +
      `Its ${folder.samples} sample(s) leave the list. They stay in their collections, ` +
      "and come back if the folder is added again. The audio files are not touched." +
      (folder.found ? "" : "\n\nRenamed or moved? Use Locate… instead: added under another name, its samples would be out of their collections."),
    "Remove folder",
  );
  if (!confirmed) return;
  try {
    const hidden = await invoke("remove_folder", { folder: folder.path });
    await refresh();
    await showFolders();
    status.textContent = `Folder removed, ${hidden} sample(s) hidden.`;
    await showLibraryProblems();
  } catch (error) {
    showError(error);
  }
}

document.getElementById("show-folders").addEventListener("click", showFolders);

// The folders changed on disk (samples added, renamed or deleted): the same
// search again, keeping the selected sample and the sound playing.
// `stopIfGone: false` when the selected sample only left the open collection:
// it is still in the library, its sound keeps playing.
async function refresh({ stopIfGone = true } = {}) {
  // Drawing the rows again would close a cell being edited: the refresh
  // waits for the edit to end. Of the refreshes waiting, a sample that only
  // left a collection keeps its sound.
  if (editing()) {
    refreshWaiting = { stopIfGone: stopIfGone && (refreshWaiting?.stopIfGone ?? true) };
    return;
  }
  refreshWaiting = null;
  const statusText = status.textContent;
  let selectedPath;
  try {
    const found = await fetchSamples();
    if (found === null) return;
    // Read once the answer is there: a row clicked meanwhile is the one kept.
    selectedPath = samples[selected]?.path;
    samples = found;
    forgetUnmeasuredMiniWaves();
    sortSamples();
  } catch (error) {
    showError(error);
    return;
  }
  // The selected samples still in the list stay selected.
  const present = new Set(samples.map((sample) => sample.path));
  selectedPaths = new Set([...selectedPaths].filter((path) => present.has(path)));
  selected = samples.findIndex((sample) => sample.path === selectedPath);
  anchor = selected;
  render();
  // While a sound plays, the status line keeps showing it.
  if (playingPath !== null) status.textContent = statusText;
  if (selected < 0) {
    // The selected sample left the library (folder removed, file deleted or
    // renamed): its sound stops with it. A sound that is merely outside the
    // current search is not selected, and keeps playing.
    if (stopIfGone && selectedPath !== undefined && selectedPath === playingPath) stop();
    peaks = [];
    drawWaveform();
  }
  renderCollectionBar();
  // Changes on disk, a folder removed, files trashed, `samplz add` run in a
  // terminal: the counts and the collections change.
  countsAsked = Promise.all([loadCollections(), loadLibraryCounts({ andFacets: false })]);
}

// Settled once the counts of the last refresh are there.
let countsAsked = Promise.resolve();

// A change on disk, or the background pass telling its progress (every 5 s
// while it measures), draws the rows again: a tempo or key being edited in
// its cell, or a type being chosen, would be lost. The refresh then waits
// for the edit to end, with its options (see `refresh`).
let refreshWaiting = null;

function editing() {
  return tbody.querySelector("input") !== null || picker !== null;
}

function refreshIfWaiting() {
  if (refreshWaiting && !editing()) refresh(refreshWaiting);
}

// The library changed on disk, or more of it was measured. One refresh at a
// time: a DAW downloading its sounds into a scanned folder tells a change
// every second, a refresh of a large library takes longer, and they piled up
// until they took every core. The changes told meanwhile get one refresh
// together, after a rest of three times what the last one took.
let followingLibrary = false;
let changedMeanwhile = false;

async function followLibrary() {
  if (followingLibrary) {
    changedMeanwhile = true;
    return;
  }
  followingLibrary = true;
  try {
    do {
      changedMeanwhile = false;
      const started = performance.now();
      await refresh();
      await Promise.all([facetsAsked, countsAsked]);
      const took = performance.now() - started;
      // A small library is refreshed at once.
      if (took > 100) await new Promise((resolve) => setTimeout(resolve, Math.min(3 * took, 10_000)));
    } while (changedMeanwhile);
  } finally {
    followingLibrary = false;
  }
}

window.__TAURI__.event.listen("library-changed", followLibrary);

// Following the folders goes on when one of them fails (cannot be watched,
// a change not applied): the problems are kept on the Rust side and shown
// here. Asked at startup too, for those met before the page was listening.
async function showLibraryProblems() {
  let problems = [];
  try {
    problems = await invoke("library_problems");
  } catch (error) {
    showError(error);
    return;
  }
  if (problems.length > 0) showError(problems.join("\n"));
}

window.__TAURI__.event.listen("library-problem", showLibraryProblems);
showLibraryProblems();

// Favorites open (left column, Library): the list shows only the favorites.
let favoritesOnly = false;
