// The playback bar's line about the selected sample: tempo, key, loop,
// length and loudness, as heard once pitched or played at another tempo.
const { test, expect, calls, openFakeLibrary, name } = require("./helpers");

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
  await page.locator("#target-bpm").fill("100");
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
  await expect(value).toHaveText("+12 st");
  await page.mouse.move(x, y + 300, { steps: 4 });
  await page.mouse.up();
  // Never past its ends: 7 o'clock.
  await expect(value).toHaveText("-24 st");
  expect(await turn()).toBe("-135deg");
  expect((await calls(page, "set_playback")).at(-1)).toMatchObject({ semitones: -24 });

  // The wheel, which needs no drag, then the arrow keys and Home.
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, -100);
  await expect(value).toHaveText("-23 st");
  await pitch.focus();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowRight");
  await expect(value).toHaveText("-21 st");
  await expect(pitch).toHaveAttribute("aria-valuetext", "-21 semitones");
  await page.keyboard.press("End");
  await expect(value).toHaveText("+24 st");
  expect(await turn()).toBe("135deg");

  // A double-click brings it back to 0.
  await pitch.dblclick();
  await expect(value).toHaveText("0 st");
  expect(await turn()).toBe("0deg");

  // Fine, in cents: 2 px a cent.
  const fine = await page.locator(".knob").nth(1).boundingBox();
  await page.mouse.move(fine.x + fine.width / 2, fine.y + fine.height / 2);
  await page.mouse.down();
  await page.mouse.move(fine.x + fine.width / 2, fine.y + fine.height / 2 - 20, { steps: 3 });
  await page.mouse.up();
  await expect(page.locator("#fine-value")).toHaveText("+10 ct");
});

test("the tempo to play at and the volume are knobs too", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await name(page, 24).click();
  const bpm = page.getByRole("slider", { name: "BPM" });
  const box = page.locator("#target-bpm");
  const off = () => bpm.evaluate((slider) => slider.parentElement.classList.contains("off"));
  // No tempo asked: each sample's own, the knob's mark greyed.
  await expect(box).toHaveValue("");
  expect(await off()).toBe(true);
  await expect(bpm).toHaveAttribute("aria-valuetext", "Each sample's own tempo");

  // Dragged up 25 px from where it stands, 120: a pixel a BPM.
  const place = await bpm.boundingBox();
  await page.mouse.move(place.x + 20, place.y + 20);
  await page.mouse.down();
  await page.mouse.move(place.x + 20, place.y - 5, { steps: 3 });
  await page.mouse.up();
  await expect(box).toHaveValue("145");
  expect(await off()).toBe(false);
  await expect(bpm).toHaveAttribute("aria-valuetext", "145 BPM");
  expect((await calls(page, "set_playback")).at(-1).tempo).toBeCloseTo(145 / 120, 3);

  // Typed in the box, the knob follows; a double-click on it asks for none.
  await box.fill("90");
  await expect(bpm).toHaveValue("90");
  await bpm.dblclick();
  await expect(box).toHaveValue("");
  expect(await off()).toBe(true);
  expect((await calls(page, "set_playback")).at(-1).tempo).toBe(1);

  // The volume: its value under it, the arrow keys, 80 % on a double-click.
  const volume = page.getByRole("slider", { name: "Vol" });
  await expect(page.locator("#volume-value")).toHaveText("80 %");
  await volume.focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("#volume-value")).toHaveText("79 %");
  await expect(volume).toHaveAttribute("aria-valuetext", "79 %");
  expect((await calls(page, "set_volume")).at(-1).volume).toBeCloseTo(0.79 * 0.79, 5);
  await volume.dblclick();
  await expect(page.locator("#volume-value")).toHaveText("80 %");
});
