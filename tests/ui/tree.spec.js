// Folders, in the left column: the scanned folders as a tree, each folder
// with its count; one opened shows its samples and those below, as a
// collection would; used with the keys as a tree is.
const { test, expect, openFakeLibrary, calls, name, reload, NO_COUNT } = require("./helpers");

openFakeLibrary();

// In the fake library: /lib (Drums 24, Loops 13, Pads 13), and an unplugged
// disk's folder.
const tree = (page) => page.getByRole("tree", { name: "Folders" });
const folder = (page, label) => tree(page).getByRole("treeitem", { name: label });
const twisty = (page, label) => folder(page, label).locator(".twisty");
const status = (page) => page.locator("#status");
const lastSearch = async (page) => (await calls(page, "search")).at(-1);

test("the scanned folders, folded at first; unfolded, the folders below with their counts, remembered", async ({ page }) => {
  await expect(tree(page).getByRole("treeitem")).toHaveCount(2);
  await expect(folder(page, "lib 50 samples")).toHaveAttribute("aria-expanded", "false");
  await expect(folder(page, "lib 50 samples")).toHaveAttribute("aria-level", "1");
  // No sample: NO_COUNT shown, "no samples" said to screen readers.
  const oldDisk = folder(page, `Old disk not found ${NO_COUNT} no samples`.replace(/\s+/g, " "));
  await expect(oldDisk).toContainText("not found");
  await expect(oldDisk.locator(".count")).toHaveText(NO_COUNT);
  // Nothing below it: no arrow, nothing to unfold.
  await expect(folder(page, /^Old disk/)).not.toHaveAttribute("aria-expanded");

  await twisty(page, /^lib /).click();
  await expect(folder(page, /^lib /)).toHaveAttribute("aria-expanded", "true");
  await expect(tree(page).getByRole("treeitem")).toHaveCount(5);
  await expect(folder(page, "Drums 24 samples")).toHaveAttribute("aria-level", "2");
  await expect(folder(page, "Loops 13 samples")).toBeVisible();
  await expect(folder(page, "Pads 13 samples")).toBeVisible();
  // Unfolding opens nothing.
  await expect(status(page)).toHaveText("50 sample(s)");

  await reload(page);
  await expect(status(page)).toHaveText("50 sample(s)");
  await expect(folder(page, "Drums 24 samples")).toBeVisible();
  await twisty(page, /^lib /).click();
  await expect(tree(page).getByRole("treeitem")).toHaveCount(2);
});

test("a folder opened shows its samples and those below; a chip closes it; one view at a time", async ({ page }) => {
  await twisty(page, /^lib /).click();
  await folder(page, /^Loops /).click();
  await expect(status(page)).toHaveText("13 sample(s)");
  expect(await lastSearch(page)).toMatchObject({ folder: "/lib/Loops", collection: null });
  await expect(folder(page, /^Loops /)).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#library-list li.active")).toHaveCount(0);
  const chip = page.locator("#filter-chips .filter-chip.folder");
  await expect(chip).toContainText("Loops");
  await expect(chip).toHaveAttribute("title", "/lib/Loops");

  // The search box applies within it.
  await page.locator("#search").fill("Bass 13");
  await expect(status(page)).toHaveText("1 sample(s)");
  await page.locator("#search").fill("");

  // The scanned folder itself: everything below.
  await folder(page, /^lib /).locator(".name").click();
  await expect(status(page)).toHaveText("50 sample(s)");
  expect((await lastSearch(page)).folder).toBe("/lib");

  await page.locator("#filter-chips .filter-chip.folder button").click();
  await expect(tree(page).locator('[aria-selected="true"]')).toHaveCount(0);
  await expect(page.locator("#library-list li.active")).toHaveText(/All samples/);
  // No folder: none sent.
  expect(await lastSearch(page)).not.toHaveProperty("folder");

  // A view of the Library closes the folder.
  await folder(page, /^Pads /).click();
  await expect(status(page)).toHaveText("13 sample(s)");
  await page.locator("#library-list li", { hasText: "Favorites" }).click();
  await expect(tree(page).locator('[aria-selected="true"]')).toHaveCount(0);
  expect(await lastSearch(page)).toMatchObject({ favorites: true });
  expect(await lastSearch(page)).not.toHaveProperty("folder");
});

test("the tree is used with the keys, the list behind left alone", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await name(page, 3).click();
  // One folder only takes the focus from Tab.
  await expect(tree(page).locator('[tabindex="0"]')).toHaveCount(1);
  await folder(page, /^lib /).focus();
  await page.keyboard.press("ArrowRight");
  await expect(folder(page, /^lib /)).toHaveAttribute("aria-expanded", "true");
  await expect(folder(page, /^lib /)).toBeFocused();
  // → again goes in, ↓ to the next, End and Home to the ends.
  await page.keyboard.press("ArrowRight");
  await expect(folder(page, /^Drums /)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(folder(page, /^Loops /)).toBeFocused();
  await page.keyboard.press("End");
  await expect(folder(page, /^Old disk/)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(folder(page, /^lib /)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(folder(page, /^Loops /)).toBeFocused();
  await expect(tree(page).locator('[tabindex="0"]')).toHaveCount(1);

  // Enter opens it, the focus staying in the tree.
  await page.keyboard.press("Enter");
  await expect(status(page)).toHaveText("13 sample(s)");
  await expect(folder(page, /^Loops /)).toBeFocused();
  // ← goes to the folder above, then folds it.
  await page.keyboard.press("ArrowLeft");
  await expect(folder(page, /^lib /)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(folder(page, /^lib /)).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press(" ");
  await expect(status(page)).toHaveText("50 sample(s)");
  // None of these keys reached the list: nothing played.
  expect(await calls(page, "play")).toHaveLength(0);
});

test("folders holding nothing but one folder share a line, which opens the deepest", async ({ page }) => {
  await page.evaluate(() => {
    window.__library.add("/lib/Packs/Future Loops/Dub/a.wav");
    window.__library.add("/lib/Packs/Future Loops/Dub/b.wav");
    window.__library.add("/lib/Packs/Future Loops/Dub/Fills/c.wav");
    window.__emit("library-changed", null);
  });
  await expect(folder(page, "lib 53 samples")).toBeVisible();
  await twisty(page, /^lib /).click();
  const packs = folder(page, "Packs · Future Loops · Dub 3 samples");
  await expect(packs).toHaveAttribute("aria-level", "2");
  await packs.locator(".name").click();
  expect((await lastSearch(page)).folder).toBe("/lib/Packs/Future Loops/Dub");
  await expect(status(page)).toHaveText("3 sample(s)");
  // Dub holds samples of its own: Fills is a line below it.
  await twisty(page, /^Packs/).click();
  await expect(folder(page, "Fills 1 sample")).toHaveAttribute("aria-level", "3");

  // The open folder emptied on disk: back to the whole library.
  await page.evaluate(() => {
    for (const file of ["a.wav", "b.wav", "Fills/c.wav"]) window.__library.remove(`/lib/Packs/Future Loops/Dub/${file}`);
    window.__emit("library-changed", null);
  });
  await expect(status(page)).toHaveText("50 sample(s)");
  await expect(page.locator("#library-list li.active")).toHaveText(/All samples/);
});

test("a folder switched off is greyed and cannot be opened", async ({ page }) => {
  await page.evaluate(async () => {
    await window.__TAURI__.core.invoke("set_folder_enabled", { folder: "/lib", enabled: false });
    window.__emit("library-changed", null);
  });
  const lib = folder(page, "lib off");
  await expect(lib).toHaveAttribute("aria-disabled", "true");
  await expect(lib).toContainText("off");
  const searches = (await calls(page, "search")).length;
  // Playwright would wait for it to be enabled.
  await lib.click({ force: true });
  await expect(tree(page).locator('[aria-selected="true"]')).toHaveCount(0);
  expect(await calls(page, "search")).toHaveLength(searches);
});

test("Similar and the right-click menu work within a folder; the section folds", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await twisty(page, /^lib /).click();
  await folder(page, /^Drums /).click();
  await expect(status(page)).toHaveText("24 sample(s)");
  await name(page, 2).click();
  await page.locator("#list").focus();
  await page.keyboard.press("s");
  await expect.poll(async () => (await calls(page, "similar")).at(-1)).toMatchObject({
    paths: ["/lib/Drums/Kick 3.wav"],
    folder: "/lib/Drums",
  });
  await expect(status(page)).toContainText("23 sample(s)");

  await folder(page, /^Pads /).click({ button: "right" });
  const menu = page.locator("#context-menu");
  await expect(menu.locator("button")).toHaveText(["Show in file manager", "Export to…"]);
  await menu.locator("button", { hasText: "Show in file manager" }).click();
  expect((await calls(page, "reveal")).at(-1)).toEqual({ paths: ["/lib/Pads"] });
  // A right-click opens nothing in the list.
  await expect(folder(page, /^Drums /)).toHaveAttribute("aria-selected", "true");

  const toggle = page.getByRole("button", { name: "Hide the folders" });
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.click();
  await expect(tree(page)).toBeHidden();
  await reload(page);
  await expect(status(page)).toHaveText("50 sample(s)");
  await expect(tree(page)).toBeHidden();
  await page.getByRole("button", { name: "Show the folders" }).click();
  await expect(tree(page)).toBeVisible();
});

test("scanned folders named alike are told apart by the folders above them, in the tree and the chip", async ({ page }) => {
  await page.evaluate(async () => {
    for (const folder of ["/home/me/Splice/samples", "/home/me/Music/Samples", "/a/Packs/samples", "/b/Packs/samples"]) {
      await window.__TAURI__.core.invoke("add_folder", { folder });
    }
    await loadFolderTree();
  });
  await expect(folder(page, /^samples — Splice /)).toBeVisible();
  await expect(folder(page, /^Samples — Music /)).toBeVisible();
  // Their parents named alike too: one folder further up.
  await expect(folder(page, /^samples — a\/Packs /)).toBeVisible();
  await expect(folder(page, /^samples — b\/Packs /)).toBeVisible();
  // A name of its own keeps it alone.
  await expect(folder(page, /^lib /)).toBeVisible();
  await expect(folder(page, /^samples — Splice /).locator(".name")).toHaveAttribute("title", "/home/me/Splice/samples");

  await folder(page, /^samples — Splice /).click();
  await expect(page.locator("#filter-chips .filter-chip.folder")).toContainText("samples — Splice");
});
