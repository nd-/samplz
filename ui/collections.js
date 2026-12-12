// Favorites, collections, the Tags box, and the left column's layout and
// drops.

// With the filter on, a sample no longer a favorite stays in the list until
// the next search: the list does not jump, and its sound keeps playing.
async function toggleFavorite(index) {
  const sample = samples[index];
  if (sample) await setFavorite([sample], !sample.favorite);
}

// Ctrl+D on a selection: all become favorites, unless they all are already.
async function toggleSelectedFavorites() {
  const chosen = selectedSamples();
  if (chosen.length === 0) return;
  await setFavorite(chosen, !chosen.every((sample) => sample.favorite));
}

async function setFavorite(chosen, favorite) {
  try {
    await invoke("set_favorite", { paths: chosen.map((sample) => sample.path), favorite });
  } catch (error) {
    showError(error);
    return;
  }
  // The Favorites count of the left column.
  loadTagList();
  const indexes = new Map(samples.map((sample, index) => [sample, index]));
  for (const sample of chosen) {
    sample.favorite = favorite;
    const star = rowElement(indexes.get(sample) ?? -1)?.querySelector(".star");
    if (star) {
      star.textContent = favorite ? "★" : "☆";
      star.classList.toggle("off", !favorite);
    }
  }
}

// Collections: samples gathered by hand. `currentCollection` is the one
// open in the list, `null` for the whole library.
const collectionList = document.getElementById("collection-list");
const collectionForm = document.getElementById("new-collection");
const collectionName = document.getElementById("collection-name");
let collections = [];
let currentCollection = null;
// The folder open in the list (see tree.js), by its path; `null`: none.
let currentFolder = null;

async function loadCollections() {
  try {
    collections = await invoke("collections");
  } catch (error) {
    showError(error);
    return;
  }
  // The open collection may have been deleted meanwhile.
  if (currentCollection !== null && !collections.some((c) => c.id === currentCollection)) {
    openView("all");
  }
  renderCollections();
  // Names and colours of the Collections column, and the inspector's boxes.
  drawRows();
  renderInfo();
}

// The Tags box, under the collections: every tag with its number of
// samples. A click puts `#tag` in the search box, or takes it out, so that
// tags can be combined; those in the search are marked.
const tagList = document.getElementById("tag-list");
let tagCounts = [];

async function loadTagList() {
  try {
    [tagCounts, libraryCounts] = await Promise.all([invoke("tags"), invoke("library_counts")]);
  } catch (error) {
    showError(error);
    return;
  }
  renderTagList();
  renderLibrary();
  renderTypes();
  renderFormats();
  loadFolderTree();
  refreshFacets();
}

// The Library section: the whole library, its favorites, the samples
// without a tag. One of them, or a collection, is open in the list.
const libraryList = document.getElementById("library-list");
let libraryCounts = { all: 0, favorites: 0, untagged: 0, duplicates: 0, families: [], extensions: [] };
// What the left column counts, from `facets`: each view, collection,
// folder, family, extension and tag, and how many of the samples listed
// now are in it, every filter in use applied (with `ext:mp3`, WAV counts
// none). `null` until the first search answers: the whole library's counts
// meanwhile. The items stay those of the whole library, in their order,
// those the list would leave empty greyed with NO_COUNT, so that nothing
// moves under the pointer.
let facets = null;

function countsNow(key, whole) {
  return new Map(facets === null ? whole : facets[key]);
}

// "all", "favorites", "untagged" or "duplicates"; "all" while a collection
// is open.
let libraryView = "all";

function renderLibrary() {
  const counts = facets === null ? libraryCounts : facets.library;
  const views = [
    ["all", "All samples", counts.all],
    ["favorites", "Favorites", counts.favorites],
    ["untagged", "Untagged", counts.untagged],
    ["duplicates", "Duplicates", counts.duplicates],
  ];
  libraryList.replaceChildren(
    ...views.map(([view, label, count]) =>
      sideItem(label, count, currentCollection === null && currentFolder === null && libraryView === view, () =>
        openView(view),
      ),
    ),
  );
}

function openView(view) {
  libraryView = view;
  currentCollection = null;
  currentFolder = null;
  favoritesOnly = view === "favorites";
  renderLibrary();
  renderCollections();
  renderFolderTree();
  search();
}

// The Type section: the families of sound the library holds, each with its
// colour and count. A click searches for it (`type:` in the search box,
// one at a time), again takes it out; the "…" button opens every type and
// subtype.
const typeList = document.getElementById("type-list");
// A hue per family, in the order of `sound_types`, around the colour wheel.
const familyHues = {
  drums: 25,
  percussion: 55,
  "pitched-percussion": 85,
  guitar: 115,
  strings: 145,
  music: 170,
  bass: 200,
  keys: 230,
  synth: 260,
  "brass-woodwinds": 290,
  vocals: 320,
  fx: 350,
};

// A family's colour, deeper on a light background.
function familyColor(id) {
  const hue = familyHues[id] ?? 0;
  return `light-dark(oklch(0.6 0.13 ${hue}), oklch(0.75 0.11 ${hue}))`;
}

function renderTypes() {
  const searched = searchedType();
  const whole = new Map(libraryCounts.families);
  const now = countsNow("families", libraryCounts.families);
  const items = soundFamilies
    .filter((family) => whole.has(family.id))
    .map((family) => {
      const active = searched === family.id || searched.startsWith(`${family.id}/`);
      const item = sideItem(family.label, now.get(family.id) ?? 0, active, () =>
        searchType(active ? "" : family.id),
      );
      const dot = document.createElement("span");
      dot.className = "type-dot";
      dot.style.background = familyColor(family.id);
      item.querySelector(".name").before(dot);
      return item;
    });
  typeList.replaceChildren(...items);
}

// The Format section: the files' extensions the library holds (WAV, MP3,
// REX…), each with its count in the list as it is now, most first. A click searches for it
// (`ext:` in the search box, one at a time), again takes it out.
const formatList = document.getElementById("format-list");

function renderFormats() {
  const searched = searchedFormat();
  const now = countsNow("extensions", libraryCounts.extensions);
  const counted = libraryCounts.extensions.map(([extension]) => [extension, now.get(extension) ?? 0]);
  counted.sort((a, b) => b[1] - a[1] || collator.compare(a[0], b[0]));
  formatList.replaceChildren(
    ...counted.map(([extension, count]) => {
      const active = searched === extension;
      return sideItem(extension.toUpperCase(), count, active, () => searchFormat(active ? "" : extension));
    }),
  );
}

// The `ext:` word of the search box, lowercase and without its dot; "" when none.
function searchedFormat() {
  const word = searchWords().find((w) => w.toLowerCase().startsWith("ext:"));
  return word ? word.slice(4).toLowerCase().replace(/^\./, "") : "";
}

// `ext:value` in the search box, in place of any other; "" takes it out.
function searchFormat(value) {
  const kept = searchWords().filter((word) => !word.toLowerCase().startsWith("ext:"));
  if (value) kept.push(`ext:${value}`);
  setSearchWords(kept);
}

// The bar above the list (after the design): the Library's view, how many
// samples are listed, then what narrows them as chips, each taken out by its
// ×, all of them by Clear: the Library's view (Favorites, Untagged,
// Duplicates), the open collection or folder, and the search box's words. The words are shown as typed ("bpm:120", "#kick"):
// the chips then teach the search box's own writing.
const viewTitle = document.getElementById("view-title");
const viewCount = document.getElementById("view-count");
const filterChips = document.getElementById("filter-chips");

function searchWords() {
  return searchBox.value.split(/\s+/).filter((word) => word !== "");
}

function setSearchWords(words) {
  searchBox.value = words.join(" ");
  search();
}

function filterChip(label, title, remove, hex = null) {
  const chip = document.createElement("span");
  chip.className = "filter-chip";
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "×";
  button.title = title;
  button.setAttribute("aria-label", `${title}: ${label}`);
  button.addEventListener("click", remove);
  if (hex !== null) chip.append(dot(hex));
  chip.append(label, button);
  return chip;
}

function renderContextBar() {
  const views = { all: "All samples", favorites: "Favorites", untagged: "Untagged", duplicates: "Duplicates" };
  viewTitle.textContent = views[libraryView];
  viewCount.textContent = `${samples.length} ${samples.length === 1 ? "sample" : "samples"}`;
  const chips = [];
  if (libraryView !== "all") {
    const chip = filterChip(views[libraryView], "Show all samples", () => openView("all"));
    chip.classList.add("view");
    chips.push(chip);
  }
  const collection = collections.find((each) => each.id === currentCollection);
  if (collection) {
    const chip = filterChip(collection.name, "Close the collection", () => openCollection(null), colorHex(collection.color_id));
    chip.classList.add("collection");
    chips.push(chip);
  }
  if (currentFolder !== null) {
    const chip = filterChip(splitPath(currentFolder).name, "Close the folder", () => openFolder(null));
    chip.classList.add("folder");
    chip.title = currentFolder;
    chips.push(chip);
  }
  const words = searchWords();
  for (const [index, word] of words.entries()) {
    chips.push(filterChip(word, "Take out of the search", () => setSearchWords(words.toSpliced(index, 1))));
  }
  if (chips.length > 0) {
    const clear = document.createElement("button");
    clear.type = "button";
    clear.id = "clear-filters";
    clear.textContent = "Clear";
    clear.title = "Show all samples: close the view, the collection or the folder and empty the search box";
    clear.addEventListener("click", () => {
      searchBox.value = "";
      // Either searches again.
      if (libraryView !== "all" || currentCollection !== null || currentFolder !== null) openView("all");
      else search();
    });
    chips.push(clear);
  }
  filterChips.replaceChildren(...chips);
}

// `type:value` in the search box, in place of any other; "" takes it out.
function searchType(value) {
  const kept = searchBox.value
    .split(/\s+/)
    .filter((word) => word !== "" && !word.toLowerCase().startsWith("type:"));
  if (value) kept.push(`type:${value}`);
  searchBox.value = kept.join(" ");
  search();
}

// The `#tag` words of the search box, lowercase.
function searchedTags() {
  return searchBox.value
    .split(/\s+/)
    .filter((word) => word.startsWith("#") && word.length > 1)
    .map((word) => word.slice(1).toLowerCase());
}

// The Tags box's order: "name", or "count" (most used first, then by name).
// Remembered on this computer.
let tagSortOrder = stored("tagSort") === "count" ? "count" : "name";
const tagSortButtons = document.querySelectorAll("#tag-sort button");

for (const button of tagSortButtons) {
  button.addEventListener("click", () => {
    tagSortOrder = button.dataset.sort;
    store("tagSort", tagSortOrder);
    renderTagList();
  });
}

function renderTagList() {
  for (const button of tagSortButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.sort === tagSortOrder));
  }
  const searched = searchedTags();
  // Names in the list's natural order ("kick 2" before "kick 10").
  const byName = (a, b) => collator.compare(a[0], b[0]);
  const now = countsNow("tags", tagCounts);
  const sorted = tagCounts.map(([name]) => [name, now.get(name) ?? 0]).sort(
    tagSortOrder === "count" ? (a, b) => b[1] - a[1] || byName(a, b) : byName,
  );
  const items = sorted.map(([name, count]) => {
    const item = document.createElement("li");
    item.classList.toggle("active", searched.includes(name));
    item.classList.toggle("none", count === 0);
    item.title = `#${name}`;
    const hex = tagColor(name);
    if (hex) item.append(dot(hex));
    const label = document.createElement("span");
    label.className = "name";
    label.textContent = name;
    const number = document.createElement("span");
    number.className = "count";
    number.textContent = countText(count);
    item.append(label, number);
    asButton(item);
    item.addEventListener("click", () => toggleSearchedTag(name));
    item.addEventListener("contextmenu", (event) => openTagColorMenu(event, name));
    return item;
  });
  if (items.length === 0) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.setAttribute("role", "none");
    empty.textContent = "No tag yet";
    items.push(empty);
  }
  tagList.replaceChildren(...items);
}

function toggleSearchedTag(name) {
  const words = searchBox.value.split(/\s+/).filter((word) => word !== "");
  const kept = words.filter((word) => word.toLowerCase() !== `#${name}`);
  if (kept.length === words.length) kept.push(`#${name}`);
  searchBox.value = kept.join(" ");
  search();
}

// An item of the left column: its name (with a dot of `hex`, an empty one
// when `hex` is "" so that names stay aligned; none for `null`), its count.
// `id`: a collection's, kept on the item to find it under a drop.
function sideItem(label, count, active, open, id, hex = null) {
  const item = asButton(document.createElement("li"));
  if (active) item.classList.add("active");
  // Nothing in the list as it is now with it (Type, Format): greyed.
  if (count === 0) item.classList.add("none");
  // The view open in the list, told to screen readers.
  item.setAttribute("aria-pressed", String(active));
  if (id !== undefined) item.dataset.id = id;
  const name = document.createElement("span");
  name.className = "name";
  // The whole name, when the column is too narrow for it.
  name.title = label;
  if (hex !== null) name.append(dot(hex));
  name.append(label);
  item.addEventListener("click", (event) => {
    // A collection's × deletes it, nothing more.
    if (event.target.closest("button")) return;
    open();
  });
  item.append(name);
  if (count !== null) {
    const number = document.createElement("span");
    number.className = "count";
    number.textContent = countText(count);
    item.append(number);
  }
  return item;
}

function renderCollections() {
  const items = [];
  if (collections.length === 0) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.setAttribute("role", "none");
    empty.textContent = "None yet: + to create one";
    items.push(empty);
  }
  const now = facets === null ? null : new Map(facets.collections);
  for (const collection of collections) {
    const item = sideItem(
      collection.name,
      now === null ? collection.samples : (now.get(collection.id) ?? 0),
      collection.id === currentCollection,
      () => openCollection(collection.id),
      collection.id,
      colorHex(collection.color_id) ?? "",
    );
    item.title = "Right-click to rename it, give it a colour or export its samples; F2 to rename it";
    item.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      openColorMenu(
        event.clientX,
        event.clientY,
        collection.color_id,
        async (color) => {
          await invoke("set_collection_color", { collection: collection.id, color });
          await loadCollections();
        },
        [
          menuButton("Export to…", () => exportSamples(collection.name, { collection: collection.id })),
          collectionRenameButton(collection),
        ],
      );
    });
    // F2 renames, as for a file in a file manager: the menu opens on its
    // name's box. Stopped here, or the list would edit its row's tempo.
    item.addEventListener("keydown", (event) => {
      if (event.target !== item || event.key !== "F2") return;
      event.preventDefault();
      event.stopPropagation();
      const box = item.getBoundingClientRect();
      item.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: box.left + 16, clientY: box.bottom }),
      );
      contextMenu.querySelector(".rename-collection")?.click();
    });
    const remove = document.createElement("button");
    remove.textContent = "×";
    remove.title = `Delete the collection ${collection.name} (its samples stay in the library)`;
    remove.addEventListener("click", () => deleteCollection(collection));
    item.append(remove);
    items.push(item);
  }
  collectionList.replaceChildren(...items);
  // The open collection's chip follows its name and its colour.
  renderContextBar();
}

// "Rename…" in a collection's menu: the button turns into a box holding its
// name. Enter renames, Esc closes the menu; a name refused keeps the box.
function collectionRenameButton(collection) {
  const button = document.createElement("button");
  button.className = "rename-collection";
  button.textContent = "Rename…";
  button.addEventListener("click", () => {
    const input = document.createElement("input");
    input.spellcheck = false;
    input.value = collection.name;
    input.setAttribute("aria-label", `New name of the collection ${collection.name}`);
    input.addEventListener("keydown", async (event) => {
      // The keys typed here are for the name only (see the collection box).
      event.stopPropagation();
      if (event.key === "Escape") {
        closeContextMenu();
        collectionItem(collection.id)?.focus();
      }
      if (event.key !== "Enter" || input.value.trim() === "") return;
      try {
        await invoke("rename_collection", { collection: collection.id, name: input.value });
      } catch (error) {
        showError(error);
        input.select();
        return;
      }
      closeContextMenu();
      await loadCollections();
      collectionItem(collection.id)?.focus();
    });
    button.replaceWith(input);
    input.focus();
    input.select();
  });
  return button;
}

function collectionItem(id) {
  return collectionList.querySelector(`li[data-id="${id}"]`);
}

function openCollection(id) {
  if (id === null) {
    openView("all");
    return;
  }
  currentCollection = id;
  currentFolder = null;
  libraryView = "all";
  favoritesOnly = false;
  renderLibrary();
  renderCollections();
  renderFolderTree();
  search();
}

// Deleting a whole collection loses the gathering: it is confirmed (unless
// turned off in Settings), unlike taking a few samples out of it.
async function deleteCollection(collection) {
  const confirmed = await confirmAction(
    `Delete the collection ${collection.name}?\n\n` +
      `Its ${collection.samples} sample(s) stay in the library.`,
    "Delete collection",
  );
  if (!confirmed) return;
  try {
    await invoke("delete_collection", { collection: collection.id });
  } catch (error) {
    showError(error);
    return;
  }
  await loadCollections();
  await refresh({ stopIfGone: false });
}

// Returns the new collection's id, or `null` if it could not be created.
async function createCollection(name) {
  try {
    const id = await invoke("create_collection", { name });
    await loadCollections();
    return id;
  } catch (error) {
    showError(error);
    return null;
  }
}

// The section's "+": a box to name it. Enter creates the collection, Esc
// gives up, leaving the box creates it if a name was typed. The new
// collection is not opened: the list stays, its samples ready to be added.
document.getElementById("add-collection").addEventListener("click", () => {
  collectionForm.hidden = false;
  collectionName.focus();
});

// The name refused last: leaving the box with it gives up rather than
// asking again for the same refusal.
let refusedName = null;

async function submitCollection() {
  const name = collectionName.value.trim();
  if (name === "") {
    collectionForm.hidden = true;
    return;
  }
  const id = await createCollection(name);
  // Refused (a name already taken): the box stays, for another name.
  if (id === null) {
    refusedName = name;
    return;
  }
  refusedName = null;
  collectionName.value = "";
  collectionForm.hidden = true;
}

collectionForm.addEventListener("submit", (event) => {
  event.preventDefault();
  submitCollection();
});

collectionName.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  collectionName.value = "";
  collectionForm.hidden = true;
});

collectionName.addEventListener("blur", () => {
  const name = collectionName.value.trim();
  if (collectionForm.hidden) return;
  if (name !== "" && name !== refusedName) {
    submitCollection();
    return;
  }
  collectionName.value = "";
  collectionForm.hidden = true;
});

// The samples the collection commands act on: the selection.
function chosenPaths() {
  return selectedSamples().map((sample) => sample.path);
}

// What an action on a row acts on: the whole selection when the row is in
// it, otherwise that row alone.
function samplesFor(sample) {
  return selectedPaths.has(sample.path) ? selectedSamples() : [sample];
}

function pathsFor(sample) {
  return samplesFor(sample).map((chosen) => chosen.path);
}

// `paths`: by default the selection; the dropped files for a drop.
async function addToCollection(collection, paths = chosenPaths()) {
  if (paths.length === 0) return;
  let result;
  try {
    result = await invoke("add_to_collection", { collection: collection.id, paths });
  } catch (error) {
    showError(error);
    return;
  }
  // The Collections column changes, and dropped into the open collection,
  // the new samples show in the list.
  await loadCollections();
  await refresh({ stopIfGone: false });
  if (result.added > 0) {
    flash([...rowsOf(paths), collectionList.querySelector(`li[data-id="${collection.id}"]`)]);
  }
  const unknown = result.unknown > 0 ? ` (${result.unknown} not in the library, left out)` : "";
  status.textContent = `${result.added} sample(s) added to ${collection.name}${unknown}.`;
  showToast(`Added ${samplesCount(result.added)} to ${collection.name}${unknown}`);
}

function samplesCount(count) {
  return `${count} ${count === 1 ? "sample" : "samples"}`;
}

// Only the links go: the samples stay in the library. No confirmation, as
// nothing is lost that cannot be added back.
// `paths`: the samples to take out, by default the selected one.
// `collection`: by default the open one.
async function removeFromCollection(paths = chosenPaths(), collection = currentCollection) {
  if (collection === null || paths.length === 0) return;
  try {
    const removed = await invoke("remove_from_collection", { collection, paths });
    // The Collections column changes; from the open collection, the removed
    // sample leaves the list, but its sound keeps playing.
    await loadCollections();
    await refresh({ stopIfGone: false });
    status.textContent = `${removed} sample(s) removed from the collection.`;
    const name = collections.find((each) => each.id === collection)?.name;
    showToast(`Removed ${samplesCount(removed)} from ${name ?? "the collection"}`);
  } catch (error) {
    showError(error);
  }
}

// The collections column can be folded into a thin strip (button or Ctrl+B,
// Cmd+B on Mac); remembered between sessions, on this computer only.
const collectionsColumn = document.getElementById("collections");
const collectionsToggle = document.getElementById("toggle-collections");

function setCollectionsFolded(folded) {
  collectionsColumn.classList.toggle("collapsed", folded);
  collectionsToggle.textContent = folded ? "›" : "‹";
  collectionsToggle.title = shortcut(
    folded ? "Show the left column (Ctrl+B)" : "Hide the left column (Ctrl+B)",
  );
  // The waveform and the list take the width freed or taken.
  drawWaveform();
  applyColumnWidths();
  store("collectionsFolded", folded);
}

// The collections column's width, changed by dragging its right edge, so
// that long names can be read; a double-click brings the default back.
// Remembered between sessions, on this computer only.
const collectionsResizer = document.getElementById("collections-resizer");

function setCollectionsWidth(width) {
  // On the whole page: the app's name in the header is as wide.
  const root = document.documentElement;
  if (width === null) root.style.removeProperty("--collections-width");
  else {
    const widest = Math.max(160, window.innerWidth / 2);
    width = Math.round(Math.min(Math.max(width, 120), widest));
    root.style.setProperty("--collections-width", `${width}px`);
  }
  // The waveform and the list take the width freed or taken.
  drawWaveform();
  applyColumnWidths();
}

function saveCollectionsWidth(width) {
  store("collectionsWidth", width);
}


dragHandle(collectionsResizer, () => {
  const startWidth = collectionsColumn.getBoundingClientRect().width;
  return {
    move: (dx) => setCollectionsWidth(startWidth + dx),
    end: () => saveCollectionsWidth(collectionsColumn.getBoundingClientRect().width),
  };
});
collectionsResizer.addEventListener("dblclick", () => {
  setCollectionsWidth(null);
  saveCollectionsWidth(null);
});

const savedWidth = stored("collectionsWidth");
if (savedWidth !== null) setCollectionsWidth(Number(savedWidth));

function toggleCollections() {
  setCollectionsFolded(!collectionsColumn.classList.contains("collapsed"));
}

collectionsToggle.addEventListener("click", toggleCollections);

if (stored("collectionsFolded") === "true") setCollectionsFolded(true);

// Rows dragged out of the list, or files from a file manager, dropped on a
// collection of the left column are added to it. The drag goes through the
// system (see `startDrag`): the page only learns of it through Tauri's
// drag-and-drop events, which give the cursor's position in physical pixels.
let dropTarget = null;

function collectionUnder(position) {
  const scale = window.devicePixelRatio;
  const element = document.elementFromPoint(position.x / scale, position.y / scale);
  return element?.closest("#collection-list li[data-id]") ?? null;
}

function setDropTarget(item) {
  dropTarget?.classList.remove("drop-target");
  dropTarget = item;
  dropTarget?.classList.add("drop-target");
}

// Elsewhere on the window, folders from a file manager are added to the
// library, the list outlined while they are over it (`library.js`).
window.__TAURI__.webview.getCurrentWebview().onDragDropEvent((event) => {
  const { type } = event.payload;
  if (type === "enter") draggingFolders(event.payload.paths);
  if (type === "leave") {
    setDropTarget(null);
    showFolderDrop(false);
    return;
  }
  const item = collectionUnder(event.payload.position);
  if (type !== "drop") {
    setDropTarget(item);
    showFolderDrop(item === null);
    return;
  }
  setDropTarget(null);
  showFolderDrop(false);
  const collection = collections.find((c) => String(c.id) === item?.dataset.id);
  if (collection) addToCollection(collection, event.payload.paths);
  else if (item === null) addDroppedFolders(event.payload.paths);
});
