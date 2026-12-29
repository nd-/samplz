// Favorites: Ctrl+D or F on a selection, and the ★ Favorites filter.
const { test, expect, openFakeLibrary, calls, row, name, NO_COUNT } = require("./helpers");

openFakeLibrary();

const star = (page, index) => row(page, index).locator("td.star");
const view = (page, label) => page.locator("#library-list li", { hasText: label });
const filter = (page) => view(page, "Favorites");

async function select(page, first, last = first) {
  await page.locator("#autoplay").uncheck();
  await name(page, first).click();
  if (last !== first) await name(page, last).click({ modifiers: ["Shift"] });
}

test("Ctrl+D makes the whole selection favorites, unless all already are", async ({ page }) => {
  // One of the three is already a favorite: all become favorites.
  await star(page, 1).click();
  await select(page, 0, 2);
  await page.keyboard.press("ControlOrMeta+d");
  for (const index of [0, 1, 2]) await expect(star(page, index)).toHaveText("★");
  expect((await calls(page, "set_favorite")).at(-1)).toEqual({
    paths: ["/lib/Drums/Kick 1.wav", "/lib/Drums/Kick 2.wav", "/lib/Drums/Kick 3.wav"],
    favorite: true,
  });

  // All of them are: none is any more.
  await page.keyboard.press("ControlOrMeta+d");
  for (const index of [0, 1, 2]) await expect(star(page, index)).toHaveText("☆");
  expect((await calls(page, "set_favorite")).at(-1).favorite).toBe(false);
});

test("Ctrl+D with nothing selected does nothing", async ({ page }) => {
  await page.locator("#list").focus();
  await page.keyboard.press("ControlOrMeta+d");
  expect(await calls(page, "set_favorite")).toHaveLength(0);
});

test("F does as Ctrl+D, but types an f in a text box", async ({ page }) => {
  await select(page, 0, 1);
  await page.keyboard.press("f");
  for (const index of [0, 1]) await expect(star(page, index)).toHaveText("★");
  await page.keyboard.press("f");
  for (const index of [0, 1]) await expect(star(page, index)).toHaveText("☆");

  await page.locator("#search").focus();
  await page.keyboard.press("f");
  await expect(page.locator("#search")).toHaveValue("f");
  expect(await calls(page, "set_favorite")).toHaveLength(2);
});

test("Favorites in the left column shows the favorites only, counted", async ({ page }) => {
  await expect(filter(page).locator(".count")).toHaveText(NO_COUNT);
  await star(page, 3).click();
  await star(page, 26).click();
  await expect(filter(page).locator(".count")).toHaveText("2");
  await filter(page).click();
  await expect(filter(page)).toHaveClass(/active/);
  await expect(page.locator("#status")).toHaveText("2 sample(s)");
  expect((await calls(page, "search")).at(-1).favorites).toBe(true);
  // With a search too.
  await page.locator("#search").fill("kick");
  await expect(page.locator("#status")).toHaveText("1 sample(s)");

  await page.locator("#search").fill("");
  await view(page, "All samples").click();
  await expect(filter(page)).not.toHaveClass(/active/);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
});

test("Unsorted shows the samples in no collection, counted", async ({ page }) => {
  await expect(view(page, "Unsorted").locator(".count")).toHaveText("50");
  await page.locator("#autoplay").uncheck();
  await row(page, 0).locator("td.name").click();
  await page.locator("#collection-input").fill("dry");
  await page.locator("#collection-input").press("Enter");
  await expect(view(page, "Unsorted").locator(".count")).toHaveText("49");
  await view(page, "Unsorted").click();
  await expect(page.locator("#status")).toHaveText("49 sample(s)");
  // Favorites and a collection are views of their own: one at a time.
  await filter(page).click();
  await expect(view(page, "Unsorted")).not.toHaveClass(/active/);
  await expect(page.locator("#status")).toHaveText("0 sample(s)");
});

test("Duplicates shows the samples that are the same sound, each sound's together", async ({ page }) => {
  await expect(view(page, "Duplicates").locator(".count")).toHaveText("5");
  await view(page, "Duplicates").click();
  await expect(view(page, "Duplicates")).toHaveClass(/active/);
  await expect(page.locator("#view-title")).toHaveText("Duplicates");
  await expect(page.locator("#status")).toHaveText("5 sample(s)");
  // The snare and the pad that are one sound, then the pad sold three times.
  // Each with its folder under its name, to tell them apart; the rows are
  // higher for it.
  await expect(page.locator("#samples td.name")).toHaveText([
    "Snare 3.wav/lib/Drums",
    "Pad 3.wav/lib/Pads",
    "Pad 7.wav/lib/Pads",
    "Pad 8.wav/lib/Pads",
    "Pad 9.wav/lib/Pads",
  ]);
  await expect(page.locator("#samples td.name .where").first()).toHaveText("/lib/Drums");
  const height = () => page.locator('#samples tr[data-index="0"]').evaluate((tr) => tr.getBoundingClientRect().height);
  await expect.poll(height).toBe(46);
  // A line under the last sample of each sound but the last.
  await expect(row(page, 1)).toHaveClass(/group-end/);
  await expect(page.locator("#samples tr.group-end")).toHaveCount(1);

  // The search box applies within them.
  await page.locator("#search").fill("pad 7");
  await expect(page.locator("#status")).toHaveText("1 sample(s)");

  // Back to the whole library: the names alone, the rows as they were.
  await page.locator("#search").fill("");
  await view(page, "All samples").click();
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  await expect(page.locator("#samples td.name .where")).toHaveCount(0);
  // The list may be drawn again meanwhile: a row taken away measures 0.
  await expect.poll(height).toBe(30);
});

test("a sample no longer a favorite stays in the filtered list until the next search", async ({
  page,
}) => {
  await star(page, 3).click();
  await star(page, 4).click();
  await filter(page).click();
  await expect(page.locator("#status")).toHaveText("2 sample(s)");

  // Its star off, the row stays: the list does not jump under the pointer.
  await star(page, 0).click();
  await expect(star(page, 0)).toHaveText("☆");
  await expect(page.locator("#samples tr[data-index]")).toHaveCount(2);

  await page.locator("#search").fill("kick");
  await expect(page.locator("#status")).toHaveText("1 sample(s)");
});
