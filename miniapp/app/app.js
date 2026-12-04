import { state, initData, webApp, words, haptic } from "./model.js";
import { startNav, showShell, hasOverlay, redraw, currentTab } from "./nav.js";
import { home } from "./screens/home.js";
import { schedule } from "./screens/schedule.js";
import { study } from "./screens/study.js";
import { find, clearDirectory } from "./screens/find.js";
import { profile } from "./screens/profile.js";
import { button } from "./ui.js";

const status = document.querySelector("#status"), progress = document.querySelector("#progress");
let refreshing = false, foreground = false, notice = "loading";
export const requestId = () => crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
const authorization = () => "tma " + initData;

export async function api(route, body, { form, raw } = {}) {
  const response = await fetch("./api/" + route + (route === "bootstrap" ? "?v=1" : ""), { method: "POST", cache: "no-store",
    headers: form ? { authorization: authorization() } : { authorization: authorization(), "content-type": "application/json" },
    body: form ?? JSON.stringify(body ?? {}), signal: AbortSignal.timeout(form ? 90000 : 12000) });
  if (!response.ok) throw Object.assign(new Error("api"), { status: response.status });
  return raw ? response : response.json();
}

export function accept(result) {
  if (result?.status !== "ready") throw Object.assign(new Error("status"), { result });
  if (state.data?.group.id !== result.group.id || state.lang !== result.lang) clearDirectory();
  state.data = result;
  state.lang = result.lang === "en" ? "en" : "ru";
  void saveCache(result);
}
export function render() {
  document.documentElement.lang = state.lang;
  status.textContent = state.flash || words()[notice] || "";
  status.hidden = !status.textContent;
  progress.hidden = !(state.pending || foreground);
  showShell(Boolean(state.data));
  if (!state.data && notice !== "loading" && webApp)
    document.querySelector("#content").append(button(words().close, "primary", () => webApp.close()));
}
export function say(text) { state.flash = text; haptic("error"); render(); }
export function fail(error, { badRequest = words().failed, conflict = words().retry } = {}) {
  const status = error?.status;
  state.flash = status === 413 ? words().tooBig : status === 400 ? badRequest : status === 409 ? conflict
    : status === 429 ? words().busy : words().failed;
  haptic("error");
}

// One request at a time, a stable requestId per attempt; the reply is the
// fresh bootstrap, so the screen always shows the server state.
export const act = (body, done, options) => actSeries([body], done, options);

export async function actSeries(steps, done, options) {
  if (state.pending) return;
  state.pending = { action: true };
  state.flash = null;
  render();
  let ok = false;
  try {
    for (const step of steps) accept(await api("action", { ...step, requestId: requestId() }));
    haptic("success");
    ok = true;
  } catch (error) { fail(error, options); }
  finally { state.pending = null; }
  if (ok) await done?.();
  render();
}

const cacheName = "mgmk.app.v1";
const bytes = new TextEncoder();
const base64 = value => btoa(Array.from(new Uint8Array(value), byte => String.fromCharCode(byte)).join(""));
const decode64 = value => Uint8Array.from(atob(value), letter => letter.charCodeAt(0));
const authDate = Number(new URLSearchParams(initData).get("auth_date")) * 1000;
const validAge = () => Number.isFinite(authDate) && Date.now() >= authDate - 300000 && Date.now() <= authDate + 86400000;
const cacheKey = initData && validAge() && crypto.subtle.digest("SHA-256", bytes.encode("mgmk-v1:" + initData))
  .then(hash => crypto.subtle.importKey("raw", hash, "AES-GCM", false, ["encrypt", "decrypt"]));

async function loadCache() {
  if (!cacheKey) return null;
  try {
    try { localStorage.removeItem("mgmk.app.v0"); } catch { /* Old cache only. */ }
    const item = JSON.parse(localStorage.getItem(cacheName));
    if (!item || item.payload.length > 120000) return null;
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decode64(item.iv) }, await cacheKey, decode64(item.payload));
    const value = JSON.parse(new TextDecoder().decode(plain));
    return value.status === "ready" ? value : null;
  } catch { return null; }
}

async function saveCache(value) {
  if (!cacheKey) return;
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const payload = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await cacheKey, bytes.encode(JSON.stringify(value)));
    localStorage.setItem(cacheName, JSON.stringify({ iv: base64(iv), payload: base64(payload) }));
  } catch { /* Storage is optional, including in Telegram Web. */ }
}

function discardCache() {
  try { localStorage.removeItem(cacheName); } catch { /* Storage is optional. */ }
}
async function refresh(quiet = false) {
  if (refreshing || state.pending) return;
  if (!initData || !validAge()) {
    state.data = null; notice = initData ? "reopen" : "test"; render(); return;
  }
  refreshing = true;
  const before = state.data;
  if (!quiet) { foreground = true; notice = before ? null : "loading"; render(); }
  try {
    const result = await api("bootstrap");
    if (state.data !== before || state.pending || (quiet && (hasOverlay() || document.activeElement?.matches("textarea,input")))) return;
    if (result.status !== "ready") {
      state.data = null; discardCache(); notice = result.status;
    } else {
      accept(result); notice = null;
    }
  } catch (error) {
    if (state.data !== before || state.pending) return;
    if ([403,404].includes(error.status)) { state.data = null; discardCache(); notice = "test"; }
    else if (!quiet) notice = error.status === 429 ? "busy" : "offline";
    else return;
  } finally { foreground = refreshing = false; if (!quiet) render(); }
  if (quiet) render();
}

startNav({ home, schedule, study, find, profile });
webApp?.ready(); webApp?.expand();
state.data = await loadCache();
if (state.data) state.lang = state.data.lang;
void refresh();
window.addEventListener("online", () => { if (!hasOverlay()) void refresh(); });
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.data && !hasOverlay()) void refresh(true);
});
window.setInterval(() => {
  if (state.data && !validAge()) { state.data = null; discardCache(); notice = "reopen"; render(); }
  else if (state.data && !hasOverlay() && !state.pending && ["home","schedule"].includes(currentTab())) redraw();
}, 30000);
