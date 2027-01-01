// The real app, in WebKitGTK, with its Rust side: what the interface's tests
// in Chromium cannot see. Each test starts an app of its own (see
// webdriver.mjs). Run with `node --test tests/app` on Linux, where
// tauri-driver and WebKitWebDriver are installed, with a display.

import assert from "node:assert/strict";
import { describe, test as nodeTest } from "node:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, renameSync, statSync } from "node:fs";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { startApp, writeWav } from "./webdriver.mjs";

const ENTER = "";
// node:test runs a file's top-level tests one after another: they are
// gathered here and run at the end of the file in a suite starting
// SAMPLZ_APP_TESTS apps at once (4 by default).
const tests = [];
const test = (...args) => tests.push(args);

const row = (index) =>`#samples tr[data-index="${index}"]`;
const statusText = 'return document.getElementById("status").textContent';

// Each test gets a fresh app, stopped and deleted afterwards. `options`:
// node:test's (`skip`).
function withApp(name, body, options = {}) {
  test(name, options, async () => {
    const app = await startApp();
    try {
      await body(app);
    } finally {
      await app.close();
    }
  });
}

withApp("the page loads every script and lists the library", async (app) => {
  const scripts = await app.run(
    "return [...document.scripts].map((script) => script.getAttribute('src'))",
  );
  assert.deepEqual(scripts, [
    "theme.js",
    "base.js",
    "list.js",
    "details.js",
    "player.js",
    "library.js",
    "collections.js",
    "tree.js",
    "menus.js",
    "keys.js",
    "similar.js",
    "cells.js",
    "settings.js",
    "updates.js",
    "main.js",
  ]);
  // The last file's functions are there: every file ran.
  assert.equal(await app.run("return typeof renderSettings"), "function");
  const names = await app.run(
    "return [...document.querySelectorAll('#samples tr[data-index] td.name')].map((td) => td.textContent)",
  );
  assert.deepEqual(names, ["Bass Loop 120BPM Am.wav", "Kick 01.wav", "Snare 02.wav"]);
  // Worked out by Rust from the name: tempo, key, loop.
  assert.equal(await app.run(`return document.querySelector('${row(0)} td.bpm').textContent`), "120");
  assert.equal(await app.run(`return document.querySelector('${row(0)} td.key').textContent`), "Am");
});

withApp("S lists the samples sounding like the current one, measured by Rust", async (app) => {
  const pressS = () =>
    app.run('document.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true }))');
  await app.click("#autoplay");
  await app.click(`${row(1)} td.name`);
  await pressS();
  await app.waitFor(statusText, "Sounds like Kick 01.wav: 2 sample(s), nearest first");
  assert.equal(await app.run(`return document.querySelector('${row(0)} td.name').textContent`), "Kick 01.wav");
  assert.equal(await app.run(`return document.querySelector('${row(0)} td.distance').textContent`), "reference");
  // A distance worked out by Rust from the timbres the background pass measured.
  assert.match(await app.run(`return document.querySelector('${row(1)} td.distance').title`), /^Distance \d+\.\d\d /);
  assert.match(await app.run(`return document.querySelector('${row(1)} td.distance').textContent`), /^\d+ %$/);
  // S on the reference: back to the list.
  await pressS();
  await app.waitFor(statusText, "3 sample(s)");
});

withApp("a search goes through Rust's search language", async (app) => {
  await app.type("#search", "bpm:118-124");
  await app.waitFor(statusText, "1 sample(s)");
  await app.run('const box = document.getElementById("search"); box.value = ""; box.dispatchEvent(new Event("input"));');
  await app.type("#search", "snare");
  // The status already said 1 sample: the row tells the new answer came.
  await app.waitFor(
    `return document.querySelector('${row(0)} td.name').textContent`,
    "Snare 02.wav",
  );
  assert.equal(await app.run(statusText), "1 sample(s)");
});

withApp("collections typed in the page reach the database", async (app) => {
  await app.click("#autoplay");
  await app.click(`${row(1)} td.name`);
  await app.type("#collection-input", `Drums/Kicks dry${ENTER}`);
  await app.waitFor(
    'return [...document.querySelectorAll("#collection-bar .held-chip")].map((chip) => chip.firstChild.textContent)',
    ["drums › kicks", "dry"],
  );
  // The command line, on the same database, sees them, one inside another.
  assert.deepEqual(app.cli("collections"), [
    { name: "drums", path: "drums", count: 1 },
    { name: "dry", path: "dry", count: 1 },
    { name: "kicks", path: "drums/kicks", count: 1 },
  ]);
});

withApp("the selected sample's waveform is computed by Rust", async (app) => {
  await app.click("#autoplay");
  await app.click(`${row(0)} td.name`);
  // Two seconds of sound: brought down to 1024 points.
  await app.waitFor("return peaks.length", 1024);
  const loudest = await app.run("return Math.max(...peaks.map(([low, high]) => Math.max(-low, high)))");
  assert.ok(loudest > 0.2 && loudest < 0.3, `peak ${loudest}`);
});

/// Notes each state of the play button: a sound of half a second is over
/// between two looks at it on a busy machine.
const notePlayed =
  'const play = document.getElementById("play"); window.__played = []; new MutationObserver(() => window.__played.push(play.textContent)).observe(play, { childList: true, characterData: true, subtree: true });';
const played = 'return window.__played.includes("⏸") && window.__played.at(-1) === "▶"';

withApp("a sample played reaches its end through the audio thread", async (app) => {
  // Silent: the test plays nothing aloud.
  await app.run('const v = document.getElementById("volume"); v.value = 0; v.dispatchEvent(new Event("input"));');
  await app.run(notePlayed);
  await app.click(`${row(1)} td.name`);
  // Half a second of sound: the end comes back from Rust.
  await app.waitFor(played, true);
  assert.equal(await app.run(statusText), "3 sample(s)");
});

withApp("a sample plays through the audio device chosen, one of PulseAudio's", async (app) => {
  await app.run('const v = document.getElementById("volume"); v.value = 0; v.dispatchEvent(new Event("input"));');
  await app.waitFor('return document.getElementById("audio-driver").options.length', 4);
  await app.run('const o = document.getElementById("audio-driver"); o.value = "pulseaudio"; o.dispatchEvent(new Event("change"));');
  await app.waitFor('return document.getElementById("audio-device").options.length > 1', true);
  await app.run('const o = document.getElementById("audio-device"); o.selectedIndex = 1; o.dispatchEvent(new Event("change"));');
  await app.run(notePlayed);
  await app.click(`${row(1)} td.name`);
  await app.waitFor(played, true);
  assert.equal(await app.run('return document.getElementById("error-box").hidden'), true);
});

withApp("the debug information counts the library and names nothing of it", async (app) => {
  await app.click("#show-settings");
  await app.click("#tab-about");
  await app.click("#about-debug");
  await app.waitFor('return document.getElementById("debug").hidden', false);
  const text = await app.run('return document.getElementById("debug-text").value');
  assert.match(text, /^samplz \d+\.\d+\.\d+ \(/);
  assert.match(text, /^Library: 3 samples \(wav 3\)/m);
  assert.match(text, /^Audio: Automatic driver/m);
  const personal = [homedir(), userInfo().username, hostname(), tmpdir(), "samplz-app-", "Kick", "Bass"];
  for (const name of personal) assert.ok(!text.includes(name), `${name} in:\n${text}`);
  if (process.env.SAMPLZ_SHOW_REPORT) console.log(text);
});

withApp("a region of the waveform plays alone and ends where it does, in the audio thread", async (app) => {
  await app.run('const v = document.getElementById("volume"); v.value = 0; v.dispatchEvent(new Event("input"));');
  await app.click("#autoplay");
  // The bass loop's two seconds: a steady tone, which Rust measures as one
  // region.
  await app.click(`${row(0)} td.name`);
  await app.waitFor("return peaks.length", 1024);
  await app.waitFor("return attacks.path === samples[selected].path", true);
  assert.deepEqual(await app.run("return attacks.seconds"), []);
  await app.run(notePlayed);
  // Cut in two by hand, the second half played: from 1 s to 1.4 s.
  await app.run(
    "attacks = { path: samples[selected].path, seconds: [1, 1.4] }; window.__farthest = 0; setInterval(() => { window.__farthest = Math.max(window.__farthest, lastPosition?.seconds ?? 0); }, 10); chooseRegions(1, 1); playChosen();",
  );
  // Ended by itself, before the sample's own end and never past the region's.
  await app.waitFor(played, true);
  const farthest = await app.run("return window.__farthest");
  assert.ok(farthest >= 1 && farthest <= 1.45, `went to ${farthest} s`);
});

withApp("Loop switched while a sound plays: it goes on, round again, then ends", async (app) => {
  await app.run('const v = document.getElementById("volume"); v.value = 0; v.dispatchEvent(new Event("input"));');
  const seconds = "(lastPosition?.seconds ?? 0)";
  // The bass loop's two seconds, played once.
  await app.click(`${row(0)} td.name`);
  await app.waitFor(`return ${seconds} > 0.5`, true);
  await app.click("#loop");
  // Not started again: the position goes on from where it was.
  const after = await app.run(`return ${seconds}`);
  assert.ok(after > 0.5, `at ${after} s`);
  await app.waitFor(`return ${seconds} > 1.5`, true);
  // Round again past its end, the position back at the start.
  await app.waitFor(`return ${seconds} < 1`, true, 3_000);
  assert.equal(await app.run('return document.getElementById("play").textContent'), "⏸");
  // Unchecked: the round playing ends, and so does the sound.
  await app.click("#loop");
  await app.waitFor('return document.getElementById("play").textContent', "▶", 4_000);
});

test("a sample app's folder found by Rust is offered at launch, added, and not offered again", async () => {
  const app = await startApp({ documents: ["MPC"] });
  try {
    const open = 'return document.getElementById("found-folders").open';
    await app.waitFor(open, true);
    const offered = await app.run(
      'return [...document.querySelectorAll("#found-list label")].map((label) => label.textContent)',
    );
    assert.equal(offered.length, 1);
    assert.match(offered[0], /^Akai MPC.*\/Documents\/MPC$/);
    await app.click("#found-add");
    await app.waitFor("return samples.length", 4);
    assert.equal(app.cli("folders").length, 2);
    // Followed now: nothing left to offer.
    await app.restart();
    await app.waitFor("return samples.length", 4);
    assert.equal(await app.run(open), false);
    assert.deepEqual(await app.run('return invoke("sample_folders")'), []);
  } finally {
    await app.close();
  }
});

withApp("a folder unticked in the Folders window leaves its samples out, in the app and the CLI", async (app) => {
  await app.click("#show-folders");
  const box = "#folder-list li input[type=checkbox]";
  // The window opens before its list is filled.
  await app.waitFor(`return document.querySelector("${box}")?.checked`, true);
  await app.click(box);
  await app.waitFor("return samples.length", 0);
  assert.equal(app.cli("list").length, 0);
  // Still a scanned folder, its samples counted.
  assert.deepEqual(
    app.cli("folders").map((folder) => [folder.samples, folder.enabled]),
    [[3, false]],
  );
  await app.click(box);
  await app.waitFor("return samples.length", 3);
  assert.equal(app.cli("list").length, 3);
});

withApp("a scanned folder renamed is located, its collections kept, and followed again", async (app) => {
  // The system's folder chooser is out of WebDriver's reach: the command
  // itself, as the page sends it.
  app.cli("add", join(app.samples, "Kick 01.wav"), "drums");
  const moved = join(app.dir, "Renamed");
  renameSync(app.samples, moved);
  await app.waitFor('return invoke("folders").then((all) => all[0].found)', false);
  assert.deepEqual(await app.run('return invoke("renamed_folders")'), [{ folder: app.samples, to: moved }]);
  const located = await app.run(
    `return invoke("locate_folder", { folder: ${JSON.stringify(app.samples)}, to: ${JSON.stringify(moved)} })`,
  );
  assert.deepEqual(located, { folder: moved, found: 3, missing: 0 });
  assert.deepEqual(
    app.cli("search", "#drums").map((sample) => sample.path),
    [join(moved, "Kick 01.wav")],
  );
  // Followed where it now is, a change seen live.
  renameSync(join(moved, "Kick 01.wav"), join(moved, "Kick 02.wav"));
  await app.waitFor("return samples.some((sample) => sample.path.endsWith('/Renamed/Kick 02.wav'))", true);
  assert.equal(app.cli("search", "#drums").length, 1);
  await app.restart();
  await app.waitFor("return samples.length", 3);
  assert.equal(app.cli("folders")[0].found, true);
});

withApp("what is renamed while the app is closed keeps its collections", async (app) => {
  const deep = join(app.samples, "Deep");
  mkdirSync(deep);
  writeWav(join(deep, "Tom 03.wav"), 1);
  await app.waitFor("return samples.length", 4);
  await app.settled();
  app.cli("add", join(deep, "Tom 03.wav"), "toms");
  app.cli("add", join(app.samples, "Bass Loop 120BPM Am.wav"), "bass");
  const [zulu, bass] = [join(app.samples, "Zulu"), join(app.samples, "Bass dry.wav")];
  await app.restart(() => {
    renameSync(deep, zulu);
    renameSync(join(app.samples, "Bass Loop 120BPM Am.wav"), bass);
  });
  const held = (name) => app.cli("search", `#${name}`).map((sample) => sample.path);
  await app.waitFor("return samples.some((sample) => sample.path.endsWith('/Zulu/Tom 03.wav'))", true);
  assert.deepEqual([held("toms"), held("bass")], [[join(zulu, "Tom 03.wav")], [bass]]);
  assert.equal(await app.run("return samples.length"), 4);
});

withApp("samples exported are copied by Rust, the originals kept, nothing twice", async (app) => {
  // The system's folder chooser is out of WebDriver's reach: the command
  // itself, as the page sends it.
  const out = join(app.dir, "out");
  mkdirSync(out);
  const exportAll = `return invoke("export_samples", { paths: samples.map((sample) => sample.path), folder: ${JSON.stringify(out)} })`;
  const first = await app.run(exportAll);
  assert.deepEqual([first.copied, first.already, first.failed], [3, 0, 0]);
  assert.deepEqual(readdirSync(out).sort(), ["Bass Loop 120BPM Am.wav", "Kick 01.wav", "Snare 02.wav"]);
  assert.ok(existsSync(join(app.samples, "Kick 01.wav")));
  const again = await app.run(exportAll);
  assert.deepEqual([again.copied, again.already, again.failed], [0, 3, 0]);
  // Only samples of the library: any other file is refused.
  const other = await app.run(
    `return invoke("export_samples", { paths: ["/etc/hostname"], folder: ${JSON.stringify(out)} })`,
  );
  assert.deepEqual([other.copied, other.failed], [0, 1]);
  assert.match(other.first_failure, /not a sample of the library/);
  assert.equal(existsSync(join(out, "hostname")), false);
});

withApp("the rows' columns line up with the header in WebKitGTK", async (app) => {
  // The header is a table of its own: each of its cells must sit right
  // above the cells of the rows (a `<col>` WebKit sized otherwise would
  // shift them). Every column shown, not only those of the first launch.
  await app.run("hiddenColumns.clear(); hiddenColumnsChanged();");
  const offsets = await app.run(`
    const heads = [...document.querySelectorAll("#list-head th")].filter((th) => !th.hidden);
    const cells = [...document.querySelector('${row(0)}').children];
    return heads.map((th, i) => {
      const a = th.getBoundingClientRect();
      const b = cells[i].getBoundingClientRect();
      return [th.dataset.sort ?? "", Math.round(a.left - b.left), Math.round(a.width - b.width)];
    });`);
  assert.ok(offsets.length > 10, `${offsets.length} columns`);
  for (const [column, left, width] of offsets) {
    assert.ok(Math.abs(left) <= 1 && Math.abs(width) <= 1, `${column}: ${left}, ${width}`);
  }
});

// The names in the list, in its order.
const names = "return [...document.querySelectorAll('#samples tr[data-index] td.name')].map((td) => td.textContent)";
const selectedNames =
  "return [...document.querySelectorAll('#samples tr.selected td.name')].map((td) => td.textContent)";

withApp("a sample added, renamed or deleted on disk follows in the list", async (app) => {
  await app.click("#autoplay");
  await app.click(`${row(1)} td.name`);
  // Added while the app is open: in the list after the watcher's second of
  // grouping, the selection kept.
  writeWav(join(app.samples, "Clap 03.wav"), 0.5);
  await app.waitFor(names, ["Bass Loop 120BPM Am.wav", "Clap 03.wav", "Kick 01.wav", "Snare 02.wav"]);
  assert.deepEqual(await app.run(selectedNames), ["Kick 01.wav"]);
  await app.settled();

  // Renamed: the same sample, its collections kept.
  await app.click(`${row(1)} td.name`);
  await app.type("#collection-input", `clap${ENTER}`);
  await app.waitFor('return document.querySelectorAll("#collection-bar .held-chip").length', 1);
  renameSync(join(app.samples, "Clap 03.wav"), join(app.samples, "Clap 04.wav"));
  await app.waitFor(names, ["Bass Loop 120BPM Am.wav", "Clap 04.wav", "Kick 01.wav", "Snare 02.wav"]);
  assert.deepEqual(app.cli("search", "#clap").map((sample) => sample.path.split("/").at(-1)), [
    "Clap 04.wav",
  ]);

  // Deleted: gone from the list.
  rmSync(join(app.samples, "Clap 04.wav"));
  await app.waitFor(names, ["Bass Loop 120BPM Am.wav", "Kick 01.wav", "Snare 02.wav"]);
});

withApp("a file renamed from the row menu, on disk and in the database", async (app) => {
  await app.click("#autoplay");
  await app.click(`${row(1)} td.name`);
  await app.type("#collection-input", `kick${ENTER}`);
  await app.waitFor('return document.querySelectorAll("#collection-bar .held-chip").length', 1);

  await app.menu(`${row(1)} td.name`, "Rename file");
  // The name without its extension, which is kept.
  assert.equal(await app.run('return document.querySelector("#context-menu input[title]").value'), "Kick 01");
  await app.clear("#context-menu input[title]");
  await app.type("#context-menu input[title]", `Kick dry${ENTER}`);
  await app.waitFor(names, ["Bass Loop 120BPM Am.wav", "Kick dry.wav", "Snare 02.wav"]);

  assert.ok(existsSync(join(app.samples, "Kick dry.wav")));
  assert.ok(!existsSync(join(app.samples, "Kick 01.wav")));
  // The same sample, still in its collection, and still selected.
  assert.deepEqual(app.cli("search", "#kick").map((sample) => sample.path.split("/").at(-1)), [
    "Kick dry.wav",
  ]);
  assert.deepEqual(await app.run(selectedNames), ["Kick dry.wav"]);
});

const ffmpegFound = spawnSync("ffmpeg", ["-version"]).status === 0;

withApp(
  "a sample converted by ffmpeg, the copy next to it in its collections",
  async (app) => {
    await app.click("#autoplay");
    await app.click(`${row(1)} td.name`);
    await app.type("#collection-input", `kick${ENTER}`);
    await app.waitFor('return document.querySelectorAll("#collection-bar .held-chip").length', 1);

    await app.menu(`${row(1)} td.name`, "Convert file(s)");
    await app.waitFor('return document.getElementById("convert").open', true);
    await app.run(
      'const format = document.getElementById("convert-format"); format.value = "flac"; format.dispatchEvent(new Event("change"));',
    );
    await app.click("#convert-go");
    await app.waitFor(names, ["Bass Loop 120BPM Am.wav", "Kick 01.flac", "Kick 01.wav", "Snare 02.wav"]);

    assert.ok(existsSync(join(app.samples, "Kick 01.flac")));
    assert.ok(existsSync(join(app.samples, "Kick 01.wav")), "the original is kept");
    const copy = app.cli("search", "#kick").find((sample) => sample.path.endsWith(".flac"));
    assert.equal(copy.codec, "flac");
  },
  { skip: !ffmpegFound && "ffmpeg is not installed" },
);

// The colour most drawn on the canvas of the waveform's part played (the
// accent), as `#rrggbb`.
const drawnColour = `
  const canvas = document.getElementById("wave-played");
  const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
  const counts = new Map();
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 255) continue;
    const hex = "#" + [0, 1, 2].map((c) => pixels[i + c].toString(16).padStart(2, "0")).join("");
    counts.set(hex, (counts.get(hex) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;`;

withApp("the waveform is drawn in the theme's colour", async (app) => {
  await app.click("#autoplay");
  await app.click(`${row(0)} td.name`);
  await app.waitFor("return peaks.length", 1024);
  // The System theme writes its colour as light-dark(), which a canvas
  // does not read: once drawn black. The accent, light or dark (style.css).
  const system = await app.run(drawnColour);
  assert.ok(["#a86a00", "#f2b54a"].includes(system), `System theme: ${system}`);

  await app.run(
    'const theme = document.getElementById("theme"); theme.value = "dark"; theme.dispatchEvent(new Event("change"));',
  );
  assert.equal(await app.run(drawnColour), "#f2b54a");
  await app.run(
    'const theme = document.getElementById("theme"); theme.value = "light"; theme.dispatchEvent(new Event("change"));',
  );
  assert.equal(await app.run(drawnColour), "#a86a00");
});

withApp("the scale zooms the web view, kept at the next launch; an accent colours the waveform", async (app) => {
  const zoom = "return Math.round((window.outerWidth / window.innerWidth) * 100)";
  const natural = await app.run(zoom);
  const ratio = await app.run("return window.devicePixelRatio");
  await app.run('const s = document.getElementById("scale"); s.value = "150"; s.dispatchEvent(new Event("change"));');
  await app.waitFor(zoom, Math.round(natural * 1.5));
  assert.equal(await app.run('return document.getElementById("error-box").hidden'), true);
  // The zoom is in the pixel ratio too: a drop's position, in physical
  // pixels, divided by it, is still where the page has its elements.
  assert.equal(await app.run("return window.devicePixelRatio"), ratio * 1.5);

  await app.restart();
  await app.waitFor(zoom, Math.round(natural * 1.5));
  assert.equal(await app.run('return document.getElementById("scale").value'), "150");

  // An accent is written `oklch(…)`, which the canvas gets as `#rrggbb`.
  const accent = await app.run('setAccent(255); return cssColor("--wave")');
  assert.match(accent, /^#[0-9a-f]{6}$/);
  const [red, , blue] = [1, 3, 5].map((at) => parseInt(accent.slice(at, at + 2), 16));
  assert.ok(blue > red, `a blue accent: ${accent}`);
});

withApp("the app's choices are found again at the next launch", async (app) => {
  await app.run(
    'const theme = document.getElementById("theme"); theme.value = "dark"; theme.dispatchEvent(new Event("change"));',
  );
  await app.run('const v = document.getElementById("volume"); v.value = 30; v.dispatchEvent(new Event("input"));');
  await app.click("#loop");
  // The Key column (shown at the first launch) hidden from the header's menu.
  await app.run(
    `document.querySelector("#list-head th").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 300, clientY: 100 }));
     [...document.querySelectorAll("#context-menu button")].find((b) => b.textContent.trim() === "✓Key").click();`,
  );
  await app.waitFor('return document.querySelector(\'th[data-sort="key"]\').hidden', true);

  await app.restart();
  assert.equal(await app.run("return document.documentElement.dataset.theme"), "dark");
  assert.equal(await app.run('return document.getElementById("volume").value'), "30");
  assert.equal(await app.run('return document.getElementById("loop").checked'), true);
  assert.equal(await app.run('return document.querySelector(\'th[data-sort="key"]\').hidden'), true);
  // Not the window's size: tauri-plugin-window-state saves it when Tauri
  // closes the window, which WebDriver cannot ask for (its own close goes
  // round Tauri, and the page may not close the window).
});

withApp("the background pass measures every sample's loudness by itself", async (app) => {
  // Nothing asked: the pass after startup computes the waveforms, measures
  // them and tells the page.
  await app.waitFor("return samples.every((sample) => sample.lufs !== null)", true, 20_000);
  const loudness = await app.run("return samples.map((sample) => sample.lufs)");
  // A tone at a quarter of full scale: about -16 LUFS.
  for (const lufs of loudness) assert.ok(lufs > -20 && lufs < -12, `${lufs} LUFS`);
  // The LUFS column is hidden at the first launch: shown.
  await app.run("hiddenColumns.delete('lufs'); hiddenColumnsChanged();");
  const shown = await app.run(
    `const column = [...document.querySelectorAll("#list-head th")].filter((th) => !th.hidden).findIndex((th) => th.dataset.sort === "lufs");
     return document.querySelector('${row(0)}').children[column].textContent`,
  );
  assert.equal(shown, loudness[0].toFixed(1));
  // The tone's RMS and crest factor: a sine at a quarter of full scale is
  // about -15 dBFS RMS, 3 dB under its peak.
  const levels = await app.run("return samples.map((sample) => [sample.rms_db, sample.crest_db])");
  for (const [rms, crest] of levels) {
    assert.ok(rms > -16 && rms < -14, `${rms} dBFS RMS`);
    assert.ok(Math.abs(crest - 3.01) < 0.1, `crest ${crest} dB`);
  }
  // Saved: nothing left for the command line to compute.
  const pass = app.cli("waveforms");
  assert.deepEqual([pass.computed, pass.up_to_date], [0, 3]);
});

withApp(
  "the regions chosen are cut by ffmpeg into a file of their own, the sample untouched",
  async (app) => {
    await app.click("#autoplay");
    await app.click(`${row(0)} td.name`);
    await app.waitFor("return attacks.path === samples[selected].path", true);
    // The native drag is out of WebDriver's reach: the file the page asks
    // for before it, as it asks.
    await app.run(
      "attacks = { path: samples[selected].path, seconds: [0.5, 1.25] }; chooseRegions(1, 1); window.__file = null; prepareRegionFile().then((file) => { window.__file = file; });",
    );
    await app.waitFor("return window.__file !== null", true);
    const file = await app.run("return window.__file");
    assert.match(file, /cache.samplz.regions.Bass Loop 120BPM Am 0\.500-1\.250\.wav$/);
    assert.ok(file.startsWith(app.dir), "in the test's own cache folder");
    // 0.75 s of 16-bit mono at 44.1 kHz, after its 44 bytes of header or so.
    const bytes = statSync(file).size;
    assert.ok(Math.abs(bytes - 0.75 * 44_100 * 2) < 200, `${bytes} bytes`);
    assert.equal(app.cli("list").length, 3);
    // Not one of the library's samples: refused.
    const refused = await app.run(
      'return invoke("region_file", { path: "/etc/hostname", start: 0, end: 1 }).then(() => "cut", () => "refused")',
    );
    assert.equal(refused, "refused");
  },
  { skip: !ffmpegFound && "ffmpeg is not installed" },
);

withApp("a folder added while the background pass runs is counted in its total at once", async (app) => {
  // Two folders of 500 samples each: the first one's pass lasts a few
  // seconds, the second is added meanwhile.
  for (const folder of ["first", "second"]) {
    mkdirSync(join(app.dir, folder));
    for (let i = 0; i < 500; i++) writeWav(join(app.dir, folder, `Hit ${i}.wav`), 0.3);
  }
  await app.run(
    "window.__totals = []; window.__TAURI__.event.listen('measure-progress', (event) => { window.__totals.push([event.payload.done, event.payload.total]); });",
  );
  const add = (folder) =>
    app.run(`return invoke("add_folder", { folder: ${JSON.stringify(join(app.dir, folder))} }).then((added) => added.samples)`);
  assert.equal(await add("first"), 500);
  // The pass tells its progress once it has lasted a second.
  await app.waitFor("return window.__totals.length > 0", true, 20_000);
  assert.equal(await add("second"), 500);
  // Before the first folder is done, the total holds the second one too.
  await app.waitFor("return window.__totals.some(([done, total]) => total > 900 && done < 500)", true, 20_000);
  // And the pass ends having measured them all, in one go.
  await app.waitFor("return window.__totals.some(([done, total]) => done === total && total > 900)", true, 120_000);
});

withApp("a folder removed or switched off while the background pass runs leaves its total at once", async (app) => {
  for (const folder of ["first", "second", "third"]) {
    mkdirSync(join(app.dir, folder));
    // Half a second: long enough for a loudness, which tells the measured ones.
    for (let i = 0; i < 500; i++) writeWav(join(app.dir, folder, `Hit ${i}.wav`), 0.5);
  }
  await app.run(
    "window.__totals = []; window.__TAURI__.event.listen('measure-progress', (event) => { window.__totals.push([event.payload.done, event.payload.total]); });",
  );
  const folder = (name) => JSON.stringify(join(app.dir, name));
  for (const name of ["first", "second", "third"]) {
    await app.run(`return invoke("add_folder", { folder: ${folder(name)} }).then(() => 1)`);
  }
  await app.waitFor("return window.__totals.some(([, total]) => total > 1400)", true, 20_000);
  // The third one removed, the second switched off: only the first is left
  // to measure, and the total says so before the pass ends.
  await app.run(`return invoke("remove_folder", { folder: ${folder("third")} })`);
  await app.waitFor("return window.__totals.at(-1)[1] < 1100 && window.__totals.at(-1)[0] < window.__totals.at(-1)[1]", true, 20_000);
  await app.run(`return invoke("set_folder_enabled", { folder: ${folder("second")}, enabled: false })`);
  await app.waitFor("return window.__totals.at(-1)[1] < 600", true, 20_000);
  // The pass ends there, without measuring what left.
  await app.waitFor("return window.__totals.at(-1)[0] === window.__totals.at(-1)[1]", true, 60_000);
  const measured = app.cli("list").filter((sample) => sample.lufs !== null).length;
  assert.equal(app.cli("list").length, 503);
  assert.equal(measured, 503);
});

describe("the real app", { concurrency: Number(process.env.SAMPLZ_APP_TESTS ?? 4) }, () => {
  for (const args of tests) nodeTest(...args);
});
