import test from "node:test";
import assert from "node:assert/strict";
import { personalFixture } from "./helpers/personal-fixture.js";
import { deliverUser } from "../src/personal/delivery.js";
import { miniAppBetaCampaign } from "../src/personal/releases.js";

test("the beta alert is plain and silent on pause, preserves epoch checks and has one receipt", async t => {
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
  assert.deepEqual(calls.map(call => call.body.chat_id), [100, 101, 103]);
  for (const { method, body } of calls.slice(0, 2)) {
    assert.equal(method, "sendMessage");
    assert.deepEqual(body, { chat_id: body.chat_id, text, reply_markup: keyboard, disable_web_page_preview: true, disable_notification: true });
  }
  assert.equal(calls[2].body.disable_notification, false);
  assert.equal(calls[2].body.parse_mode, "HTML");
  assert.deepEqual((await store.all("SELECT status FROM jobs ORDER BY user_id")).map(row => row.status),
    ["done", "done", "cancelled", "done"]);
  assert.equal((await store.first("SELECT count(*) n FROM operations WHERE status='succeeded'")).n, 3);
});
