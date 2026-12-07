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
