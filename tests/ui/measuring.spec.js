// The background pass measuring the samples, shown at the right of the
// status line while it runs.
const { test, expect, openFakeLibrary } = require("./helpers");

openFakeLibrary();

const progress = (page, done, total) =>
  page.evaluate(([done, total]) => window.__emit("measure-progress", { done, total }), [done, total]);

test("the pass's progress shows while it runs, and goes at its end", async ({ page }) => {
  const measuring = page.locator("#measuring");
  await expect(measuring).toBeHidden();
  await progress(page, 120, 2507);
  await expect(measuring).toBeVisible();
  await expect(measuring).toContainText("Measuring the sounds");
  await expect(page.locator("#measure-count")).toHaveText("120 / 2507");
  await expect(page.locator("#measure-bar")).toHaveJSProperty("value", 120);
  await expect(page.locator("#measure-bar")).toHaveJSProperty("max", 2507);
  // The status line keeps its own text alongside.
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  await progress(page, 2507, 2507);
  await expect(measuring).toBeHidden();
});
