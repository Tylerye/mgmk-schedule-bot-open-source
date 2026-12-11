import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = await readFile(new URL("../miniapp/app/media.js", import.meta.url), "utf8");
const part = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));

// sendFile from the Mini App with a fake clock: pauses only move the clock.
function harness(replies) {
  let clock = 0, ids = 0;
  const calls = [], waits = [], timeouts = [];
  const context = {
    FormData, File,
    Date: { now: () => clock },
    setTimeout: (callback, ms) => { waits.push(ms); clock += ms; callback(); },
    requestId: () => "id-" + ++ids,
    api: async (route, body, { form, timeout }) => {
      calls.push(form.get("requestId"));
      timeouts.push(timeout);
      const reply = replies.shift();
      if (typeof reply === "number") { clock += 1000; throw Object.assign(new Error("api"), { status: reply }); }
      if (reply === "network") { clock += timeout; throw new TypeError("Failed to fetch"); }
      return reply;
    },
  };
  const sendFile = runInNewContext(part("const pause =", "// Files go one by one") + "\nsendFile", context);
  const file = new File(["x"], "photo.jpg", { type: "image/jpeg" });
  let waiting = 0;
  return { run: () => sendFile({ id: 7 }, file, () => { waiting++; }), calls, waits, timeouts, waiting: () => waiting };
}

test("a lost upload reply is retried with the same requestId, so the server does not add the photo twice", async () => {
  const done = { status: "ready" };
  const lost = harness(["network", 409, done]);
  assert.equal(await lost.run(), done);
  assert.deepEqual(lost.calls, ["id-1", "id-1", "id-1"]);
  assert.equal(lost.waiting(), 2);

  const limited = harness([429, done]);
  await limited.run();
  assert.deepEqual(limited.waits, [30000]);
});

test("a slot held past two minutes keeps the same requestId; permanent errors stop at once", async () => {
  const done = { status: "ready" };
  const stuck = harness(["network", 409, 409, 409, 409, done]);
  assert.equal(await stuck.run(), done);
  assert.deepEqual(stuck.calls, Array(6).fill("id-1"));

  const slow = harness(["network", "network", "network"]);
  await assert.rejects(slow.run(), /Failed to fetch/u);
  assert.deepEqual(slow.calls, ["id-1", "id-1", "id-1"]);
  assert.deepEqual(slow.timeouts, [90000, 90000, 9000]);

  for (const status of [400, 413, 502]) {
    const final = harness([status]);
    await assert.rejects(final.run(), error => error.status === status);
    assert.equal(final.calls.length, 1);
  }
  const endless = harness(Array(40).fill(503));
  await assert.rejects(endless.run(), error => error.status === 503);
  assert.ok(endless.calls.length < 12);
});

test("the task screen shows attachments without add buttons: adding is done in Edit", () => {
  const view = part("export function attachments(", "function dropMedia(");
  assert.doesNotMatch(view, /pickFiles|uploadAll|addFile/u);
});
