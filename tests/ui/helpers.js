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
    // Every column shown, whatever the first launch's choice: the tests look
    // at all of them (columns.spec.js tries that choice).
    await page.addInitScript(() => {
      if (localStorage.getItem("hiddenColumns") === null && !sessionStorage.getItem("firstLaunch")) {
        localStorage.setItem("hiddenColumns", "[]");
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

// Reloads the page once the browser holds what it wrote to `localStorage`.
// Chromium passes a page's writes on to the browser behind its back: under
// load, a reload right after one lost it (6 times in 240, measured), and a
// choice "remembered" was not. A second page of the same origin reads what
// the browser holds; the reload waits until it matches.
const storageProbe = pathToFileURL(path.join(__dirname, "storage-probe.html")).href;

async function reload(page) {
  const entries = () => Object.entries(localStorage).sort(([a], [b]) => a.localeCompare(b));
  const wanted = JSON.stringify(await page.evaluate(entries));
  const probe = await page.context().newPage();
  try {
    await probe.goto(storageProbe);
    await expect.poll(async () => JSON.stringify(await probe.evaluate(entries))).toBe(wanted);
  } finally {
    await probe.close();
  }
  await page.reload();
}

// The commands the page sent, by name.
async function calls(page, command) {
  const all = await page.evaluate(() => window.__calls);
  return all.filter((call) => call.command === command).map((call) => call.args);
}

const row = (page, index) => page.locator(`#samples tr[data-index="${index}"]`);
const name = (page, index) => row(page, index).locator("td.name");

module.exports = { test, expect, openFakeLibrary, calls, row, name, reload };
