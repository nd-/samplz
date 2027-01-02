// The real app driven through tauri-driver (WebDriver over HTTP), each test
// on an app of its own: a throwaway library and database, and the app's
// settings and web storage in a temporary folder, so that the user's own
// are never touched.

import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const target = process.env.CARGO_TARGET_DIR ?? join(root, "target");
export const appBinary = join(target, "debug", "samplz-app");
const cliBinary = join(target, "debug", "samplz");

/// Writes a 16-bit mono WAV of `seconds` of a quiet tone at `path`.
export function writeWav(path, seconds) {
  const frames = Math.round(44100 * seconds);
  const data = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i++) data.writeInt16LE(Math.round(8000 * Math.sin(i * 0.05)), i * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(44100, 24);
  header.writeUInt32LE(88200, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  writeFileSync(path, Buffer.concat([header, data]));
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/// A port free at the time of asking, from the system: several apps run at
/// once, each with its own tauri-driver and WebKitWebDriver. Never the same
/// one twice: the system may give a port again before its driver listens.
const givenPorts = new Set();
async function freePort() {
  for (;;) {
    const port = await new Promise((done, fail) => {
      const server = createServer();
      server.on("error", fail);
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address();
        server.close(() => done(port));
      });
    });
    if (!givenPorts.has(port)) {
      givenPorts.add(port);
      return port;
    }
  }
}

/// An app of its own: three samples scanned into a throwaway database, the
/// app started through tauri-driver. `close()` stops everything and deletes
/// the folder. `documents`: folders of the user's Documents, each holding a
/// sample, Documents itself being a folder of the test (`user-dirs.dirs` in
/// the test's `XDG_CONFIG_HOME`): what a sample app would have left there.
export async function startApp({ documents = [], startLimit = 60_000 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "samplz-app-"));
  const samples = join(dir, "samples");
  mkdirSync(samples);
  writeWav(join(samples, "Kick 01.wav"), 0.5);
  writeWav(join(samples, "Snare 02.wav"), 0.5);
  writeWav(join(samples, "Bass Loop 120BPM Am.wav"), 2);
  const env = {
    ...process.env,
    SAMPLZ_DB: join(dir, "samplz.db"),
    XDG_CONFIG_HOME: join(dir, "config"),
    XDG_DATA_HOME: join(dir, "data"),
    // The region files cut for a drag.
    XDG_CACHE_HOME: join(dir, "cache"),
  };
  execFileSync(cliBinary, ["scan", samples], { env, stdio: "ignore" });
  if (documents.length > 0) {
    mkdirSync(env.XDG_CONFIG_HOME, { recursive: true });
    writeFileSync(
      join(env.XDG_CONFIG_HOME, "user-dirs.dirs"),
      `XDG_DOCUMENTS_DIR="${join(dir, "Documents")}"\n`,
    );
    for (const folder of documents) {
      mkdirSync(join(dir, "Documents", folder), { recursive: true });
      writeWav(join(dir, "Documents", folder, "Hit 03.wav"), 0.5);
    }
  }

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const driverLog = join(dir, "driver.log");
  const log = openSync(driverLog, "a");
  const driver = spawn(
    "tauri-driver",
    ["--port", String(port), "--native-port", String(await freePort())],
    { env, stdio: ["ignore", log, log] },
  );
  closeSync(log);
  let session = null;
  const app = {
    dir,
    samples,
    env,
    /// The `samplz` command line on the same database, as JSON.
    cli: (...args) => JSON.parse(execFileSync(cliBinary, ["--json", ...args], { env }).toString()),
    async call(method, path, body, signal) {
      const response = await fetch(base + path, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      });
      const json = await response.json();
      if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(json.value)}`);
      return json.value;
    },
    /// Runs `script` in the page (a function body) and returns its value.
    run(script, ...args) {
      return app.call("POST", `/session/${session}/execute/sync`, { script, args });
    },
    async element(css) {
      const found = await app.call("POST", `/session/${session}/element`, {
        using: "css selector",
        value: css,
      });
      return Object.values(found)[0];
    },
    /// Found again when the page has drawn its rows anew in between: the
    /// click refused then did nothing.
    async click(css) {
      for (let tries = 1; ; tries++) {
        const element = await app.element(css);
        try {
          await app.call("POST", `/session/${session}/element/${element}/click`, {});
          return;
        } catch (error) {
          if (tries === 5 || !error.message.includes("stale element reference")) throw error;
        }
      }
    },
    async clear(css) {
      await app.call("POST", `/session/${session}/element/${await app.element(css)}/clear`, {});
    },
    /// Opens the row menu of `css` as a right-click does, and clicks its
    /// entry starting with `label`.
    async menu(css, label) {
      await app.run(
        `const cell = document.querySelector(arguments[0]);
         const box = cell.getBoundingClientRect();
         cell.dispatchEvent(new MouseEvent("contextmenu", {
           bubbles: true, cancelable: true, button: 2,
           clientX: box.left + 10, clientY: box.top + 5,
         }));`,
        css,
      );
      await app.waitFor(
        `return [...document.querySelectorAll("#context-menu button")].some((b) => b.textContent.startsWith(arguments[0]))`,
        true,
        10_000,
        label,
      );
      await app.run(
        `[...document.querySelectorAll("#context-menu button")].find((b) => b.textContent.startsWith(arguments[0])).click()`,
        label,
      );
    },
    /// Types `text` into the element; WebDriver's own codes for special keys
    /// ("" is Enter).
    async type(css, text) {
      await app.call("POST", `/session/${session}/element/${await app.element(css)}/value`, { text });
    },
    /// Waits for `script` to give `expected`; fails with the last value.
    async waitFor(script, expected, timeout = 10_000, ...args) {
      let value;
      for (const start = Date.now(); Date.now() - start < timeout; await pause(100)) {
        value = await app.run(script, ...args);
        if (JSON.stringify(value) === JSON.stringify(expected)) return value;
      }
      throw new Error(`waited for ${JSON.stringify(expected)}, got ${JSON.stringify(value)}`);
    },
    /// Waits for the background pass to have measured every sample of the
    /// list and the page to have shown it: until then, its `library-changed`
    /// draws the rows again, and an element just found may be gone when
    /// clicked ("stale element reference"). Every test sample is long enough
    /// to have a loudness.
    async settled() {
      await app.waitFor("return samples.every((sample) => sample.lufs !== null)", true, 20_000);
    },
    /// Closes the app and starts it again on the same folder: what it
    /// remembered is found again. `whileClosed`: called in between.
    async restart(whileClosed = () => {}) {
      await app.call("DELETE", `/session/${session}`);
      session = null;
      whileClosed();
      await openSession();
    },
    async close() {
      try {
        if (session) await app.call("DELETE", `/session/${session}`);
      } finally {
        driver.kill();
        // The app, still closing, writes its web storage again after a
        // first removal: removed until the folder stays gone.
        for (let tries = 0; tries < 20; tries++) {
          try {
            rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
          } catch (error) {
            // Written to while being removed: tried again below.
            if (tries === 19) throw error;
          }
          await pause(150);
          if (!existsSync(dir)) break;
        }
      }
    },
  };

  async function openSession() {
    const wanted = { alwaysMatch: { "tauri:options": { application: appBinary } } };
    // An app that dies at once leaves the driver waiting for ever.
    const created = await app.call("POST", "/session", { capabilities: wanted }, AbortSignal.timeout(startLimit));
    session = created.sessionId;
    // The library listed: three samples, more once a test has added some.
    await app.waitFor(
      'return /^\\d+ sample\\(s\\)$/.test(document.getElementById("status").textContent)',
      true,
    );
    // Under Xvfb, with no window manager, the window loses the focus now and
    // then for no reason of the test's, and the page closes its open menu
    // then (as on a desktop when another window is chosen): a test would
    // find the box it typed in gone.
    await app.run('window.removeEventListener("blur", closeContextMenu)');
    await app.settled();
  }

  try {
    for (let tries = 0; ; tries++) {
      try {
        await fetch(`${base}/status`);
        break;
      } catch (error) {
        if (tries > 50) throw error;
        await pause(100);
      }
    }
    await openSession();
  } catch (error) {
    // What the drivers and the app said, lost with the folder otherwise.
    const said = readFileSync(driverLog, "utf8").slice(-5000);
    await app.close();
    throw new Error(`the app did not start; the drivers said:\n${said}`, { cause: error });
  }
  return app;
}
