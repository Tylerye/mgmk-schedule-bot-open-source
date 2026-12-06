import { state, initData, webApp, words, haptic, today, untilNextMinute, lessonsOf } from "./model.js";
import { startNav, showShell, hasOverlay, redraw, currentTab, invalidateRoot } from "./nav.js";
import { schedule, followNewDay } from "./screens/schedule.js";
import { study } from "./screens/study.js";
import { find, clearDirectory } from "./screens/find.js";
import { profile } from "./screens/profile.js";
import { button, LargeTitle } from "./ui.js";

const status = document.querySelector("#status"), progress = document.querySelector("#progress");
let refreshing = false, foreground = false, notice = "loading";
let renderedData, renderedPending, renderedFlash;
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
  const date = today();
  const prior = state.data?.group.id === result.group.id ? state.data : null;
  const previous = [...(prior?.week.days ?? []), ...(prior?.previousStudyDay ? [prior.previousStudyDay] : [])]
    .filter(day => day.date < date && lessonsOf(day).length).sort((a,b) => b.date.localeCompare(a.date))[0];
  if (previous && !result.week.days.some(day => day.date === previous.date)) result.previousStudyDay = previous;
  state.data = result;
  state.lang = result.lang === "en" ? "en" : "ru";
  void saveCache(result);
}
export function render() {
  document.documentElement.lang = state.lang;
  status.textContent = state.flash || words()[notice] || "";
  status.hidden = !status.textContent;
  progress.hidden = !(state.pending || foreground);
  const all = renderedData !== state.data;
  const changed = all || renderedPending !== state.pending || renderedFlash !== state.flash;
  showShell(Boolean(state.data), {all, sheet:changed, paint:changed});
  renderedData = state.data; renderedPending = state.pending; renderedFlash = state.flash;
  if (!state.data && notice !== "loading" && webApp) {
    const cover = document.querySelector("#content");
    if (notice === "no-group") cover.append(LargeTitle(words().choose));
    cover.append(button(words().close, "primary", () => webApp.close()));
  }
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
    // Each confirmed step is reported at once, so a caller can resume a
    // half-done series without repeating what the server already applied.
    for (const { applied, ...step } of steps) {
      accept(await api("action", { ...step, requestId: requestId() }));
      applied?.();
    }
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
let bootDate, minute, timer, dateRefreshPending = false, paintedDate = today();
async function refresh(quiet = false, rollover = false) {
  if (refreshing || state.pending) return;
  if (!initData || !validAge()) {
    state.data = null; notice = initData ? "reopen" : "test"; render(); return;
  }
  refreshing = true;
  const before = state.data;
  const requestedDate = today();
  if (!quiet) { foreground = true; notice = before ? null : "loading"; render(); }
  try {
    const result = await api("bootstrap");
    if (state.data !== before || state.pending || (quiet && (hasOverlay() || document.activeElement?.matches("textarea,input")))) return;
    if (result.status !== "ready") {
      state.data = null; discardCache(); notice = result.status;
      state.lang = result.lang === "en" ? "en" : "ru";
    } else {
      accept(result); notice = null;
    }
    bootDate = /^\d{4}-\d{2}-\d{2}T/u.test(result.now ?? "") ? result.now.slice(0,10) : requestedDate;
    dateRefreshPending = today() !== bootDate;
  } catch (error) {
    if (state.data !== before || state.pending) return;
    if ([403,404].includes(error.status)) { state.data = null; discardCache(); notice = "test"; }
    else if (!quiet) notice = error.status === 429 ? "busy" : "offline";
    else return;
  } finally {
    foreground = refreshing = false;
    if (!quiet) render();
    if (rollover && bootDate !== requestedDate) dateRefreshPending = true;
  }
  if (quiet) render();
}

startNav({ schedule, study, find, profile });
webApp?.ready(); webApp?.expand();
state.data = await loadCache();
if (state.data) state.lang = state.data.lang;
void refresh();
window.addEventListener("online", () => { if (!hasOverlay()) void refresh(); });
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") tick(true);
});
function tick(visible = false) {
  clearTimeout(timer);
  const stamp = Date.now(), nextMinute = Math.floor(stamp / 60000), date = today();
  if (state.data && bootDate && bootDate !== date) {
    if (!dateRefreshPending) followNewDay(bootDate);
    dateRefreshPending = true;
  }
  const free = !hasOverlay() && !state.pending && !document.activeElement?.matches("textarea,input");
  if (state.data && !validAge()) { state.data = null; discardCache(); notice = "reopen"; render(); }
  else if (state.data && free) {
    if (dateRefreshPending || visible) void refresh(true, dateRefreshPending);
    // Only the timetable changes from minute to minute (the "Now" card, past
    // classes). Study and Search depend on the date, so they are rebuilt only
    // when it changes; rebuilding them every minute made photos blink.
    if (nextMinute !== minute) {
      if (currentTab() !== "schedule") invalidateRoot("schedule");
      if (currentTab() === "schedule" || (paintedDate !== date && ["find","study"].includes(currentTab()))) redraw();
      if (paintedDate !== date) { invalidateRoot("study"); invalidateRoot("find"); paintedDate = date; }
    }
    minute = nextMinute;
  }
  timer = setTimeout(tick, untilNextMinute(stamp));
}
tick();
