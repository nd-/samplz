// Similar: the samples sounding most like the references, in place of the
// search's results. S makes the current sample the only reference; Shift+S
// adds it (or the samples selected) to the references, the neighbours then
// sounding like all of them. The references are shown before the search
// box, in the order added, each with its ×: one clicked drops those added
// after it, its × or S on its row drops it alone, and dropping the only one
// gives the list back as it was (search text, sort, scroll, current
// sample). The search box, Favorites and the open collection filter the
// neighbours.

const similarTrail = document.getElementById("similar-trail");
// The list before Similar, given back when it closes.
let beforeSimilar = null;
// Of the samples the filters keep, those not compared: not measured yet by
// the background pass, or silent.
let similarUnmeasured = 0;
// The reference R played last, so that R goes through them one by one.
let referencePlayed = -1;

function references() {
  return similarPath.at(-1) ?? [];
}

function isReference(path) {
  return references().includes(path);
}

// S: the sounds like this sample alone, in place of the references; on a
// reference, that one dropped.
async function findSimilar(sample) {
  if (!sample) return;
  if (isReference(sample.path)) {
    await dropReference(sample.path);
    return;
  }
  await showPath([[sample.path]]);
}

// Shift+S: the sounds like the references and these samples too, each
// added as a step of its own, so that × drops them one by one; outside
// Similar, like all of these samples.
async function addToSimilar(chosen) {
  const added = chosen.map((sample) => sample.path).filter((path) => !isReference(path));
  if (added.length === 0) return;
  const path = [...similarPath];
  for (const reference of added) path.push([...(path.at(-1) ?? []), reference]);
  await showPath(path);
}

async function showPath(path) {
  const opening = !similarOn();
  if (opening) {
    beforeSimilar = { query: searchBox.value, sortKey, sortAscending, scroll: listBox.scrollTop };
    // The neighbours of the whole library: the words that found the
    // references would keep only their own kind.
    searchBox.value = "";
  }
  const previous = similarPath;
  similarPath = path;
  if (await showSimilar()) return;
  // Refused (a silent sample): nothing changes.
  similarPath = previous;
  if (opening) {
    searchBox.value = beforeSimilar.query;
    beforeSimilar = null;
  }
  renderSimilarTrail();
}

// The sounds like the last step's references, sorted nearest first, the
// reference added last current. Returns false when they could not be found.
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
  referencePlayed = -1;
  setSort("distance", false);
  showResults(found);
  renderSimilarTrail();
  select(samples.findIndex((sample) => sample.path === references().at(-1)), "single", false);
  return true;
}

// One reference taken out, the others kept in their order; the only one,
// out of Similar.
async function dropReference(path) {
  const kept = references().filter((reference) => reference !== path);
  if (kept.length === 0) {
    await closeSimilar();
    return;
  }
  similarPath = kept.map((_, index) => kept.slice(0, index + 1));
  await showSimilar();
}

// Back to the references of step `step`, those added after it dropped;
// before the first one, out of Similar.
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

// R: a reference heard again, the current row kept, to compare; with
// several, each in turn.
function playReference() {
  const all = references();
  if (all.length === 0) return;
  referencePlayed = (referencePlayed + 1) % all.length;
  const reference = samples.find((sample) => sample.path === all[referencePlayed]);
  if (reference) play(0, reference);
}

const nameOf = (path) => splitPath(path).name;

function namesOf(paths) {
  return paths.length <= 2 ? paths.map(nameOf).join(" + ") : `${paths.length} samples`;
}

// Each reference a button, in the order added, joined by "+".
function renderSimilarTrail() {
  similarTrail.hidden = !similarOn();
  showWeights.hidden = !similarOn();
  const parts = [document.createTextNode("≈")];
  similarPath.forEach((step, index) => {
    if (index > 0) {
      const separator = document.createElement("span");
      separator.className = "separator";
      separator.textContent = "+";
      parts.push(separator);
    }
    const reference = step.at(-1);
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = nameOf(reference);
    button.title = `The sounds like ${step.map(nameOf).join(" and ")}`;
    if (index === similarPath.length - 1) button.setAttribute("aria-current", "step");
    button.addEventListener("click", () => goBackSimilar(index));
    const drop = document.createElement("button");
    drop.type = "button";
    drop.className = "close";
    drop.textContent = "×";
    drop.title = similarPath.length > 1
      ? `Drop ${nameOf(reference)} from the references (S on its row)`
      : "Back to the list (S on its row)";
    drop.addEventListener("click", () => dropReference(reference));
    const item = document.createElement("span");
    item.className = "reference";
    item.append(button, drop);
    parts.push(item);
  });
  similarTrail.replaceChildren(...parts);
}

// The Match cell: a reference says so; the others show how much they are
// like the references, a bar and a percentage against the farthest one
// listed (which keeps a little), the distance itself in the tooltip.
function distanceCell(sample) {
  if (isReference(sample.path)) return cell("reference", "distance reference");
  const td = cell("", "distance");
  if (sample.distance === undefined) return td;
  const farthest = farthestDistance();
  const match = farthest > 0 ? Math.max(0.05, 1 - sample.distance / (farthest * 1.25)) : 1;
  const percent = Math.round(match * 100);
  td.title = references().length > 1
    ? `Distance ${sample.distance.toFixed(2)} from the reference it sounds least like (0: the same sound)`
    : `Distance ${sample.distance.toFixed(2)} from the reference's timbre (0: the same sound)`;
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

// Worked out once per list rather than for each row drawn: the list holds
// the whole library. Sorting keeps the same list.
let farthestKnown = { list: null, distance: 0 };

function farthestDistance() {
  if (farthestKnown.list !== samples) {
    farthestKnown = { list: samples, distance: Math.max(0, ...samples.map((s) => s.distance ?? 0)) };
  }
  return farthestKnown.distance;
}

function similarStatus() {
  const all = references();
  const unmeasured = similarUnmeasured > 0
    ? ` · ${similarUnmeasured} not measured yet, left out`
    : "";
  return `Sounds like ${namesOf(all)}: ${samples.length - all.length} sample(s), nearest first${unmeasured}`;
}

// The row menu's items, as S and Shift+S.
function similarButtons() {
  const sample = samples[selected];
  if (!sample) return [];
  const buttons = [];
  if (isReference(sample.path)) {
    const label = similarPath.length > 1 ? `Drop ${nameOf(sample.path)} from the references (S)` : "Back to the list (S)";
    buttons.push(menuButton(label, () => findSimilar(sample)));
  } else {
    buttons.push(menuButton(`Find sounds like ${nameOf(sample.path)} (S)`, () => findSimilar(sample)));
  }
  const chosen = selectedSamples().filter((s) => !isReference(s.path));
  if (chosen.length > 0 && (similarOn() || chosen.length > 1)) {
    const label = similarOn()
      ? `Also like ${namesOf(chosen.map((s) => s.path))} (Shift+S)`
      : `Find sounds like these ${chosen.length} samples (Shift+S)`;
    buttons.push(menuButton(label, () => addToSimilar(chosen)));
  }
  return buttons;
}

// Weights: what counts more or less when comparing the sounds, chosen in a
// small window opened from the header while Similar is on. Four sliders,
// from 0 (left out) to 200 %, 100 % the plain share of each family of the
// fingerprint's numbers (see `timbre::Weights`); the list is ranked again
// as they move, and they are remembered.
const showWeights = document.getElementById("show-weights");
const weightsDialog = document.getElementById("weights");
const weightSliders = [...weightsDialog.querySelectorAll("input[data-weight]")];
const plainWeights = { timbre: 1, brightness: 1, attack: 1, length: 1 };
let similarWeights = { ...plainWeights };
for (const [family, weight] of Object.entries(storedJson("similarWeights", {}))) {
  if (family in plainWeights && weight >= 0 && weight <= 2) similarWeights[family] = weight;
}

function weightsArePlain() {
  return Object.values(similarWeights).every((weight) => weight === 1);
}

// What `similar` is sent: nothing while every weight is plain.
function weightsToSend() {
  return weightsArePlain() ? {} : { weights: similarWeights };
}

function renderWeights() {
  for (const slider of weightSliders) {
    const percent = Math.round(similarWeights[slider.dataset.weight] * 100);
    slider.value = percent;
    slider.setAttribute("aria-valuetext", `${percent} %`);
    const output = slider.parentElement.querySelector("output");
    output.textContent = `${percent} %`;
    output.classList.toggle("shifted", percent !== 100);
  }
  const plain = weightsArePlain();
  showWeights.classList.toggle("changed", !plain);
  showWeights.title = plain
    ? "Choose what makes two sounds alike: their timbre, brightness, attack or length"
    : `Sounds compared by: ${Object.entries(similarWeights)
        .map(([family, weight]) => `${family} ${Math.round(weight * 100)} %`)
        .join(", ")}`;
  document.getElementById("weights-reset").disabled = plain;
}

// The list ranked again once the sliders pause, the current sample kept.
let weightsTimer;
function weightsChanged() {
  store("similarWeights", JSON.stringify(similarWeights));
  renderWeights();
  clearTimeout(weightsTimer);
  weightsTimer = setTimeout(() => {
    if (similarOn()) refresh({ stopIfGone: false });
  }, 150);
}

for (const slider of weightSliders) {
  slider.addEventListener("input", () => {
    similarWeights[slider.dataset.weight] = Number(slider.value) / 100;
    weightsChanged();
  });
  slider.addEventListener("dblclick", () => {
    similarWeights[slider.dataset.weight] = 1;
    weightsChanged();
  });
}
document.getElementById("weights-reset").addEventListener("click", () => {
  similarWeights = { ...plainWeights };
  weightsChanged();
});
showWeights.addEventListener("click", () => openDialog(weightsDialog));
closeOnPressOutside(weightsDialog);
renderWeights();
