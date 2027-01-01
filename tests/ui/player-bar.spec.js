// The playback bar's line about the selected sample: tempo, key, loop,
// length and loudness, as heard once pitched or played at another tempo.
const { test, expect, calls, openFakeLibrary, name, typeTempo } = require("./helpers");

openFakeLibrary();

// In the fake library: a kick of 0.5 s at -12 LUFS, and a bass loop of 2 s
// at 120 BPM in Am, at -16 LUFS.
const KICK = 0;
const BASS = 24;

const details = (page) => page.locator("#now-details");

async function select(page, index) {
  await page.locator("#autoplay").uncheck();
  await name(page, index).click();
}

test("a loop's tempo, key, bars and loudness", async ({ page }) => {
  await select(page, BASS);
  await expect(page.locator("#now-name")).toHaveText("Bass 1 120BPM Am.wav");
  await expect(details(page)).toHaveText("120 BPM · Am · Loop · 2.00 s (1 bar) · -16.0 LUFS");
});

test("a one-shot without tempo nor key", async ({ page }) => {
  await select(page, KICK);
  await expect(details(page)).toHaveText("One-shot · 0.50 s · -12.0 LUFS");
});

test("pitched, the key heard, the file's own between brackets", async ({ page }) => {
  await select(page, BASS);
  await page.locator("#pitch").fill("2");
  await expect(details(page)).toContainText("120 BPM · Bm (Am) · ");
  await page.locator("#pitch").fill("-12");
  await expect(details(page)).toContainText("120 BPM · Am · ");
});

test("played at another tempo, the tempo heard", async ({ page }) => {
  await select(page, BASS);
  await typeTempo(page, "100");
  await expect(details(page)).toContainText("100 BPM (120) · Am · ");
  // With Tape, slower is lower too: 100 from 120 is about 3 semitones down.
  await page.locator("#tape").check();
  await expect(details(page)).toContainText("100 BPM (120) · F#m (Am) · ");
});

test("no Stop button: play / pause, and Esc to stop", async ({ page }) => {
  await expect(page.locator("#stop")).toHaveCount(0);
  await name(page, KICK).click();
  await page.keyboard.press("Escape");
  expect(await calls(page, "stop")).toHaveLength(1);
});

test("Pitch and Fine are knobs: dragged up or down, turned by the wheel or the arrow keys", async ({ page }) => {
  const pitch = page.getByRole("slider", { name: "Pitch" });
  const value = page.locator("#pitch-value");
  const turn = () => page.locator(".knob").first().evaluate((knob) => knob.style.getPropertyValue("--turn"));
  // At 0 the mark is at the top; the slider is still there for the keys.
  await expect(pitch).toHaveValue("0");
  expect(await turn()).toBe("0deg");

  // Dragged up: 3 px a semitone. The pointer does not have to stay on it.
  const box = await page.locator(".knob").first().boundingBox();
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y - 36, { steps: 4 });
  await expect(value).toHaveText("+12");
  await page.mouse.move(x, y + 300, { steps: 4 });
  await page.mouse.up();
  // Never past its ends: 7 o'clock.
  await expect(value).toHaveText("-24");
  expect(await turn()).toBe("-135deg");
  expect((await calls(page, "set_playback")).at(-1)).toMatchObject({ semitones: -24 });

  // The wheel, which needs no drag, then the arrow keys and Home.
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, -100);
  await expect(value).toHaveText("-23");
  await pitch.focus();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowRight");
  await expect(value).toHaveText("-21");
  await expect(pitch).toHaveAttribute("aria-valuetext", "-21 semitones");
  await page.keyboard.press("End");
  await expect(value).toHaveText("+24");
  expect(await turn()).toBe("135deg");

  // A double-click brings it back to 0.
  await pitch.dblclick();
  await expect(value).toHaveText("0");
  expect(await turn()).toBe("0deg");

  // Fine, in cents: 2 px a cent.
  const fine = await page.locator(".knob").nth(1).boundingBox();
  await page.mouse.move(fine.x + fine.width / 2, fine.y + fine.height / 2);
  await page.mouse.down();
  await page.mouse.move(fine.x + fine.width / 2, fine.y + fine.height / 2 - 20, { steps: 3 });
  await page.mouse.up();
  await expect(page.locator("#fine-value")).toHaveText("+10");
});

test("the tempo to play at and the volume are knobs too", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await name(page, 24).click();
  const bpm = page.getByRole("slider", { name: "BPM" });
  const value = page.locator("#bpm-value");
  const off = () => bpm.evaluate((slider) => slider.parentElement.classList.contains("off"));
  // No tempo asked: each sample's own, the knob's ring empty.
  await expect(value).toHaveText("—");
  expect(await off()).toBe(true);
  await expect(bpm).toHaveAttribute("aria-valuetext", "Each sample's own tempo");

  // Dragged up 25 px from where it stands, 120: a pixel a BPM.
  const place = await bpm.boundingBox();
  await page.mouse.move(place.x + 20, place.y + 20);
  await page.mouse.down();
  await page.mouse.move(place.x + 20, place.y - 5, { steps: 3 });
  await page.mouse.up();
  await expect(value).toHaveText("145");
  expect(await off()).toBe(false);
  await expect(bpm).toHaveAttribute("aria-valuetext", "145 BPM");
  expect((await calls(page, "set_playback")).at(-1).tempo).toBeCloseTo(145 / 120, 3);

  // A double-click on it asks for none.
  await bpm.dblclick();
  await expect(value).toHaveText("—");
  expect(await off()).toBe(true);
  expect((await calls(page, "set_playback")).at(-1).tempo).toBe(1);

  // Typed on the knob: the digits inside it, Enter sets them, the knob
  // following; Esc gives up, a tempo out of range is brought into it.
  await bpm.focus();
  await page.keyboard.type("9");
  await expect(value).toHaveText("9");
  await page.keyboard.type("0");
  await page.keyboard.press("Enter");
  await expect(value).toHaveText("90");
  await expect(bpm).toHaveValue("90");
  expect((await calls(page, "set_playback")).at(-1).tempo).toBeCloseTo(90 / 120, 3);
  await page.keyboard.type("12");
  await page.keyboard.press("Escape");
  await expect(value).toHaveText("90");
  // That Esc was the knob's: the sample is still selected.
  expect(await calls(page, "stop")).toHaveLength(0);
  await page.keyboard.type("999");
  await page.keyboard.press("Enter");
  await expect(value).toHaveText("400");
  // Leaving the knob sets what was typed, as Enter.
  await page.keyboard.type("100");
  await page.locator("#search").focus();
  await expect(value).toHaveText("100");

  // Backspace on the knob, its key for the double-click: each sample's own
  // tempo.
  await bpm.focus();
  await page.keyboard.press("Backspace");
  await expect(value).toHaveText("—");
  expect(await off()).toBe(true);

  // The volume: its value inside the ring, in decibels, the arrow keys, 0 dB on a double-click.
  const volume = page.getByRole("slider", { name: "Vol" });
  await expect(page.locator("#volume-value")).toHaveText("0");
  await volume.focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("#volume-value")).toHaveText("-0.2");
  await expect(volume).toHaveAttribute("aria-valuetext", "-0.2 dB");
  expect((await calls(page, "set_volume")).at(-1).volume).toBeCloseTo(0.99 * 0.99, 5);
  await volume.fill("50");
  await expect(page.locator("#volume-value")).toHaveText("-12");
  await volume.fill("0");
  await expect(page.locator("#volume-value")).toHaveText("-∞");
  await expect(volume).toHaveAttribute("aria-valuetext", "Silent");
  await volume.dblclick();
  await expect(page.locator("#volume-value")).toHaveText("0");
});
