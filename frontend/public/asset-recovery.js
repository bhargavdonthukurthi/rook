// A failed entry stylesheet otherwise leaves the application usable but unreadable.
// Retry a same-origin built stylesheet once, bypassing a cached failure.
(function () {
  function showFailure() {
    if (document.getElementById("stylesheet-load-error")) return;
    var message = document.createElement("div");
    message.id = "stylesheet-load-error";
    message.setAttribute("role", "alert");
    message.textContent = "The page styles could not be loaded. Check your connection and reload the page. ";
    var retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "Reload page";
    retry.addEventListener("click", function () { window.location.reload(); });
    message.appendChild(retry);
    (document.body || document.documentElement).prepend(message);
  }

  window.addEventListener("error", function (event) {
    var link = event.target;
    if (!(link instanceof HTMLLinkElement) || link.rel !== "stylesheet") return;
    var url;
    try { url = new URL(link.href, window.location.href); } catch (_) { return; }
    if (url.origin !== window.location.origin || !url.pathname.startsWith("/assets/")) return;
    if (link.dataset.styleRetry === "true") {
      showFailure();
      return;
    }
    var replacement = link.cloneNode();
    replacement.dataset.styleRetry = "true";
    url.searchParams.set("style_retry", String(Date.now()));
    replacement.href = url.href;
    replacement.addEventListener("load", function () { link.remove(); }, { once: true });
    link.after(replacement);
  }, true);
}());
