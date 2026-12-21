// The inspector: the current sample's details and where they come from,
// what the file says of itself, several samples at once, and folding it.
const { test, expect, openFakeLibrary, calls, name, reload } = require("./helpers");

openFakeLibrary();

// In the fake library: Kick 1, whose file carries metadata, and a bass loop
// of 2 s at 120 BPM in Am, mono.
const KICK = 0;
const BASS = 24;

const panel = (page) => page.locator("#info");
const list = (page) => page.locator("#info-list");

// The value shown for `label`, its origin included: at the top of the
// inspector, or in its details.
const value = (page, label) =>
  page.locator(`#inspector dt:text-is("${label}") + dd`);

async function select(page, index) {
  await page.locator("#autoplay").uncheck();
  await name(page, index).click();
}

test("without a selection, the panel says what to do", async ({ page }) => {
  await expect(page.locator("#inspect-empty")).toHaveText(/^Select a sample to see its details\./);
  await expect(page.locator("#inspect-collections")).toBeHidden();
});

test("a sample's details and where they come from", async ({ page }) => {
  await select(page, BASS);
  await expect(page.locator("#inspect-name")).toHaveValue("Bass 1 120BPM Am");
  await expect(value(page, "Name")).toHaveText("Bass 1 120BPM Am.wav");
  await expect(value(page, "Folder")).toHaveText("/lib/Loops");
  await expect(value(page, "BPM")).toHaveText("120");
  await expect(value(page, "Format")).toHaveText("WAV · pcm_s24le · 24 bit · 44.1 kHz · mono");
  // Two seconds at 120 BPM: one bar of four beats.
  await expect(value(page, "Length")).toHaveText("2.00 s · 1 bar");
  await expect(value(page, "Size")).toHaveText("2.4 MB");
  await expect(value(page, "Tempo")).toHaveText("120 BPM from the name");
  await expect(value(page, "Key")).toHaveText("Am");
  await expect(value(page, "Loop")).toHaveText("Loop from the words of its name or folders");
  await expect(page.locator("#inspect-type")).toHaveText("No type");
  // Nothing the file says of itself: no such heading.
  await expect(list(page).locator("h3")).toHaveCount(0);
});

test("what the file says of itself, under its own heading", async ({ page }) => {
  await select(page, KICK);
  await expect(list(page).locator("h3")).toHaveText("In the file");
  await expect(value(page, "Artist")).toHaveText("Hutch");
  await expect(value(page, "Genre")).toHaveText("Dub");
  // A one-shot: no bars after its length.
  await expect(value(page, "Length")).not.toContainText("bar");
});

test("a file that cannot be read says why, the rest still shown", async ({ page }) => {
  await page.evaluate(() => window.__unreadable.push("/lib/Drums/Kick 2.wav"));
  await select(page, KICK + 1);
  await expect(value(page, "Error")).toHaveText("/lib/Drums/Kick 2.wav: permission denied");
  await expect(value(page, "Name")).toHaveText("Kick 2.wav");
  await expect(value(page, "Size")).toHaveCount(0);
});

test("a multiple selection: how many, the first names, no details", async ({ page }) => {
  await select(page, KICK);
  await expect(page.locator("#inspect-type")).toHaveText("Drums › Kick");
  await name(page, KICK + 5).click({ modifiers: ["Shift"] });
  await expect(page.locator("#inspect-count")).toHaveText("6 samples selected");
  await expect(page.locator("#inspect-names")).toHaveText("Kick 1.wav, Kick 2.wav, Kick 3.wav, Kick 4.wav and 2 more");
  await expect(page.locator("#inspect-one")).toBeHidden();
  await expect(page.locator("#inspect-details")).toBeHidden();
});

test("the name box renames the file, its extension kept; Esc puts it back", async ({ page }) => {
  await select(page, KICK);
  const box = page.locator("#inspect-name");
  await box.fill("Kick dry");
  await box.press("Escape");
  await expect(box).toHaveValue("Kick 1");
  expect(await calls(page, "rename_sample")).toHaveLength(0);
  // Esc there did not stop nor deselect.
  await expect(name(page, KICK)).toHaveText("Kick 1.wav");

  await box.fill("Kick dry");
  await box.press("Enter");
  expect((await calls(page, "rename_sample")).at(-1)).toEqual({ path: "/lib/Drums/Kick 1.wav", name: "Kick dry" });
  await expect(page.locator("#samples tr.selected td.name")).toHaveText("Kick dry.wav");
  await expect(box).toHaveValue("Kick dry");
  // Enter there played nothing.
  expect(await calls(page, "play")).toHaveLength(0);
});

test("Favorite and Play act on the selection and the whole sample", async ({ page }) => {
  await select(page, KICK);
  const favorite = page.locator("#inspect-favorite");
  await expect(favorite).toHaveText("☆ Favorite");
  await favorite.click();
  await expect(favorite).toHaveText("★ Favorited");
  await expect(page.locator('#samples tr[data-index="0"] td.star')).toHaveText("★");
  const play = page.locator("#inspect-play");
  await play.click();
  expect((await calls(page, "play")).at(-1)).toMatchObject({ path: "/lib/Drums/Kick 1.wav", start: 0, end: null });
  await expect(play).toHaveText("Stop");
  await play.click();
  expect(await calls(page, "stop")).toHaveLength(1);
  await expect(play).toHaveText("Play");
});

test("the Collections section: a chip per collection, dashed for some of the selection, a suggestion adds, × takes out", async ({ page }) => {
  await page.locator("#add-collection").click();
  await page.locator("#collection-name").fill("Set");
  await page.locator("#collection-name").press("Enter");
  await select(page, KICK);
  await expect(page.getByRole("heading", { name: "Collections", level: 3 })).toBeVisible();
  const chip = page.locator("#collection-bar .held-chip");
  const suggestion = page.locator("#collection-suggestions button", { hasText: "+ set" });
  await expect(chip).toHaveCount(0);
  await suggestion.click();
  await expect(chip).toHaveText("set×");
  await expect(suggestion).toHaveCount(0);
  await name(page, KICK + 1).click({ modifiers: ["Shift"] });
  await expect(chip).toHaveText("set 1/2×");
  await expect(chip).toHaveClass(/partial/);
  // Some: the suggestion adds them all.
  await suggestion.click();
  await expect(chip).toHaveText("set×");
  await expect(chip).not.toHaveClass(/partial/);
  // All: × takes them all out.
  await chip.getByRole("button", { name: "Take the 2 samples out of set" }).click();
  await expect(chip).toHaveCount(0);
  expect((await calls(page, "remove_from_collection")).at(-1).paths).toHaveLength(2);
});

test("Ctrl+I folds the panel, which then reads no file, and is remembered", async ({ page }) => {
  await select(page, KICK);
  await expect(value(page, "Artist")).toHaveText("Hutch");
  await page.keyboard.press("ControlOrMeta+i");
  await expect(panel(page)).toHaveClass(/collapsed/);
  await expect(list(page)).toBeHidden();

  // Folded, another sample's file is not read.
  const read = (await calls(page, "file_info")).length;
  await name(page, BASS).click();
  await page.waitForTimeout(100);
  expect(await calls(page, "file_info")).toHaveLength(read);

  await reload(page);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  await expect(panel(page)).toHaveClass(/collapsed/);

  // Unfolded with its button: the current sample's file is read then.
  await page.locator("#autoplay").uncheck();
  await name(page, KICK).click();
  await page.locator("#toggle-info").click();
  await expect(panel(page)).not.toHaveClass(/collapsed/);
  await expect(value(page, "Artist")).toHaveText("Hutch");
});

test("a value cut short at the top shows whole in its tooltip, and no longer once the panel is wide enough", async ({ page }) => {
  await select(page, BASS);
  const format = value(page, "Format");
  // Narrowest, the format no longer fits.
  await page.evaluate(() => setInfoWidth(240));
  await format.hover();
  await expect(format).toHaveAttribute("title", "WAV · pcm_s24le · 24 bit · 44.1 kHz · mono");
  await page.evaluate(() => setInfoWidth(600));
  await value(page, "Key").hover();
  await format.hover();
  await expect(format).toHaveAttribute("title", "");
});
