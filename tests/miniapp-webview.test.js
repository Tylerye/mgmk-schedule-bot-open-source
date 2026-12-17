import assert from "node:assert/strict";
import { readdir, readFile, mkdtemp, rm } from "node:fs/promises";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildMiniApp } from "../scripts/build-miniapp.js";
import { runInNewContext } from "node:vm";
import { transform } from "esbuild";

const app = new URL("../miniapp/app/", import.meta.url);
const bootSource = await readFile(new URL("boot-guard.js", app), "utf8");

test("offline startup removes the old morning interval but keeps the lesson and its break", async () => {
  const source = await readFile(new URL("app.js", app), "utf8");
  const restore = runInNewContext(source.slice(source.indexOf("function restoreSchedule"), source.indexOf("async function loadCache")) + "restoreSchedule");
  const events = [{ type: "break", start: "08:10", end: "08:15" },
    { type: "lesson", start: "08:15", end: "08:55" }, { type: "break", start: "08:55", end: "09:00" }];
  const data = restore({ week: { days: [{ events }] }, previousStudyDay: { events } });
  for (const day of [...data.week.days, data.previousStudyDay]) assert.deepEqual(day.events, events.slice(1));
});

test("search rate limit is local to the failed block and successful calls remove the warning", async () => {
  const main = await readFile(new URL("app.js", app), "utf8");
  const find = await readFile(new URL("screens/find.js", app), "utf8");
  const status = {}, calls = [];
  let now = 0;
  const lookup = runInNewContext(main.slice(main.indexOf("export async function api"), main.indexOf("const jsStart")).replace("export ", "")
    + "let notice='busy';\n" + find.slice(find.indexOf("const cooldowns"), find.indexOf("const kinds")) + "lookup", {
    state: { data: {} }, status, words: () => ({ busy: "busy" }), Date: { now: () => now },
    request: async (_, { kind }) => {
      calls.push(kind);
      if (kind === "room" && now < 60000) throw Object.assign(Error(), { status: 429 });
      return kind;
    },
  });
  await assert.rejects(lookup({ kind: "room" }), { status: 429 });
  now = 59999;
  await assert.rejects(lookup({ kind: "room" }), { status: 429 });
  assert.equal(await lookup({ kind: "teacher" }), "teacher");
  assert.equal(status.hidden, true);
  now++;
  assert.equal(await lookup({ kind: "room" }), "room");
  assert.deepEqual(calls, ["room", "teacher", "room"]);
});

test("bootstrap distinguishes fetch, deadline, HTTP and response errors", async () => {
  const source = (await readFile(new URL("start.js", app), "utf8")).replace(/^import .*$/gmu, "").replaceAll("export ", "");
  let request;
  const { api, bootstrapNotice } = runInNewContext(source + "\n({api, bootstrapNotice})", {
    URLSearchParams, initData: "", state: {lang: "ru"}, AbortSignal, performance, fetch: async () => request(),
  });
  for (const [fail, expected] of [
    [() => { throw new TypeError("fetch failed"); }, "offline"],
    [() => { throw new DOMException("abort", "AbortError"); }, "timedOut"],
    [() => { throw new DOMException("slow", "TimeoutError"); }, "timedOut"],
    [() => new Response("", {status: 503}), "unavailable"],
    [() => new Response("", {status: 429}), "busy"],
    [() => new Response("broken json"), "updateFailed"],
  ]) {
    request = fail;
    await assert.rejects(api("bootstrap"), error => bootstrapNotice(error) === expected);
  }
  assert.equal(bootstrapNotice(new TypeError("view")), "updateFailed");
});

test("a download cooldown respects Retry-After and reopening does not start another request", async () => {
  const start = (await readFile(new URL("start.js", app), "utf8")).replace(/^import .*$/gmu, "").replaceAll("export ", "");
  const media = await readFile(new URL("media.js", app), "utf8");
  let now = 1000;
  const calls = [];
  const download = runInNewContext(start + "\nlet quietUntil = 0;\n"
    + media.slice(media.indexOf("async function download("), media.indexOf("const memoryPhotoKey")) + "download", {
    URLSearchParams, initData: "", state: { lang: "ru" }, AbortSignal, performance, Date: { now: () => now },
    fetch: async url => {
      calls.push(url);
      return calls.length === 1 ? new Response("", { status: 429, headers: { "retry-after": "70" } })
        : new Response("photo");
    },
  });
  await assert.rejects(download("thumbs", {}, { blob: true }), { status: 429, retryAfter: 70 });
  now += 69999;
  await assert.rejects(download("file", {}, { blob: true }), { status: 429 });
  now++;
  assert.equal(await (await download("file", {}, { blob: true })).text(), "photo");
  assert.deepEqual(calls, ["./api/thumbs", "./api/file"]);
});

test("returning to an unchanged view ignores only server time and local study history", async () => {
  const source = await readFile(new URL("app.js", app), "utf8");
  const same = runInNewContext(source.slice(source.indexOf("const teacherOnly ="), source.indexOf("let teacherCover =")) + "\nsameView");
  const a = { status:"ready", now:"12:01", week:{days:[]}, homework:[], previousStudyDay:{date:"2026-12-12"} };
  const b = { status:"ready", now:"12:02", week:{days:[]}, homework:[] };
  assert.ok(same(a,b));
  assert.ok(!same(a,{...b, homework:[{id:1}]}));
  assert.ok(!same(a,{...b, teacher:{status:"rejected"}}));
  assert.ok(!same(a,{status:"consent"}));
});

test("only teacher homework gets 30 seconds in the legacy WebView timer path", async () => {
  const script = (await readFile(new URL("start.js", app), "utf8")).replace(/^import .*$/gmu, "").replaceAll("export ", "");
  const waits = [];
  const api = runInNewContext(script + "\napi", {
    state: { lang: "ru" }, initData: "", location: { search: "" }, URLSearchParams, performance, AbortSignal: {}, AbortController,
    setTimeout(fn, ms) { waits.push(ms); return 1; }, clearTimeout() {},
    fetch: async (_, init) => JSON.parse(init.body).op === "edit" ? Response.json({ reason: "date" }, { status: 400 }) : Response.json({ ok: true }),
  });
  await api("teacher-hw", { op: "add" });
  await api("directory", {});
  assert.deepEqual(waits, [30000, 12000]);
  await assert.rejects(api("teacher-hw", { op: "edit" }), { status: 400, reason: "date" });
});

test("launch starts one signed bootstrap before screens, never for policy or expired sessions", async () => {
  const html = await readFile(new URL("index.html", app), "utf8");
  assert.match(html, /telegram-web-app\.js[\s\S]*type="module" src="\.\/start\.js"[\s\S]*type="module" src="\.\/app\.js"/u);
  const script = (await readFile(new URL("start.js", app), "utf8")).replace(/^import .*$/gmu, "").replaceAll("export ", "");
  const launch = (search, initData, owner = false) => {
    const calls = [];
    const take = runInNewContext(script + "\n({takeLaunch, launchSummary, showLaunchSummary, timing})", {
      state: { lang: "ru" }, initData, location: { search }, URLSearchParams, performance, AbortSignal,
      async fetch(url, options) {
        calls.push([url, options.headers.authorization]);
        return Response.json({ status: "ready" }, { headers: { "X-Owner-Timing": owner ? "1" : "0" } });
      },
    });
    return { calls, take: take.takeLaunch, ...take };
  };
  const fresh = "auth_date=" + Math.floor(Date.now()/1000);
  for (const skip of [launch("?policy=1", fresh), launch("", ""), launch("", "auth_date=1")]) {
    assert.equal(skip.calls.length, 0);
    assert.equal(skip.take(), null);
  }
  const open = launch("", fresh);
  assert.deepEqual(open.calls, [["./api/bootstrap?v=1&lang=ru", "tma " + fresh]]);
  assert.equal((await open.take()).status, "ready");
  assert.equal(open.take(), null);
  open.timing("render", 0);
  assert.equal(open.launchSummary(), "");
  const admin = launch("", fresh, true);
  await admin.take();
  const node = {};
  admin.showLaunchSummary(node);
  assert.equal(node.hidden, true);
  admin.timing("render", 0);
  assert.equal(node.hidden, false);
  assert.equal(node.textContent, admin.launchSummary());
  assert.match(admin.launchSummary(), /SDK .*bootstrap .*кадр .*мс/u);
});

function bootFixture(alreadyStarted = false, painted = alreadyStarted) {
  const handlers = {}, timers = [];
  let inserted, reloads = 0;
  const status = { textContent: "Загружаем расписание…", parentNode: {
    insertBefore(button) { inserted = button; },
  } };
  const window = { addEventListener(name, callback) { handlers[name] = callback; } };
  runInNewContext(bootSource, {
    window, navigator: { language: "ru", userAgent: "Chrome/87.0" },
    document: {
      documentElement: { getAttribute: key => (key === "data-painted" ? painted : alreadyStarted) ? "1" : null },
      getElementById: id => id === "status" ? status : null,
      createElement: () => ({}),
    },
    setTimeout(callback, delay) { timers.push({ callback, delay }); },
    location: { reload() { reloads++; } },
  });
  return { handlers, timers, status, window, button: () => inserted, reloads: () => reloads };
}

test("the boot guard reports module failures and lets the user retry", () => {
  const boot = bootFixture();
  boot.handlers.error({ target: { tagName: "IMG" } });
  boot.handlers.error({ target: { tagName: "SCRIPT", src: "https://telegram.org/js/telegram-web-app.js" } });
  assert.equal(boot.timers.length, 3);
  boot.handlers.error({ target: { tagName: "SCRIPT", src: "./app.js" } });
  boot.timers.find(timer => timer.delay === 0).callback();
  assert.match(boot.status.textContent, /WebView 87/u);
  assert.equal(boot.button().textContent, "Попробовать еще раз");
  boot.button().onclick();
  assert.equal(boot.reloads(), 1);
});

test("the boot guard reports a slow start and is quiet after navigation starts", () => {
  const hanging = bootFixture(true, false);
  hanging.timers.find(t => t.delay === 15000).callback();
  hanging.button().onclick();
  assert.equal(hanging.reloads(), 1);
  const slow = bootFixture();
  const events = [];
  slow.window.TelegramWebviewProxy = { postEvent: (...args) => events.push(args) };
  slow.timers.find(t => t.delay === 3000).callback();
  assert.deepEqual(events, [["web_app_ready", JSON.stringify("")]]);
  slow.timers.find(timer => timer.delay === 12000).callback();
  assert.match(slow.status.textContent, /Долго грузится.*WebView 87/u);

  const ready = bootFixture(true);
  ready.handlers.error({ target: ready.window });
  ready.handlers.unhandledrejection();
  for (const timer of ready.timers) timer.callback();
  assert.equal(ready.button(), undefined);
  assert.equal(ready.status.textContent, "Загружаем расписание…");
});

test("homework and ideas links open once after the first eligible ready bootstrap", async () => {
  const source = await readFile(new URL("app.js", app), "utf8");
  const part = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));
  const script = [
    part("const page = ", "export const requestId"),
    part("export function render(", "async function acceptPrivacy").replace("export ", ""),
    part("function applyBootstrap(", "let bootDate,"),
    "({ render, applyBootstrap })",
  ].join("\n");
  const launch = (search, webApp = null) => {
    const calls = [], ideasScreen = () => {}, state = { data: null, lang: "ru" };
    const releaseHistory = () => {};
    const document = { documentElement: { setAttribute() {}, classList: { toggle() {} } }, querySelector: () => ({ append() {} }) };
    const handlers = runInNewContext(script, {
      URLSearchParams, location: { search }, state, document, ideasScreen, snow() {}, winterSeason: () => false,
      setTabs() {}, tabLayout: () => [[]], openTeacherApply() { calls.push("teacher"); },
      TeacherWelcome() {}, chooseFirstGroup(groups) { calls.push(groups[0].id); },
      setTimeout(fn) { fn(); }, releaseHistory,
      notice: "loading", syncing: 0, foreground: false, consentPolicy: false, renderedData: undefined,
      renderedPending: undefined, renderedFlash: undefined, status: {}, progress: {}, webApp,
      previewReady: true, recoverAlbums() {}, accept: result => { state.data = result; }, words: () => ({}), legalWords: () => ({}),
      fadeNote() {}, discardCache() {}, Screen: () => ({}), renderLegal() {},
      showShell: ready => calls.push(ready ? "ready" : "waiting"),
      switchTab: (name, { root, then }) => { assert.equal(root, true); calls.push(name); then(); },
      openHomeworkDay: date => calls.push(date),
      push: screen => { if (screen === releaseHistory) calls.push("updates");
        else { assert.equal(screen, ideasScreen); calls.push("ideas"); } },
    });
    return { ...handlers, calls, state };
  };
  const reminder = launch("?homework=2026-12-15");
  for (let i=0; i<2; i++) {
    reminder.applyBootstrap({ status: "ready", settings: { remind: false } });
    reminder.render();
  }
  assert.deepEqual(reminder.calls, ["ready","study","2026-12-15","ready"]);
  const wall = launch("?open=ideas");
  wall.applyBootstrap({ status: "consent", existing: true, lang: "ru" });
  wall.render();
  wall.state.data = { status: "ready", ideas: true }; // Cached ready data cannot consume the link.
  wall.render();
  wall.applyBootstrap({ status: "ready", ideas: true });
  wall.render();
  wall.applyBootstrap({ status: "ready", ideas: true });
  wall.render();
  assert.deepEqual(wall.calls, ["waiting", "ready", "ready", "profile", "ideas", "ready"]);
  const disabled = launch("?open=ideas");
  disabled.applyBootstrap({ status: "ready" });
  disabled.render();
  disabled.applyBootstrap({ status: "ready", ideas: true });
  disabled.render();
  assert.deepEqual(disabled.calls, ["ready", "ready"]);
  const news = launch("?open=updates");
  for (let i=0;i<2;i++) { news.applyBootstrap({ status: "ready" }); news.render(); }
  assert.deepEqual(news.calls, ["ready","profile","updates","ready"]);
  for (const [search, expected] of [["?open=groups","8CA"],["?teacher=1","teacher"],["","teacher"]]) {
    const welcome = launch(search, { initDataUnsafe: { start_param: search ? "" : "teacher" } });
    welcome.applyBootstrap({ status:"no-group", preview:true, onboardGroups:[{ id:"8CA" }] });
    welcome.render(); welcome.render();
    assert.deepEqual(welcome.calls, ["waiting",expected,"waiting"]);
  }
  for (const search of ["", "?open=profile"]) {
    const ordinary = launch(search);
    ordinary.applyBootstrap({ status: "ready", ideas: true });
    ordinary.render();
    assert.deepEqual(ordinary.calls, ["ready"]);
  }
});

test("first-party UI avoids newer WebView APIs and moves the glider with --i", async () => {
  const files = await readdir(app, { recursive: true });
  for (const file of files.filter(name => /\.js$/u.test(name) && !/^vendor[/\\]/u.test(name))) {
    const source = await readFile(new URL(file.replaceAll("\\", "/"), app), "utf8");
    assert.doesNotMatch(source, /\.at\(|\bObject\.hasOwn\(|\bstructuredClone\(/u, file);
    // The app ships these modules directly. Any required transform would
    // therefore be missing on the oldest supported client.
    // Both constructs parse in 87. Avoid the optional-call spread pattern
    // that triggered the Chromium bug behind esbuild's stricter target.
    assert.doesNotMatch(source, /\?\.\([^()\n]*[\s,(]\.\.\./u, file);
    const supported = { "optional-chain": true, "regexp-unicode-property-escapes": true };
    const [current, webView] = await Promise.all(["esnext", ["es2021", "chrome87"]].map(target =>
      transform(source, { loader: "js", target, supported, sourcefile: file })));
    assert.ok(current.code === webView.code, `WebView 87 requires transforming ${file}`);
    if (file !== "start.js") assert.doesNotMatch(source, /AbortSignal\.timeout/u, file);
    else assert.match(source, /typeof AbortSignal\.timeout === "function" \? null : new AbortController\(\)/u);
  }
  const css = await readFile(new URL("app.css", app), "utf8");
  assert.doesNotMatch(css, /(?:[;{]|^)\s*translate\s*:/mu);
  assert.match(css, /height:100vh;\s*height:100dvh; height:var\(--app-height,100dvh\)/u);
  // "Дальше · 09:10" sits on the amber card: it takes the card's dark text,
  // not the global grey hint color of <small>.
  assert.match(css, /\.now-kicker \{[^}]*color:inherit/u);
  const nav = await readFile(new URL("nav.js", app), "utf8");
  const position = nav.slice(nav.indexOf("function position("), nav.indexOf("// Tabs switch"));
  const properties = new Map();
  runInNewContext(position + "\nposition(2);", {
    at: 0, glider: { style: { setProperty: (name, value) => properties.set(name, value) } },
  });
  assert.equal(properties.get("--i"), 2);
});

test("the HTML and all static dependencies use one immutable version, including lazy imports", async t => {
  const out = await mkdtemp(join(tmpdir(), "schedule-static-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await buildMiniApp(out);
  const html = await readFile(join(out, "app/index.html"), "utf8");
  const prefix = html.match(/static\/[a-f0-9]{20}\//u)?.[0];
  assert.ok(prefix);
  assert.ok([...html.matchAll(/rel="modulepreload"/gu)].length <= 8);
  assert.doesNotMatch(html, /pdf-preview|pdf\.min|release-data/u);
  const base = "https://example.invalid/app/";
  const check = async url => {
    assert.ok(url.href.startsWith(base + prefix), url.href);
    await readFile(join(out, "app", url.href.slice(base.length)));
  };
  for (const [, path] of html.matchAll(/(?:src|href)="(\.\/[^"]+)"/gu)) await check(new URL(path, base));
  const root = join(out, "app", prefix);
  for (const file of await readdir(root, { recursive: true })) {
    if (!/\.(?:css|js)$/u.test(file)) continue;
    const source = await readFile(join(root, file), "utf8");
    for (const [, path] of source.matchAll(/(?:from |import\(|url\(|new URL\()["']?(\.\.?\/[^"' )]+\.(?:m?js|woff2))/gu))
      await check(new URL(path, base + prefix + file.replaceAll("\\", "/")));
  }
  const headers = await readFile(join(out, "_headers"), "utf8");
  assert.match(headers, /\/app\/\r?\n +Cache-Control: no-cache/u);
  assert.match(headers, /\/app\/static\/\*\r?\n +Cache-Control: public, max-age=31536000, immutable/u);
});

test("the early signed request overlaps SDK loading and can be consumed only once for the same identity", async () => {
  const fresh = "auth_date="+Math.floor(Date.now()/1000)+"&user="+encodeURIComponent(JSON.stringify({language_code:"en"}));
  function launch(data, search="") {
    const calls = [];
    const window = { addEventListener() {} };
    const flags = {};
    runInNewContext(bootSource, { window, document: { getElementById(){}, documentElement: { setAttribute(k,v) { flags[k]=v; } } }, setTimeout(){}, clearTimeout(){},
      location:{ hash:"#tgWebAppData="+encodeURIComponent(data), search }, URLSearchParams, performance, AbortController,
      async fetch(url,options) {
        calls.push([url,options.headers.authorization]);
        return Response.json({status:"ready"});
      } });
    return {window,calls,flags};
  }
  const policy = launch(fresh,"?policy=1&lang=ru");
  assert.equal(policy.calls.length,0);
  assert.equal(policy.flags["data-policy"],"1");
  assert.equal(launch(fresh).flags["data-policy"],undefined);
  assert.equal(launch("auth_date=1").calls.length,0);
  const {window,calls} = launch(fresh);
  assert.deepEqual(calls,[["./api/bootstrap?v=1&lang=en","tma "+fresh]]);
  assert.equal((await window.takeEarlyBootstrap(fresh,"en")).data.status,"ready");
  assert.equal(window.takeEarlyBootstrap,undefined);
  assert.equal(launch(fresh).window.takeEarlyBootstrap("other","en"),null);
});

test("a missing versioned module restarts once, never on an ordinary file error or a second boot", async () => {
  const messages = [], storage = new Map(), timers = [];
  let reloads = 0, status = 200;
  function boot() {
    const window = { addEventListener() {} };
    runInNewContext(bootSource, {
      URL, window, navigator: { language: "ru" },
      location: { href: "https://example.invalid/app/", origin: "https://example.invalid", reload() { reloads++; } },
      document: { documentElement: { getAttribute: () => "1", lang: "ru" }, getElementById() {},
        createElement: () => ({ setAttribute() {} }), body: { append: el => messages.push(el.textContent) } },
      sessionStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
      fetch: async (url, opts) => { assert.equal(opts.method, "HEAD"); return { status }; },
      setTimeout: (callback, ms) => { if (ms < 3000) timers.push(callback); },
    });
    return window.recoverModule;
  }
  const recover = boot(), url = "./static/0123456789abcdef0123/pdf-preview.js";
  assert.equal(await recover(url), false);
  status = 404;
  assert.equal(await recover("./api/file"), false);
  assert.equal(await recover("https://elsewhere.invalid/app/" + url), false);
  await Promise.all([recover(url), recover(url)]);
  assert.deepEqual(messages, ["Приложение обновилось"]);
  for (const run of timers) run();
  assert.equal(reloads, 1);
  assert.equal(await boot()(url), false);
  assert.equal(timers.length, 1);
});

test("the page keeps the full WebView height while the Telegram sheet is still moving", async () => {
  const source = await readFile(new URL("app.js", app), "utf8");
  const body = /export function trackViewport[\s\S]*?\r?\n\}\r?\n/u.exec(source)[0].replace("export ", "");
  const timers = [], listeners = {};
  const trackViewport = runInNewContext(body + "\ntrackViewport", { setTimeout: fn => timers.push(fn), Math });
  const values = [];
  const root = { style: { setProperty: (name, value) => values.push([name, value]) } };
  const view = { innerHeight: 800, addEventListener: (name, fn) => { listeners[name] = fn; } };
  const webApp = { viewportStableHeight: 300, onEvent: (name, fn) => { listeners[name] = fn; } };
  trackViewport(webApp, root, view);
  assert.deepEqual(values.at(-1), ["--app-height", "800px"]);
  listeners.viewportChanged({ isStateStable: false });
  assert.deepEqual(values.at(-1), ["--app-height", "800px"]);
  webApp.viewportStableHeight = 520;
  listeners.viewportChanged({ isStateStable: true });
  assert.deepEqual(values.at(-1), ["--app-height", "520px"]);
  listeners.viewportChanged({ isStateStable: false });
  assert.deepEqual(values.at(-1), ["--app-height", "800px"]);
  view.innerHeight = 500;
  listeners.resize();
  assert.deepEqual(values.at(-1), ["--app-height", "500px"]);
  const css = await readFile(new URL("app.css", app), "utf8");
  assert.doesNotMatch(css, /height:min\([^)]*--tg-viewport-height/u);
});

test("V3.1 survives redraws, is consumed on first display per account and opens release history", async () => {
  const source = await readFile(new URL("screens/schedule.js", app), "utf8");
  const values = new Map(), history = () => {};
  let screen;
  const launch = id => runInNewContext(source.slice(source.indexOf("const releaseKey"), source.indexOf("function HeadTools")) + "\nreleaseNotice", {
    state: { lang: "ru" }, webApp: { initDataUnsafe: { user: { id } } }, words: () => ({}),
    make: () => ({ append(...nodes) { this.nodes = nodes; }, remove() { this.removed = true; } }),
    icon: name => name, button: (label, _, tap) => ({ label, tap, append() {}, setAttribute() {} }),
    localStorage: { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) },
    switchTab: (tab, options) => { assert.equal(tab, "profile"); options.then(); },
    releaseHistory: history, push: view => { screen = view; },
  });
  const first = launch(1);
  assert.ok(first());
  assert.ok(first());
  assert.equal(launch(1)(), null);
  const second = launch(2), box = second();
  assert.equal(box.nodes[2].label, "Что нового");
  box.nodes[2].tap();
  assert.equal(screen, history);
  assert.equal(second(), null);
  assert.equal(launch(2)(), null);
});

test("shortcut hint is immediate for added, delayed for a first attempt and cancelled on confirmation", async () => {
  const source = await readFile(new URL("screens/profile.js", app), "utf8");
  const body = source.slice(source.indexOf("let cancelShortcutHint"), source.indexOf("function lookCards"));
  for (const lang of ["ru", "en"]) for (const status of ["added", "missed", "unknown", "unsupported"]) {
    let calls = 0, hint, timer, added;
    const card = runInNewContext(body + "\nHomeScreenCard()", {
      state: { lang }, webApp: {
        isVersionAtLeast: () => true, checkHomeScreenStatus: cb => cb(status),
        addToHomeScreen: () => { calls++; }, onEvent: (_, cb) => { added = cb; }, offEvent() {},
      },
      showToast: text => { hint = text; }, icon() {}, Card: row => row,
      ListRow: (_, tap) => ({ tap, isConnected: true, classList: { add() {} }, prepend() {}, remove() {}, querySelector: () => ({}) }),
      setTimeout: (fn, delay) => { assert.equal(delay, 3000); timer = fn; }, clearTimeout: () => { timer = null; },
    });
    if (status === "unsupported") { assert.equal(card, null); continue; }
    card.tap();
    assert.equal(calls, 1);
    if (status !== "added") assert.equal(hint, undefined);
    if (status === "unknown") { added(); assert.equal(timer, null); assert.equal(hint, undefined); continue; }
    if (status === "missed") timer();
    assert.match(hint, lang === "ru" ? /В приложении.*⋮ справа вверху.*Добавить на главный экран.*Ярлык.*расписанием/u
      : /In this app.*⋮ at the top right.*Add to Home screen.*shortcut.*timetable/u);
  }
});

test("toast ignores other pointers, returns after reversals and releases on capture loss", async () => {
  const source = await readFile(new URL("ui.js", app), "utf8");
  const handlers = {}, style = {};
  let removed = 0;
  const el = { style, offsetWidth: 300, setAttribute() {}, append() {}, setPointerCapture() {},
    getAnimations: () => [], addEventListener: (key, fn) => { handlers[key] = fn; }, remove: () => removed++ };
  const show = runInNewContext(source.slice(source.indexOf("let toast,")).replace("export ", "") + "\nshowToast", {
    make: () => el, document: { body: { append() {}, classList: { contains: () => true } } },
    clearTimeout() {}, clearInterval() {}, setTimeout() {},
  });
  const point = (type, clientY, timeStamp, pointerId = 1) => handlers[type]({ target: type === "lostpointercapture" ? el : { closest: () => null },
    pointerId, button: 0, clientX: 20, clientY, timeStamp, isPrimary: pointerId === 1 });
  show("Saved");
  point("pointerdown", 50, 0);
  for (const [i, y] of [15, 58, 12, 50].entries()) point("pointermove", y, i * 10);
  point("pointerup", 50, 31);
  assert.equal(removed, 0);
  for (const end of ["pointercancel", "lostpointercapture", "pointerup"]) {
    point("pointerdown", 50, 40);
    point("pointermove", 100, 50);
    point("pointerup", 100, 55, 2);
    assert.equal(removed, 0);
    point(end, 100, 60);
    if (end !== "pointerup") assert.equal(style.transform, "");
  }
  assert.equal(removed, 1);
});

test("five visible tabs use a short timetable label, four keep the usual name", async () => {
  const source = await readFile(new URL("app.js", app), "utf8");
  const layout = source.slice(source.indexOf("export const tabSet"), source.indexOf("export function render(")).replace("export ", "");
  for (const lang of ["ru", "en"]) for (const ideas of [true, false]) {
    const [names, labels] = runInNewContext(layout + "\ntabLayout()", {
      state: { lang, data: { preview: true, ideas: true } }, teacherMode: () => false,
      tabOrder: (_, order) => ({ order, hidden: new Set(ideas ? [] : ["ideas"]) }),
    });
    assert.equal(names.length, ideas ? 5 : 4);
    assert.equal(labels.schedule, ideas ? (lang === "ru" ? "Пары" : "Classes") : undefined);
  }
});

test("empty homework describes the selected filter in both languages", async () => {
  const source = await readFile(new URL("screens/study.js", app), "utf8");
  const model = await readFile(new URL("model.js", app), "utf8");
  const languages = runInNewContext(model.replaceAll("export ", "") + "\nlanguages", { window: {}, navigator: {} });
  const body = source.slice(source.indexOf("export function study("), source.indexOf("export function openHomeworkDay(")).replace("export ", "");
  for (const lang of ["ru", "en"]) {
    let choose, message;
    runInNewContext("let filter='active';\n" + body + "\nstudy(parent)", {
      words: () => languages[lang], state: { data: { homework: [] } }, parent: { append() {} },
      teacherTasks: () => [], today() {}, LargeTitle() {}, homeworkWarning() {},
      Segmented: (_, __, fn) => { choose = fn; }, EmptyState: text => { message = text; },
      make: () => ({ replaceChildren() {}, append() {} }),
    });
    assert.match(message, /активных|active/u);
    choose("late");
    assert.match(message, /просроченных|overdue/u);
    choose("done");
    assert.match(message, /выполненных|completed/u);
  }
});
