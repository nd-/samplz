// site/guide.html: docs/FEATURES.md turned into HTML by pandoc and set in the
// site's page, with a menu made of its headings and a link to its PDF
// (docs/FEATURES.pdf, published as guide.pdf). Its images are those of
// docs/images, copied as WebP into site/images/guide (ImageMagick).
//   node scripts/features-site.mjs
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dirname, "..");
const docs = join(repo, "docs");
const site = join(repo, "site");
const { version } = JSON.parse(readFileSync(join(repo, "src-tauri/tauri.conf.json"), "utf8"));
const megabytes = (statSync(join(docs, "FEATURES.pdf")).size / 1e6).toFixed(1);

const text = (html) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
const attribute = (value) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

let body = execFileSync("pandoc", [join(docs, "FEATURES.md"), "-f", "gfm+implicit_figures", "-t", "html5", "--wrap=none"], { encoding: "utf8" });

// The document's title and its first paragraph head the page, outside the text.
const opening = body.match(/^\s*<h1[^>]*>.*?<\/h1>\s*<p>(.*?)<\/p>/s);
const lede = opening[1];
body = body.slice(opening[0].length);

const headings = [...body.matchAll(/<h([234]) id="([^"]+)">(.*?)<\/h\1>/gs)].map(([, level, id, html]) => ({ level: Number(level), id, title: text(html) }));

// "See *Regions*" names a section by its title: a link to it here.
const titled = new Map(headings.map(({ id, title }) => [title, id]));
body = body.replace(/<em>([^<]+)<\/em>/g, (whole, name) => {
  const id = titled.get(text(name));
  return id ? `<a href="#${id}">${name}</a>` : whole;
});

// The captures are taken at twice their size (scripts/features-shots.mjs).
mkdirSync(join(site, "images/guide"), { recursive: true });
body = body.replace(/<img src="images\/([\w-]+)\.png"/g, (_, name) => {
  const png = join(docs, "images", `${name}.png`);
  execFileSync("magick", [png, "-quality", "85", "-define", "webp:method=6", join(site, "images/guide", `${name}.webp`)]);
  const [width, height] = execFileSync("magick", ["identify", "-format", "%w %h", png], { encoding: "utf8" }).split(" ").map(Number);
  return `<img loading="lazy" width="${width / 2}" height="${height / 2}" src="images/guide/${name}.webp"`;
});
// Shown narrower than it is in the column: the whole image is a click away.
body = body.replace(/<figure>\s*(<img [^>]*src="([^"]+)"[^>]*>)/g, '<figure>\n<a href="$2">$1</a>');

// A wide table scrolls sideways in a box of its own, which the keyboard must
// reach to scroll it: named after the section it is in.
let section = "";
body = body.replace(/<h[234] id="[^"]+">(.*?)<\/h[234]>|<table>|<\/table>/gs, (found, title) => {
  if (found === "<table>") return `<div class="table" role="region" tabindex="0" aria-label="${attribute(section)}, table"><table>`;
  if (found === "</table>") return "</table></div>";
  section = text(title);
  return found;
});

// The menu: the parts, their chapters, and each chapter's sections.
let menu = "";
let depth = 1;
for (const { level, id, title } of headings) {
  for (; depth > level; depth -= 1) menu += "</li></ul>";
  if (level === 2) {
    menu += `<p class="part"><a href="#${id}">${title}</a></p>`;
    depth = 2;
    continue;
  }
  menu += depth === level ? "</li>" : "<ul>";
  menu += `<li><a href="#${id}">${title}</a>`;
  depth = level;
}
for (; depth > 2; depth -= 1) menu += "</li></ul>";

const description = "The samplz user guide: installing it, the window part by part, searching, listening, Similar, collections, keyboard shortcuts and the command line.";
const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>User guide · samplz, audio sample manager</title>
  <meta name="description" content="${attribute(description)}">
  <meta name="color-scheme" content="dark">
  <meta name="theme-color" content="#0b0c0e">
  <meta property="og:title" content="samplz user guide">
  <meta property="og:description" content="${attribute(description)}">
  <meta property="og:image" content="https://samplz.app/images/hero-1440.webp">
  <meta property="og:url" content="https://samplz.app/guide.html">
  <link rel="canonical" href="https://samplz.app/guide.html">
  <link rel="icon" href="images/icon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="style.css">
  <script src="matomo.js" defer></script>
  <script src="guide.js" defer></script>
</head>
<body>
  <a class="skip" href="#main">Skip to the content</a>

  <header class="top">
    <a class="brand" href="./" aria-label="samplz, home">
      <img src="images/icon.svg" alt="" width="22" height="22">samplz
    </a>
    <nav aria-label="Site">
      <a href="./#features">Features</a>
      <a href="./#download">Download</a>
      <a href="guide.html" aria-current="page">User guide</a>
      <a href="faq.html">FAQ</a>
      <a href="https://github.com/nd-/samplz">GitHub</a>
    </nav>
  </header>

  <main id="main" class="guide">
    <header class="guide-head">
      <p class="led">Guide v${version}</p>
      <h1>samplz user guide</h1>
      <p class="lede">${lede}</p>
      <p class="actions">
        <a class="button primary" href="guide.pdf">Download the PDF</a>
        <a class="button" href="./#download">Download samplz</a>
      </p>
      <p class="hint">The same guide to read offline or print: PDF, ${megabytes} MB.</p>
    </header>

    <div class="guide-body">
      <nav class="guide-menu" aria-label="Guide">
        <h2>Guide menu</h2>
        ${menu}
      </nav>

      <article class="guide-text">
${body}
      </article>
    </div>
  </main>

  <footer class="bottom">
    <p>samplz · <a href="./">Home</a> · <a href="faq.html">FAQ</a> · <a href="legal.html">Legal notice and privacy</a> · <a href="https://github.com/nd-/samplz">GitHub</a> · <a class="support" href="https://ko-fi.com/nicod_"><svg class="heart" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13.5S2 10 2 6a3 3 0 0 1 6-1 3 3 0 0 1 6 1c0 4-6 7.5-6 7.5z"/></svg>Support on Ko-fi</a></p>
  </footer>
</body>
</html>
`;
writeFileSync(join(site, "guide.html"), html);
console.log(join(site, "guide.html"));
