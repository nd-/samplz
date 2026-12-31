// The captures of docs/FEATURES.md: the interface opened in the tests'
// Chromium on the tests' fake library (tests/ui/fake-tauri.js), dressed with
// nested collections and colours, then captured whole with numbered badges
// (docs/images/interface.png, its numbers explained in FEATURES.md) and in
// parts, to illustrate a feature.
//   node scripts/features-shots.mjs
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const repo = resolve(import.meta.dirname, "..");
const ui = join(repo, "tests/ui");
const out = join(repo, "docs/images");
const { chromium } = createRequire(import.meta.url)(join(ui, "node_modules/@playwright/test"));
mkdirSync(out, { recursive: true });

// Where each badge of the whole window goes: an element, and a place on it
// (fractions of its box). The numbers are those of FEATURES.md's list.
const badges = [
  ["#search", 0.86, 0.5],
  ["#library-list", 0.92, 0.12],
  ["#collection-list", 0.92, 0.2],
  ["#folder-tree", 0.92, 0.1],
  ["#type-list", 0.92, 0.3],
  ["#format-list", 0.92, 0.3],
  ["#context-bar", 0.3, 0.5],
  ["#list-head", 0.36, 0.5],
  ["#samples tr.focus td.wave", 0.5, 0.5],
  ["#info", 0.78, 0.085],
  ["#transport-column", 0.5, 0.05],
  ["#wave-box", 0.5, 0.5],
  ["#pitch-options", 0.5, 0.02],
  ["#player-options", 0.5, 0.02],
  ["#show-settings", -0.07, 0.5],
  ["footer", 0.5, 0.5],
];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, colorScheme: "dark", deviceScaleFactor: 2 });
await page.addInitScript({ path: join(ui, "fake-tauri.js") });
await page.goto(pathToFileURL(join(repo, "ui/index.html")).href);
await page.waitForSelector('#samples tr[data-index="24"]');
await page.evaluate(async () => {
  const invoke = window.__TAURI__.core.invoke;
  window.__attacksFor = (path) => (path.includes("Bass 1 ") ? [0.5, 1, 1.5] : []);
  const drums = (n, kind = "Kick") => `/lib/Drums/${kind} ${n}.wav`;
  const loops = (n) => `/lib/Loops/Bass ${n} 120BPM Am.wav`;
  const pads = (n) => `/lib/Pads/Pad ${n}.wav`;
  // A few top collections, two of them holding others, coloured.
  const made = {};
  for (const [name, parent, paths, color] of [
    ["drums", null, [], 1],
    ["punchy", "drums", [drums(1), drums(2), drums(3)], null],
    ["dry", "drums", [drums(1), drums(4), drums(2, "Snare")], null],
    ["track-12", null, [drums(1), drums(3), loops(1)], 2],
    ["drops", "track-12", [loops(1), loops(2)], null],
    ["warm", null, [loops(1), loops(2), pads(1), pads(2)], 3],
    ["dub", null, [loops(1), loops(2)], null],
  ]) {
    const id = await invoke("create_collection", { name, parent: parent && made[parent] });
    made[name] = id;
    if (paths.length) await invoke("add_to_collection", { collection: id, paths });
    if (color) await invoke("set_collection_color", { collection: id, color });
  }
  await invoke("set_favorite", { paths: [drums(1), "/lib/Loops/Bass 1 120BPM Am.wav"], favorite: true });
  window.__emit("library-changed", null);
  // The collections are not asked again on a change of the library.
  await loadCollections();
});
await page.waitForSelector("#collection-list li >> nth=6");
await page.locator("#autoplay").uncheck();
await page.evaluate(() => document.fonts.ready);
const settle = () => page.waitForTimeout(350);
const shot = async (name, clip) => {
  await settle();
  await page.screenshot({ path: join(out, `${name}.png`), animations: "disabled", ...(clip ? { clip } : {}) });
  console.log(name);
};
const boxOf = async (selector, pad = 8) => {
  const box = await page.locator(selector).first().boundingBox();
  return { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + 2 * pad, height: box.height + 2 * pad };
};
const row = (index) => page.locator(`#samples tr[data-index="${index}"] td.name`);

// 1. The whole window, a loop selected, its regions shown; drums folded, so
// that the left column shows its Type and Format sections.
await page.locator('#collection-list li:has-text("drums") .fold').first().click();
await row(24).click();
await page.waitForSelector("#wave-marks i");
// The selected row in the middle of the list, the kicks above it in sight.
await page.locator("#list").evaluate((list) => (list.scrollTop = 26 * 15));
await settle();
await page.evaluate((places) => {
  const layer = document.createElement("div");
  layer.id = "doc-badges";
  layer.style.cssText = "position:fixed;inset:0;z-index:1000;pointer-events:none";
  places.forEach(([selector, fx, fy], index) => {
    const target = document.querySelector(selector);
    if (!target) return;
    const box = target.getBoundingClientRect();
    const badge = document.createElement("span");
    badge.textContent = index + 1;
    badge.style.cssText =
      `position:absolute;left:${box.left + box.width * fx - 15}px;top:${box.top + box.height * fy - 15}px;` +
      "width:30px;height:30px;border-radius:50%;background:#f5a524;color:#17181b;border:2px solid #fff;" +
      "font:700 16px/30px Geist,sans-serif;text-align:center;box-shadow:0 2px 6px rgb(0 0 0 / 60%)";
    layer.append(badge);
  });
  document.body.append(layer);
}, badges);
await shot("interface");
await page.evaluate(() => document.getElementById("doc-badges").remove());

// 2. Regions chosen on the waveform, in the playback bar. Autoplay off, they
// would be chosen in silence.
await page.locator("#autoplay").check();
const wave = await page.locator("#wave").boundingBox();
await page.mouse.move(wave.x + wave.width * 0.3, wave.y + 20);
await page.mouse.down();
await page.mouse.move(wave.x + wave.width * 0.6, wave.y + 20, { steps: 4 });
await page.mouse.up();
await page.evaluate(() => {
  const id = window.__calls.filter((call) => call.command === "play").at(-1).args.id;
  window.__emit("playback-position", { id, seconds: 0.85 });
});
await shot("regions", await boxOf("#player", 0));
await page.keyboard.press("Escape");
await page.locator("#autoplay").uncheck();

// 3. The collections listed under the search box, on one line (dub left out
// for it, then made again), after a tempo filter: the box and the list
// only, 650 px wide at most, the site showing it in a column.
await page.evaluate(async () => {
  const invoke = window.__TAURI__.core.invoke;
  const id = (await invoke("collections")).find((c) => c.name === "dub").id;
  await invoke("delete_collection", { collection: id });
  await loadCollections();
});
await page.locator("#search").fill("bpm:118-124 #");
await page.waitForSelector("#search-collections:not([hidden])");
const field = await page.locator("#search").boundingBox();
const offered = await page.locator("#search-collections").boundingBox();
// The bar behind would show at the edge, its text cut.
await page.evaluate(() => { document.getElementById("context-bar").style.visibility = "hidden"; });
await shot("search-collections", { x: field.x - 7, y: field.y - 7, width: Math.min(650, field.width + 14), height: offered.y + offered.height + 4 - (field.y - 7) });
await page.evaluate(() => { document.getElementById("context-bar").style.visibility = ""; });
await page.locator("#search").fill("");
await page.evaluate(async () => {
  const invoke = window.__TAURI__.core.invoke;
  const id = await invoke("create_collection", { name: "dub" });
  await invoke("add_to_collection", { collection: id, paths: ["/lib/Loops/Bass 1 120BPM Am.wav", "/lib/Loops/Bass 2 120BPM Am.wav"] });
  window.__emit("library-changed", null);
  await loadCollections();
});
await page.waitForTimeout(300);

// 4. The left column, down to the folders: drums folded, track-12 holding
// drops, dub and warm left out for it then made again.
const leftOut = await page.evaluate(async () => {
  const invoke = window.__TAURI__.core.invoke;
  const all = await invoke("collections");
  const gone = [];
  for (const name of ["dub", "warm"]) {
    const id = all.find((c) => c.name === name).id;
    gone.push({ name, color: all.find((c) => c.name === name).color_id });
    await invoke("delete_collection", { collection: id });
  }
  await loadCollections();
  return gone;
});
await page.waitForTimeout(300);
const column = await boxOf("#collections", 0);
const folders = await page.locator("#folder-tree").boundingBox();
await shot("left-column", { ...column, height: folders.y + folders.height + 16 - column.y });
await page.evaluate(async (gone) => {
  const invoke = window.__TAURI__.core.invoke;
  const bass = ["/lib/Loops/Bass 1 120BPM Am.wav", "/lib/Loops/Bass 2 120BPM Am.wav"];
  const pads = ["/lib/Pads/Pad 1.wav", "/lib/Pads/Pad 2.wav"];
  for (const { name, color } of gone) {
    const id = await invoke("create_collection", { name });
    await invoke("add_to_collection", { collection: id, paths: name === "warm" ? [...bass, ...pads] : bass });
    if (color) await invoke("set_collection_color", { collection: id, color });
  }
  window.__emit("library-changed", null);
  await loadCollections();
}, leftOut);
await page.waitForTimeout(300);

// 5. The type picker.
await page.locator("#type-filter").click();
await page.waitForSelector("#type-picker:not([hidden])");
await page.locator("#type-families button").nth(2).hover();
await shot("type-picker", await boxOf("#type-picker", 12));
await page.keyboard.press("Escape");

// 6. Similar, and what it compares by.
await row(2).click();
await page.locator("#list").focus();
await page.keyboard.press("s");
await page.waitForSelector("#similar-trail:not([hidden])");
await page.waitForSelector("#weights:not([hidden])");
await page.locator('input[data-weight="attack"]').fill("160");
await page.locator('input[data-weight="length"]').fill("0");
await page.locator("#list").focus();
// The current row off the reference and its line, in silence (the arrow
// keys always play), autoplay left off for the next captures.
await page.locator("#autoplay").uncheck();
await row(2).click();
await shot("similar", { x: 0, y: 0, width: 1400, height: 430 });
await page.locator("#similar-trail .close").first().click();
await page.waitForTimeout(300);

// 7. Several samples selected: the inspector's batch edit.
await row(0).click();
await row(3).click({ modifiers: ["Shift"] });
// Down to the collections offered under the box.
const info = await boxOf("#info", 0);
const bar = await page.locator("#collection-bar").boundingBox();
const below = await page.locator("#collection-bar ~ *:visible").last().boundingBox().catch(() => null);
const end = Math.max(bar.y + bar.height, below ? below.y + below.height : 0);
await shot("inspector", { ...info, height: end + 24 - info.y });

// 8. Settings, Display.
await page.locator("#show-settings").click();
await shot("settings", await boxOf("#settings", 12));
await browser.close();
