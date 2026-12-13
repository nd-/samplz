// The hero's button downloads the visitor's own package straight away, and
// their system's box is marked. Without this script, or on another system,
// the button leads to the Download section, which lists them all.
(() => {
  const platform = (navigator.userAgentData?.platform ?? navigator.platform ?? "").toLowerCase();
  const agent = navigator.userAgent.toLowerCase();
  // An iPad says "MacIntel" too, but has a touch screen.
  const mac = platform.startsWith("mac") && navigator.maxTouchPoints < 2;
  const linux = platform.includes("linux") && !agent.includes("android");
  const system = mac ? "mac" : linux ? "linux" : null;
  if (!system) return;

  const box = document.querySelector(`.platform[data-platform="${system}"]`);
  const file = box.querySelector(".button.primary");
  box.classList.add("yours");
  const button = document.getElementById("hero-download");
  button.href = file.href;
  button.textContent = mac ? "Download for Mac" : "Download for Linux";
  document.getElementById("hero-hint").textContent = mac
    ? "Apple silicon and Intel, macOS 11 or later"
    : "AppImage for x86_64; .deb and .rpm below";
})();
