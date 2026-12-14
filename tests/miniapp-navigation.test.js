import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = (await readFile(new URL("../miniapp/app/nav.js", import.meta.url), "utf8"))
  .replace(/^import .*$/gmu, "").replaceAll("export ", "");

// Run the actual tab stack, modal close guards and document listeners without motion.
function app() {
  const events = {}, state = { data: {} }, telegram = {};
  const make = tag => ({
    tag, children: [], dataset: {}, scrollTop: 0, style: { setProperty() {} },
    classList: { toggle() {}, contains: name => name === "lite" },
    append(...items) { this.children.push(...items); },
    get lastChild() { return this.children.at(-1); },
    replaceChildren(fragment) { this.children = [fragment]; },
    querySelector(selector) {
      if (selector === ".glider" || selector === "span") return make("span");
      return this.children[0]?.children?.find(child => selector.split(",").includes(child.tag));
    },
    querySelectorAll: () => ["study", "profile"].map(tab => ({ ...make("button"), dataset: { tab } })),
    hasAttribute: () => false, getAnimations: () => [], addEventListener() {},
    setAttribute() {}, removeAttribute() {}, toggleAttribute() {}, remove() {}, focus() {}, scrollTo() {},
  });
  const document = {
    body: make("body"), createDocumentFragment: () => make("fragment"),
    querySelector: selector => selector === ".modal-layer" ? null : make(selector),
    addEventListener(type, fn) { events[type] = fn; },
  };
  const nav = runInNewContext(source + `
    startNav({ study: function study() {}, profile: function profile() {} });
    showShell(true);
    ({ push, back, switchTab, invalidateRoot, overlay, hasOverlay, Sheet, dirty, redraw, showShell,
       dragTo: i => { position(i); under(i); }, position: () => at, current: () => top().draw.name, screen: () => top().el })
  `, {
    document, state, window: { addEventListener() {} }, innerWidth: 420, innerHeight: 580,
    webApp: { BackButton: { onClick(fn) { telegram.back = fn; }, show() {}, hide() {} } },
    make, Screen: () => make("article"), button: () => make("button"), icon: () => make("i"),
    atLeast: () => false, words: () => ({}), haptic() {}, matchMedia: () => ({ matches: false }),
    ResizeObserver: class { observe() {} }, cancelAnimationFrame() {}, requestAnimationFrame() {},
    confirmAction() { telegram.prompts++; return telegram.allow; },
  });
  telegram.prompts = 0;
  function mouse(button, types = ["mousedown", "mouseup", "auxclick"]) {
    for (const type of types) {
      let prevented = false;
      events[type]({ button, type, preventDefault() { prevented = true; } });
      assert.equal(prevented, button === 3 || button === 4);
    }
  }
  return { ...nav, telegram, state, mouse, next: () => mouse(4), esc: () => events.keydown({ key: "Escape" }) };
}

function day() {}
function task() {}
function settings() {}

test("side buttons take one step per press, including multi-step forward after Esc and Telegram Back", () => {
  const a = app();
  a.push(day); a.push(task);
  a.screen().scrollTop = 137;
  a.mouse(3); assert.equal(a.current(), "day");
  a.mouse(3); assert.equal(a.current(), "study");
  a.next(); assert.equal(a.current(), "day");
  a.next(); assert.equal(a.current(), "task");
  assert.equal(a.screen().scrollTop, 137);
  a.next(); assert.equal(a.current(), "task");
  a.esc(); a.telegram.back();
  a.mouse(4, ["auxclick"]); assert.equal(a.current(), "day");
  a.mouse(4, ["mouseup"]); assert.equal(a.current(), "task");
  for (const button of [0, 1, 2]) a.mouse(button);
  assert.equal(a.current(), "task");
});

test("a new branch, a tab change, a data refresh or shell reset discards forward history", () => {
  for (const change of [
    a => a.push(settings),
    a => a.invalidateRoot("study"),
    a => { a.switchTab("profile"); a.switchTab("study"); },
    a => a.redraw({ all: true }),
    a => { a.state.data = {}; },
    a => { a.showShell(false); a.showShell(true); },
  ]) {
    const a = app();
    a.push(day); a.push(task); a.back(); a.back();
    change(a);
    const current = a.current();
    a.next(); a.next();
    assert.equal(a.current(), current);
  }
});

test("photo overlay closes first and neither it nor its prior forward path reopens", () => {
  const a = app();
  a.push(day); a.push(task); a.back();
  let closed = 0;
  a.overlay(() => { closed++; a.overlay(null); });
  a.next(); assert.ok(a.hasOverlay());
  a.mouse(3); a.next();
  assert.equal(closed, 1);
  assert.equal(a.hasOverlay(), false);
  assert.equal(a.current(), "day");
});

test("a refused switch restores the glider and an album allows sheets and tabs", () => {
  const a = app();
  a.state.pending = {};
  a.dragTo(0.7);
  a.switchTab("profile");
  assert.equal(a.position(), 0);
  assert.equal(a.current(), "study");
  a.state.pending = null;
  a.state.upload = { item: 7, index: 3, total: 15 };
  a.Sheet("edit", () => {});
  a.dragTo(0.9);
  a.switchTab("profile");
  assert.equal(a.position(), 0);
  a.mouse(3);
  assert.equal(a.hasOverlay(), false);
  a.switchTab("profile");
  assert.equal(a.current(), "profile");
});

test("dirty sheet respects pending actions and discard confirmation without popping its screen", async () => {
  const a = app();
  a.push(day); a.push(task); a.back();
  a.Sheet("edit", () => {}); a.dirty();
  a.state.pending = {}; a.mouse(3); a.next();
  assert.equal(a.telegram.prompts, 0);
  a.state.pending = null; a.mouse(3); await Promise.resolve();
  assert.equal(a.telegram.prompts, 1);
  assert.ok(a.hasOverlay());
  a.telegram.allow = true; a.mouse(3); await Promise.resolve();
  assert.equal(a.telegram.prompts, 2);
  assert.equal(a.hasOverlay(), false);
  a.next(); assert.equal(a.current(), "day");
});

test("forward cannot restore an input screen, pending upload or deleted task", () => {
  const a = app();
  a.push(parent => parent.append({ tag: "textarea" })); a.back(); a.next();
  assert.equal(a.current(), "study");
  a.push(task); a.state.pending = {}; a.back(); a.state.pending = null; a.next();
  assert.equal(a.current(), "study");
  let exists = true;
  a.push(task, { canRestore: () => exists }); a.back(); exists = false; a.next();
  assert.equal(a.current(), "study");
});
