// The guide's menu shows where the reader is: the link of the last heading
// passed the top of the window is marked. Without this script the menu
// only lacks that mark.
(() => {
  const links = new Map();
  for (const link of document.querySelectorAll(".guide-menu a")) {
    links.set(decodeURIComponent(link.hash.slice(1)), link);
  }
  const headings = [...document.querySelectorAll(".guide-text :is(h2, h3, h4)[id]")].filter((heading) => links.has(heading.id));
  let marked = null;
  const mark = () => {
    let current = headings[0];
    for (const heading of headings) {
      if (heading.getBoundingClientRect().top > 120) break;
      current = heading;
    }
    const link = links.get(current.id);
    if (link === marked) return;
    marked?.removeAttribute("aria-current");
    link.setAttribute("aria-current", "location");
    marked = link;
    // Beside the text, the menu scrolls in its own box: moved by hand, since
    // scrollIntoView would move the page as well.
    const box = link.closest(".guide-menu");
    const inBox = link.getBoundingClientRect().top - box.getBoundingClientRect().top;
    if (inBox < 0 || inBox > box.clientHeight - 40) box.scrollTop += inBox - box.clientHeight / 2;
  };
  let waiting = false;
  addEventListener("scroll", () => {
    if (waiting) return;
    waiting = true;
    requestAnimationFrame(() => {
      waiting = false;
      mark();
    });
  }, { passive: true });
  mark();
})();
