import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transform } from "esbuild";

const app = new URL("../miniapp/app/", import.meta.url);
const bootSource = await readFile(new URL("boot-guard.js", app), "utf8");

function bootFixture(alreadyStarted = false) {
  const handlers = {}, timers = [];
  let inserted, reloads = 0;
  const status = { textContent: "Загружаем расписание…", parentNode: {
    insertBefore(button) { inserted = button; },
  } };
  const window = { addEventListener(name, callback) { handlers[name] = callback; } };
  runInNewContext(bootSource, {
    window, navigator: { language: "ru", userAgent: "Chrome/87.0" },
    document: {
      documentElement: { getAttribute: () => alreadyStarted ? "1" : null },
      getElementById: () => status,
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
  assert.equal(boot.timers.length, 1);
  boot.handlers.error({ target: { tagName: "SCRIPT", src: "./app.js" } });
  boot.timers.find(timer => timer.delay === 0).callback();
  assert.match(boot.status.textContent, /WebView 87/u);
  assert.equal(boot.button().textContent, "Попробовать еще раз");
  boot.button().onclick();
  assert.equal(boot.reloads(), 1);
});

test("the boot guard reports a slow start and is quiet after navigation starts", () => {
  const slow = bootFixture();
  slow.timers.find(timer => timer.delay === 20000).callback();
  assert.match(slow.status.textContent, /Долго грузится.*WebView 87/u);

  const ready = bootFixture(true);
  ready.handlers.error({ target: ready.window });
  ready.handlers.unhandledrejection();
  for (const timer of ready.timers) timer.callback();
  assert.equal(ready.button(), undefined);
  assert.equal(ready.status.textContent, "Загружаем расписание…");
});

test("the ideas link opens once after the first ready bootstrap with ideas enabled", async () => {
  const source = await readFile(new URL("app.js", app), "utf8");
  const part = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));
  const script = [
    part("const page = ", "export const requestId"),
    part("export function render()", "async function acceptPrivacy").replace("export ", ""),
    part("function applyBootstrap(", "let bootDate,"),
    "({ render, applyBootstrap })",
  ].join("\n");
  const launch = search => {
    const calls = [], ideasScreen = () => {}, state = { data: null, lang: "ru" };
    const document = { documentElement: {}, querySelector: () => ({ append() {} }) };
    const handlers = runInNewContext(script, {
      URLSearchParams, location: { search }, state, document, ideasScreen,
      notice: "loading", syncing: 0, foreground: false, consentPolicy: false, renderedData: undefined,
      renderedPending: undefined, renderedFlash: undefined, status: {}, progress: {}, webApp: null,
      accept: result => { state.data = result; }, words: () => ({}), legalWords: () => ({}),
      fadeNote() {}, discardCache() {}, Screen: () => ({}), renderLegal() {},
      showShell: ready => calls.push(ready ? "ready" : "waiting"),
      switchTab: (name, { root, then }) => { assert.equal(root, true); calls.push(name); then(); },
      push: screen => { assert.equal(screen, ideasScreen); calls.push("ideas"); },
    });
    return { ...handlers, calls, state };
  };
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
    if (file !== "app.js") assert.doesNotMatch(source, /AbortSignal\.timeout/u, file);
    else assert.match(source, /typeof AbortSignal\.timeout === "function" \? null : new AbortController\(\)/u);
  }
  const css = await readFile(new URL("app.css", app), "utf8");
  assert.doesNotMatch(css, /(?:[;{]|^)\s*translate\s*:/mu);
  assert.match(css, /height:100vh;[\s\S]*height:min\(100dvh/u);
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
