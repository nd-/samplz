// Similar (the S key): the sounds like the current sample in place of the
// search's results, the references followed as a path before the search box.
// In the fake library, the nearer in the library's order, the nearer the
// sound, and another folder is farther.
const { test, expect, openFakeLibrary, calls, row, name, reload } = require("./helpers");

openFakeLibrary();

const trail = (page) => page.locator("#similar-trail");
const steps = (page) => trail(page).locator("button:not(.close)");
// The × of the reference added last.
const close = (page) => trail(page).locator("button.close").last();
const distanceHeader = (page) => page.locator('th[data-sort="distance"]');
const status = (page) => page.locator("#status");
const lastPlayed = async (page) => (await calls(page, "play")).at(-1)?.path;
const library = (page, action, ...args) =>
  page.evaluate(([action, args]) => window.__library[action](...args), [action, args]);

async function similarTo(page, index) {
  await name(page, index).click();
  await page.locator("#list").focus();
  await page.keyboard.press("s");
}

test("S lists the sounds like the current sample, nearest first, the reference at the top", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await similarTo(page, 2);

  expect((await calls(page, "similar")).at(-1)).toEqual({
    paths: ["/lib/Drums/Kick 3.wav"],
    query: "",
    favorites: false,
    collection: null,
  });
  await expect(status(page)).toHaveText("Sounds like Kick 3.wav: 49 sample(s), nearest first");
  await expect(name(page, 0)).toHaveText("Kick 3.wav");
  await expect(row(page, 0)).toHaveClass(/selected/);
  await expect(row(page, 0).locator("td.distance")).toHaveText("reference");
  // Kick 2 and Kick 4 equally near: by path.
  await expect(name(page, 1)).toHaveText("Kick 2.wav");
  await expect(name(page, 2)).toHaveText("Kick 4.wav");
  // A bar and a percentage, the distance itself in the tooltip; the
  // nearest the most alike.
  const near = row(page, 1).locator("td.distance");
  await expect(near).toHaveText(/^\d+ %$/);
  await expect(near).toHaveAttribute("title", /^Distance 0\.05 /);
  await expect(near.locator(".bar i")).toHaveAttribute("style", /width: \d+%/);
  const percents = await page.$$eval("#samples td.distance .percent", (cells) => cells.map((td) => parseInt(td.textContent)));
  expect(percents).toEqual([...percents].sort((a, b) => b - a));
  await expect(distanceHeader(page)).toBeVisible();
  await expect(distanceHeader(page)).toHaveText("Match");
  await expect(distanceHeader(page)).toHaveClass(/sorted-descending/);
  await expect(steps(page)).toHaveText(["Kick 3.wav"]);
  // Opening it plays nothing: the sound playing goes on.
  expect(await calls(page, "play")).toHaveLength(0);
});

test("the search box filters the neighbours, the reference staying first", async ({ page }) => {
  await similarTo(page, 2);
  await expect(steps(page)).toHaveText(["Kick 3.wav"]);
  await page.locator("#search").fill("snare");
  await expect(status(page)).toHaveText("Sounds like Kick 3.wav: 12 sample(s), nearest first");
  expect((await calls(page, "similar")).at(-1).query).toBe("snare");
  await expect(name(page, 0)).toHaveText("Kick 3.wav");
  await expect(name(page, 1)).toHaveText("Snare 1.wav");
});

test("S on a neighbour replaces the reference, × gives the list back", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await page.locator("#search").fill("kick");
  await expect(status(page)).toHaveText("12 sample(s)");
  await page.locator('th[data-sort="name"]').click();
  await similarTo(page, 2);
  // The words that found the reference are put aside.
  await expect(page.locator("#search")).toHaveValue("");

  await page.keyboard.press("ArrowDown");
  await expect(row(page, 1)).toHaveClass(/selected/);
  await page.keyboard.press("s");
  // S replaces the reference: only Kick 2 now.
  await expect(steps(page)).toHaveText(["Kick 2.wav"]);
  await expect(name(page, 0)).toHaveText("Kick 2.wav");
  await expect(status(page)).toHaveText("Sounds like Kick 2.wav: 49 sample(s), nearest first");
  expect((await calls(page, "similar")).at(-1).paths).toEqual(["/lib/Drums/Kick 2.wav"]);

  await close(page).click();
  await expect(trail(page)).toBeHidden();
  await expect(distanceHeader(page)).toBeHidden();
  await expect(page.locator("#search")).toHaveValue("kick");
  await expect(status(page)).toHaveText("12 sample(s)");
  await expect(page.locator('th[data-sort="name"]')).toHaveClass(/sorted-ascending/);
  // The reference left last is the current sample of the list given back.
  await expect(page.locator("#samples tr.selected")).toHaveCount(1);
  await expect(page.locator("#samples tr.selected td.name")).toHaveText("Kick 2.wav");
});

test("the references stand out: names in bold, their own background, a line under the last one", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await similarTo(page, 2);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+S");
  await expect(steps(page)).toHaveText(["Kick 3.wav", "Kick 2.wav"]);
  // The two references; no other row.
  await expect(page.locator("#samples tr.in-path td.name")).toHaveText(["Kick 3.wav", "Kick 2.wav"]);
  await expect(name(page, 0)).toHaveCSS("font-weight", "600");
  await expect(name(page, 1)).toHaveCSS("font-weight", "600");
  await expect(name(page, 2)).toHaveText("Kick 1.wav");
  await expect(name(page, 2)).toHaveCSS("font-weight", "500");
  await expect(page.locator("#samples tr.reference td.name")).toHaveText(["Kick 3.wav", "Kick 2.wav"]);
  const background = (index) => row(page, index).evaluate((tr) => getComputedStyle(tr).backgroundColor);
  expect(await background(0)).not.toEqual(await background(2));
  // The line under the last reference only.
  await expect(page.locator("#samples tr.last-reference td.name")).toHaveText(["Kick 2.wav"]);
  // Every row has its fine line; the last reference's is the accent's, 2 px.
  const line = (index) => name(page, index).evaluate((td) => getComputedStyle(td).backgroundImage);
  expect(await line(1)).not.toEqual(await line(0));
  expect(await line(0)).toEqual(await line(2));
  // Every row keeps the list's own height.
  const heights = await page.$$eval("#samples tr[data-index]", (rows) => [...new Set(rows.map((tr) => tr.getBoundingClientRect().height))]);
  expect(heights).toHaveLength(1);
  // Sorted otherwise, the references no longer head the list: no line.
  await page.locator('th[data-sort="name"]').click();
  await expect(page.locator("#samples tr.last-reference")).toHaveCount(0);
  await page.locator('th[data-sort="distance"]').click();
  // Out of Similar, no row is.
  await close(page).click();
  await close(page).click();
  await expect(page.locator("#samples tr.in-path")).toHaveCount(0);
  await expect(page.locator("#samples tr.reference")).toHaveCount(0);
});

test("S on a reference drops it, as its × does", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await similarTo(page, 2);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+S");
  await expect(steps(page)).toHaveText(["Kick 3.wav", "Kick 2.wav"]);
  // The current row is the reference added last.
  await page.keyboard.press("s");
  await expect(steps(page)).toHaveText(["Kick 3.wav"]);
  await page.keyboard.press("s");
  await expect(trail(page)).toBeHidden();
  await expect(status(page)).toHaveText("50 sample(s)");
});

test("a reference clicked drops those added after it", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await similarTo(page, 2);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+S");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+S");
  await expect(steps(page)).toHaveCount(3);
  await steps(page).first().click();
  await expect(steps(page)).toHaveText(["Kick 3.wav"]);
  await expect(name(page, 0)).toHaveText("Kick 3.wav");
});

test("R plays the reference again, the current row kept", async ({ page }) => {
  await similarTo(page, 2);
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => lastPlayed(page)).toBe("/lib/Drums/Kick 2.wav");
  await page.keyboard.press("r");
  await expect.poll(() => lastPlayed(page)).toBe("/lib/Drums/Kick 3.wav");
  await expect(row(page, 1)).toHaveClass(/selected/);
  await expect(page.locator("#playhead")).toBeHidden();
});

test("a sound ending leaves Similar's status line, not the plain count", async ({ page }) => {
  await similarTo(page, 2);
  await page.keyboard.press("ArrowDown");
  await expect(status(page)).toHaveText("▶ Kick 2.wav");
  await page.keyboard.press("Escape");
  await expect(status(page)).toHaveText("Sounds like Kick 3.wav: 49 sample(s), nearest first");
});

test("R outside Similar does nothing", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await name(page, 2).click();
  await page.keyboard.press("r");
  expect(await calls(page, "play")).toHaveLength(0);
});

test("S typed in a text box is a letter", async ({ page }) => {
  await name(page, 2).click();
  await page.locator("#search").focus();
  await page.keyboard.type("s");
  await expect(page.locator("#search")).toHaveValue("s");
  expect(await calls(page, "similar")).toHaveLength(0);
});

test("a silent sample: an error, and the list stays as it was", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await library(page, "set", "/lib/Drums/Kick 3.wav", { silent: true });
  await page.locator("#search").fill("kick");
  await expect(status(page)).toHaveText("12 sample(s)");
  await similarTo(page, 2);
  await expect(page.locator("#error-box")).toContainText("silent, no timbre to compare");
  await expect(trail(page)).toBeHidden();
  await expect(page.locator("#search")).toHaveValue("kick");
  await expect(row(page, 2)).toHaveClass(/selected/);
  await page.locator("#error-close").click();
});

test("samples not measured yet are counted in the status line", async ({ page }) => {
  await library(page, "set", "/lib/Drums/Kick 5.wav", { unmeasured: true });
  await library(page, "set", "/lib/Pads/Pad 1.wav", { unmeasured: true });
  await similarTo(page, 2);
  await expect(status(page)).toHaveText("Sounds like Kick 3.wav: 47 sample(s), nearest first · 2 not measured yet, left out");
});

test("the row menu finds the sounds like the current sample, then steps back", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await name(page, 2).click({ button: "right" });
  await page.locator("#context-menu button", { hasText: "Find sounds like Kick 3.wav (S)" }).click();
  await expect(steps(page)).toHaveText(["Kick 3.wav"]);
  await name(page, 0).click({ button: "right" });
  await page.locator("#context-menu button", { hasText: "Back to the list (S)" }).click();
  await expect(trail(page)).toBeHidden();
});

test("a change on disk keeps the neighbours shown", async ({ page }) => {
  await similarTo(page, 2);
  await expect(status(page)).toHaveText("Sounds like Kick 3.wav: 49 sample(s), nearest first");
  await library(page, "remove", "/lib/Drums/Kick 2.wav");
  await page.evaluate(() => window.__emit("library-changed"));
  // The fake's distances follow the library's order: Kick 1 comes nearer.
  await expect(name(page, 1)).toHaveText("Kick 1.wav");
  await expect(page.locator("#samples td", { hasText: "Kick 2.wav" })).toHaveCount(0);
  await expect(steps(page)).toHaveText(["Kick 3.wav"]);
  await expect(row(page, 0)).toHaveClass(/selected/);
});

test("the Distance column cannot be hidden, and is not offered in the columns menu", async ({ page }) => {
  await page.locator("#list-head").click({ button: "right" });
  await expect(page.locator("#context-menu")).not.toContainText("Distance");
  await page.keyboard.press("Escape");
  await expect(distanceHeader(page)).toBeHidden();
});

const separators = (page) => trail(page).locator(".separator");
const lastSimilar = async (page) => (await calls(page, "similar")).at(-1).paths;

test("Shift+S adds the current sample to the references: sounds like both", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await similarTo(page, 2);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+S");
  expect(await lastSimilar(page)).toEqual(["/lib/Drums/Kick 3.wav", "/lib/Drums/Kick 2.wav"]);
  await expect(steps(page)).toHaveText(["Kick 3.wav", "Kick 2.wav"]);
  await expect(separators(page)).toHaveText(["+"]);
  await expect(status(page)).toHaveText("Sounds like Kick 3.wav + Kick 2.wav: 48 sample(s), nearest first");
  await expect(name(page, 0)).toHaveText("Kick 3.wav");
  await expect(name(page, 1)).toHaveText("Kick 2.wav");
  await expect(row(page, 1).locator("td.distance")).toHaveText("reference");
  // As far as from the reference it is least like: Kick 1 and Kick 4 both
  // two steps from one of them.
  await expect(name(page, 2)).toHaveText("Kick 1.wav");
  await expect(name(page, 3)).toHaveText("Kick 4.wav");
  await expect(row(page, 1)).toHaveClass(/selected/);
  await expect(page.locator("#samples tr.in-path")).toHaveCount(2);

  // × takes the added reference out.
  await close(page).click();
  await expect(steps(page)).toHaveText(["Kick 3.wav"]);
  expect(await lastSimilar(page)).toEqual(["/lib/Drums/Kick 3.wav"]);
});

test("Shift+S on a selection, outside Similar: sounds like all of it", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await name(page, 0).click();
  await name(page, 2).click({ modifiers: ["Shift"] });
  await page.keyboard.press("Shift+S");
  expect(await lastSimilar(page)).toEqual(["/lib/Drums/Kick 1.wav", "/lib/Drums/Kick 2.wav", "/lib/Drums/Kick 3.wav"]);
  await expect(steps(page)).toHaveText(["Kick 1.wav", "Kick 2.wav", "Kick 3.wav"]);
  await expect(separators(page)).toHaveText(["+", "+"]);
  await expect(status(page)).toHaveText("Sounds like 3 samples: 47 sample(s), nearest first");
  await expect(page.locator("#samples td.distance.reference")).toHaveCount(3);
});

test("S after Shift+S makes the current sample the only reference", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await similarTo(page, 2);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+S");
  await page.keyboard.press("ArrowDown");
  await expect(row(page, 2)).toHaveClass(/selected/);
  await page.keyboard.press("s");
  expect(await lastSimilar(page)).toEqual(["/lib/Drums/Kick 1.wav"]);
  await expect(steps(page)).toHaveText(["Kick 1.wav"]);
  await expect(separators(page)).toHaveCount(0);
});

test("S on one of several references drops it; Shift+S on a reference does nothing", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await similarTo(page, 2);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+S");
  const asked = (await calls(page, "similar")).length;
  await page.keyboard.press("Shift+S");
  expect(await calls(page, "similar")).toHaveLength(asked);
  await page.keyboard.press("ArrowUp");
  await expect(row(page, 0)).toHaveClass(/selected/);
  await page.keyboard.press("s");
  await expect(steps(page)).toHaveText(["Kick 2.wav"]);
});

test("R plays each reference in turn", async ({ page }) => {
  await similarTo(page, 2);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+S");
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => lastPlayed(page)).toBe("/lib/Drums/Kick 1.wav");
  await page.keyboard.press("r");
  await expect.poll(() => lastPlayed(page)).toBe("/lib/Drums/Kick 3.wav");
  await page.keyboard.press("r");
  await expect.poll(() => lastPlayed(page)).toBe("/lib/Drums/Kick 2.wav");
  await page.keyboard.press("r");
  await expect.poll(() => lastPlayed(page)).toBe("/lib/Drums/Kick 3.wav");
});

test("the row menu offers Shift+S too", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await similarTo(page, 2);
  await name(page, 1).click({ button: "right" });
  await page.locator("#context-menu button", { hasText: "Also like Kick 2.wav (Shift+S)" }).click();
  await expect(steps(page)).toHaveText(["Kick 3.wav", "Kick 2.wav"]);
  await expect(separators(page)).toHaveText(["+"]);
});

test("each reference has its ×, dropping it alone, the others kept in their order", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await similarTo(page, 2);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+S");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+S");
  await expect(steps(page)).toHaveText(["Kick 3.wav", "Kick 2.wav", "Kick 1.wav"]);
  await expect(trail(page).locator("button.close")).toHaveCount(3);

  await trail(page).locator(".reference", { hasText: "Kick 2.wav" }).locator("button.close").click();
  await expect(steps(page)).toHaveText(["Kick 3.wav", "Kick 1.wav"]);
  expect(await lastSimilar(page)).toEqual(["/lib/Drums/Kick 3.wav", "/lib/Drums/Kick 1.wav"]);

  // S on the first reference's row drops it too.
  await page.locator("#samples tr.in-path", { hasText: "Kick 3.wav" }).locator("td.name").click();
  await page.keyboard.press("s");
  await expect(steps(page)).toHaveText(["Kick 1.wav"]);
  expect(await lastSimilar(page)).toEqual(["/lib/Drums/Kick 1.wav"]);

  // The last one's ×: back to the list.
  await close(page).click();
  await expect(trail(page)).toBeHidden();
});

test("the whole library is listed, the farthest sound at the end with the lowest match", async ({ page }) => {
  await similarTo(page, 2);
  await expect(status(page)).toHaveText("Sounds like Kick 3.wav: 49 sample(s), nearest first");
  await page.locator("#list").evaluate((box) => {
    box.scrollTop = box.scrollHeight;
  });
  // Against the farthest of the whole list: it keeps a fifth.
  await expect(row(page, 49).locator("td.distance")).toHaveText("20 %");
});

test("Compare by: what counts when comparing, set with sliders in a bar shown with Similar, the list ranked again, remembered", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  const bar = page.getByRole("region", { name: "Compare by" });
  const slider = (label) => bar.getByRole("slider", { name: label });
  const lastSimilar = async () => (await calls(page, "similar")).at(-1);
  // Outside Similar there is nothing to weigh.
  await expect(bar).toBeHidden();
  await similarTo(page, 2);
  // Shown at once, without taking the focus from the list.
  await expect(bar).toBeVisible();
  expect(await page.evaluate(() => document.activeElement.closest("#weights"))).toBeNull();
  // Every weight plain: none sent.
  expect(await lastSimilar()).not.toHaveProperty("weights");

  await name(page, 4).click();
  await expect(slider("Attack")).toHaveValue("100");
  await expect(bar.getByRole("button", { name: "Reset" })).toBeDisabled();
  await slider("Attack").fill("200");
  await slider("Length").fill("0");
  await expect(slider("Attack")).toHaveAttribute("aria-valuetext", "200 %");
  await expect(bar.locator("output.shifted")).toHaveText(["200 %", "0 %"]);
  await expect.poll(lastSimilar).toMatchObject({
    paths: ["/lib/Drums/Kick 3.wav"],
    weights: { timbre: 1, brightness: 1, attack: 2, length: 0 },
  });
  // Still in Similar, the current sample kept.
  await expect(row(page, 4)).toHaveClass(/focus/);
  await expect(steps(page)).toHaveText(["Kick 3.wav"]);

  // Remembered at the next launch.
  await reload(page);
  await expect(status(page)).toHaveText("50 sample(s)");
  await similarTo(page, 2);
  expect((await lastSimilar()).weights).toEqual({ timbre: 1, brightness: 1, attack: 2, length: 0 });
  await expect(slider("Attack")).toHaveValue("200");

  // A double-click brings one back, Reset all of them.
  await slider("Attack").dblclick();
  await expect(slider("Attack")).toHaveValue("100");
  await expect.poll(async () => (await lastSimilar()).weights).toEqual({ timbre: 1, brightness: 1, attack: 1, length: 0 });
  await bar.getByRole("button", { name: "Reset" }).click();
  await expect(slider("Length")).toHaveValue("100");
  await expect.poll(lastSimilar).not.toHaveProperty("weights");

  // Gone with Similar.
  await close(page).click();
  await expect(bar).toBeHidden();
});
