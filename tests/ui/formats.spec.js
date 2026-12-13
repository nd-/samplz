// The left column's Format section: the files' extensions the library
// holds, each with its count, and `ext:` in the search box. Every count of
// the left column follows the list: each choice counts among the samples
// listed now, every filter applied.
const { test, expect, openFakeLibrary, NO_COUNT } = require("./helpers");

openFakeLibrary();

const formats = (page) => page.locator("#format-list li");

test.beforeEach(async ({ page }) => {
  // The fake library is all WAV: two MP3 and a REX2 added, one in capitals.
  await page.evaluate(() => {
    window.__library.add("/lib/Loops/Break 1.mp3");
    window.__library.add("/lib/Loops/Break 2.MP3");
    window.__library.add("/lib/Loops/Amen.rx2");
    window.__emit("library-changed", null);
  });
});

test("the formats the library holds, most first; a click shows one, again all", async ({ page }) => {
  await expect(page.getByRole("group", { name: "Formats" })).toBeVisible();
  await expect(formats(page).locator(".name")).toHaveText(["WAV", "MP3", "RX2"]);
  await expect(formats(page).locator(".count")).toHaveText(["50", "2", "1"]);

  const mp3 = page.getByRole("button", { name: /^MP3/ });
  await mp3.click();
  await expect(page.locator("#search")).toHaveValue("ext:mp3");
  await expect(page.locator("#status")).toHaveText("2 sample(s)");
  await expect(mp3).toHaveClass(/active/);
  await expect(mp3).toHaveAttribute("aria-pressed", "true");
  // Shown as a chip above the list, like any word of the search box.
  await expect(page.locator("#filter-chips .filter-chip")).toHaveText(["ext:mp3×"]);

  // Another one takes its place, the other words kept.
  await page.locator("#search").fill("amen ext:mp3");
  await page.getByRole("button", { name: /^RX2/ }).click();
  await expect(page.locator("#search")).toHaveValue("amen ext:rx2");
  await expect(page.locator("#status")).toHaveText("1 sample(s)");
  await expect(mp3).not.toHaveClass(/active/);

  // Again: taken out.
  await page.getByRole("button", { name: /^RX2/ }).click();
  await expect(page.locator("#search")).toHaveValue("amen");
});

test("a format typed in the search box is marked too", async ({ page }) => {
  await page.locator("#search").fill("ext:.WAV");
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  await expect(page.getByRole("button", { name: /^WAV/ })).toHaveAttribute("aria-pressed", "true");
});

test("a format is chosen with the keys", async ({ page }) => {
  const mp3 = page.getByRole("button", { name: /^MP3/ });
  await mp3.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#search")).toHaveValue("ext:mp3");
  await page.getByRole("button", { name: /^MP3/ }).focus();
  await page.keyboard.press("Space");
  await expect(page.locator("#search")).toHaveValue("");
});

test("the counts follow the list, a section's own filter included", async ({ page }) => {
  await page.evaluate(() => {
    // dusty inside fx, which counts its samples too.
    window.__library.collect("/lib/Loops/Break 1.mp3", "fx/dusty");
    window.__library.collect("/lib/Drums/Kick 1.wav", "dusty");
    // Added as copies of a kick: their type taken off, but one.
    window.__library.set("/lib/Loops/Break 1.mp3", { sound_type: "drums/break" });
    window.__library.set("/lib/Loops/Break 2.MP3", { sound_type: null });
    window.__library.set("/lib/Loops/Amen.rx2", { sound_type: null });
    window.__emit("library-changed", null);
  });
  const types = page.locator("#type-list li");
  const kept = page.locator("#collection-list li");
  await expect(types.locator(".count")).toHaveText(["13"]);
  await expect(kept.locator(".name")).toHaveText(["fx", "dusty"]);
  await expect(kept.locator(".count")).toHaveText(["2", "2"]);

  // MP3 only: every count among the MP3, the other formats' too, greyed
  // with a dash (NO_COUNT), still listed, in the order of their counts.
  await page.getByRole("button", { name: /^MP3/ }).click();
  await expect(page.locator("#status")).toHaveText("2 sample(s)");
  await expect(types.locator(".count")).toHaveText(["1"]);
  await expect(kept.locator(".count")).toHaveText(["1", "1"]);
  await expect(formats(page).locator(".name")).toHaveText(["MP3", "RX2", "WAV"]);
  await expect(formats(page).locator(".count")).toHaveText(["2", NO_COUNT, NO_COUNT]);
  await expect(page.getByRole("button", { name: /^WAV/ })).toHaveClass(/none/);
  await expect(page.getByRole("button", { name: /^MP3/ })).not.toHaveClass(/none/);

  // A type chosen: the other types too.
  await page.locator("#search").fill("");
  await types.filter({ hasText: "Drums" }).click();
  await expect(page.locator("#status")).toHaveText("13 sample(s)");
  await page.evaluate(() => {
    window.__library.set("/lib/Loops/Amen.rx2", { sound_type: "bass" });
    window.__emit("library-changed", null);
  });
  await expect(types.locator(".name")).toHaveText(["Drums", "Bass"]);
  await expect(types.locator(".count")).toHaveText(["13", NO_COUNT]);
  await expect(formats(page).locator(".count")).toHaveText(["12", "1", NO_COUNT]);
  await types.filter({ hasText: "Bass" }).click();
  await expect(types.locator(".count")).toHaveText([NO_COUNT, "1"]);

  // A collection searched: every count among the samples in it.
  await page.locator("#search").fill("#dusty");
  await expect(formats(page).locator(".count")).toHaveText(["1", "1", NO_COUNT]);
  await expect(types.locator(".count")).toHaveText(["2", NO_COUNT]);

  // Nothing searched: the whole library again.
  await page.locator("#search").fill("");
  await expect(formats(page).locator(".count")).toHaveText(["50", "2", "1"]);
  await expect(types.locator(".count")).toHaveText(["13", "1"]);
});

test("the counts follow the Library's view and the open folder", async ({ page }) => {
  await page.evaluate(() => {
    window.__library.collect("/lib/Loops/Break 1.mp3", "dusty");
    window.__emit("library-changed", null);
  });
  // Unsorted: the MP3 in a collection left out.
  await page.locator("#library-list li", { hasText: "Unsorted" }).click();
  await expect(formats(page).locator(".count")).toHaveText(["50", "1", "1"]);
  // A folder: the formats in it only.
  await page.locator("#library-list li", { hasText: "All samples" }).click();
  await page.locator("#folder-tree .twisty").first().click();
  await page.locator("#folder-tree .folder-row", { hasText: "Drums" }).click();
  await expect(formats(page).locator(".name")).toHaveText(["WAV", "MP3", "RX2"]);
  await expect(formats(page).locator(".count")).toHaveText(["24", NO_COUNT, NO_COUNT]);
});

test("the Library's views, the collections and the folders count among the samples listed", async ({ page }) => {
  await page.evaluate(async () => {
    const { invoke } = window.__TAURI__.core;
    const id = await invoke("create_collection", { name: "set" });
    await invoke("add_to_collection", { collection: id, paths: ["/lib/Drums/Kick 1.wav", "/lib/Pads/Pad 1.wav"] });
    await invoke("set_favorite", { paths: ["/lib/Drums/Kick 2.wav"], favorite: true });
    // Made behind the page's back: its list of collections read again.
    await loadCollections();
    window.__emit("library-changed", null);
  });
  const library = (name) => page.locator("#library-list li", { hasText: name }).locator(".count");
  const set = page.locator("#collection-list li", { hasText: "set" }).locator(".count");
  const folder = (name) => page.locator("#folder-tree .folder-row", { hasText: name }).first().locator(".count");
  await page.locator("#folder-tree .twisty").first().click();
  await expect(library("All samples")).toHaveText("53");
  await expect(set).toHaveText("2");

  await page.locator("#search").fill("kick");
  await expect(library("All samples")).toHaveText("12");
  await expect(library("Favorites")).toHaveText("1");
  await expect(set).toHaveText("1");
  await expect(folder("lib")).toHaveText("12");
  await expect(folder("Drums")).toHaveText("12");
  await expect(folder("Pads")).toHaveText(NO_COUNT);
  await expect(page.locator("#folder-tree .folder-row", { hasText: "Pads" })).toHaveClass(/none/);

  // A collection opened: every count among its samples.
  await page.locator("#collection-list li", { hasText: "set" }).click();
  await expect(page.locator("#status")).toHaveText("1 sample(s)");
  await expect(library("All samples")).toHaveText("1");
  await expect(library("Favorites")).toHaveText(NO_COUNT);
  await expect(folder("Drums")).toHaveText("1");
  await expect(formats(page).locator(".count")).toHaveText(["1", NO_COUNT, NO_COUNT]);

  // A folder opened: the same.
  await page.locator("#search").fill("");
  await page.locator("#folder-tree .folder-row", { hasText: "Pads" }).click();
  await expect(page.locator("#status")).toHaveText("13 sample(s)");
  await expect(set).toHaveText("1");
  await expect(folder("Drums")).toHaveText(NO_COUNT);
  await expect(library("All samples")).toHaveText("13");

  // A favorite added: counted at once, without a new search.
  await page.locator("#library-list li", { hasText: "All samples" }).click();
  await page.evaluate(async () => {
    await window.__TAURI__.core.invoke("set_favorite", { paths: ["/lib/Drums/Kick 3.wav"], favorite: true });
  });
  await page.locator("#samples tr", { hasText: "Kick 4.wav" }).locator("td.star").click();
  await expect(library("Favorites")).toHaveText("3");
});
