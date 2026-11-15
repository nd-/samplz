// Similar (the S key): the samples sounding most like the current one, in
// place of the search's results. The references followed make a path, shown
// before the search box: a step clicked goes back to it, × or S on the
// reference takes the last step out, and taking out the only one gives the
// list back as it was (search text, sort, scroll, current sample). The
// search box, Favorites and the open collection filter the neighbours.

const similarTrail = document.getElementById("similar-trail");
// The list before Similar, given back when it closes.
let beforeSimilar = null;
// Of the samples the filters keep, those not compared: not measured yet by
// the background pass, or silent.
let similarUnmeasured = 0;

async function findSimilar(sample) {
  if (!sample) return;
  if (sample.path === similarPath.at(-1)) {
    await goBackSimilar(similarPath.length - 2);
    return;
  }
  const opening = !similarOn();
  if (opening) {
    beforeSimilar = { query: searchBox.value, sortKey, sortAscending, scroll: listBox.scrollTop };
    // The neighbours of the whole library: the words that found the
    // reference would keep only its own kind.
    searchBox.value = "";
  }
  similarPath.push(sample.path);
  if (await showSimilar()) return;
  // Refused (a silent sample): nothing changes.
  similarPath.pop();
  if (opening) {
    searchBox.value = beforeSimilar.query;
    beforeSimilar = null;
  }
  renderSimilarTrail();
}

// The sounds like the last reference of the path, sorted nearest first, the
// reference current. Returns false when they could not be found.
async function showSimilar() {
  let found;
  try {
    found = await fetchSamples();
  } catch (error) {
    showError(error);
    return false;
  }
  // A newer request took over: its answer will draw the list.
  if (found === null) return true;
  setSort("distance", false);
  showResults(found);
  renderSimilarTrail();
  select(samples.findIndex((sample) => sample.path === similarPath.at(-1)), "single", false);
  return true;
}

// Back to the step `step` of the path; before the first one, out of Similar.
async function goBackSimilar(step) {
  if (step < 0) {
    await closeSimilar();
    return;
  }
  similarPath = similarPath.slice(0, step + 1);
  await showSimilar();
}

async function closeSimilar() {
  const current = samples[selected]?.path;
  const before = beforeSimilar;
  similarPath = [];
  beforeSimilar = null;
  similarUnmeasured = 0;
  searchBox.value = before.query;
  setSort(before.sortKey, before.sortAscending);
  renderSimilarTrail();
  await search();
  listBox.scrollTop = before.scroll;
  drawRowsIfNeeded();
  const index = samples.findIndex((sample) => sample.path === current);
  if (index >= 0) select(index, "single", false);
}

// R: the reference heard again, the current row kept, to compare.
function playReference() {
  const reference = samples.find((sample) => sample.path === similarPath.at(-1));
  if (reference) play(0, reference);
}

function renderSimilarTrail() {
  similarTrail.hidden = !similarOn();
  const parts = [document.createTextNode("≈")];
  similarPath.forEach((path, step) => {
    if (step > 0) {
      const separator = document.createElement("span");
      separator.className = "separator";
      separator.textContent = "›";
      parts.push(separator);
    }
    const { name } = splitPath(path);
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = name;
    button.title = `The sounds like ${name}`;
    if (step === similarPath.length - 1) button.setAttribute("aria-current", "step");
    button.addEventListener("click", () => goBackSimilar(step));
    parts.push(button);
  });
  const close = document.createElement("button");
  close.type = "button";
  close.className = "close";
  close.textContent = "×";
  const previous = similarPath.at(-2);
  close.title = previous
    ? `Back to the sounds like ${splitPath(previous).name} (S on the reference)`
    : "Back to the list (S on the reference)";
  close.addEventListener("click", () => goBackSimilar(similarPath.length - 2));
  parts.push(close);
  similarTrail.replaceChildren(...parts);
}

// The Match cell: the reference says so; the others show how much they are
// like it, a bar and a percentage against the farthest one listed (which
// keeps a little), the distance itself in the tooltip.
function distanceCell(sample) {
  if (sample.path === similarPath.at(-1)) return cell("reference", "distance reference");
  const td = cell("", "distance");
  if (sample.distance === undefined) return td;
  const farthest = Math.max(...samples.map((s) => s.distance ?? 0));
  const match = farthest > 0 ? Math.max(0.05, 1 - sample.distance / (farthest * 1.25)) : 1;
  const percent = Math.round(match * 100);
  td.title = `Distance ${sample.distance.toFixed(2)} from the reference's timbre (0: the same sound)`;
  const bar = document.createElement("span");
  bar.className = "bar";
  const fill = document.createElement("i");
  fill.style.width = `${percent}%`;
  bar.append(fill);
  const text = document.createElement("span");
  text.className = "percent";
  text.textContent = `${percent} %`;
  const box = document.createElement("span");
  box.className = "match";
  box.append(bar, text);
  td.append(box);
  return td;
}

function similarStatus() {
  const reference = splitPath(similarPath.at(-1)).name;
  const unmeasured = similarUnmeasured > 0
    ? ` · ${similarUnmeasured} not measured yet, left out`
    : "";
  return `Sounds like ${reference}: ${samples.length - 1} nearest${unmeasured}`;
}

// The row menu's item: for the current sample, as S.
function similarButton() {
  const sample = samples[selected];
  if (sample?.path === similarPath.at(-1)) {
    const label = similarPath.length > 1 ? "Back to the previous sounds (S)" : "Back to the list (S)";
    return menuButton(label, () => findSimilar(sample));
  }
  const button = menuButton(
    `Find sounds like ${sample ? splitPath(sample.path).name : "it"} (S)`,
    () => findSimilar(sample),
  );
  button.disabled = !sample;
  return button;
}
