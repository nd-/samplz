// The wheel over the waveform: zooming on the time under the pointer,
// moving along the sound, and back to the whole sample.
const { test, expect, openFakeLibrary, calls, name } = require("./helpers");

openFakeLibrary();

// In the fake library: a loop of two seconds, here with three attacks.
const BASS = 24;

test.beforeEach(async ({ page }) => {
  await page.evaluate(() => {
    window.__attacksFor = (path) => (path.includes("Bass 1 ") ? [0.5, 1, 1.5] : []);
  });
  await page.locator("#autoplay").uncheck();
  await name(page, BASS).click();
  await expect(page.locator("#wave-marks i")).toHaveCount(3);
  await expect.poll(() => page.evaluate(() => peaks.length)).toBe(1024);
  await page.locator("#autoplay").check();
});

// The part of the sample shown, in seconds, rounded to the millisecond.
const shown = (page) =>
  page.evaluate(() => viewRange().map((fraction) => Math.round(fraction * 2 * 1000) / 1000));
const labels = (page) => page.locator("#wave-ruler span").allTextContents();

// Turns the wheel by (dx, dy) with the pointer at `fraction` of the
// waveform's width.
async function wheelAt(page, fraction, dy, { dx = 0, shift = false } = {}) {
  const box = await page.locator("#wave").boundingBox();
  await page.mouse.move(box.x + box.width * fraction, box.y + box.height / 2);
  if (shift) await page.keyboard.down("Shift");
  await page.mouse.wheel(dx, dy);
  if (shift) await page.keyboard.up("Shift");
}

test("the wheel zooms in on the time under the pointer, which stays there", async ({ page }) => {
  expect(await shown(page)).toEqual([0, 2]);
  const before = await labels(page);
  // The pointer at three quarters: 1.5 s.
  await wheelAt(page, 0.75, -400);
  await expect.poll(async () => (await shown(page))[1] - (await shown(page))[0]).toBeLessThan(2);
  const [from, to] = await shown(page);
  expect(from + 0.75 * (to - from)).toBeCloseTo(1.5, 2);
  // The ruler follows: finer steps, starting where the part shown does.
  const after = await labels(page);
  expect(after).not.toEqual(before);
  expect(Number(after[0])).toBeGreaterThanOrEqual(from);
  expect(Number(after.at(-1))).toBeLessThan(to);
  // So do the marks: the attack at 1.5 s still under the pointer.
  const mark = await page.evaluate(() => {
    const box = document.getElementById("wave").getBoundingClientRect();
    const mark = document.querySelectorAll("#wave-marks i")[2].getBoundingClientRect();
    return (mark.left - box.left) / box.width;
  });
  expect(mark).toBeCloseTo(0.75, 2);
});

test("zooming stops where a peak would be wider than four pixels, and out at the whole sample", async ({ page }) => {
  for (let i = 0; i < 30; i++) await wheelAt(page, 0.5, -600);
  const [from, to] = await shown(page);
  const width = (await page.locator("#wave").boundingBox()).width;
  // 1024 peaks for 2 s: `width / 4` of them shown at the finest.
  expect(to - from).toBeCloseTo((width / 4 / 1024) * 2, 2);
  expect((from + to) / 2).toBeCloseTo(1, 1);
  for (let i = 0; i < 30; i++) await wheelAt(page, 0.2, 600);
  expect(await shown(page)).toEqual([0, 2]);
});

test("sideways, or with Shift, the wheel moves along the sound, never past its ends", async ({ page }) => {
  await wheelAt(page, 0.5, -600);
  const [from, to] = await shown(page);
  await wheelAt(page, 0.5, 0, { dx: 80 });
  const moved = await shown(page);
  expect(moved[0]).toBeGreaterThan(from);
  expect(moved[1] - moved[0]).toBeCloseTo(to - from, 2);
  await wheelAt(page, 0.5, -5000, { shift: true });
  expect((await shown(page))[0]).toBe(0);
  await wheelAt(page, 0.5, 50000, { shift: true });
  expect((await shown(page))[1]).toBe(2);
});

test("zoomed in, a click still plays the region under the pointer", async ({ page }) => {
  // Zoomed on the start: the first second or so.
  // A little inside the waveform: on its very edge, which falls between two
  // pixels, Chromium does not pass the wheel on to the page.
  for (let i = 0; i < 2; i++) await wheelAt(page, 0.005, -300);
  await expect.poll(async () => (await shown(page))[1]).toBeLessThan(1.5);
  const [from, to] = await shown(page);
  expect(from).toBeLessThan(0.02);
  expect(to).toBeGreaterThan(0.5);
  // Where 0.75 s is now: the second region.
  const box = await page.locator("#wave").boundingBox();
  await page.locator("#wave").click({ position: { x: (0.75 / to) * box.width, y: 10 } });
  expect((await calls(page, "play")).at(-1)).toMatchObject({ start: 0.5, end: 1 });
});

test("another sample is shown whole, and a double-click on the ruler shows it all again", async ({ page }) => {
  await wheelAt(page, 0.5, -600);
  expect((await shown(page))[1]).toBeLessThan(2);
  await page.locator("#wave-ruler").dblclick();
  expect(await shown(page)).toEqual([0, 2]);

  await wheelAt(page, 0.5, -600);
  await name(page, BASS + 1).click();
  expect(await shown(page)).toEqual([0, 2]);
  expect((await labels(page))[0]).toBe("0.0");
});

test("finer peaks, a long sound's, let the zoom go further", async ({ page }) => {
  await page.evaluate(() => {
    window.__peakCount = 32768;
  });
  await name(page, BASS + 1).click();
  await name(page, BASS).click();
  await expect.poll(() => page.evaluate(() => peaks.length)).toBe(32768);
  for (let i = 0; i < 60; i++) await wheelAt(page, 0.5, -600);
  const [from, to] = await page.evaluate(() => viewRange());
  const width = (await page.locator("#wave").boundingBox()).width;
  expect(to - from).toBeCloseTo(width / 4 / 32768, 4);
});

test("the wheel over the waveform does not scroll the list", async ({ page }) => {
  const before = await page.locator("#list").evaluate((box) => box.scrollTop);
  await wheelAt(page, 0.5, 600);
  await wheelAt(page, 0.5, -600);
  expect(await page.locator("#list").evaluate((box) => box.scrollTop)).toBe(before);
});

// An attack every 5 ms: 399 of them, a few pixels apart over the whole
// sample.
async function crowdedAttacks(page) {
  await page.evaluate(() => {
    window.__attacksFor = (path) =>
      path.includes("Bass 1 ") ? Array.from({ length: 399 }, (_, i) => (i + 1) * 0.005) : [];
  });
  await name(page, BASS + 1).click();
  await name(page, BASS).click();
  await expect(page.locator("#wave-marks i").first()).toBeAttached();
}

// Where the marks are on screen, in pixels from the waveform's left edge.
const markPixels = (page) =>
  page.evaluate(() => {
    const box = document.getElementById("wave").getBoundingClientRect();
    return [...document.querySelectorAll("#wave-marks i")].map((mark) => mark.getBoundingClientRect().left - box.left);
  });

test("attacks too close on screen make one region, and zooming in parts them", async ({ page }) => {
  await crowdedAttacks(page);
  const marks = await markPixels(page);
  expect(marks.length).toBeGreaterThan(10);
  expect(marks.length).toBeLessThan(399);
  for (let i = 1; i < marks.length; i++) expect(marks[i] - marks[i - 1]).toBeGreaterThanOrEqual(5.9);
  expect(await page.evaluate(() => regions().length)).toBe(marks.length + 1);
  for (let i = 0; i < 30; i++) await wheelAt(page, 0.5, -600);
  await expect(page.locator("#wave-marks i")).toHaveCount(399);
});

test("a region chosen zoomed in stays chosen once zoomed out", async ({ page }) => {
  await crowdedAttacks(page);
  for (let i = 0; i < 30; i++) await wheelAt(page, 0.5, -600);
  const box = await page.locator("#wave").boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const chosen = () => page.evaluate(() => [chosenRegion.start, chosenRegion.end]);
  const [start, end] = await chosen();
  expect(end - start).toBeCloseTo(0.005, 5);
  await page.locator("#wave-ruler").dblclick();
  expect(await shown(page)).toEqual([0, 2]);
  expect(await chosen()).toEqual([start, end]);
  const range = await page.evaluate(() => chosenRange());
  expect(range[0]).toBe(range[1]);
  // The region lit is that one still, a pixel wide or so.
  expect((await page.locator("#wave-region").boundingBox()).width).toBeLessThan(5);
});

test("+ and - zoom from the keyboard, Shift+← → move along, 0 shows it whole", async ({ page }) => {
  await page.locator("#list").focus();
  // The third region, from 1 to 1.5 s: the zoom is on its middle.
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  for (let i = 0; i < 3; i++) await page.keyboard.press("+");
  let [from, to] = await shown(page);
  expect((from + to) / 2).toBeCloseTo(1.25, 2);
  expect(to - from).toBeCloseTo(2 / 1.5 ** 3, 2);

  await page.keyboard.press("Shift+ArrowLeft");
  expect((await shown(page))[0]).toBeCloseTo(from - (to - from) / 4, 2);

  // The next region, out of sight, is brought into it.
  await page.keyboard.press("ArrowRight");
  [from, to] = await shown(page);
  expect(from).toBeLessThanOrEqual(1.5);
  expect(to).toBeCloseTo(2, 2);

  await page.keyboard.press("-");
  const wider = await shown(page);
  expect(wider[1] - wider[0]).toBeGreaterThan(to - from);
  await page.keyboard.press("0");
  expect(await shown(page)).toEqual([0, 2]);

  // Typed in a box, they are text.
  await page.locator("#search").focus();
  await page.keyboard.type("+");
  expect(await shown(page)).toEqual([0, 2]);
});
