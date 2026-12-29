// The background pass measuring the samples, shown above the list while it
// runs.
const { test, expect, openFakeLibrary, name } = require("./helpers");

openFakeLibrary();

const progress = (page, done, total) =>
  page.evaluate(([done, total]) => window.__emit("measure-progress", { done, total }), [done, total]);

test("the pass's progress shows while it runs, and goes at its end", async ({ page }) => {
  const measuring = page.locator("#measuring");
  await expect(measuring).toBeHidden();
  await progress(page, 120, 2507);
  await expect(measuring).toBeVisible();
  // Above the columns' names, over the list's whole width.
  const strip = await page.locator("#activity").boundingBox();
  const head = await page.locator("#list-head").boundingBox();
  expect(strip.y + strip.height).toBeCloseTo(head.y, 0);
  expect(strip.width).toBeCloseTo(head.width, 0);
  expect(strip.height).toBe(24);
  await expect(measuring).toContainText("Analysing your samples…");
  await expect(page.locator("#measure-percent")).toHaveText("4 %");
  await expect(page.getByRole("progressbar", { name: "Analysing your samples…" })).toBeVisible();
  await expect(page.locator("#measure-count")).toHaveText("120 / 2507");
  await expect(page.locator("#measure-bar")).toHaveJSProperty("value", 120);
  await expect(page.locator("#measure-bar")).toHaveJSProperty("max", 2507);
  // The status line keeps its own text alongside.
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  await progress(page, 2507, 2507);
  await expect(measuring).toBeHidden();
  expect((await page.locator("#activity").boundingBox()).height).toBe(0);
});

// In the fake library: "Loops/Bass 1 120BPM Am.wav".
const BASS = 24;

const decoding = (page, path, fraction) =>
  page.evaluate(([path, fraction]) => window.__emit("waveform-progress", { path, fraction }), [path, fraction]);

test("a sample being decoded shows over its waveform how far it is, and the pass's progress", async ({ page }) => {
  await page.evaluate(() => {
    window.__delay = (command) => (command === "waveform" ? 1500 : 0);
  });
  await progress(page, 120, 2507);
  await name(page, BASS).click();
  const path = await page.evaluate(() => samples[selected].path);
  const box = page.locator("#wave-progress");
  await expect(box).toBeHidden();
  await decoding(page, path, 0.42);
  await expect(box).toBeVisible();
  await expect(page.locator("#sample-progress-label")).toHaveText("Analysing Bass 1 120BPM Am.wav");
  await expect(page.getByRole("progressbar", { name: "Analysing Bass 1 120BPM Am.wav" })).toHaveJSProperty(
    "value",
    0.42,
  );
  await expect(page.locator("#sample-progress-value")).toHaveText("42 %");
  await expect(page.getByRole("progressbar", { name: "Samples to analyse" })).toHaveJSProperty("value", 120);
  await expect(page.locator("#library-progress-value")).toHaveText("120 / 2507");
  // Another sample's decoding is not this one's.
  await decoding(page, "/elsewhere/other.wav", 0.9);
  await expect(page.locator("#sample-progress-value")).toHaveText("42 %");
  // The pass goes on meanwhile.
  await progress(page, 121, 2507);
  await expect(page.locator("#library-progress-value")).toHaveText("121 / 2507");
  // The waveform there, the box goes.
  await expect.poll(() => page.evaluate(() => peaks.length), { timeout: 5000 }).toBe(1024);
  await expect(box).toBeHidden();
});

test("a length not known beforehand, no pass running, and the sample left", async ({ page }) => {
  await page.evaluate(() => {
    window.__delay = (command) => (command === "waveform" ? 10_000 : 0);
  });
  await page.locator("#autoplay").uncheck();
  await name(page, BASS).click();
  const path = await page.evaluate(() => samples[selected].path);
  await decoding(page, path, null);
  await expect(page.locator("#wave-progress")).toBeVisible();
  expect(await page.locator("#sample-progress").getAttribute("value")).toBeNull();
  await expect(page.locator("#sample-progress-value")).toHaveText("");
  await expect(page.locator("#library-progress")).toBeHidden();
  await expect(page.locator("#library-progress-value")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.locator("#wave-progress")).toBeHidden();
});
