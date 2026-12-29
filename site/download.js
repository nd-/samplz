// The hero's button downloads the visitor's own package straight away, and
// their system's box is marked. Without this script, on another system, or
// on a Linux whose browser does not name the distribution, the button leads
// to the Download section, which lists them all.
(() => {
  const platform = (navigator.userAgentData?.platform ?? navigator.platform ?? "").toLowerCase();
  const agent = navigator.userAgent.toLowerCase();
  // An iPad says "MacIntel" too, but has a touch screen.
  const mac = platform.startsWith("mac") && navigator.maxTouchPoints < 2;
  const linux = platform.includes("linux") && !agent.includes("android");
  const windows = platform.startsWith("win");
  const system = mac ? "mac" : linux ? "linux" : windows ? "windows" : null;
  if (!system) return;

  const box = document.querySelector(`.platform[data-platform="${system}"]`);
  box.classList.add("yours");
  // In words too: the lit outline alone would tell it by colour only.
  const mark = document.createElement("p");
  mark.className = "led";
  mark.textContent = "Your system";
  box.querySelector("h3").after(mark);
  const button = document.getElementById("hero-download");
  const hint = document.getElementById("hero-hint");
  if (mac) {
    button.href = box.querySelector(".button.primary").href;
    button.textContent = "Download for Mac";
    hint.textContent = "Apple silicon and Intel, macOS 11 or later";
    return;
  }
  // Experimental: read what its box says before downloading.
  if (windows) {
    button.textContent = "See the Windows version";
    hint.textContent = "Experimental, 64-bit (x64)";
    return;
  }
  // Firefox names some distributions in its user agent; others say nothing.
  const linuxPackage = /ubuntu|debian|mint/.test(agent) ? "deb" : /fedora/.test(agent) ? "rpm" : null;
  hint.textContent = "x86_64: .deb, .rpm or AppImage";
  if (!linuxPackage) {
    button.textContent = "Choose your Linux package";
    return;
  }
  button.textContent = "Download for Linux";
  button.href = box.querySelector(`[data-package="${linuxPackage}"]`).href;
})();
