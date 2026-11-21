// Applies the theme chosen in Settings before the page is first drawn, so
// that it does not flash in the default colours. Loaded in <head>, before
// main.js. "system" (or nothing stored) leaves the system's light or dark.
// On a Mac, the page is marked so that its scroll bars are always shown
// (style.css): macOS's default shows them only while scrolling.
if (/Mac/.test(navigator.platform || navigator.userAgent)) {
  document.documentElement.dataset.platform = "mac";
}
try {
  const theme = localStorage.getItem("theme");
  if (theme && theme !== "system") document.documentElement.dataset.theme = theme;
  // The accent's hue, when not the default amber.
  const accent = localStorage.getItem("accent");
  if (accent !== null && Number.isFinite(Number(accent))) {
    document.documentElement.dataset.accent = accent;
    document.documentElement.style.setProperty("--accent-hue", accent);
  }
  // The list's rows, compact (the default) or comfortable.
  if (localStorage.getItem("density") === "comfortable") {
    document.documentElement.dataset.density = "comfortable";
  }
} catch {
  // Storage unavailable: the system's light or dark.
}
