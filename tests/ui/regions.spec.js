// Regions: the sound's attacks cut its waveform into regions. A click plays
// one alone, once; ← and → the one before or after; Enter the same again;
// Space and the play button the whole sample.
const { test, expect, openFakeLibrary, calls, name } = require("./helpers");

openFakeLibrary();

// In the fake library: a loop of two seconds, here with three attacks.
const BASS = 24;
const ATTACKS = [0.5, 1, 1.5];

test.beforeEach(async ({ page }) => {
  await page.evaluate((attacks) => {
    window.__attacksFor = (path) => (path.includes("Bass 1 ") ? attacks : []);
  }, ATTACKS);
  await page.locator("#autoplay").uncheck();
  await name(page, BASS).click();
  await expect(page.locator("#wave-marks i")).toHaveCount(3);
});

const lastPlay = async (page) => (await calls(page, "play")).at(-1);
const region = (page) => page.locator("#wave-region");

// Clicks the waveform at `fraction` of its width.
async function clickAt(page, fraction) {
  const box = await page.locator("#wave").boundingBox();
  await page.locator("#wave").click({ position: { x: box.width * fraction, y: 10 } });
}

// Where the lit region is, in fractions of the waveform's width.
async function lit(page) {
  return page.evaluate(() => {
    const box = document.getElementById("wave").getBoundingClientRect();
    const lit = document.getElementById("wave-region").getBoundingClientRect();
    const round = (value) => Math.round(value * 100) / 100;
    return [round((lit.left - box.left) / box.width), round((lit.right - box.left) / box.width)];
  });
}

test("a mark before each attack, at its place", async ({ page }) => {
  const places = await page.evaluate(() => {
    const box = document.getElementById("wave").getBoundingClientRect();
    return [...document.querySelectorAll("#wave-marks i")].map(
      (mark) => Math.round(((mark.getBoundingClientRect().left - box.left) / box.width) * 100) / 100,
    );
  });
  expect(places).toEqual([0.25, 0.5, 0.75]);
  // None chosen yet: nothing lit.
  await expect(region(page)).toBeHidden();
});

test("a click on a region plays it alone, once, and lights it", async ({ page }) => {
  await page.locator("#loop").check();
  await clickAt(page, 0.6);
  // The third region, from its attack to the next one; never a loop.
  expect(await lastPlay(page)).toMatchObject({ start: 1, end: 1.5, looping: false });
  await expect(region(page)).toBeVisible();
  expect(await lit(page)).toEqual([0.5, 0.75]);
  await expect(page.locator("#play")).toHaveText("⏸");
  // The Loop box does not concern the region playing.
  await page.locator("#loop").uncheck();
  expect(await calls(page, "set_looping")).toHaveLength(0);
  // Its end, told by Rust: stopped, the region still lit.
  const { id } = await lastPlay(page);
  await page.evaluate((id) => window.__emit("playback-ended", id), id);
  await expect(page.locator("#play")).toHaveText("▶");
  await expect(region(page)).toBeVisible();
});

test("← and → play the region before or after, stopping at the first and the last", async ({ page }) => {
  // None chosen: → the first, ← the last.
  await page.keyboard.press("ArrowRight");
  expect(await lastPlay(page)).toMatchObject({ start: 0, end: 0.5 });
  await page.keyboard.press("ArrowRight");
  expect(await lastPlay(page)).toMatchObject({ start: 0.5, end: 1 });
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  expect(await lastPlay(page)).toMatchObject({ start: 0, end: 0.5 });
  expect(await lit(page)).toEqual([0, 0.25]);
  for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
  expect(await lastPlay(page)).toMatchObject({ start: 1.5, end: 2 });
});

test("← with no region chosen plays the last one", async ({ page }) => {
  await page.keyboard.press("ArrowLeft");
  expect(await lastPlay(page)).toMatchObject({ start: 1.5, end: 2 });
});

test("Enter plays the chosen region again; Space and the play button the whole sample", async ({ page }) => {
  // No region chosen: Enter plays the sample.
  await page.keyboard.press("Enter");
  expect(await lastPlay(page)).toMatchObject({ start: 0, end: null });
  await clickAt(page, 0.3);
  await page.keyboard.press("Enter");
  expect(await calls(page, "play")).toHaveLength(3);
  expect(await lastPlay(page)).toMatchObject({ start: 0.5, end: 1 });
  // Space pauses the region, then goes on with it.
  await page.keyboard.press(" ");
  await page.keyboard.press(" ");
  expect((await calls(page, "pause")).map((call) => call.paused)).toEqual([true, false]);
  // Stopped, Space plays the whole sample, in the Loop box's mode.
  await page.keyboard.press("Escape");
  await name(page, BASS).click();
  await page.locator("#loop").check();
  await page.keyboard.press(" ");
  expect(await lastPlay(page)).toMatchObject({ start: 0, end: null, looping: true });
});

test("another sample has its own regions, none chosen", async ({ page }) => {
  await clickAt(page, 0.6);
  await expect(region(page)).toBeVisible();
  await name(page, BASS + 1).click();
  await expect(page.locator("#wave-marks i")).toHaveCount(0);
  await expect(region(page)).toBeHidden();
  // Back: the marks again, and the region chosen before.
  await name(page, BASS).click();
  await expect(page.locator("#wave-marks i")).toHaveCount(3);
});

test("in a text box or on a slider, the arrows are their own", async ({ page }) => {
  const played = (await calls(page, "play")).length;
  await page.locator("#search").click();
  await page.keyboard.press("ArrowRight");
  await page.locator("#volume").focus();
  await page.keyboard.press("ArrowLeft");
  expect(await calls(page, "play")).toHaveLength(played);
});
