// Folders, in the left column: the scanned folders and, below each, the
// folders holding samples, as a tree. A click on one opens it in the list,
// the folders below it included, as a collection would be: the search box,
// the filters and Similar then apply within it. One of the Library's views,
// a collection or a folder is open, never two.

const folderTree = document.getElementById("folder-tree");
const foldersToggle = document.getElementById("toggle-folders");
// The folders as Rust gives them (`samplz::folder_tree`), a folder before
// those inside it.
let folderNodes = [];
// The folders unfolded, by path, remembered between launches.
const expandedFolders = new Set(storedJson("expandedFolders", []));
// The folder the keys act on, by path: the only one Tab stops at.
let focusedFolder = null;

async function loadFolderTree() {
  try {
    folderNodes = await invoke("folder_tree");
  } catch (error) {
    showError(error);
    return;
  }
  // The open folder may be gone meanwhile: removed, emptied, renamed.
  if (currentFolder !== null && !folderNodes.some((node) => node.path === currentFolder)) {
    openView("all");
    return;
  }
  renderFolderTree();
}

// The scanned folders' names as the tree shows them. Two named alike
// ("samples" in Splice's folder and in another) are told apart by as many of
// the folders above them as it takes, after a dash: "samples — Splice" and
// "samples — Music", or "samples — a/Splice" and "samples — b/Splice" when
// their parents share a name too. Names compared case ignored, "Samples"
// reading as "samples". A path → name map; nothing is stored, so that the
// names follow the folders scanned.
function rootNames(paths) {
  // The folders of a path, the last one first, cut on either separator.
  const parts = (path) => {
    const all = path.split(/[\\/]/).filter(Boolean);
    return { name: all.at(-1) ?? path, above: all.slice(0, -1).reverse() };
  };
  const names = new Map();
  const alike = new Map();
  for (const path of paths) {
    const key = parts(path).name.toLowerCase();
    if (!alike.has(key)) alike.set(key, []);
    alike.get(key).push(path);
  }
  for (const group of alike.values()) {
    if (group.length === 1) {
      names.set(group[0], parts(group[0]).name);
      continue;
    }
    // Each gets the fewest folders above that no other of the group ends
    // with too ("Splice" alone, though two others need "a/Packs" and
    // "b/Packs"); a path that runs out of them keeps what it has.
    const tail = (path, depth) => parts(path).above.slice(0, depth).reverse().join("/").toLowerCase();
    for (const path of group) {
      const { name, above } = parts(path);
      let depth = 1;
      const shared = () => group.some((other) => other !== path && tail(other, depth) === tail(path, depth));
      while (depth < above.length && shared()) depth += 1;
      const where = above.slice(0, depth).reverse().join("/");
      names.set(path, where ? `${name} — ${where}` : name);
    }
  }
  return names;
}

// The name of a folder of the tree, a scanned one told apart from those
// named alike (`rootNames`); the context bar's chip says it so too.
function folderName(path) {
  const roots = folderNodes.filter((node) => node.parent === null).map((node) => node.path);
  if (roots.includes(path)) return rootNames(roots).get(path);
  return splitPath(path).name || path;
}

// The tree's lines: a folder holding nothing but one folder is shown with
// it on one line ("Future Loops · Dub"), sample packs being often a few
// empty folders deep; the line then opens the deepest of them.
function folderLines() {
  const inside = new Map();
  for (const node of folderNodes) {
    if (node.parent === null) continue;
    if (!inside.has(node.parent)) inside.set(node.parent, []);
    inside.get(node.parent).push(node);
  }
  const roots = folderNodes.filter((node) => node.parent === null);
  const shownNames = rootNames(roots.map((node) => node.path));
  const line = (node, level) => {
    const names = [shownNames.get(node.path) ?? (splitPath(node.path).name || node.path)];
    let last = node;
    for (;;) {
      const below = inside.get(last.path) ?? [];
      if (below.length !== 1 || below[0].samples !== last.samples) break;
      last = below[0];
      names.push(splitPath(last.path).name);
    }
    return {
      path: last.path,
      label: names.join(" · "),
      level,
      samples: node.samples,
      found: node.found,
      enabled: node.enabled,
      below: (inside.get(last.path) ?? []).map((each) => line(each, level + 1)),
    };
  };
  return roots.map((node) => line(node, 1));
}

function renderFolderTree() {
  const hadFocus = folderTree.contains(document.activeElement);
  const foldersNow = facets === null ? null : new Map(facets.folders);
  const lines = folderLines();
  const paths = [];
  // A folder is its own line (`.folder-row`, the tree item), the folders
  // inside it a group next to it that the line owns (`aria-owns`), as in
  // the WAI-ARIA navigation tree: the item's content is then its line
  // alone, name, state and count, and so is its name.
  const item = (line, parent) => {
    paths.push(line.path);
    const li = document.createElement("li");
    li.setAttribute("role", "none");
    const row = document.createElement("div");
    row.className = "folder-row";
    row.setAttribute("role", "treeitem");
    row.setAttribute("aria-level", line.level);
    row.setAttribute("aria-selected", String(line.path === currentFolder));
    row.dataset.path = line.path;
    if (parent !== null) row.dataset.parent = parent;
    if (!line.enabled) row.setAttribute("aria-disabled", "true");
    row.style.paddingInlineStart = `${8 + (line.level - 1) * 12}px`;
    const twisty = document.createElement("span");
    twisty.className = "twisty";
    twisty.setAttribute("aria-hidden", "true");
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = line.label;
    name.title = line.path;
    row.append(twisty, name);
    if (!line.enabled || !line.found) {
      const state = document.createElement("span");
      state.className = "state";
      state.textContent = line.enabled ? "not found" : "off";
      row.append(" ", state);
    }
    if (line.enabled) {
      // In the list as it is now (`facets`), else in the whole library.
      const samples = foldersNow === null ? line.samples : (foldersNow.get(line.path) ?? 0);
      const count = document.createElement("span");
      count.className = "count";
      count.textContent = countText(samples);
      row.classList.toggle("none", samples === 0);
      // "-" read aloud would say nothing of the samples: "no samples" instead.
      const words = samples === 0 ? " no samples" : samples === 1 ? " sample" : " samples";
      row.append(" ", count, forReaders(words));
    }
    li.append(row);
    if (line.below.length > 0) {
      const open = expandedFolders.has(line.path);
      row.setAttribute("aria-expanded", String(open));
      twisty.textContent = open ? "▾" : "▸";
      if (open) {
        const group = document.createElement("ul");
        group.setAttribute("role", "group");
        group.id = `folder-group-${paths.length}`;
        row.setAttribute("aria-owns", group.id);
        group.append(...line.below.map((each) => item(each, line.path)));
        li.append(group);
      }
    }
    return li;
  };
  folderTree.replaceChildren(...lines.map((line) => item(line, null)));
  if (lines.length === 0) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.setAttribute("role", "none");
    empty.textContent = "None yet: Folders… to add one";
    folderTree.append(empty);
  }
  // One folder takes the focus from Tab: the one the keys were on, else the
  // open one, else the first.
  if (!paths.includes(focusedFolder)) focusedFolder = paths.includes(currentFolder) ? currentFolder : (paths[0] ?? null);
  for (const row of folderItems()) row.tabIndex = row.dataset.path === focusedFolder ? 0 : -1;
  if (hadFocus) folderItem(focusedFolder)?.focus();
}

function folderItems() {
  return [...folderTree.querySelectorAll('[role="treeitem"]')];
}

function folderItem(path) {
  return folderItems().find((row) => row.dataset.path === path);
}

function setFolderExpanded(path, expanded) {
  if (expanded) expandedFolders.add(path);
  else expandedFolders.delete(path);
  store("expandedFolders", JSON.stringify([...expandedFolders]));
  renderFolderTree();
}

// `null` closes the folder: the whole library again.
function openFolder(path) {
  if (path === null) {
    openView("all");
    return;
  }
  currentFolder = path;
  currentCollection = null;
  libraryView = "all";
  favoritesOnly = false;
  renderLibrary();
  renderCollections();
  renderFolderTree();
  search();
}

folderTree.addEventListener("click", (event) => {
  const row = event.target.closest('[role="treeitem"]');
  if (!row) return;
  focusedFolder = row.dataset.path;
  if (event.target.closest(".twisty") && row.hasAttribute("aria-expanded")) {
    setFolderExpanded(row.dataset.path, row.getAttribute("aria-expanded") !== "true");
    return;
  }
  // Switched off in the Folders window: none of its samples is shown.
  if (row.getAttribute("aria-disabled") === "true") {
    renderFolderTree();
    return;
  }
  openFolder(row.dataset.path);
});

// The tree's own keys, as in a file manager: ↑ ↓ from a folder to the next,
// → unfolds then goes in, ← folds then goes to the folder above, Home and
// End, Enter or Space opens. They stop here: the list behind does not move.
folderTree.addEventListener("keydown", (event) => {
  const row = event.target.closest('[role="treeitem"]');
  if (!row || event.ctrlKey || event.metaKey || event.altKey) return;
  const items = folderItems();
  const at = items.indexOf(row);
  const expanded = row.getAttribute("aria-expanded");
  let to = null;
  switch (event.key) {
    case "ArrowDown":
      to = items[at + 1];
      break;
    case "ArrowUp":
      to = items[at - 1];
      break;
    case "Home":
      to = items[0];
      break;
    case "End":
      to = items.at(-1);
      break;
    case "ArrowRight":
      if (expanded === "false") setFolderExpanded(row.dataset.path, true);
      else if (expanded === "true") to = items[at + 1];
      break;
    case "ArrowLeft":
      if (expanded === "true") setFolderExpanded(row.dataset.path, false);
      else if (row.dataset.parent !== undefined) to = folderItem(row.dataset.parent);
      break;
    case "Enter":
    case " ":
      if (row.getAttribute("aria-disabled") !== "true") openFolder(row.dataset.path);
      break;
    default:
      return;
  }
  event.preventDefault();
  event.stopPropagation();
  if (to) {
    focusedFolder = to.dataset.path;
    for (const each of items) each.tabIndex = each === to ? 0 : -1;
    to.focus();
  }
});

folderTree.addEventListener("contextmenu", (event) => {
  const row = event.target.closest('[role="treeitem"]');
  if (!row) return;
  event.preventDefault();
  const path = row.dataset.path;
  // Shares the menu with the rows: a row's menu still waiting for its answer
  // must not replace this one.
  menuOpening += 1;
  showMenu(
    [
      menuButton(isMac ? "Show in Finder" : "Show in file manager", () =>
        invoke("reveal", { paths: [path] }).catch(showError),
      ),
      menuButton("Export to…", () => exportSamples(splitPath(path).name, { folder: path })),
    ],
    event.clientX,
    event.clientY,
  );
});

// The whole section folds, a long tree pushing the types and the formats out
// of sight.
function setFoldersFolded(folded) {
  folderTree.hidden = folded;
  foldersToggle.textContent = folded ? "▸" : "▾";
  foldersToggle.setAttribute("aria-expanded", String(!folded));
  foldersToggle.title = folded ? "Show the folders" : "Hide the folders";
  // Its arrow says nothing to a screen reader.
  foldersToggle.setAttribute("aria-label", foldersToggle.title);
}

foldersToggle.addEventListener("click", () => {
  const folded = !folderTree.hidden;
  store("foldersFolded", folded);
  setFoldersFolded(folded);
});
setFoldersFolded(stored("foldersFolded") === "true");
