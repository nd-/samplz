// Collections inside collections: made from the menu, folded, opened with
// those inside them, moved (the menu, the pointer), deleted with them.
const { test, expect, openFakeLibrary, calls, row, name } = require("./helpers");

openFakeLibrary();

const list = (page) => page.locator("#collection-list");
const item = (page, label) => list(page).locator("li[data-id]", { has: page.locator(".name", { hasText: label }) });
const menu = (page) => page.locator("#context-menu");
const names = (page) => list(page).locator("li[data-id] .name");

// drums (1) holding kicks (2: Kicks 1 and 2) and snares (3: Snare 1), Kick
// 3 in drums itself; loops (4) empty, at the top.
async function nest(page) {
  await page.evaluate(async () => {
    window.__library.collect("/lib/Drums/Kick 1.wav", "drums/kicks");
    window.__library.collect("/lib/Drums/Kick 2.wav", "drums/kicks");
    window.__library.collect("/lib/Drums/Snare 1.wav", "drums/snares");
    window.__library.collect("/lib/Drums/Kick 3.wav", "drums");
    await window.__TAURI__.core.invoke("create_collection", { name: "loops", parent: null });
    window.__emit("library-changed", null);
  });
  await expect(names(page)).toHaveText(["drums", "kicks", "snares", "loops"]);
}

test("a collection made inside another from its menu", async ({ page }) => {
  await page.locator("#add-collection").click();
  await page.locator("#collection-name").fill("Drums");
  await page.locator("#collection-name").press("Enter");
  await expect(item(page, "drums")).toBeVisible();
  // Nothing inside: its fold button is only a place kept.
  await expect(item(page, "drums").locator(".fold")).toHaveClass(/leaf/);
  await expect(item(page, "drums")).not.toHaveAttribute("aria-expanded");

  await item(page, "drums").click({ button: "right" });
  await menu(page).getByRole("button", { name: "New collection inside…" }).click();
  const box = menu(page).getByRole("textbox", { name: "Name of the new collection inside drums" });
  await expect(box).toBeFocused();
  await box.fill("Big Kicks");
  await box.press("Enter");
  await expect(menu(page)).toBeHidden();
  expect((await calls(page, "create_collection")).at(-1)).toEqual({ name: "Big Kicks", parent: 1 });
  await expect(names(page)).toHaveText(["drums", "big-kicks"]);
  await expect(item(page, "big-kicks")).toBeFocused();
  await expect(item(page, "big-kicks")).toHaveCSS("--depth", "1");
  await expect(item(page, "drums")).toHaveCSS("--depth", "0");
  await expect(item(page, "big-kicks")).toHaveAttribute("title", /^drums › big-kicks\n/);
  // The item says it holds others, shown.
  await expect(item(page, "drums")).toHaveAttribute("aria-expanded", "true");
  await expect(item(page, "drums").locator(".fold")).toHaveAttribute("title", "Fold drums");

  // The same name beside it is refused, at the top not.
  await item(page, "drums").click({ button: "right" });
  await menu(page).getByRole("button", { name: "New collection inside…" }).click();
  await box.fill("big kicks");
  await box.press("Enter");
  await expect(page.locator("#error-text")).toContainText("is already there");
  await expect(box).toBeVisible();
  await page.locator("#error-close").click();
  await page.keyboard.press("Escape");
  await page.locator("#add-collection").click();
  await page.locator("#collection-name").fill("big kicks");
  await page.locator("#collection-name").press("Enter");
  await expect(names(page)).toHaveText(["big-kicks", "drums", "big-kicks"]);

  // One level only: a collection inside another offers none inside it.
  await list(page).locator("li[data-id]").nth(2).click({ button: "right" });
  await expect(menu(page).getByRole("button", { name: "Move to…" })).toBeVisible();
  await expect(menu(page).getByRole("button", { name: "New collection inside…" })).toHaveCount(0);
});

test("counts take in those inside, and opening a collection lists theirs too", async ({ page }) => {
  await nest(page);
  await expect(item(page, "drums").locator(".count")).toHaveText("4");
  await expect(item(page, "kicks").locator(".count")).toHaveText("2");
  await expect(item(page, "snares").locator(".count")).toHaveText("1");

  await item(page, "drums").locator(".name").click();
  await expect(page.locator("#status")).toHaveText("4 sample(s)");
  expect((await calls(page, "search")).at(-1).collection).toBe(1);
  await expect(page.locator("#filter-chips .filter-chip.collection")).toContainText("drums");
  await item(page, "kicks").locator(".name").click();
  await expect(page.locator("#status")).toHaveText("2 sample(s)");
  // Its path in the context bar.
  await expect(page.locator("#filter-chips .filter-chip.collection")).toContainText("drums › kicks");
});

test("folded and unfolded with its button and with ← →, remembered", async ({ page }) => {
  await nest(page);
  const fold = item(page, "drums").locator(".fold");
  await expect(item(page, "drums")).toHaveAttribute("aria-expanded", "true");
  // A chevron, turned down while unfolded.
  await expect(fold.locator("svg.chevron")).toHaveCount(1);
  await fold.click();
  await expect(names(page)).toHaveText(["drums", "loops"]);
  await expect(item(page, "drums")).toHaveAttribute("aria-expanded", "false");
  await expect(fold).toHaveAttribute("title", "Unfold drums");
  // Folding did not open it.
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  // Folded, it still counts those inside.
  await expect(item(page, "drums").locator(".count")).toHaveText("4");

  // Kept on this computer (the fake library itself does not survive a
  // reload).
  expect(await page.evaluate(() => localStorage.getItem("foldedCollections"))).toBe("[1]");

  // The keys, on the item: → unfolds, ← folds, the focus kept.
  await item(page, "drums").focus();
  await page.keyboard.press("ArrowRight");
  await expect(names(page)).toHaveText(["drums", "kicks", "snares", "loops"]);
  await expect(item(page, "drums")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(names(page)).toHaveText(["drums", "loops"]);
  await expect(item(page, "drums")).toBeFocused();
  // Not the list's keys: no region nor sample played.
  expect(await calls(page, "play")).toHaveLength(0);
});

test("Move to… puts a collection inside one at the top, one level only", async ({ page }) => {
  await nest(page);
  await item(page, "kicks").click({ button: "right" });
  await menu(page).getByRole("button", { name: "Move to…" }).click();
  await expect(menu(page).locator(".label")).toHaveText("Move kicks to");
  const places = menu(page).locator("button");
  // Only those at the top: one inside another holds none.
  await expect(places).toHaveText(["The top", "drums", "loops"]);
  // Where it is already: not offered as a move.
  await expect(menu(page).getByRole("button", { name: "drums" })).toBeDisabled();
  await expect(menu(page).getByRole("button", { name: "The top" })).toBeEnabled();
  await menu(page).getByRole("button", { name: "loops" }).click();
  expect((await calls(page, "move_collection")).at(-1)).toEqual({ collection: 2, parent: 4 });
  await expect(names(page)).toHaveText(["drums", "snares", "loops", "kicks"]);
  await expect(item(page, "kicks")).toHaveAttribute("title", /^loops › kicks\n/);
  await expect(item(page, "loops").locator(".count")).toHaveText("2");
  await expect(item(page, "drums").locator(".count")).toHaveText("2");

  // drums holds snares: it goes inside none, so no Move to….
  await item(page, "drums").click({ button: "right" });
  await expect(menu(page).getByRole("button", { name: "Export to…" })).toBeVisible();
  await expect(menu(page).getByRole("button", { name: "Move to…" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // From the keys: Shift+F10 on kicks, back to the top.
  await item(page, "kicks").focus();
  await page.keyboard.press("Shift+F10");
  await expect(menu(page)).toBeVisible();
  await menu(page).getByRole("button", { name: "Move to…" }).focus();
  await page.keyboard.press("Enter");
  // The focus goes on into the places, not back to the list.
  await expect(menu(page).getByRole("button", { name: "The top" })).toBeFocused();
  await page.keyboard.press("Enter");
  expect((await calls(page, "move_collection")).at(-1)).toEqual({ collection: 2, parent: null });
  await expect(names(page)).toHaveText(["drums", "snares", "kicks", "loops"]);
  await expect(item(page, "kicks")).toBeFocused();
});

// Pressed on an item, moved by steps (5 px at least), released.
async function drag(page, from, to) {
  const start = await from.boundingBox();
  const end = await to.boundingBox();
  await page.mouse.move(start.x + 30, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + 30, end.y + end.height / 2, { steps: 5 });
  await page.mouse.up();
}

test("a collection dragged onto another goes inside it, onto the title back to the top", async ({ page }) => {
  await nest(page);
  // Onto one inside another: refused, nothing sent, no outline left.
  await drag(page, item(page, "loops").locator(".name"), item(page, "snares"));
  // Holding others, drums goes inside none.
  await drag(page, item(page, "drums").locator(".name"), item(page, "loops"));
  expect(await calls(page, "move_collection")).toHaveLength(0);
  await expect(list(page).locator(".drop-target")).toHaveCount(0);

  await drag(page, item(page, "loops").locator(".name"), item(page, "drums"));
  expect((await calls(page, "move_collection")).at(-1)).toEqual({ collection: 4, parent: 1 });
  await expect(names(page)).toHaveText(["drums", "kicks", "loops", "snares"]);
  await expect(item(page, "loops")).toHaveCSS("--depth", "1");
  // The release did not open it.
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  await expect(item(page, "loops")).not.toHaveClass(/active/);

  await drag(page, item(page, "loops").locator(".name"), page.locator("#collections-title"));
  expect((await calls(page, "move_collection")).at(-1)).toEqual({ collection: 4, parent: null });
  await expect(names(page)).toHaveText(["drums", "kicks", "snares", "loops"]);
  await expect(item(page, "loops")).toHaveCSS("--depth", "0");

  // A click, without moving, still opens it.
  await item(page, "kicks").locator(".name").click();
  await expect(page.locator("#status")).toHaveText("2 sample(s)");
});

test("deleting a collection deletes those inside it, said in the question", async ({ page }) => {
  await nest(page);
  await item(page, "kicks").locator(".name").click();
  await expect(page.locator("#status")).toHaveText("2 sample(s)");
  await item(page, "drums").locator(".remove").click();
  expect((await page.evaluate(() => window.__asked)).at(-1)).toBe(
    "Delete the collection drums with the 2 collection(s) inside it?\n\nIts 4 sample(s) stay in the library.",
  );
  expect((await calls(page, "delete_collection")).at(-1)).toEqual({ collection: 1 });
  await expect(names(page)).toHaveText(["loops"]);
  // The open collection gone: the whole library again.
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  await expect(row(page, 0).locator("td.collections")).toHaveText("");
  await name(page, 0).click();
  await expect(page.locator("#collection-bar .held-chip")).toHaveCount(0);
});

test("the row menu lists the collections as the tree, indented", async ({ page }) => {
  await nest(page);
  await page.locator("#autoplay").uncheck();
  await name(page, 0).click({ button: "right" });
  const entries = menu(page).locator(".nested");
  await expect(entries).toHaveText(["drums", "✓ kicks×", "snares", "loops"]);
  await expect(entries.nth(1)).toHaveCSS("--depth", "1");
  await expect(menu(page).getByRole("button", { name: "✓ kicks" })).toBeDisabled();
  // A path typed: made inside the one named.
  const box = menu(page).getByRole("textbox", { name: "New collection: its name, then Enter" });
  await box.fill("loops/dub");
  await box.press("Enter");
  expect((await calls(page, "add_to_named")).at(-1)).toEqual({ paths: ["/lib/Drums/Kick 1.wav"], names: ["loops/dub"] });
  await expect(entries).toHaveText(["drums", "✓ kicks×", "snares", "loops", "✓ dub×"]);
  await page.keyboard.press("Escape");
  await expect(item(page, "dub")).toHaveAttribute("title", /^loops › dub\n/);
});

test("a collection deleted from the keys, through its menu", async ({ page }) => {
  await nest(page);
  await item(page, "loops").focus();
  await page.keyboard.press("Shift+F10");
  await menu(page).getByRole("button", { name: "Delete…" }).click();
  expect((await calls(page, "delete_collection")).at(-1)).toEqual({ collection: 4 });
  await expect(names(page)).toHaveText(["drums", "kicks", "snares"]);
});
