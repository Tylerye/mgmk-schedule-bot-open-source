import test from "node:test";
import assert from "node:assert/strict";
import { personalFixture } from "./helpers/personal-fixture.js";
import { deliverUser } from "../src/personal/delivery.js";
import { miniAppBetaCampaign, miniAppBetaSoundCampaign } from "../src/personal/releases.js";

test("v2 beta uses sound and plain text and cannot send before its due time", async t => {
  const { store, close } = await personalFixture();
  t.after(close);
  const due = Date.parse("2026-12-07T10:20:00Z");
  await store.run("INSERT INTO users(user_id,sound) VALUES(100,0)");
  await store.enqueue(await store.user(100), "alert", miniAppBetaSoundCampaign,
    { due, payload: { manual: true, text: "ДЗ с фото <тест>", keyboard: { inline_keyboard: [[{ text: "Написать", url: "https://t.me/example" }]] } } });
  const calls = [];
  const client = { async call(method, body) { calls.push({ method, body }); return { message_id: 123 }; } };
  await deliverUser(store, client, 100, { now: new Date(due - 1) });
  assert.equal((await store.first("SELECT 1 FROM locks WHERE user_id=100")), null, "future job needs no lease");
  await deliverUser(store, client, 100, { now: new Date(due) });
  await deliverUser(store, client, 100, { now: new Date(due + 2000) });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "sendMessage");
  assert.equal(calls[0].body.disable_notification, false);
  assert.equal(calls[0].body.text, "ДЗ с фото <тест>");
  assert.ok(!Object.hasOwn(calls[0].body, "parse_mode"));
  assert.equal((await store.first("SELECT status FROM jobs")).status, "done");
});

test("manual campaigns respect /stop, preserve epoch checks and keep their receipts", async t => {
  const { store, close } = await personalFixture();
  t.after(close);
  const now = new Date();
  const text = "Привет\n\nТест <текста> & переносов";
  const keyboard = { inline_keyboard: [[{ text: "Написать", url: "https://t.me/example" }]] };
  await store.run("INSERT INTO users(user_id,language,sound,paused) VALUES(100,'en',1,1),(101,'ru',0,0),(102,'ru',1,0),(103,'ru',1,0)");
  for (const id of [100, 101, 102, 103]) {
    const user = await store.user(id);
    await store.enqueue(user, "alert", id === 103 ? "other-notice" : miniAppBetaCampaign,
      { due: now.getTime(), payload: { manual: true, text, keyboard } });
  }
  await store.run("UPDATE users SET epoch=epoch+1 WHERE user_id=102");
  const calls = [];
  const client = { async call(method, body) { calls.push({ method, body }); return { message_id: calls.length }; } };
  for (const [index, id] of [100, 101, 102, 103, 100].entries())
    await deliverUser(store, client, id, { now: new Date(now.getTime() + 2000 * index), mode: "saving" });
  assert.deepEqual(calls.map(call => call.body.chat_id), [101, 103]);
  for (const { method, body } of calls.slice(0, 1)) {
    assert.equal(method, "sendMessage");
    assert.deepEqual(body, { chat_id: body.chat_id, text, reply_markup: keyboard, disable_web_page_preview: true, disable_notification: true });
  }
  assert.equal(calls[1].body.disable_notification, false);
  assert.equal(calls[1].body.parse_mode, "HTML");
  assert.deepEqual((await store.all("SELECT status FROM jobs ORDER BY user_id")).map(row => row.status),
    ["cancelled", "done", "cancelled", "done"]);
  assert.equal((await store.first("SELECT count(*) n FROM operations WHERE status='succeeded'")).n, 2);
});
