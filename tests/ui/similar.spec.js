// Similar (the S key): the sounds like the current sample in place of the
// search's results, the references followed as a path before the search box.
// In the fake library, the nearer in the library's order, the nearer the
// sound, and another folder is farther.
const { test, expect, openFakeLibrary, calls, row, name } = require("./helpers");

openFakeLibrary();

const trail = (page) => page.locator("#similar-trail");
const steps = (page) => trail(page).locator("button:not(.close)");
const close = (page) => trail(page).locator("button.close");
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
    path: "/lib/Drums/Kick 3.wav",
    query: "",
    favorites: false,
    collection: null,
  });
  await expect(status(page)).toHaveText("Sounds like Kick 3.wav: 30 nearest");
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
  await expect(status(page)).toHaveText("Sounds like Kick 3.wav: 12 nearest");
  expect((await calls(page, "similar")).at(-1).query).toBe("snare");
  await expect(name(page, 0)).toHaveText("Kick 3.wav");
  await expect(name(page, 1)).toHaveText("Snare 1.wav");
});

test("S on a neighbour follows it, × takes one step back, the last × gives the list back", async ({ page }) => {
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
  await expect(steps(page)).toHaveText(["Kick 3.wav", "Kick 2.wav"]);
  await expect(name(page, 0)).toHaveText("Kick 2.wav");
  await expect(status(page)).toHaveText("Sounds like Kick 2.wav: 30 nearest");

  await close(page).click();
  await expect(steps(page)).toHaveText(["Kick 3.wav"]);
  await expect(name(page, 0)).toHaveText("Kick 3.wav");
  await expect(row(page, 0)).toHaveClass(/selected/);

  await close(page).click();
  await expect(trail(page)).toBeHidden();
  await expect(distanceHeader(page)).toBeHidden();
  await expect(page.locator("#search")).toHaveValue("kick");
  await expect(status(page)).toHaveText("12 sample(s)");
  await expect(page.locator('th[data-sort="name"]')).toHaveClass(/sorted-ascending/);
  // The reference left last is the current sample of the list given back.
  await expect(page.locator("#samples tr.selected")).toHaveCount(1);
  await expect(page.locator("#samples tr.selected td").nth(1)).toHaveText("Kick 3.wav");
});

test("the samples of the path are shown in its colour", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await similarTo(page, 2);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("s");
  await expect(steps(page)).toHaveText(["Kick 3.wav", "Kick 2.wav"]);
  // Kick 2, the reference, and Kick 3, before it in the path, among its
  // neighbours; no other row.
  await expect(page.locator("#samples tr.in-path td:nth-child(2)")).toHaveText(["Kick 2.wav", "Kick 3.wav"]);
  const accent = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "color-mix(in srgb, var(--wave) 60%, var(--fg))";
    document.body.append(probe);
    return getComputedStyle(probe).color;
  });
  await expect(page.locator("#samples tr.in-path td:nth-child(2)").first()).toHaveCSS("color", accent);
  await expect(name(page, 1)).toHaveText("Kick 1.wav");
  await expect(name(page, 1)).not.toHaveCSS("color", accent);
  // Out of Similar, no row is.
  await close(page).click();
  await close(page).click();
  await expect(page.locator("#samples tr.in-path")).toHaveCount(0);
});

test("S on the reference takes it out of the path, as × does", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await similarTo(page, 2);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("s");
  await expect(steps(page)).toHaveText(["Kick 3.wav", "Kick 2.wav"]);
  // The current row is the new reference: S again steps back.
  await page.keyboard.press("s");
  await expect(steps(page)).toHaveText(["Kick 3.wav"]);
  await page.keyboard.press("s");
  await expect(trail(page)).toBeHidden();
  await expect(status(page)).toHaveText("50 sample(s)");
});

test("a step of the path clicked goes back to it, the later ones dropped", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await similarTo(page, 2);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("s");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("s");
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
  await expect(status(page)).toHaveText("Sounds like Kick 3.wav: 30 nearest");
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
  await expect(status(page)).toHaveText("Sounds like Kick 3.wav: 30 nearest · 2 not measured yet, left out");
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
  await expect(status(page)).toHaveText("Sounds like Kick 3.wav: 30 nearest");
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
