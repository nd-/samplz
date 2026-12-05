// Shared by the test files: the page opened on the fake library, and ways
// to look at it.
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { test, expect } = require("@playwright/test");

const pageUrl = pathToFileURL(path.join(__dirname, "../../ui/index.html")).href;

// Each test of the calling file starts on the page showing the fake library
// (50 samples), and ends with no error shown: every command the page used
// was answered. Called by each file: a module is loaded only once per
// worker, hooks registered at its loading would only reach the first file.
function openFakeLibrary() {
  // Errors the page's scripts threw, which the error box would not show
  // (one thrown while loading, a function called before its file ran).
  let scriptErrors = [];

  test.beforeEach(async ({ page }) => {
    scriptErrors = [];
    page.on("pageerror", (error) => scriptErrors.push(error.message));
    // Linux whatever the machine running the tests: on a Mac the page would
    // name the Mac's keys and the Finder. mac.spec.js sets the Mac after this,
    // hence `configurable`.
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "platform", {
        get: () => "Linux x86_64",
        configurable: true,
      });
    });
    await page.addInitScript({ path: path.join(__dirname, "fake-tauri.js") });
    // The columns shown, whatever the first launch's choice: the tests look
    // at all of them (columns.spec.js tries that choice), but Rate, Bits,
    // Size and Added, which columns.spec.js shows: with them the table no
    // longer fits the tests' window, and scrolls sideways.
    await page.addInitScript(() => {
      if (localStorage.getItem("hiddenColumns") === null && !sessionStorage.getItem("firstLaunch")) {
        localStorage.setItem("hiddenColumns", '["rate","bits","size","added"]');
      }
    });
    await page.goto(pageUrl);
    await expect(page.locator("#status")).toHaveText("50 sample(s)");
    // The other startup answers (colours, tags, collections) draw the rows
    // again when they come: a click landing meanwhile would be lost.
    await expect.poll(() => page.evaluate(() => window.__pending)).toBe(0);
  });

  test.afterEach(async ({ page }) => {
    await expect(page.locator("#error-box")).toBeHidden();
    expect(scriptErrors).toEqual([]);
  });
}

// Reloads the page with what it wrote to `localStorage`. Chromium passes a
// page's writes on to the browser behind its back, and under load the
// reloaded page sometimes found none of them (2 in 150, measured, even
// after a second page of the same origin had read them): a choice
// "remembered" was not. The page's storage is therefore written again,
// before its scripts run, once: a later reload finds what the page wrote
// since.
let reloads = 0;

async function reload(page) {
  const entries = await page.evaluate(() => Object.entries(localStorage));
  reloads += 1;
  await page.addInitScript(
    ({ token, entries }) => {
      if (sessionStorage.getItem(token)) return;
      sessionStorage.setItem(token, "1");
      localStorage.clear();
      for (const [key, value] of entries) localStorage.setItem(key, value);
    },
    { token: `restored-${reloads}`, entries },
  );
  await page.reload();
}

// The commands the page sent, by name.
async function calls(page, command) {
  const all = await page.evaluate(() => window.__calls);
  return all.filter((call) => call.command === command).map((call) => call.args);
}

const row = (page, index) => page.locator(`#samples tr[data-index="${index}"]`);
const name = (page, index) => row(page, index).locator("td.name");

// Types the tempo to play at on the BPM knob, as the keys do: it has no box.
async function typeTempo(page, tempo) {
  await page.locator("#bpm-knob").focus();
  await page.keyboard.type(tempo);
  await page.keyboard.press("Enter");
}

// What the left column shows for a count of 0, read from the page's own
// code, so that the tests follow it when it changes.
const NO_COUNT = JSON.parse(
  /const NO_COUNT = (".*?");/.exec(require("node:fs").readFileSync(path.join(__dirname, "../../ui/base.js"), "utf8"))[1],
);

module.exports = { test, expect, openFakeLibrary, calls, row, name, reload, typeTempo, NO_COUNT };
