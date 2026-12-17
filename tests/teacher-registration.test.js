import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { sqliteAdapter } from "./helpers/sqlite-adapter.js";
import { personalFixture } from "./helpers/personal-fixture.js";
import { teacherFixture, teacher, date, events, at } from "./helpers/teacher-delivery.js";
import { TelegramClient } from "../src/telegram.js";
import { applicationVersion, applyTeacher, teacherApplication } from "../cloudflare/teacher-apply.js";
import main from "../cloudflare/worker.js";
import personal from "../personal/worker.js";

async function setup(t, time = "04:08", beforeCall) {
  const clock = Date, offset = +at(time) - Date.now();
  globalThis.Date = class extends clock {
    constructor(...args) { super(...(args.length ? args : [clock.now() + offset])); }
    static now() { return clock.now() + offset; }
  };
  t.after(() => { globalThis.Date = clock; });
  const f = await personalFixture(["0008_account_privacy.sql", "0012_user_lease.sql"]);
  const db = new DatabaseSync(":memory:");
  t.after(() => { db.close(); f.close(); });
  db.exec("CREATE TABLE teacher_settings(key TEXT PRIMARY KEY,value TEXT)");
  const fixture = await teacherFixture(f.store);
  await f.store.run("UPDATE users SET pin_date=NULL,pin_message_id=NULL");
  const calls = [], tasks = [], context = { waitUntil: p => tasks.push(p) };
  const settle = async () => { while (tasks.length) await tasks.shift(); };
  t.mock.method(TelegramClient.prototype, "call", async (method, body) => {
    calls.push({ method, body, ms: performance.now() });
    await beforeCall?.(method, body);
    return { message_id: body.message_id ?? 71 };
  });
  fixture.client.call = (...args) => TelegramClient.prototype.call(...args);
  const DB = sqliteAdapter(db);
  const prepare = DB.prepare;
  DB.prepare = sql => sql.startsWith("INSERT INTO runtime_locks") ? { bind: () => ({}) } : prepare(sql);
  DB.batch = async () => [{ meta: { changes: 1 } }, { meta: { changes: 1 }, results: [{ accepted: 1 }] }];
  const env = { DB, ADMIN_USER_ID: "7", MINIAPP_PREVIEW: "all", TEACHER_BRANDED_MENU: "true",
    PERSONAL_ENABLED: "true", PERSONAL_MINIAPP: "all", PERSONAL_SHARED_SECRET: "fixture",
    BOT_TOKEN: "999:fixture", TELEGRAM_WEBHOOK_SECRET: "fixture", DRIVE_FOLDER_ID: "fixture_schedule_folder",
    WORKER_PUBLIC_ORIGIN: "https://example.invalid", MINIAPP_URL: "https://example.invalid/app/", TEACHER_AUTOCARDS: "true" };
  // node:sqlite treats numbered parameters as named. D1 binds by index.
  const original = f.db.prepare;
  f.db.prepare = sql => {
    if (!/\?\d/u.test(sql)) return original(sql);
    const indexes = [];
    let high = 0;
    const statement = original(sql.replace(/\?(\d*)/gu, (_, n) => {
      const index = Number(n) || high + 1;
      high = Math.max(high, index);
      indexes.push(index - 1);
      return "?";
    }));
    return { bind: (...args) => statement.bind(...indexes.map(i => args[i])) };
  };
  const target = { ...env, DB: f.db, PERSONAL_USER_LEASE: "true", PERSONAL_BRANDED_MENU: "true" };
  env.PERSONAL = target.SELF = { fetch: (url, options) => personal.fetch(new Request(url, options), target, context) };
  let seq = 0;
  const webhook = async update => (await main.fetch(new Request("https://example.invalid/telegram/webhook", {
    method: "POST", headers: { "x-telegram-bot-api-secret-token": "fixture" },
    body: JSON.stringify({ update_id: ++seq, ...update }),
  }), env, context)).json();
  const chat = { type: "private", id: 101 }, from = { id: 101 };
  const command = (text = "/start") => webhook({ message: { from, chat, text, message_id: seq + 1 } });
  const { item } = await applyTeacher(env, 101, {}, { key: teacher.key }, async () => [{ id: teacher.key, label: teacher.label }]);
  const decide = (action = "ok") => webhook({ callback_query: { id: "tap", from: { id: 7 },
    message: { chat: { id: 7, type: "private" }, message_id: 1 },
    data: "tapply:" + action + ":101:" + applicationVersion(item) } });
  const writes = () => f.sqlite.prepare("SELECT total_changes() n").get().n;
  calls.length = 0;
  return { ...f, ...fixture, env, calls, command, decide, settle, webhook, writes, chat, from };
}

test("approval alone sends a greeting, one first card and a pin before 06:30", async t => {
  const { decide, settle, calls, store, writes } = await setup(t);
  await store.run("DELETE FROM users WHERE user_id=101");
  const before = writes(), start = performance.now();
  assert.equal((await decide()).text, "Подтверждено");
  await settle();
  const own = calls.filter(c => c.body.chat_id === 101);
  assert.deepEqual(own.map(c => c.method), ["sendMessage", "sendMessage", "pinChatMessage"]);
  assert.match(own[0].body.text, /вы преподаватель/u);
  assert.match(own[1].body.text, /Иванов/u);
  assert.equal(own[2].body.message_id, 71);
  assert.equal((await store.user(101)).pin_message_id, 71);
  t.diagnostic(JSON.stringify({ cardMs: own[1].ms - start, pinMs: own[2].ms - start, sqliteChanges: writes() - before }));
  await decide();
  await settle();
  assert.equal(calls.filter(c => c.body.chat_id === 101).length, 3);
});

test("teacher /start with a receipt returns a separate day menu without another job", async t => {
  const { decide, command, settle, calls, store, publish, drain, writes, from, chat, webhook } = await setup(t);
  await publish(at("04:08"), { start: true });
  await drain(at("04:08"));
  await decide();
  await settle();
  calls.length = 0;
  const before = writes();
  const reply = await command();
  assert.equal(reply.text, "Открыть расписание");
  assert.deepEqual(reply.reply_markup.inline_keyboard.flat().map(b => b.text), ["Сегодня", "Завтра", "Приложение"]);
  await settle();
  assert.equal((await store.user(101)).pin_message_id, 71);
  assert.equal(calls.length, 0);
  const message = { chat, from: { id: 999, is_bot: true }, message_id: 33, reply_markup: reply.reply_markup };
  for (const button of reply.reply_markup.inline_keyboard[0]) {
    const data = button.callback_data;
    await webhook({ callback_query: { from, id: "tap", message, data } });
    const edit = calls.at(-1);
    assert.equal(edit.method, "editMessageText");
    assert.equal(edit.body.message_id, 33);
    assert.match(edit.body.text, data.includes("today") ? /15 декабря/u : /16 декабря/u);
    message.reply_markup = edit.body.reply_markup;
  }
  assert.equal((await command()).text, reply.text);
  assert.equal((await store.user(101)).pin_message_id, 71);
  assert.equal(writes(), before);
  await store.run("UPDATE users SET language='en'");
  const english = await command("/start g_MdCQ");
  assert.equal(english.text, "Open schedule");
  assert.deepEqual(english.reply_markup.inline_keyboard.flat().map(b => b.text), ["Today", "Tomorrow", "App"]);
  assert.equal((await store.user(101)).group_id, null);
});

test("no publication, then /start recovers a future day and waits for its receipt", async t => {
  const { decide, command, settle, calls, store, source } = await setup(t, "12:00");
  await store.run("DELETE FROM active_versions");
  await decide();
  await settle();
  assert.match((await command()).text, /пока нет/u);
  await source("future", events, "2026-12-16");
  const first = await command();
  assert.equal(first.delivered, true);
  await settle();
  assert.equal((await store.user(101)).pin_date, "2026-12-16");
  assert.equal(calls.filter(c => c.method === "sendMessage").length, 2);
  assert.equal(calls.filter(c => c.method === "pinChatMessage").length, 1);
});

test("approval, repeated tap, /start and scheduled publication share one receipt", async t => {
  const { decide, command, settle, calls, store, publish } = await setup(t, "06:30");
  await Promise.all([decide(), decide()]);
  await Promise.all([command(), publish(new Date())]);
  await settle();
  assert.equal(calls.filter(c => c.method === "sendMessage").length, 2);
  assert.equal(calls.filter(c => c.method === "pinChatMessage").length, 1);
  assert.equal((await store.user(101)).pin_message_id, 71);
  assert.equal((await command()).text, "Открыть расписание");
});

test("approval survives a failed service request, pending and uncertain jobs stay visible", async t => {
  const { decide, command, settle, env, store, publish, calls } = await setup(t);
  const service = env.PERSONAL;
  env.PERSONAL = { fetch: async () => { throw Error("offline"); } };
  await decide();
  await settle();
  assert.equal((await teacherApplication(env.DB, 101)).status, "approved");
  env.PERSONAL = service;
  await publish(new Date(), { start: true });
  assert.match((await command()).text, /очереди/u);
  await store.run("UPDATE jobs SET status='uncertain'");
  assert.match((await command()).text, /через минуту/u);
  await settle();
  assert.equal(calls.filter(c => c.method === "sendMessage").length, 1);
});

test("pending and rejection do not trigger publication", async t => {
  const { decide, settle, store, env, calls } = await setup(t);
  assert.equal((await teacherApplication(env.DB, 101)).status, "pending");
  await decide("reject");
  await decide();
  await settle();
  assert.equal((await teacherApplication(env.DB, 101)).status, "rejected");
  assert.equal(await store.first("SELECT 1 FROM jobs"), null);
  assert.equal(calls.filter(c => c.method === "pinChatMessage").length, 0);
});

test("no automatic card until consent, and no card for an empty published day", async t => {
  const { decide, settle, store, command, source } = await setup(t);
  await store.run("UPDATE privacy_accounts SET consent_version=1");
  await decide();
  await settle();
  assert.equal(await store.first("SELECT 1 FROM jobs"), null);
  await store.run("UPDATE privacy_accounts SET consent_version=2");
  await source("empty", [], date);
  assert.match((await command()).text, /пока нет/u);
  assert.equal(await store.first("SELECT 1 FROM jobs"), null);
});

test("a private /start recovers a confirmed 403, approval alone never unblocks", async t => {
  let reject = true;
  const { decide, command, settle, store, calls } = await setup(t, "04:08", (method, body) => {
    if (reject && method === "sendMessage" && body.text.includes("Иванов"))
      throw Object.assign(Error("blocked"), { apiRejected: true, errorCode: 403 });
  });
  await decide();
  await settle();
  assert.equal((await store.user(101)).blocked, 1);
  assert.equal((await store.first("SELECT status FROM jobs WHERE kind='card'")).status, "blocked");
  await decide();
  assert.equal((await store.user(101)).blocked, 1);
  reject = false;
  await store.run("UPDATE users SET last_api_at=0");
  assert.equal((await command()).delivered, true);
  await settle();
  assert.equal((await store.user(101)).blocked, 0);
  assert.equal(calls.filter(c => c.method === "pinChatMessage").length, 1);
});

test("the first interactive request adopts a scheduled job without changing its revision", async t => {
  const { publish, store, source, decide, settle, calls } = await setup(t, "20:00");
  await source("future", events, "2026-12-16");
  assert.equal(await publish(new Date()), "queued");
  const revision = async () => (await store.first("SELECT revision FROM jobs WHERE kind='card'")).revision;
  const before = await revision();
  await decide();
  await settle();
  assert.equal(await revision(), before);
  assert.equal(calls.filter(c => c.method === "pinChatMessage").length, 1);
  assert.equal((await store.user(101)).pin_date, "2026-12-16");
});

test("accepting current consent through Telegram /app starts a missing teacher card", async t => {
  const { decide, settle, store, webhook, chat, from, calls } = await setup(t);
  await store.run("UPDATE privacy_accounts SET consent_version=1");
  await decide();
  await settle();
  assert.equal(await store.first("SELECT 1 FROM jobs"), null);
  const agree = () => webhook({ callback_query: { id: "agree", from, data: "privacy:agree:2:app",
    message: { chat, message_id: 23, from: { id: 999, is_bot: true } } } });
  await agree();
  await settle();
  await agree();
  await settle();
  assert.equal(calls.filter(c => c.method === "pinChatMessage").length, 1);
  assert.equal((await store.user(101)).pin_message_id, 71);
});
