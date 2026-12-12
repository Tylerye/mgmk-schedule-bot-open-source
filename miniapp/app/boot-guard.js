// A plain script, older than the app's modules: when an old WebView cannot run
// them, the screen says so instead of "Загружаем расписание…" forever.
// Nothing is sent anywhere; the WebView version is shown to the user only.
(function () {
  var shown = false;
  var sdk = document.getElementById("telegram-sdk");
  if (sdk) sdk.addEventListener("load", function () {
    try { performance.mark("mgmk-sdk-ready"); } catch (e) { /* Optional timing. */ }
  });
  function started() { return document.documentElement.getAttribute("data-started") === "1"; }
  function show(slow) {
    if (shown || started()) return;
    var status = document.getElementById("status");
    if (!status) return;
    shown = true;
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
    setTimeout(function () { show(false); }, 0);
  }, true);
  window.addEventListener("unhandledrejection", function () { setTimeout(function () { show(false); }, 0); });
  setTimeout(function () { show(true); }, 20000);
})();
