// The time written above the waveform: a tick and its seconds at steps that
// leave the labels room.
const { test, expect, openFakeLibrary, name } = require("./helpers");

openFakeLibrary();

// In the fake library: a kick of half a second, and a loop of two seconds.
const KICK = 0;
const BASS = 24;

const labels = (page) => page.locator("#wave-ruler span").allTextContents();

async function selectSilently(page, index) {
  await page.locator("#autoplay").uncheck();
  // Back to the top: only the rows on screen are in the list.
  await page.locator("#list").evaluate((box) => {
    box.scrollTop = 0;
  });
  await name(page, index).click();
}

// Each label stands where its time is along the waveform.
async function placed(page, duration) {
  return page.evaluate((duration) => {
    const ruler = document.getElementById("wave-ruler").getBoundingClientRect();
    return [...document.querySelectorAll("#wave-ruler span")].every((label) => {
      const at = ((label.getBoundingClientRect().left - ruler.left) / ruler.width) * duration;
      return Math.abs(at - Number(label.textContent)) < duration / 200;
    });
  }, duration);
}

test("nothing selected, no time is written", async ({ page }) => {
  expect(await labels(page)).toEqual([]);
});

test("the seconds of the selected sample, each at its place", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 800 });
  await selectSilently(page, BASS);
  const bass = await labels(page);
  expect(bass[0]).toBe("0.0");
  expect(bass.at(-1)).toBe("1.8");
  expect(await placed(page, 2)).toBe(true);

  // A shorter sample: finer steps, on the same ruler.
  await selectSilently(page, KICK);
  const kick = await labels(page);
  expect(kick[0]).toBe("0.00");
  expect(Number(kick.at(-1))).toBeLessThan(0.5);
  expect(kick.length).toBeGreaterThan(3);
  expect(await placed(page, 0.5)).toBe(true);
});

test("a narrower window writes fewer times, never one over the other", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 800 });
  await selectSilently(page, BASS);
  const wide = (await labels(page)).length;
  await page.setViewportSize({ width: 900, height: 800 });
  await expect.poll(async () => (await labels(page)).length).toBeLessThan(wide);
  const apart = await page.evaluate(() => {
    const lefts = [...document.querySelectorAll("#wave-ruler span")].map((label) => label.getBoundingClientRect());
    return lefts.slice(1).every((box, index) => box.left >= lefts[index].right);
  });
  expect(apart).toBe(true);
});

test("minutes and seconds for a long sample, nothing for an unknown length", async ({ page }) => {
  await page.evaluate(() => {
    window.__library.set("/lib/Drums/Kick 1.wav", { duration_secs: 200 });
    window.__emit("library-changed", null);
  });
  await selectSilently(page, KICK);
  await expect.poll(() => labels(page)).toContain("1:00");
  expect((await labels(page))[0]).toBe("0");

  await page.evaluate(() => {
    window.__library.set("/lib/Drums/Kick 1.wav", { duration_secs: null });
    window.__emit("library-changed", null);
  });
  await expect.poll(() => labels(page)).toEqual([]);
});

test("a file declaring an absurd length gets a few labels, not thousands", async ({ page }) => {
  await selectSilently(page, KICK);
  for (const duration_secs of [1e9, 1e300]) {
    await page.evaluate((duration_secs) => {
      window.__library.set("/lib/Drums/Kick 1.wav", { duration_secs });
      window.__emit("library-changed", null);
    }, duration_secs);
    await expect.poll(async () => (await labels(page))[1] ?? "").toMatch(/ h$/);
    const count = (await labels(page)).length;
    expect(count).toBeGreaterThan(1);
    expect(count).toBeLessThan(40);
  }
});
