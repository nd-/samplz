// Tags outside adding them: the tag bar's ×, Backspace and Esc, and the
// Tags box (searching by a click, its order).
const { test, expect, openFakeLibrary, calls, row, name, reload } = require("./helpers");

openFakeLibrary();

const chips = (page) => page.locator("#tagbar .tag");
const tagBox = (page) => page.locator("#tag-list li");
const tagItem = (page, tag) => tagBox(page).filter({ hasText: tag });

// Tags given from elsewhere (`samplr tag`), the page told the library
// changed. Kicks 1 to 4: 1 and 2 dry, 1 punchy too, 3 and 4 hard.
test.beforeEach(async ({ page }) => {
  await page.evaluate(() => {
    const tag = (n, tag) => window.__library.tag(`/lib/Drums/Kick ${n}.wav`, tag);
    tag(1, "dry");
    tag(1, "punchy");
    tag(2, "dry");
    tag(3, "hard");
    tag(4, "hard");
    window.__emit("library-changed", null);
  });
  await expect(tagItem(page, "punchy")).toBeVisible();
  await page.locator("#autoplay").uncheck();
});

async function select(page, first, last = first) {
  await name(page, first).click();
  if (last !== first) await name(page, last).click({ modifiers: ["Shift"] });
}

test("the inspector shows every tag of the selection, those of some samples only dashed", async ({ page }) => {
  await select(page, 0);
  await expect(chips(page)).toHaveText(["dry×", "punchy×"]);
  await select(page, 0, 1);
  await expect(chips(page)).toHaveText(["dry×", "punchy 1/2×"]);
  await expect(chips(page).filter({ hasText: "punchy" })).toHaveClass(/partial/);
  await expect(chips(page).filter({ hasText: "dry" })).not.toHaveClass(/partial/);
});

test("suggestions: the library's tags, most used first, filtered by the text typed", async ({ page }) => {
  await select(page, 0);
  const suggested = page.locator("#tag-suggestions button");
  // Kick 1 has dry and punchy already: hard is left.
  await expect(suggested).toHaveText(["+ hard"]);
  await suggested.click();
  expect((await calls(page, "add_tags")).at(-1)).toEqual({ paths: ["/lib/Drums/Kick 1.wav"], tags: ["hard"] });
  await expect(suggested).toHaveCount(0);
  await page.locator("#new-tags").fill("lof");
  await expect(page.locator("#tag-new-hint")).toHaveText("Enter creates the new tag “lof”");
  await page.locator("#new-tags").fill("ha");
  await expect(page.locator("#tag-new-hint")).toHaveText("Enter creates the new tag “ha”");
  await expect(suggested).toHaveText([]);
  await page.locator("#new-tags").fill("dry");
  await expect(page.locator("#tag-new-hint")).toBeHidden();
});

test("a chip's × takes the tag off the selection", async ({ page }) => {
  await select(page, 0, 1);
  await chips(page).filter({ hasText: "dry" }).locator("button").click();
  await expect(chips(page)).toHaveText(["punchy 1/2×"]);
  expect((await calls(page, "remove_tag")).at(-1)).toEqual({
    paths: ["/lib/Drums/Kick 1.wav", "/lib/Drums/Kick 2.wav"],
    tag: "dry",
  });
  await expect(row(page, 0).locator("td.tags")).toHaveText("punchy");
  // No sample carries it any more: gone from the Tags box.
  await expect(tagItem(page, "dry")).toHaveCount(0);
});

test("Backspace in an empty box takes off the last tag of the bar", async ({ page }) => {
  // Kicks 1 and 2: the last tag they both carry is "dry", not "punchy",
  // which only Kick 1 has.
  await select(page, 0, 1);
  await page.keyboard.press("ControlOrMeta+t");
  await page.keyboard.press("Backspace");
  expect((await calls(page, "remove_tag")).at(-1).tag).toBe("dry");
  await expect(chips(page)).toHaveText(["punchy 1/2×"]);
  await expect(row(page, 0).locator("td.tags")).toHaveText("punchy");

  // Kick 1 alone: its last tag.
  await page.keyboard.press("Escape");
  await select(page, 0);
  await page.keyboard.press("ControlOrMeta+t");
  await page.keyboard.press("Backspace");
  await expect(row(page, 0).locator("td.tags")).toHaveText("");
});

test("Backspace in a box with text only edits the text", async ({ page }) => {
  await select(page, 0);
  await page.keyboard.press("ControlOrMeta+t");
  await page.keyboard.type("ab");
  await page.keyboard.press("Backspace");
  await expect(page.locator("#new-tags")).toHaveValue("a");
  expect(await calls(page, "remove_tag")).toHaveLength(0);
});

test("Esc in the tag box goes back to the search box", async ({ page }) => {
  await select(page, 0);
  await page.keyboard.press("ControlOrMeta+t");
  await page.keyboard.press("Escape");
  await expect(page.locator("#search")).toBeFocused();
});

test("the Tags box counts each tag, and a click searches by it", async ({ page }) => {
  await expect(tagItem(page, "dry").locator(".count")).toHaveText("2");
  await expect(tagItem(page, "hard").locator(".count")).toHaveText("2");
  await expect(tagItem(page, "punchy").locator(".count")).toHaveText("1");

  await tagItem(page, "dry").locator(".name").click();
  await expect(page.locator("#search")).toHaveValue("#dry");
  await expect(page.locator("#status")).toHaveText("2 sample(s)");
  await expect(tagItem(page, "dry")).toHaveClass(/active/);
  // Tags combine.
  await tagItem(page, "punchy").locator(".name").click();
  await expect(page.locator("#search")).toHaveValue("#dry #punchy");
  await expect(page.locator("#status")).toHaveText("1 sample(s)");

  // A second click takes it out.
  await tagItem(page, "dry").locator(".name").click();
  await expect(page.locator("#search")).toHaveValue("#punchy");
  await expect(tagItem(page, "dry")).not.toHaveClass(/active/);
});

test("a tag typed in the search, in any case, is marked in the box", async ({ page }) => {
  await page.locator("#search").fill("kick #HARD");
  await expect(page.locator("#status")).toHaveText("2 sample(s)");
  await expect(tagItem(page, "hard")).toHaveClass(/active/);
  await expect(tagItem(page, "dry")).not.toHaveClass(/active/);
});

test("the Tags box sorted by count, and remembered", async ({ page }) => {
  await expect(tagBox(page).locator(".name")).toHaveText(["dry", "hard", "punchy"]);
  await page.locator("#tag-sort button", { hasText: "Count" }).click();
  // Most used first, then by name.
  await expect(tagBox(page).locator(".name")).toHaveText(["dry", "hard", "punchy"]);
  await page.evaluate(() => {
    window.__library.tag("/lib/Drums/Kick 5.wav", "punchy");
    window.__library.tag("/lib/Drums/Kick 6.wav", "punchy");
    window.__emit("library-changed", null);
  });
  await expect(tagBox(page).locator(".name")).toHaveText(["punchy", "dry", "hard"]);
  await expect(page.locator("#tag-sort button", { hasText: "Count" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await reload(page);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  await expect(page.locator("#tag-sort button", { hasText: "Count" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("Tab completes the tag being typed in the tag box", async ({ page }) => {
  // Kick 5 has no tag.
  await select(page, 4);
  const box = page.locator("#new-tags");
  await page.keyboard.press("ControlOrMeta+t");
  await box.pressSequentially("new pu");
  await expect(page.locator("#tag-suggestions button.completion")).toHaveText("+ punchy");
  await page.keyboard.press("Tab");
  await expect(box).toHaveValue("new punchy");
  await expect(box).toBeFocused();
  // The word is a tag now: nothing left to complete.
  await expect(page.locator("#tag-suggestions button.completion")).toHaveCount(0);
  await page.keyboard.press("Enter");
  expect((await calls(page, "add_tags")).at(-1)).toEqual({ paths: ["/lib/Drums/Kick 5.wav"], tags: ["new", "punchy"] });
});

test("a # word in the search box lists the tags, Tab or a click completes it", async ({ page }) => {
  const box = page.locator("#search");
  const listed = page.getByRole("listbox", { name: "Tags" }).getByRole("option");
  await box.focus();
  await page.keyboard.type("#");
  // Most used first, then by name.
  await expect(listed).toHaveText(["#dry 2 samples", "#hard 2 samples", "#punchy 1 sample"]);
  // Those starting with the text first, then those holding it.
  await page.keyboard.type("H");
  await expect(listed).toHaveText(["#hard 2 samples", "#punchy 1 sample"]);
  await page.keyboard.press("Tab");
  await expect(box).toHaveValue("#hard ");
  await expect(box).toBeFocused();
  await expect(page.locator("#search-tags")).toBeHidden();
  await expect(page.locator("#status")).toHaveText("2 sample(s)");

  // A click, on a word in the middle of the search.
  await box.fill("#r kick");
  await box.evaluate((input) => input.setSelectionRange(2, 2));
  await box.dispatchEvent("keyup");
  await expect(listed).toHaveText(["#dry 2 samples", "#hard 2 samples"]);
  await listed.nth(0).click();
  await expect(box).toHaveValue("#dry kick");
  await expect(page.locator("#status")).toHaveText("2 sample(s)");
  // A word that is no tag word lists nothing.
  await expect(page.locator("#search-tags")).toBeHidden();
});

test("the tags listed under the search box are used with the keys: ← → move, Enter writes, Esc closes", async ({ page }) => {
  const box = page.getByRole("combobox", { name: "Search" });
  const list = page.getByRole("listbox", { name: "Tags" });
  const active = list.locator('[aria-selected="true"]');
  await name(page, 0).click();
  await expect(box).toHaveAttribute("aria-expanded", "false");
  await box.focus();
  await page.keyboard.type("#");
  await expect(box).toHaveAttribute("aria-expanded", "true");
  await expect(box).toHaveAttribute("aria-controls", "search-tags");
  await expect(list.getByRole("option", { name: "#dry 2 samples" })).toBeVisible();
  await expect(list.getByRole("option", { name: "#punchy 1 sample", exact: true })).toBeVisible();
  // The first one is active, and the box names it.
  await expect(active).toHaveText("#dry 2 samples");
  await expect(box).toHaveAttribute("aria-activedescendant", await active.getAttribute("id"));

  await page.keyboard.press("ArrowRight");
  await expect(active).toHaveText("#hard 2 samples");
  await expect(box).toHaveAttribute("aria-activedescendant", await active.getAttribute("id"));
  // Round the ends.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(active).toHaveText("#dry 2 samples");
  await page.keyboard.press("ArrowLeft");
  await expect(active).toHaveText("#punchy 1 sample");
  await expect(active).toHaveCount(1);
  await expect(box).toBeFocused();

  // Esc closes the list only, the sound is not stopped, and the list stays
  // closed until the text changes.
  const stops = (await calls(page, "stop")).length;
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();
  await expect(box).toHaveAttribute("aria-expanded", "false");
  await expect(box).not.toHaveAttribute("aria-activedescendant");
  expect((await calls(page, "stop")).length).toBe(stops);
  await expect(box).toHaveValue("#");
  await page.keyboard.press("ArrowLeft");
  await expect(list).toBeHidden();

  await box.press("End");
  await page.keyboard.type("p");
  await expect(active).toHaveText("#punchy 1 sample");
  await page.keyboard.press("Enter");
  await expect(box).toHaveValue("#punchy ");
  await expect(list).toBeHidden();
  await expect(page.locator("#status")).toHaveText("1 sample(s)");
});
