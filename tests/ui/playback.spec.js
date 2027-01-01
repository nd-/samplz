// Playback: play and stop, Space, Loop, the playhead, a click on the
// waveform, volume, pitch and tempo. The sound itself is Rust's: here, what
// the page asks for and what it shows.
const { test, expect, openFakeLibrary, calls, row, name, reload, typeTempo } = require("./helpers");

openFakeLibrary();

// In the fake library: a one-shot of 0.5 s, and a loop of 2 s at 120 BPM.
const KICK = 0;
const BASS = 24;

const playButton = (page) => page.locator("#play");
const lastPlay = async (page) => (await calls(page, "play")).at(-1);
const emit = (page, name, payload) =>
  page.evaluate(([name, payload]) => window.__emit(name, payload), [name, payload]);

test("playing, then Esc stops", async ({ page }) => {
  await name(page, KICK).click();
  await expect(playButton(page)).toHaveText("⏸");
  await expect(page.locator("#status")).toHaveText("▶ Kick 1.wav");

  await page.keyboard.press("Escape");
  await expect(playButton(page)).toHaveText("▶");
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  expect(await calls(page, "stop")).toHaveLength(1);
});

test("the end of a sound already replaced is ignored", async ({ page }) => {
  await name(page, KICK).click();
  const first = (await lastPlay(page)).id;
  await name(page, KICK + 1).click();
  const second = (await lastPlay(page)).id;
  expect(second).not.toBe(first);

  await emit(page, "playback-ended", first);
  await expect(playButton(page)).toHaveText("⏸");
  await emit(page, "playback-ended", second);
  await expect(playButton(page)).toHaveText("▶");
});

test("Space pauses and resumes a one-shot too, and plays it again once ended", async ({ page }) => {
  await name(page, KICK).click();
  await page.keyboard.press(" ");
  await expect(playButton(page)).toHaveText("▶");
  await expect(page.locator("#status")).toHaveText("⏸ Kick 1.wav");
  await page.keyboard.press(" ");
  await expect(playButton(page)).toHaveText("⏸");
  expect(await calls(page, "pause")).toEqual([{ paused: true }, { paused: false }]);
  expect(await calls(page, "play")).toHaveLength(1);

  // Played to its end: Space plays it again from the start.
  await emit(page, "playback-ended", (await lastPlay(page)).id);
  await expect(playButton(page)).toHaveText("▶");
  await page.keyboard.press(" ");
  expect(await calls(page, "play")).toHaveLength(2);
  expect((await lastPlay(page)).start).toBe(0);
});

test("the play button pauses and resumes as Space does", async ({ page }) => {
  await name(page, KICK).click();
  await playButton(page).click();
  await expect(playButton(page)).toHaveText("▶");
  await playButton(page).click();
  await expect(playButton(page)).toHaveText("⏸");
  expect(await calls(page, "pause")).toEqual([{ paused: true }, { paused: false }]);
  expect(await calls(page, "play")).toHaveLength(1);
});

test("Space pauses and resumes a loop", async ({ page }) => {
  await name(page, BASS).click();
  await page.keyboard.press(" ");
  await expect(playButton(page)).toHaveText("▶");
  await expect(page.locator("#status")).toHaveText("⏸ Bass 1 120BPM Am.wav");
  await page.keyboard.press(" ");
  await expect(playButton(page)).toHaveText("⏸");
  expect(await calls(page, "pause")).toEqual([{ paused: true }, { paused: false }]);
  expect(await calls(page, "play")).toHaveLength(1);
});

test("with nothing playing, Space and Enter play the selection", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await name(page, KICK).click();
  expect(await calls(page, "play")).toHaveLength(0);
  await page.keyboard.press(" ");
  await expect(playButton(page)).toHaveText("⏸");
  await page.keyboard.press("Enter");
  expect(await calls(page, "play")).toHaveLength(2);
});

test("L makes the sound playing a loop without starting it again, and is remembered", async ({ page }) => {
  await name(page, KICK).click();
  expect((await lastPlay(page)).looping).toBe(false);
  await page.keyboard.press("l");
  await expect(page.locator("#loop")).toBeChecked();
  expect(await calls(page, "play")).toHaveLength(1);
  expect(await calls(page, "set_looping")).toEqual([{ looping: true }]);
  await page.keyboard.press("l");
  expect(await calls(page, "set_looping")).toEqual([{ looping: true }, { looping: false }]);
  await expect(page.locator("#play")).toHaveText("⏸");
  // The next sound starts in the box's mode.
  await page.keyboard.press("l");
  await page.keyboard.press("ArrowDown");
  expect((await lastPlay(page)).looping).toBe(true);

  await reload(page);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  await expect(page.locator("#loop")).toBeChecked();
});

test("a click on the waveform of a sound without an attack plays it whole", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await name(page, BASS).click();
  await page.locator("#autoplay").check();
  const wave = page.locator("#wave");
  const box = await wave.boundingBox();
  await wave.click({ position: { x: box.width / 4, y: box.height / 2 } });
  // One region, the sample itself: from its start to its end.
  expect(await lastPlay(page)).toMatchObject({ start: 0, end: null });
  await expect(page.locator("#wave-region")).toBeHidden();
});

test("the playhead follows the position the audio thread reports", async ({ page }) => {
  // The page's clock is ours: under load, the line moved on the real one
  // past what the test allowed before it was read.
  await page.clock.install();
  await reload(page);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
  await name(page, BASS).click();
  const playhead = page.locator("#playhead");
  await expect(playhead).toBeVisible();
  await emit(page, "playback-position", { id: (await lastPlay(page)).id, seconds: 1 });
  // Half of the 2 s loop, moved on by the time let pass: a tenth of a second
  // more, a twentieth of the loop, give or take a frame (16 ms, 0.8 %).
  const left = () => playhead.evaluate((line) => parseFloat(line.style.left));
  await page.clock.runFor(20);
  const first = await left();
  expect(first).toBeGreaterThanOrEqual(50);
  expect(first).toBeLessThan(51.5);
  await page.clock.runFor(100);
  const moved = (await left()) - first;
  expect(moved).toBeGreaterThan(4);
  expect(moved).toBeLessThan(6);

  await page.keyboard.press("Escape");
  await expect(playhead).toBeHidden();
});

test("the volume slider acts squared, and is remembered", async ({ page }) => {
  await page.locator("#volume").fill("50");
  expect((await calls(page, "set_volume")).at(-1).volume).toBeCloseTo(0.25);
  await reload(page);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  await expect(page.locator("#volume")).toHaveValue("50");
});

test("a volume kept by 1.5.0 or earlier is found again, except its default of 80", async ({ page }) => {
  for (const [kept, position] of [["30", "30"], ["80", "100"]]) {
    await page.evaluate((kept) => {
      localStorage.removeItem("volumePosition");
      localStorage.setItem("volume", kept);
    }, kept);
    await reload(page);
    await expect(page.locator("#volume")).toHaveValue(position);
  }
});

test("pitch and tempo, one without the other or together with Tape", async ({ page }) => {
  await name(page, BASS).click();
  await page.locator("#pitch").fill("12");
  await expect(page.locator("#pitch-value")).toHaveText("+12");
  expect((await calls(page, "set_playback")).at(-1)).toEqual({
    speed: 1,
    tempo: 1,
    semitones: 12,
  });

  // The loop's 120 BPM played at 60.
  await typeTempo(page, "60");
  expect((await calls(page, "set_playback")).at(-1)).toEqual({
    speed: 1,
    tempo: 0.5,
    semitones: 12,
  });

  // Tape: one speed, an octave up and half the tempo cancel out.
  await page.locator("#tape").check();
  expect((await calls(page, "set_playback")).at(-1)).toEqual({
    speed: 1,
    tempo: 1,
    semitones: 0,
  });

  // A double-click brings the pitch back to 0.
  await page.locator("#pitch").dblclick();
  await expect(page.locator("#pitch-value")).toHaveText("0");
});

test("a sample without a tempo is left at its own", async ({ page }) => {
  await typeTempo(page, "60");
  await name(page, KICK).click();
  expect((await lastPlay(page)).tempo).toBe(1);
  await name(page, BASS).click();
  // Waited for: read at once, the kick's play was sometimes still the last.
  await expect.poll(async () => (await lastPlay(page)).tempo).toBe(0.5);
});
