// A link to a question (faq.html#restore) opens its answer: a closed
// <details> named by the address is only scrolled to.
function openAsked() {
  const asked = location.hash && document.getElementById(location.hash.slice(1));
  if (asked instanceof HTMLDetailsElement) {
    asked.open = true;
    asked.scrollIntoView();
  }
}
openAsked();
addEventListener("hashchange", openAsked);
