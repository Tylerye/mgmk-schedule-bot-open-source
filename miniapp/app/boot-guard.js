// A plain script, older than the app's modules: when an old WebView cannot run
// them, the screen says so instead of "Загружаем расписание…" forever.
// The WebView version is shown to the user only.
(function () {
  // Resolve the palette before the stylesheet and deferred SDK paint the shell.
  var pref;
  try { pref = localStorage.getItem("mgmk.theme"); } catch (e) {}
  function earlyScheme() {
    try {
      var scheme = pref === "dark" || pref === "light" ? pref : (window.Telegram && window.Telegram.WebApp && window.Telegram.WebApp.colorScheme);
      if (!scheme) {
        var params = new URLSearchParams(location.hash.slice(1));
        var bg = JSON.parse(params.get("tgWebAppThemeParams") || "{}").bg_color;
        if (/^#[0-9a-f]{6}$/i.test(bg)) {
          var rgb = bg.slice(1).match(/../g).map(function (v) { return parseInt(v, 16); });
          scheme = Math.sqrt(.299 * rgb[0] * rgb[0] + .587 * rgb[1] * rgb[1] + .114 * rgb[2] * rgb[2]) < 120 ? "dark" : "light";
        }
      }
      if (!scheme) scheme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
      document.documentElement.style.colorScheme = scheme;
      document.documentElement.dataset.scheme = scheme;
    } catch (e) {}
  }
  earlyScheme();
  var shown = false;
  var sdk = document.getElementById("telegram-sdk");
  if (sdk) sdk.addEventListener("load", function () {
    earlyScheme();
    try { performance.mark("mgmk-sdk-ready"); } catch (e) { /* Optional timing. */ }
  });
  function started() { return document.documentElement.getAttribute("data-started") === "1"; }
  // Probe only a failed same-origin module. Offline requests, broken files
  // and ordinary JS errors must not restart an open session.
  var reloading = false;
  window.recoverModule = async function (src) {
    if (reloading) return true;
    try {
      var url = new URL(src, location.href);
      if (url.origin !== location.origin || !/^\/app\/static\/[a-f0-9]{20}\/.*\.m?js$/.test(url.pathname)) return false;
      var response = await fetch(url.href, { method: "HEAD", cache: "no-store" });
      if (response.status !== 404) return false;
      if (reloading) return true;
      var key = "mgmk.module-reload", now = Date.now();
      // Keep the guard across reloads even if the next version is also missing.
      if (now - Number(sessionStorage.getItem(key)) < 60000) return false;
      sessionStorage.setItem(key, String(now));
      var note = document.createElement("aside");
      note.className = "toast";
      note.setAttribute("role", "status");
      note.textContent = /^en/.test(started() ? document.documentElement.lang : navigator.language)
        ? "The app has been updated" : "Приложение обновилось";
      document.body.append(note);
      reloading = true;
      setTimeout(function () { location.reload(); }, 1200);
      return true;
    } catch (ignore) { return false; }
  };
  function painted() { return document.documentElement.getAttribute("data-painted") === "1"; }
  // Release Telegram's native splash even when the deferred SDK is still loading.
  setTimeout(function () {
    if (started()) return;
    var event = "web_app_ready", message = JSON.stringify({ eventType: event, eventData: "" });
    try {
      if (window.TelegramWebviewProxy) window.TelegramWebviewProxy.postEvent(event, JSON.stringify(""));
      else if (window.external && window.external.notify) window.external.notify(message);
      else if (window.parent && window.parent !== window) window.parent.postMessage(message, "*");
    } catch (e) { /* A regular SDK launch can still succeed. */ }
  }, 3000);
  window.retryBoot = function () { show(true, true); };
  function show(slow, force) {
    if (shown || reloading || (!force && painted())) return;
    var status = document.getElementById("status");
    if (!status) return;
    shown = true;
    status.hidden = false;
    if (force) document.documentElement.removeAttribute("data-painted");
    var en = /^en/i.test(navigator.language || "");
    var chrome = /Chrome\/(\d+)/.exec(navigator.userAgent);
    var version = chrome ? (en ? " Your WebView: " : " Сейчас WebView ") + chrome[1] : "";
    status.textContent = slow
      ? (en ? "Loading takes too long. Check the connection and try again." : "Долго грузится. Проверь интернет и попробуй еще раз.") + version
      : (en ? "The app cannot start on this device. Update Telegram and Android System WebView." + version
            : "Приложение не запускается на этом устройстве. Обнови Telegram и Android System WebView." + version);
    var retry = document.createElement("button");
    retry.type = "button";
    retry.className = "primary boot-retry";
    retry.textContent = en ? "Try again" : "Попробовать еще раз";
    retry.onclick = function () { location.reload(); };
    status.parentNode.insertBefore(retry, status.nextSibling);
  }
  window.addEventListener("error", function (e) {
    var target = e.target;
    // Only the app itself counts: a missing image or the Telegram script does not.
    if (target && target !== window && (target.tagName !== "SCRIPT" || /telegram\.org/.test(target.src))) return;
    if (target && target.type === "module" && target.src) {
      window.recoverModule(target.src).then(function (handled) { if (!handled) show(false); });
    } else setTimeout(function () { show(false); }, 0);
  }, true);
  window.addEventListener("unhandledrejection", function () { setTimeout(function () { show(false); }, 0); });
  setTimeout(function () { if (!started()) show(true); }, 12000);
  setTimeout(function () { if (!painted()) show(true); }, 15000);
})();

// Overlap the signed request with the deferred SDK. Never use URL data to
// select local storage, grant access or render a screen. The server verifies
// the signature and the module consumes the response for an exact match.
(function () {
  try {
    if (new URLSearchParams(location.search).get("policy") === "1") {
      document.documentElement.setAttribute("data-policy", "1");
      return;
    }
    if (!location.hash) return;
    var signed = new URLSearchParams(location.hash.slice(1)).get("tgWebAppData");
    if (!signed || signed.length > 16384) return;
    var fields = new URLSearchParams(signed);
    var issued = Number(fields.get("auth_date")) * 1000;
    if (!isFinite(issued) || Date.now() < issued - 300000 || Date.now() > issued + 86400000) return;
    var user = JSON.parse(fields.get("user") || "{}");
    var lang = /^en/.test(user.language_code || "") ? "en" : "ru";
    var started = performance.now();
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 12000);
    var pending = fetch("./api/bootstrap?v=1&lang=" + lang, {
      method: "POST", cache: "no-store", redirect: "error", signal: controller.signal,
      headers: { authorization: "tma " + signed, "content-type": "application/json" }, body: "{}"
    }).then(function (response) {
      if (!response.ok) {
        var error = new Error("api");
        error.status = response.status;
        throw error;
      }
      return response.json().then(function (data) {
        return { data: data, owner: response.headers.get("X-Owner-Timing") === "1",
          started: started, finished: performance.now() };
      });
    }, function (error) {
      if (error.name === "TypeError" && !controller.signal.aborted) error.network = true;
      throw error;
    });
    function clear() { clearTimeout(timer); }
    pending.then(clear, clear);
    window.takeEarlyBootstrap = function (data, language) {
      delete window.takeEarlyBootstrap;
      return data === signed && language === lang ? pending : null;
    };
  } catch (e) { /* SDK-only launch on older clients or malformed fragments. */ }
})();
