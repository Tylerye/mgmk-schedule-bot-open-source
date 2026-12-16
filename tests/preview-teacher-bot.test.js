import test from "node:test";
import assert from "node:assert/strict";
import main from "../cloudflare/worker.js";
import personal from "../personal/worker.js";
import { previewTeacherCard, teacherDayReply } from "../cloudflare/teacher-day.js";
import { relayPersonalUpdate } from "../cloudflare/personal-relay.js";
import { enqueuePersonalUpdate, processPersonalInbox } from "../src/personal/inbox.js";
import { deliverUser } from "../src/personal/delivery.js";
import { groupsKeyboard } from "../src/personal/view.js";
import { clearDirectoryCache } from "../src/personal/miniapp-directory.js";
import { TelegramClient } from "../src/telegram.js";
import { personalFixture, sampleSchedule, installSchedules } from "./helpers/personal-fixture.js";

const now = new Date("2026-12-14T05:30:00Z");
const url = "https://example.invalid/app/";
const from = { id: 7, username: "PreviewUser" };
const chat = { type: "private", id: 7 };
const start = { update_id: 1, message: { from, chat, text: "/start" } };
const bot = { id: 999, is_bot: true };
const buttons = markup => markup.inline_keyboard.flat();
const application = { userId: 7, status: "approved", key: "иванов|аа", label: "Иванов А.А.", curator: "8Са" };

async function setup(t) {
  clearDirectoryCache();
  const f = await personalFixture(["0008_account_privacy.sql", "0012_user_lease.sql"]);
  t.after(() => { f.close(); clearDirectoryCache(); });
  await installSchedules(f.store, [await sampleSchedule("8Са", "2026-12-14")]);
  f.sqlite.prepare("INSERT INTO privacy_accounts(user_id,consent_version,last_active_at) VALUES(7,2,?)").run(Date.now());
  const env = {
    ADMIN_USER_ID: "42", MINIAPP_PREVIEW: "owner,@previewuser", TEACHER_BRANDED_MENU: "true",
    PERSONAL_ENABLED: "true", PERSONAL_MINIAPP: "all", PERSONAL_SHARED_SECRET: "fixture",
    BOT_TOKEN: "999:fixture", TELEGRAM_WEBHOOK_SECRET: "fixture", DRIVE_FOLDER_ID: "fixture_schedule_folder",
    WORKER_PUBLIC_ORIGIN: "https://example.invalid",
    DB: { prepare(sql) {
      assert.equal(sql, "SELECT value FROM teacher_settings WHERE key=?");
      return { bind(key) {
        assert.equal(key, "apply:7");
        return { first: async () => ({ value: JSON.stringify(application) }) };
      } };
    } },
    PERSONAL: { fetch: (target, options) => personal.fetch(new Request(target, options), {
      ...env, DB: f.db, PERSONAL_DELIVERY_ENABLED: "false",
    }, {}) },
  };
  return { ...f, env, changes: () => f.sqlite.prepare("SELECT total_changes() n").get().n };
}

test("group picker and first welcome with open access, without storing a username", async t => {
  const { env, store } = await setup(t);
  env.MINIAPP_PREVIEW = "all";
  let seq = 0;
  async function screen(action) {
    const update_id = ++seq;
    const update = action === "start" ? { ...start, update_id } : { update_id, callback_query: {
      id: String(seq), data: "personal:" + action, from, message: { from: bot, chat, message_id: 22 },
    } };
    const response = await relayPersonalUpdate(env, update);
    assert.equal(response.status, 200);
    const row = await store.first("SELECT * FROM inbox WHERE update_id=?", update_id);
    assert.doesNotMatch(row.payload, /previewuser/iu);
    await processPersonalInbox(store, row, now, { brandedMenu: true, miniAppUrl: url });
    return (await store.all("SELECT payload FROM jobs WHERE kind='reply' AND status='pending'")).map(r => JSON.parse(r.payload));
  }
  await screen("start");
  const [picker] = await screen("lang:ru");
  assert.match(picker.text, /выбери, кто ты/u);
  assert.doesNotMatch(JSON.stringify(picker), /personal:menu|personal:tomorrow|personal:next/u);
  const entry = buttons(picker.keyboard).find(b => b.text === "Открыть приложение");
  assert.equal(entry.web_app.url, url);
  assert.equal(entry.style, "primary");
  assert.ok(entry.icon_custom_emoji_id);
  assert.equal((await screen("groups:0"))[0].keyboard.inline_keyboard[0][0].web_app.url, url);
  assert.match(JSON.stringify(await screen("menu")), /Открыть приложение/u);
  const welcome = await screen("group:8СА");
  assert.ok(welcome.length);
  assert.doesNotMatch(JSON.stringify(welcome), /personal:support|Поддержать автора|все функции бесплатно/iu);
  assert.match(JSON.stringify(await screen("menu")), /personal:support/u);
  assert.doesNotMatch(JSON.stringify(await screen("groups:0")), /web_app/u);
});

test("ordinary first group selection keeps support and no teacher button", async t => {
  const { env, store } = await setup(t);
  env.MINIAPP_PREVIEW = "owner";
  for (const [i, action] of ["lang:ru", "group:8СА"].entries()) {
    await relayPersonalUpdate(env, { update_id: i + 1, callback_query: {
      id: String(i), data: "personal:" + action, from, message: { from: bot, chat, message_id: 22 },
    } });
    const row = await store.first("SELECT * FROM inbox WHERE update_id=?", i + 1);
    assert.equal(JSON.parse(row.payload).preview, undefined);
    await processPersonalInbox(store, row, now, { brandedMenu: true, miniAppUrl: url });
    const screen = JSON.stringify(await store.all("SELECT payload FROM jobs WHERE kind='reply' AND status='pending'"));
    assert.doesNotMatch(screen, /teacher=1/u);
    if (i) assert.match(screen, /personal:support|Поддержать автора/iu);
  }
});

test("PDF numbers on the teacher card refer to individual lessons, including adjacent different subjects", () => {
  const date = "2026-12-14";
  const events = ["Физика", "Математика", "Математика", "История"].map((subject, i) =>
    ({ type: "lesson", number: i + 1, subject, groups: ["8Са"], start: "10:00", end: "10:45" }));
  const { text } = previewTeacherCard(application, [{ date, events }], { action: "full", date }, now, false);
  assert.deepEqual(text.match(/\d-й урок/gu), ["1-й урок", "2-й урок", "3-й урок", "4-й урок"]);
  assert.doesNotMatch(text, /\d-я пара/u);
});

test("approved preview /start, cold and cached directory, edits without D1 writes", async t => {
  const { env, changes } = await setup(t);
  const before = changes();
  const card = await teacherDayReply(env, start, now);
  assert.equal(card.method, "sendMessage");
  assert.match(card.text, /Расписание · Иванов А\. А\./u);
  assert.match(card.text, /1-й урок<\/b> · 08:15–09:00/u);
  assert.match(card.text, /Группа 8Са · каб\. 245/u);
  assert.match(card.text, /Кураторский час/u);
  const keys = buttons(card.reply_markup);
  assert.deepEqual(keys.map(b => b.text), ["Приложение", "Сегодня", "Завтра", "Раньше", "Ближайший день", "Показать все пары"]);
  assert.ok(keys.every(b => b.icon_custom_emoji_id));
  assert.equal(keys[0].web_app.url, url);
  assert.equal(changes(), before);
  const edits = [];
  t.mock.method(TelegramClient.prototype, "editMessage", async (...args) => edits.push(args));
  const message = { from: bot, chat, message_id: 22, reply_markup: card.reply_markup };
  for (const action of ["tomorrow", "previous", "today", "full", "compact", "next"]) {
    const data = buttons(message.reply_markup).find(b => b.callback_data?.includes(":" + action + ":")).callback_data;
    const reply = await teacherDayReply(env, { callback_query: { id: "tap", from, message, data } }, now);
    assert.deepEqual(reply, { method: "answerCallbackQuery", callback_query_id: "tap" });
    const [uid, mid, text, { replyMarkup }] = edits.at(-1);
    assert.equal(uid, 7);
    assert.equal(mid, 22);
    assert.match(text, action === "tomorrow" ? /15 декабря/u : /14 декабря/u);
    message.reply_markup = replyMarkup;
    assert.equal(changes(), before);
  }
  assert.equal(edits.length, 6);
});

test("owner without a username reaches the approved card via the webhook, then taps without admission writes", async t => {
  const { env, changes } = await setup(t);
  env.ADMIN_USER_ID = "7";
  env.MINIAPP_PREVIEW = "owner";
  const prepare = env.DB.prepare;
  let admitted = 0;
  env.DB.prepare = sql => sql.startsWith("INSERT INTO runtime_locks") ? { bind: () => ({}) } : prepare(sql);
  env.DB.batch = async statements => {
    admitted += statements.length;
    return [{ meta: { changes: 1 } }, { meta: { changes: 1 }, results: [{ accepted: 1 }] }];
  };
  const webhook = async update => (await main.fetch(new Request("https://example.invalid/telegram/webhook", {
    method: "POST", headers: { "x-telegram-bot-api-secret-token": "fixture" },
    body: JSON.stringify(update),
  }), env, {})).json();
  const before = changes();
  const actor = { id: 7 };
  const card = await webhook({ ...start, message: { ...start.message, from: actor } });
  assert.equal(card.method, "sendMessage");
  assert.match(card.text, /Расписание · Иванов/u);
  assert.equal(admitted, 2);
  const edit = t.mock.method(TelegramClient.prototype, "editMessage", async () => {});
  const reply = await webhook({ update_id: 2, callback_query: {
    id: "tap", from: actor, data: buttons(card.reply_markup)[1].callback_data,
    message: { chat, from: bot, message_id: 23, reply_markup: card.reply_markup },
  } });
  assert.equal(reply.method, "answerCallbackQuery");
  assert.equal(edit.mock.callCount(), 1);
  assert.equal(admitted, 2);
  assert.equal(changes(), before);
});

test("cold reads honor the existing directory ceiling, with no writes or fallback to a student menu", async t => {
  const { env, sqlite, changes } = await setup(t);
  sqlite.prepare("INSERT INTO budgets(day,rows_read) VALUES(?,700000)").run(new Date().toISOString().slice(0, 10));
  const before = changes();
  const card = await teacherDayReply(env, start, now);
  assert.match(card.text, /Не получилось загрузить/u);
  assert.equal(changes(), before);
});

test("agreement answers every command, duplicate tap, deletion, rate limit and service failure", async t => {
  const { env } = await setup(t);
  const calls = [], pending = [];
  t.mock.method(TelegramClient.prototype, "call", async (method, body) => calls.push({ method, ...body }));
  const prepare = env.DB.prepare;
  env.DB.prepare = sql => sql.startsWith("INSERT INTO runtime_locks") ? { bind: () => ({}) } : prepare(sql);
  env.DB.batch = async () => [{ meta: { changes: 1 } }, { meta: { changes: 1 }, results: [{ accepted: 1 }] }];
  const agree = async (command, version = 2) => main.fetch(new Request("https://example.invalid/telegram/webhook", {
    method: "POST", headers: { "x-telegram-bot-api-secret-token": "fixture" },
    body: JSON.stringify({ update_id: 23, callback_query: { id: "ack", from, message: { chat, from: bot, message_id: 3 },
      data: "privacy:agree:" + version + ":" + command } }),
  }), env, { waitUntil: p => pending.push(p) });
  const check = async command => {
    const reply = await (await agree(command)).json();
    assert.equal(reply.method, "answerCallbackQuery");
    assert.equal(reply.callback_query_id, "ack");
  };
  await check("start");
  const pass = env.PERSONAL.fetch;
  env.PERSONAL.fetch = async (target, options) => target.endsWith("/privacy/entry")
    ? Response.json({ allowed: true, accepted: true }) : pass(target, options);
  for (const command of ["start", "student", "app", "teacher"]) await check(command);
  assert.equal(calls.filter(c => c.method === "sendMessage").length, 1);
  env.PERSONAL.fetch = async () => Response.json({ deleting: true });
  await check("app");
  env.PERSONAL.fetch = async () => new Response(null, { status: 503 });
  assert.equal((await agree("app")).status, 503);
  await Promise.all(pending);
  assert.equal(calls.filter(c => c.method === "answerCallbackQuery").length, 1);
  env.INTERACTIVE_USER = { limit: async () => ({ success: false }) };
  await check("start");
});

test("foreign callback, wrong bot, stale controls and non-preview never edit a message", async t => {
  const { env, changes, sqlite } = await setup(t);
  const markup = (await teacherDayReply(env, start, now)).reply_markup;
  const message = { chat, from: bot, message_id: 22, reply_markup: markup };
  const tap = { id: "tap", from, message, data: buttons(markup)[1].callback_data };
  const edit = t.mock.method(TelegramClient.prototype, "editMessage", async () => {});
  const before = changes();
  for (const patch of [
    { from: { id: 42 } }, { from: { id: 42 }, message: { ...message, chat: { ...chat, id: 42 } } },
    { message: { ...message, from: { ...bot, id: 1000 } } }, { message: { ...message, reply_markup: null } },
    { message: { ...message, chat: { ...chat, type: "group" } } }, { data: "tday:7:full:2026-12-01" },
  ]) {
    const response = await main.fetch(new Request("https://example.invalid/telegram/webhook", {
      method: "POST", headers: { "x-telegram-bot-api-secret-token": "fixture" },
      body: JSON.stringify({ update_id: 22, callback_query: { ...tap, ...patch } }),
    }), env, {});
    assert.deepEqual(await response.json(), { ok: true });
  }
  for (const name of ["off", "owner", "someoneElse"]) {
    const other = { ...start, message: { ...start.message, from: { id: 7, username: name } } };
    assert.equal(await teacherDayReply({ ...env, MINIAPP_PREVIEW: "owner,off" }, other, now), null);
  }
  assert.equal(await teacherDayReply({ ...env, MINIAPP_PREVIEW: "off" }, { callback_query: tap }, now), null);
  assert.equal(await teacherDayReply(env, { message: { ...start.message, text: "/student" } }, now), null);
  const pending = { prepare: () => ({ bind: () => ({ first: async () => ({ value: '{"status":"pending"}' }) }) }) };
  assert.equal(await teacherDayReply({ ...env, DB: pending }, start, now), null);
  assert.equal(changes(), before);
  sqlite.exec("UPDATE privacy_accounts SET deleting=1");
  assert.match((await teacherDayReply(env, { callback_query: tap }, now)).text, /start/u);
  assert.equal(edit.mock.callCount(), 0);
});

test("chat and app selections use admission order, one set of cards and one pin", async t => {
  const { store, sqlite } = await setup(t);
  await installSchedules(store, [await sampleSchedule("8Са", "2026-12-14"), await sampleSchedule("9Са", "2026-12-14")],
    { id: "b".repeat(64), generation: 2 });
  await installSchedules(store, [await sampleSchedule("8Са", "2026-12-15"), await sampleSchedule("9Са", "2026-12-15")],
    { id: "c".repeat(64), generation: 3 });
  const put = async (id, seq, group) => {
    const update = { userId: id, update_id: seq, requirePrivacy: true, action: "group:" + group,
      ...(seq < 0 ? { source: "miniapp", onboarding: true } : { acknowledged: true, preview: true, messageId: 22 }) };
    await enqueuePersonalUpdate(store, update, +now);
    return store.first("SELECT * FROM inbox WHERE update_id=?", seq);
  };
  const run = row => processPersonalInbox(store, row, now, { miniAppUrl: url });
  const costs = [];
  let clock = +now;
  for (const [id, first, last, expected] of [[11, 101, -11, "8СА"], [12, -12, 102, "9СА"], [13, -13, -33, "9СА"],
    [14, 104, -14, "9СА"], [15, -15, -35, "8СА"]]) {
    await store.run("INSERT INTO privacy_accounts(user_id,consent_version,last_active_at) VALUES(?,2,?)", id, +now);
    await store.run("INSERT INTO users(user_id,screen,language) VALUES(?,'groups:22','en')", id);
    const a = await put(id, first, "8СА"), b = await put(id, last, expected);
    assert.deepEqual(await run(b), { earlier: first });
    await Promise.all([run(a), run(b)]);
    if ((await store.first("SELECT status FROM inbox WHERE update_id=?", last)).status === "pending") await run(b);
    const u = await store.user(id);
    assert.deepEqual([u.group_id, u.epoch, u.language], [expected, expected === "8СА" ? 2 : 3, "en"]);
    const sent = [], pins = [];
    const client = { async call(method, body) {
      if (method === "sendMessage") { sent.push(body.text); return { message_id: 50 + sent.length }; }
      if (method === "pinChatMessage") pins.push(body.message_id);
      return true;
    } };
    for (let i = 1; i <= 12; i++) await deliverUser(store, client, id, { now: new Date(clock += 5000) });
    assert.equal(sent.filter(text => text.includes("МАТЕМАТИКА")).length, 2);
    assert.equal(pins.length, 1);
    assert.equal((await store.user(id)).pin_message_id, pins[0]);
    assert.deepEqual((await store.all("SELECT group_id FROM cards WHERE user_id=?", id)).map(r => r.group_id), [expected, expected]);
  }
  for (const [id, seq] of [[21, 201], [22, -202]]) {
    await store.run("INSERT INTO privacy_accounts(user_id,consent_version,last_active_at) VALUES(?,2,?)", id, +now);
    await store.run("INSERT INTO users(user_id,screen) VALUES(?,'groups:22')", id);
    const changes = () => sqlite.prepare("SELECT total_changes() n").get().n;
    const before = changes();
    await run(await put(id, seq, "8СА"));
    costs.push(changes() - before);
    const jobs = (await store.all("SELECT payload FROM jobs WHERE user_id=? AND kind='reply' AND status='pending'", id)).map(j => JSON.parse(j.payload));
    assert.ok(jobs.some(j => j.editId === 22 && j.text.includes("Сейчас пришлю")));
    assert.ok(jobs.some(j => j.after && j.text.includes("Привет")));
  }
  assert.ok(costs[1] <= costs[0] + 1);
  console.log("First selection SQLite changes, chat/app:", costs);
});

test("picker pages keep both arrows blue and work without a Mini App URL", () => {
  const groups = Array.from({ length: 22 }, (_, i) => ({ id: i + "ТС", displayName: i + "ТС" }));
  const user = { language: "ru" };
  const page = buttons(groupsKeyboard(groups, user, 1, true, url));
  for (const action of ["groups:0", "groups:2"]) {
    const arrow = page.find(b => b.callback_data === "personal:" + action);
    assert.ok(arrow.icon_custom_emoji_id);
    assert.equal(arrow.style, "primary");
  }
  const fallback = buttons(groupsKeyboard(groups, user, 1, true));
  assert.ok(fallback.some(b => b.callback_data === "personal:group:10ТС"));
  assert.ok(fallback.some(b => b.callback_data === "personal:menu"));
  assert.ok(!fallback.some(b => b.web_app));
});

test("a newly sent picker is replaced by its own receipt after a Mini App selection", async t => {
  const { store } = await setup(t);
  const calls = [];
  const client = { async call(method, body) {
    calls.push({ method, body });
    return method === "sendMessage" ? { message_id: 57 } : true;
  } };
  const tap = async update => {
    await enqueuePersonalUpdate(store, { userId: 7, requirePrivacy: true, ...update }, +now);
    await processPersonalInbox(store, await store.first("SELECT * FROM inbox WHERE update_id=?", update.update_id), now, { miniAppUrl: url });
  };
  await tap({ update_id: 91, action: "lang:ru", preview: true });
  await deliverUser(store, client, 7, { now });
  assert.equal((await store.user(7)).screen, "groups:57");
  await tap({ update_id: -92, action: "group:8СА", source: "miniapp", onboarding: true, messageId: 999 });
  await tap({ update_id: -93, action: "group:8СА", source: "miniapp", onboarding: true });
  await deliverUser(store, client, 7, { now: new Date(+now + 5000) });
  assert.equal(calls[1].method, "editMessageText");
  assert.equal(calls[1].body.message_id, 57);
  assert.match(calls[1].body.text, /Сейчас пришлю расписание/u);
});
