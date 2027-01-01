// The Settings window: opening and closing, the theme, the confirmations,
// the colour palette, and colours given to collections.
const { test, expect, openFakeLibrary, calls, row, name, reload } = require("./helpers");

openFakeLibrary();

const settings = (page) => page.locator("#settings");
const colors = (page) => page.locator("#color-list li");
const colorName = (page, index) => colors(page).nth(index).locator('input[type="text"]');

// Opened on its first tab, Display, or on another one.
async function openSettings(page, tab = "display") {
  await page.locator("#show-settings").click();
  await expect(settings(page)).toBeVisible();
  if (tab !== null) await page.locator(`#tab-${tab}`).click();
}

const asked = (page) => page.evaluate(() => window.__asked);

test("closed by its ×, by Esc, by a press outside, not by one inside", async ({ page }) => {
  await openSettings(page);
  await settings(page).locator(".close").click();
  await expect(settings(page)).toBeHidden();

  await openSettings(page);
  await page.keyboard.press("Escape");
  await expect(settings(page)).toBeHidden();

  await openSettings(page);
  await settings(page).locator("#settings-tabs").click({ position: { x: 5, y: 150 } });
  await expect(settings(page)).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(settings(page)).toBeHidden();
});

test("a theme chosen applies at once and at the next start", async ({ page }) => {
  await openSettings(page);
  await page.locator("#theme").selectOption("dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(18, 19, 22)");

  await reload(page);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await openSettings(page);
  await expect(page.locator("#theme")).toHaveValue("dark");

  // System: no theme of its own, the computer's light or dark.
  await page.locator("#theme").selectOption("light");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(247, 247, 244)");

  // System: no theme of its own, the computer's light or dark.
  await page.locator("#theme").selectOption("system");
  await expect(page.locator("html")).not.toHaveAttribute("data-theme");
});

test("/ goes to the search box, its text selected; typed in a box, it is a slash", async ({ page }) => {
  await page.locator("#search").fill("kick");
  await page.locator("#autoplay").uncheck();
  await page.locator("#samples tr[data-index] td.name").first().click();
  await page.keyboard.press("/");
  await expect(page.locator("#search")).toBeFocused();
  expect(await page.locator("#search").evaluate((box) => [box.selectionStart, box.selectionEnd])).toEqual([0, 4]);
  await page.keyboard.press("End");
  await page.keyboard.press("/");
  await expect(page.locator("#search")).toHaveValue("kick/");
});

test("an accent chosen colours the page at once and at the next start", async ({ page }) => {
  const accent = () => page.evaluate(() => cssColor("--wave"));
  const amber = await accent();
  await openSettings(page);
  await page.locator("#accent button[title=Blue]").click();
  await expect(page.locator("html")).toHaveAttribute("data-accent", "255");
  await expect(page.locator("#accent button[title=Blue]")).toHaveAttribute("aria-checked", "true");
  const blue = await accent();
  expect(blue).toMatch(/^#[0-9a-f]{6}$/);
  expect(blue).not.toBe(amber);

  await reload(page);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  expect(await accent()).toBe(blue);
  await openSettings(page);
  await expect(page.locator("#accent button[title=Blue]")).toHaveAttribute("aria-checked", "true");

  // Eight colours, no other control; Amber gives the default back.
  await expect(page.locator("#accent button")).toHaveCount(8);
  await expect(page.locator("#panel-display input[type=range]")).toHaveCount(0);
  await page.locator("#accent button[title=Amber]").click();
  await expect(page.locator("html")).not.toHaveAttribute("data-accent");
  expect(await accent()).toBe(amber);
  expect(await page.evaluate(() => localStorage.getItem("accent"))).toBeNull();
});

test("the × has the focus when the window opens, outlined only once reached with the keys", async ({ page }) => {
  await openSettings(page, null);
  const close = settings(page).locator(".close");
  const outline = () => close.evaluate((button) => getComputedStyle(button).outlineStyle);
  await expect(close).toBeFocused();
  expect(await outline()).toBe("none");
  await page.keyboard.press("Tab");
  await expect(close).not.toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(close).toBeFocused();
  expect(await outline()).toBe("solid");
});

test("the tabs show one panel at a time, and ↑ ↓ move between them", async ({ page }) => {
  await openSettings(page);
  await expect(page.locator("#panel-display")).toBeVisible();
  await expect(page.locator("#panel-colours")).toBeHidden();
  await page.locator("#tab-colours").click();
  await expect(page.locator("#tab-colours")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#panel-colours")).toBeVisible();
  await expect(page.locator("#panel-display")).toBeHidden();

  await page.keyboard.press("ArrowDown");
  await expect(page.locator("#tab-options")).toBeFocused();
  await expect(page.locator("#panel-options")).toBeVisible();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(page.locator("#panel-display")).toBeVisible();
  // The list behind does not move.
  expect(await calls(page, "play")).toHaveLength(0);
});

test("the interface's scale is the web view's zoom, kept for the next start", async ({ page }) => {
  const zooms = () => page.evaluate(() => window.__zooms);
  expect(await zooms()).toEqual([]);
  await openSettings(page);
  await expect(page.locator("#scale")).toHaveValue("100");
  await page.locator("#scale").selectOption("125");
  expect(await zooms()).toEqual([1.25]);

  await reload(page);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  expect(await zooms()).toEqual([1.25]);
  await openSettings(page);
  await expect(page.locator("#scale")).toHaveValue("125");
  // Back to 100 %: nothing kept.
  await page.locator("#scale").selectOption("100");
  expect(await zooms()).toEqual([1.25, 1]);
  expect(await page.evaluate(() => localStorage.getItem("scale"))).toBeNull();
});

test("a theme remembered that no longer exists falls back to System", async ({ page }) => {
  // One of the six palettes of an older samplz.
  await page.evaluate(() => localStorage.setItem("theme", "dub-dark"));
  await reload(page);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  await expect(page.locator("html")).not.toHaveAttribute("data-theme");
  await expect(page.locator("#theme")).toHaveValue("system");
});

test("with confirmations off, a collection is deleted without asking", async ({ page }) => {
  await openSettings(page, "options");
  const ask = page.locator("#ask-before-deleting");
  await expect(ask).toBeChecked();
  await ask.uncheck();
  await page.keyboard.press("Escape");

  await page.locator("#add-collection").click();
  await page.locator("#collection-name").fill("Set");
  await page.locator("#collection-name").press("Enter");
  await page.locator("#collection-list li", { hasText: "Set" }).locator(".remove").click();
  await expect(page.locator("#collection-list li", { hasText: "Set" })).toHaveCount(0);
  expect(await asked(page)).toEqual([]);

  await reload(page);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  await openSettings(page, "options");
  await expect(page.locator("#ask-before-deleting")).not.toBeChecked();
});

test("a new colour, named automatically, opens ready to be renamed", async ({ page }) => {
  await openSettings(page, "colours");
  await expect(colors(page)).toHaveCount(2);
  await page.locator("#add-color").click();
  await expect(colors(page)).toHaveCount(3);
  const added = colorName(page, 2);
  await expect(added).toBeFocused();
  await expect(added).not.toHaveAttribute("readonly");
  expect((await calls(page, "add_color")).at(-1).name).not.toBe("");

  await added.fill("Dub green");
  await added.press("Enter");
  await expect(added).toHaveAttribute("readonly");
  expect((await calls(page, "update_color")).at(-1).name).toBe("Dub green");
  // Enter did not close the window.
  await expect(settings(page)).toBeVisible();
});

test("a name is read only until ✎, and Esc puts it back", async ({ page }) => {
  await openSettings(page, "colours");
  const first = colorName(page, 0);
  await expect(first).toHaveAttribute("readonly");
  await colors(page).nth(0).locator("button", { hasText: "✎" }).click();
  await first.fill("Brick");
  await first.press("Escape");
  await expect(first).toHaveValue("Red");
  expect(await calls(page, "update_color")).toHaveLength(0);
  // Esc in the name did not close the window.
  await expect(settings(page)).toBeVisible();
});

test("an automatic name follows its colour, a name typed by hand stays", async ({ page }) => {
  await openSettings(page, "colours");
  await colors(page).nth(1).locator('input[type="color"]').fill("#30a46c");
  await expect.poll(async () => (await calls(page, "update_color")).at(-1)?.name).toBe("Green");

  await colors(page).nth(0).locator("button", { hasText: "✎" }).click();
  await colorName(page, 0).fill("Kicks");
  await colorName(page, 0).press("Enter");
  await colors(page).nth(0).locator('input[type="color"]').fill("#3e63dd");
  await expect
    .poll(async () => (await calls(page, "update_color")).at(-1))
    .toEqual({ id: 1, name: "Kicks", hex: "#3e63dd" });
});

test("deleting a colour says what uses it, and can be declined", async ({ page }) => {
  // A collection coloured from its chip's right-click menu, in the inspector.
  await page.locator("#autoplay").uncheck();
  await name(page, 0).click();
  await page.keyboard.press("ControlOrMeta+t");
  await page.keyboard.type("punchy");
  await page.keyboard.press("Enter");
  await page.locator("#collection-bar .held-chip", { hasText: "punchy" }).click({ button: "right" });
  await page.locator("#context-menu button", { hasText: "Red" }).click();
  await expect(row(page, 0).locator("td.collections .dot")).toHaveCSS("background-color", "rgb(229, 72, 77)");

  await openSettings(page, "colours");
  await page.evaluate(() => {
    window.__answer = false;
  });
  await colors(page).nth(0).locator("button", { hasText: "×" }).click();
  await expect.poll(() => asked(page)).toHaveLength(1);
  expect((await asked(page))[0]).toContain("1 collection(s) use it; they will be left without colour.");
  await expect(colors(page)).toHaveCount(2);

  await page.evaluate(() => {
    window.__answer = true;
  });
  await colors(page).nth(0).locator("button", { hasText: "×" }).click();
  await expect(colors(page)).toHaveCount(1);
  await page.keyboard.press("Escape");
  // The collection lost its colour: no dot left.
  await expect(row(page, 0).locator("td.collections .dot")).toHaveCount(0);
  await expect(row(page, 0).locator("td.collections")).toHaveText("punchy");
  // A colour nobody uses: said so.
  await page.evaluate(() => {
    window.__answer = false;
  });
  await openSettings(page, "colours");
  await colors(page).nth(0).locator("button", { hasText: "×" }).click();
  await expect.poll(() => asked(page)).toHaveLength(3);
  expect((await asked(page))[2]).toContain("No collection uses it.");
  await page.keyboard.press("Escape");
});

test("a collection coloured from its right-click menu", async ({ page }) => {
  await page.locator("#add-collection").click();
  await page.locator("#collection-name").fill("Set");
  await page.locator("#collection-name").press("Enter");
  const item = page.locator("#collection-list li", { hasText: "Set" });
  await item.click({ button: "right" });
  // The current choice is marked.
  await expect(page.locator("#context-menu button", { hasText: "No colour" })).toHaveText("✓ No colour");
  await page.locator("#context-menu button", { hasText: "Blue" }).click();
  expect((await calls(page, "set_collection_color")).at(-1)).toEqual({ collection: 1, color: 2 });
  await expect(item.locator(".dot")).toHaveCSS("background-color", "rgb(0, 144, 255)");
});

test("the shortcuts are listed with Linux keys here", async ({ page }) => {
  await openSettings(page, "shortcuts");
  const shortcuts = page.locator("#shortcuts");
  await expect(shortcuts).toContainText("Ctrl+T");
  await expect(shortcuts).not.toContainText("⌘");
});

test("About opens the folder of the database, from the keyboard", async ({ page }) => {
  await openSettings(page, "about");
  await page.getByRole("button", { name: "Open the database’s folder" }).focus();
  await page.keyboard.press("Enter");
  expect(await calls(page, "reveal_database")).toHaveLength(1);
});

test("About shows the debug information, without the settings that name something, and copies it", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate(() => {
    localStorage.setItem("declinedFolders", '["/home/ann/Secret"]');
    localStorage.setItem("audioDevice", '{"id":"x","name":"Ann\'s AirPods"}');
    localStorage.setItem("density", "compact");
  });
  await openSettings(page, "about");
  const button = page.getByRole("button", { name: "Debug information" });
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(button).toHaveAttribute("aria-expanded", "true");
  const text = page.getByRole("textbox", { name: /Counts and versions only/ });
  await expect(text).toHaveValue(/^samplz 1\.0\.0 \(AppImage\)\nLibrary: 50 samples/);
  await expect(text).toHaveValue(/Settings: .*density compact/);
  await expect(text).not.toHaveValue(/Ann|ann|Secret/);
  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(page.locator("#debug-copied")).toHaveText("Copied");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied.replaceAll("\r\n", "\n")).toBe(await text.inputValue());
  await button.click();
  await expect(text).toBeHidden();
});

test("the text is copied from the window too where the clipboard API is refused", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate(() => (navigator.clipboard.writeText = () => Promise.reject(new Error("refused"))));
  await openSettings(page, "about");
  await page.getByRole("button", { name: "Debug information" }).click();
  const copy = page.getByRole("button", { name: "Copy", exact: true });
  await copy.click();
  await expect(page.locator("#debug-copied")).toHaveText("Copied");
  await expect(copy).toBeFocused();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("samplz 1.0.0");
});

test("Support and About open their pages in the browser, named, never an address", async ({ page }) => {
  const opened = async () =>
    (await calls(page, "open_web_page")).map((args) => args.page);

  await page.getByRole("button", { name: "Support", exact: true }).click();
  expect(await opened()).toEqual(["support"]);

  await openSettings(page, "about");
  const about = page.getByRole("tabpanel", { name: "About" });
  await expect(about).toContainText("samplz 1.0.0");
  await about.getByRole("button", { name: "Support samplz on Ko-fi" }).click();
  await about.getByRole("button", { name: "The source code on GitHub" }).click();
  expect(await opened()).toEqual(["support", "support", "source"]);

  // Reached from the keys: ↑ from Display goes round to About.
  await page.locator("#tab-display").click();
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("tab", { name: "About" })).toBeFocused();
  await expect(about).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(about.getByRole("button", { name: "Support samplz on Ko-fi" })).toBeFocused();
  await page.keyboard.press("Enter");
  expect(await opened()).toEqual(["support", "support", "source", "support"]);
});

const lastOutput = async (page) => (await calls(page, "set_audio_output")).at(-1);

test("the audio driver, then its device, asked for again at the next launch", async ({ page }) => {
  expect(await calls(page, "set_audio_output")).toEqual([{ driver: "automatic", device: null }]);
  await openSettings(page, "audio");
  const driver = page.getByLabel("Driver");
  const device = page.getByLabel("Device", { exact: true });
  await expect(driver).toHaveValue("automatic");
  await expect(device).toBeHidden();
  await driver.selectOption("PulseAudio or PipeWire");
  expect(await lastOutput(page)).toEqual({ driver: "pulseaudio", device: null });
  await expect(device.getByRole("option")).toHaveText(["System default", "Built-in Audio", "Scarlett 2i2"]);
  await device.selectOption("Scarlett 2i2");
  expect(await lastOutput(page)).toEqual({ driver: "pulseaudio", device: "pulseaudio:usb" });
  await reload(page);
  expect(await calls(page, "set_audio_output")).toEqual([{ driver: "pulseaudio", device: "pulseaudio:usb" }]);
  await openSettings(page, "audio");
  await expect(driver).toHaveValue("pulseaudio");
  await expect(device).toHaveValue("pulseaudio:usb");
  // A device belongs to its driver.
  await driver.selectOption("ALSA");
  expect(await lastOutput(page)).toEqual({ driver: "alsa", device: null });
  await expect(device).toHaveValue("");
});

test("a device unplugged stays chosen, said not connected, until plugged in again", async ({ page }) => {
  await openSettings(page, "audio");
  await page.getByLabel("Driver").selectOption("PulseAudio or PipeWire");
  const device = page.getByLabel("Device", { exact: true });
  await device.selectOption("Scarlett 2i2");
  await page.evaluate(() => (window.__devices = { pulseaudio: [] }));
  await page.locator("#tab-options").click();
  await page.locator("#tab-audio").click();
  await expect(device.getByRole("option", { selected: true })).toHaveText("Scarlett 2i2 (not connected)");
  await page.evaluate(() => (window.__devices = undefined));
  await page.keyboard.press("Escape");
  await openSettings(page, null);
  await expect(device.getByRole("option", { selected: true })).toHaveText("Scarlett 2i2");
});

test("an audio output that does not open: told, and still chosen", async ({ page }) => {
  await page.evaluate(() => (window.__outputFails = "JACK: the server does not answer"));
  await openSettings(page, "audio");
  await page.getByLabel("Driver").selectOption("JACK");
  await expect(page.locator("#error-text")).toHaveText("JACK: the server does not answer");
  await expect(page.getByLabel("Driver")).toHaveValue("jack");
  await page.evaluate(() => hideError());
});

test("the default output playing for the one chosen: told", async ({ page }) => {
  await page.evaluate(() => window.__emit("audio-output-replaced", "The device chosen is not connected"));
  await expect(page.locator("#error-text")).toHaveText("The device chosen is not connected");
  await page.evaluate(() => hideError());
});

test("on a Mac or Windows, the device alone", async ({ page }) => {
  await page.addInitScript(() => {
    window.__drivers = [];
    window.__devices = { automatic: [{ id: "coreaudio:usb", name: "Scarlett 2i2" }] };
  });
  await reload(page);
  await openSettings(page, "audio");
  await expect(page.getByLabel("Driver")).toBeHidden();
  await page.getByLabel("Device", { exact: true }).selectOption("Scarlett 2i2");
  expect(await lastOutput(page)).toEqual({ driver: "automatic", device: "coreaudio:usb" });
  // With nothing plugged in, the setting is still there.
  await page.evaluate(() => (window.__devices = {}));
  await page.getByLabel("Device", { exact: true }).selectOption("System default");
  await page.keyboard.press("Escape");
  await openSettings(page, null);
  await expect(page.getByLabel("Device", { exact: true }).getByRole("option")).toHaveText(["System default"]);
});
