// Accessibility, the project's constraint (WCAG 2.2 level AA, the whole
// interface with the keyboard, ARIA where needed): what can be checked
// without a screen reader. Every control says what it is, the keyboard
// reaches the controls and shows where it is, windows keep the focus and
// give it back, pointer targets are large enough, text stands out from its
// background on both themes, and what a pointer does is done with the keys.
const { test, expect, openFakeLibrary, name } = require("./helpers");

openFakeLibrary();

// What a pointer or the keyboard acts on.
const CONTROLS =
  'button, a[href], input, select, textarea, [role="tab"], [role="treeitem"], [role="option"], [role="menuitem"], [role="radio"], [role="switch"]';

// Every control shown has a name a screen reader can say (WCAG 4.1.2), as
// the browser works it out. Soft: every nameless one is told, not the first.
async function expectNamed(page, where) {
  const controls = await page.locator(CONTROLS).filter({ visible: true }).all();
  expect(controls.length, `${where}: controls found`).toBeGreaterThan(0);
  for (const control of controls) {
    const html = await control.evaluate((element) => element.outerHTML.slice(0, 120));
    await expect.soft(control, `${where}: no name for ${html}`).toHaveAccessibleName(/\S/, { timeout: 500 });
  }
}

// A new version found, as at launch: the header's button, and its window.
async function foundUpdate(page) {
  await page.evaluate(() => {
    window.__update = { version: "1.1.0", body: "### Added\n\n- Something new, in `samplz`." };
    return lookForUpdate({ asked: false });
  });
  await expect(page.locator("#update")).toBeVisible();
}

test("the page says its language and its title, and has its landmarks", async ({ page }) => {
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page).toHaveTitle(/\S/);
  await expect(page.getByRole("main")).toHaveCount(1);
  await expect(page.getByRole("banner")).toHaveCount(1);
  // What changes without the focus going there is announced.
  await expect(page.locator("#error-box")).toHaveAttribute("role", "alert");
  await expect(page.locator("#toast")).toHaveAttribute("role", "status");
});

// A sample being decoded while the background pass runs: the box over
// its waveform; a scan too, beside the pass in the strip above the list.
async function decodingSample(page) {
  await page.evaluate(() => {
    window.__delay = (command) => (command === "waveform" ? 10_000 : 0);
    window.__emit("measure-progress", { done: 120, total: 2507 });
    showScan("/lib/Kits");
  });
  await name(page, 2).click();
  await page.evaluate(() => window.__emit("waveform-progress", { path: samples[selected].path, fraction: 0.42 }));
  await expect(page.locator("#wave-progress")).toBeVisible();
}

test("every control of the page has a name: the list, a sample selected, Similar", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await expectNamed(page, "at launch");
  await name(page, 0).click();
  await expectNamed(page, "a sample selected");
  await page.locator("#folder-tree .twisty").first().click();
  await page.locator("#list").focus();
  await page.keyboard.press("s");
  await expect(page.locator("#similar-trail")).toBeVisible();
  await expectNamed(page, "Similar, the folders unfolded");
});

test("every control of the windows and the menus has a name", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await page.locator("#show-settings").click();
  for (const tab of ["Display", "Colours", "Options", "Audio", "Shortcuts", "About"]) {
    await page.getByRole("tab", { name: tab }).click();
    if (tab === "Audio") await page.getByLabel("Driver").selectOption("ALSA");
    if (tab === "About") await page.getByRole("button", { name: "Debug information" }).click();
    await expectNamed(page.getByRole("dialog"), `Settings, ${tab}`);
  }
  await page.keyboard.press("Escape");

  await page.locator("#show-folders").click();
  await expectNamed(page.getByRole("dialog"), "the Folders window");
  await page.keyboard.press("Escape");

  await foundUpdate(page);
  await page.locator("#update").click();
  await expectNamed(page.getByRole("dialog"), "the update window");
  await page.keyboard.press("Escape");

  await name(page, 0).click({ button: "right" });
  await expect(page.locator("#context-menu")).toBeVisible();
  await expectNamed(page.locator("#context-menu"), "a row's menu");
  await page.keyboard.press("Escape");

  await page.locator("#list-head th").first().click({ button: "right" });
  await expectNamed(page.locator("#context-menu"), "the columns' menu");
  await page.keyboard.press("Escape");

  await page.locator("#type-filter").click();
  await expect(page.locator("#type-picker")).toBeVisible();
  await expectNamed(page.locator("#type-picker"), "the type picker");
  await page.keyboard.press("Escape");

  await name(page, 0).click();
  await page.locator("#list").focus();
  await page.keyboard.press("s");
  await expectNamed(page.getByRole("region", { name: "Compare by" }), "the Compare by bar");
});

test("every window has a name, takes the focus, keeps it, and gives it back to what opened it", async ({ page }) => {
  await foundUpdate(page);
  await name(page, 0).click();
  await page.locator("#list").focus();
  await page.keyboard.press("s");
  for (const opener of ["#show-folders", "#show-settings", "#update"]) {
    await page.locator(opener).focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog, opener).toBeVisible();
    await expect(dialog, opener).toHaveAccessibleName(/\S/);
    const within = () => page.evaluate(() => document.activeElement?.closest("dialog") !== null);
    // Past the window's last control the focus leaves for the browser's
    // own bar, then comes back: never on a control of the page behind.
    const inside = () =>
      page.evaluate(() => document.activeElement === document.body || document.activeElement?.closest("dialog") !== null);
    expect(await within(), `${opener}: the focus goes into the window`).toBe(true);
    // Tab goes round inside it (WCAG 2.4.3), never to the page behind.
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press("Tab");
      expect(await inside(), `${opener}: Tab ${i + 1} stays in the window`).toBe(true);
    }
    // Esc closes it (2.1.2: no trap), the focus back where it was.
    await page.keyboard.press("Escape");
    await expect(dialog, opener).toBeHidden();
    await expect(page.locator(opener), `${opener}: the focus comes back`).toBeFocused();
  }
});

// What has the focus, told shortly, and whether it is shown by an outline.
function focusState() {
  const element = document.activeElement;
  if (!element || element === document.body) return null;
  const shown = (target) => {
    const style = getComputedStyle(target);
    return style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0;
  };
  return {
    what: element.id ? `#${element.id}` : `${element.tagName.toLowerCase()}.${element.className}`,
    id: element.id,
    role: element.getAttribute("role"),
    visible: shown(element),
  };
}

test("Tab goes through the page's controls, each one showing the focus, and comes round", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await name(page, 0).click();
  await page.locator("#search").focus();
  const seen = [];
  for (let i = 0; i < 300; i++) {
    await page.keyboard.press("Tab");
    const state = await page.evaluate(focusState);
    // Out of the page for a moment (the browser's own bar) is no control.
    if (state === null) continue;
    // WCAG 2.4.7: the focus is always shown.
    expect.soft(state.visible, `the focus is shown on ${state.what}`).toBe(true);
    // Back where it started.
    if (state.id === "search") break;
    seen.push(state);
  }
  const reached = seen.map((state) => state.id);
  // Back to where it started: nothing held the focus (2.1.2).
  expect(await page.evaluate(() => document.activeElement.id)).toBe("search");
  for (const id of ["show-folders", "show-settings", "toggle-collections", "collections-resizer", "player-resizer", "add-collection", "toggle-folders", "type-filter", "info-resizer", "collection-input", "inspect-play", "play", "previous", "next", "pitch", "fine", "bpm-knob", "tape", "loop", "autoplay", "volume"]) {
    expect.soft(reached, `Tab reaches #${id}`).toContain(id);
  }
  // The folders are one stop, the arrows moving inside (a tree).
  expect(seen.filter((state) => state.role === "treeitem")).toHaveLength(1);
});

test("a pointer target is 24 px at least, or far enough from the next one", async ({ page }) => {
  await nestedCollections(page);
  await name(page, 0).click();
  await page.locator("#folder-tree .twisty").first().click();
  // WCAG 2.5.8. Smaller, a target passes when a 24 px circle centred on it
  // meets no other target (the criterion's spacing exception). The
  // browser's own controls (checkboxes, sliders, lists) are exempt.
  const small = await page.evaluate(() => {
    const targets = [...document.querySelectorAll('button, a[href], [role="tab"], [role="option"], [role="radio"], .twisty, td.star')]
      .filter((element) => element.getClientRects().length > 0 && !element.disabled)
      .map((element) => ({ element, box: element.getBoundingClientRect() }));
    const failures = [];
    for (const { element, box } of targets) {
      if (box.width >= 24 && box.height >= 24) continue;
      const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
      const near = targets.find((other) => {
        if (other.element === element || other.element.contains(element) || element.contains(other.element)) return false;
        const nearestX = Math.max(other.box.left, Math.min(x, other.box.right));
        const nearestY = Math.max(other.box.top, Math.min(y, other.box.bottom));
        return Math.hypot(nearestX - x, nearestY - y) < 12;
      });
      if (near) {
        const told = (each) => each.id || `${each.tagName.toLowerCase()}.${each.className} "${each.textContent.trim().slice(0, 12)}"`;
        failures.push(`${told(element)} ${Math.round(box.width)}×${Math.round(box.height)}, next to ${told(near.element)}`);
      }
    }
    return [...new Set(failures)];
  });
  expect(small).toEqual([]);
});

// The text shown whose contrast with its background is below WCAG 1.4.3:
// 4.5:1, or 3:1 for large text. Colours are read as the browser paints them
// (a canvas pixel: `oklch`, `color-mix` and `light-dark` resolved), layers
// with some transparency laid over what is behind. Left out: what is
// disabled (exempt), hidden from screen readers, or over a background image.
function lowContrasts() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const rgba = (color) => {
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = "#000";
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = ([r, g, b, a], [br, bg, bb]) => [r * a + br * (1 - a), g * a + bg * (1 - a), b * a + bb * (1 - a)];
  const luminance = (colour) => {
    const [r, g, b] = colour.map((value) => {
      const channel = value / 255;
      return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  // What is painted behind an element: its ancestors' backgrounds, the
  // nearest first, down to an opaque one; `null` over an image.
  const backgroundOf = (element) => {
    const layers = [];
    for (let each = element; each; each = each.parentElement) {
      const style = getComputedStyle(each);
      if (style.backgroundImage !== "none") return null;
      const colour = rgba(style.backgroundColor);
      if (colour[3] > 0) layers.push(colour);
      if (colour[3] === 1) break;
    }
    return layers.reduceRight((behind, layer) => over(layer, behind), [255, 255, 255]);
  };
  const failures = new Map();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const element = node.parentElement;
    if (node.textContent.trim() === "" || element.getClientRects().length === 0) continue;
    if (element.closest('[aria-hidden="true"], :disabled, [aria-disabled="true"], script, style, option')) continue;
    const style = getComputedStyle(element);
    // Not shown: a glyph kept for screen readers only, drawn in CSS.
    if (style.visibility === "hidden" || Number(style.opacity) === 0 || parseFloat(style.fontSize) === 0) continue;
    const background = backgroundOf(element);
    if (background === null) continue;
    let alpha = 1;
    for (let each = element; each; each = each.parentElement) alpha *= Number(getComputedStyle(each).opacity);
    const [r, g, b, a] = rgba(style.color);
    const text = over([r, g, b, a * alpha], background);
    const [light, dark] = [luminance(text), luminance(background)].sort((x, y) => y - x);
    const ratio = (light + 0.05) / (dark + 0.05);
    const size = parseFloat(style.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
    if (ratio >= (large ? 3 : 4.5)) continue;
    const where = element.id ? `#${element.id}` : `${element.tagName.toLowerCase()}.${element.className}`;
    if (!failures.has(where)) failures.set(where, `${where} "${node.textContent.trim().slice(0, 20)}": ${ratio.toFixed(2)}`);
  }
  return [...failures.values()];
}

// Kick 1 in dry, punchy and kicks, inside drums: a tree of collections,
// and chips in the inspector.
async function nestedCollections(page) {
  await page.evaluate(() => {
    for (const collection of ["dry", "punchy", "drums/kicks"]) window.__library.collect("/lib/Drums/Kick 1.wav", collection);
    window.__emit("library-changed", null);
  });
  await expect(page.locator("#collection-list li[data-id]")).toHaveCount(4);
}

for (const theme of ["dark", "light"]) {
  test(`text stands out from its background, ${theme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.locator("#autoplay").uncheck();
    await nestedCollections(page);
    await name(page, 0).click();
    await page.locator("#folder-tree .twisty").first().click();
    await expect(page.locator("#collection-bar .held-chip")).toHaveCount(3);
    expect.soft(await page.evaluate(lowContrasts), "the page").toEqual([]);
    // A collection searched, marked in the left column.
    await page.locator("#search").fill("#dry");
    await expect(page.locator("#collection-list li.searched")).toHaveCount(1);
    expect.soft(await page.evaluate(lowContrasts), "a collection searched").toEqual([]);
    // A search the type and the collections are not in: greyed, at 0.
    await page.locator("#search").fill("snare");
    await expect(page.locator("#collection-list li.none")).toHaveCount(4);
    await expect(page.locator("#type-list li.none")).toHaveCount(1);
    expect.soft(await page.evaluate(lowContrasts), "counts at 0").toEqual([]);
    // The type picker counting the list's types, some at 0.
    await page.locator("#type-filter").click();
    await expect(page.locator("#type-families .count")).not.toHaveCount(0);
    expect.soft(await page.evaluate(lowContrasts), "the type picker, counted").toEqual([]);
    await page.keyboard.press("Escape");
    await page.locator("#show-settings").click();
    expect.soft(await page.evaluate(lowContrasts), "Settings").toEqual([]);
    await page.keyboard.press("Escape");
    await foundUpdate(page);
    expect.soft(await page.evaluate(lowContrasts), "the header, a new version found").toEqual([]);
    await page.locator("#update").click();
    expect.soft(await page.evaluate(lowContrasts), "the update window").toEqual([]);
    await page.keyboard.press("Escape");
    await decodingSample(page);
    expect.soft(await page.evaluate(lowContrasts), "a sample being decoded").toEqual([]);
  });
}

// axe-core's own audit, the WCAG A and AA rules of 2.0, 2.1 and 2.2: what
// the checks above do not look at (ARIA roles and attributes that go
// together, lists and tables, labels, landmarks…). Each violation is told
// with its rule and the elements at fault. In legacy mode, axe runs in the
// page alone: otherwise it opens a blank page at each audit to gather the
// iframes' results, the page having none, which more than doubled the audit's
// time.
async function axeViolations(page, where) {
  const { default: AxeBuilder } = require("@axe-core/playwright");
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .setLegacyMode(true)
    .analyze();
  return results.violations.map(
    (violation) =>
      `${where}: ${violation.id} (${violation.help}): ${violation.nodes
        .slice(0, 3)
        .map((node) => node.target.join(" "))
        .join(", ")}${violation.nodes.length > 3 ? `, and ${violation.nodes.length - 3} more` : ""}`,
  );
}

for (const theme of ["dark", "light"]) {
  test(`axe finds nothing against WCAG A and AA, ${theme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.locator("#autoplay").uncheck();
    await nestedCollections(page);
    const found = [];
    found.push(...(await axeViolations(page, "at launch")));

    await name(page, 0).click();
    await page.locator("#folder-tree .twisty").first().click();
    await page.locator("#search").fill("#");
    await expect(page.locator("#search-collections")).toBeVisible();
    found.push(...(await axeViolations(page, "a sample selected, the folders unfolded, the collections listed")));
    await page.locator("#search").fill("");
    await expect(page.locator("#status")).toHaveText("50 sample(s)");

    await name(page, 0).click();
    await page.locator("#list").focus();
    await page.keyboard.press("s");
    await expect(page.locator("#similar-trail")).toBeVisible();
    found.push(...(await axeViolations(page, "Similar, with its Compare by bar")));

    await page.locator("#show-settings").click();
    for (const tab of ["Display", "Colours", "Options", "Audio", "Shortcuts", "About"]) {
      await page.getByRole("tab", { name: tab }).click();
      if (tab === "Audio") await page.getByLabel("Driver").selectOption("ALSA");
      if (tab === "About") await page.getByRole("button", { name: "Debug information" }).click();
      found.push(...(await axeViolations(page, `Settings, ${tab}`)));
    }
    await page.keyboard.press("Escape");
    await page.locator("#show-folders").click();
    found.push(...(await axeViolations(page, "the Folders window")));
    await page.keyboard.press("Escape");

    await name(page, 1).click({ button: "right" });
    await expect(page.locator("#context-menu")).toBeVisible();
    found.push(...(await axeViolations(page, "a row's menu")));
    await page.keyboard.press("Escape");
    const kicks = page.locator("#collection-list li", { hasText: "kicks" });
    await kicks.click({ button: "right" });
    await expect(page.locator("#context-menu")).toBeVisible();
    found.push(...(await axeViolations(page, "a collection's menu")));
    await page.locator("#context-menu").getByRole("button", { name: "Move to…" }).click();
    await expect(page.locator("#context-menu .nested")).not.toHaveCount(0);
    found.push(...(await axeViolations(page, "a collection's Move to… menu")));
    await page.keyboard.press("Escape");
    await page.locator('#collection-list li[aria-expanded="true"] .fold').first().click();
    found.push(...(await axeViolations(page, "a collection folded")));
    await page.locator("#type-filter").click();
    await expect(page.locator("#type-picker")).toBeVisible();
    found.push(...(await axeViolations(page, "the type picker")));
    await page.keyboard.press("Escape");
    await foundUpdate(page);
    await page.locator("#update").click();
    found.push(...(await axeViolations(page, "a new version found, its window")));
    await page.keyboard.press("Escape");
    await decodingSample(page);
    found.push(...(await axeViolations(page, "a sample being decoded")));

    expect([...new Set(found)]).toEqual([]);
  });
}

// What a pointer does is done with the keys too (WCAG 2.1.1).
test.describe("with the keys, what a pointer does", () => {
  test("the list is sorted from a header, which says its order", async ({ page }) => {
    const header = page.locator('th[data-sort="name"]');
    await header.focus();
    await expect(header).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(header).toHaveClass(/sorted-ascending/);
    await expect(header).toHaveAttribute("aria-sort", "ascending");
    await page.keyboard.press(" ");
    await expect(header).toHaveAttribute("aria-sort", "descending");
    await expect(page.locator('th[data-sort="length"]')).not.toHaveAttribute("aria-sort");
  });

  test("a column is made wider and narrower from its header", async ({ page }) => {
    const header = page.locator('th[data-sort="bpm"]');
    const width = async () => (await header.boundingBox()).width;
    const before = await width();
    await header.focus();
    await page.keyboard.press("Shift+ArrowRight");
    expect(await width()).toBe(before + 16);
    await page.keyboard.press("Shift+ArrowLeft");
    expect(await width()).toBe(before);
  });

  test("a row's menu opens with Shift+F10, is gone through with the arrows, and gives the focus back", async ({ page }) => {
    await page.locator("#autoplay").uncheck();
    await page.locator("#list").focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Shift+F10");
    const menu = page.locator("#context-menu");
    await expect(menu).toBeVisible();
    // The focus is in the menu, on its first entry; ↓ goes to the next.
    const first = menu.locator("button:enabled").first();
    await expect(first).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(menu.locator("button:enabled").nth(1)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(first).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(page.locator("#list")).toBeFocused();
    // The header's menu, from a header.
    await page.locator('th[data-sort="name"]').focus();
    await page.keyboard.press("Shift+F10");
    await expect(menu.locator("button", { hasText: "Show all columns" })).toBeVisible();
  });

  test("a tempo and a key are edited with F2 and Shift+F2", async ({ page }) => {
    await page.locator("#autoplay").uncheck();
    await page.locator("#list").focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("F2");
    await expect(page.locator("#samples td.bpm input")).toBeFocused();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Shift+F2");
    await expect(page.locator("#samples td.key input")).toBeFocused();
  });

  test("a view of the left column and a collection are opened with Tab and Enter", async ({ page }) => {
    await page.evaluate(() => {
      window.__library.collect("/lib/Drums/Kick 1.wav", "drums/kicks");
      window.__library.collect("/lib/Drums/Kick 2.wav", "drums");
      window.__emit("library-changed", null);
    });
    const unsorted = page.locator("#library-list").getByRole("button", { name: /Unsorted/ });
    await unsorted.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#status")).toHaveText("48 sample(s)");
    // The open view is told, not only lit.
    await expect(unsorted).toHaveAttribute("aria-pressed", "true");
    const drums = page.locator('#collection-list li[data-id="1"]');
    await drums.focus();
    await page.keyboard.press(" ");
    await expect(page.locator("#status")).toHaveText("2 sample(s)");
    await expect(drums).toHaveAttribute("aria-pressed", "true");
    // Folded with ←, as a tree's item, which says it.
    await expect(drums).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator("#collection-list li[data-id]")).toHaveCount(1);
    await expect(drums).toHaveAttribute("aria-expanded", "false");
    await expect(drums).toBeFocused();
  });
});

test("what the page tells without the focus going there: the status line, the selection", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  // WCAG 4.1.3: the count of a search is announced.
  await expect(page.locator("#status")).toHaveAttribute("role", "status");
  await name(page, 0).click();
  await name(page, 2).click({ modifiers: ["Shift"] });
  const told = (index) => page.locator(`#samples tr[data-index="${index}"] td.play .for-readers`);
  await expect(told(0)).toHaveText("Selected.");
  await expect(told(2)).toHaveText("Current, selected.");
  await expect(told(3)).toHaveText("");
});

test("the single-key shortcuts are switched off in Settings", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await name(page, 0).click();
  await page.locator("#show-settings").click();
  await page.getByRole("tab", { name: "Options" }).click();
  await page.getByRole("checkbox", { name: /Single-key shortcuts/ }).uncheck();
  await page.keyboard.press("Escape");
  await page.locator("#list").focus();
  for (const key of ["s", "l", "f", "/"]) await page.keyboard.press(key);
  await expect(page.locator("#similar-trail")).toBeHidden();
  await expect(page.locator("#loop")).not.toBeChecked();
  await expect(page.locator("#search")).not.toBeFocused();
  // The others still work.
  await page.keyboard.press("ArrowDown");
  await expect(page.locator('#samples tr[data-index="1"]')).toHaveClass(/focus/);
});

for (const theme of ["dark", "light"]) {
  test(`text boxes stand out from what is around them, ${theme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await name(page, 0).click();
    // WCAG 1.4.11: the outline that tells a control from its surroundings.
    const ratios = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      const rgb = (color) => {
        context.fillStyle = "#fff";
        context.fillRect(0, 0, 1, 1);
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
      };
      const luminance = (colour) => {
        const [r, g, b] = colour.map((value) => {
          const channel = value / 255;
          return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const opaque = (element) => {
        for (let each = element; each; each = each.parentElement) {
          const colour = getComputedStyle(each).backgroundColor;
          if (!/, 0\)$|transparent/.test(colour)) return rgb(colour);
        }
        return [255, 255, 255];
      };
      return ["#search", "#collection-input"].map((selector) => {
        const element = document.querySelector(selector);
        const [light, dark] = [luminance(rgb(getComputedStyle(element).borderTopColor)), luminance(opaque(element.parentElement))].sort((x, y) => y - x);
        return [selector, (light + 0.05) / (dark + 0.05)];
      });
    });
    for (const [selector, ratio] of ratios) expect(ratio, selector).toBeGreaterThanOrEqual(3);
  });
}

test("the waveform says in words what it shows", async ({ page }) => {
  await page.evaluate(() => {
    window.__attacksFor = (path) => (path.includes("Bass 1 ") ? [0.5, 1, 1.5] : []);
  });
  const wave = page.locator("#wave");
  await expect(wave).toHaveRole("img");
  await expect(wave).toHaveAccessibleName("Waveform, no sample selected");
  await page.locator("#autoplay").uncheck();
  await name(page, 24).click();
  await expect(wave).toHaveAccessibleName(/^Waveform of .*Bass 1 .*, 2\.00 seconds, 4 regions$/);
  await page.locator("#list").focus();
  await page.keyboard.press("ArrowRight");
  await expect(wave).toHaveAccessibleName(/4 regions, region 1 chosen$/);
});

test("the columns' buttons say whether they are folded", async ({ page }) => {
  for (const column of ["Left column", "Inspector"]) {
    const toggle = page.getByRole("button", { name: column, exact: true });
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
  }
});

test("the background pass is announced when it begins and ends", async ({ page }) => {
  const news = page.locator("#measure-news");
  const tell = (done) => page.evaluate((done) => window.__emit("measure-progress", { done, total: 50 }), done);
  await tell(1);
  await expect(news).toHaveText("Analysing 50 samples");
  await tell(20);
  await expect(news).toHaveText("Analysing 50 samples");
  await tell(50);
  await expect(news).toHaveText("Your samples are analysed");
});

test("F4 chooses the type and Shift+F4 switches the loop, the focus back after", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await name(page, 0).click();
  const play = page.locator("#play");
  await play.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(play).toBeFocused();
  await page.keyboard.press("F4");
  await expect(page.locator("#type-search")).toBeFocused();
  await page.keyboard.type("snare");
  await page.keyboard.press("Enter");
  await expect(page.locator("#type-picker")).toBeHidden();
  await expect(play).toBeFocused();
  const made = (command) => page.evaluate((command) => window.__calls.filter((call) => call.command === command), command);
  await expect.poll(async () => (await made("set_sound_type")).length).toBe(1);
  await page.keyboard.press("Shift+F4");
  await expect.poll(async () => (await made("set_loop")).length).toBe(1);
});

test("a tempo refused is told invalid until it is typed again", async ({ page }) => {
  await page.locator("#autoplay").uncheck();
  await name(page, 0).click();
  await page.locator("#list").focus();
  await page.keyboard.press("F2");
  const box = page.locator("td.bpm input");
  await box.fill("999");
  await page.keyboard.press("Enter");
  await expect(box).toHaveAttribute("aria-invalid", "true");
  await page.keyboard.type("1");
  await expect(box).not.toHaveAttribute("aria-invalid");
  await box.press("Escape");
  await page.evaluate(() => document.getElementById("error-close").click());
});
