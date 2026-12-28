// The folders of the library: the Folders window, removing a folder,
// adding one with "Add a folder", and the folders of sample apps offered.
const { test, expect, openFakeLibrary, calls, name, reload } = require("./helpers");

openFakeLibrary();

const dialog = (page) => page.locator("#folders");
const folders = (page) => page.locator("#folder-list li");
const folder = (page, path) => folders(page).filter({ hasText: path });
const asked = (page) => page.evaluate(() => window.__asked);
const set = (page, values) => page.evaluate((values) => Object.assign(window, values), values);

async function openFolders(page) {
  await page.locator("#show-folders").click();
  await expect(dialog(page)).toBeVisible();
}

test("the scanned folders, their samples, and a disk not found", async ({ page }) => {
  await openFolders(page);
  await expect(folders(page)).toHaveCount(2);
  await expect(folder(page, "/lib").locator(".count")).toHaveText("50 sample(s)");
  await expect(folder(page, "/Volumes/Old disk").locator(".missing")).toHaveText(" (not found)");
  await expect(folder(page, "/lib").locator(".missing")).toHaveCount(0);
});

test("a folder unticked leaves its samples out of the list, ticked again they are back", async ({ page }) => {
  await name(page, 0).click();
  await openFolders(page);
  const box = folder(page, "/lib").locator("input[type=checkbox]");
  await expect(box).toBeChecked();
  await box.uncheck();
  expect((await calls(page, "set_folder_enabled")).at(-1)).toEqual({ folder: "/lib", enabled: false });
  // Still listed, with its samples counted, and marked off.
  await expect(folder(page, "/lib")).toHaveClass(/off/);
  await expect(folder(page, "/lib").locator(".count")).toHaveText("50 sample(s)");
  await expect(folder(page, "/lib").locator("input[type=checkbox]")).not.toBeChecked();
  await expect(page.locator("#folders-status")).toHaveText("/lib: its 50 sample(s) are left out of the list.");
  await expect(page.locator("#samples tr[data-index]")).toHaveCount(0);
  // The sample playing left the list: its sound stops.
  expect(await calls(page, "stop")).toHaveLength(1);

  await folder(page, "/lib").locator("input[type=checkbox]").check();
  await expect(page.locator("#folders-status")).toHaveText("/lib: its 50 sample(s) are shown again.");
  await expect(folder(page, "/lib")).not.toHaveClass(/off/);
  await page.keyboard.press("Escape");
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
});

test("removing a folder is confirmed, its samples leave the list", async ({ page }) => {
  await openFolders(page);
  await set(page, { __answer: false });
  await folder(page, "/lib").locator("button").click();
  await expect.poll(() => asked(page)).toHaveLength(1);
  expect((await asked(page))[0]).toContain("Its 50 sample(s) leave the list. They stay in their collections");
  expect(await calls(page, "remove_folder")).toHaveLength(0);

  await set(page, { __answer: true });
  await folder(page, "/lib").locator("button").click();
  await expect(folder(page, "/lib")).toHaveCount(0);
  await expect(page.locator("#status")).toHaveText("Folder removed, 50 sample(s) hidden.");
  await expect(page.locator("#samples tr[data-index]")).toHaveCount(0);

  // The last one gone, the window says how to add one.
  await folder(page, "/Volumes/Old disk").getByRole("button", { name: "Remove" }).click();
  expect((await asked(page)).at(-1)).toContain("Renamed or moved? Use Locate… instead");
  await expect(folders(page)).toHaveText(["No folder yet: add one below, or drop it on the window."]);
});

const locate = (page) => dialog(page).getByRole("button", { name: "Locate… /Volumes/Old disk" });

test("a folder not found is located, its samples following it", async ({ page }) => {
  await page.evaluate(() => window.__library.add("/Volumes/Old disk/Drums/Rim.wav"));
  await openFolders(page);
  await expect(folder(page, "/lib").getByRole("button", { name: /Locate/ })).toHaveCount(0);
  await set(page, { __chosenFolder: "/Volumes/New disk" });
  // With the keys alone.
  await locate(page).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#folders-status")).toHaveText("/Volumes/New disk: 1 sample(s) found again.");
  expect(await calls(page, "locate_folder")).toEqual([{ folder: "/Volumes/Old disk", to: "/Volumes/New disk" }]);
  expect((await page.evaluate(() => window.__opened)).at(-1)).toMatchObject({ directory: true, defaultPath: "/Volumes/Old disk" });
  await expect(folder(page, "/Volumes/New disk").locator(".count")).toHaveText("1 sample(s)");
  await expect(folder(page, "/Volumes/New disk").locator(".missing")).toHaveCount(0);
  await expect(locate(page)).toHaveCount(0);
  await expect(page.locator("#add-folder")).toBeFocused();
});

test("a folder located at the wrong place says so, and can be tried again", async ({ page }) => {
  await openFolders(page);
  // The chooser cancelled: nothing asked.
  await locate(page).click();
  await expect.poll(() => page.evaluate(() => window.__opened.length)).toBe(1);
  expect(await calls(page, "locate_folder")).toHaveLength(0);

  await set(page, { __chosenFolder: "/lib" });
  await locate(page).click();
  await expect(page.locator("#folders-status")).toHaveText("Error: /lib is already in the library, or holds a folder that is");
  await expect(folder(page, "/Volumes/Old disk").locator(".missing")).toHaveCount(1);
  await expect(locate(page)).toBeEnabled();
  await expect(locate(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("#error-box")).toContainText("/lib is already in the library");
  await page.locator("#error-box button").click();
});

const RENAMED = { folder: "/Volumes/Old disk", to: "/Volumes/New disk" };

async function launchRenamed(page, answer) {
  await page.addInitScript(
    ([renamed, answer]) => {
      window.__renamed = [renamed];
      window.__answer = answer;
    },
    [RENAMED, answer],
  );
  await reload(page);
  await expect.poll(async () => (await calls(page, "renamed_folders")).length).toBeGreaterThan(0);
}

test("at launch, a folder that seems renamed is asked about, then followed", async ({ page }) => {
  await launchRenamed(page, true);
  await expect(page.locator("#status")).toHaveText("/Volumes/New disk: 0 sample(s) found again.");
  expect((await asked(page))[0]).toContain("/Volumes/Old disk is not found, but /Volumes/New disk holds its samples.");
  expect(await calls(page, "locate_folder")).toEqual([RENAMED]);
  // The question alone: the Folders window stays closed.
  await expect(dialog(page)).toBeHidden();
});

test("refused at launch, a new name is not asked about again, but still offered in the window", async ({ page }) => {
  await launchRenamed(page, false);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("declinedRenames"))).toContain("New disk");
  expect(await asked(page)).toHaveLength(1);
  await reload(page);
  await expect.poll(async () => (await calls(page, "renamed_folders")).length).toBe(1);
  await openFolders(page);
  await expect(folder(page, "/Volumes/Old disk").locator(".missing")).toHaveText(" (not found, renamed to New disk?)");
  expect(await asked(page)).toHaveLength(0);
  expect(await calls(page, "locate_folder")).toHaveLength(0);

  await dialog(page).getByRole("button", { name: "Use New disk" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#folders-status")).toHaveText("/Volumes/New disk: 0 sample(s) found again.");
  await expect(page.locator("#add-folder")).toBeFocused();
});

test("the list's keys are off while the window is open", async ({ page }) => {
  await openFolders(page);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press(" ");
  await expect(page.locator("#samples tr.selected")).toHaveCount(0);
  expect(await calls(page, "play")).toHaveLength(0);
  // Esc closes the window, and the keys work again.
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
  await name(page, 0).click();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("#samples tr.selected")).toHaveCount(1);
});

test("a press outside closes the window", async ({ page }) => {
  await openFolders(page);
  await page.mouse.click(5, 5);
  await expect(dialog(page)).toBeHidden();
});

test("a folder added is scanned, its progress shown", async ({ page }) => {
  await set(page, { __chosenFolder: "/new" });
  // The scan answers late: the progress can be seen meanwhile.
  await page.evaluate(() => {
    window.__delay = (command) => (command === "add_folder" ? 400 : 0);
  });
  // The button is in the Folders window, no longer in the header.
  await expect(page.locator("header #add-folder")).toHaveCount(0);
  await openFolders(page);
  await expect(page.locator("#add-folder")).toHaveText("Add a folder");
  await page.locator("#add-folder").click();
  // Told in the window too: its veil dims the status line behind.
  await expect(page.locator("#folders-status")).toHaveText("Scanning /new… 3 / 3");
  await expect(page.locator("#status")).toHaveText("Scanning /new… 3 / 3");
  await expect(page.locator("#add-folder")).toBeDisabled();
  // The list dimmed under a spinning wheel, the folder's name and the count.
  await expect(page.locator("#workspace")).toHaveAttribute("aria-busy", "true");
  await expect(page.locator("#scan-overlay")).toBeVisible();
  await expect(page.locator("#scan-overlay-name")).toHaveText("Scanning new…");
  await expect(page.locator("#scan-overlay-count")).toHaveText("3 / 3");
  await expect.poll(() => page.locator("#list").evaluate((list) => getComputedStyle(list).opacity)).toBe("0.35");

  await expect(page.locator("#folders-status")).toHaveText("3 sample(s) saved, 0 unreadable.");
  await expect(page.locator("#scan-overlay")).toBeHidden();
  await expect(page.locator("#workspace")).not.toHaveAttribute("aria-busy");
  await expect(page.locator("#status")).toHaveText("3 sample(s) saved, 0 unreadable.");
  await expect(page.locator("#scan-bar")).toBeHidden();
  await expect(page.locator("#add-folder")).toBeEnabled();
  // The window stays open, the new folder listed.
  await expect(folder(page, "/new").locator(".count")).toHaveText("3 sample(s)");
  // Opened again: the last scan's words are gone.
  await page.keyboard.press("Escape");
  await openFolders(page);
  await expect(page.locator("#folders-status")).toHaveText("");
});

test("a folder chooser cancelled scans nothing", async ({ page }) => {
  await openFolders(page);
  await page.locator("#add-folder").click();
  await expect(page.locator("#add-folder")).toBeEnabled();
  expect(await calls(page, "add_folder")).toHaveLength(0);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
});

const SPLICE = { source: "Splice", path: "/home/me/Splice/sounds" };
const ABLETON = { source: "Ableton Live", path: "/home/me/Music/Ableton/User Library" };
const found = (page) => page.locator("#found-folders");
const foundBox = (page, path) => found(page).locator("label").filter({ hasText: path }).locator("input");
const declined = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("declinedFolders")));

async function launchWith(page, sampleFolders, refused) {
  await page.addInitScript((sampleFolders) => {
    window.__sampleFolders = sampleFolders;
  }, sampleFolders);
  // Stored before the reload, which carries it over.
  if (refused) {
    await page.evaluate((refused) => localStorage.setItem("declinedFolders", JSON.stringify(refused)), refused);
  }
  await reload(page);
}

test("at launch, the sample folders found are offered, each with its box, all ticked", async ({ page }) => {
  await launchWith(page, [SPLICE, ABLETON]);
  await expect(found(page)).toBeVisible();
  await expect(found(page).locator("li")).toHaveCount(2);
  await expect(found(page).locator("li").first()).toContainText("Splice");
  await expect(foundBox(page, SPLICE.path)).toBeChecked();
  await expect(foundBox(page, ABLETON.path)).toBeChecked();
  await foundBox(page, ABLETON.path).uncheck();
  await page.locator("#found-add").click();
  await expect(found(page)).toBeHidden();
  await expect(page.locator("#status")).toHaveText("3 sample(s) saved, 0 unreadable.");
  expect((await calls(page, "add_folder")).map((call) => call.folder)).toEqual([SPLICE.path]);
  await expect.poll(() => declined(page)).toEqual([ABLETON.path]);
});

test("a folder refused is not offered again at launch, nor are the others after Not now", async ({ page }) => {
  await launchWith(page, [SPLICE, ABLETON], [ABLETON.path]);
  await expect(found(page).locator("li")).toHaveCount(1);
  await found(page).locator(".dialog-buttons button", { hasText: "Not now" }).click();
  await expect(found(page)).toBeHidden();
  expect(await calls(page, "add_folder")).toHaveLength(0);
  await expect.poll(() => declined(page)).toEqual([ABLETON.path, SPLICE.path]);
  // Nothing left to offer: no window at the next launch.
  await reload(page);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  await expect(found(page)).toBeHidden();
});

test("Detect sample folders offers again the folders refused, then lists the one added", async ({ page }) => {
  await launchWith(page, [SPLICE, ABLETON], [SPLICE.path, ABLETON.path]);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  await expect(found(page)).toBeHidden();
  await openFolders(page);
  await page.locator("#detect-folders").click();
  await expect(found(page).locator("li")).toHaveCount(2);
  await foundBox(page, SPLICE.path).uncheck();
  await page.locator("#found-add").click();
  await expect(folder(page, ABLETON.path)).toBeVisible();
  // Added: no longer refused, nor offered.
  await expect.poll(() => declined(page)).toEqual([SPLICE.path]);
  await page.locator("#detect-folders").click();
  await expect(found(page).locator("li")).toHaveCount(1);
  await found(page).locator(".close").click();
  await expect(found(page)).toBeHidden();
  await expect(dialog(page)).toBeVisible();
});

test("Detect sample folders says when there is none", async ({ page }) => {
  await openFolders(page);
  await page.locator("#detect-folders").click();
  await expect(page.locator("#folders-status")).toHaveText("No other sample folder found.");
  await expect(found(page)).toBeHidden();
});

test("nothing ticked, Add is as Not now", async ({ page }) => {
  await launchWith(page, [SPLICE]);
  await foundBox(page, SPLICE.path).uncheck();
  await page.locator("#found-add").click();
  await expect(found(page)).toBeHidden();
  expect(await calls(page, "add_folder")).toHaveLength(0);
  await expect.poll(() => declined(page)).toEqual([SPLICE.path]);
});
