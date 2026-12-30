import { hidePast, state, initData, webApp, words, haptic, today, untilNextMinute, lessonsOf } from "./model.js";
import { startNav, showShell, hasOverlay, redraw, currentTab, invalidateRoot, push, setTabs, switchTab } from "./nav.js";
import { schedule, followNewDay } from "./screens/schedule.js";
import { study, openHomeworkDay } from "./screens/study.js";
import { find, clearDirectory, chooseFirstGroup } from "./screens/find.js";
import { profile, renderLegal, releaseHistory } from "./screens/profile.js";
import { ideasScreen } from "./screens/ideas.js";
import { forgetReviewPhotos } from "./screens/reviews.js";
import { button, Card, icon, LargeTitle, make, Screen } from "./ui.js";
import { legalWords } from "./legal.js";
import { drafts } from "./album-drafts.js";
import { recoverAlbums, forgetPhotos, prunePhotos } from "./media.js";
import { forgetDevicePhotos, pruneDevicePhotos } from "./device-photos.js";
import { api as request, bootstrapNotice, takeLaunch, timing, validAge } from "./start.js";
import { applyScheme, snow, tabOrder, winterSeason, previewReady, loadPreview } from "./preview.js";
import { openTeacherApply, TeacherWelcome, teacherGroups, teacherMode, teacherWeek } from "./preview.js";
export { timing };

// Remove only the transient rate warning. A full redraw could discard a form
// or a search in progress. A cold launch still needs a real bootstrap.
export async function api(...args) {
  const result = await request(...args);
  if (state.data && (notice === "busy" || state.flash === words().busy)) {
    if (notice === "busy") notice = null;
    if (state.flash === words().busy) state.flash = null;
    if (!state.flash && !notice) { status.textContent = ""; status.hidden = true; }
  }
  return result;
}

const jsStart = performance.now();
applyScheme();
webApp?.onEvent?.("themeChanged", () => applyScheme());

const status = document.querySelector("#status"), progress = document.querySelector("#progress");
let refreshing = false, foreground = false, notice = "loading", syncing = 0;
let renderedData, renderedPending, renderedFlash;
let consent, consentPolicy = false, cacheGeneration = 0;
const page = new URLSearchParams(location.search);
const policyOnly = page.get("policy") === "1";
let openIdeasOnBootstrap = !policyOnly && page.get("open") === "ideas";
let openIdeasAfterRender = false;
// The bot's "I am a teacher" button opens the request at once (preview).
let openTeacherOnBootstrap = !policyOnly && (page.get("teacher") === "1"
  || webApp?.initDataUnsafe?.start_param === "teacher" || page.get("tgWebAppStartParam") === "teacher");
let openTeacherAfterRender = false;
let openGroups = !policyOnly && page.get("open") === "groups";
let openUpdates = !policyOnly && page.get("open") === "updates", updatesAfterRender = false;
const linkedDate = page.get("homework");
let homeworkLink = !policyOnly && /^\d{4}-\d{2}-\d{2}$/u.test(linkedDate)
  && Number.isFinite(Date.parse(linkedDate)) && new Date(linkedDate).toISOString().slice(0,10) === linkedDate ? linkedDate : null;
let homeworkAfterRender;
export const requestId = () => crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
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
  void pruneDevicePhotos(result.homework);
  prunePhotos(result.homework);
}
// A short note (an error, "too many actions") goes away by itself after a few
// seconds, but never while the user is typing: a redraw would close the keyboard.
let fading = null;
function fadeNote() {
  const note = state.flash || (notice === "busy" && state.data ? notice : null);
  if (!note || fading?.note === note) return;
  clearTimeout(fading?.timer);
  fading = { note, timer: setTimeout(function clear() {
    if (fading?.note !== note) return;
    if (document.activeElement?.matches("textarea,input")) { fading.timer = setTimeout(clear, 3000); return; }
    fading = null;
    if (state.flash === note) state.flash = null;
    else if (notice === note) notice = null;
    else return;
    render();
  }, 6000) };
}
// Preview: the teacher has own tabs; anyone may reorder and hide theirs.
export const tabSet = teacher => teacher ? ["schedule", "groups", "find", "profile"]
  : ["schedule", "study", "find", ...(state.data.ideas ? ["ideas"] : []), "profile"];
function tabLayout() {
  const en = state.lang === "en";
  if (!state.data.preview) return [["schedule", "study", "find", "profile"]];
  const teacher = teacherMode(), { order, hidden } = tabOrder(teacher ? "teacher" : "student", tabSet(teacher));
  // The teacher's week starts loading with the app, not when a tab opens.
  if (teacher) teacherWeek();
  const visible = order.filter(name => !hidden.has(name));
  const labels = teacher ? { groups: en ? "Groups" : "Группы" } : { ideas: en ? "Ideas" : "Идеи" };
  if (teacher || visible.length > 4) labels.schedule = en ? "Classes" : "Пары";
  return [visible, labels];
}
export function render(uploadOnly) {
  document.documentElement.lang = state.lang;
  const preview = Boolean(state.data?.preview || (!state.data && teacherCover));
  if (preview && !previewReady) {
    progress.hidden = false;
    void loadPreview().then(render, () => {
      progress.hidden = true;
      window.retryBoot();
    });
    return;
  }
  document.documentElement.classList.toggle("preview", preview);
  document.documentElement.classList.toggle("winter", preview && winterSeason());
  snow(preview && winterSeason());
  fadeNote();
  const policy = legalWords(state.lang);
  status.textContent = state.flash || (notice === "no-group" && teacherCover ? "" : notice === "deleted" || notice === "deleting" ? policy[notice] : words()[notice]) || "";
  status.hidden = !status.textContent;
  const retry = !state.flash && ["offline", "timedOut", "unavailable", "updateFailed", "busy"].includes(notice);
  if (retry && state.data) status.append(button(words().retryUpdate, "retry-update", () => void refresh()));
  progress.hidden = !(state.pending || state.upload || foreground || syncing);
  const all = renderedData !== state.data;
  const changed = all || renderedPending !== state.pending || renderedFlash !== state.flash;
  if (state.data) setTabs(...tabLayout());
  showShell(Boolean(state.data), {all:all || uploadOnly === true, sheet:changed && uploadOnly !== true, paint:changed || uploadOnly === true});
  if (state.data || notice !== "loading" || policyOnly) document.documentElement.setAttribute("data-painted", "1");
  if (homeworkAfterRender) {
    const date = homeworkAfterRender;
    homeworkAfterRender = null;
    switchTab("study", { root: true, then: () => openHomeworkDay(date) });
  } else if (openTeacherAfterRender) {
    openTeacherAfterRender = false;
    switchTab("profile", { root: true, then: openTeacherApply });
  } else if (openIdeasAfterRender) {
    openIdeasAfterRender = false;
    switchTab("profile", { root: true, then: () => push(ideasScreen) });
  } else if (updatesAfterRender) {
    updatesAfterRender = false;
    switchTab("profile", { root: true, then: () => push(releaseHistory) });
  }
  renderedData = state.data; renderedPending = state.pending; renderedFlash = state.flash;
  if (policyOnly || (!state.data && notice !== "loading" && webApp)) {
    const host = document.querySelector("#content");
    if (retry) {
      status.hidden = true;
      const panel = make("section", null, "retry-panel");
      panel.setAttribute("role", "status");
      panel.append(icon("clock"), make("h2", words()[notice]),
        button(words().retryUpdate, "primary retry-update", () => void refresh()),
        button(words().close, "secondary", () => webApp.close()));
      host.append(panel);
      return;
    }
    const cover = policyOnly || consentPolicy || ["consent", "deleting", "deleted"].includes(notice) || (notice === "no-group" && teacherCover) ? Screen() : host;
    if (cover !== host) host.append(cover);
    if (policyOnly || consentPolicy) {
      if (consentPolicy) cover.append(button(words().back, "secondary", () => { consentPolicy = false; render(); }));
      renderLegal(cover, "privacy");
      return;
    }
    if (notice === "consent" && consent) {
      const actions = make("div", null, "actions consent-actions"), mark = make("div", null, "consent-mark");
      mark.append(icon("gear"));
      cover.classList.add("consent-screen");
      cover.append(mark, LargeTitle(policy.about), Card(...policy.consent.map(line => make("p", line, "doc-line"))), actions);
      actions.append(button(policy.agree, "primary", acceptPrivacy),
        button(policy.privacy.title, "secondary", () => { consentPolicy = true; render(); }));
      for (const control of cover.querySelectorAll("button")) control.disabled = Boolean(syncing);
      return;
    }
    if (notice === "deleting") cover.append(button(policy.remove, "secondary", eraseAccount));
    // Preview: a newcomer picks a role; a teacher sees the request status.
    if (notice === "no-group" && teacherCover) {
      TeacherWelcome(cover, teacherCover.teacher, teacherCover.onboardGroups);
      if (openTeacherOnBootstrap && !teacherCover.teacher) setTimeout(openTeacherApply, 0);
      else if (openGroups && teacherCover.onboardGroups?.length) {
        const groups = teacherCover.onboardGroups;
        setTimeout(() => chooseFirstGroup(groups), 0);
      }
      openGroups = false;
      openTeacherOnBootstrap = false;
      return;
    }
    if (notice === "no-group") cover.append(LargeTitle(words().choose));
    cover.append(button(words().close, "primary", () => webApp.close()));
  }
}
async function acceptPrivacy() {
  if (!consent || syncing) return;
  syncing++; state.flash = ""; render();
  try {
    const result = await api("consent", { version: consent.version });
    consent = null;
    applyBootstrap(result);
  } catch (error) { fail(error); }
  finally { syncing--; render(); }
}

export async function eraseAccount() {
  if (syncing || state.pending) return;
  syncing++;
  state.data = null; state.flash = ""; consent = null; notice = "deleting";
  render();
  try {
    const cleared = clearAccountCache();
    const outcome = await api("delete", { confirm: true });
    await soon(cleared, 1000);
    if (outcome.deleted) notice = "deleted";
  } catch (error) { fail(error); }
  finally { syncing--; render(); }
}
export function say(text) { state.flash = text; haptic("error"); render(); }
export async function syncAttachments(onRefresh, mediaSync = false) {
  const before = state.data;
  try {
    const result = await api("bootstrap", null, mediaSync ? { mediaSync, timeout: 5000 } : {});
    if (state.data === before) {
      applyBootstrap(result);
      onRefresh?.();
    }
  } catch (error) {
    if (state.data === before && [403,404].includes(error?.status)) {
      state.data = null; discardCache(); notice = "test";
    }
  }
}
export async function refreshAttachmentConflict(onRefresh) {
  await syncAttachments(onRefresh);
  say(words().retry);
}
export function fail(error, { badRequest = words().failed, conflict = words().retry } = {}) {
  const status = error?.status;
  state.flash = status === 413 ? words().tooBig : status === 400 ? badRequest : status === 409 ? conflict
    : status === 429 ? words().busy : words().failed;
  haptic("error");
}

// One request at a time, a stable requestId per attempt; the reply is the
// fresh bootstrap, so the screen always shows the server state.
// Requests run strictly one after another through this chain.
let queue = Promise.resolve();
function exclusive(run) {
  const result = queue.then(run);
  queue = result.catch(() => {});
  return result;
}
export const settled = () => queue;
export const act = (body, done, options) => options?.background ? actBackground(body, done, options) : actSeries([body], done, options);

// A quick change the screen has already shown (a done mark, a switch): the
// app stays usable while the server confirms it; a failure calls `undo` and
// the server state is shown again.
function actBackground(body, done, { undo, ...options }) {
  syncing++;
  // Clearing an empty notice would redraw the screen from the old data and
  // undo what the user just saw change.
  if (state.flash) state.flash = null;
  render();
  return exclusive(async () => {
    try {
      accept(readyView(await api("action", { ...body, requestId: requestId() })));
      await done?.();
    } catch (error) { undo?.(); fail(error, options); }
    finally { syncing--; render(); }
  });
}

export async function actSeries(steps, done, options) {
  if (state.pending) return;
  state.pending = { action: true };
  state.flash = null;
  render();
  let ok = false;
  let action;
  await exclusive(async () => {
    try {
      // Each confirmed step is reported at once, so a caller can resume a
      // half-done series without repeating what the server already applied.
      for (const { applied, ...step } of steps) {
        // A step may bring its own requestId, kept across retries, so a reply
        // lost on the way never applies the same change twice.
        action = step.action;
        accept(await api("action", { requestId: requestId(), ...step }));
        applied?.();
      }
      haptic("success");
      ok = true;
    } catch (error) {
      if (error?.status === 409 && action?.startsWith("hw:dropmedia:")) await refreshAttachmentConflict(options?.onConflict);
      else fail(error, options);
    }
    finally { state.pending = null; }
  });
  if (ok) await done?.();
  render();
}

// The last answer is kept on this device, so the app opens at once with it and
// refreshes in the background. The AES key is created here, cannot be
// exported and stays in IndexedDB; the record is bound to the Telegram account
// that saved it. A refused launch (403/404) or another status wipes it.
const cacheName = "mgmk.app.v2", cacheDays = 14;
const bytes = new TextEncoder();
const base64 = value => btoa(Array.from(new Uint8Array(value), byte => String.fromCharCode(byte)).join(""));
const decode64 = value => Uint8Array.from(atob(value), letter => letter.charCodeAt(0));
const viewer = String(webApp?.initDataUnsafe?.user?.id ?? "");
const bound = () => ({ additionalData: bytes.encode("mgmk-v2:" + viewer) });
function keyStore(run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("mgmk", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("keys");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction("keys", "readwrite"), request = run(tx.objectStore("keys"));
      tx.oncomplete = () => { db.close(); resolve(request.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}
async function deviceKey() {
  const saved = await keyStore(store => store.get("cache"));
  if (saved instanceof CryptoKey) return saved;
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  await keyStore(store => store.put(key, "cache"));
  return key;
}
// A WebView that never answers IndexedDB must not hold the start.
const soon = (promise, ms) => Promise.race([promise, new Promise(resolve => setTimeout(resolve, ms, null))]);
let cacheKey = !policyOnly && initData && /^\d+$/u.test(viewer) && validAge() ? deviceKey().catch(() => null) : null;

// Older offline snapshots encoded the withdrawn interval as a named break.
function restoreSchedule(value) {
  for (const day of [...(value.week?.days ?? []), value.previousStudyDay]) {
    if (day?.events) day.events = day.events.filter(event => !(event.type === "break"
      && event.start === "08:10" && event.end === "08:15"));
  }
  return value;
}

async function loadCache() {
  if (!cacheKey) return null;
  try {
    try { localStorage.removeItem("mgmk.app.v0"); localStorage.removeItem("mgmk.app.v1"); } catch { /* Old caches only. */ }
    const item = JSON.parse(localStorage.getItem(cacheName));
    const key = await soon(cacheKey, 800);
    if (!key || !item || item.payload.length > 120000) return null;
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decode64(item.iv), ...bound() }, key, decode64(item.payload));
    const { at, value } = JSON.parse(new TextDecoder().decode(plain));
    return value?.status === "ready" && Date.now() - at < cacheDays * 86400000 ? restoreSchedule(value) : null;
  } catch { return null; }
}

async function saveCache(value) {
  if (!cacheKey) return;
  const generation = cacheGeneration;
  try {
    const key = await cacheKey;
    if (!key) return;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const payload = await crypto.subtle.encrypt({ name: "AES-GCM", iv, ...bound() }, key, bytes.encode(JSON.stringify({ at: Date.now(), value })));
    if (generation !== cacheGeneration) return;
    localStorage.setItem(cacheName, JSON.stringify({ iv: base64(iv), payload: base64(payload) }));
  } catch { /* Storage is optional, including in Telegram Web. */ }
}

function discardCache() {
  cacheGeneration++;
  try { localStorage.removeItem(cacheName); } catch { /* Storage is optional. */ }
  void forgetDevicePhotos();
}
async function clearAccountCache() {
  await drafts(true);
  discardCache();
  clearDirectory();
  forgetPhotos();
  forgetReviewPhotos();
  const key = cacheKey;
  cacheKey = null;
  try {
    for (const name of Object.keys(localStorage)) {
      if (name === "mgmk.teacher.notice." + viewer) localStorage.removeItem(name);
      if (name.startsWith("mgmk.split." + viewer + ".") || name.startsWith("mgmk.directory." + viewer + ".")
        || name.startsWith("mgmk.directory.v2.") || name.startsWith("mgmk.detail.") || name === "homework_reminder_v1." + viewer
        || name === "mgmk.release.v3.1." + viewer || ["mgmk.app.v0","mgmk.app.v1","mgmk.motion","mgmk.demo.now","mgmk.ideas.notice","mgmk.theme","mgmk.snow","mgmk.scene","mgmk.sceneChoice","mgmk.tabs.student","mgmk.tabs.teacher","mgmk.hint.task","mgmk.preview.seen","mgmk.teacher.week","mgmk.teacher.list","mgmk.teacher.groups","mgmk.thw.done","mgmk.thw.hidden"].includes(name))
        localStorage.removeItem(name);
    }
  } catch { /* Storage is optional. */ }
  await Promise.all([
    forgetDevicePhotos(),
    soon((async () => { await key; await keyStore(store => store.delete("cache")); })().catch(() => {}), 800),
  ]);
}
export function acceptBootstrap(result) { applyBootstrap(result); render(); }
function applyBootstrap(result) {
  result = readyView(result);
  teacherCover = result.status === "no-group" && result.preview ? result : null;
  if (result.status === "ready") {
    accept(result); notice = null;
    void recoverAlbums();
    homeworkAfterRender = typeof result.settings?.remind === "boolean" ? homeworkLink : null;
    homeworkLink = null;
    openIdeasAfterRender = !homeworkAfterRender && openIdeasOnBootstrap && Boolean(state.data.ideas);
    openIdeasOnBootstrap = false;
    openTeacherAfterRender = openTeacherOnBootstrap && Boolean(state.data.preview) && !state.data.teacher;
    openTeacherOnBootstrap = false;
    updatesAfterRender = openUpdates;
    openUpdates = openGroups = false;
  } else {
    state.data = null; discardCache(); notice = result.status;
    if (notice === "consent") {
      consent = result;
      if (!result.existing) void clearAccountCache();
    } else if (notice === "deleting" || notice === "no-user") void clearAccountCache();
    state.lang = result.lang === "en" ? "en" : "ru";
  }
}
// A confirmed teacher without a student group still gets the teacher tabs.
const teacherOnly = result => result.status === "no-group" && result.preview && result.teacher?.status === "approved";
const readyView = result => teacherOnly(result)
  ? { ...result, status: "ready", group: { id: "", label: "" }, homework: [], subjects: [], mediaLimits: {}, settings: null, week: { days: [] } }
  : result;
// Server time changes on every request. The previous study day is carried
// locally for homework navigation and is not part of the server payload.
function sameView(before, result) {
  const content = ({ now, previousStudyDay, ...view }) => JSON.stringify(view);
  return before?.status === "ready" && content(before) === content(readyView(result));
}
let teacherCover = null;
let retryRefreshAt = 0;
let bootDate, minute, timer, dateRefreshPending = false, paintedDate = today();
async function refresh(quiet = false, rollover = false) {
  if (quiet && Date.now() < retryRefreshAt) return;
  if (policyOnly || consent || notice === "deleted" || notice === "deleting" || refreshing || state.pending || state.upload || syncing) return;
  if (!initData || !validAge()) {
    state.data = null; notice = initData ? "reopen" : "test"; render(); return;
  }
  refreshing = true;
  const before = state.data;
  const requestedDate = today();
  if (!quiet) { foreground = true; notice = before ? null : "loading"; render(); }
  const launch = takeLaunch();
  try {
    const result = await (launch ?? api("bootstrap"));
    retryRefreshAt = 0;
    if (launch) {
      const html = performance.getEntriesByType?.("navigation")[0]?.responseStart || 0;
      timing("html", 0, html);
      timing("js", html, jsStart);
    }
    if (state.data !== before || state.pending || state.upload || syncing || (quiet && (hasOverlay() || document.activeElement?.matches("textarea,input")))) return;
    const received = performance.now();
    if (!quiet) minute = Math.floor(Date.now() / 60000);
    bootDate = /^\d{4}-\d{2}-\d{2}T/u.test(result.now ?? "") ? result.now.slice(0,10) : requestedDate;
    dateRefreshPending = today() !== bootDate;
    if (quiet && !notice && !rollover && sameView(before, result)) {
      if (teacherMode()) teacherWeek();
      void recoverAlbums();
      return;
    }
    applyBootstrap(result);
    if (!quiet) requestAnimationFrame(() => timing("render", received));
  } catch (error) {
    if (state.data !== before || state.pending || state.upload || syncing) return;
    if ([403,404].includes(error.status)) { state.data = null; discardCache(); notice = error.status === 403 ? "reopen" : "test"; }
    else {
      const next = bootstrapNotice(error);
      if (next === "busy") retryRefreshAt = Date.now() + 60000;
      if (quiet && (notice === next || hasOverlay() || document.activeElement?.matches("textarea,input"))) return;
      notice = next;
    }
  } finally {
    foreground = refreshing = false;
    if (!quiet) render();
    if (rollover && bootDate !== requestedDate) dateRefreshPending = true;
  }
  if (quiet) render();
}

// While the sheet opens or expands, Telegram sends unstable, smaller heights.
// Keep the full WebView height then, so no part of the screen stays empty.
// A stable smaller viewport (keyboard, half-open sheet) still shrinks the page.
export function trackViewport(app, root = document.documentElement, view = window) {
  let moving = true;
  const apply = () => {
    const full = view.innerHeight;
    const stable = app?.viewportStableHeight;
    const height = !moving && stable > 0 ? Math.min(full, stable) : full;
    if (height > 0) root.style.setProperty("--app-height", Math.round(height) + "px");
  };
  app?.onEvent?.("viewportChanged", event => { moving = !event?.isStateStable; apply(); });
  view.addEventListener("resize", apply);
  // Before the first viewportChanged the sheet may still be sliding in.
  setTimeout(() => { moving = false; apply(); }, 1200);
  apply();
}

startNav({ schedule, study, find, profile, groups: parent => teacherGroups(parent), ideas: parent => ideasScreen(parent, true) });
// The modules ran. The guard still waits for the first screen.
document.documentElement.dataset.started = "1";
if (policyOnly) {
  state.lang = page.get("lang") === "en" ? "en" : "ru";
  notice = null; render();
} else {
  trackViewport(webApp);
  webApp?.ready(); webApp?.expand();
  // No top-level await: WebView 87 cannot parse it, and the guard would stop the app.
  void loadCache().then(cached => {
    if (cached && !state.data) { state.data = cached; state.lang = cached.lang; }
    void refresh();
  });
}
window.addEventListener("online", () => { if (notice === "offline" && !hasOverlay()) void refresh(); });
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
      if (currentTab() === "groups" && state.teacherGroup && teacherMode() && document.visibilityState === "visible") redraw();
      if (currentTab() !== "schedule") invalidateRoot("schedule");
      if (currentTab() === "schedule" || (paintedDate !== date && ["find","study"].includes(currentTab()))) redraw({ clock: currentTab() === "schedule" && hidePast() });
      if (paintedDate !== date) { invalidateRoot("study"); invalidateRoot("find"); paintedDate = date; }
    }
    minute = nextMinute;
  }
  timer = setTimeout(tick, untilNextMinute(stamp));
}
tick();
