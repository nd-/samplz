// Favorites, collections, and the left column's layout and drops.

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
  loadLibraryCounts();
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

// Collections: samples gathered by hand, one inside another as folders.
// `currentCollection` is the one open in the list (with those inside it),
// `null` for the whole library.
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
  // Names and colours of the Collections column, and the inspector's chips.
  drawRows();
  renderCollectionBar();
}

// The tree of the collections, from `collections` (each one's
// `parent_id`). Siblings by name, in the list's natural order.
function childrenOf(parentId) {
  return collections
    .filter((collection) => (collection.parent_id ?? null) === parentId)
    .sort((a, b) => collator.compare(a.name, b.name));
}

// Every collection, each followed by those inside it: the left column's order.
function collectionsInOrder() {
  const ordered = [];
  const walk = (parentId) => {
    for (const collection of childrenOf(parentId)) {
      ordered.push(collection);
      walk(collection.id);
    }
  };
  walk(null);
  return ordered;
}

// The names from the top down to the collection `id`.
function collectionPath(id) {
  const names = [];
  const seen = new Set();
  let collection = collections.find((c) => c.id === id);
  while (collection && !seen.has(collection.id)) {
    seen.add(collection.id);
    names.unshift(collection.name);
    collection = collections.find((c) => c.id === collection.parent_id);
  }
  return names;
}

// "track-12 › drops": a collection as the inspector and the menus show it.
function collectionLabel(id) {
  return collectionPath(id).join(" › ");
}

// How the search box names a collection after `#`: its name when no other
// has it, else as much of its path as tells it apart ("track-12/drops").
function searchName(id) {
  const path = collectionPath(id);
  const paths = collections.map((c) => collectionPath(c.id).join("/"));
  for (let size = 1; size <= path.length; size += 1) {
    const end = path.slice(-size).join("/");
    if (paths.filter((other) => other === end || other.endsWith(`/${end}`)).length === 1) return end;
  }
  return path.join("/");
}

// The collection `id` and every one inside it, at any depth.
function collectionAndInside(id) {
  const found = [id];
  for (let at = 0; at < found.length; at += 1) {
    for (const child of childrenOf(found[at])) found.push(child.id);
  }
  return found;
}

// The left column's counts: the views of the Library, the types and the
// formats, the folders, then what follows the list (`refreshFacets`), unless
// a search has just asked for it.
async function loadLibraryCounts({ andFacets = true } = {}) {
  try {
    libraryCounts = await invoke("library_counts");
  } catch (error) {
    showError(error);
    return;
  }
  renderLibrary();
  renderTypes();
  renderFormats();
  if (andFacets) refreshFacets();
  await loadFolderTree();
}

// The Library section: the whole library, its favorites, the samples in no
// collection. One of them, or a collection, is open in the list.
const libraryList = document.getElementById("library-list");
let libraryCounts = { all: 0, favorites: 0, unsorted: 0, duplicates: 0, families: [], extensions: [] };
// What the left column counts, from `facets`: each view, collection,
// folder, family and extension, and how many of the samples listed
// now are in it, every filter in use applied (with `ext:mp3`, WAV counts
// none). `null` until the first search answers: the whole library's counts
// meanwhile. The items stay those of the whole library, in their order,
// those the list would leave empty greyed with NO_COUNT, so that nothing
// moves under the pointer.
let facets = null;

function countsNow(key, whole) {
  return new Map(facets === null ? whole : facets[key]);
}

// "all", "favorites", "unsorted" or "duplicates"; "all" while a collection
// is open.
let libraryView = "all";

function renderLibrary() {
  const counts = facets === null ? libraryCounts : facets.library;
  const views = [
    ["all", "All samples", counts.all],
    ["favorites", "Favorites", counts.favorites],
    ["unsorted", "Unsorted", counts.unsorted],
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
// ×, all of them by Clear: the Library's view (Favorites, Unsorted,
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
  const views = { all: "All samples", favorites: "Favorites", unsorted: "Unsorted", duplicates: "Duplicates" };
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
    const chip = filterChip(collectionLabel(collection.id), "Close the collection", () => openCollection(null), colorHex(collection.color_id));
    chip.classList.add("collection");
    chips.push(chip);
  }
  if (currentFolder !== null) {
    const chip = filterChip(folderName(currentFolder), "Close the folder", () => openFolder(null));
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

// The `#name` words of the search box, lowercase and without their `#`.
function searchedCollections() {
  return searchWords()
    .filter((word) => word.startsWith("#") && word.length > 1)
    .map((word) => word.slice(1).toLowerCase());
}

// `#name` in the search box, or out of it: collections combine there, the
// samples in all of them listed.
function toggleSearchedCollection(id) {
  const name = `#${searchName(id)}`;
  const words = searchWords();
  const kept = words.filter((word) => word.toLowerCase() !== name);
  if (kept.length === words.length) kept.push(name);
  setSearchWords(kept);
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
    if (event.target.closest("button, .remove")) return;
    open();
  });
  item.append(name);
  if (count !== null) {
    const number = document.createElement("span");
    number.className = "count";
    number.textContent = countText(count);
    item.append(number);
    if (count === 0) item.append(forReaders(" no samples"));
  }
  return item;
}

// The collections folded, their own inside them hidden, by `id`.
// Remembered on this computer.
const foldedCollections = new Set(storedJson("foldedCollections", []));

function setCollectionFolded(id, folded) {
  if (folded) foldedCollections.add(id);
  else foldedCollections.delete(id);
  store("foldedCollections", JSON.stringify([...foldedCollections]));
  renderCollections();
  collectionItem(id)?.focus();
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
  const searched = searchedCollections();
  const draw = (parentId, depth) => {
    for (const collection of childrenOf(parentId)) {
      items.push(collectionItemFor(collection, depth, now, searched));
      if (!foldedCollections.has(collection.id)) draw(collection.id, depth + 1);
    }
  };
  draw(null, 0);
  // Drawn again under the keyboard (a refresh after a move): the focus
  // stays on the same collection rather than falling to the page.
  const focused = collectionList.contains(document.activeElement)
    ? document.activeElement.closest("li[data-id]")?.dataset.id
    : undefined;
  collectionList.replaceChildren(...items);
  if (focused !== undefined) collectionItem(focused)?.focus();
  // The open collection's chip follows its name and its colour.
  renderContextBar();
}

function collectionItemFor(collection, depth, now, searched) {
  const item = sideItem(
    collection.name,
    now === null ? collection.samples : (now.get(collection.id) ?? 0),
    collection.id === currentCollection,
    () => openCollection(collection.id),
    collection.id,
    colorHex(collection.color_id) ?? "",
  );
  item.style.setProperty("--depth", depth);
  // Its `#name` in the search box: marked, as a type or a format searched.
  if (searched.includes(searchName(collection.id))) item.classList.add("searched");
  const path = collectionLabel(collection.id);
  item.title =
    `${path}\nRight-click to rename it, move it, make one inside it, give it a colour or export its samples; ` +
    "F2 to rename it; drag it onto another to put it inside";
  const inside = childrenOf(collection.id).length > 0;
  // Not a button: a control inside the item, itself a button, would be
  // nested (WCAG 4.1.2). The item says it (`aria-expanded`) and ← → fold
  // it, as the folders' tree does.
  const fold = document.createElement("span");
  fold.className = "fold";
  fold.setAttribute("aria-hidden", "true");
  if (inside) {
    const folded = foldedCollections.has(collection.id);
    fold.replaceChildren(chevron());
    fold.title = `${folded ? "Unfold" : "Fold"} ${collection.name}`;
    item.setAttribute("aria-expanded", String(!folded));
    fold.addEventListener("click", (event) => {
      // Not the item's click, which opens the collection.
      event.stopPropagation();
      setCollectionFolded(collection.id, !folded);
    });
  } else {
    // Keeps the names aligned; nothing to press.
    fold.classList.add("leaf");
  }
  item.prepend(fold);
  item.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    openCollectionMenu(collection, event.clientX, event.clientY);
  });
  item.addEventListener("keydown", (event) => {
    if (event.target !== item) return;
    // F2 renames, as for a file in a file manager: the menu opens on its
    // name's box. Stopped here, or the list would edit its row's tempo.
    if (event.key === "F2") {
      event.preventDefault();
      event.stopPropagation();
      const box = item.getBoundingClientRect();
      openCollectionMenu(collection, box.left + 16, box.bottom);
      contextMenu.querySelector(".rename-collection")?.click();
    }
    // ← folds, → unfolds, as in the folders' tree.
    if (inside && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      event.stopPropagation();
      setCollectionFolded(collection.id, event.key === "ArrowLeft");
    }
  });
  dragToNest(item, collection);
  // For the pointer only: a button inside the line, itself pressed as a
  // button, is a control in a control (axe's nested-interactive). The keys
  // delete through the menu's "Delete…".
  const remove = document.createElement("span");
  remove.className = "remove";
  remove.textContent = "×";
  remove.setAttribute("aria-hidden", "true");
  remove.title = `Delete the collection ${collection.name} (its samples stay in the library)`;
  remove.addEventListener("click", () => deleteCollection(collection));
  item.append(remove);
  return item;
}

// One level only under a collection at the top (see `db::Tree::can_hold`):
// `place` holds `collection` if it is at the top and `collection` holds none.
function canGoInside(collection, place) {
  return (
    place.id !== collection.id &&
    (place.parent_id ?? null) === null &&
    childrenOf(collection.id).length === 0
  );
}

// A collection's right-click menu (Shift+F10 too).
function openCollectionMenu(collection, x, y) {
  const atTop = (collection.parent_id ?? null) === null;
  const holdsSome = childrenOf(collection.id).length > 0;
  const searched = searchedCollections().includes(searchName(collection.id));
  openColorMenu(
    x,
    y,
    collection.color_id,
    async (color) => {
      await invoke("set_collection_color", { collection: collection.id, color });
      await loadCollections();
    },
    [
      menuButton("Export to…", () => exportCollection(collection)),
      collectionRenameButton(collection),
      ...(atTop ? [newInsideButton(collection)] : []),
      ...(holdsSome ? [] : [moveToButton(collection, x, y)]),
      menuButton(searched ? "Take out of the search" : "Add to the search", () =>
        toggleSearchedCollection(collection.id),
      ),
      menuButton("Delete…", () => deleteCollection(collection)),
    ],
  );
}

// "Move to…": the places a collection can go, the top or a collection at the
// top other than itself.
// Not a `menuButton`: closing the menu first would give the focus back to
// the list, and the places offered would open with the focus nowhere.
function moveToButton(collection, x, y) {
  const button = document.createElement("button");
  button.textContent = "Move to…";
  button.addEventListener("click", () => {
    menuFromKeys = contextMenu.contains(document.activeElement);
    openMoveMenu(collection, x, y);
  });
  return button;
}

function openMoveMenu(collection, x, y) {
  menuOpening += 1;
  const items = [menuLabel(`Move ${collection.name} to`)];
  const top = menuButton("The top", () => moveCollection(collection, null));
  if ((collection.parent_id ?? null) === null) top.disabled = true;
  items.push(top);
  for (const place of collectionsInOrder()) {
    if (!canGoInside(collection, place)) continue;
    const button = menuButton(place.name, () => moveCollection(collection, place.id), false, colorHex(place.color_id) ?? "");
    button.style.setProperty("--depth", collectionPath(place.id).length);
    button.classList.add("nested");
    button.title = collectionLabel(place.id);
    if (place.id === collection.parent_id) button.disabled = true;
    items.push(button);
  }
  showMenu(items, x, y);
}

async function moveCollection(collection, parent) {
  closeContextMenu();
  try {
    await invoke("move_collection", { collection: collection.id, parent });
  } catch (error) {
    showError(error);
    return;
  }
  // Shown where it went.
  if (parent !== null) foldedCollections.delete(parent);
  await loadCollections();
  await refresh({ stopIfGone: false });
  collectionItem(collection.id)?.focus();
}

// A collection pressed and dragged onto another goes inside it, onto the
// section's title back to the top (the keys: "Move to…" in its menu). Moved
// 5 px at least, so that a click still opens it; the pointer's own drag,
// within the page: rows dragged to the DAW go through the system instead.
function dragToNest(item, collection) {
  item.addEventListener("pointerdown", (press) => {
    if (press.button !== 0 || press.target.closest("button, .fold, .remove")) return;
    let dragging = false;
    let target = null;
    const placeUnder = (event) => {
      const under = document.elementFromPoint(event.clientX, event.clientY);
      const onItem = under?.closest("#collection-list li[data-id]");
      const onTitle = under?.closest("#collections-title");
      const id = onItem ? Number(onItem.dataset.id) : null;
      const place = collections.find((c) => c.id === id);
      const allowed = onItem ? place !== undefined && canGoInside(collection, place) : Boolean(onTitle);
      target = allowed ? { element: onItem ?? onTitle, parent: id } : null;
      setDropTarget(target?.element ?? null);
    };
    const move = (event) => {
      if (!dragging && Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) < 5) return;
      dragging = true;
      item.classList.add("dragged");
      placeUnder(event);
    };
    const end = (event) => {
      item.removeEventListener("pointermove", move);
      item.removeEventListener("pointerup", end);
      item.removeEventListener("pointercancel", end);
      item.classList.remove("dragged");
      setDropTarget(null);
      if (!dragging) return;
      // The click that follows the release would open the collection.
      item.addEventListener("click", (click) => click.stopImmediatePropagation(), { capture: true, once: true });
      if (event.type === "pointerup" && target !== null) moveCollection(collection, target.parent);
    };
    item.setPointerCapture(press.pointerId);
    item.addEventListener("pointermove", move);
    item.addEventListener("pointerup", end);
    item.addEventListener("pointercancel", end);
  });
}

// "New collection inside…": the button turns into a box; Enter makes the
// collection inside this one, Esc closes the menu.
function newInsideButton(collection) {
  const button = document.createElement("button");
  button.className = "new-inside";
  button.textContent = "New collection inside…";
  button.addEventListener("click", () => {
    const input = document.createElement("input");
    input.spellcheck = false;
    input.placeholder = "Name";
    input.setAttribute("aria-label", `Name of the new collection inside ${collection.name}`);
    input.addEventListener("keydown", async (event) => {
      event.stopPropagation();
      if (event.key === "Escape") {
        closeContextMenu();
        collectionItem(collection.id)?.focus();
      }
      if (event.key !== "Enter" || input.value.trim() === "") return;
      const id = await createCollection(input.value, collection.id);
      if (id === null) {
        input.select();
        return;
      }
      closeContextMenu();
      if (foldedCollections.has(collection.id)) setCollectionFolded(collection.id, false);
      collectionItem(id)?.focus();
    });
    button.replaceWith(input);
    input.focus();
  });
  return button;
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

// Deleting a whole collection loses the gathering, and those inside it: it
// is confirmed (unless turned off in Settings), unlike taking a few samples
// out of it.
async function deleteCollection(collection) {
  const inside = collectionAndInside(collection.id).length - 1;
  const also = inside > 0 ? ` with the ${inside} collection(s) inside it` : "";
  const confirmed = await confirmAction(
    `Delete the collection ${collection.name}${also}?\n\n` +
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
// `parent`: the one it goes inside, `null` at the top.
async function createCollection(name, parent = null) {
  try {
    const id = await invoke("create_collection", { name, parent });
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
    flash([...rowsOf(paths), collectionItem(collection.id)]);
  }
  const unknown = result.unknown > 0 ? ` (${result.unknown} not in the library, left out)` : "";
  status.textContent = `${result.added} sample(s) added to ${collection.name}${unknown}.`;
  showToast(`Added ${samplesCount(result.added)} to ${collection.name}${unknown}`);
}

// The samples put in collections named as typed (the inspector's box, the
// row menu's "New collection…"): one named so is made. `paths`: by default
// the selection. Returns whether it was done.
async function addToNamed(names, paths = chosenPaths()) {
  if (paths.length === 0 || names.length === 0) return false;
  let ids;
  try {
    ids = await invoke("add_to_named", { paths, names });
  } catch (error) {
    showError(error);
    return false;
  }
  await loadCollections();
  await refresh({ stopIfGone: false });
  flash([...rowsOf(paths), ...ids.map(collectionItem).filter(Boolean)]);
  const where = ids.map(collectionLabel).join(", ");
  status.textContent = `${samplesCount(paths.length)} in ${where}.`;
  showToast(`Added ${samplesCount(paths.length)} to ${where}`);
  return true;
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
  collectionsToggle.setAttribute("aria-expanded", String(!folded));
  collectionsToggle.title = shortcut(
    folded ? "Show the left column (Ctrl+B)" : "Hide the left column (Ctrl+B)",
  );
  // The waveform and the list take the width freed or taken.
  drawWaveform();
  applyColumnWidths();
  store("collectionsFolded", folded);
}

// The collections column's width, changed by dragging its right edge, or
// with ← → once the edge has the focus, so that long names can be read; a
// double-click or Home brings the default back.
// Remembered between sessions, on this computer only.
const collectionsResizer = document.getElementById("collections-resizer");
const NARROWEST_COLLECTIONS = 120;

function widestCollections() {
  return Math.max(160, window.innerWidth / 2);
}

function collectionsWidth() {
  return collectionsColumn.getBoundingClientRect().width;
}

function setCollectionsWidth(width) {
  // On the whole page: the app's name in the header is as wide.
  const root = document.documentElement;
  if (width === null) root.style.removeProperty("--collections-width");
  else {
    width = Math.round(Math.min(Math.max(width, NARROWEST_COLLECTIONS), widestCollections()));
    root.style.setProperty("--collections-width", `${width}px`);
  }
  sayHandle(collectionsResizer, collectionsWidth(), NARROWEST_COLLECTIONS, widestCollections());
  // The waveform and the list take the width freed or taken.
  drawWaveform();
  applyColumnWidths();
}

function saveCollectionsWidth(width) {
  store("collectionsWidth", width);
}

dragHandle(collectionsResizer, () => {
  const startWidth = collectionsWidth();
  return {
    move: (dx) => setCollectionsWidth(startWidth + dx),
    end: () => saveCollectionsWidth(collectionsWidth()),
  };
});
collectionsResizer.addEventListener("dblclick", () => {
  setCollectionsWidth(null);
  saveCollectionsWidth(null);
});

handleKeys(collectionsResizer, { ArrowRight: 1, ArrowLeft: -1 }, {
  size: collectionsWidth,
  largest: widestCollections,
  set: setCollectionsWidth,
  save: saveCollectionsWidth,
});

const savedWidth = stored("collectionsWidth");
setCollectionsWidth(savedWidth === null ? null : Number(savedWidth));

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
