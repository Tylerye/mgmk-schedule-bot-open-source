import { readFile } from "node:fs/promises";
import test from "node:test";
import assert from "node:assert/strict";

test("owl snow runs independently of ambient snow, restarts once and drains below the viewport", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.UTC(2026, 11, 15) });
  const frames = new Set(), layers = new Set(), listeners = new Set(), dots = [];
  const ctx = { scale() {}, clearRect() { dots.length = 0; }, beginPath() {}, moveTo() {}, fill() {},
    arc(x, y, radius) { dots.push({ x, y, radius }); } };
  const element = () => ({
    classList: { add() {}, toggle() {}, contains: () => false }, isConnected: true, closest: () => document.body,
    children: [], append(child) { this.children.push(child); }, setAttribute() {}, addEventListener(name, fn) { this[name] = fn; },
    animate: () => ({ cancel() {} }), getContext: () => ctx, remove() { layers.delete(this); }
  });
  const motion = { matches: false, addEventListener(_, fn) { this.change = fn; }, removeEventListener() { this.change = null; } };
  Object.assign(globalThis, {
    innerWidth: 320, innerHeight: 680, devicePixelRatio: 3, window: {},
    document: { createElement: element, documentElement: { dataset: {} }, body: { ...element(), append: el => layers.add(el) },
      addEventListener: (_, fn) => listeners.add(fn), removeEventListener: (_, fn) => listeners.delete(fn) },
    matchMedia: () => motion, localStorage: { getItem: key => key === "mgmk.snow" ? "0" : null },
    requestAnimationFrame(fn) { frames.add(fn); return fn; }, cancelAnimationFrame: fn => frames.delete(fn)
  });
  const { profileOwl } = await import("../miniapp/app/winter.js");
  const owl = profileOwl(element(), "ru");
  const triple = () => { owl.click(); owl.click(); owl.click(); };
  const counts = () => [frames.size, layers.size, listeners.size];
  triple();
  const total = dots.length;
  assert.ok(total >= 200 && total <= 330);
  t.mock.timers.tick(500);
  triple();
  assert.deepEqual(counts(), [0, 1, 1]);
  const canvases = [...layers][0].children;
  assert.equal(canvases.length, 3);
  assert.ok(canvases.every(canvas => canvas.width <= 320 && canvas.height <= 680));
  t.mock.timers.tick(1500);
  assert.equal(dots.length, total * 2, "no per-frame painting");
  assert.deepEqual(counts(), [0, 1, 1]);
  const css = await readFile(new URL("../miniapp/app/app.css", import.meta.url), "utf8");
  assert.match(css, /@keyframes owl-fall[^@]+-101%[^@]+,101%,0\)/u);
  t.mock.timers.tick(400);
  assert.deepEqual(counts(), [0, 0, 0]);
  triple();
  motion.matches = true;
  motion.change();
  assert.deepEqual(counts(), [0, 0, 0]);
});
