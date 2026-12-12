import test from "node:test";
import worker from "../personal/worker.js";
import assert from "node:assert/strict";
import { personalFixture } from "./helpers/personal-fixture.js";
import * as reminders from "../src/personal/homework-reminder.js";

const now = new Date("2026-12-14T16:00:09Z");
const env = { PERSONAL_HOMEWORK_REMINDERS: "owner", ADMIN_USER_ID: "100", PERSONAL_MINIAPP: "all",
  MINIAPP_URL: "https://example.invalid/app/" };
const task = { id: 1, date: "2026-12-15", group: "1A", subject: "Физика", text: "§ 2" };

test("only the 19:00 Minsk Cron starts a homework pass", async () => {
  for (const [minute, expected] of [[-1,0],[0,1],[1,0],[60,0]]) {
    const pending = [], paths = [];
    const SELF = { async fetch(url) { paths.push(new URL(url).pathname); return Response.json({}); } };
    await worker.scheduled({ scheduledTime: now.getTime() + minute * 60000 }, { ...env, SELF },
      { waitUntil: promise => pending.push(promise) });
    await Promise.all(pending);
    assert.equal(paths.filter(path => path === "/tick/homework").length, expected);
  }
});

async function setup(t, items = [task], extra = {}) {
  const { store, sqlite, close } = await personalFixture(["0005_partial_queue_indexes.sql","0008_account_privacy.sql"]);
  t.after(close);
  sqlite.exec("INSERT INTO users(user_id, group_id, sound) VALUES(100, '1A', 0), (200, '1A', 1)");
  for (const id of [100,200]) await store.setSetting("homework:" + id, { items, ...extra });
  const calls = [];
  const client = { async call(method, body) { calls.push({ method, body }); return { message_id: 7 }; } };
  const send = () => reminders.sendReminder(store, client, env, 100, now);
  const candidates = (config = env, at = now) => reminders.reminderCandidates(store, config, at);
  return { store, sqlite, calls, client, send, candidates, changes: () => sqlite.prepare("SELECT total_changes() n").get().n };
}

for (const [name, items, extra, sql] of [
  ["off", [task], { remind: false }],
  ["no homework", []],
  ["done", [{ ...task, done: true }]],
  ["paused", [task], {}, "UPDATE users SET paused=1"],
  ["blocked", [task], {}, "UPDATE users SET blocked=1"],
  ["group changed", [task], {}, "UPDATE users SET group_id='2B'"],
  ["deleted after selection", [task], {}, "DELETE FROM settings WHERE key='homework:100'"],
  ["moved after selection", [task], {}, "UPDATE settings SET value=json_set(value,'$.items[0].date','2026-12-16') WHERE key='homework:100'"],
]) test("reminder skips " + name + " without a write", async t => {
  const { sqlite, send, candidates, calls, changes } = await setup(t, items, extra);
  if (sql) sqlite.exec(sql);
  const before = changes();
  assert.deepEqual(await candidates(), []);
  await send();
  assert.equal(changes(), before);
  assert.equal(calls.length, 0);
  // Restore a due task before the next attempt. A skipped run must not consume the date.
  sqlite.exec("UPDATE users SET group_id='1A',paused=0,blocked=0 WHERE user_id=100");
  sqlite.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('homework:100',?)").run(JSON.stringify({ items: [task] }));
  await send();
  assert.equal(calls.length, 1);
});

test("default on, owner pilot, Minsk time, no PDF, silent setting and repeated Cron", async t => {
  const { candidates, send, calls, changes } = await setup(t);
  assert.deepEqual(await candidates(), [100]);
  assert.deepEqual(await candidates({ ...env, PERSONAL_HOMEWORK_REMINDERS: "all" }), [100,200]);
  for (const hour of [15,17,18]) assert.deepEqual(await candidates(env, new Date(now.getTime() + (hour-16)*3600000)), []);
  await send();
  const after = changes();
  await send();
  assert.equal(changes(), after);
  assert.deepEqual(await candidates(), []);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.disable_notification, true);
  assert.match(calls[0].body.text, /ко вторнику[\s\S]*Физика[\s\S]*§ 2/u);
});

test("background budget, deletion and occupied user lease prevent delivery", async t => {
  const { sqlite, send, calls, store, client, changes } = await setup(t);
  sqlite.exec("INSERT INTO privacy_accounts(user_id,last_active_at,deleting) VALUES(100,0,1)");
  const before = changes();
  await reminders.sendReminder(store, client, { ...env, PERSONAL_PRIVACY_V28: "true" }, 100, now);
  assert.equal(changes(), before);
  sqlite.exec("INSERT INTO locks(user_id,token,expires_at) VALUES(100,'busy',9999999999999)");
  assert.equal(await send(), true);
  sqlite.exec("UPDATE locks SET expires_at=0; UPDATE budgets SET rows_written=99999");
  await send();
  assert.equal(calls.length, 0);
});

test("concurrent passes serialize, even when two readers saw an empty receipt", async t => {
  const { send, calls } = await setup(t);
  await Promise.all([send(), send()]);
  assert.equal(calls.length, 1);
});

test("an ambiguous reminder is never sent twice", async t => {
  const { client, send, calls } = await setup(t);
  client.call = async () => { calls.push(1); throw new Error("timeout"); };
  await send();
  await send();
  assert.equal(calls.length, 1);
});
