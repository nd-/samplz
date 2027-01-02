// The layout changed with the mouse and remembered: column widths, the
// collections column folded or widened.
const { test, expect, openFakeLibrary, reload } = require("./helpers");

openFakeLibrary();

// Drags `handle` by (dx, dy) as a person would: press, move, release.
async function drag(page, handle, dx, dy = 0) {
  const box = await handle.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  await page.mouse.up();
}

const width = async (locator) => (await locator.boundingBox()).width;
const height = async (locator) => (await locator.boundingBox()).height;
const stored = (page, key) => page.evaluate((key) => localStorage.getItem(key), key);

async function restart(page) {
  await reload(page);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
}

// No cell of the column drawn cut short, the header included.
const nothingCut = (page, key) =>
  page.evaluate((key) => {
    const header = document.querySelector(`#list-head th[data-sort="${key}"]`);
    const index = [...header.parentElement.children].filter((th) => !th.hidden).indexOf(header);
    const cells = [...document.querySelectorAll("#samples tr[data-index]")].map((tr) => tr.children[index]);
    return [header, ...cells].every((cell) => cell.scrollWidth <= cell.clientWidth);
  }, key);

test("a column widened by its handle, remembered; a double-click fits it to its content", async ({ page }) => {
  const header = page.locator('th[data-sort="bpm"]');
  const handle = header.locator(".resizer");
  expect(await width(header)).toBeCloseTo(70, 0);
  await drag(page, handle, 50);
  expect(await width(header)).toBeCloseTo(120, 0);
  expect(JSON.parse(await stored(page, "columnWidths")).bpm).toBe(120);
  // Resizing does not sort.
  await expect(header).not.toHaveClass(/sorted/);

  await restart(page);
  expect(await width(header)).toBeCloseTo(120, 0);
  await handle.dblclick();
  const fitted = await width(header);
  expect(fitted).toBeLessThan(120);
  expect(await nothingCut(page, "bpm")).toBe(true);
  expect(JSON.parse(await stored(page, "columnWidths")).bpm).toBeCloseTo(fitted, 0);
  await expect(header).not.toHaveClass(/sorted/);
});

test("a column narrowed, then fitted: no cell cut short, the header included", async ({ page }) => {
  // Every handle on screen.
  await page.setViewportSize({ width: 2400, height: 800 });
  for (const key of ["type", "lufs", "codec"]) {
    const header = page.locator(`th[data-sort="${key}"]`);
    await drag(page, header.locator(".resizer"), -300);
    expect(await nothingCut(page, key)).toBe(false);
    await header.locator(".resizer").dblclick();
    expect(await nothingCut(page, key), key).toBe(true);
  }
});

test("fitting a column measures every sample, the rows not drawn too", async ({ page }) => {
  // A long name at the end of the list, far below the rows drawn; short
  // enough to stay under the 1000 px a fitted column is capped at, whatever
  // the machine's font.
  await page.evaluate(() => window.__library.add(`/lib/Zz/${"Long name ".repeat(5)}.wav`));
  await page.evaluate(() => window.__emit("library-changed"));
  await expect(page.locator("#status")).toHaveText("51 sample(s)");
  await page.setViewportSize({ width: 2400, height: 300 });
  await expect(page.locator('#samples tr[data-index="50"]')).toHaveCount(0);
  const header = page.locator('th[data-sort="name"]');
  await header.locator(".resizer").dblclick();
  await page.locator("#list").evaluate((box) => {
    box.scrollTop = box.scrollHeight;
  });
  await expect(page.locator('#samples tr[data-index="50"]')).toHaveCount(1);
  expect(await nothingCut(page, "name")).toBe(true);
});

test("a column is never narrower than 40 pixels", async ({ page }) => {
  const header = page.locator('th[data-sort="type"]');
  await drag(page, header.locator(".resizer"), -300);
  expect(await width(header)).toBeCloseTo(40, 0);
});

test("columns wider than the list make it scroll sideways", async ({ page }) => {
  const list = page.locator("#list");
  const sideways = () => list.evaluate((box) => box.scrollWidth > box.clientWidth);
  // Wide enough for the default widths: at 1400 pixels, with the Info panel
  // and the collections, they already overflow.
  await page.setViewportSize({ width: 2400, height: 800 });
  await expect.poll(sideways).toBe(false);
  await drag(page, page.locator('th[data-sort="name"] .resizer'), 1500);
  expect(await sideways()).toBe(true);
  // The header follows the list sideways.
  await list.evaluate((box) => {
    box.scrollLeft = 300;
    box.dispatchEvent(new Event("scroll"));
  });
  await expect
    .poll(() => page.locator("#list-head").evaluate((head) => head.scrollLeft))
    .toBe(300);
});

test("Folder widened by its handle past the list's edge, remembered, back to taking the rest", async ({ page }) => {
  await page.setViewportSize({ width: 2400, height: 800 });
  const list = page.locator("#list");
  const sideways = () => list.evaluate((box) => box.scrollWidth > box.clientWidth);
  const header = page.locator('th[data-sort="folder"]');
  const handle = header.locator(".resizer");
  await expect.poll(sideways).toBe(false);
  // Taking the rest: as wide as what the other columns leave, once the
  // widths have followed the window's new size (a resize event, which a
  // busy machine may handle after the first measure).
  await expect.poll(() => width(header)).toBeGreaterThan(120);
  const rest = await width(header);

  // Narrower than the rest changes nothing: it still fills the list.
  await drag(page, handle, -100);
  expect(await width(header)).toBeCloseTo(rest, 0);
  expect(await sideways()).toBe(false);

  await handle.dblclick();
  await drag(page, handle, 400);
  expect(await width(header)).toBeCloseTo(rest + 400, 0);
  expect(await sideways()).toBe(true);
  expect(JSON.parse(await stored(page, "columnWidths")).folder).toBeCloseTo(rest + 400, 0);
  // Resizing does not sort.
  await expect(header).not.toHaveClass(/sorted/);

  await restart(page);
  expect(await width(header)).toBeCloseTo(rest + 400, 0);
  await handle.dblclick();
  expect(await width(header)).toBeCloseTo(rest, 0);
  expect(await sideways()).toBe(false);
});

test("Ctrl+B folds the collections column, remembered", async ({ page }) => {
  const column = page.locator("#collections");
  const toggle = page.locator("#toggle-collections");
  await page.keyboard.press("ControlOrMeta+b");
  await expect(column).toHaveClass(/collapsed/);
  await expect(toggle).toHaveText("›");
  await expect(page.locator("#collection-list")).toBeHidden();

  await restart(page);
  await expect(column).toHaveClass(/collapsed/);
  await toggle.click();
  await expect(column).not.toHaveClass(/collapsed/);
  await expect(toggle).toHaveText("‹");
});

test("the collections column widened by its edge, within limits", async ({ page }) => {
  const column = page.locator("#collections");
  const handle = page.locator("#collections-resizer");
  const before = await width(column);
  await drag(page, handle, 100);
  expect(await width(column)).toBeCloseTo(before + 100, 0);

  await restart(page);
  expect(await width(column)).toBeCloseTo(before + 100, 0);
  // Never narrower than 120 pixels.
  await drag(page, handle, -500);
  expect(await width(column)).toBeCloseTo(120, 0);
  // A double-click brings the default back, and forgets the width.
  await handle.dblclick();
  expect(await width(column)).toBeCloseTo(before, 0);
  expect(await stored(page, "collectionsWidth")).toBeNull();
});

test("the waveform as high as the playback bar, whatever the window's width", async ({ page }) => {
  const size = () =>
    page.evaluate(() => {
      const wave = document.getElementById("wave");
      const box = document.getElementById("wave-box").getBoundingClientRect();
      return { height: wave.clientHeight, box: Math.round(box.height), bitmap: wave.height / devicePixelRatio };
    });
  await page.setViewportSize({ width: 1600, height: 800 });
  const wide = await size();
  await page.setViewportSize({ width: 1100, height: 800 });
  const narrow = await size();
  expect(wide.height).toBeGreaterThan(40);
  expect(narrow.height).toBe(wide.height);
  expect(wide.height).toBe(wide.box);
  // Drawn again on resize, at its size on screen.
  expect(narrow.bitmap).toBe(narrow.height);
});

test("the playback bar made higher by its handle, its waveform with it, remembered", async ({ page }) => {
  const bar = page.locator("#player");
  const wave = page.locator("#wave");
  const own = await height(bar);
  const waveBefore = await height(wave);
  await drag(page, page.locator("#player-resizer"), 0, -100);
  expect(await height(bar)).toBeCloseTo(own + 100, 0);
  expect(await height(wave)).toBeCloseTo(waveBefore + 100, 0);
  // Drawn again at its new size.
  expect(await wave.evaluate((canvas) => canvas.height === canvas.clientHeight * devicePixelRatio)).toBe(true);
  expect(Number(await stored(page, "playerHeight"))).toBeCloseTo(own + 100, 0);

  await restart(page);
  expect(await height(bar)).toBeCloseTo(own + 100, 0);

  // Never under what its controls need, nor over half the window.
  await drag(page, page.locator("#player-resizer"), 0, 400);
  expect(await height(bar)).toBeCloseTo(own, 0);
  await drag(page, page.locator("#player-resizer"), 0, -2000);
  expect(await height(bar)).toBeLessThanOrEqual(page.viewportSize().height / 2 + 1);

  // A double-click: its own height again.
  await page.locator("#player-resizer").dblclick();
  expect(await height(bar)).toBeCloseTo(own, 0);
  expect(await stored(page, "playerHeight")).toBeNull();
});

// The scroll bars drawn always shown are the Mac's only (see mac.spec.js).
test("the page is not marked as on a Mac elsewhere", async ({ page }) => {
  await expect(page.locator("html")).not.toHaveAttribute("data-platform", /./);
});

test("the inspector widened by its left edge, with the mouse or the keys, within limits", async ({ page }) => {
  const panel = page.locator("#info");
  const handle = page.getByRole("separator", { name: "Inspector width" });
  const before = await width(panel);
  expect(before).toBeCloseTo(320, 0);
  // The edge is on the left: dragged left, the panel widens.
  await drag(page, handle, -100);
  expect(await width(panel)).toBeCloseTo(before + 100, 0);
  await expect(handle).toHaveAttribute("aria-valuenow", String(before + 100));

  await restart(page);
  expect(await width(panel)).toBeCloseTo(before + 100, 0);
  // Never narrower than 240 pixels, nor wider than half the window.
  await drag(page, handle, 500);
  expect(await width(panel)).toBeCloseTo(240, 0);
  await drag(page, handle, -2000);
  const half = await page.evaluate(() => Math.round(Math.max(320, innerWidth / 2)));
  expect(await width(panel)).toBeCloseTo(half, 0);
  // A double-click brings the default back, and forgets the width.
  await handle.dblclick();
  expect(await width(panel)).toBeCloseTo(before, 0);
  expect(await stored(page, "infoWidth")).toBeNull();

  // The keys: ← widens, → narrows, Home the default; the list's ← → stay out.
  await handle.focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  expect(await width(panel)).toBeCloseTo(before + 32, 0);
  expect(Number(await stored(page, "infoWidth"))).toBeCloseTo(before + 32, 0);
  await page.keyboard.press("ArrowRight");
  expect(await width(panel)).toBeCloseTo(before + 16, 0);
  await page.keyboard.press("Home");
  expect(await width(panel)).toBeCloseTo(before, 0);
  expect(await stored(page, "infoWidth")).toBeNull();

  // Folded, the edge is gone.
  await page.locator("#toggle-info").click();
  await expect(handle).toBeHidden();
});

test("the left column and the playback bar resized with the keys", async ({ page }) => {
  for (const [name, panel, grow, shrink, saved, side] of [
    ["Left column width", "#collections", "ArrowRight", "ArrowLeft", "collectionsWidth", "width"],
    ["Playback bar height", "#player", "ArrowUp", "ArrowDown", "playerHeight", "height"],
  ]) {
    const handle = page.getByRole("separator", { name });
    const size = async () => (await page.locator(panel).boundingBox())[side];
    const before = await size();
    await expect(handle).toHaveAttribute("aria-valuenow", String(Math.round(before)));
    await handle.focus();
    await page.keyboard.press(grow);
    await page.keyboard.press(grow);
    expect(await size()).toBeCloseTo(before + 32, 0);
    await expect(handle).toHaveAttribute("aria-valuenow", String(Math.round(before + 32)));
    expect(Number(await stored(page, saved))).toBeCloseTo(before + 32, 0);
    await page.keyboard.press(shrink);
    expect(await size()).toBeCloseTo(before + 16, 0);
    await page.keyboard.press("Home");
    expect(await size()).toBeCloseTo(before, 0);
    expect(await stored(page, saved)).toBeNull();
  }
});
