// The inspector's collection box (its chips, ×, Backspace, Esc, suggestions,
// Tab), the collections completed after "#" in the search box, and
// collections combined in the search.
const { test, expect, openFakeLibrary, calls, row, name, NO_COUNT } = require("./helpers");

openFakeLibrary();

const chips = (page) => page.locator("#collection-bar .held-chip");
const box = (page) => page.locator("#collection-input");
const item = (page, label) => page.locator("#collection-list li", { hasText: label });
const menu = (page) => page.locator("#context-menu");

// Collections given from elsewhere, the page told the library changed.
// Kicks 1 to 4: 1 and 2 in dry (id 1), 1 in punchy too (2), 3 and 4 in
// hard (3).
test.beforeEach(async ({ page }) => {
  await page.evaluate(() => {
    const collect = (n, name) => window.__library.collect(`/lib/Drums/Kick ${n}.wav`, name);
    collect(1, "dry");
    collect(1, "punchy");
    collect(2, "dry");
    collect(3, "hard");
    collect(4, "hard");
    window.__emit("library-changed", null);
  });
  await expect(item(page, "punchy")).toBeVisible();
  await page.locator("#autoplay").uncheck();
});

async function select(page, first, last = first) {
  await name(page, first).click();
  if (last !== first) await name(page, last).click({ modifiers: ["Shift"] });
}

test("the inspector shows every collection of the selection, those of some samples only dashed", async ({ page }) => {
  await select(page, 0);
  await expect(chips(page)).toHaveText(["dry×", "punchy×"]);
  await expect(box(page)).toHaveAttribute("placeholder", "Add to a collection and press Enter");
  await select(page, 0, 1);
  await expect(chips(page)).toHaveText(["dry×", "punchy 1/2×"]);
  await expect(chips(page).filter({ hasText: "punchy" })).toHaveClass(/partial/);
  await expect(chips(page).filter({ hasText: "dry" })).not.toHaveClass(/partial/);
  await expect(box(page)).toHaveAttribute("placeholder", "Add 2 samples to a collection");

  // A chip's right-click opens its collection's menu.
  await chips(page).filter({ hasText: "dry" }).click({ button: "right" });
  await expect(menu(page).getByRole("button", { name: "Export to…" })).toBeVisible();
  await expect(menu(page).getByRole("button", { name: "Move to…" })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("suggestions: the collections the selection is not in, filtered by the text typed", async ({ page }) => {
  await select(page, 0);
  const suggested = page.locator("#collection-suggestions button");
  // Kick 1 is in dry and punchy already: hard is left.
  await expect(suggested).toHaveText(["+ hard"]);
  await suggested.click();
  expect((await calls(page, "add_to_named")).at(-1)).toEqual({ paths: ["/lib/Drums/Kick 1.wav"], names: ["hard"] });
  await expect(chips(page)).toHaveText(["dry×", "hard×", "punchy×"]);
  await expect(suggested).toHaveCount(0);
  const hint = page.locator("#collection-new-hint");
  await box(page).fill("lof");
  await expect(hint).toHaveText("Enter creates the new collection “lof”");
  await box(page).fill("ha");
  await expect(hint).toHaveText("Enter creates the new collection “ha”");
  await expect(suggested).toHaveText([]);
  await box(page).fill("dry");
  await expect(hint).toBeHidden();
});

test("a chip's × takes the selection out of the collection, which stays", async ({ page }) => {
  await select(page, 0, 1);
  await chips(page).filter({ hasText: "dry" }).getByRole("button", { name: "Take the 2 samples out of dry" }).click();
  await expect(chips(page)).toHaveText(["punchy 1/2×"]);
  expect((await calls(page, "remove_from_collection")).at(-1)).toEqual({
    collection: 1,
    paths: ["/lib/Drums/Kick 1.wav", "/lib/Drums/Kick 2.wav"],
  });
  await expect(row(page, 0).locator("td.collections")).toHaveText("punchy");
  // Empty, but not deleted: a collection is gathered by hand.
  await expect(item(page, "dry").locator(".count")).toHaveText(NO_COUNT);
});

test("Backspace in an empty box takes the selection out of the last collection of the bar", async ({ page }) => {
  // Kicks 1 and 2: the last collection holding both is dry, not punchy,
  // which holds Kick 1 only.
  await select(page, 0, 1);
  await page.keyboard.press("ControlOrMeta+t");
  await expect(box(page)).toBeFocused();
  await page.keyboard.press("Backspace");
  expect((await calls(page, "remove_from_collection")).at(-1).collection).toBe(1);
  await expect(chips(page)).toHaveText(["punchy 1/2×"]);
  await expect(row(page, 0).locator("td.collections")).toHaveText("punchy");

  // Kick 1 alone: its last one.
  await page.keyboard.press("Escape");
  await select(page, 0);
  await page.keyboard.press("ControlOrMeta+t");
  await page.keyboard.press("Backspace");
  await expect(row(page, 0).locator("td.collections")).toHaveText("");
  await expect(chips(page)).toHaveCount(0);
});

test("Backspace in a box with text only edits the text", async ({ page }) => {
  await select(page, 0);
  await page.keyboard.press("ControlOrMeta+t");
  await page.keyboard.type("ab");
  await page.keyboard.press("Backspace");
  await expect(box(page)).toHaveValue("a");
  expect(await calls(page, "remove_from_collection")).toHaveLength(0);
});

test("Esc in the collection box goes back to the search box", async ({ page }) => {
  await select(page, 0);
  await page.keyboard.press("ControlOrMeta+t");
  await page.keyboard.press("Escape");
  await expect(page.locator("#search")).toBeFocused();
});

test("a path typed in the box makes the collections missing, one inside the other", async ({ page }) => {
  // Kick 5 is in none.
  await select(page, 4);
  await page.keyboard.press("ControlOrMeta+t");
  await page.keyboard.type("Drums/Kicks");
  await expect(page.locator("#collection-new-hint")).toHaveText("Enter creates the new collection “drums/kicks”");
  await page.keyboard.press("Enter");
  expect((await calls(page, "add_to_named")).at(-1)).toEqual({ paths: ["/lib/Drums/Kick 5.wav"], names: ["Drums/Kicks"] });
  await expect(box(page)).toHaveValue("");
  await expect(chips(page)).toHaveText(["drums › kicks×"]);
  await expect(row(page, 4).locator("td.collections")).toHaveText("kicks");
  // In the left column, kicks under drums, which counts it too.
  await expect(item(page, "kicks")).toHaveCSS("--depth", "1");
  await expect(item(page, "drums").first().locator(".count")).toHaveText("1");
  await expect(item(page, "kicks").locator(".count")).toHaveText("1");

  // The path again, and the name alone: no other collection made.
  await select(page, 5);
  await page.keyboard.press("ControlOrMeta+t");
  await page.keyboard.type("kicks");
  await page.keyboard.press("Enter");
  await expect(item(page, "kicks").locator(".count")).toHaveText("2");
  await expect(page.locator("#collection-list li[data-id]")).toHaveCount(5);
});

test("Tab completes the collection being typed in the box", async ({ page }) => {
  await select(page, 4);
  await page.keyboard.press("ControlOrMeta+t");
  await box(page).pressSequentially("new pu");
  await expect(page.locator("#collection-suggestions button.completion")).toHaveText("+ punchy");
  await page.keyboard.press("Tab");
  await expect(box(page)).toHaveValue("new punchy");
  await expect(box(page)).toBeFocused();
  // The word is a collection now: nothing left to complete.
  await expect(page.locator("#collection-suggestions button.completion")).toHaveCount(0);
  await page.keyboard.press("Enter");
  expect((await calls(page, "add_to_named")).at(-1)).toEqual({ paths: ["/lib/Drums/Kick 5.wav"], names: ["new", "punchy"] });
  await expect(chips(page)).toHaveText(["new×", "punchy×"]);
});

test("Add to the search, from a collection's menu: collections combine, the menu takes it out again", async ({ page }) => {
  const search = page.locator("#search");
  await item(page, "dry").click({ button: "right" });
  await menu(page).getByRole("button", { name: "Add to the search" }).click();
  await expect(search).toHaveValue("#dry");
  await expect(page.locator("#status")).toHaveText("2 sample(s)");
  await expect(item(page, "dry")).toHaveClass(/searched/);
  // Combined: the samples in both.
  await item(page, "punchy").click({ button: "right" });
  await menu(page).getByRole("button", { name: "Add to the search" }).click();
  await expect(search).toHaveValue("#dry #punchy");
  await expect(page.locator("#status")).toHaveText("1 sample(s)");

  await item(page, "dry").click({ button: "right" });
  await menu(page).getByRole("button", { name: "Take out of the search" }).click();
  await expect(search).toHaveValue("#punchy");
  await expect(item(page, "dry")).not.toHaveClass(/searched/);
  await expect(item(page, "punchy")).toHaveClass(/searched/);
});

test("a collection typed in the search, in any case, is marked in the left column", async ({ page }) => {
  await page.locator("#search").fill("kick #HARD");
  await expect(page.locator("#status")).toHaveText("2 sample(s)");
  await expect(item(page, "hard")).toHaveClass(/searched/);
  await expect(item(page, "dry")).not.toHaveClass(/searched/);
  // A plain word finds the samples of a collection named so too.
  await page.locator("#search").fill("punchy");
  await expect(page.locator("#status")).toHaveText("1 sample(s)");
});

test("a # word in the search box lists the collections, Tab or a click completes it", async ({ page }) => {
  const search = page.locator("#search");
  const listed = page.getByRole("listbox", { name: "Collections" }).getByRole("option");
  await search.focus();
  await page.keyboard.type("#");
  // The fullest first, then by name.
  await expect(listed).toHaveText(["#dry 2 samples", "#hard 2 samples", "#punchy 1 sample"]);
  // Those starting with the text first, then those holding it.
  await page.keyboard.type("H");
  await expect(listed).toHaveText(["#hard 2 samples", "#punchy 1 sample"]);
  await page.keyboard.press("Tab");
  await expect(search).toHaveValue("#hard ");
  await expect(search).toBeFocused();
  await expect(page.locator("#search-collections")).toBeHidden();
  await expect(page.locator("#status")).toHaveText("2 sample(s)");

  // A click, on a word in the middle of the search.
  await search.fill("#r kick");
  await search.evaluate((input) => input.setSelectionRange(2, 2));
  await search.dispatchEvent("keyup");
  await expect(listed).toHaveText(["#dry 2 samples", "#hard 2 samples"]);
  await listed.nth(0).click();
  await expect(search).toHaveValue("#dry kick");
  await expect(page.locator("#status")).toHaveText("2 sample(s)");
  // A word that is no # word lists nothing.
  await expect(page.locator("#search-collections")).toBeHidden();
});

test("the collections listed under the search box are used with the keys: ← → move, Enter writes, Esc closes", async ({ page }) => {
  const search = page.getByRole("combobox", { name: "Search" });
  const list = page.getByRole("listbox", { name: "Collections" });
  const active = list.locator('[aria-selected="true"]');
  await name(page, 0).click();
  await expect(search).toHaveAttribute("aria-expanded", "false");
  await search.focus();
  await page.keyboard.type("#");
  await expect(search).toHaveAttribute("aria-expanded", "true");
  await expect(search).toHaveAttribute("aria-controls", "search-collections");
  await expect(list.getByRole("option", { name: "#dry 2 samples" })).toBeVisible();
  await expect(list.getByRole("option", { name: "#punchy 1 sample", exact: true })).toBeVisible();
  // The first one is active, and the box names it.
  await expect(active).toHaveText("#dry 2 samples");
  await expect(search).toHaveAttribute("aria-activedescendant", await active.getAttribute("id"));

  await page.keyboard.press("ArrowRight");
  await expect(active).toHaveText("#hard 2 samples");
  await expect(search).toHaveAttribute("aria-activedescendant", "search-collection-1");
  // Round the ends.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(active).toHaveText("#dry 2 samples");
  await page.keyboard.press("ArrowLeft");
  await expect(active).toHaveText("#punchy 1 sample");
  await expect(active).toHaveCount(1);
  await expect(search).toBeFocused();

  // Esc closes the list only, the sound is not stopped, and the list stays
  // closed until the text changes.
  const stops = (await calls(page, "stop")).length;
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();
  await expect(search).toHaveAttribute("aria-expanded", "false");
  await expect(search).not.toHaveAttribute("aria-activedescendant");
  expect((await calls(page, "stop")).length).toBe(stops);
  await expect(search).toHaveValue("#");
  await page.keyboard.press("ArrowLeft");
  await expect(list).toBeHidden();

  await search.press("End");
  await page.keyboard.type("p");
  await expect(active).toHaveText("#punchy 1 sample");
  await page.keyboard.press("Enter");
  await expect(search).toHaveValue("#punchy ");
  await expect(list).toBeHidden();
  await expect(page.locator("#status")).toHaveText("1 sample(s)");
});

test("two collections of the same name in different parents: the completion and the search tell them apart", async ({ page }) => {
  await page.evaluate(() => {
    window.__library.collect("/lib/Drums/Kick 6.wav", "track-12/drops");
    window.__library.collect("/lib/Drums/Kick 7.wav", "track-13/drops");
    window.__library.collect("/lib/Drums/Kick 8.wav", "track-13");
    window.__emit("library-changed", null);
  });
  await expect(page.locator("#collection-list li", { hasText: "drops" })).toHaveCount(2);
  const search = page.locator("#search");
  const listed = page.getByRole("listbox", { name: "Collections" }).getByRole("option");
  await search.focus();
  await page.keyboard.type("#dro");
  // The shortest end of each path that no other collection shares.
  await expect(listed).toHaveText(["#track-12/drops 1 sample", "#track-13/drops 1 sample"]);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(search).toHaveValue("#track-13/drops ");
  await expect(page.locator("#status")).toHaveText("1 sample(s)");
  await expect(row(page, 0).locator("td.name")).toContainText("Kick 7");

  // The bare name: both. A parent: its own samples and those inside it.
  await search.fill("#drops");
  await expect(page.locator("#status")).toHaveText("2 sample(s)");
  await search.fill("#track-13");
  await expect(page.locator("#status")).toHaveText("2 sample(s)");
  await search.fill("#track-12/drops");
  await expect(page.locator("#status")).toHaveText("1 sample(s)");
  await expect(row(page, 0).locator("td.name")).toContainText("Kick 6");
  // Marked in the left column: that one only.
  const marked = page.locator("#collection-list li.searched");
  await expect(marked).toHaveCount(1);
  await expect(marked.locator(".name")).toHaveText("drops");
  await expect(marked).toHaveAttribute("title", /^track-12 › drops/);
});
