// What every part of the page shares: the Tauri API, shortcuts shown for
// the Mac, the choices kept on this computer, errors, and the samples listed.
// The page's scripts are classic ones, loaded in order by index.html: a
// function is only there once its file has run.

// `withGlobalTauri` in tauri.conf.json exposes the Tauri API as
// `window.__TAURI__`, so the page needs no build tool to import it.
const { invoke } = window.__TAURI__.core;

// Shown in the left column in place of a count of 0: a type or a format the
// list as it is now would leave empty, an empty view or collection.
const NO_COUNT = "";

// A count as the left column shows it.
function countText(count) {
  return count === 0 ? NO_COUNT : String(count);
}

// Shortcuts are written for Linux ("Ctrl+D") and shown with the Mac's own
// keys there (⌘ for Ctrl, ⇧ for Shift, ⌫ for Del): the code already listens
// to `metaKey` as well as `ctrlKey`.
const isMac = /Mac/.test(navigator.platform || navigator.userAgent);

function shortcut(text) {
  if (!isMac) return text;
  return text.replaceAll("Ctrl+", "⌘").replaceAll("Shift+", "⇧").replaceAll("Del", "⌫");
}

// The titles written in index.html.
for (const element of document.querySelectorAll('[title*="Ctrl+"]')) {
  element.title = shortcut(element.title);
}

// The page's choices kept on this computer. `localStorage` throws when the
// storage is unavailable: nothing is then remembered, and each choice keeps
// its default.
function stored(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

// `null` forgets the key.
function store(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(value));
  } catch {
    // Not remembered: the choice lasts until the app closes.
  }
}

// Keys as shown: notes ("Am"), or Camelot's wheel ("8A"), chosen in
// Settings. Stored and searched as notes in sharps either way.
let camelotKeys = stored("keyNotation") === "camelot";

// The number goes round the fifths, A is minor and B major: C is 8B, its
// relative A minor 8A.
function keyText(key) {
  if (!key || !camelotKeys) return key ?? "";
  const minor = key.endsWith("m");
  const note = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"].indexOf(minor ? key.slice(0, -1) : key);
  if (note < 0) return key;
  // 7 semitones a number, and 7 × 7 is 1 round the octave.
  return `${((7 * (note - (minor ? 9 : 0)) + 91) % 12) + 1}${minor ? "A" : "B"}`;
}

// A value stored as JSON, or `fallback` when missing or unreadable.
function storedJson(key, fallback) {
  try {
    return JSON.parse(stored(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

// Settings > Confirmations: ask before deleting a collection, removing a
// folder or deleting a colour (on unless turned off). Remembered on
// this computer, like the theme.
let askBeforeDeleting = stored("askBeforeDeleting") !== "false";

// Returns true when the action may go ahead: confirmed, or no question asked.
async function confirmAction(message, title) {
  if (!askBeforeDeleting) return true;
  return window.__TAURI__.dialog.ask(message, { title, kind: "warning" });
}

// A press outside a window (Settings, Folders) closes it. Only the press
// counts: selecting text in a box and releasing the mouse outside must not
// close it. The backdrop belongs to the <dialog> itself, as do its own
// margins, hence the position check.
// Opens a window. Its × takes the focus, being its first control, so that
// the keyboard starts inside the window; but it is not outlined for that:
// only once the focus has left it and come back with the keys.
function openDialog(dialog) {
  dialog.showModal();
  const focused = document.activeElement;
  if (!focused?.matches("dialog .close")) return;
  focused.classList.add("opened");
  focused.addEventListener("blur", () => focused.classList.remove("opened"), { once: true });
}

function closeOnPressOutside(dialog) {
  dialog.addEventListener("mousedown", (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    const inside =
      event.clientX >= box.left &&
      event.clientX <= box.right &&
      event.clientY >= box.top &&
      event.clientY <= box.bottom;
    if (!inside) dialog.close();
  });
}

const searchBox = document.getElementById("search");
const tbody = document.getElementById("samples");
const status = document.getElementById("status");

// What an action did, said for a moment above the playback bar: the status
// line keeps it too, where nobody looks.
const toast = document.getElementById("toast");
let toastTimer = null;

function showToast(text) {
  // Above the playback bar, whose height the user changes.
  const player = document.getElementById("player");
  toast.style.bottom = `calc(${window.innerHeight - player.getBoundingClientRect().top}px + 2rem)`;
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 2200);
}

// An error: a red box above the status line, closed by its × or after
// 10 seconds, so that a refused action is not missed. The status line keeps
// it too.
const errorBox = document.getElementById("error-box");
const errorText = document.getElementById("error-text");
let errorTimer = null;

// SQLite's own words for a write that waited too long mean nothing to a user.
function readable(error) {
  return String(error) === "database is locked" ? "The library is busy. Try again in a moment." : String(error);
}

function showError(error) {
  status.textContent = `Error: ${readable(error)}`;
  errorText.textContent = readable(error);
  errorBox.hidden = false;
  clearTimeout(errorTimer);
  errorTimer = setTimeout(hideError, 10000);
}

function hideError() {
  errorBox.hidden = true;
  clearTimeout(errorTimer);
}

document.getElementById("error-close").addEventListener("click", hideError);
// While the pointer is on the box (selecting its text to copy it), it does
// not close by itself; the 10 seconds start again when the pointer leaves.
errorBox.addEventListener("mouseenter", () => clearTimeout(errorTimer));
errorBox.addEventListener("mouseleave", () => {
  if (errorBox.hidden) return;
  clearTimeout(errorTimer);
  errorTimer = setTimeout(hideError, 10000);
});
const canvas = document.getElementById("wave");
const collectionBar = document.getElementById("collection-bar");
const collectionInput = document.getElementById("collection-input");

let samples = [];
// The current sample: the one played, whose waveform and collections are
// shown.
let selected = -1;
// The selected samples, by path rather than by row, so that the selection
// survives a refresh of the list. The current one is among them, unless it
// was just taken out with Ctrl+click.
let selectedPaths = new Set();
// Where a Shift+click or Shift+arrow range starts.
let anchor = -1;
let peaks = [];
// Similar (S and Shift+S, `similar.js`): the steps followed, each the paths
// of its references, the last one shown; empty when the list shows the
// search's results.
let similarPath = [];

function similarOn() {
  return similarPath.length > 0;
}

// The arrow of a line that folds and unfolds in the left column (a
// collection holding others, a folder): a chevron drawn in the text's
// colour, pointing right; the stylesheet turns it down when the line is
// unfolded (`aria-expanded="true"`). Drawn rather than a glyph: "▸" and "▾"
// read as a dot at the column's size.
function chevron() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "chevron");
  svg.setAttribute("viewBox", "0 0 10 10");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M3.5 1.5 7 5l-3.5 3.5");
  svg.append(path);
  return svg;
}

// Paths come from Mac, Linux or Windows: split on both separators.
function splitPath(path) {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return { folder: path.slice(0, cut), name: path.slice(cut + 1) };
}

function formatDuration(seconds) {
  if (seconds === null) return "?";
  if (seconds < 60) return `${seconds.toFixed(2)} s`;
  const s = Math.floor(seconds % 60);
  return `${Math.floor(seconds / 60)}:${String(s).padStart(2, "0")}`;
}

// The single-key shortcuts (S, L, F, R, /, +, -, 0), on unless switched off in
// Settings: they may get in the way of a screen reader's own keys or of
// dictation (WCAG 2.1.4).
let letterShortcuts = stored("letterShortcuts") !== "false";

// An element that is no `<button>` but is pressed like one (a line of the
// left column): reached with Tab, pressed with Enter or Space.
function asButton(element) {
  element.setAttribute("role", "button");
  element.tabIndex = 0;
  element.addEventListener("keydown", (event) => {
    if (event.target !== element || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    event.stopPropagation();
    element.click();
  });
  return element;
}

// Text for screen readers only (`.for-readers`): what a number shown
// alone counts, said after it.
function forReaders(text) {
  const span = document.createElement("span");
  span.className = "for-readers";
  span.textContent = text;
  return span;
}

function cell(text, className) {
  const td = document.createElement("td");
  td.textContent = text;
  if (className) td.className = className;
  return td;
}
