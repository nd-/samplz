// A new version of samplz: looked for at launch, unless switched off,
// shown in the header, its window, its installation and the restart; looked
// for from Settings › About. The updater plugin is faked (`window.__update`).
const { test, expect, openFakeLibrary, calls, reload } = require("./helpers");

openFakeLibrary();

const updateButton = (page) => page.locator("#update");
const updateWindow = (page) => page.getByRole("dialog", { name: /samplz 1\.1\.0 is out/ });

// The page loaded again, the updater then finding `update`.
async function launchWith(page, update) {
  await page.addInitScript((update) => (window.__update = update), update);
  await reload(page);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
}

test("looked for at launch: nothing new, nothing shown", async ({ page }) => {
  expect(await calls(page, "plugin:updater|check")).toHaveLength(1);
  await expect(updateButton(page)).toBeHidden();
});

test("a new version is told in the header, and its window says what changes", async ({ page }) => {
  await launchWith(page, { version: "1.1.0", body: "### Added\n\n- Something new." });
  await expect(updateButton(page)).toBeVisible();
  await expect(updateButton(page)).toHaveAccessibleName("Update to 1.1.0");
  await updateButton(page).click();
  await expect(updateWindow(page)).toBeVisible();
  await expect(page.locator("#update-current")).toHaveText("You have samplz 1.0.0.");
  await expect(page.getByRole("region", { name: "What changes" })).toContainText("Something new.");
  // Later: closed, nothing installed, the header still telling it.
  await page.getByRole("button", { name: "Later" }).last().click();
  await expect(updateWindow(page)).toBeHidden();
  expect(await calls(page, "plugin:updater|download_and_install")).toHaveLength(0);
  await expect(updateButton(page)).toBeVisible();
});

test("the notes keep the changelog's formatting", async ({ page }) => {
  const body = [
    "Thanks for the tests!",
    "",
    "### Added",
    "",
    "#### Library",
    "",
    "- A file (`kick.wav` to `kick.bak`) keeps **all** its collections,",
    "  even renamed.",
    "- Signed ([how](https://samplz.app/faq.html#rpm)).",
    "",
    "### Fixed",
    "",
    "- <img src=x onerror=alert(1)> stays text.",
  ].join("\n");
  await launchWith(page, { version: "1.1.0", body });
  await updateButton(page).click();
  const notes = page.getByRole("region", { name: "What changes" });
  await expect(notes.getByRole("heading", { level: 4 })).toHaveText(["Added", "Fixed"]);
  await expect(notes.getByRole("heading", { level: 5 })).toHaveText(["Library"]);
  await expect(notes.getByRole("paragraph")).toHaveText(["Thanks for the tests!"]);
  await expect(notes.getByRole("list")).toHaveCount(2);
  await expect(notes.getByRole("listitem")).toHaveText([
    "A file (kick.wav to kick.bak) keeps all its collections, even renamed.",
    "Signed (how (https://samplz.app/faq.html#rpm)).",
    "<img src=x onerror=alert(1)> stays text.",
  ]);
  await expect(notes.locator("code")).toHaveText(["kick.wav", "kick.bak"]);
  await expect(notes.locator("strong")).toHaveText("all");
  await expect(notes.locator("img")).toHaveCount(0);
});

test("Install and restart downloads, installs and starts the app again", async ({ page }) => {
  await launchWith(page, { version: "1.1.0" });
  await updateButton(page).click();
  // No notes: no empty box.
  await expect(page.locator("#update-notes")).toBeHidden();
  await page.getByRole("button", { name: "Install and restart" }).click();
  await expect(page.locator("#update-status")).toHaveText("Starting again…");
  await expect(page.locator("#update-progress")).toHaveAttribute("value", "1000");
  expect(await calls(page, "plugin:updater|download_and_install")).toHaveLength(1);
  expect(await calls(page, "plugin:process|restart")).toHaveLength(1);
});

test("an installation that fails is told, and can be tried again", async ({ page }) => {
  await launchWith(page, { version: "1.1.0" });
  await page.evaluate(() => (window.__installError = "the signature does not match"));
  await updateButton(page).click();
  await page.getByRole("button", { name: "Install and restart" }).click();
  await expect(page.locator("#error-text")).toHaveText(
    "The new version could not be installed: the signature does not match",
  );
  expect(await calls(page, "plugin:process|restart")).toHaveLength(0);
  await expect(updateWindow(page)).toBeHidden();
  await page.locator("#error-close").click();
  await page.evaluate(() => (window.__installError = null));
  await updateButton(page).click();
  await page.getByRole("button", { name: "Install and restart" }).click();
  expect(await calls(page, "plugin:process|restart")).toHaveLength(1);
});

test("switched off in Settings › Options, nothing is asked at launch", async ({ page }) => {
  await page.locator("#show-settings").click();
  await page.getByRole("tab", { name: "Options" }).click();
  const box = page.getByRole("checkbox", { name: /Look for a new version of samplz/ });
  await expect(box).toBeChecked();
  await box.uncheck();
  await launchWith(page, { version: "1.1.0" });
  expect(await calls(page, "plugin:updater|check")).toHaveLength(0);
  await expect(updateButton(page)).toBeHidden();
});

test("a failure at launch says nothing: the computer may be offline", async ({ page }) => {
  await page.addInitScript(() => (window.__updateError = "error sending request"));
  await reload(page);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  expect(await calls(page, "plugin:updater|check")).toHaveLength(1);
  await expect(page.locator("#error-box")).toBeHidden();
});

test("Check for updates, in Settings › About, tells what it found", async ({ page }) => {
  await page.locator("#show-settings").click();
  await page.getByRole("tab", { name: "About" }).click();
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(page.locator("#about-update")).toHaveText("samplz is up to date.");

  // A version out since: its window opens, over Settings.
  await page.evaluate(() => (window.__update = { version: "1.1.0" }));
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(updateWindow(page)).toBeVisible();
  await expect(updateButton(page)).toBeVisible();
  await expect(page.locator("#update-window .close")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(updateWindow(page)).toBeHidden();
  await expect(page.locator("#settings")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#settings")).toBeHidden();

  // No answer: told, since it was asked.
  await page.evaluate(() => (window.__updateError = "error sending request"));
  await page.locator("#show-settings").click();
  await page.getByRole("tab", { name: "About" }).click();
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(page.locator("#about-update")).toHaveText("No answer: error sending request");
  await page.keyboard.press("Escape");
  await expect(page.locator("#error-text")).toHaveText("No new version could be looked for: error sending request");
  await page.locator("#error-close").click();
});
