import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const app = new URL("../miniapp/app/", import.meta.url);
const media = await readFile(new URL("media.js", app), "utf8");
const css = await readFile(new URL("app.css", app), "utf8");
const { fittedSize, imageControls } = runInNewContext(
  media.slice(media.indexOf("function fittedSize(")) + "\n({ fittedSize, imageControls })", {
    ResizeObserver: class { observe() {} disconnect() {} },
    document: { body: { classList: { contains: () => true } } },
  });

test("image stays out of grid sizing and fits either viewport without upscaling", () => {
  const rule = css.match(/\.image-stage img \{([^}]+)\}/u)[1];
  for (const style of ["position:absolute", "width:auto", "height:auto", "max-width:100%", "max-height:100%"])
    assert.ok(rule.split(";").map(s => s.trim()).includes(style), style);
  for (const box of [{ width: 369, height: 724 }, { width: 832, height: 390 }]) {
    const fit = (naturalWidth, naturalHeight) => Object.values(fittedSize({ naturalWidth, naturalHeight }, box)).map(n => Math.round(n * 100) / 100);
    assert.deepEqual(fit(600, 2400), [box.height / 4, box.height]);
    assert.deepEqual(fit(2400, 600), [box.width, box.width / 4]);
    assert.deepEqual(fit(80, 60), [80, 60]);
  }
});

function viewer(naturalWidth = 600, naturalHeight = 2400) {
  const layer = {}, image = { style: {}, naturalWidth, naturalHeight };
  const stage = {
    addEventListener(type, handler, options) {
      assert.equal(type, "wheel");
      assert.equal(options.passive, false);
      this.wheel = handler;
    },
    classList: { toggle() {} },
    getBoundingClientRect: () => ({ left: 10, top: 50, width: 400, height: 500 }),
  };
  const controls = imageControls(layer, stage, image);
  controls.reset();
  const event = { target: { closest: () => null }, pointerId: 1, pointerType: "mouse",
    button: 0, clientX: 210, clientY: 200, timeStamp: 500, preventDefault() {} };
  const drag = (dx, dy) => {
    stage.onpointerdown(event);
    const end = { ...event, clientX: event.clientX + dx, clientY: event.clientY + dy };
    stage.onpointermove(end);
    stage.onpointerup(end);
  };
  const result = () => image.style.transform.match(/-?\d+(?:\.\d+)?/gu).map(Number);
  return { layer, stage, event, result, drag };
}

test("wheel holds the cursor anchor, clamps at 1–5 and ignores empty margins when dragging", () => {
  const { stage, event, result, drag } = viewer();
  let prevented = false;
  stage.wheel({ ...event, deltaY: -120, preventDefault() { prevented = true; } });
  assert.ok(prevented);
  const [x, y, scale] = result();
  assert.ok(scale > 1 && scale < 2);
  assert.equal(x, 0);
  assert.ok(Math.abs(y - 100 * (scale - 1)) < .001);
  drag(300, 0);
  assert.equal(result()[0], 0);
  stage.wheel({ ...event, deltaY: -100, deltaMode: 1 });
  drag(2000, -2000);
  assert.deepEqual(result(), [112.5, -1000, 5]);
  drag(-4000, 4000);
  assert.deepEqual(result(), [-112.5, 1000, 5]);
  stage.wheel({ ...event, deltaY: 2000 });
  assert.deepEqual(result(), [0, 0, 1]);
});

test("desktop double click toggles once at the pointer, keys zoom and reset", () => {
  const { stage, layer, event, result } = viewer();
  for (let i = 0; i < 2; i++) { stage.onpointerdown(event); stage.onpointerup(event); }
  stage.ondblclick(event);
  assert.deepEqual(result(), [0, 150, 2.5]);
  stage.ondblclick(event);
  assert.deepEqual(result(), [0, 0, 1]);
  for (const [key, scale] of [["+", 1.25], ["-", 1], ["=", 1.25], ["0", 1]]) {
    layer.onkeydown({ ...event, key });
    assert.deepEqual(result(), [0, 0, scale]);
  }
});

test("touch double tap ignores synthesized click and a wide photo only pans horizontally", () => {
  const { stage, event, result, drag } = viewer(2400, 600);
  for (const timeStamp of [300, 500]) {
    const touch = { ...event, pointerType: "touch", timeStamp };
    stage.onpointerdown(touch); stage.onpointerup(touch);
  }
  stage.ondblclick(event);
  assert.deepEqual(result(), [0, 0, 2.5]);
  drag(900, 900);
  assert.deepEqual(result(), [300, 0, 2.5]);
});

test("file preview requests binary content and uses the same controls after decode", async () => {
  const blob = new Blob(["image"]), stage = {}, image = {};
  let controls, revoked, close;
  const element = { append() {}, setAttribute() {}, focus() {} };
  Object.assign(stage, element, { replaceChildren(child) { this.child = child; } });
  const preview = runInNewContext(media.slice(media.indexOf("async function previewFile("),
    media.indexOf("// Keep the long side")) + "\npreviewFile", {
    make: (tag, text, name) => tag === "img" ? image : name === "file-preview" ? stage : element,
    button: () => element, words: () => ({}), overlay(handler) { close = handler; }, modalLayer: () => () => {},
    download: async (route, body, options) => route === "file" && options.blob ? blob : null,
    URL: { createObjectURL: value => value === blob ? "blob:test" : null, revokeObjectURL(url) { revoked = url; } },
    imageControls(layer, target, photo) { controls = [target, photo]; return { dispose() {} }; },
  });
  await preview({ id: 1 }, { name: "test.png", index: 0 });
  assert.equal(image.src, "blob:test");
  image.onload();
  assert.equal(stage.className, "image-stage");
  assert.equal(stage.child, image);
  assert.deepEqual(controls, [stage, image]);
  close();
  assert.equal(revoked, "blob:test");
});
