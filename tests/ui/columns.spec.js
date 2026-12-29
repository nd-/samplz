// The list's columns: the header's menu, the column taking the width left,
// sorting by the other columns, and the stripes.
const { test, expect, openFakeLibrary, calls, row, name, reload } = require("./helpers");

openFakeLibrary();

const menu = (page) => page.locator("#context-menu");
const entry = (page, text) => menu(page).locator("button", { hasText: text });
const header = (page, key) => page.locator(`th[data-sort="${key}"]`);

async function openColumnMenu(page) {
  await page.locator("#list-head th").first().click({ button: "right" });
  await expect(menu(page)).toBeVisible();
}

test("the header's menu: Name always shown, several switched in a row", async ({ page }) => {
  await openColumnMenu(page);
  await expect(entry(page, "Name")).toBeDisabled();
  await expect(entry(page, "Name")).toHaveAttribute("title", "Always shown");
  await expect(entry(page, "Codec").locator(".tick")).toHaveText("✓");

  // The menu stays open: two columns hidden one after the other.
  await entry(page, "Codec").click();
  await entry(page, "LUFS").click();
  await expect(entry(page, "Codec").locator(".tick")).toHaveText("");
  await expect(header(page, "codec")).toBeHidden();
  await expect(header(page, "lufs")).toBeHidden();

  await entry(page, "Show all columns").click();
  await expect(header(page, "codec")).toBeVisible();
  await expect(header(page, "lufs")).toBeVisible();
  await expect(entry(page, "Show all columns")).toBeDisabled();
});

test("the last header shown has no line after it", async ({ page }) => {
  await expect(header(page, "favorite")).toHaveClass(/last/);
  await openColumnMenu(page);
  await entry(page, "Favorite").click();
  await expect(header(page, "folder")).toHaveClass(/last/);
  // The star shown again: the line comes back after Folder.
  await entry(page, "Favorite").click();
  await expect(header(page, "favorite")).toHaveClass(/last/);
  await expect(header(page, "folder")).not.toHaveClass(/last/);
});

test("at the first launch, the columns of the design; the others a right-click away", async ({ page }) => {
  await page.evaluate(() => {
    localStorage.removeItem("hiddenColumns");
    sessionStorage.setItem("firstLaunch", "yes");
  });
  await reload(page);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  const shown = await page.locator("#list-head th:not([hidden])").evaluateAll((headers) =>
    headers.map((header) => header.dataset.sort ?? header.dataset.col),
  );
  expect(shown).toEqual(["play", "wave", "name", "length", "bpm", "key", "type", "added", "collections", "favorite"]);
});

test("a choice of columns stored before Rate, Bits and Size came: they start hidden, then follow the choice", async ({ page }) => {
  // Every column shown, as chosen in a version without them.
  await page.evaluate(() => {
    localStorage.setItem("hiddenColumns", "[]");
    localStorage.removeItem("knownColumns");
  });
  await reload(page);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  for (const key of ["rate", "bits", "size"]) await expect(header(page, key)).toBeHidden();
  await expect(header(page, "added")).toBeVisible();
  await expect(header(page, "codec")).toBeVisible();

  // Shown by hand, Rate stays shown at the next launch.
  await openColumnMenu(page);
  await entry(page, "Rate").click();
  await page.keyboard.press("Escape");
  await reload(page);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  await expect(header(page, "rate")).toBeVisible();
  await expect(header(page, "bits")).toBeHidden();
});

test("Folder hidden, Name takes the width left, until its handle gives it one", async ({ page }) => {
  const width = async () => (await header(page, "name").boundingBox()).width;
  const before = await width();
  await openColumnMenu(page);
  await entry(page, "Folder").click();
  await page.keyboard.press("Escape");
  // Wide enough window: Name grows into the room Folder left.
  await page.setViewportSize({ width: 2400, height: 800 });
  await expect.poll(width).toBeGreaterThan(before + 100);

  // Dragged, narrower then wider: the edge follows the pointer, and
  // Collections takes the width left.
  const handle = header(page, "name").locator(".resizer");
  const pull = async (dx) => {
    const box = await handle.boundingBox();
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 4 });
    await page.mouse.up();
  };
  const rest = await width();
  const collections = (await header(page, "collections").boundingBox()).width;
  await pull(-200);
  expect(await width()).toBeCloseTo(rest - 200, 0);
  expect((await header(page, "collections").boundingBox()).width).toBeCloseTo(collections + 200, 0);
  await pull(80);
  expect(await width()).toBeCloseTo(rest - 120, 0);
  // The rows' cells are as wide as the header's.
  expect((await name(page, 0).boundingBox()).width).toBeCloseTo(rest - 120, 0);

  await reload(page);
  await expect.poll(width).toBeCloseTo(rest - 120, 0);
});

test("sorted by length, numbers in their order", async ({ page }) => {
  await header(page, "length").click();
  // Length is each row's first number.
  const lengths = await page
    .locator("#samples tr[data-index]")
    .evaluateAll((rows) => rows.map((row) => row.querySelector("td.number").textContent));
  const seconds = lengths.map((text) => parseFloat(text));
  expect(seconds).toEqual([...seconds].sort((a, b) => a - b));
});

test("samples in no collection stay last, sorted by collections either way", async ({ page }) => {
  await page.evaluate(() => {
    window.__library.collect("/lib/Pads/Pad 13.wav", "airy");
    window.__library.collect("/lib/Drums/Snare 12.wav", "tight");
    window.__emit("library-changed", null);
  });
  await expect(page.locator("#collection-list li", { hasText: "tight" })).toBeVisible();
  await header(page, "collections").click();
  await expect(name(page, 0)).toHaveText("Pad 13.wav");
  await expect(name(page, 1)).toHaveText("Snare 12.wav");
  await header(page, "collections").click();
  await expect(name(page, 0)).toHaveText("Snare 12.wav");
  await expect(name(page, 1)).toHaveText("Pad 13.wav");
});

test("the sort is kept from one search to the next", async ({ page }) => {
  await header(page, "name").click();
  await header(page, "name").click();
  await page.locator("#search").fill("kick");
  await expect(page.locator("#status")).toHaveText("12 sample(s)");
  await expect(name(page, 0)).toHaveText("Kick 12.wav");
  await expect(header(page, "name")).toHaveClass(/sorted-descending/);
});

test("one row in two is striped, after its place in the list", async ({ page }) => {
  await expect(row(page, 0)).not.toHaveClass(/striped/);
  await expect(row(page, 1)).toHaveClass(/striped/);
  // Scrolled, the rows keep their own stripe whatever their place in the
  // table drawn.
  await page.locator("#list").evaluate((list) => {
    list.scrollTop = list.scrollHeight;
  });
  await expect(row(page, 49)).toHaveClass(/striped/);
  await expect(row(page, 48)).not.toHaveClass(/striped/);
});

test("RMS and Crest: the level and how sparse the sound is, sortable, in the tooltip and Info", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  // Kick 1: RMS -11, crest 10 (the fake's values).
  const kick = page.locator('#samples tr[data-index="0"]');
  const columnOf = (key) =>
    page.evaluate((key) => {
      const headers = [...document.querySelectorAll("#list-head th:not([hidden])")];
      return headers.findIndex((th) => th.dataset.sort === key);
    }, key);
  const rms = await columnOf("rms");
  const crest = await columnOf("crest");
  await expect(kick.locator("td").nth(rms)).toHaveText("-11.0");
  await expect(kick.locator("td").nth(crest)).toHaveText("10.0");
  await expect(kick.locator("td").nth(crest)).toHaveAttribute("title", "-12.0 LUFS, peak -1.0 dBFS, RMS -11.0 dBFS, crest 10.0 dB");

  // Sorted by crest: the densest first, the loops (4 to 6 dB).
  await header(page, "crest").click();
  const values = await page
    .locator("#samples tr[data-index]")
    .evaluateAll((rows, index) => rows.map((row) => parseFloat(row.children[index].textContent)), crest);
  expect(values).toEqual([...values].sort((a, b) => a - b));
  expect(values[0]).toBe(4);

  await page.locator('#samples tr[data-index="0"] td.name').click();
  await expect(page.locator("#info-list")).toContainText(/RMS -?\d+\.\d dBFS, crest \d+\.\d dB/);
});

test("a row's play button plays or stops its sample, the selection left alone", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await page.locator('#samples tr[data-index="0"] td.name').click();
  const button = page.locator('#samples tr[data-index="5"] td.play button');
  await button.click();
  expect((await calls(page, "play")).at(-1)).toMatchObject({ path: "/lib/Drums/Kick 6.wav", start: 0 });
  await expect(page.locator('#samples tr[data-index="5"]')).toHaveClass(/playing/);
  await expect(page.locator('#samples tr[data-index="0"]')).toHaveClass(/selected/);
  await expect(page.locator('#samples tr[data-index="5"]')).not.toHaveClass(/selected/);
  await button.click();
  expect(await calls(page, "stop")).toHaveLength(1);
  await expect(page.locator('#samples tr[data-index="5"]')).not.toHaveClass(/playing/);
});

test("each row's small waveform, asked in one go, none for a sample not measured", async ({ page }) => {
  const shapes = page.locator("#samples tr[data-index] td.wave svg.mini:not(.played)");
  await expect.poll(() => shapes.count()).toBeGreaterThan(10);
  // Kicks 1 and 2 are not measured in the fake library.
  await expect(page.locator('#samples tr[data-index="0"] td.wave svg')).toHaveCount(0);
  await expect(page.locator('#samples tr[data-index="2"] td.wave svg.mini:not(.played) path')).toHaveAttribute("d", /^M/);
  const asked = await calls(page, "mini_waveforms");
  expect(asked.length).toBeLessThanOrEqual(2);
  expect(asked[0].bars).toBe(46);
  expect(asked[0].paths.length).toBeGreaterThan(10);
});

test("rows compact or comfortable, remembered", async ({ page }) => {
  const height = () => page.locator('#samples tr[data-index="0"]').evaluate((tr) => tr.getBoundingClientRect().height);
  expect(await height()).toBe(30);
  await page.locator("#show-settings").click();
  await page.locator("#density").selectOption("comfortable");
  await page.keyboard.press("Escape");
  expect(await height()).toBe(40);
  // The list still reaches every row at its new height.
  await page.locator("#list").evaluate((box) => {
    box.scrollTop = box.scrollHeight;
  });
  await expect(page.locator('#samples tr[data-index="49"]')).toBeInViewport();
  await reload(page);
  await expect(page.locator("#status")).toHaveText("50 sample(s)");
  expect(await height()).toBe(40);
});

test("the Collections cell names each one in the tree's order, their paths in its tooltip", async ({ page }) => {
  await page.evaluate(() => {
    for (const name of ["dry", "drums/kicks", "punchy"]) window.__library.collect("/lib/Drums/Kick 1.wav", name);
    window.__emit("library-changed", null);
  });
  const cell = page.locator('#samples tr[data-index="0"] td.collections');
  await expect(cell).toHaveText("kicks, dry, punchy");
  await expect(cell).toHaveAttribute("title", "drums › kicks\ndry\npunchy");
});

test("Rate, Bits, Size and Added, shown from the header's menu; the last added first", async ({ page }) => {
  await openColumnMenu(page);
  for (const label of ["Rate", "Bits", "Size", "Added"]) {
    await expect(entry(page, label).locator(".tick")).toHaveText("");
  }
  await entry(page, "Show all columns").click();
  await page.keyboard.press("Escape");
  const cellOf = (index, key) =>
    page.evaluate(
      ([index, key]) => {
        const at = [...document.querySelectorAll("#list-head th")].filter((th) => !th.hidden).findIndex((th) => th.dataset.sort === key);
        const td = document.querySelector(`#samples tr[data-index="${index}"]`).children[at];
        return [td.textContent, td.title];
      },
      [index, key],
    );
  expect(await cellOf(0, "rate")).toEqual(["44.1 kHz", ""]);
  expect(await cellOf(0, "bits")).toEqual(["24", ""]);
  expect(await cellOf(0, "size")).toEqual(["98 KB", "100000 bytes"]);
  const [day, when] = await cellOf(0, "added");
  expect(day).toMatch(/^2025-11-(19|20)$/);
  expect(when).toMatch(/^Added /);

  // Sorted downwards: the last added first, the sample without a date last.
  await header(page, "added").click();
  await header(page, "added").click();
  await expect(name(page, 0)).toHaveText("Kick 1.wav");
  expect((await cellOf(1, "added"))[0] < day).toBe(true);
  await page.locator("#list").evaluate((box) => {
    box.scrollTop = box.scrollHeight;
  });
  await expect(row(page, 49)).toBeInViewport();
  expect(await cellOf(49, "added")).toEqual(["", ""]);
  await header(page, "size").click();
  await page.locator("#list").evaluate((box) => {
    box.scrollTop = 0;
  });
  // The rows are drawn again at the next frame.
  await expect(row(page, 0)).toBeInViewport();
  expect((await cellOf(0, "size"))[0]).toBe("98 KB");
});
