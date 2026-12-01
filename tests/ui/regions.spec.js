// Regions: the sound's attacks cut its waveform into regions. A click plays
// one alone, once; dragged along, several, round with Loop; ← and → the one
// before or after; Enter the same again;
// Space and the play button the regions chosen too, the whole sample once
// Esc has forgotten them. Autoplay off, the pointer chooses without playing.
const { test, expect, openFakeLibrary, calls, name } = require("./helpers");

openFakeLibrary();

// In the fake library: a loop of two seconds, here with three attacks.
const BASS = 24;
const ATTACKS = [0.5, 1, 1.5];

test.beforeEach(async ({ page }) => {
  await page.evaluate((attacks) => {
    window.__attacksFor = (path) => (path.includes("Bass 1 ") ? attacks : []);
  }, ATTACKS);
  // The sample selected in silence, then Autoplay as it is at first.
  await page.locator("#autoplay").uncheck();
  await name(page, BASS).click();
  await expect(page.locator("#wave-marks i")).toHaveCount(3);
  await page.locator("#autoplay").check();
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

test("Enter, Space and the play button play the chosen region again; Esc forgets it", async ({ page }) => {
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
  // Played to its end: Space plays the region again, and so does the play
  // button, rather than the whole sample.
  const ended = async () => {
    const { id } = await lastPlay(page);
    await page.evaluate((id) => window.__emit("playback-ended", id), id);
    await expect(page.locator("#play")).toHaveText("▶");
  };
  await ended();
  await page.keyboard.press(" ");
  expect(await calls(page, "play")).toHaveLength(4);
  expect(await lastPlay(page)).toMatchObject({ start: 0.5, end: 1, looping: false });
  await ended();
  await page.locator("#play").click();
  expect(await calls(page, "play")).toHaveLength(5);
  expect(await lastPlay(page)).toMatchObject({ start: 0.5, end: 1 });
  // Esc forgets the region: Space plays the whole sample, in the Loop box's
  // mode.
  await page.keyboard.press("Escape");
  await page.locator("#autoplay").uncheck();
  await name(page, BASS).click();
  await expect(region(page)).toBeHidden();
  await page.locator("#loop").check();
  await page.keyboard.press(" ");
  expect(await lastPlay(page)).toMatchObject({ start: 0, end: null, looping: true });
});

test("several regions chosen: Space plays them, round with Loop", async ({ page }) => {
  await page.locator("#loop").check();
  await dragAlong(page, 0.3, [0.6]);
  const { id } = await lastPlay(page);
  await page.locator("#loop").uncheck();
  await page.evaluate((id) => window.__emit("playback-ended", id), id);
  await expect(page.locator("#play")).toHaveText("▶");
  await page.locator("#loop").check();
  await page.keyboard.press(" ");
  expect(await calls(page, "play")).toHaveLength(2);
  expect(await lastPlay(page)).toMatchObject({ start: 0.5, end: 1.5, looping: true });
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

// Presses the waveform at `from` of its width, moves to each of `to`, and
// releases there unless `hold`.
async function dragAlong(page, from, to, { hold = false } = {}) {
  const box = await page.locator("#wave").boundingBox();
  const at = (fraction) => [box.x + box.width * fraction, box.y + box.height / 2];
  await page.mouse.move(...at(from));
  await page.mouse.down();
  for (const fraction of to) await page.mouse.move(...at(fraction), { steps: 3 });
  if (!hold) await page.mouse.up();
}

test("pressed and dragged along, the regions next to it are chosen, and play on release", async ({ page }) => {
  await dragAlong(page, 0.3, [0.6], { hold: true });
  // Lit as the pointer goes, nothing played before the release.
  expect(await lit(page)).toEqual([0.25, 0.75]);
  expect(await calls(page, "play")).toHaveLength(0);
  await page.mouse.up();
  expect(await lastPlay(page)).toMatchObject({ start: 0.5, end: 1.5, looping: false });

  // From a region not chosen, back the other way and past the start of the
  // waveform: down to the first one.
  await dragAlong(page, 0.9, [0.1, -0.2]);
  expect(await lastPlay(page)).toMatchObject({ start: 0, end: 2 });
  expect(await lit(page)).toEqual([0, 1]);

  // Enter plays the same regions again.
  await page.keyboard.press("Enter");
  expect(await calls(page, "play")).toHaveLength(3);
  expect(await lastPlay(page)).toMatchObject({ start: 0, end: 2 });
});

test("several regions go round from their start with Loop, switched live", async ({ page }) => {
  await page.locator("#loop").check();
  await dragAlong(page, 0.3, [0.6]);
  expect(await lastPlay(page)).toMatchObject({ start: 0.5, end: 1.5, looping: true });
  // The box switched while they play: told to Rust, the sound goes on.
  await page.locator("#loop").uncheck();
  expect(await calls(page, "set_looping")).toEqual([{ looping: false }]);
  expect(await calls(page, "play")).toHaveLength(1);
});

test("Shift+click chooses up to the region clicked; ← and → leave from the ends", async ({ page }) => {
  await clickAt(page, 0.3);
  const box = await page.locator("#wave").boundingBox();
  await page.locator("#wave").click({ position: { x: box.width * 0.9, y: 10 }, modifiers: ["Shift"] });
  expect(await lastPlay(page)).toMatchObject({ start: 0.5, end: 2 });
  await page.locator("#wave").click({ position: { x: box.width * 0.1, y: 10 }, modifiers: ["Shift"] });
  expect(await lastPlay(page)).toMatchObject({ start: 0, end: 1 });
  // → : the region after the last one chosen, alone.
  await page.keyboard.press("ArrowRight");
  expect(await lastPlay(page)).toMatchObject({ start: 1, end: 1.5 });
  await dragAlong(page, 0.3, [0.6]);
  await page.keyboard.press("ArrowLeft");
  expect(await lastPlay(page)).toMatchObject({ start: 0, end: 0.5 });
});

test("a click on one of several regions chosen leaves them chosen, and plays them again", async ({ page }) => {
  await dragAlong(page, 0.1, [0.6]);
  expect(await lit(page)).toEqual([0, 0.75]);
  await clickAt(page, 0.3);
  expect(await lit(page)).toEqual([0, 0.75]);
  expect(await calls(page, "play")).toHaveLength(2);
  expect(await lastPlay(page)).toMatchObject({ start: 0, end: 1.5 });
});

test("several regions chosen, a click on another region chooses none", async ({ page }) => {
  await dragAlong(page, 0.1, [0.6]);
  expect(await lit(page)).toEqual([0, 0.75]);
  await expect(page.locator("#play")).toHaveText("⏸");
  await clickAt(page, 0.9);
  await expect(region(page)).toBeHidden();
  // The regions playing stop, nothing plays for it; the whole sample is
  // what plays next.
  expect(await calls(page, "stop")).toHaveLength(1);
  await expect(page.locator("#play")).toHaveText("▶");
  expect(await calls(page, "play")).toHaveLength(1);
  await page.keyboard.press("Enter");
  expect(await lastPlay(page)).toMatchObject({ start: 0, end: null });
  // A click again chooses the region clicked.
  await clickAt(page, 0.9);
  expect(await lit(page)).toEqual([0.75, 1]);
  // One region chosen: a click on another chooses that one, as before.
  await clickAt(page, 0.1);
  expect(await lit(page)).toEqual([0, 0.25]);
});

test("the whole sample playing, regions chosen in silence stop it, and Space plays them alone", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await page.keyboard.press("Enter");
  expect(await lastPlay(page)).toMatchObject({ start: 0, end: null });
  await dragAlong(page, 0.3, [0.6]);
  // What is heard is never anything else than the regions chosen.
  expect(await calls(page, "stop")).toHaveLength(1);
  await expect(page.locator("#play")).toHaveText("▶");
  await page.keyboard.press(" ");
  expect(await lastPlay(page)).toMatchObject({ start: 0.5, end: 1.5 });
  // Other regions chosen while these play: stopped again, and the play
  // button plays the new ones rather than pausing.
  await dragAlong(page, 0.1, [0.3]);
  expect(await calls(page, "stop")).toHaveLength(2);
  await page.locator("#play").click();
  expect(await lastPlay(page)).toMatchObject({ start: 0, end: 1 });
  expect(await calls(page, "pause")).toHaveLength(0);
  // The same regions clicked while they play: they go on.
  await clickAt(page, 0.1);
  expect(await calls(page, "stop")).toHaveLength(2);
  await page.keyboard.press(" ");
  expect((await calls(page, "pause")).map((call) => call.paused)).toEqual([true]);
});

test("its row clicked again, a sample plays its regions chosen, not the whole of it", async ({ page }) => {
  await dragAlong(page, 0.3, [0.6]);
  expect(await calls(page, "play")).toHaveLength(1);
  await name(page, BASS).click();
  expect(await calls(page, "play")).toHaveLength(2);
  expect(await lastPlay(page)).toMatchObject({ start: 0.5, end: 1.5 });
  // Another sample plays whole.
  await name(page, BASS + 1).click();
  expect(await lastPlay(page)).toMatchObject({ start: 0, end: null });
});

test("Autoplay off, regions are chosen without playing; the keys still play them", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await clickAt(page, 0.6);
  expect(await lit(page)).toEqual([0.5, 0.75]);
  await dragAlong(page, 0.3, [0.6]);
  expect(await lit(page)).toEqual([0.25, 0.75]);
  const box = await page.locator("#wave").boundingBox();
  await page.locator("#wave").click({ position: { x: box.width * 0.9, y: 10 }, modifiers: ["Shift"] });
  expect(await lit(page)).toEqual([0.25, 1]);
  expect(await calls(page, "play")).toHaveLength(0);
  await page.keyboard.press("Enter");
  expect(await lastPlay(page)).toMatchObject({ start: 0.5, end: 2 });
  await page.keyboard.press("ArrowLeft");
  expect(await lastPlay(page)).toMatchObject({ start: 0, end: 0.5 });
});

test("pressed on regions already chosen and dragged along: a new choice from there", async ({ page }) => {
  // Every region chosen: any press is on one of them.
  await dragAlong(page, 0.1, [0.9]);
  expect(await lit(page)).toEqual([0, 1]);
  await dragAlong(page, 0.3, [0.6], { hold: true });
  // Lit as the pointer goes, as for a first choice.
  expect(await lit(page)).toEqual([0.25, 0.75]);
  await page.mouse.up();
  expect(await lastPlay(page)).toMatchObject({ start: 0.5, end: 1.5 });
  // The other way, from inside the new choice to outside it.
  await dragAlong(page, 0.6, [0.1]);
  expect(await lit(page)).toEqual([0, 0.75]);
  expect(await lastPlay(page)).toMatchObject({ start: 0, end: 1.5 });
  // Nothing went to another app.
  expect(await page.evaluate(() => window.__drags.length)).toBe(0);
});

test("the regions chosen, dragged out of the waveform, go to another app as a file of their own", async ({ page }) => {
  await dragAlong(page, 0.3, [0.6]);
  const played = (await calls(page, "play")).length;
  // Pressed on the regions chosen, then out by the top of the waveform.
  const box = await page.locator("#wave").boundingBox();
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.45, box.y + box.height / 2, { steps: 2 });
  // Still over the waveform: nothing dragged yet, the regions as they were.
  expect(await page.evaluate(() => window.__drags.length)).toBe(0);
  expect(await lit(page)).toEqual([0.25, 0.75]);
  await page.mouse.move(box.x + box.width * 0.45, box.y - 60, { steps: 3 });
  await expect.poll(() => page.evaluate(() => window.__drags.length)).toBe(1);
  await page.mouse.up();

  expect((await calls(page, "region_file")).at(-1)).toEqual({
    path: "/lib/Loops/Bass 1 120BPM Am.wav",
    start: 0.5,
    end: 1.5,
  });
  const drag = await page.evaluate(() => window.__drags[0]);
  expect(drag.item).toEqual(["/home/me/.cache/samplr/regions/Bass 1 120BPM Am 0.500-1.500.wav"]);
  expect(drag.mode).toBe("copy");
  // Dragged, not played, and still chosen.
  expect(await calls(page, "play")).toHaveLength(played);
  expect(await lit(page)).toEqual([0.25, 0.75]);
});

test("without ffmpeg, dragging regions out says so", async ({ page }) => {
  await page.evaluate(() => {
    window.__ffmpeg = false;
  });
  await clickAt(page, 0.3);
  const box = await page.locator("#wave").boundingBox();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.3, box.y - 60, { steps: 3 });
  await page.mouse.up();
  await expect(page.locator("#error-text")).toContainText("ffmpeg was not found");
  expect(await page.evaluate(() => window.__drags.length)).toBe(0);
  await page.locator("#error-close").click();
});

// The part of the big waveform lit as played, in fractions of its width.
async function played(page) {
  return page.evaluate(() => {
    // "inset(0px 50% 0px 25%)": top, right, bottom, left; a zero comes back as "0px".
    const insets = /inset\(\S+ (\S+) \S+ (\S+)\)/.exec(getComputedStyle(document.getElementById("wave-played")).clipPath);
    return [parseFloat(insets[2]) / 100, 1 - parseFloat(insets[1]) / 100];
  });
}

test("regions playing light only what they played: from their start, not the sample's", async ({ page }) => {
  await page.clock.install();
  await page.clock.pauseAt(Date.now());
  await page.locator("#loop").check();
  // The second and third regions, 0.5 s to 1.5 s of 2 s.
  await dragAlong(page, 0.3, [0.6]);
  const { id } = await lastPlay(page);
  await page.evaluate((id) => window.__emit("playback-position", { id, seconds: 1 }), id);
  await page.clock.runFor(50);
  let [from, to] = await played(page);
  expect(from).toBeCloseTo(0.25, 2);
  expect(to).toBeGreaterThan(0.49);
  expect(to).toBeLessThan(0.56);
  // The row's small waveform too.
  const small = await page.locator("#samples tr.playing").evaluate((row) => [
    row.style.getPropertyValue("--played-from"),
    row.style.getPropertyValue("--played"),
  ]);
  expect(parseFloat(small[0])).toBeCloseTo(25, 0);
  expect(parseFloat(small[1])).toBeLessThan(51);

  // Round again: back to the regions' start, nothing lit before it.
  await page.evaluate((id) => window.__emit("playback-position", { id, seconds: 1.6 }), id);
  await page.clock.runFor(50);
  [from, to] = await played(page);
  expect(from).toBeCloseTo(0.25, 2);
  expect(to).toBeGreaterThan(0.29);
  expect(to).toBeLessThan(0.36);

  // The whole sample, played by the row's button, lights from its start.
  await page.locator("#samples tr.playing td.play button").click();
  await page.locator("#samples tr.focus td.play button").click();
  expect((await lastPlay(page)).end).toBeNull();
  await page.clock.runFor(50);
  expect((await played(page))[0]).toBe(0);
  expect(await page.locator("#samples tr.playing").evaluate((row) => row.style.getPropertyValue("--played-from"))).toBe("0%");
});
