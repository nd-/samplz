// docs/FEATURES.pdf: docs/FEATURES.md turned into HTML by pandoc and laid out
// as a booklet in the app's colours and Geist fonts: a cover, the contents
// with their page numbers, each chapter opening a page under a dark band.
// Its images are those of docs/images (scripts/features-shots.mjs). Printed
// to A4 by the Chromium of the interface's tests; pdftotext (poppler) reads
// the first printing to find the page each heading falls on.
//   node scripts/features-pdf.mjs
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const repo = resolve(import.meta.dirname, "..");
const docs = join(repo, "docs");
const fonts = pathToFileURL(join(repo, "ui/fonts")).href;
const { chromium } = createRequire(import.meta.url)(join(repo, "tests/ui/node_modules/@playwright/test"));
const { version } = JSON.parse(readFileSync(join(repo, "src-tauri/tauri.conf.json"), "utf8"));

const faces = [];
for (const [family, file, weights] of [["Geist", "geist", [400, 500, 600]], ["Geist Mono", "geist-mono", [400, 500, 700]]]) {
  for (const weight of weights) {
    for (const subset of ["latin", "latin-ext"]) {
      faces.push(`@font-face { font-family: "${family}"; font-weight: ${weight}; src: url("${fonts}/${file}-${subset}-${weight}-normal.woff2") format("woff2"); }`);
    }
  }
}
// The band of a chapter reaches the paper's edges, and Chromium draws
// nothing of the text in a page's margins: the pages have none but the
// bottom one, for the page number. Each chapter is a table: its cells' sides
// are the side margins, and its head, repeated on every page it runs on, is
// the top one and holds the running title; the band is pulled over them.
const style = `${faces.join("\n")}
@page {
  size: A4;
  margin: 0 0 22mm;
  @bottom-right { padding-inline-end: 20mm; content: counter(page); font: 600 9pt "Geist", sans-serif; color: #1c1d20; }
}
@page :first {
  margin: 0;
  @bottom-right { content: none; }
}
html { font: 9.5pt/1.5 "Geist", sans-serif; color: #1c1d20; }
body { margin: 0; }

.cover { box-sizing: border-box; block-size: 297mm; padding: 34mm 22mm 24mm; background: #0b0c0e; color: #ecebe7; display: flex; flex-direction: column; break-after: page; }
.cover .brand { display: flex; align-items: center; gap: 14pt; font-size: 44pt; font-weight: 600; letter-spacing: -0.03em; line-height: 1; }
.cover .brand svg { inline-size: 46pt; block-size: 46pt; flex: none; }
.cover .title { margin-block-start: 78mm; font-size: 30pt; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase; line-height: 1; }
.cover .tagline { margin-block-start: 12pt; font-size: 13pt; color: #979ba2; }
.cover .rule { margin-block-start: 22mm; block-size: 6pt; background: #f5a524; }
.cover .foot { margin-block-start: auto; display: flex; justify-content: space-between; align-items: flex-end; font: 500 7.5pt "Geist Mono", monospace; letter-spacing: 0.14em; text-transform: uppercase; color: #979ba2; }

.chapter { inline-size: 100%; border-collapse: collapse; break-before: page; }
.chapter > thead > tr > td, .chapter > tbody > tr > td { padding: 0 20mm; border: 0; }
/* A last margin falling past the page's end would add an empty page. */
.chapter > tbody > tr > td > :last-child { margin-block-end: 0; }
.running { box-sizing: border-box; block-size: 24mm; padding-block-start: 11mm; display: flex; justify-content: space-between; font: 500 6.5pt "Geist Mono", monospace; font-kerning: none; letter-spacing: 0.14em; text-transform: uppercase; color: #8a8f98; }
.contents h1 { font-size: 22pt; font-weight: 600; letter-spacing: -0.02em; margin: 0 0 12pt; }
.contents ol { list-style: none; margin: 0; padding: 0; }
.contents > ol > li { margin-block-end: 5pt; break-inside: avoid; }
.contents a { display: flex; gap: 8pt; color: inherit; text-decoration: none; }
.contents .page { margin-inline-start: auto; }
.contents .entry { font-size: 8pt; font-weight: 600; letter-spacing: 0.03em; text-transform: uppercase; }
.contents .entry .number { flex: none; inline-size: 20pt; font-family: "Geist Mono", monospace; font-weight: 700; color: #c47d00; }
.contents ol ol a { padding-inline-start: 28pt; font-size: 8pt; line-height: 1.45; color: #5d6168; }

.band { position: relative; z-index: 1; margin: -24mm -20mm 16pt; padding: 0 20mm 16pt; background: #0b0c0e; color: #ecebe7; border-block-end: 4pt solid #f5a524; }
.band .running { color: #979ba2; justify-content: flex-end; }
.band .number { display: block; min-block-size: 1lh; margin-block-start: 8mm; font: 700 9pt "Geist Mono", monospace; letter-spacing: 0.14em; color: #f5a524; margin-block-end: 6pt; }
.band h2 { margin: 0; font-size: 21pt; font-weight: 600; letter-spacing: 0.02em; text-transform: uppercase; line-height: 1.15; }

/* The dash above a section's title is its background, which no page break
   parts from the title. */
h3 { font-size: 13pt; font-weight: 600; margin: 20pt 0 6pt; padding-block-start: 10pt; background: linear-gradient(#f5a524, #f5a524) no-repeat 0 0 / 18pt 3pt; break-after: avoid; }
p, ul, ol { margin: 0 0 6pt; }
ul, ol { padding-inline-start: 16pt; }
li { margin: 2pt 0; }
li::marker { color: #8a8f98; }
strong { font-weight: 600; }
code { font: 8pt "Geist Mono", monospace; background: #efefeb; padding: 0 3pt; border-radius: 2pt; }
table table { border-collapse: collapse; inline-size: 100%; margin: 8pt 0 12pt; font-size: 8.5pt; border-block: 1.5pt solid #1c1d20; }
table table tr { break-inside: avoid; }
th, td { text-align: start; vertical-align: top; padding: 4pt 6pt; border-block-end: 0.5pt solid #d5d6d1; }
th { font-weight: 600; border-block-end: 1pt solid #1c1d20; }
table table tr:last-child td { border-block-end: 0; }
figure { margin: 10pt 0 14pt; break-inside: avoid; text-align: center; }
figure img { max-inline-size: 100%; max-block-size: 110mm; border-radius: 4pt; }
figcaption { margin-block-start: 5pt; font-size: 8pt; color: #8a8f98; }
a { color: inherit; }
/* Read by pdftotext in the first printing, to number the contents; out of
   the flow, so that the second printing, without them, breaks alike. */
.mark { position: absolute; font: 2pt "Geist Mono", monospace; letter-spacing: 0; color: #8a8f98; }`;

const text = (html) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
const logo = readFileSync(join(repo, "src-tauri/icons/icon-samplz.svg"), "utf8").replace(/<svg[^>]*>/, (root) => root.replace(/\s(width|height)="\d+"/g, ""));
let body = execFileSync("pandoc", [join(docs, "FEATURES.md"), "-f", "gfm+implicit_figures", "-t", "html5", "--wrap=none"], { encoding: "utf8" });

// The document's title is the cover's; its first paragraph opens Welcome.
const opening = body.match(/^\s*<h1[^>]*>.*?<\/h1>\s*(<p>.*?<\/p>)/s);
body = body.slice(opening[0].length).replace(/(<h2 id="welcome">.*?<\/h2>)/s, `$1\n${opening[1]}`);

// The booklet's chapters: Welcome, Quick start, then each chapter of "Using
// samplz", a part too long for one; all but Welcome numbered. What is under
// a chapter is one of its sections, whatever its level in the source.
const guide = "samplz user guide";
const chapterStart = (running) => `<table class="chapter"><thead><tr><td><div class="running"><span>${running}</span><span>${guide}</span></div></td></tr></thead><tbody><tr><td>`;
const chapterEnd = "</td></tr></tbody></table>";
const chapters = [];
const marked = [];
const mark = (id) => `<span class="mark">@@${marked.push(id)}@@</span>`;
let part = "";
body = body.replace(/<h([234]) id="([^"]+)">(.*?)<\/h\1>/gs, (_, level, id, html) => {
  const title = text(html);
  const using = part === "using-samplz";
  if (level === "2") part = id;
  if (level === "2" && id === "using-samplz") return `<a id="${id}"></a>`;
  if (level === "2" || (level === "3" && using)) {
    const number = chapters.length ? String(chapters.length).padStart(2, "0") : "";
    const close = chapters.length ? chapterEnd : "";
    chapters.push({ id, title, number, sections: [] });
    return `${close}${chapterStart(number ? `${number} · ${title}` : title)}<div class="band" id="${id}"><div class="running"><span>${guide}</span></div>${mark(id)}<span class="number">${number}</span><h2>${html}</h2></div>`;
  }
  chapters.at(-1).sections.push({ id, title });
  return `<h3 id="${id}">${mark(id)}${html}</h3>`;
});

const page = (pages, id) => `<span class="page">${pages?.get(id) ?? "00"}</span>`;
const contents = (pages) => `${chapterStart("")}<nav class="contents"><h1>Contents</h1><ol>${chapters
  .map(({ id, title, number, sections }) => `<li><a class="entry" href="#${id}"><span class="number">${number}</span>${title}${page(pages, id)}</a><ol>${sections.map((section) => `<li><a href="#${section.id}">${section.title}${page(pages, section.id)}</a></li>`).join("")}</ol></li>`)
  .join("")}</ol></nav>${chapterEnd}`;
const cover = `<div class="cover"><div class="brand">${logo}samplz</div><div class="title">User guide</div><div class="tagline">Your sample library, finally in order.</div><div class="rule"></div><div class="foot"><span>Version ${version}</span><span>samplz.app</span></div></div>`;
const html = (pages) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>samplz user guide</title><base href="${pathToFileURL(docs).href}/"><style>${style}</style></head><body>${cover}${contents(pages)}${pages ? body.replace(/<span class="mark">.*?<\/span>/g, "") : body}${chapterEnd}</body></html>`;

const browser = await chromium.launch();
const tab = await browser.newPage();
// Opened from a file of its own: a page set with `setContent` may not load
// the fonts and images of the disk.
const work = mkdtempSync(join(tmpdir(), "samplz-features-"));
const print = async (pages, path) => {
  writeFileSync(join(work, "features.html"), html(pages));
  await tab.goto(pathToFileURL(join(work, "features.html")).href);
  await tab.evaluate(() => document.fonts.ready);
  await tab.pdf({ path, preferCSSPageSize: true, printBackground: true, outline: true });
};
// Printed twice: the contents' page numbers are those of the first printing,
// which holds as many lines of contents as the second.
const draft = join(work, "draft.pdf");
await print(null, draft);
const pages = new Map();
execFileSync("pdftotext", [draft, "-"], { encoding: "utf8" })
  .split("\f")
  .forEach((sheet, index) => {
    // Its letters may come out spaced.
    for (const [, number] of sheet.matchAll(/@@([\d ]+)@@/g)) pages.set(marked[number.replace(/ /g, "") - 1], index + 1);
  });
const missing = chapters.flatMap(({ id, sections }) => [id, ...sections.map((section) => section.id)]).filter((id) => !pages.has(id));
if (missing.length) throw new Error(`No page found for: ${missing.join(", ")}`);
await print(pages, join(docs, "FEATURES.pdf"));
await browser.close();
rmSync(work, { recursive: true });
console.log(join(docs, "FEATURES.pdf"));
