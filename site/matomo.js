// Audience measurement on the publisher's own Matomo, without cookies: no
// consent to ask (CNIL's exemption, the IP addresses being shortened by
// Matomo's own settings). The packages' downloads count as such.
var _paq = (window._paq = window._paq || []);
_paq.push(["disableCookies"]);
_paq.push(["addDownloadExtensions", "AppImage"]);
_paq.push(["trackPageView"]);
_paq.push(["enableLinkTracking"]);
(() => {
  const server = "https://matomo.dataetic.fr/";
  _paq.push(["setTrackerUrl", server + "matomo.php"]);
  _paq.push(["setSiteId", "7"]);
  const script = document.createElement("script");
  script.async = true;
  script.src = server + "matomo.js";
  document.head.append(script);
})();
