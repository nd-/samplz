// Accessibility, the project's constraint (WCAG 2.2 level AA, the whole
// interface with the keyboard, ARIA where needed): what can be checked
// without a screen reader. Every control says what it is, the keyboard
// reaches the controls and shows where it is, windows keep the focus and
// give it back, pointer targets are large enough, text stands out from its
// background on both themes. The parts written before the constraint that
// do not meet it yet are listed at the end, as tests to make pass.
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

test("the page says its language and its title, and has its landmarks", async ({ page }) => {
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page).toHaveTitle(/\S/);
  await expect(page.getByRole("main")).toHaveCount(1);
  await expect(page.getByRole("banner")).toHaveCount(1);
  // What changes without the focus going there is announced.
  await expect(page.locator("#error-box")).toHaveAttribute("role", "alert");
  await expect(page.locator("#toast")).toHaveAttribute("role", "status");
});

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
  for (const tab of ["Display", "Colours", "Options", "Shortcuts"]) {
    await page.getByRole("tab", { name: tab }).click();
    await expectNamed(page.getByRole("dialog"), `Settings, ${tab}`);
  }
  await page.keyboard.press("Escape");

  await page.locator("#show-folders").click();
  await expectNamed(page.getByRole("dialog"), "the Folders window");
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
  await page.locator("#show-weights").click();
  await expectNamed(page.getByRole("dialog"), "the Compare by… window");
});

test("every window has a name, takes the focus, keeps it, and gives it back to what opened it", async ({ page }) => {
  await name(page, 0).click();
  await page.locator("#list").focus();
  await page.keyboard.press("s");
  for (const opener of ["#show-folders", "#show-settings", "#show-weights"]) {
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
  for (let i = 0; i < 120; i++) {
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
  for (const id of ["show-folders", "show-settings", "toggle-collections", "add-collection", "toggle-folders", "type-filter", "new-tags", "inspect-play", "play", "previous", "next", "pitch", "fine", "target-bpm", "tape", "loop", "autoplay", "volume"]) {
    expect.soft(reached, `Tab reaches #${id}`).toContain(id);
  }
  // The folders are one stop, the arrows moving inside (a tree).
  expect(seen.filter((state) => state.role === "treeitem")).toHaveLength(1);
});

test("a pointer target is 24 px at least, or far enough from the next one", async ({ page }) => {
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

for (const theme of ["dark", "light"]) {
  test(`text stands out from its background, ${theme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.locator("#autoplay").uncheck();
    await page.evaluate(() => {
      for (const tag of ["dry", "punchy"]) window.__library.tag("/lib/Drums/Kick 1.wav", tag);
      window.__emit("library-changed", null);
    });
    await name(page, 0).click();
    await page.locator("#folder-tree .twisty").first().click();
    await expect(page.locator("#tagbar .tag")).toHaveCount(2);
    expect.soft(await page.evaluate(lowContrasts), "the page").toEqual([]);
    await page.locator("#show-settings").click();
    expect.soft(await page.evaluate(lowContrasts), "Settings").toEqual([]);
  });
}

// axe-core's own audit, the WCAG A and AA rules of 2.0, 2.1 and 2.2: what
// the checks above do not look at (ARIA roles and attributes that go
// together, lists and tables, labels, landmarks…). Each violation is told
// with its rule and the elements at fault.
async function axeViolations(page, where) {
  const { default: AxeBuilder } = require("@axe-core/playwright");
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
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
    await page.evaluate(() => {
      for (const tag of ["dry", "punchy"]) window.__library.tag("/lib/Drums/Kick 1.wav", tag);
      window.__emit("library-changed", null);
    });
    await expect(page.locator("#tag-list li")).toHaveCount(2);
    const found = [];
    found.push(...(await axeViolations(page, "at launch")));

    await name(page, 0).click();
    await page.locator("#folder-tree .twisty").first().click();
    await page.locator("#search").fill("#");
    await expect(page.locator("#search-tags")).toBeVisible();
    found.push(...(await axeViolations(page, "a sample selected, the folders unfolded, the tags listed")));
    await page.locator("#search").fill("");
    await expect(page.locator("#status")).toHaveText("50 sample(s)");

    await name(page, 0).click();
    await page.locator("#list").focus();
    await page.keyboard.press("s");
    await expect(page.locator("#similar-trail")).toBeVisible();
    found.push(...(await axeViolations(page, "Similar")));
    await page.locator("#show-weights").click();
    found.push(...(await axeViolations(page, "the Compare by… window")));
    await page.keyboard.press("Escape");

    await page.locator("#show-settings").click();
    for (const tab of ["Display", "Colours", "Options", "Shortcuts"]) {
      await page.getByRole("tab", { name: tab }).click();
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
    await page.locator("#type-filter").click();
    await expect(page.locator("#type-picker")).toBeVisible();
    found.push(...(await axeViolations(page, "the type picker")));

    expect([...new Set(found)]).toEqual([]);
  });
}

// What a pointer does must be done with the keys too (WCAG 2.1.1). These
// parts were written before the constraint and do not meet it yet: each
// test says what is missing, and is to be made to pass.
// `SAMPLR_A11Y_GAPS=1 npx playwright test accessibility` runs them.
const gap = process.env.SAMPLR_A11Y_GAPS ? test : test.fixme;

test.describe("with the keys, what only a pointer does today", () => {
  gap("the list is sorted from the keyboard", async ({ page }) => {
    const header = page.locator('th[data-sort="name"]');
    await header.focus();
    await expect(header).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(header).toHaveClass(/sorted-ascending/);
    await expect(header).toHaveAttribute("aria-sort", "ascending");
  });

  gap("a row's menu opens from the keyboard", async ({ page }) => {
    await page.locator("#autoplay").uncheck();
    await page.locator("#list").focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Shift+F10");
    await expect(page.locator("#context-menu")).toBeVisible();
  });

  gap("a tempo is edited from the keyboard", async ({ page }) => {
    await page.locator("#autoplay").uncheck();
    await page.locator("#list").focus();
    await page.keyboard.press("ArrowDown");
    // A key of its own, as F2 renames in a file manager.
    await page.keyboard.press("F2");
    await expect(page.locator("#samples td.bpm input")).toBeFocused();
  });

  gap("a column is made wider from the keyboard", async ({ page }) => {
    const handle = page.locator('th[data-sort="name"] .resizer');
    await handle.focus();
    await expect(handle).toBeFocused();
    const before = (await page.locator('th[data-sort="name"]').boundingBox()).width;
    await page.keyboard.press("ArrowRight");
    expect((await page.locator('th[data-sort="name"]').boundingBox()).width).toBeGreaterThan(before);
  });
});
