// The Settings window: shortcuts, the colour palette, the theme.

// The Settings window: for now, the palette. Each change is saved at once.
const settingsDialog = document.getElementById("settings");
const colorList = document.getElementById("color-list");

if (stored("infoFolded") === "true") setInfoFolded(true);
const savedInfoWidth = stored("infoWidth");
setInfoWidth(savedInfoWidth === null ? null : Number(savedInfoWidth));

// The Settings window's list of shortcuts: keys, then what they do.
const shortcutList = [
  ["↑ ↓", "Browse the list and play"],
  ["Enter", "Play the chosen region again, or the sample when none is"],
  ["← →", "Play the region before or after, as a click on the waveform"],
  ["Space", "Play or pause, as the play button: the regions chosen, or the sample when none is"],
  ["L", "Play in a loop, or no longer (the Loop switch of the playback bar)"],
  ["/", "Go to the search box"],
  ["Esc", "Stop, close a menu, select nothing, forget the regions chosen"],
  ["S", "Similar: the sounds most like the current sample alone; on a reference, that one dropped"],
  ["Shift+S", "Similar: the current sample, or the selection, added to the references: sounds like all of them"],
  ["R", "Similar: play a reference again, each in turn"],
  ["Ctrl+click", "Add a sample to the selection, or take it out"],
  ["Shift+click, Shift+↑ ↓", "Select from the last sample clicked"],
  ["Ctrl+A", "Select every sample of the list"],
  ["↑ ↓ → ←", "In the folders of the left column: from one to the next, unfold or fold; Enter opens. On a collection: ← folds it, → unfolds it"],
  ["Shift+F10", "The menu of the current row, or of the header, folder or collection the keyboard is on; ↑ ↓ in it"],
  ["F2", "Edit the current row's tempo; Shift+F2 its key. On a collection: rename it"],
  ["F4", "Choose the type of the current row, or of the selection; Shift+F4 switches loop / one-shot"],
  ["+ -", "Zoom the waveform in or out, on the region chosen or the playhead; 0 shows it whole"],
  ["Shift+← →", "Zoomed in, move along the waveform"],
  ["← → ↑ ↓", "On an edge of the left column, the inspector or the playback bar: resize it; Home its own size"],
  ["Enter, Shift+← →", "On a column's header: sort by it, make it narrower or wider"],
  ["Ctrl+T", "Go to the inspector's Collections box: Enter adds the selection to the collections typed, Backspace on an empty box takes it out of the last one"],
  ["Tab", "Complete the collection being typed, in that box or after # in the search box; there, ← → choose another, Esc closes the list"],
  ["F, Ctrl+D", "Make the selection favorites, or no longer"],
  ["Ctrl+B", "Show or hide the left column"],
  ["Ctrl+I", "Show or hide the inspector"],
  ["Del", "Take the selection out of the open collection"],
  ["Double-click", "Edit the tempo, the key or the type of a sample, or switch loop / one-shot"],
  ["Right-click", "Collections, detect the tempo, rename, move, convert or trash the selection"],
  ["Right-click the header", "Show or hide columns"],
  ["Drag a row", "Drop the selection into your DAW, or onto a collection"],
];

function renderShortcuts() {
  const items = [];
  for (const [keys, action] of shortcutList) {
    const term = document.createElement("dt");
    for (const [i, key] of shortcut(keys).split(", ").entries()) {
      if (i > 0) term.append(" ");
      const kbd = document.createElement("kbd");
      kbd.textContent = key;
      term.append(kbd);
    }
    const description = document.createElement("dd");
    description.textContent = action;
    items.push(term, description);
  }
  document.getElementById("shortcuts").replaceChildren(...items);
}
renderShortcuts();

function renderSettings() {
  const items = palette.map((color) => {
    const item = document.createElement("li");
    const picker = document.createElement("input");
    picker.type = "color";
    picker.value = color.hex;
    picker.setAttribute("aria-label", `Colour of ${color.name}`);
    // The name is read only until the pencil is pressed, so that a stray
    // click or key does not rename a colour already used.
    const name = document.createElement("input");
    name.type = "text";
    name.value = color.name;
    name.spellcheck = false;
    name.readOnly = true;
    name.setAttribute("aria-label", "Name of the colour");
    const rename = document.createElement("button");
    rename.type = "button";
    rename.textContent = "✎";
    rename.title = `Rename ${color.name}`;
    rename.addEventListener("click", () => editColorName(name));
    const save = async () => {
      try {
        await invoke("update_color", { id: color.id, name: name.value, hex: picker.value });
      } catch (error) {
        showError(error);
        return;
      }
      await loadColors();
    };
    // `change`: when the picker closes or the name box is left, not at
    // every step. A name still the one given automatically follows the
    // colour; one typed by hand stays.
    picker.addEventListener("change", () => {
      if (isAutomaticName(name.value, color.hex)) name.value = colorName(picker.value, color.id);
      save();
    });
    name.addEventListener("change", save);
    const remove = document.createElement("button");
    remove.textContent = "×";
    remove.title = `Delete ${color.name}`;
    remove.addEventListener("click", () => deleteColor(color));
    item.append(picker, name, rename, remove);
    return item;
  });
  colorList.replaceChildren(...items);
}

// Enter or leaving the box saves (its `change` event), Esc puts the name
// back, without closing the Settings window.
function editColorName(name) {
  const before = name.value;
  name.readOnly = false;
  name.focus();
  name.select();
  function onKey(event) {
    if (event.key === "Enter") name.blur();
    else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      name.value = before;
      name.blur();
    }
  }
  name.addEventListener("keydown", onKey);
  name.addEventListener(
    "blur",
    () => {
      name.readOnly = true;
      name.removeEventListener("keydown", onKey);
    },
    { once: true },
  );
}

async function deleteColor(color) {
  try {
    const collectionCount = await invoke("color_usage", { id: color.id });
    const usage =
      collectionCount > 0
        ? `${collectionCount} collection(s) use it; they will be left without colour.`
        : "No collection uses it.";
    const confirmed = await confirmAction(
      `Delete the colour ${color.name}?\n\n${usage}`,
      "Delete colour",
    );
    if (!confirmed) return;
    await invoke("delete_color", { id: color.id });
  } catch (error) {
    showError(error);
    return;
  }
  await loadColors();
  await loadCollections();
  renderSettings();
}

// Hue (0 to 360), saturation and lightness (0 to 1) of a `#rrggbb`.
function hsl(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}

// The upper bound of each hue's range, in degrees.
const hueNames = [
  [12, "Red"], [35, "Orange"], [60, "Amber"], [100, "Lime"], [162, "Green"],
  [190, "Teal"], [200, "Cyan"], [218, "Blue"], [255, "Indigo"], [290, "Purple"],
  [340, "Pink"], [360, "Red"],
];

// A name for a colour, after its hue and lightness ("Dark teal", "Grey"),
// numbered when the palette already has it ("Teal 2"). `ownId`: the colour
// being renamed, whose own name does not count.
function colorName(hex, ownId = null) {
  const [h, s, l] = hsl(hex);
  let base;
  if (l > 0.94) base = "White";
  else if (l < 0.08) base = "Black";
  else if (s < 0.15) base = "Grey";
  else base = hueNames.find(([upper]) => h < upper)[1];
  if (base === "Grey" || hueNames.some(([, n]) => n === base)) {
    if (l > 0.75) base = `Light ${base.toLowerCase()}`;
    else if (l < 0.3) base = `Dark ${base.toLowerCase()}`;
  }
  const taken = new Set(palette.filter((c) => c.id !== ownId).map((c) => c.name));
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base} ${n}`;
  return name;
}

// True when `name` is what `colorName` gives for `hex`, numbered or not:
// the user has not renamed the colour.
function isAutomaticName(name, hex) {
  const unnumbered = name.replace(/ \d+$/, "");
  return colorName(hex, -1).replace(/ \d+$/, "") === unnumbered;
}

// A new colour: the hue farthest from those of the palette, so that it can
// be told apart from them.
function newColorHex() {
  const hues = palette.map((c) => hsl(c.hex)).filter(([, s]) => s >= 0.15).map(([h]) => h);
  let best = 0;
  let bestDistance = -1;
  for (let hue = 0; hue < 360; hue += 5) {
    const distance = Math.min(
      360,
      ...hues.map((other) => Math.min(Math.abs(hue - other), 360 - Math.abs(hue - other))),
    );
    if (distance > bestDistance) [best, bestDistance] = [hue, distance];
  }
  return hslToHex(best, 0.7, 0.5);
}

function hslToHex(h, s, l) {
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return `#${[0, 8, 4].map((n) => Math.round(f(n) * 255).toString(16).padStart(2, "0")).join("")}`;
}

document.getElementById("add-color").addEventListener("click", async () => {
  const hex = newColorHex();
  try {
    await invoke("add_color", { name: colorName(hex), hex });
  } catch (error) {
    showError(error);
    return;
  }
  await loadColors();
  renderSettings();
  const added = colorList.lastElementChild?.querySelector('input[type="text"]');
  if (added) editColorName(added);
});

// The theme: a `data-theme` on <html>, read by the stylesheet; applied at
// startup by theme.js.
const themeSelect = document.getElementById("theme");
themeSelect.value = document.documentElement.dataset.theme ?? "system";
// A theme remembered from an older samplz may no longer exist: back to System.
if (themeSelect.value === "") {
  delete document.documentElement.dataset.theme;
  themeSelect.value = "system";
}

themeSelect.addEventListener("change", () => {
  const theme = themeSelect.value;
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  store("theme", theme);
  // The waveform is drawn in the accent colour.
  drawWaveform();
});

// The accent: the default amber, or a hue of the colour wheel, from which
// the stylesheet makes a light and a dark colour of the same lightness as
// the amber's, so that the contrast holds whatever the hue. `data-accent`
// and `--accent-hue` on <html>, applied at startup by theme.js.
const accentHues = [
  ["Amber", null],
  ["Orange", 50],
  ["Red", 25],
  ["Pink", 350],
  ["Purple", 300],
  ["Blue", 255],
  ["Teal", 195],
  ["Green", 145],
];
const accentBox = document.getElementById("accent");

function currentAccent() {
  const hue = document.documentElement.dataset.accent;
  return hue === undefined ? null : Number(hue);
}

function renderAccent() {
  const current = currentAccent();
  for (const swatch of accentBox.children) {
    const hue = swatch.dataset.hue === "" ? null : Number(swatch.dataset.hue);
    swatch.setAttribute("aria-checked", String(hue === current));
  }
}

// `null`: the default amber.
function setAccent(hue) {
  const root = document.documentElement;
  if (hue === null) {
    delete root.dataset.accent;
    root.style.removeProperty("--accent-hue");
  } else {
    root.dataset.accent = hue;
    root.style.setProperty("--accent-hue", hue);
  }
  store("accent", hue);
  renderAccent();
  // The waveform is drawn in the accent colour.
  drawWaveform();
}

for (const [name, hue] of accentHues) {
  const swatch = document.createElement("button");
  swatch.type = "button";
  swatch.setAttribute("role", "radio");
  swatch.title = name;
  swatch.setAttribute("aria-label", name);
  swatch.dataset.hue = hue ?? "";
  if (hue !== null) swatch.style.setProperty("--hue", hue);
  swatch.addEventListener("click", () => setAccent(hue));
  accentBox.append(swatch);
}
renderAccent();

// The list's rows: compact (30 px) or comfortable (40 px). The virtual list
// measures a row again, and draws them at the new height.
const densitySelect = document.getElementById("density");
densitySelect.value = document.documentElement.dataset.density ?? "compact";
densitySelect.addEventListener("change", () => {
  if (densitySelect.value === "comfortable") document.documentElement.dataset.density = "comfortable";
  else delete document.documentElement.dataset.density;
  store("density", densitySelect.value);
  rowHeight = 0;
  drawRows();
});

const keyNotationSelect = document.getElementById("key-notation");
keyNotationSelect.value = camelotKeys ? "camelot" : "notes";
keyNotationSelect.addEventListener("change", () => {
  camelotKeys = keyNotationSelect.value === "camelot";
  store("keyNotation", keyNotationSelect.value);
  // The list sorted by key takes its new order.
  refresh({ stopIfGone: false });
});

const lettersCheckbox = document.getElementById("letter-shortcuts");
lettersCheckbox.checked = letterShortcuts;
lettersCheckbox.addEventListener("change", () => {
  letterShortcuts = lettersCheckbox.checked;
  store("letterShortcuts", letterShortcuts);
});

const askCheckbox = document.getElementById("ask-before-deleting");
askCheckbox.checked = askBeforeDeleting;
askCheckbox.addEventListener("change", () => {
  askBeforeDeleting = askCheckbox.checked;
  store("askBeforeDeleting", askBeforeDeleting);
});

closeOnPressOutside(settingsDialog);
closeOnPressOutside(foldersDialog);

// The tabs down the window's left side: one panel shown at a time; ↑ and ↓
// move from a tab to the next, as in any list of tabs.
const settingsTabs = [...document.querySelectorAll("#settings-tabs [role=tab]")];

function showSettingsTab(tab) {
  for (const each of settingsTabs) {
    const shown = each === tab;
    each.setAttribute("aria-selected", String(shown));
    each.tabIndex = shown ? 0 : -1;
    document.getElementById(each.getAttribute("aria-controls")).hidden = !shown;
  }
  if (tab.id === "tab-audio") renderAudioDevices();
}

for (const [index, tab] of settingsTabs.entries()) {
  tab.addEventListener("click", () => showSettingsTab(tab));
  tab.addEventListener("keydown", (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    const next = settingsTabs[(index + step + settingsTabs.length) % settingsTabs.length];
    showSettingsTab(next);
    next.focus();
    event.preventDefault();
  });
}
showSettingsTab(settingsTabs[0]);

// The size of the whole interface, 50 to 200 %: the web view's own zoom
// (Tauri's `setZoom`), as a browser's, so that the page's measures in
// pixels still hold. Kept on this computer, applied at startup.
const scaleSelect = document.getElementById("scale");
const scales = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];
for (const percent of scales) scaleSelect.append(new Option(`${percent} %`, percent));

async function setScale(percent) {
  scaleSelect.value = percent;
  try {
    await window.__TAURI__.webview.getCurrentWebview().setZoom(percent / 100);
  } catch (error) {
    showError(`The interface could not be scaled: ${error}`);
  }
}

scaleSelect.addEventListener("change", () => {
  const percent = Number(scaleSelect.value);
  store("scale", percent === 100 ? null : percent);
  setScale(percent);
});
{
  const kept = Number(stored("scale"));
  if (scales.includes(kept) && kept !== 100) setScale(kept);
  else scaleSelect.value = 100;
}

document.getElementById("show-settings").addEventListener("click", () => {
  renderSettings();
  renderAudioDevices();
  openDialog(settingsDialog);
});

// samplz is free: the Support buttons (header, About) and the link to the
// source open their page in the system's browser. Rust holds the addresses,
// the page only names them (`open_web_page`).
async function openWebPage(page) {
  try {
    await window.__TAURI__.core.invoke("open_web_page", { page });
  } catch (error) {
    showError(`The page could not be opened: ${error}`);
  }
}

for (const id of ["support", "about-support"]) {
  document.getElementById(id).addEventListener("click", () => openWebPage("support"));
}
document.getElementById("about-source").addEventListener("click", () => openWebPage("source"));
document.getElementById("about-database").addEventListener("click", () => invoke("reveal_database").catch(showError));

// The page's settings worth knowing in a bug report: named one by one, as
// others hold paths, or the name of an audio device.
const reportedSettings = [
  "theme", "accent", "scale", "density", "keyNotation", "volumePosition", "autoplay", "loop", "tape",
  "letterShortcuts", "askBeforeDeleting", "checkUpdates",
];

const debugButton = document.getElementById("about-debug");
const debugText = document.getElementById("debug-text");
const debugCopied = document.getElementById("debug-copied");

debugButton.addEventListener("click", async () => {
  const debug = document.getElementById("debug");
  if (!debug.hidden) {
    debug.hidden = true;
    debugButton.setAttribute("aria-expanded", "false");
    return;
  }
  try {
    const report = await invoke("debug_report");
    const settings = reportedSettings
      .filter((key) => stored(key) !== null)
      .map((key) => `${key} ${stored(key)}`);
    debugText.value = [
      report,
      `Window: ${innerWidth} × ${innerHeight}, ${devicePixelRatio} pixel(s) per point`,
      `Settings: ${settings.join(", ") || "none"}`,
    ].join("\n");
  } catch (error) {
    showError(error);
    return;
  }
  debugCopied.textContent = "";
  debug.hidden = false;
  debugButton.setAttribute("aria-expanded", "true");
  debug.scrollIntoView({ block: "nearest" });
});

document.getElementById("debug-copy").addEventListener("click", async () => {
  try {
    await copyText(debugText.value);
    debugCopied.textContent = "Copied";
  } catch (error) {
    showError(`The clipboard refused the text: ${error}`);
  }
});

window.__TAURI__.app.getVersion().then(
  (version) => (document.getElementById("about-version").textContent = version),
  () => {},
);

// The audio output, sent at each launch: it is what opens it, before the
// first sound needs it. One that does not open stays chosen: a device comes
// back once plugged in again.
const driverSelect = document.getElementById("audio-driver");
const deviceSelect = document.getElementById("audio-device");
let audioDriver = stored("audioDriver") ?? "automatic";
// `{ id, name }`, the name to show it while it is not connected; `null` for
// the system's default one.
let audioDevice = storedJson("audioDevice", null);

function useAudioOutput() {
  invoke("set_audio_output", { driver: audioDriver, device: audioDevice?.id ?? null }).catch(showError);
}

// Read again each time the tab is shown: devices come and go.
async function renderAudioDevices() {
  const driver = audioDriver;
  // A driver that lists nothing does not open either, which is already told.
  const devices = await invoke("audio_devices", { driver }).catch(() => []);
  if (driver !== audioDriver) return;
  const options = [new Option("System default", ""), ...devices.map(({ id, name }) => new Option(name, id))];
  if (audioDevice && !devices.some(({ id }) => id === audioDevice.id)) {
    options.push(new Option(`${audioDevice.name} (not connected)`, audioDevice.id));
  }
  deviceSelect.replaceChildren(...options);
  deviceSelect.value = audioDevice?.id ?? "";
  // Left out where the driver gives no choice, never where the device is the
  // only setting.
  document.getElementById("audio-device-setting").hidden = driverSelect.length > 0 && options.length === 1;
}

driverSelect.addEventListener("change", () => {
  audioDriver = driverSelect.value;
  audioDevice = null;
  store("audioDriver", audioDriver);
  store("audioDevice", null);
  useAudioOutput();
  renderAudioDevices();
});

deviceSelect.addEventListener("change", () => {
  const { value: id, text: name } = deviceSelect.selectedOptions[0];
  // Chosen again while not connected, it keeps its own name.
  if (id !== audioDevice?.id) audioDevice = id === "" ? null : { id, name };
  store("audioDevice", audioDevice && JSON.stringify(audioDevice));
  useAudioOutput();
});

window.__TAURI__.event.listen("audio-output-replaced", (event) => showError(event.payload));

useAudioOutput();
invoke("audio_drivers")
  .then((drivers) => {
    driverSelect.replaceChildren(...drivers.map(({ id, name }) => new Option(name, id)));
    driverSelect.value = audioDriver;
    document.getElementById("audio-driver-setting").hidden = drivers.length === 0;
  })
  .catch(showError);
