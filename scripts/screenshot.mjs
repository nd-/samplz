// A demo library, synthesised into demo/Samples (kept), then the real app
// driven through tauri-driver to take the window and the README's regions:
//   cargo build --workspace
//   xvfb-run -a -s "-screen 0 1600x1000x24" \
//     node scripts/screenshot.mjs demo/screenshot.png [dark] [docs/screenshot-regions.png]
// The app is shown a copy in /tmp/Samples, so that the screenshot shows no
// home folder; the copy, the database and the app's settings (/tmp/samplz-demo)
// are removed at the end. Nothing of the user's is touched.
import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const repo = resolve(import.meta.dirname, "..");
const kept = join(repo, "demo/Samples");
const out = process.argv[2];
const samples = "/tmp/Samples";
const demo = "/tmp/samplz-demo";
const rate = 44100;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

// Deterministic noise.
let seed = 7;
const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;

function write(path, data) {
  const pcm = Buffer.alloc(data.length * 2);
  data.forEach((v, i) => pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 30000), i * 2));
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, Buffer.concat([header, pcm]));
}

const buffer = (seconds) => new Float64Array(Math.round(seconds * rate));
const freq = (note) => 440 * 2 ** ((note - 69) / 12);

function kick(b, at, gain = 0.9, length = 0.4) {
  const start = Math.round(at * rate);
  let phase = 0;
  for (let i = 0; i < length * rate && start + i < b.length; i++) {
    const t = i / rate;
    phase += (2 * Math.PI * (45 + 120 * Math.exp(-t * 30))) / rate;
    b[start + i] += gain * Math.sin(phase) * Math.exp(-t * (4 / length));
  }
}
function snare(b, at, gain = 0.6, length = 0.25) {
  const start = Math.round(at * rate);
  for (let i = 0; i < length * rate && start + i < b.length; i++) {
    const t = i / rate;
    b[start + i] += gain * (noise() * 0.8 + 0.3 * Math.sin(2 * Math.PI * 190 * t)) * Math.exp(-t * (5 / length));
  }
}
function hat(b, at, gain = 0.25, length = 0.06) {
  const start = Math.round(at * rate);
  let last = 0;
  for (let i = 0; i < length * rate && start + i < b.length; i++) {
    const n = noise();
    b[start + i] += gain * (n - last) * Math.exp(-(i / rate) * (5 / length));
    last = n;
  }
}
function tone(b, at, note, length, gain, harmonics = [1], decay = 3) {
  const start = Math.round(at * rate);
  for (let i = 0; i < length * rate && start + i < b.length; i++) {
    const t = i / rate;
    const attack = Math.min(1, t * 200);
    let v = 0;
    harmonics.forEach((h, k) => (v += h * Math.sin(2 * Math.PI * freq(note) * (k + 1) * t)));
    b[start + i] += gain * attack * v * Math.exp(-t * decay);
  }
}
const drumLoop = (bpm, bars, swing = 0) => {
  const beat = 60 / bpm;
  const b = buffer(bars * 4 * beat);
  for (let n = 0; n < bars * 4; n++) {
    if (n % 4 === 0 || n % 4 === 2.5) kick(b, n * beat);
    if (n % 4 === 2) kick(b, (n + 0.5) * beat, 0.7);
    if (n % 2 === 1) snare(b, n * beat);
    for (let e = 0; e < 2; e++) hat(b, (n + e / 2 + (e ? swing : 0)) * beat);
  }
  return b;
};
const melodicLoop = (bpm, bars, notes, harmonics, decay, perBeat = 2) => {
  const beat = 60 / bpm;
  const b = buffer(bars * 4 * beat);
  const step = beat / perBeat;
  for (let n = 0; n < bars * 4 * perBeat; n++) {
    const chord = notes[n % notes.length];
    for (const note of [].concat(chord)) tone(b, n * step, note, step * 1.5, 0.35, harmonics, decay);
  }
  return b;
};
function pad(seconds, notes) {
  const b = buffer(seconds);
  for (let i = 0; i < b.length; i++) {
    const t = i / rate;
    const swell = Math.sin((Math.PI * t) / seconds) * (0.8 + 0.2 * Math.sin(2 * Math.PI * 0.5 * t));
    let v = 0;
    for (const n of notes) v += Math.sin(2 * Math.PI * freq(n) * t) + 0.3 * Math.sin(2 * Math.PI * freq(n) * 2.01 * t);
    b[i] = (0.18 * swell * v) / notes.length;
  }
  return b;
}
function noiseShape(seconds, envelope) {
  const b = buffer(seconds);
  let last = 0;
  for (let i = 0; i < b.length; i++) {
    const t = i / b.length;
    last = last * 0.6 + noise() * 0.4;
    b[i] = 0.7 * last * envelope(t);
  }
  return b;
}
function vocal(seconds, syllables) {
  const b = buffer(seconds);
  for (let s = 0; s < syllables; s++) {
    const at = (s * seconds) / syllables;
    tone(b, at, 64 + (s % 3) * 2, seconds / syllables, 0.3, [1, 0.6, 0.4, 0.2], 2.5);
  }
  return b;
}

const library = {
  "One Shots/Drums/Kick Punchy 01.wav": () => { const b = buffer(0.5); kick(b, 0, 0.95, 0.45); return b; },
  "One Shots/Drums/Kick Deep 02.wav": () => { const b = buffer(0.7); kick(b, 0, 0.9, 0.65); return b; },
  "One Shots/Drums/Sub Kick Long.wav": () => { const b = buffer(1.55); kick(b, 0, 0.85, 1.45); return b; },
  "One Shots/Drums/Snare Tight.wav": () => { const b = buffer(0.3); snare(b, 0, 0.8, 0.2); return b; },
  "One Shots/Drums/Snare Room.wav": () => { const b = buffer(0.6); snare(b, 0, 0.7, 0.55); return b; },
  "One Shots/Drums/Clap Wide.wav": () => { const b = buffer(0.4); for (const d of [0, 0.012, 0.025]) snare(b, d, 0.5, 0.3); return b; },
  "One Shots/Drums/Closed Hat 01.wav": () => { const b = buffer(0.12); hat(b, 0, 0.8, 0.08); return b; },
  "One Shots/Drums/Open Hat 02.wav": () => { const b = buffer(0.5); hat(b, 0, 0.7, 0.45); return b; },
  "Loops/Drums/Drum Loop Funk 96BPM.wav": () => drumLoop(96, 2, 0.08),
  "Loops/Drums/Drum Loop House 124BPM.wav": () => drumLoop(124, 2),
  "Loops/Bass/Bass Loop Deep 120BPM Am.wav": () => melodicLoop(120, 2, [45, 45, 57, 45, 48, 45, 43, 45], [1, 0.5, 0.33, 0.25], 6),
  "Loops/Bass/Bass Loop Rolling 124BPM Fm.wav": () => melodicLoop(124, 2, [41, 41, 53, 44, 41, 48, 41, 46], [1, 0.4, 0.2], 7),
  "Loops/Keys/Rhodes Chords 90BPM Dm.wav": () => melodicLoop(90, 2, [[62, 65, 69], [60, 64, 67], [58, 62, 65], [57, 60, 64]], [1, 0.3, 0.1], 1.2, 0.5),
  "Loops/Keys/Piano Melody 100BPM C.wav": () => melodicLoop(100, 2, [72, 74, 76, 79, 76, 74, 72, 67], [1, 0.4, 0.2, 0.1], 3),
  "Loops/Synth/Synth Arp 128BPM Gm.wav": () => melodicLoop(128, 2, [67, 70, 74, 79, 74, 70], [1, 0.5, 0.25], 9, 4),
  "Loops/Synth/Pad Warm 120BPM Am.wav": () => pad(4, [57, 60, 64, 69]),
  "One Shots/FX/Riser Long.wav": () => noiseShape(2.9, (t) => t ** 2),
  "One Shots/FX/Impact Big.wav": () => { const b = noiseShape(1.45, (t) => Math.exp(-t * 8)); kick(b, 0, 0.8, 1.35); return b; },
  "One Shots/FX/Sweep Down.wav": () => noiseShape(1.2, (t) => Math.sin(Math.PI * t)),
  "One Shots/Vocals/Vocal Chop Hey.wav": () => vocal(0.5, 1),
  "Loops/Vocals/Vocal Phrase 120BPM Am.wav": () => vocal(4, 8),
  "Loops/Percussion/Shaker Loop 120BPM.wav": () => { const b = buffer(2); for (let n = 0; n < 16; n++) hat(b, n * 0.125, n % 2 ? 0.25 : 0.45, 0.1); return b; },
  "One Shots/Percussion/Conga Hit.wav": () => { const b = buffer(0.5); tone(b, 0, 52, 0.45, 0.8, [1, 0.3], 9); return b; },
};

rmSync(kept, { recursive: true, force: true });
for (const [name, make] of Object.entries(library)) write(join(kept, name), make());
rmSync(samples, { recursive: true, force: true });
rmSync(demo, { recursive: true, force: true });
mkdirSync(demo, { recursive: true });
cpSync(kept, samples, { recursive: true });

const env = {
  ...process.env,
  SAMPLZ_DB: join(demo, "samplz.db"),
  XDG_CONFIG_HOME: join(demo, "config"),
  XDG_DATA_HOME: join(demo, "data"),
};
const cli = (...args) => execFileSync(join(repo, "target/debug/samplz"), args, { env, stdio: "ignore" });
cli("scan", samples);
// Collections, two of them holding others: a path makes those missing.
cli("add", join(samples, "One Shots/Drums/Kick Punchy 01.wav"), "drums/punchy", "techno");
cli("add", join(samples, "One Shots/Drums/Sub Kick Long.wav"), "drums/sub", "trap");
cli("add", join(samples, "Loops/Bass/Bass Loop Deep 120BPM Am.wav"), "house-set/deep", "warm");
cli("add", join(samples, "Loops/Drums/Drum Loop House 124BPM.wav"), "house-set/drops");
cli("add", join(samples, "Loops/Keys/Rhodes Chords 90BPM Dm.wav"), "lofi-beats", "warm");
cli("add", join(samples, "Loops/Synth/Pad Warm 120BPM Am.wav"), "warm");
cli("fav", join(samples, "One Shots/Drums/Kick Punchy 01.wav"), join(samples, "Loops/Bass/Bass Loop Deep 120BPM Am.wav"), join(samples, "One Shots/Vocals/Vocal Chop Hey.wav"));

const driver = spawn("tauri-driver", ["--port", "4444"], { env, stdio: "ignore" });
const base = "http://127.0.0.1:4444";
async function call(method, path, body) {
  const response = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(json.value)}`);
  return json.value;
}
let session;
const run = (script, ...args) => call("POST", `/session/${session}/execute/sync`, { script, args });
const runAsync = (script) =>
  call("POST", `/session/${session}/execute/async`, {
    script: `const done = arguments[arguments.length - 1]; (async () => { ${script} })().then(done, (e) => done(String(e)));`,
    args: [],
  });
async function waitFor(script, test, timeout = 60000) {
  for (const start = Date.now(); Date.now() - start < timeout; await pause(250)) {
    const value = await run(script);
    if (test(value)) return value;
  }
  throw new Error(`timed out: ${script}`);
}
// The knob as at its default, 80, the sound left at 0.
const showVolume = () =>
  run(`
    volumeSlider.value = 80;
    knobTurns.forEach((turn) => turn());
    document.getElementById("volume-value").textContent = "80";`);
try {
  for (let i = 0; i < 50; i++) {
    try { await fetch(base + "/status"); break; } catch { await pause(100); }
  }
  session = (await call("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: join(repo, "target/debug/samplz-app") } } },
  })).sessionId;
  await call("POST", `/session/${session}/window/rect`, { width: 1440, height: 860 });
  await waitFor('return document.getElementById("status").textContent', (v) => v === `${Object.keys(library).length} sample(s)`);
  // The background pass: loudness and tempo of every sample.
  await waitFor("return samples.every((sample) => sample.lufs !== null || sample.duration_secs < 0.4)", (v) => v === true);
  console.log("collections:", await runAsync(`
    const { invoke } = window.__TAURI__.core;
    const all = samples.map((s) => s.path);
    const pick = (...words) => all.filter((p) => words.some((w) => p.includes(w)));
    const named = Object.fromEntries((await invoke("collections")).map((c) => [c.name, c.id]));
    await invoke("add_to_collection", { collection: named["house-set"], paths: pick("House", "Deep", "Shaker", "Kick Punchy", "Open Hat") });
    await invoke("add_to_collection", { collection: named["lofi-beats"], paths: pick("Funk", "Rhodes", "Snare Room", "Vocal Phrase") });
    await invoke("create_collection", { name: "vocal-ideas" });
    await invoke("set_collection_color", { collection: named["house-set"], color: 6 });
    await invoke("set_collection_color", { collection: named["lofi-beats"], color: 3 });
    await invoke("set_collection_color", { collection: named["warm"], color: 2 });
    hiddenColumns.add("channels");
    hiddenColumns.add("codec");
    // Every file added the same day: the names take its room.
    hiddenColumns.add("added");
    hiddenColumnsChanged();
    setColumnWidth("name", 235);
    await loadCollections();
    await loadColors();
    await refresh({ stopIfGone: false });
    return "ok";`));
  // Silent, then the bass loop selected: its waveform, Info and playback bar.
  await run(`
    const volume = document.getElementById("volume"); volume.value = 0; volume.dispatchEvent(new Event("input"));
    document.getElementById("autoplay").click();
    const theme = document.getElementById("theme");
    theme.value = arguments[0];
    theme.dispatchEvent(new Event("change"));`, process.argv[3] ?? "dark");
  const index = await run('return samples.findIndex((s) => s.path.endsWith("Bass Loop Deep 120BPM Am.wav"))');
  const cell = await call("POST", `/session/${session}/element`, { using: "css selector", value: `#samples tr[data-index="${index}"] td:nth-child(2)` });
  await call("POST", `/session/${session}/element/${Object.values(cell)[0]}/click`, {});
  await waitFor("return peaks.length", (v) => v === 1024);
  await showVolume();
  await pause(800);
  writeFileSync(out, Buffer.from(await call("GET", `/session/${session}/screenshot`), "base64"));
  console.log("screenshot:", out);
  // Then, with a fourth argument, the playback bar alone, in a narrower
  // window so that it reads in a column of the site: two regions of the bass
  // loop chosen and playing, heard at volume 0 but the knob shown at 80.
  if (process.argv[4]) {
    await call("POST", `/session/${session}/window/rect`, { width: 1000, height: 860 });
    await pause(800);
    await run("drawWaveform(); chooseRegions(1.05, 1.95); playChosen();");
    await pause(450);
    await showVolume();
    const bar = await call("POST", `/session/${session}/element`, { using: "css selector", value: "#player" });
    writeFileSync(process.argv[4], Buffer.from(await call("GET", `/session/${session}/element/${Object.values(bar)[0]}/screenshot`), "base64"));
    console.log("regions:", process.argv[4]);
  }
} finally {
  if (session) await call("DELETE", `/session/${session}`).catch(() => {});
  driver.kill();
  await pause(800);
  rmSync(samples, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  rmSync(demo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
