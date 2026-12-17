import test from "node:test";
import assert from "node:assert/strict";
import { personalFixture, sampleSchedule } from "./helpers/personal-fixture.js";
import { teacherFixture, events, date, at } from "./helpers/teacher-delivery.js";
import { teacherGroup } from "../src/personal/teacher-card.js";
import { nextRenderAt } from "../src/personal/view.js";
import { checkTeacherCards, publishApprovedTeachers, teacherDayReply } from "../cloudflare/teacher-day.js";
import { DatabaseSync } from "node:sqlite";
import { sqliteAdapter } from "./helpers/sqlite-adapter.js";

async function setup(t) {
  const f = await personalFixture(["0008_account_privacy.sql","0012_user_lease.sql"]);
  t.after(() => f.close());
  f.store.userLease = f.store.leaseSchema = true;
  return { ...f, ...await teacherFixture(f.store) };
}
const correction = room => events.map((e,i) => i === 4 ? { ...e, room } : e);

test("Main passes only confirmed accounts and authenticates a teacher mode tap", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE teacher_settings(key TEXT PRIMARY KEY,value TEXT)");
  for (const id of [101,102,103,104]) db.prepare("INSERT INTO teacher_settings VALUES(?,?)").run("apply:" + id,
    JSON.stringify({ userId: id === 104 ? 105 : id, status: id === 103 ? "pending" : "approved",
      key: "иванов|аа", label: "Иванов А.А.", first: "private" }));
  const requests = [];
  let outcome = "queued";
  const env = { DB: sqliteAdapter(db), TEACHER_AUTOCARDS: "true", PERSONAL_ENABLED: "true", MINIAPP_PREVIEW: "all",
    PERSONAL_MINIAPP: "all", MINIAPP_URL: "https://example.invalid/app/", PERSONAL_SHARED_SECRET: "fixture", BOT_TOKEN: "99:fixture",
    PERSONAL: { fetch: async (url, opts) => {
      assert.equal(new URL(url).pathname, "/teacher-card");
      requests.push(JSON.parse(opts.body)); return Response.json({ outcome });
    } } };
  await publishApprovedTeachers(env);
  assert.deepEqual(requests.map(r => r.userId), [101, 102]);
  assert.equal(requests[0].first, undefined);
  const chat = { type: "private", id: 101 }, from = { id: 101 };
  assert.match((await teacherDayReply(env, { message: { from, chat, text: "/start" } }, at("07:00"))).text, /очереди/u);
  const data = "tcard:101:full:" + date;
  const tap = { from, data, id: "tap", message: { chat, from: { id: 99, is_bot: true }, message_id: 11,
    reply_markup: { inline_keyboard: [[{ callback_data: data }]] } } };
  assert.equal((await teacherDayReply(env, { callback_query: tap }, at("07:00"))).method, "answerCallbackQuery");
  assert.deepEqual(requests.at(-1).view, { mode: "full", date, messageId: 11 });
  tap.from = { id: 102 };
  assert.equal(await teacherDayReply(env, { callback_query: tap }, at("07:00")), null);
  assert.equal(requests.length, 4);
  tap.from = from;
  for (outcome of ["pending", "busy", "unavailable"]) {
    const start = await teacherDayReply(env, { message: { from, chat, text: "/start" } }, at("07:00"));
    assert.equal(start.queued, undefined);
    assert.match(start.text, /очереди|через минуту/u);
    assert.match((await teacherDayReply(env, { callback_query: tap }, at("07:00"))).text, /очереди|через минуту/u);
  }
  outcome = "skipped";
  assert.match((await teacherDayReply(env, { callback_query: tap }, at("07:00"))).text, /start/u);
});

test("a rejected edit never replaces the teacher's message or sends an alert", async t => {
  const { calls, publish, drain, source, client, store } = await setup(t);
  await publish(at("06:30")); await drain(at("06:30"));
  const original = client.call;
  client.call = async (method, body) => {
    if (method === "editMessageText") throw Object.assign(Error("missing"), {
      apiRejected: true, errorCode: 400, description: "message to edit not found" });
    return original(method, body);
  };
  await source("b", correction("303"));
  await publish(at("07:00")); await drain(at("07:00"));
  await publish(at("07:01")); await drain(at("07:01"));
  assert.equal((await store.user(101)).pin_message_id, 11);
  assert.equal(calls.length, 3);
  assert.equal((await store.first("SELECT status FROM jobs WHERE kind='card'")).status, "failed");
});

test("teacher uses the card, pin and due lanes, retains the receipt on a correction", async t => {
  const { calls, publish, drain, deliver, source, store } = await setup(t);
  await publish(at("06:30"));
  await drain(at("06:30"));
  assert.deepEqual(calls.map(c => c.method), ["sendMessage","pinChatMessage","unpinChatMessage"]);
  assert.equal(calls[2].body.message_id, 5);
  const user = await store.user(101);
  assert.equal(user.group_id, null);
  assert.equal(user.pin_message_id, 11);
  assert.equal(user.next_due, at("08:15").getTime());
  await publish(at("06:31"));
  await drain(at("06:31"));
  assert.equal(calls.length, 3);
  await deliver(at("08:15"), true);
  assert.match(calls.at(-1).body.text, /Сейчас/u);
  assert.equal(calls.at(-1).body.message_id, 11);
  await store.run("UPDATE users SET next_due=? WHERE user_id=101", at("08:18").getTime());
  await deliver(at("08:18"), true);
  assert.equal(calls.length, 4);
  await deliver(at("09:00"), true);
  assert.doesNotMatch(calls.at(-1).body.text, /Сейчас/u);
  const before = calls.length;
  await source("b", correction("303"));
  await publish(at("09:01"));
  await drain(at("09:01"));
  assert.deepEqual(calls.slice(before).map(c => c.method), ["editMessageText","sendMessage"]);
  assert.match(calls.at(-2).body.text, /303/u);
  assert.equal(calls.at(-2).body.message_id, 11);
  assert.match(calls.at(-1).body.text, /изменилось/u);
  assert.equal((await store.card({ user_id: 101, group_id: teacherGroup }, date)).parts[0].id, 11);
  await source("c", correction("303"));
  await publish(at("09:02"));
  await drain(at("09:02"));
  assert.equal(calls.length, before + 2);
});

test("the 06:30 teacher card uses the teacher's sound preference and pins silently", async t => {
  for (const sound of [0, 1]) await t.test("sound " + sound, async sub => {
    const { calls, publish, drain, store } = await setup(sub);
    await store.run("UPDATE users SET sound=? WHERE user_id=101", sound);
    assert.equal(await publish(at("06:29")), "skipped");
    await drain(at("06:29"));
    assert.deepEqual(calls, []);
    assert.equal(await publish(at("06:30")), "queued");
    await drain(at("06:30"));
    const [card, pin] = calls;
    assert.equal(card.method, "sendMessage");
    assert.equal(card.body.disable_notification, !sound);
    assert.equal(pin.method, "pinChatMessage");
    assert.equal(pin.body.disable_notification, true);
    assert.equal(pin.body.message_id, 11);
  });
});

test("the next teacher autocard edits out the removed curator hour on the same message", async t => {
  const { calls, publish, drain, store } = await setup(t);
  const schedule = await sampleSchedule("8Са", date);
  schedule.timeline.push({ type: "curator_hour", start: "14:35", end: "15:20" });
  await store.run("INSERT INTO datasets(id,date,generation,manifest,expected_count,status) VALUES('a',?,1,'{}',1,'ready')", date);
  await store.run("INSERT INTO snapshots(dataset_id,group_id,hash,payload) VALUES('a','8СА',?,?)", schedule.hash, JSON.stringify(schedule));
  assert.equal(await publish(at("06:30"), { curator: "8Са" }), "queued");
  await drain(at("06:30"));
  assert.match(calls[0].body.text, /Кураторский час/u);
  const previous = calls.length;
  assert.equal(await publish(at("06:31"), { curator: null }), "queued");
  await drain(at("06:31"));
  const changed = calls.slice(previous).find(call => call.method === "editMessageText");
  assert.equal(changed?.body.message_id, 11);
  assert.doesNotMatch(changed.body.text, /Кураторский час/u);
  assert.equal((await store.user(101)).pin_message_id, 11);
});

test("teacher changes coalesce, respect preferences and keep an empty day on the same ID", async t => {
  const { calls, publish, drain, deliver, source, store } = await setup(t);
  await publish(at("06:30")); await drain(at("06:30"));
  await source("b", correction("202"));
  await publish(at("07:00")); await deliver(at("07:00"));
  await source("c", correction("303"));
  await publish(at("07:01")); await drain(at("07:01"));
  assert.equal(calls.filter(c => c.method === "sendMessage").length, 2);
  assert.match(calls.at(-1).body.text, /изменилось/u);
  await store.run("UPDATE users SET changes=0 WHERE user_id=101");
  await source("d", []);
  await publish(at("07:03")); await drain(at("07:03"));
  assert.equal(calls.at(-1).body.message_id, 11);
  assert.match(calls.at(-1).body.text, /не указаны/u);
  assert.equal(calls.filter(c => c.method === "sendMessage").length, 2);
});

test("teacher navigation and pin rollover never replace an existing card", async t => {
  const { calls, publish, drain, source, store } = await setup(t);
  await publish(at("06:30")); await drain(at("06:30"));
  await publish(at("09:05"), { view: { date, mode: "full", messageId: 11 } });
  await drain(at("09:05"));
  assert.equal(calls.at(-1).body.message_id, 11);
  assert.match(calls.at(-1).body.text, /08:15/u);
  await source("tomorrow", events, "2026-12-16");
  await publish(at("15:59")); await drain(at("15:59"));
  assert.equal((await store.user(101)).pin_message_id, 11);
  await publish(at("16:00")); await drain(at("16:00"));
  assert.equal((await store.user(101)).pin_date, "2026-12-16");
  assert.equal(calls.at(-1).body.message_id, 11);
  assert.equal(calls.filter(c => c.method === "sendMessage").length, 2);
  assert.equal(nextRenderAt({ teacherDay: true, date, timeline: [{ type: "curator_hour", start: "09:00", end: "09:30" }] },
    at("08:30"), { mode: "full" }), at("09:00").getTime());
});

test("teacher skips student profiles, deletion, pause and ambiguous first send", async t => {
  const { calls, publish, drain, client, store } = await setup(t);
  for (const sql of ["UPDATE users SET group_id='1A'", "UPDATE users SET group_id=NULL,paused=1",
    "UPDATE users SET paused=0,blocked=1", "UPDATE privacy_accounts SET deleting=1", "UPDATE users SET blocked=0"]) {
    await store.run(sql);
    assert.equal(await publish(at("06:30")), "skipped");
  }
  await store.run("UPDATE privacy_accounts SET deleting=0");
  client.call = async method => { calls.push(method); throw Error("timeout"); };
  await publish(at("06:30")); await drain(at("06:30"));
  await publish(at("06:31")); await drain(at("06:31"));
  assert.deepEqual(calls, ["sendMessage"]);
  assert.equal((await store.first("SELECT status FROM operations WHERE user_id=101")).status, "uncertain");
});

test("a teacher start reports the actual lock, revision and queue result", async t => {
  const { store, publish } = await setup(t);
  const now = at("07:00"), start = () => publish(now, { start: true });
  await store.lock(101, +now, async () => assert.equal(await start(), "busy"));
  assert.equal(await store.first("SELECT 1 FROM jobs"), null);
  assert.equal(await start(), "queued");
  assert.equal(await start(), "pending");
  for (const status of ["uncertain", "failed"]) {
    await store.run("UPDATE jobs SET status=?", status);
    assert.equal(await start(), "unavailable");
    assert.equal((await store.first("SELECT status FROM jobs")).status, status);
  }
  await store.run("UPDATE jobs SET status='done'");
  const lock = store.lock.bind(store);
  store.lock = async (...args) => {
    await store.run("UPDATE jobs SET revision=revision+1");
    return lock(...args);
  };
  assert.equal(await start(), "busy");
  assert.equal((await store.first("SELECT status FROM jobs")).status, "done");
});

test("Main persists only teacher failure and recovery transitions", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE teacher_settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE app_state(id INTEGER PRIMARY KEY,json TEXT,updated_at TEXT)");
  db.prepare("INSERT INTO teacher_settings VALUES('apply:101',?)").run(JSON.stringify({
    userId: 101, key: "key", label: "label", status: "approved" }));
  db.prepare("INSERT INTO app_state VALUES(1,?,NULL)").run(JSON.stringify({ health: { other: 1 } }));
  let failed = true;
  const env = { DB: sqliteAdapter(db), TEACHER_AUTOCARDS: "true", PERSONAL_ENABLED: "true",
    MINIAPP_PREVIEW: "all", PERSONAL_SHARED_SECRET: "fixture",
    PERSONAL: { fetch: async () => failed ? new Response(null, { status: 503 }) : Response.json({ outcome: "skipped" }) } };
  const health = () => JSON.parse(db.prepare("SELECT json FROM app_state").get().json).health;
  for (const [time, expected] of [["07:00", 1], ["07:01", 0], ["07:02", 1], ["07:03", 0]]) {
    failed = time < "07:02";
    await checkTeacherCards(env, at(time));
    assert.equal(db.prepare("SELECT changes() n").get().n, expected);
    assert.equal(health().other, 1);
    assert.equal(health().teacherCards.status, failed ? "failed" : "ok");
    assert.equal(health().teacherCards.failedAt ?? null, failed ? at("07:00").toISOString() : null);
  }
});

test("retired teacher command and old consent never record a privacy entry", async () => {
  const { telegramPrivacy } = await import("../cloudflare/account-privacy.js");
  const from = { id: 101 }, message = { from, chat: { id: 101, type: "private" }, text: "/teacher" };
  let calls = 0;
  const env = { PERSONAL: { fetch() { calls++; throw Error(); } }, PERSONAL_SHARED_SECRET: "fixture" };
  assert.deepEqual(await telegramPrivacy(env, { message }), {});
  assert.deepEqual(await telegramPrivacy(env, { callback_query: { message, from, data: "privacy:agree:2:teacher" } }), {});
  assert.equal(calls, 0);
});

test("idle teacher poll honors the issuance boundary and invalidates a changed profile", async t => {
  const { nextTeacherCheck } = await import("../src/personal/teacher-publication.js");
  assert.equal(nextTeacherCheck(at("06:28")), at("06:30").getTime());
  assert.equal(nextTeacherCheck(at("15:58")), at("16:00").getTime());
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE teacher_settings(key TEXT PRIMARY KEY,value TEXT)");
  const set = label => db.prepare("INSERT OR REPLACE INTO teacher_settings VALUES('apply:101',?)")
    .run(JSON.stringify({ userId: 101, key: "key", label, status: "approved" }));
  set("first");
  let calls = 0, now = at("15:58");
  const env = { DB: sqliteAdapter(db), TEACHER_AUTOCARDS: "true", PERSONAL_ENABLED: "true", MINIAPP_PREVIEW: "all",
    PERSONAL_SHARED_SECRET: "fixture", PERSONAL: { fetch: async () => {
      calls++;
      return Response.json({ outcome: "skipped", nextCheckAt: nextTeacherCheck(now) });
    } } };
  await publishApprovedTeachers(env, now);
  await publishApprovedTeachers(env, now = at("15:59"));
  assert.equal(calls, 1);
  await publishApprovedTeachers(env, now = at("16:00"));
  set("second");
  await publishApprovedTeachers(env, now = at("16:01"));
  assert.equal(calls, 3);
});

test("teacher resume restores the live deadline on the same receipt", async t => {
  const { enqueuePersonalUpdate, processPersonalInbox } = await import("../src/personal/inbox.js");
  const { store, calls, publish, drain, deliver } = await setup(t);
  await publish(at("06:30")); await drain(at("06:30"));
  for (const [update_id, time, paused] of [[-1,"07:00",1],[-2,"07:10",0]]) {
    const now = at(time);
    await enqueuePersonalUpdate(store, { userId: 101, update_id, source: "miniapp", teacherPreferences: true,
      requirePrivacy: true, action: "toggle:paused" }, +now);
    await processPersonalInbox(store, await store.first("SELECT * FROM inbox WHERE update_id=?", update_id), now);
    const user = await store.user(101);
    assert.equal(user.paused, paused);
    assert.equal(user.next_due, paused ? null : +now);
  }
  await deliver(at("07:11"), true);
  assert.equal((await store.user(101)).next_due, +at("08:15"));
  await deliver(at("08:15"), true);
  assert.equal(calls.at(-1).method, "editMessageText");
  assert.equal(calls.at(-1).body.message_id, 11);
  assert.equal(calls.filter(c => c.method === "sendMessage").length, 1);
});

test("late today displaces an early future teacher pin only until 16:00", async t => {
  const { store, calls, source, publish, drain } = await setup(t);
  await store.run("UPDATE users SET pin_date=NULL,pin_message_id=NULL");
  await source("none", []);
  await source("tomorrow", events, "2026-12-16");
  await publish(at("04:08"), { start: true }); await drain(at("04:08"));
  assert.equal((await store.user(101)).pin_date, "2026-12-16");
  await source("today", events);
  await publish(at("06:30")); await drain(at("06:30"));
  assert.equal((await store.user(101)).pin_date, date);
  const { enqueueDue } = await import("../src/personal/delivery.js");
  await enqueueDue(store, +at("16:00"), 101, true);
  await drain(at("16:00"));
  assert.equal((await store.user(101)).pin_message_id, 11);
  assert.deepEqual(calls.filter(c => c.method === "pinChatMessage").map(c => c.body.message_id), [11,12,11]);
  assert.equal(calls.filter(c => c.method === "sendMessage").length, 2);
});

test("personal weeks isolate ambiguous initials without narrowing general search", async t => {
  const { store, source, publish, drain } = await setup(t);
  const { teacherWeek } = await import("../src/personal/teacher-day.js");
  const { directoryView } = await import("../src/personal/miniapp-directory.js");
  await source("short", [{ ...events[0], teacher: "Иванов А." }, events[1]]);
  await publish(at("06:30")); await drain(at("06:30"));
  await source("other", [{ ...events[2], teacher: "Иванов А.Б." }], "2026-12-16");
  assert.equal(await publish(at("07:00")), "queued");
  await drain(at("07:00"));
  const updated = await store.card({ user_id: 101, group_id: teacherGroup }, date);
  assert.deepEqual(updated.schedule.timeline.map(e => e.number), [2]);
  assert.equal(updated.parts[0].id, 11);
  assert.equal(await publish(at("07:01")), "skipped");
  const query = { userId: 101, kind: "teacher", week: true, id: "иванов|аа" };
  const day = async id => (await teacherWeek(store, { ...query, id, botDay: date }, at("07:00"))).days[0];
  const personal = await day(query.id);
  assert.deepEqual(personal.events.map(e => e.number), [2]);
  assert.match(personal.notes[0], /инициалы.*1/u);
  assert.equal((await day("иванов|аб")).events.length, 0);
  assert.equal((await day("иванов|а")).events.length, 0);
  const search = await directoryView(store, 101, query, at("07:00"));
  assert.equal(search.days.find(d => d.date === date).events.length, 2);
  await source("only", [], "2026-12-16");
  assert.equal((await day(query.id)).events.length, 2);
});
