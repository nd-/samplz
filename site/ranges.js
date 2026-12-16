// The hero's ranges drift behind it, with a button to pause them: moving for
// more than five seconds, they must be (WCAG 2.2.2). Still to begin with for
// those whose system asks for less motion; the button starts them.
(() => {
  const zone = document.querySelector(".ranges");
  if (!zone) return;
  const button = zone.querySelector(".motion");
  let paused = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const show = () => {
    zone.classList.toggle("paused", paused);
    const label = paused ? "Play the background animation" : "Pause the background animation";
    button.setAttribute("aria-label", label);
    button.title = label;
  };

  show();
  zone.classList.add("moving");
  button.hidden = false;
  button.addEventListener("click", () => {
    paused = !paused;
    show();
  });
})();
