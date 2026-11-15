// ← / →: back or on in the sound, by a tenth of the sample, from where it is.
const { test, expect, openFakeLibrary, calls, name } = require("./helpers");

openFakeLibrary();

// The page's clock stopped: the sound does not move on between two keys,
// so that the positions are exact.
test.beforeEach(async ({ page }) => {
  await page.clock.install();
  await page.reload();
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  await page.clock.pauseAt(Date.now() + 1000);
});

const lastStart = async (page) => (await calls(page, "play")).at(-1)?.start;
const duration = (page, index) =>
  page.evaluate((index) => samples[index].duration_secs, index);

test("→ goes on by a tenth of the sample, ← back, never before the start", async ({ page }) => {
  await name(page, 2).click();
  const length = await duration(page, 2);
  await expect.poll(() => lastStart(page)).toBe(0);
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => lastStart(page)).toBeCloseTo(length * 0.1, 9);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => lastStart(page)).toBe(0);
});

test("without Loop, → stops at the last tenth", async ({ page }) => {
  await name(page, 2).click();
  const length = await duration(page, 2);
  for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowRight");
  await expect.poll(() => lastStart(page)).toBeCloseTo(length * 0.9, 9);
});

test("in a loop, ← from the start goes round to the last tenth", async ({ page }) => {
  await page.locator("#loop").check();
  await name(page, 2).click();
  const length = await duration(page, 2);
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => lastStart(page)).toBeCloseTo(length * 0.9, 9);
});

test("a sample not playing starts a tenth in", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await name(page, 2).click();
  expect(await calls(page, "play")).toHaveLength(0);
  const length = await duration(page, 2);
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => lastStart(page)).toBeCloseTo(length * 0.1, 9);
});

test("in the search box, the arrows move the caret and play nothing", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await name(page, 2).click();
  await page.locator("#search").fill("kick");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowRight");
  expect(await calls(page, "play")).toHaveLength(0);
});
