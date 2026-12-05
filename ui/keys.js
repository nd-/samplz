// Searching, and the keys of the list.

// The samples for the search box, the Favorites filter and the open
// collection as they are now; `null` when a newer request was made while
// this one ran (typing on, a change on disk): its answer is out of date and
// must not replace the list, whichever answer comes last.
let searchRequest = 0;

// What narrows the list: the search box, Favorites, the open collection or
// folder.
function listFilters() {
  return {
    query: searchBox.value,
    favorites: favoritesOnly,
    collection: currentCollection,
    // Sent only with a folder open (the left column's Folders).
    ...(currentFolder === null ? {} : { folder: currentFolder }),
  };
}

async function fetchSamples() {
  const request = ++searchRequest;
  const filters = listFilters();
  loadFacets(request, filters);
  // Similar: the same filters, applied to the sounds like the reference.
  if (similarOn()) {
    const found = await invoke("similar", { paths: similarPath.at(-1), ...filters, ...weightsToSend() });
    if (request !== searchRequest) return null;
    similarUnmeasured = found.unmeasured;
    const keeps = viewFilters[libraryView];
    if (!keeps) return found.samples;
    // The references stay at the head of the list, whatever the view.
    const references = similarPath.at(-1);
    return found.samples.filter((sample) => references.includes(sample.path) || keeps(sample));
  }
  const found = await invoke("search", filters);
  return request === searchRequest ? inView(found) : null;
}

// The counts of the left column's Type, Format and Tags for the list as it
// is now (see `facets` in collections.js), asked with each search beside
// the samples; an answer overtaken by a newer search is dropped.
function loadFacets(request, filters) {
  invoke("facets", { ...filters, view: libraryView })
    .then((found) => {
      if (request !== searchRequest) return;
      facets = found;
      renderLibrary();
      renderCollections();
      renderFolderTree();
      renderTypes();
      renderFormats();
      renderTagList();
    })
    .catch(showError);
}

// The left column's counts asked again for the list as it is, the library
// having changed under it (a favorite, a tag, a collection's samples) without
// a new search; a search started meanwhile wins.
function refreshFacets() {
  loadFacets(searchRequest, listFilters());
}

// The views of the left column's Library the page filters itself: Untagged,
// the samples without a tag; Duplicates, those that are the same sound as
// another one (`duplicate`, a key the same sounds share).
const viewFilters = {
  untagged: (sample) => sample.tags.length === 0,
  duplicates: (sample) => sample.duplicate !== null && sample.duplicate !== undefined,
};

function inView(found) {
  const keeps = viewFilters[libraryView];
  if (!keeps) return found;
  const kept = found.filter(keeps);
  // The same sounds one under the other, in the order their first one came.
  if (libraryView === "duplicates") {
    const first = new Map();
    kept.forEach((sample, index) => {
      if (!first.has(sample.duplicate)) first.set(sample.duplicate, index);
    });
    kept.sort((a, b) => first.get(a.duplicate) - first.get(b.duplicate));
  }
  return kept;
}

async function search() {
  updateTypeFilterButton();
  try {
    const found = await fetchSamples();
    if (found === null) return;
    showResults(found);
  } catch (error) {
    showError(error);
  }
}

// New results: nothing selected, back to the top of the list.
function showResults(found) {
  samples = found;
  sortSamples();
  selected = -1;
  selectedPaths = new Set();
  anchor = -1;
  listBox.scrollTop = 0;
  peaks = [];
  drawWaveform();
  render();
  renderTags();
  // The `#tag` words typed or clicked are marked in the Tags box.
  renderTagList();
}

// Searching on every keystroke would query the database for each letter:
// wait until typing pauses for 150 ms.
let searchTimer;
searchBox.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(search, 150);
});

// Tags completed in the search box: while the word at the caret starts
// with "#", the tags holding what follows are listed under the box, the
// first one active; ← and → move to another, Tab or Enter writes the active
// one, a click any of them, Esc closes the list. To assistive technology
// the box is a combobox and the list its listbox: the focus stays in the
// box, which names the active option (`aria-activedescendant`).
const searchTags = document.getElementById("search-tags");
// The tags listed, and which one is active.
let searchTagNames = [];
let activeSearchTag = 0;
// Closed with Esc: stays closed until the text changes.
let searchTagsDismissed = false;

// Where the word at the caret starts, when it is a "#tag" being typed.
function tagWordStart() {
  const caret = searchBox.selectionStart ?? searchBox.value.length;
  const start = searchBox.value.slice(0, caret).search(/\S*$/);
  return searchBox.value[start] === "#" ? start : -1;
}

function renderSearchTags() {
  const start = tagWordStart();
  const found =
    start < 0 || searchTagsDismissed || document.activeElement !== searchBox
      ? []
      : matchingTags(searchBox.value.slice(start + 1, searchBox.selectionStart).toLowerCase());
  const names = found.map(([name]) => name);
  // The same tags as before (the caret moved, a key released): the active
  // one stays.
  if (names.join(" ") !== searchTagNames.join(" ")) activeSearchTag = 0;
  searchTagNames = names;
  searchTags.hidden = found.length === 0;
  searchBox.setAttribute("aria-expanded", String(found.length > 0));
  searchTags.replaceChildren(
    ...found.map(([name, count], index) => {
      const option = document.createElement("div");
      option.id = `search-tag-${index}`;
      option.setAttribute("role", "option");
      // Named by what it shows, "#dry 2": the visible text must be in the
      // name (WCAG 2.5.3), which an `aria-label` worded otherwise broke.
      const number = document.createElement("span");
      number.textContent = count;
      option.append(`#${name}`, " ", number, forReaders(count === 1 ? " sample" : " samples"));
      // The press must not take the focus from the box.
      option.addEventListener("mousedown", (event) => event.preventDefault());
      option.addEventListener("click", () => completeSearchTag(name));
      return option;
    }),
  );
  markActiveSearchTag();
}

function markActiveSearchTag() {
  [...searchTags.children].forEach((option, index) => {
    option.setAttribute("aria-selected", String(index === activeSearchTag));
  });
  if (searchTagNames.length > 0) searchBox.setAttribute("aria-activedescendant", `search-tag-${activeSearchTag}`);
  else searchBox.removeAttribute("aria-activedescendant");
}

// The word at the caret replaced by `#name` and a space, ready for the
// next word.
function completeSearchTag(name) {
  const start = tagWordStart();
  if (start < 0) return;
  const before = `${searchBox.value.slice(0, start)}#${name} `;
  searchBox.value = before + searchBox.value.slice(searchBox.selectionStart).trimStart();
  searchBox.setSelectionRange(before.length, before.length);
  renderSearchTags();
  clearTimeout(searchTimer);
  search();
}

// The list's own keys, while it is open; `false` for any other key.
function searchTagsKey(event) {
  if (searchTags.hidden || event.ctrlKey || event.metaKey || event.altKey) return false;
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (step !== undefined && !event.shiftKey) {
    activeSearchTag = (activeSearchTag + step + searchTagNames.length) % searchTagNames.length;
    markActiveSearchTag();
  } else if ((event.key === "Tab" && !event.shiftKey) || event.key === "Enter") {
    completeSearchTag(searchTagNames[activeSearchTag]);
  } else if (event.key === "Escape") {
    searchTagsDismissed = true;
    renderSearchTags();
  } else {
    return false;
  }
  return true;
}

searchBox.addEventListener("input", () => {
  searchTagsDismissed = false;
});
for (const type of ["input", "focus", "blur", "click", "keyup"]) {
  searchBox.addEventListener(type, renderSearchTags);
}

// A control the keyboard is on (its focus shown, `:focus-visible`) keeps
// its own keys: Enter and Space press a button, Space ticks a box, the
// arrows move a slider or a list. Without this the keys below took them,
// and nothing outside the windows could be pressed from the keyboard. The
// focus only left on a control by a click is not shown: there, the keys
// stay the list's and the playback's (Space plays, it does not press the
// button again). Text boxes always show their focus: they are not
// concerned, and keep ↑ ↓ for the list.
function keepsItsKey(event) {
  const target = event.target;
  if (!(target instanceof Element) || !target.matches(":focus-visible")) return false;
  const pressing = event.key === "Enter" || event.key === " ";
  if (target.matches('button, a[href], [role="tab"]')) return pressing;
  if (target.matches('input[type="checkbox"], input[type="radio"]')) return event.key === " ";
  if (target.matches('input[type="range"], input[type="number"], select')) {
    return pressing || event.key === "ArrowUp" || event.key === "ArrowDown";
  }
  return false;
}

// A box where keys type text: search, tags, a tempo… not a slider or a
// checkbox.
function isTextEntry(element) {
  return (
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLInputElement &&
      ["text", "search", "number"].includes(element.type))
  );
}

// The keys work wherever the focus is, search box included, so that one
// can type a search and browse the results without touching the mouse.
document.addEventListener("keydown", (event) => {
  // The folders window has its own keys (Esc closes it, Tab moves between
  // its buttons): the list behind must not react.
  if (foldersDialog.open || foundDialog.open || settingsDialog.open || convertDialog.open || weightsDialog.open || picker) return;
  // Typing a collection name: Enter creates it (the form's own behaviour),
  // and the list's keys must not react.
  if (event.target === collectionName) return;
  if (!contextMenu.hidden) {
    if (event.key === "Escape") {
      closeContextMenu();
      event.preventDefault();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      // From an entry to the next, round the ends; Tab does it too.
      const entries = [...contextMenu.querySelectorAll("button:enabled")];
      const at = entries.indexOf(document.activeElement);
      const step = event.key === "ArrowDown" ? 1 : -1;
      entries[(at + step + entries.length) % entries.length]?.focus();
      event.preventDefault();
    }
    return;
  }
  // Shift+F10 or the Menu key: the menu a right-click opens, for what has
  // the focus (a header, a folder, a collection, a tag), else for the
  // current row.
  if ((event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) && !isTextEntry(event.target)) {
    const onControl = event.target instanceof Element && event.target.matches("[tabindex], button") && event.target !== listBox;
    const target = onControl ? event.target : rowElement(selected)?.querySelector("td.name");
    if (!target) return;
    const box = target.getBoundingClientRect();
    menuFromKeys = true;
    target.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: box.left + 16, clientY: box.bottom }),
    );
    event.preventDefault();
    return;
  }
  // F2 edits the current row's tempo, Shift+F2 its key, as a double-click on
  // the cell does.
  if (event.key === "F2" && !isTextEntry(event.target)) {
    const td = rowElement(selected)?.querySelector(event.shiftKey ? "td.key" : "td.bpm");
    if (td) editCell(selected, td, event.shiftKey ? "set_key" : "set_tempo");
    event.preventDefault();
    return;
  }
  // Del (Backspace on a Mac keyboard) takes the selected sample out of the
  // open collection; not while typing, where the keys edit the text.
  if (
    (event.key === "Delete" || event.key === "Backspace") &&
    currentCollection !== null &&
    !(event.target instanceof HTMLInputElement)
  ) {
    removeFromCollection();
    event.preventDefault();
    return;
  }
  // In the tag box, Enter adds the tags typed, Backspace on an empty box
  // removes the last tag, and Esc goes back to the search box.
  if (event.target === searchBox && searchTagsKey(event)) {
    event.preventDefault();
    return;
  }
  if (event.target === tagInput) {
    if (event.key === "Tab" && !event.shiftKey && completeTag()) {
      event.preventDefault();
      return;
    }
    if (event.key === "Enter") {
      addTags();
      event.preventDefault();
      return;
    }
    if (event.key === "Backspace" && tagInput.value === "") {
      // The last chip of the bar: a tag of the whole selection, not one of
      // the current row only (which may not even be selected any more).
      const tags = commonTags(selectedSamples());
      if (tags.length > 0) removeTag(tags[tags.length - 1]);
      event.preventDefault();
      return;
    }
    if (event.key === "Escape") {
      searchBox.focus();
      event.preventDefault();
      return;
    }
  }
  // Ctrl+D, or Cmd+D on Mac (the usual bookmark keys), to make the selected
  // sample a favorite or no longer.
  if ((event.ctrlKey || event.metaKey) && event.key === "d") {
    toggleSelectedFavorites();
    event.preventDefault();
    return;
  }
  // Ctrl+A, or Cmd+A on Mac, selects every sample of the list, the rows off
  // screen included; in a text box it keeps selecting the text.
  if ((event.ctrlKey || event.metaKey) && event.key === "a" && !(event.target instanceof HTMLInputElement)) {
    selectAll();
    event.preventDefault();
    return;
  }
  // Ctrl+I, or Cmd+I on Mac, folds or unfolds the Info panel.
  if ((event.ctrlKey || event.metaKey) && event.key === "i") {
    toggleInfo();
    event.preventDefault();
    return;
  }
  // Ctrl+B, or Cmd+B on Mac, folds or unfolds the collections column.
  if ((event.ctrlKey || event.metaKey) && event.key === "b") {
    toggleCollections();
    event.preventDefault();
    return;
  }
  // Ctrl+T, or Cmd+T on Mac, to tag the selected sample.
  if ((event.ctrlKey || event.metaKey) && event.key === "t") {
    if (infoColumn.classList.contains("collapsed")) setInfoFolded(false);
    if (!tagInput.disabled) tagInput.focus();
    event.preventDefault();
    return;
  }
  if (keepsItsKey(event)) return;
  if (!letterShortcuts && ["l", "L", "f", "F", "s", "S", "r", "R", "/"].includes(event.key)) return;
  switch (event.key) {
    case "ArrowDown":
      select(selected + 1, event.shiftKey ? "range" : "single");
      break;
    case "ArrowUp":
      select(selected - 1, event.shiftKey ? "range" : "single");
      break;
    case "Enter":
      playChosen();
      break;
    case "/":
      // To the search box, its text selected, as in a browser.
      if (isTextEntry(event.target)) return;
      searchBox.focus();
      searchBox.select();
      break;
    case "ArrowLeft":
    case "ArrowRight":
      // In a box or on a slider, the arrows are its own.
      if (event.target instanceof HTMLInputElement || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      stepRegion(event.key === "ArrowRight" ? 1 : -1);
      break;
    case " ":
      // In a text box Space types. Elsewhere it plays or pauses, even with
      // the focus left on a slider, a checkbox or a button just used, which
      // would otherwise take it (ticking the box, pressing the button again).
      if (isTextEntry(event.target)) return;
      playOrPause();
      break;
    case "l":
    case "L":
      if (isTextEntry(event.target) || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      // Through the checkbox itself: its change handler restarts the sound
      // in the new mode and remembers the choice.
      loopBox.click();
      break;
    case "f":
    case "F":
      if (isTextEntry(event.target) || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      toggleSelectedFavorites();
      break;
    case "s":
    case "S":
      if (isTextEntry(event.target) || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      // Shift+S adds to the references (their sounds alike, all of them);
      // S makes the current sample the only one.
      if (event.shiftKey) addToSimilar(selectedSamples());
      else findSimilar(samples[selected]);
      break;
    case "r":
    case "R":
      if (isTextEntry(event.target) || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      if (!similarOn()) return;
      playReference();
      break;
    case "Escape":
      stop();
      // A right-click menu still waiting for its answer must not open.
      closeContextMenu();
      forgetRegions();
      deselect();
      break;
    default:
      return;
  }
  event.preventDefault();
});
