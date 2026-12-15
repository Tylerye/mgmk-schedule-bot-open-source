import test from "node:test";
import assert from "node:assert/strict";
import { voteQueue } from "../miniapp/app/votes.js";

test("rapid votes settle once per item and an older reply cannot undo the next tap", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [], a = { id: 1, voted: false, votes: 1 }, b = { id: 2, voted: false, votes: 7 };
  const q = voteQueue((id, on) => new Promise(resolve => calls.push({ id, on, resolve })), () => {}, assert.fail);
  const tick = () => t.mock.timers.tick(300);
  q.toggle(a); q.toggle(a); tick();
  assert.equal(calls.length, 0);
  q.toggle(a); q.toggle(a); q.toggle(a); q.toggle(b); tick();
  assert.deepEqual(calls.map(c => c.id), [1, 2]);
  q.toggle(a); tick();
  assert.equal(calls.length, 2);
  calls[1].resolve({ votes: 8 });
  await Promise.resolve();
  const fresh = q.merge([{ id: 1, voted: true, votes: 2 }, { id: 2, voted: false, votes: 7 }], 0, [a, b]);
  assert.deepEqual(fresh.map(row => row.votes), [1, 8]);
  calls[0].resolve({ votes: 2 });
  await Promise.resolve();
  assert.equal(calls[2].on, false);
  assert.deepEqual(fresh.map(row => row.votes), [1, 8]);
  calls[2].resolve({ votes: 1 });
  await Promise.resolve();
  assert.deepEqual(fresh.map(row => row.voted), [false, true]);
});
