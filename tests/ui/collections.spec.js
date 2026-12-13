// Collections: creating, adding from the row menu, opening, taking samples
// out, deleting.
const { test, expect, openFakeLibrary, calls, row, name, NO_COUNT } = require("./helpers");

openFakeLibrary();

const list = (page) => page.locator("#collection-list");
const item = (page, label) => list(page).locator("li", { hasText: label });
const menu = (page) => page.locator("#context-menu");
// The fold button before a name is a button too: the × is the one named so.
const deleteButton = (page, label) => item(page, label).locator(".remove");

async function create(page, label) {
  await page.locator("#add-collection").click();
  await page.locator("#collection-name").fill(label);
  await page.locator("#collection-name").press("Enter");
  // As the collection is named: lowercase, a dash for the spaces.
  await expect(item(page, label.trim().split(/\s+/).join("-").toLowerCase())).toBeVisible();
}

// Selects rows `first` to `last`, without playing them.
async function select(page, first, last) {
  await page.locator("#autoplay").uncheck();
  await name(page, first).click();
  if (last !== first) await name(page, last).click({ modifiers: ["Shift"] });
}

test("a collection is created empty, its name box emptied", async ({ page }) => {
  await create(page, "  Heavy kicks ");
  // Lowercase, the spaces made a dash.
  await expect(item(page, "heavy-kicks").locator(".name")).toHaveText("heavy-kicks");
  await expect(item(page, "heavy-kicks").locator(".count")).toHaveText(NO_COUNT);
  await expect(page.locator("#collection-name")).toHaveValue("");
  expect((await calls(page, "create_collection")).at(-1).name).toBe("Heavy kicks");
});

test("a name already taken, whatever its case, is refused and kept in the box", async ({
  page,
}) => {
  await create(page, "Set");
  await page.locator("#add-collection").click();
  await page.locator("#collection-name").fill("SET");
  await page.locator("#collection-name").press("Enter");
  await expect(page.locator("#error-text")).toContainText("is already there");
  await expect(page.locator("#collection-name")).toHaveValue("SET");
  await page.locator("#error-close").click();
  await expect(list(page).locator("li", { hasText: "Set" })).toHaveCount(1);
});

test("the selection added from the row menu, which stays open", async ({ page }) => {
  await create(page, "Set");
  await select(page, 0, 2);
  await name(page, 1).click({ button: "right" });
  await menu(page).locator("button", { hasText: "Set" }).click();

  await expect(item(page, "Set").locator(".count")).toHaveText("3");
  for (const index of [0, 1, 2]) {
    await expect(row(page, index).locator("td.collections")).toHaveText("set");
  }
  // Still open, the collection now marked as holding them, with a × to take
  // them out.
  await expect(menu(page)).toBeVisible();
  await expect(menu(page).locator("button:disabled", { hasText: "✓ Set" })).toBeVisible();
  await menu(page).locator("button.remove-from").click();
  await expect(item(page, "Set").locator(".count")).toHaveText(NO_COUNT);
});

test("a new collection named in the row menu gets the sample", async ({ page }) => {
  await select(page, 4, 4);
  await name(page, 4).click({ button: "right" });
  const box = menu(page).locator("input");
  await box.fill("Snares to check");
  await box.press("Enter");
  await expect(item(page, "snares-to-check").locator(".count")).toHaveText("1");
  await expect(row(page, 4).locator("td.collections")).toHaveText("snares-to-check");
  expect((await calls(page, "add_to_named")).at(-1)).toEqual({ paths: ["/lib/Drums/Kick 5.wav"], names: ["Snares to check"] });
  // Esc closes the menu.
  await page.keyboard.press("Escape");
  await expect(menu(page)).toBeHidden();
});

test("opening a collection shows its samples only, All samples brings the rest back", async ({
  page,
}) => {
  await create(page, "Set");
  await select(page, 10, 12);
  await name(page, 11).click({ button: "right" });
  await menu(page).locator("button", { hasText: "Set" }).click();
  await page.keyboard.press("Escape");

  await item(page, "Set").locator(".name").click();
  await expect(item(page, "Set")).toHaveClass(/active/);
  await expect(page.locator("#status")).toHaveText("3 sample(s)");
  expect((await calls(page, "search")).at(-1).collection).toBe(1);
  // In a collection, each row ends with a × to take it out.
  await expect(row(page, 0).locator("td.remove button")).toBeVisible();
  // A search applies within it.
  await page.locator("#search").fill("kick 12");
  await expect(page.locator("#status")).toHaveText("1 sample(s)");

  await page.locator("#search").fill("");
  await page.locator("#library-list li", { hasText: "All samples" }).click();
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  await expect(row(page, 0).locator("td.remove")).toHaveCount(0);
});

test("samples taken out with a row's × or with Del", async ({ page }) => {
  await create(page, "Set");
  await select(page, 0, 3);
  await name(page, 0).click({ button: "right" });
  await menu(page).locator("button", { hasText: "Set" }).click();
  await expect(page.locator("#toast")).toHaveText("Added 4 samples to set");
  await page.keyboard.press("Escape");
  await item(page, "Set").locator(".name").click();
  await expect(page.locator("#status")).toHaveText("4 sample(s)");

  // The × takes out its own row only, selected or not.
  await row(page, 3).locator("td.remove button").click();
  await expect(page.locator("#status")).toHaveText("1 sample(s) removed from the collection.");
  await expect(page.locator("#toast")).toHaveText("Removed 1 sample from set");
  await expect(item(page, "Set").locator(".count")).toHaveText("3");

  // Del takes out the selection.
  await name(page, 0).click();
  await name(page, 1).click({ modifiers: ["Shift"] });
  await page.keyboard.press("Delete");
  await expect(item(page, "Set").locator(".count")).toHaveText("1");
  await expect(page.locator("#samples tr[data-index]")).toHaveCount(1);
});

test("deleting a collection is confirmed, its samples stay", async ({ page }) => {
  await create(page, "Set");
  await select(page, 0, 1);
  await name(page, 0).click({ button: "right" });
  await menu(page).locator("button", { hasText: "Set" }).click();
  await page.keyboard.press("Escape");

  // Answered no: nothing happens.
  await page.evaluate(() => {
    window.__answer = false;
  });
  await deleteButton(page, "Set").click();
  await expect(item(page, "Set")).toBeVisible();
  expect(await calls(page, "delete_collection")).toHaveLength(0);

  await page.evaluate(() => {
    window.__answer = true;
  });
  await deleteButton(page, "Set").click();
  await expect(item(page, "Set")).toHaveCount(0);
  expect((await page.evaluate(() => window.__asked)).at(-1)).toBe(
    "Delete the collection set?\n\nIts 2 sample(s) stay in the library.",
  );
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  await expect(row(page, 0).locator("td.collections")).toHaveText("");
});

test("collection names are lowercase, listed by name", async ({ page }) => {
  for (const label of ["drums", "Ambient", "bass"]) await create(page, label);
  await expect(list(page).locator("li .name")).toHaveText([
    "ambient",
    "bass",
    "drums",
  ]);
});

test("a collection renamed from its menu keeps its samples and colour", async ({ page }) => {
  await create(page, "Set");
  await create(page, "Keepers");
  await select(page, 0, 1);
  await name(page, 0).click({ button: "right" });
  await menu(page).locator("button", { hasText: "Set" }).click();
  await page.keyboard.press("Escape");
  await item(page, "Set").click({ button: "right" });
  await menu(page).locator("button", { hasText: "Blue" }).click();

  await item(page, "Set").click({ button: "right" });
  await menu(page).getByRole("button", { name: "Rename…" }).click();
  const box = menu(page).getByRole("textbox", { name: "New name of the collection set" });
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("set");
  // Another collection's name, whatever its case: refused, the box kept.
  await box.fill("KEEPERS");
  await box.press("Enter");
  await expect(page.locator("#error-text")).toContainText("is already there");
  await expect(box).toBeVisible();

  await box.fill("  Live Set ");
  await box.press("Enter");
  await expect(menu(page)).toBeHidden();
  await expect(item(page, "live-set").locator(".name")).toHaveText("live-set");
  await expect(item(page, "live-set").locator(".count")).toHaveText("2");
  await expect(item(page, "live-set").locator(".name .dot")).toHaveCSS("background-color", "rgb(0, 144, 255)");
  await expect(row(page, 0).locator("td.collections")).toHaveText("live-set");
  expect((await calls(page, "rename_collection")).at(-1)).toEqual({ collection: 1, name: "  Live Set " });
  await page.locator("#error-close").click();
});

test("F2 on a collection renames it, Esc gives up", async ({ page }) => {
  await create(page, "Set");
  await item(page, "Set").focus();
  await page.keyboard.press("F2");
  const box = menu(page).getByRole("textbox", { name: "New name of the collection set" });
  await expect(box).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toBeHidden();
  await expect(item(page, "Set")).toBeFocused();
  expect(await calls(page, "rename_collection")).toHaveLength(0);

  await page.keyboard.press("F2");
  await page.keyboard.type("drums");
  await page.keyboard.press("Enter");
  await expect(item(page, "drums")).toBeFocused();
  // Not the list's F2, which edits the current row's tempo.
  await expect(page.locator("td.bpm input")).toHaveCount(0);
});

test("Export to… copies a collection's samples, whatever the list shows", async ({ page }) => {
  await create(page, "Set");
  await select(page, 0, 2);
  await name(page, 1).click({ button: "right" });
  await menu(page).locator("button", { hasText: "Set" }).click();
  await page.keyboard.press("Escape");
  // A search that keeps none of them: the whole collection is exported still.
  await page.locator("#search").fill("snare");
  await expect(page.locator("#status")).toHaveText(/sample\(s\)$/);
  await page.evaluate(() => {
    window.__chosenFolder = "/out";
  });
  await item(page, "Set").click({ button: "right" });
  await expect(menu(page).locator("button").first()).toHaveText("Export to…");
  await menu(page).locator("button").first().click();
  await expect(page.locator("#status")).toHaveText("3 sample(s) copied to /out.");
  // Rust copies it, those inside it into subfolders.
  expect((await calls(page, "export_collection")).at(-1)).toEqual({ collection: 1, folder: "/out" });
  expect(await calls(page, "export_samples")).toHaveLength(0);
});

test("Export to… on a folder, the files already there and those not copied told", async ({ page }) => {
  const folder = page.locator("#folder-tree .folder-row", { hasText: "lib" }).first();
  await page.evaluate(() => {
    window.__chosenFolder = "/out";
    window.__exported = { copied: 0, already: 50, failed: 0, first_failure: null };
  });
  await folder.click({ button: "right" });
  await menu(page).locator("button", { hasText: "Export to…" }).click();
  await expect(page.locator("#status")).toHaveText("0 sample(s) copied to /out, 50 already there.");
  expect((await calls(page, "export_samples")).at(-1).paths).toHaveLength(50);

  await page.evaluate(() => {
    window.__exported = { copied: 1, already: 0, failed: 1, first_failure: "/lib/Drums/Kick 2.wav: not found" };
  });
  await folder.click({ button: "right" });
  await menu(page).locator("button", { hasText: "Export to…" }).click();
  await expect(page.locator("#error-text")).toHaveText(
    "1 sample(s) copied to /out; 1 could not be copied: /lib/Drums/Kick 2.wav: not found",
  );
  await page.locator("#error-close").click();
});

test("Export to… cancelled, or on an empty collection, copies nothing", async ({ page }) => {
  await create(page, "Set");
  await item(page, "Set").click({ button: "right" });
  await menu(page).locator("button", { hasText: "Export to…" }).click();
  await expect(page.locator("#status")).toHaveText("set: no sample to export.");
  await select(page, 0, 0);
  await name(page, 0).click({ button: "right" });
  await menu(page).locator("button", { hasText: "Set" }).click();
  await page.keyboard.press("Escape");
  // The folder chooser closed without a folder.
  await item(page, "Set").click({ button: "right" });
  await menu(page).locator("button", { hasText: "Export to…" }).click();
  expect(await calls(page, "export_collection")).toHaveLength(0);
});
