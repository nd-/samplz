// The bar above the list: the view open, its count, and the search box's
// words as chips.
const { test, expect, openFakeLibrary } = require("./helpers");

openFakeLibrary();

const chips = (page) => page.locator("#filter-chips .filter-chip");
const search = (page) => page.locator("#search");

test("the bar names the view and counts its samples", async ({ page }) => {
  await expect(page.locator("#view-title")).toHaveText("All samples");
  await expect(page.locator("#view-count")).toHaveText("50 samples");
  await expect(chips(page)).toHaveCount(0);
  await expect(page.locator("#clear-filters")).toHaveCount(0);

  await page.locator("#library-list li", { hasText: "Favorites" }).click();
  await expect(page.locator("#view-title")).toHaveText("Favorites");
  await expect(page.locator("#view-count")).toHaveText("0 samples");
});

test("Favorites, Untagged and Duplicates are a chip, closed by its × or by Clear", async ({ page }) => {
  for (const view of ["Favorites", "Untagged", "Duplicates"]) {
    await page.locator("#library-list li", { hasText: view }).click();
    await expect(chips(page)).toHaveText([`${view}×`]);
    await expect(chips(page).getByRole("button", { name: `Show all samples: ${view}` })).toBeVisible();
  }
  await chips(page).first().locator("button").click();
  await expect(chips(page)).toHaveCount(0);
  await expect(page.locator("#view-title")).toHaveText("All samples");
  await expect(page.locator("#library-list li.active")).toHaveText(/All samples/);
  await expect(page.locator("#view-count")).toHaveText("50 samples");

  // With the search's words, before them; Clear takes everything out.
  await page.locator("#library-list li", { hasText: "Untagged" }).click();
  await search(page).fill("kick");
  await expect(chips(page)).toHaveText(["Untagged×", "kick×"]);
  await page.locator("#clear-filters").click();
  await expect(chips(page)).toHaveCount(0);
  await expect(search(page)).toHaveValue("");
  await expect(page.locator("#view-title")).toHaveText("All samples");
  await expect(page.locator("#view-count")).toHaveText("50 samples");
});

test("each word of the search is a chip, taken out by its ×", async ({ page }) => {
  await search(page).fill("kick  type:drums");
  await expect(chips(page)).toHaveText(["kick×", "type:drums×"]);
  await expect(page.locator("#view-count")).toHaveText("12 samples");

  await chips(page).first().locator("button").click();
  await expect(search(page)).toHaveValue("type:drums");
  await expect(chips(page)).toHaveText(["type:drums×"]);

  await search(page).fill("kick 1");
  await expect(chips(page)).toHaveCount(2);
  await page.locator("#clear-filters").click();
  await expect(search(page)).toHaveValue("");
  await expect(chips(page)).toHaveCount(0);
  await expect(page.locator("#view-count")).toHaveText("50 samples");
});

test("an open collection is a chip too, closed by its × or by Clear", async ({ page }) => {
  await page.locator("#add-collection").click();
  await page.locator("#collection-name").fill("Keepers");
  await page.locator("#collection-name").press("Enter");
  await page.locator("#collection-list li", { hasText: /keepers/i }).locator(".name").click();
  const opened = page.locator("#collection-list li.active");
  await expect(page.locator("#view-title")).toHaveText("All samples");
  await expect(chips(page)).toHaveText([/^keepers×$/i]);
  await expect(page.locator("#view-count")).toHaveText("0 samples");

  await chips(page).first().locator("button").click();
  await expect(chips(page)).toHaveCount(0);
  await expect(opened).toHaveCount(0);
  await expect(page.locator("#view-count")).toHaveText("50 samples");

  // Clear closes the collection and empties the search together.
  await page.locator("#collection-list li", { hasText: /keepers/i }).locator(".name").click();
  await search(page).fill("kick");
  await expect(chips(page)).toHaveCount(2);
  await page.locator("#clear-filters").click();
  await expect(chips(page)).toHaveCount(0);
  await expect(search(page)).toHaveValue("");
  await expect(opened).toHaveCount(0);
  await expect(page.locator("#view-count")).toHaveText("50 samples");
});
