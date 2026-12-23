// docs/FEATURES.pdf: docs/FEATURES.md turned into HTML by pandoc, set in the
// app's Geist fonts with its logo at the head and in the footer, its images
// those of docs/images (scripts/features-shots.mjs), then printed to A4 by the
// Chromium of the interface's tests.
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

const faces = [];
for (const [family, file, weights] of [["Geist", "geist", [400, 500, 600]], ["Geist Mono", "geist-mono", [400, 500, 700]]]) {
  for (const weight of weights) {
    for (const subset of ["latin", "latin-ext"]) {
      faces.push(`@font-face { font-family: "${family}"; font-weight: ${weight}; src: url("${fonts}/${file}-${subset}-${weight}-normal.woff2") format("woff2"); }`);
    }
  }
}
const style = `${faces.join("\n")}
@page { size: A4; margin: 20mm 18mm; }
html { font: 10.5pt/1.5 "Geist", sans-serif; color: #1c1d20; }
body { margin: 0; }
.cover { display: flex; align-items: center; gap: 12pt; margin: 0 0 4pt; }
.cover svg { inline-size: 34pt; block-size: 34pt; flex: none; }
.cover .name { font-size: 26pt; font-weight: 600; letter-spacing: -0.02em; line-height: 1; }
.cover .what { font: 500 9pt "Geist Mono", monospace; text-transform: uppercase; letter-spacing: 0.08em; color: #5d6168; margin-block-start: 4pt; }
.subtitle { color: #5d6168; margin: 6pt 0 16pt; padding-block-end: 12pt; border-block-end: 2px solid #f5a524; }
h2 { font-size: 20pt; font-weight: 600; letter-spacing: -0.02em; margin: 28pt 0 10pt; padding-block-end: 6pt; border-block-end: 2px solid #f5a524; break-after: avoid; }
h2:first-of-type { margin-block-start: 6pt; }
h3 { font-size: 15pt; font-weight: 600; margin: 22pt 0 6pt; padding-block-start: 10pt; border-block-start: 1px solid #d5d6d1; break-after: avoid; }
h2 + h3 { border-block-start: 0; padding-block-start: 0; margin-block-start: 10pt; }
h4 { font-size: 11.5pt; font-weight: 600; margin: 14pt 0 4pt; break-after: avoid; }
p, ul, ol { margin: 0 0 6pt; }
ul, ol { padding-inline-start: 18pt; }
li { margin: 2pt 0; }
strong { font-weight: 600; }
code { font: 9pt "Geist Mono", monospace; background: #efefeb; padding: 0 3pt; border-radius: 2pt; }
table { border-collapse: collapse; inline-size: 100%; margin: 6pt 0 10pt; font-size: 9.5pt; }
tr { break-inside: avoid; }
th, td { text-align: start; vertical-align: top; padding: 4pt 6pt; border-block-end: 1px solid #d5d6d1; }
th { font-weight: 600; background: #f4f4f1; }
figure { margin: 8pt 0 12pt; break-inside: avoid; text-align: center; }
figure img { max-inline-size: 100%; max-block-size: 120mm; border: 1px solid #d5d6d1; border-radius: 4pt; }
figcaption { margin-block-start: 4pt; font-size: 8.5pt; color: #5d6168; }
a { color: inherit; }`;

const logo = readFileSync(join(repo, "src-tauri/icons/icon-samplz.svg"), "utf8").replace(/<svg[^>]*>/, (root) => root.replace(/\s(width|height)="\d+"/g, ""));
let body = execFileSync("pandoc", [join(docs, "FEATURES.md"), "-f", "gfm+implicit_figures", "-t", "html5"], { encoding: "utf8" });
const { version } = JSON.parse(readFileSync(join(repo, "src-tauri/tauri.conf.json"), "utf8"));
body = body.replace(
  /<h1[^>]*>.*?<\/h1>/s,
  `<div class="cover">${logo}<div><div class="name">samplz</div><div class="what">features</div></div></div>\n<p class="subtitle">User documentation, version ${version}</p>`,
);
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>samplz features</title><base href="${pathToFileURL(docs).href}/"><style>${style}</style></head><body>${body}</body></html>`;
const foot = readFileSync(join(repo, "ui/fonts/geist-latin-400-normal.woff2")).toString("base64");
const small = logo.replace("<svg ", '<svg style="width:9pt;height:9pt;vertical-align:-1pt;margin-right:4pt" ').replace(/\s+/g, " ");
const footer = `<style>@font-face{font-family:"GeistFoot";src:url(data:font/woff2;base64,${foot}) format("woff2")}</style><div style="width:100%;font:8pt GeistFoot,sans-serif;color:#7d828a;padding:0 18mm;display:flex;justify-content:space-between;-webkit-print-color-adjust:exact"><span>${small}samplz · features</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`;

const browser = await chromium.launch();
const page = await browser.newPage();
// Opened from a file of its own: a page set with `setContent` may not load
// the fonts and images of the disk.
const work = mkdtempSync(join(tmpdir(), "samplz-features-"));
writeFileSync(join(work, "features.html"), html);
await page.goto(pathToFileURL(join(work, "features.html")).href);
await page.evaluate(() => document.fonts.ready);
await page.pdf({ path: join(docs, "FEATURES.pdf"), format: "A4", printBackground: true, displayHeaderFooter: true, headerTemplate: "<span></span>", footerTemplate: footer, margin: { top: "20mm", bottom: "20mm", left: "18mm", right: "18mm" } });
await browser.close();
rmSync(work, { recursive: true });
console.log(join(docs, "FEATURES.pdf"));
