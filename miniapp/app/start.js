import { initData, state } from "./model.js";

const authDate = Number(new URLSearchParams(initData).get("auth_date")) * 1000;
export const validAge = () => Number.isFinite(authDate) && Date.now() >= authDate - 300000 && Date.now() <= authDate + 86400000;

let ownerTiming = false;
let waitingSummary = null;
export function showLaunchSummary(node) {
  waitingSummary = node;
  node.textContent = launchSummary();
  node.hidden = !node.textContent;
}
const launchTimes = {};
export function launchSummary() {
  if (!ownerTiming || launchTimes.render == null) return "";
  const sdk = performance.getEntriesByName?.("mgmk-sdk-ready")?.[0]?.startTime;
  const ms = value => value == null ? "–" : Math.round(value);
  return "0 → SDK " + ms(sdk) + " · bootstrap " + ms(launchTimes.request) + "–" + ms(launchTimes.bootstrap)
    + (state.lang === "en" ? " · frame " : " · кадр ") + ms(launchTimes.render) + (state.lang === "en" ? " ms" : " мс");
}
export function timing(stage, start, end = performance.now()) {
  if (!ownerTiming) return;
  if (["request", "bootstrap", "render"].includes(stage)) launchTimes[stage] ??= end;
  if (stage === "render" && waitingSummary) showLaunchSummary(waitingSummary);
  try {
    performance.mark("mgmk:" + stage, { startTime: end });
    if (end !== start) console.debug("mgmk", stage, Math.round(end - start), "ms");
  } catch { /* Optional on older WebViews. */ }
}

const authorization = () => "tma " + initData;

export function bootstrapNotice(error) {
  if (error?.status === 429) return "busy";
  if (error?.name === "TimeoutError" || error?.name === "AbortError" || [408, 504].includes(error?.status)) return "timedOut";
  if (error?.status >= 500) return "unavailable";
  return error?.network ? "offline" : "updateFailed";
}

export async function api(route, body, { form, blob, compact, mediaSync, timeout = form ? 90000 : blob ? 45000 : route === "teacher-hw" ? 30000 : 12000 } = {}) {
  const controller = typeof AbortSignal.timeout === "function" ? null : new AbortController();
  const timer = controller && setTimeout(() => controller.abort(), timeout);
  const started = performance.now();
  const sending = route === "media" && performance.now();
  if (form) timing("send", sending, sending);
  try {
    const query = route === "bootstrap" ? "?v=1&lang=" + state.lang + (mediaSync ? "&sync=media" : "")
      : compact ? "?reply=media" : "";
    const response = await fetch("./api/" + route + query, { method: "POST", cache: "no-store",
      headers: form ? { authorization: authorization() } : { authorization: authorization(), "content-type": "application/json" },
      body: form ?? JSON.stringify(body ?? {}), signal: controller?.signal ?? AbortSignal.timeout(timeout) })
      .catch(error => {
        if (error.name === "TypeError" && !controller?.signal.aborted) error.network = true;
        throw error;
      });
    if (!response.ok) {
      const error = Object.assign(new Error("api"), { status: response.status });
      if (response.status === 429) error.retryAfter = Number(response.headers.get("retry-after")) || 60;
      if (((route.startsWith("media") || route === "review-media") && [409, 502].includes(response.status))
        || (route === "teacher-hw" && response.status === 400))
        error.reason = (await response.json().catch(() => null))?.reason;
      throw error;
    }
    const result = await (blob ? response.blob() : response.json());
    if (route === "bootstrap") {
      ownerTiming = response.headers.get("X-Owner-Timing") === "1";
      if (ownerTiming && launchTimes.bootstrap == null) {
        timing("request", 0, started);
        timing("bootstrap", started);
      }
    }
    return result;
  } finally {
    if (controller) clearTimeout(timer);
    if (form) timing("reply", sending);
  }
}

// Executed after the Telegram SDK, while screen modules are still loading.
// Consume the promise once. Handle early rejection before app.js attaches.
let launch = null;
if (initData && validAge() && new URLSearchParams(location.search).get("policy") !== "1") {
  const early = typeof window !== "undefined" && window.takeEarlyBootstrap?.(initData, state.lang);
  launch = early ? early.then(result => {
    ownerTiming = result.owner;
    timing("request", 0, result.started);
    timing("bootstrap", result.started, result.finished);
    return result.data;
  }) : api("bootstrap");
  launch.catch(() => {});
}

export function takeLaunch() {
  const pending = launch;
  launch = null;
  return pending;
}
