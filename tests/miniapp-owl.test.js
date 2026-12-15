import test from "node:test";
import assert from "node:assert/strict";

test("owl snow runs independently of ambient snow, restarts once and drains below the viewport", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.UTC(2026, 11, 15) });
  const frames = new Set(), layers = new Set(), listeners = new Set(), dots = [];
  const ctx = { scale() {}, clearRect() { dots.length = 0; }, beginPath() {}, moveTo() {}, fill() {},
    arc(x, y, radius) { dots.push({ x, y, radius }); } };
  const element = () => ({
    classList: { add() {}, toggle() {}, contains: () => false }, isConnected: true, closest: () => null,
    append() {}, setAttribute() {}, addEventListener(name, fn) { this[name] = fn; },
    animate: () => ({ cancel() {} }), getContext: () => ctx, remove() { layers.delete(this); }
  });
  const motion = { matches: false };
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
  const step = ms => {
    const [frame] = frames;
    frames.delete(frame);
    frame(performance.now() + ms);
  };
  const counts = () => [frames.size, layers.size, listeners.size];
  triple();
  triple();
  assert.deepEqual(counts(), [1, 1, 1]);
  assert.ok([...layers][0].width <= 480);
  step(1200);
  assert.ok(dots.length > 500);
  step(2100);
  assert.ok(dots.length && dots.every(dot => dot.y > 150));
  step(4500);
  assert.deepEqual(counts(), [0, 0, 0]);
  triple();
  motion.matches = true;
  step(100);
  assert.deepEqual(counts(), [0, 0, 0]);
});
