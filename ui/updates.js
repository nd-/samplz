// A new version of samplz, through Tauri's updater plugin: it reads the
// latest.json of the latest GitHub release, and, asked to, downloads the
// package of this system, checks its signature against the public key of
// tauri.conf.json and installs it; then the app starts again (the process
// plugin). Looked for at each launch, unless switched off in Settings ›
// Options, and from Settings › About.

const updateButton = document.getElementById("update");
const updateWindow = document.getElementById("update-window");
const updateInstall = document.getElementById("update-install");
const updateProgress = document.getElementById("update-progress");
const updateStatus = document.getElementById("update-status");
const aboutUpdate = document.getElementById("about-update");
const checkUpdatesBox = document.getElementById("check-updates");

// The update found, with its own `downloadAndInstall`; null until then.
let foundUpdate = null;
let installing = false;

checkUpdatesBox.checked = stored("checkUpdates") !== "false";
checkUpdatesBox.addEventListener("change", () => store("checkUpdates", checkUpdatesBox.checked));

// `asked`: from the About tab, which tells what came of it, a failure
// included. At launch a failure says nothing: a computer offline is no
// fault of samplz.
async function lookForUpdate({ asked }) {
  if (asked) aboutUpdate.textContent = "Looking for a new version…";
  try {
    const update = await window.__TAURI__.updater.check();
    if (update) {
      foundUpdate = update;
      updateButton.querySelector("#update-label").textContent = `Update to ${update.version}`;
      updateButton.title = `samplz ${update.version} is out: see what changes and install it`;
      updateButton.hidden = false;
    }
    if (asked) aboutUpdate.textContent = update ? `samplz ${update.version} is out.` : "samplz is up to date.";
    if (asked && update) openUpdateWindow();
  } catch (error) {
    if (!asked) return;
    // Said in the window too: the error box is behind it.
    aboutUpdate.textContent = `No answer: ${error}`;
    showError(`No new version could be looked for: ${error}`);
  }
}

// The inline Markdown the changelog uses: code, bold and links. A link is
// its text then its address: the app opens only the web pages it names itself.
function inlineNotes(text) {
  const nodes = [];
  let end = 0;
  for (const found of text.matchAll(/`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g)) {
    const [whole, code, bold, label, address] = found;
    nodes.push(text.slice(end, found.index));
    if (label) {
      nodes.push(`${label} (${address})`);
    } else {
      const element = document.createElement(code ? "code" : "strong");
      element.textContent = code ?? bold;
      nodes.push(element);
    }
    end = found.index + whole.length;
  }
  nodes.push(text.slice(end));
  return nodes;
}

// The notes, from Markdown to elements: headings, lists and paragraphs, the
// rest left as text. Built without `innerHTML`: they come from the network.
function formattedNotes(markdown) {
  const blocks = [];
  let open = null;
  const start = (tag, text) => {
    open = { element: document.createElement(tag), text };
    blocks.push(open);
  };
  for (const line of markdown.split(/\r?\n/)) {
    const heading = line.match(/^(#{1,6})\s+(.+)/);
    const item = line.match(/^\s*[-*]\s+(.+)/);
    if (heading) {
      // "###", the changelog's first level here, comes under the window's h3.
      start(`h${Math.min(6, Math.max(4, heading[1].length + 1))}`, heading[2]);
      open = null;
    } else if (item) {
      start("li", item[1]);
    } else if (line.trim() === "") {
      open = null;
    } else if (open) {
      open.text += ` ${line.trim()}`;
    } else {
      start("p", line.trim());
    }
  }
  const content = document.createDocumentFragment();
  for (const { element, text } of blocks) {
    element.append(...inlineNotes(text));
    if (element.localName !== "li") {
      content.append(element);
    } else if (content.lastChild?.localName === "ul") {
      content.lastChild.append(element);
    } else {
      const list = document.createElement("ul");
      list.append(element);
      content.append(list);
    }
  }
  return content;
}

function openUpdateWindow() {
  if (!foundUpdate) return;
  document.getElementById("update-version").textContent = foundUpdate.version;
  document.getElementById("update-current").textContent = `You have samplz ${foundUpdate.currentVersion}.`;
  const notes = (foundUpdate.body ?? "").trim();
  document.getElementById("update-notes-text").replaceChildren(formattedNotes(notes));
  document.getElementById("update-notes").hidden = notes === "";
  openDialog(updateWindow);
}

updateButton.addEventListener("click", openUpdateWindow);
document.getElementById("about-check").addEventListener("click", () => lookForUpdate({ asked: true }));
closeOnPressOutside(updateWindow);

updateInstall.addEventListener("click", async () => {
  if (installing || !foundUpdate) return;
  installing = true;
  updateInstall.disabled = true;
  updateProgress.removeAttribute("value");
  updateProgress.hidden = false;
  updateStatus.textContent = "Downloading the new version…";
  let total = 0;
  let done = 0;
  try {
    await foundUpdate.downloadAndInstall((event) => {
      if (event.event === "Started") {
        total = event.data.contentLength ?? 0;
        if (total > 0) {
          updateProgress.max = total;
          updateProgress.value = 0;
        }
      } else if (event.event === "Progress") {
        done += event.data.chunkLength;
        if (total > 0) updateProgress.value = done;
      } else if (event.event === "Finished") {
        updateStatus.textContent = "Installing…";
      }
    });
    updateStatus.textContent = "Starting again…";
    await window.__TAURI__.process.relaunch();
  } catch (error) {
    // The window closed, so that the error box is not behind it; the
    // header's button opens it again.
    updateWindow.close();
    showError(`The new version could not be installed: ${error}`);
    updateStatus.textContent = "";
    updateProgress.hidden = true;
    updateInstall.disabled = false;
    installing = false;
  }
});

if (checkUpdatesBox.checked) lookForUpdate({ asked: false });
