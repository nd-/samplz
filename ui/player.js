// Playback: the waveform drawn, play and pause, the playhead, loop, volume,
// pitch and tempo.

// A colour variable of the theme as `#rrggbb`. The stylesheet may write it
// `light-dark(…)` (the System theme) or `color-mix(…)`, which a canvas does
// not read: it then drew in black. The browser resolves it on an element.
const colorPixel = document.createElement("canvas");
colorPixel.width = 1;
colorPixel.height = 1;

function cssColor(name) {
  const probe = document.createElement("span");
  probe.style.color = `var(${name})`;
  document.body.append(probe);
  const computed = getComputedStyle(probe).color;
  probe.remove();
  // "rgb(196, 122, 8)", or "color(srgb 0.77 0.48 0.03)" for a mixed colour.
  let channels;
  if (computed.startsWith("rgb") || computed.startsWith("color(srgb")) {
    const scale = computed.startsWith("color(") ? 255 : 1;
    channels = computed.match(/[\d.]+/g).slice(0, 3).map((c) => Math.round(Number(c) * scale));
  } else {
    // Any other notation ("oklch(…)", an accent chosen in Settings): painted
    // on a pixel, and read back.
    const context = colorPixel.getContext("2d", { willReadFrequently: true });
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = computed;
    context.fillRect(0, 0, 1, 1);
    channels = [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
  }
  return `#${channels.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

// The part of the selected sample the waveform shows, in fractions of its
// length: all of it, until the wheel zooms in (see below). Kept with the
// sample it is of: another sample is shown whole.
let waveView = { path: null, from: 0, to: 1 };

function viewRange() {
  return waveView.path !== null && waveView.path === samples[selected]?.path
    ? [waveView.from, waveView.to]
    : [0, 1];
}

// Where a fraction of the sample stands across the waveform, in percent:
// under 0 or over 100 when out of the part shown.
function viewPercent(fraction) {
  const [from, to] = viewRange();
  return ((fraction - from) / (to - from)) * 100;
}

// The steps between two times written on the ruler, in seconds: the first
// one leaving them room.
const rulerSteps = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
const rulerLabelWidth = 64;
const waveRuler = document.getElementById("wave-ruler");

// "0.5", "1.25" under a minute, "1:05" beyond.
function rulerLabel(seconds, step) {
  if (step >= 3600) return `${Math.round(seconds / 3600)} h`;
  if (step >= 1 && seconds >= 60) {
    return `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;
  }
  const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  return seconds.toFixed(decimals);
}

// The time along the waveform: the seconds of the selected sample, at steps
// that leave the labels room, four smaller ticks between two of them.
// Nothing for a sample whose length is unknown.
function drawRuler() {
  const duration = samples[selected]?.duration_secs;
  const width = waveRuler.clientWidth;
  if (!(duration > 0) || !Number.isFinite(duration) || width === 0) {
    waveRuler.replaceChildren();
    waveRuler.style.backgroundImage = "none";
    return;
  }
  // The part shown: zoomed in, finer steps over the same width.
  const [from, to] = viewRange();
  const [start, end] = [from * duration, to * duration];
  // Beyond the steps listed (a file declaring days of sound), whole hours
  // that still leave the labels room: never more labels than the ruler
  // holds, whatever the file says of its length.
  const room = ((end - start) * rulerLabelWidth) / width;
  const step = rulerSteps.find((step) => step >= room) ?? Math.ceil(room / 3600) * 3600;
  const labels = [];
  for (let index = Math.ceil(start / step - 1e-9); index * step < end; index++) {
    const label = document.createElement("span");
    label.style.left = `${viewPercent((index * step) / duration)}%`;
    label.textContent = rulerLabel(index * step, step);
    labels.push(label);
  }
  waveRuler.replaceChildren(...labels);
  const small = step / 5;
  waveRuler.style.backgroundImage = "linear-gradient(to right, var(--border) 1px, transparent 1px)";
  waveRuler.style.backgroundSize = `${(small / (end - start)) * 100}% 4px`;
  // The small ticks start at a whole one, wherever the part shown does.
  waveRuler.style.backgroundPositionX = `${-(((start % small) / (end - start)) * width)}px`;
}

// One vertical bar per pixel column, from the lowest to the highest value of
// the sound over that column, as in every audio editor.
function drawWaveform() {
  drawRuler();
  drawRegions();
  placePlayhead();
  // Gone with the sample it was for (another one selected, or none).
  renderWaveProgress();
  // The canvas is drawn at the screen's real resolution (twice the CSS size
  // on a Retina or HiDPI screen), otherwise the drawing looks blurry.
  const scale = window.devicePixelRatio;
  const width = Math.round(canvas.clientWidth * scale);
  const height = Math.round(canvas.clientHeight * scale);
  drawPeaks(canvas, width, height, cssColor("--wave-rest"));
  drawPeaks(playedCanvas, width, height, cssColor("--wave"));
}

// The waveform in grey, and over it the same in the accent, cut at the
// playhead (`placePlayhead`): the part played.
const playedCanvas = document.getElementById("wave-played");

function drawPeaks(target, width, height, color) {
  target.width = width;
  target.height = height;
  const context = target.getContext("2d");
  context.clearRect(0, 0, width, height);
  if (peaks.length === 0) return;

  context.fillStyle = color;
  const middle = height / 2;
  // The peaks of the part shown.
  const [from, to] = viewRange();
  const [start, shown] = [from * peaks.length, (to - from) * peaks.length];
  for (let x = 0; x < width; x++) {
    // The peaks covered by this column: several when there are more peaks
    // than pixels, a single one, repeated, when there are fewer.
    const first = Math.min(Math.floor(start + (x * shown) / width), peaks.length - 1);
    const last = Math.min(
      Math.max(first + 1, Math.floor(start + ((x + 1) * shown) / width)),
      peaks.length,
    );
    let low = 0;
    let high = 0;
    for (let i = first; i < last; i++) {
      low = Math.min(low, peaks[i][0]);
      high = Math.max(high, peaks[i][1]);
    }
    // On whole pixels: with an odd height the middle falls between two
    // rows, and silence was a blurred line two pixels high.
    const top = Math.floor(middle - high * middle);
    const bottom = Math.ceil(middle - low * middle);
    // At least one pixel high, so that silence shows as a line.
    context.fillRect(x, top, 1, Math.max(1, bottom - top));
  }
}

window.addEventListener("resize", drawWaveform);

// Regions: the sound's attacks (measured by Rust with the waveform) cut it
// into regions, each from an attack to the next one; a sound without a
// clear attack is one region. A click on a region chooses it; pressed and
// dragged along the waveform, the regions next to it too (Shift+click: up
// to the one clicked). Released, the regions chosen play alone, unless
// Autoplay is off: one region once whatever the Loop box says, several
// round from their start with it; ← and → play the one before or after,
// Enter the same again. Several chosen, a click on one of them changes
// nothing, and a click on another region chooses none and stops the sound.
// Dragged out of the waveform, the regions chosen go to another app as a
// file of their own. Space and the play button play the regions chosen
// too; Esc forgets them, and the whole sample plays again.
const waveMarks = document.getElementById("wave-marks");
const waveRegion = document.getElementById("wave-region");
// The attacks known, and the sample they are of: those of another sample
// (the selection moved on) count for nothing.
let attacks = { path: null, seconds: [] };
// The regions chosen last, from `start` to `end` in seconds, and their
// sample; `anchor`: the start of the one pressed first, which Shift+click
// extends from. Kept in seconds, as the regions change with the zoom.
let chosenRegion = { path: null, start: 0, end: 0, anchor: 0 };

// A region narrower than this on screen is joined to the one before: a
// piece of music's thousands of attacks would hide its waveform, and
// zooming in parts them again.
const minRegionWidth = 6;

// The regions of the selected sample, each `[start, end]` in seconds; none
// when its length is unknown. The ends of the regions chosen stay cuts
// whatever the zoom.
function regions() {
  const sample = samples[selected];
  const duration = sample?.duration_secs;
  if (!(duration > 0) || !Number.isFinite(duration)) return [];
  const cuts =
    attacks.path === sample.path ? attacks.seconds.filter((at) => at > 0 && at < duration) : [];
  const kept = chosenRegion.path === sample.path ? [chosenRegion.start, chosenRegion.end] : [];
  const [from, to] = viewRange();
  const width = waveMarks.clientWidth;
  const gap = width > 0 ? ((to - from) * duration * minRegionWidth) / width : 0;
  const edges = [0];
  for (const cut of cuts) {
    const after = Math.min(duration, ...kept.filter((at) => at > cut));
    if (kept.includes(cut) || (cut - edges.at(-1) >= gap && after - cut >= gap)) edges.push(cut);
  }
  edges.push(duration);
  return edges.slice(0, -1).map((start, index) => [start, edges[index + 1]]);
}

// The index of the region of `all` holding `seconds`, the nearest one past
// an end.
function regionIndexAt(all, seconds) {
  const index = all.findIndex(([start, end]) => seconds >= start && seconds < end);
  if (index !== -1) return index;
  return seconds < 0 ? 0 : all.length - 1;
}

// The regions chosen of the selected sample, `[first, last]`, or `null`.
function chosenRange() {
  const path = samples[selected]?.path;
  if (path === undefined || chosenRegion.path !== path) return null;
  const all = regions();
  const first = all.findIndex(([start]) => start === chosenRegion.start);
  const last = all.findIndex(([, end]) => end === chosenRegion.end);
  return first === -1 || last < first ? null : [first, last];
}

// Chooses the regions from the one holding `anchor` to the one holding
// `at`, in seconds, whichever comes first.
function chooseRegions(anchor, at) {
  const all = regions();
  const [from, to] = [regionIndexAt(all, anchor), regionIndexAt(all, at)];
  chosenRegion = {
    path: samples[selected].path,
    start: all[Math.min(from, to)][0],
    end: all[Math.max(from, to)][1],
    anchor: all[from][0],
  };
  drawRegions();
}

function drawRegions() {
  const all = regions();
  const duration = samples[selected]?.duration_secs;
  waveMarks.replaceChildren(
    ...all.slice(1).map(([start]) => {
      const mark = document.createElement("i");
      mark.style.left = `${viewPercent(start / duration)}%`;
      return mark;
    }),
  );
  const chosen = chosenRange();
  nameWaveform(all, chosen);
  // One region is the whole sample: nothing to tell apart.
  waveRegion.hidden = chosen === null || all.length < 2;
  if (!waveRegion.hidden) {
    const [start, end] = [all[chosen[0]][0], all[chosen[1]][1]];
    waveRegion.style.left = `${viewPercent(start / duration)}%`;
    waveRegion.style.width = `${viewPercent(end / duration) - viewPercent(start / duration)}%`;
  }
}

// What the waveform shows, in words, for a screen reader.
function nameWaveform(all, chosen) {
  const sample = samples[selected];
  if (!sample) {
    canvas.setAttribute("aria-label", "Waveform, no sample selected");
    return;
  }
  const parts = [`Waveform of ${splitPath(sample.path).name}`];
  const duration = sample.duration_secs;
  if (duration > 0) parts.push(`${duration.toFixed(2)} seconds`);
  if (all.length > 1) {
    parts.push(`${all.length} regions`);
    if (chosen !== null) {
      const [first, last] = [chosen[0] + 1, chosen[1] + 1];
      parts.push(first === last ? `region ${first} chosen` : `regions ${first} to ${last} chosen`);
    }
  }
  if (duration > 0 && zoomedIn()) {
    const [from, to] = viewRange().map((fraction) => (fraction * duration).toFixed(2));
    parts.push(`shown from ${from} to ${to} seconds`);
  }
  canvas.setAttribute("aria-label", parts.join(", "));
}

// Esc: no region chosen any more, the whole sample is what plays next.
function forgetRegions() {
  chosenRegion = { path: null, start: 0, end: 0, anchor: 0 };
  drawRegions();
}

async function loadAttacks(path) {
  let seconds;
  try {
    seconds = await invoke("attacks", { path });
  } catch {
    // Without them the sample is one region: the waveform already told
    // what went wrong with the file.
    return;
  }
  if (samples[selected]?.path !== path) return;
  attacks = { path, seconds };
  drawRegions();
}

// Enter, and a press released on the waveform: the regions chosen, from the
// first one's start to the last one's end; the whole sample when none is.
function playChosen() {
  const all = regions();
  const chosen = chosenRange();
  // One region: the sample itself, played as Space would.
  if (chosen === null || all.length === 1) play();
  else play(all[chosen[0]][0], samples[selected], all[chosen[1]][1], chosen[0] === chosen[1]);
}

// Whether what plays (or is paused) is what `playChosen` would play: the
// regions chosen of the selected sample, or the whole of it when none is.
function playingChosen() {
  if (playingPath === null || samples[selected]?.path !== playingPath) return false;
  const all = regions();
  const chosen = chosenRange();
  if (chosen === null || all.length === 1) return playingEnd === null;
  return playingStart === all[chosen[0]][0] && playingEnd === all[chosen[1]][1];
}

// ← / →: the region before the first one chosen, or after the last; with
// none chosen yet, the first one, or the last.
function stepRegion(direction) {
  const all = regions();
  if (all.length === 0) return;
  const chosen = chosenRange();
  let index = direction > 0 ? 0 : all.length - 1;
  if (chosen !== null) index = direction > 0 ? chosen[1] + 1 : chosen[0] - 1;
  const [start] = all[Math.min(Math.max(index, 0), all.length - 1)];
  chooseRegions(start, start);
  showChosenRegion();
  playChosen();
}

// Zoomed in, the region chosen with the keys may be out of the part shown.
function showChosenRegion() {
  const duration = samples[selected].duration_secs;
  const [start, end] = [chosenRegion.start / duration, chosenRegion.end / duration];
  const [from, to] = viewRange();
  if (start >= from && end <= to) return;
  const span = to - from;
  setWaveView(end - start < span ? (start + end - span) / 2 : start, span);
}

// The time under the pointer, in seconds, the nearest end when it is past
// one of the waveform.
function timeAt(event) {
  const box = canvas.getBoundingClientRect();
  const duration = samples[selected]?.duration_secs;
  const [from, to] = viewRange();
  const across = Math.min(Math.max((event.clientX - box.left) / box.width, 0), 1);
  return (from + across * (to - from)) * duration;
}

// Whether two times are in one region.
function sameRegion(a, b) {
  const all = regions();
  return regionIndexAt(all, a) === regionIndexAt(all, b);
}

// The press going on over the waveform: `inside`, it began on a region
// already chosen, which is dragged out rather than chosen again, unless the
// pointer goes along the waveform into another region first. `outside`, it
// began off several regions chosen: released there, none is chosen any
// more; gone into another region first, it is a new choice.
let regionPress = null;

canvas.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || regions().length === 0) return;
  const at = timeAt(event);
  const index = regionIndexAt(regions(), at);
  const chosen = chosenRange();
  const inside =
    !event.shiftKey && chosen !== null && regions().length > 1 && index >= chosen[0] && index <= chosen[1];
  const outside = !event.shiftKey && !inside && chosen !== null && chosen[0] !== chosen[1];
  regionPress = { inside, outside, at };
  canvas.setPointerCapture(event.pointerId);
  if (inside) {
    // Cut now: ready by the time the pointer leaves the waveform.
    prepareRegionFile();
  } else if (!outside) {
    chooseRegions(event.shiftKey && chosen !== null ? chosenRegion.anchor : at, at);
  }
});

canvas.addEventListener("pointermove", (event) => {
  if (regionPress === null) return;
  if (regionPress.outside) {
    const at = timeAt(event);
    if (sameRegion(at, regionPress.at)) return;
    regionPress.outside = false;
    chooseRegions(regionPress.at, at);
    return;
  }
  if (!regionPress.inside) {
    chooseRegions(chosenRegion.anchor, timeAt(event));
    return;
  }
  const box = canvas.getBoundingClientRect();
  const out =
    event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
  if (!out) {
    // Along the waveform, into another region: a new choice from the one
    // pressed, not a drag out. With many regions chosen, hardly any press
    // falls outside them.
    const at = timeAt(event);
    if (!sameRegion(at, regionPress.at)) {
      regionPress.inside = false;
      chooseRegions(regionPress.at, at);
    }
    return;
  }
  // Out of the waveform: the regions chosen go to another app.
  regionPress = null;
  canvas.releasePointerCapture(event.pointerId);
  dragRegions();
});

canvas.addEventListener("pointerup", () => {
  if (regionPress === null) return;
  const { outside } = regionPress;
  regionPress = null;
  if (outside) {
    forgetRegions();
    stop();
    return;
  }
  // Autoplay off, the pointer chooses in silence, as a click on a row; and
  // what was playing stops unless it is what was just chosen, so that what
  // is heard is never anything else than the regions chosen.
  if (autoplayBox.checked) playChosen();
  else if (playingPath !== null && !playingChosen()) stop();
});

canvas.addEventListener("pointercancel", () => {
  regionPress = null;
});

// The regions chosen, cut by Rust into a file of their own: asked once for
// the same regions.
let regionFile = { key: null, file: null };

function prepareRegionFile() {
  const all = regions();
  const chosen = chosenRange();
  if (chosen === null) return null;
  const path = samples[selected].path;
  const [start, end] = [all[chosen[0]][0], all[chosen[1]][1]];
  const key = `${path}|${start}|${end}`;
  if (regionFile.key !== key) {
    regionFile = { key, file: invoke("region_file", { path, start, end }) };
    // Reported when the drag asks for it.
    regionFile.file.catch(() => {});
  }
  return regionFile.file;
}

// The native drag (see `startDrag` in library.js), of the file cut from the
// sample: a copy, the sample itself never moved.
async function dragRegions() {
  const chosen = chosenRange();
  const prepared = prepareRegionFile();
  if (prepared === null) return;
  try {
    const file = await prepared;
    const count = chosen[1] - chosen[0] + 1;
    const name = splitPath(samples[selected].path).name;
    await window.__TAURI__.drag.startDrag({
      item: [file],
      icon: dragImage(count > 1 ? `${count} regions of ${name}` : `1 region of ${name}`),
      mode: "copy",
    });
  } catch (error) {
    // Asked again next time rather than failing the same way from memory.
    regionFile = { key: null, file: null };
    showError(error);
  }
}

// Each sound played gets a new number: the end of a sound already replaced
// by another one may still be reported, and must then be ignored.
let playId = 0;

// The path of the sample playing, or `null`.
let playingPath = null;
// The sound playing is paused (Space): it resumes where it was.
let paused = false;

// Space and the play button: the sound playing pauses, a paused one goes on
// where it was; nothing playing (or another sample's sound, or other
// regions than those chosen since), the selected sample plays, its regions
// chosen alone when some are. A one-shot played to its end plays again from
// the start. Esc stops: there is no Stop button.
function playOrPause() {
  const sample = samples[selected];
  if (playingPath === null || (sample && !playingChosen())) {
    playChosen();
    return;
  }
  paused = !paused;
  invoke("pause", { paused }).catch(showError);
  updatePlayButton();
  // The playhead stops where the sound is, and goes on from there.
  if (lastPosition !== null) {
    const now = performance.now();
    if (paused) {
      lastPosition = {
        seconds: lastPosition.seconds + ((now - lastPosition.at) / 1000) * playSpeed(),
        at: now,
      };
    } else {
      lastPosition = { ...lastPosition, at: now };
      if (!animating) {
        animating = true;
        requestAnimationFrame(movePlayhead);
      }
    }
  }
  const name = splitPath(playingPath).name;
  status.textContent = `${paused ? "⏸" : "▶"} ${name}`;
}

// A single region is playing: once, the Loop box does not concern it.
let playingRegion = false;
// The regions playing, in seconds; `playingEnd` is `null` for the whole
// sample.
let playingStart = 0;
let playingEnd = null;

// `start`: where to start, in seconds from the beginning of the sample.
// `sample`: the current one, or another (Similar's reference, R), whose
// position is then not drawn over the current one's waveform.
// `end`: where to stop, regions played alone; `null`: the sample's end.
// `once`: a single region, played once whatever the Loop box says; several
// go round from their start with it.
function play(start = 0, sample = samples[selected], end = null, once = end !== null) {
  if (!sample) return;
  playId += 1;
  playingPath = sample.path;
  playingSample = sample;
  playingRegion = once;
  playingStart = start;
  playingEnd = end;
  previousSpeed = playSpeed();
  paused = false;
  updatePlayButton();
  startPlayhead(sample === samples[selected] ? sample.duration_secs : null, start);
  status.textContent = `▶ ${splitPath(sample.path).name}`;
  const shape = shapeFor(sample);
  const id = playId;
  const looping = loopBox.checked && !playingRegion;
  invoke("play", { path: sample.path, id, looping, start, end, ...shape }).catch((error) => {
    // A newer sound may already be playing.
    if (id === playId) showStopped();
    showError(error);
  });
}

// The audio thread reports the position every 100 ms; in between, the line
// moves on the clock, so that it glides instead of jumping.
const playhead = document.getElementById("playhead");
let playheadDuration = null;
// The last position reported: seconds from the start, and when it came.
let lastPosition = null;
// A single animation loop at a time, however many sounds are started.
let animating = false;
// Where the line is, in fractions of the sample: placed again when the part
// of the waveform shown changes.
let playheadAt = 0;

function placePlayhead() {
  const at = viewPercent(playheadAt);
  playhead.style.left = `${at}%`;
  const shown = playhead.hidden ? 0 : Math.min(Math.max(at, 0), 100);
  // Lit from where the sound started: regions played alone light nothing
  // before them, which was never heard.
  const from = Math.min(Math.max(viewPercent(playedFrom()), 0), shown);
  playedCanvas.style.clipPath = `inset(0 ${100 - shown}% 0 ${from}%)`;
}

// Where the part played begins, in fractions of the sample playing: the
// start of the regions played alone, the sample's own otherwise.
function playedFrom() {
  const duration = playingSample?.duration_secs;
  return playingEnd !== null && duration > 0 ? playingStart / duration : 0;
}

// The wheel over the waveform zooms on the time under the pointer, which
// stays where it is; sideways (a touchpad, or Shift held) it moves along the
// sound. The peaks are those kept for the sample (one every 10 ms for a
// sound over 10 s, else 1024): zooming stops where one of them would be
// wider than `maxPeakWidth` pixels. A
// double-click on the ruler shows the whole sample again.
const waveBox = document.getElementById("wave-box");
const maxPeakWidth = 4;
const zoomPerWheelPixel = 0.0015;

// The narrowest part that can be shown: never finer than the peaks allow.
function finestSpan() {
  return Math.min(1, canvas.clientWidth / (maxPeakWidth * Math.max(peaks.length, 1)));
}

function zoomedIn() {
  const [from, to] = viewRange();
  return to - from < 1;
}

// The zoom from the keyboard (+ and -): on the regions chosen, else on the
// playhead, else on the middle of the part shown.
function zoomWave(factor) {
  if (peaks.length === 0) return;
  const [from, to] = viewRange();
  const duration = samples[selected]?.duration_secs;
  let middle = (from + to) / 2;
  if (chosenRange() !== null) middle = (chosenRegion.start + chosenRegion.end) / 2 / duration;
  else if (!playhead.hidden) middle = playheadAt;
  const span = Math.min(1, Math.max((to - from) * factor, finestSpan()));
  setWaveView(middle - span / 2, span);
}

// Along the sound by a quarter of the part shown (Shift+← →).
function slideWave(direction) {
  const [from, to] = viewRange();
  setWaveView(from + (direction * (to - from)) / 4, to - from);
}

function setWaveView(from, span) {
  const path = samples[selected]?.path;
  if (path === undefined) return;
  // Never past the ends.
  const kept = Math.min(1, Math.max(span, finestSpan()));
  const start = Math.min(Math.max(from, 0), 1 - kept);
  waveView = { path, from: start, to: start + kept };
  drawWaveform();
}

waveBox.addEventListener(
  "wheel",
  (event) => {
    if (peaks.length === 0) return;
    // The page never scrolls, but the wheel must not reach the list either.
    event.preventDefault();
    const [from, to] = viewRange();
    const span = to - from;
    const box = canvas.getBoundingClientRect();
    const sideways = event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY);
    if (sideways) {
      const moved = event.shiftKey && event.deltaX === 0 ? event.deltaY : event.deltaX;
      setWaveView(from + (moved / box.width) * span, span);
      return;
    }
    const across = Math.min(Math.max((event.clientX - box.left) / box.width, 0), 1);
    const under = from + across * span;
    const zoomed = span * Math.exp(event.deltaY * zoomPerWheelPixel);
    // Clamped first, so that the time under the pointer stays there even at
    // the finest zoom.
    const kept = Math.min(1, Math.max(zoomed, finestSpan()));
    setWaveView(under - across * kept, kept);
  },
  { passive: false },
);

waveRuler.addEventListener("dblclick", () => setWaveView(0, 1));

function startPlayhead(duration, start) {
  playheadDuration = duration;
  showTimePlayed(start);
  lastPosition = { seconds: start, at: performance.now() };
  // Unknown length (some MP3s): no line, its place could not be computed.
  playhead.hidden = !(duration > 0);
  playheadAt = duration > 0 ? start / duration : 0;
  placePlayhead();
  if (!animating) {
    animating = true;
    requestAnimationFrame(movePlayhead);
  }
}

function stopPlayhead() {
  lastPosition = null;
  playhead.hidden = true;
  placePlayhead();
  showTimePlayed(0);
}

function movePlayhead() {
  if (lastPosition === null || playhead.hidden) {
    animating = false;
    return;
  }
  if (paused) {
    // Still drawn where it stopped; nothing moves until Space again.
    animating = false;
    return;
  }
  let seconds = lastPosition.seconds + ((performance.now() - lastPosition.at) / 1000) * playSpeed();
  seconds = heardAt(seconds, playheadDuration);
  playheadAt = seconds / playheadDuration;
  placePlayhead();
  showTimePlayed(seconds);
  requestAnimationFrame(movePlayhead);
}

window.__TAURI__.event.listen("playback-position", (event) => {
  if (event.payload.id !== playId || lastPosition === null) return;
  lastPosition = { seconds: event.payload.seconds, at: performance.now() };
});

function showStopped() {
  playingPath = null;
  paused = false;
  updatePlayButton();
  stopPlayhead();
  status.textContent = listStatus();
}

function stop() {
  invoke("stop");
  showStopped();
}

window.__TAURI__.event.listen("playback-ended", (event) => {
  if (event.payload === playId) showStopped();
});

const playButton = document.getElementById("play");
playButton.addEventListener("click", () => {
  playOrPause();
  // Back to the list, so that the arrow keys and Space act there.
  playButton.blur();
});

// Previous and next: as ↑ and ↓.
for (const [id, step] of [
  ["previous", -1],
  ["next", 1],
]) {
  const button = document.getElementById(id);
  button.addEventListener("click", () => {
    select(Math.max(selected + step, 0));
    button.blur();
  });
}

// Under the waveform: the time played and the sample's length, "1:05.25".
const timePlayed = document.getElementById("time-played");
const timeTotal = document.getElementById("time-total");

function clockTime(seconds) {
  const hundredths = Math.floor(seconds * 100);
  const minutes = Math.floor(hundredths / 6000);
  const rest = String(hundredths % 6000).padStart(4, "0");
  return `${minutes}:${rest.slice(0, 2)}.${rest.slice(2)}`;
}

function showTimePlayed(seconds) {
  timePlayed.textContent = clockTime(seconds);
}

function showTimeTotal(sample) {
  timeTotal.textContent = sample?.duration_secs > 0 ? clockTime(sample.duration_secs) : "";
}

// ⏸ while a sound plays, ▶ otherwise (stopped or paused).
function updatePlayButton() {
  const playing = playingPath !== null && !paused;
  playButton.textContent = playing ? "⏸" : "▶";
  playButton.classList.toggle("playing", playing);
  playButton.disabled = !samples[selected] && playingPath === null;
  markPlayingRow();
}

// The row of the sample playing: its button and name in the accent, its
// small waveform filled as it plays (`trackPlayedRow`).
function markPlayingRow() {
  for (let index = firstDrawn; index <= lastDrawn; index++) {
    const row = rowElement(index);
    if (!row) continue;
    const playing = playingPath !== null && samples[index].path === playingPath;
    row.classList.toggle("playing", playing);
    row.classList.toggle("paused", playing && paused);
    if (!playing) {
      row.style.removeProperty("--played");
      row.style.removeProperty("--played-from");
    }
  }
  // The inspector's Play or Stop.
  if (!infoColumn.classList.contains("collapsed")) renderActions(selectedSamples());
  if (playingPath !== null && !trackingRow) {
    trackingRow = true;
    requestAnimationFrame(trackPlayedRow);
  }
}

// How much of the sample playing has been heard, from 0 to 1, moved on the
// clock between two positions, as the playhead is.
function playedFraction() {
  const duration = playingSample?.duration_secs;
  if (lastPosition === null || !(duration > 0)) return 0;
  let seconds = lastPosition.seconds;
  if (!paused) seconds += ((performance.now() - lastPosition.at) / 1000) * playSpeed();
  return Math.min(heardAt(seconds, duration) / duration, 1);
}

// The place heard, from a position moved on the clock past the last one
// reported: regions stop at their end, or go round from their start with
// Loop; so does the whole sample. The line must not run past either.
function heardAt(seconds, duration) {
  const looping = loopBox.checked && !playingRegion;
  if (playingEnd !== null) {
    if (!looping) return Math.min(seconds, playingEnd);
    const span = playingEnd - playingStart;
    return span > 0 ? playingStart + (Math.max(seconds - playingStart, 0) % span) : playingStart;
  }
  return looping ? seconds % duration : Math.min(seconds, duration);
}

let trackingRow = false;

function trackPlayedRow() {
  if (playingPath === null) {
    trackingRow = false;
    return;
  }
  const row = tbody.querySelector("tr.playing");
  row?.style.setProperty("--played", `${(1 - playedFraction()) * 100}%`);
  row?.style.setProperty("--played-from", `${playedFrom() * 100}%`);
  requestAnimationFrame(trackPlayedRow);
}

// "Play loop": every sample played loops until the box is unchecked.
// Remembered between sessions, like the volume.
const loopBox = document.getElementById("loop");
loopBox.checked = stored("loop") === "true";
loopBox.addEventListener("change", () => {
  store("loop", loopBox.checked);
  // The sound playing goes on where it is: it goes round at its end, or
  // ends there.
  if (playingPath !== null && !playingRegion) {
    invoke("set_looping", { looping: loopBox.checked }).catch(showError);
  }
  loopBox.blur();
});

// The slider's position is squared: the ear hears loudness roughly on a
// logarithmic scale, and a linear slider would do almost nothing in its top
// half. The position is remembered between sessions, on this computer only.
const volumeSlider = document.getElementById("volume");

// In decibels under the file's own level: a tenth shown down to -10 only, the
// ring having room for four characters.
function volumeText(gain) {
  if (gain === 0) return "-∞";
  const decibels = 20 * Math.log10(gain);
  return decibels > -9.95 ? decibels.toFixed(1).replace(/^-?0\.0$/, "0") : decibels.toFixed(0);
}

function applyVolume() {
  const position = volumeSlider.value / 100;
  const gain = position * position;
  invoke("set_volume", { volume: gain });
  store("volumePosition", volumeSlider.value);
  const text = volumeText(gain);
  document.getElementById("volume-value").textContent = text;
  volumeSlider.setAttribute("aria-valuetext", gain === 0 ? "Silent" : `${text} dB`);
}

// Up to 1.5.0 the position was kept under "volume", written at each launch
// even when never touched: its 80 is the default of then, not a choice.
const oldVolume = stored("volume");
const savedVolume = stored("volumePosition") ?? (oldVolume === "80" ? null : oldVolume);
if (savedVolume !== null) volumeSlider.value = savedVolume;
volumeSlider.addEventListener("input", applyVolume);
applyVolume();

// How the preview is played: Pitch and Fine transpose, BPM is the tempo the
// samples whose tempo is known are played at. Tape changes pitch and tempo
// together, as a varispeed (lighter, and sometimes the sound wanted);
// otherwise one changes without the other (Signalsmith Stretch, see
// `stretch.rs`). Only Tape is remembered: a library heard out of tune or out
// of tempo at the next launch would mislead.
const pitchSlider = document.getElementById("pitch");
const fineSlider = document.getElementById("fine");
const pitchValue = document.getElementById("pitch-value");
const fineValue = document.getElementById("fine-value");
const bpmValue = document.getElementById("bpm-value");
const tapeBox = document.getElementById("tape");
// The tempo to play at; null: each sample's own.
let targetTempo = null;
// The sample whose sound is playing, for the playhead's speed.
let playingSample = null;

function semitones() {
  return Number(pitchSlider.value) + Number(fineSlider.value) / 100;
}

// The tempo factor that brings `sample` to the BPM asked; 1 without one.
function tempoRatio(sample) {
  if (targetTempo === null || !sample?.bpm) return 1;
  return Math.min(4, Math.max(0.25, targetTempo / sample.bpm));
}

// What the audio thread is sent: `speed` changes both, as a tape; `tempo`
// and `semitones` one without the other.
function shapeFor(sample) {
  const ratio = tempoRatio(sample);
  if (tapeBox.checked) return { speed: ratio * 2 ** (semitones() / 12), tempo: 1, semitones: 0 };
  return { speed: 1, tempo: ratio, semitones: semitones() };
}

// How much faster than the file the sound goes: the playhead's speed.
function playSpeed() {
  const shape = shapeFor(playingSample ?? samples[selected]);
  return shape.speed * shape.tempo;
}

// The semitones heard: with Tape, the tempo's change moves the pitch too.
function heardSemitones(sample) {
  const shape = shapeFor(sample);
  return shape.semitones + 12 * Math.log2(shape.speed);
}

function signed(value) {
  return value > 0 ? `+${value}` : String(value);
}

function applyPlayback() {
  // The playhead goes on from where it is at the old speed.
  if (lastPosition !== null && !paused) {
    const now = performance.now();
    lastPosition = {
      seconds: lastPosition.seconds + ((now - lastPosition.at) / 1000) * previousSpeed,
      at: now,
    };
  }
  previousSpeed = playSpeed();
  pitchValue.textContent = signed(Number(pitchSlider.value));
  fineValue.textContent = signed(Number(fineSlider.value));
  // What a screen reader says of each knob, and where its mark points.
  pitchSlider.setAttribute("aria-valuetext", `${signed(Number(pitchSlider.value))} semitones`);
  fineSlider.setAttribute("aria-valuetext", `${signed(Number(fineSlider.value))} cents`);
  showTargetTempo();
  for (const turn of knobTurns) turn();
  pitchValue.classList.toggle("shifted", pitchSlider.value !== "0");
  fineValue.classList.toggle("shifted", fineSlider.value !== "0");
  invoke("set_playback", shapeFor(playingSample ?? samples[selected])).catch(showError);
  renderPlayer(samples[selected]);
}

let previousSpeed = 1;
// Pitch and Fine are knobs: a dial that turns with the value, from 7 to 5
// o'clock, 0 at the top. The `<input type="range">` stays, unseen over the
// dial, so that the keyboard and screen readers have a slider as before
// (arrows, Home, End, its name and value); the pointer turns the knob by
// dragging up or down, `pixelsPerStep` a step, or with the wheel, which
// needs no drag.
const knobTurns = [];

function makeKnob(slider, pixelsPerStep) {
  const knob = document.createElement("span");
  knob.className = "knob";
  const dial = document.createElement("span");
  dial.className = "dial";
  dial.setAttribute("aria-hidden", "true");
  slider.replaceWith(knob);
  knob.append(dial, slider);
  const [least, most] = [Number(slider.min), Number(slider.max)];
  const turn = () => {
    knob.style.setProperty("--turn", `${-135 + (270 * (Number(slider.value) - least)) / (most - least)}deg`);
  };
  knobTurns.push(turn);
  slider.addEventListener("input", turn);
  turn();
  const set = (value) => {
    const next = Math.min(most, Math.max(least, value));
    if (next === Number(slider.value)) return;
    slider.value = next;
    slider.dispatchEvent(new Event("input", { bubbles: true }));
  };
  // The slider's own drag, sideways over 30 px, would be far too coarse.
  slider.addEventListener("mousedown", (event) => event.preventDefault());
  let drag = null;
  slider.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    slider.setPointerCapture(event.pointerId);
    slider.focus();
    drag = { y: event.clientY, value: Number(slider.value) };
  });
  slider.addEventListener("pointermove", (event) => {
    if (drag) set(drag.value + Math.round((drag.y - event.clientY) / pixelsPerStep));
  });
  for (const type of ["pointerup", "pointercancel"]) {
    slider.addEventListener(type, () => {
      drag = null;
    });
  }
  slider.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      set(Number(slider.value) + (event.deltaY < 0 ? 1 : -1));
    },
    { passive: false },
  );
}
makeKnob(pitchSlider, 3);
makeKnob(fineSlider, 2);
makeKnob(volumeSlider, 2);
volumeSlider.addEventListener("dblclick", () => {
  volumeSlider.value = 100;
  volumeSlider.dispatchEvent(new Event("input", { bubbles: true }));
});

// The tempo to play at: a knob too, its value written inside it. None (a
// double-click on the knob, or Backspace on it), each sample plays at its own
// tempo: the ring is left empty, and the next turn starts from where it
// stands. The tempo can be typed on the knob, there being no box for it: the
// digits show inside it, Enter or leaving the knob sets it, Esc gives up.
const bpmKnob = document.getElementById("bpm-knob");
makeKnob(bpmKnob, 1);
// The digits typed so far, null when not typing.
let typedTempo = null;

function setTargetTempo(tempo) {
  typedTempo = null;
  targetTempo = tempo;
  applyPlayback();
}

function setTypedTempo() {
  if (typedTempo === null) return;
  setTargetTempo(Math.min(Number(bpmKnob.max), Math.max(Number(bpmKnob.min), Number(typedTempo))));
}

bpmKnob.addEventListener("input", () => setTargetTempo(Number(bpmKnob.value)));
bpmKnob.addEventListener("dblclick", () => setTargetTempo(null));
bpmKnob.addEventListener("blur", setTypedTempo);
bpmKnob.addEventListener("keydown", (event) => {
  const typing = typedTempo !== null;
  if (/^\d$/.test(event.key)) {
    typedTempo = `${typedTempo ?? ""}${event.key}`.slice(-3);
    showTargetTempo();
  } else if (event.key === "Backspace" || event.key === "Delete") {
    if (typing) {
      typedTempo = typedTempo.slice(0, -1) || null;
      showTargetTempo();
    } else {
      setTargetTempo(null);
    }
  } else if (typing && event.key === "Enter") {
    setTypedTempo();
  } else if (typing && event.key === "Escape") {
    typedTempo = null;
    showTargetTempo();
  } else {
    return;
  }
  // Not the list's: Esc would stop the sound, Enter play it again.
  event.preventDefault();
  event.stopPropagation();
});

function showTargetTempo() {
  const set = targetTempo !== null;
  if (set) bpmKnob.value = targetTempo;
  bpmKnob.parentElement.classList.toggle("off", !set);
  bpmValue.textContent = typedTempo ?? (set ? targetTempo : "—");
  bpmValue.classList.toggle("typing", typedTempo !== null);
  bpmValue.classList.toggle("shifted", set && typedTempo === null);
  bpmKnob.setAttribute("aria-valuetext", set ? `${targetTempo} BPM` : "Each sample's own tempo");
}

for (const slider of [pitchSlider, fineSlider]) {
  slider.addEventListener("input", applyPlayback);
  slider.addEventListener("dblclick", () => {
    slider.value = 0;
    applyPlayback();
  });
}
tapeBox.checked = stored("tape") === "true";
tapeBox.addEventListener("change", () => {
  store("tape", tapeBox.checked);
  applyPlayback();
  tapeBox.blur();
});
applyPlayback();

// Autoplay off: a click on a row selects it without playing it, to file it or
// drag it in silence. The arrow keys, Enter and Play still play.
const autoplayBox = document.getElementById("autoplay");
autoplayBox.checked = stored("autoplay") !== "false";
autoplayBox.addEventListener("change", () => {
  store("autoplay", autoplayBox.checked);
  // Back to the list, so that the arrow keys move in it again.
  autoplayBox.blur();
});

// The playback bar's height, hence its waveform's, changed by dragging the
// handle above it, or with ↑ ↓ once it has the focus: never under what its controls need, nor over half the
// window (`max-height`). `null`: its own height. Remembered.
const playerBar = document.getElementById("player");
const playerResizer = document.getElementById("player-resizer");

function playerHeight() {
  return playerBar.getBoundingClientRect().height;
}

function tallestPlayer() {
  return window.innerHeight / 2;
}

function savePlayerHeight(height) {
  store("playerHeight", height === null ? null : Math.round(height));
}

function setPlayerHeight(height) {
  playerBar.style.removeProperty("height");
  const own = playerHeight();
  if (height !== null) playerBar.style.height = `${Math.round(Math.max(height, own))}px`;
  sayHandle(playerResizer, playerHeight(), own, tallestPlayer());
  // The list above takes the height freed or taken.
  drawWaveform();
  drawRowsIfNeeded();
}

dragHandle(playerResizer, () => {
  const startHeight = playerHeight();
  return {
    move: (dx, dy) => setPlayerHeight(startHeight - dy),
    end: () => savePlayerHeight(playerHeight()),
  };
});
playerResizer.addEventListener("dblclick", () => {
  setPlayerHeight(null);
  savePlayerHeight(null);
});
handleKeys(playerResizer, { ArrowUp: 1, ArrowDown: -1 }, {
  size: playerHeight,
  largest: tallestPlayer,
  set: setPlayerHeight,
  save: savePlayerHeight,
});

const savedPlayerHeight = stored("playerHeight");
setPlayerHeight(savedPlayerHeight === null ? null : Number(savedPlayerHeight));
