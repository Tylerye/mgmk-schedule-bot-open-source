import assert from "node:assert/strict";
import test from "node:test";
import { makeTapBench } from "../scripts/measure-tap-latency.js";

test("workerd measures a real webhook acknowledgement and precise Personal completion", async () => {
  const bench = await makeTapBench({ d1Ms: 1, telegramMs: 10 });
  try {
    const result = await bench.measure("steady");
    const [tap] = result.marks;
    assert.equal(tap.status, 200);
    assert.equal(tap.response.method, "answerCallbackQuery");
    assert.equal(tap.response.callback_query_id, "10");
    assert.ok(tap.editMs > 0);
    assert.equal(result.d1.main.invocations["/telegram/webhook"], 1);
    assert.equal(result.d1.personal.invocations["/delivery/:id"], 1);
    assert.equal(result.d1.main.written, 3); // Durable ingress limits.
    assert.ok(result.d1.personal.written <= 24);
    const [inbox] = result.inbox;
    assert.equal(inbox.status, "done");
    assert.ok(inbox.completed_at >= inbox.received_at);
    assert.equal(result.reply.status, "done");
    const edit = result.telegram.find(call => call.method === "editMessageText");
    assert.ok(result.reply.completed_at >= edit.completedAt);
  } finally { await bench.dispose(); }
});

test("workerd keeps stale command scopes off navigation and runs them only after interactive replies", async () => {
  const bench = await makeTapBench({ d1Ms: 1, telegramMs: 10 });
  try {
    const result = await bench.measure("first");
    const pending = () => bench.db.prepare("SELECT date FROM jobs WHERE user_id=100 AND kind='commands' AND status='pending' ORDER BY date").all();
    assert.ok(result.marks[0].editMs > 0);
    assert.deepEqual((await pending()).results, []);
    assert.ok(result.telegram.every(call => call.method !== "setMyCommands"));
    const start = bench.telegram.length;
    await Promise.all([bench.tap(12, "settings"), bench.tap(13, "today", 300)]);
    await bench.drain();
    assert.deepEqual(bench.telegram.slice(start).map(call => call.method), ["editMessageText", "editMessageText"]);
    assert.deepEqual((await pending()).results.map(row => row.date), ["", "en", "ru"]);
    const lastApi = () => bench.db.prepare("SELECT last_api_at FROM users WHERE user_id=100").first("last_api_at");
    const before = await lastApi();
    await bench.personalPost("/delivery/100");
    assert.equal((await pending()).results.length, 3);
    for (let scope = 0; scope < 3; scope++) await bench.personalPost("/delivery/100?background=1");
    assert.equal((await pending()).results.length, 0);
    assert.equal(await lastApi(), before);
    assert.deepEqual(bench.telegram.slice(start).map(call => call.method),
      ["editMessageText", "editMessageText", "setMyCommands", "setMyCommands", "setMyCommands"]);
  } finally { await bench.dispose(); }
});
