// Whatever narrows the list from the left column shows in the bar above
// it: every choice of the column, those to come included, is clicked in
// turn and must leave a chip, which Clear takes out.
const { test, expect, openFakeLibrary } = require("./helpers");

openFakeLibrary();

const chips = (page) => page.locator("#filter-chips .filter-chip");

test("every choice of the left column shows as a chip in the bar", async ({ page }) => {
  // Something in every section: a favorite, collections (one inside
  // another), a type, a second format; the folders unfolded.
  await page.evaluate(async () => {
    const { invoke } = window.__TAURI__.core;
    await invoke("set_favorite", { paths: ["/lib/Drums/Kick 1.wav"], favorite: true });
    const id = await invoke("create_collection", { name: "keepers" });
    await invoke("add_to_collection", { collection: id, paths: ["/lib/Drums/Kick 1.wav"] });
    window.__library.collect("/lib/Drums/Kick 1.wav", "keepers/dry");
    window.__library.add("/lib/Loops/Break.mp3");
    window.__library.set("/lib/Loops/Break.mp3", { sound_type: "bass" });
    await loadCollections();
    window.__emit("library-changed", null);
  });
  await page.locator("#folder-tree .twisty").first().click();
  await expect(page.locator("#collection-list li")).toHaveCount(2);
  await expect(page.locator("#format-list li")).toHaveCount(2);

  // Every choice the column offers: its buttons and its folders, but the
  // whole library itself and the sections' own controls.
  const choices = page.locator("#sidebar [role=button], #sidebar [role=treeitem]:not([aria-disabled=true])");
  const names = await choices.evaluateAll((all) =>
    all.map((element) => element.innerText.replace(/\s+/g, " ").trim()),
  );
  const tried = names.filter((name) => !name.startsWith("All samples"));
  expect(tried.length).toBeGreaterThan(10);
  for (const [index, name] of names.entries()) {
    if (name.startsWith("All samples")) continue;
    await choices.nth(index).click();
    await expect(chips(page), `a chip for "${name}"`).not.toHaveCount(0);
    await page.locator("#clear-filters").click();
    await expect(chips(page), `Clear after "${name}"`).toHaveCount(0);
  }
});
