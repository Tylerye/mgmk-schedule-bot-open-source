import test from "node:test";
import assert from "node:assert/strict";
import { personalFixture, sampleSchedule, installSchedules } from "./helpers/personal-fixture.js";
import { beginDataset, stageSchedules, finishDataset, fanoutBatch } from "../src/personal/ingest.js";
import { collectPersonalUpdate, enqueuePersonalUpdate, processPersonalInbox } from "../src/personal/inbox.js";
import { deliverUser, enqueueDue, telegramOperation } from "../src/personal/delivery.js";
import { renderPersonal } from "../src/personal/view.js";
import { screenHash } from "../src/personal/screen-state.js";
import { relayPersonalUpdate, pilotAllowed } from "../cloudflare/personal-relay.js";

const now = new Date("2026-11-12T07:00:00+03:00");
const message = (id, text, update_id = 1) => ({ update_id, message: { from: { id }, chat: { id, type: "private" }, text } });
const callback = (id, action, update_id) => ({ update_id, callback_query: { id: `cb${update_id}`, from: { id }, data: `personal:${action}`, message: { message_id: 1, chat: { id, type: "private" } } } });

test("the clock keeps an unchanged card with its old color and removes color on the next real edit", async t => {
  const fixture = await personalFixture();
  t.after(() => fixture.close());
  const { store } = fixture, schedule = await sampleSchedule();
  await installSchedules(store, [schedule]);
  await store.run("INSERT INTO users(user_id,group_id,next_due) VALUES(100,?,?)", schedule.canonicalGroup, +now);
  await store.setSetting("auto-pin:100", false);
  const user = await store.user(100);
  const rendered = renderPersonal(schedule, user, { now, branded: true });
  const legacy = structuredClone(rendered.keyboard);
  const position = legacy.inline_keyboard.findIndex(row => row[0].callback_data?.startsWith("personal:view:"));
  const [{ icon_custom_emoji_id, ...toggle }] = legacy.inline_keyboard[position];
  legacy.inline_keyboard[position] = [{ ...toggle, style: "primary", icon_custom_emoji_id }];
  const original = JSON.stringify([{ id: 77, hash: screenHash(rendered.parts[0], legacy) }]);
  await store.run("INSERT INTO cards(user_id,group_id,date,parts,schedule_hash,schedule_payload) VALUES(100,?,?,?,?,?)",
    schedule.canonicalGroup, schedule.date, original, schedule.hash, JSON.stringify(schedule));
  await enqueueDue(store, +now, 100, true);
  assert.equal(await store.first("SELECT 1 FROM jobs WHERE kind='card' AND status='pending'"), null);
  assert.equal((await store.first("SELECT parts FROM cards WHERE user_id=100")).parts, original);

  const later = new Date("2026-11-12T10:00:00+03:00"), calls = [];
  await enqueueDue(store, +later, 100, true);
  await deliverUser(store, { async call(method, body) { calls.push({ method, body }); return true; } },
    100, { now: later, brandedMenu: true });
  assert.deepEqual(calls.map(call => call.method), ["editMessageText"]);
  assert.equal(calls[0].body.message_id, 77);
  assert.ok(calls[0].body.reply_markup.inline_keyboard.flat().every(button => !Object.hasOwn(button, "style")));
});

test("staging is atomic, older generations cannot replace newer; one group's data stays isolated", async t => {
  const f = await personalFixture(); t.after(() => f.close());
  const a = await sampleSchedule(), b = await sampleSchedule("8ТС");
  const input = { id: "b".repeat(64), date: a.date, generation: 2, observations: [{ group: a.group, date: a.date }, { group: b.group, date: b.date }],
    manifest: { [a.canonicalGroup]: a.hash, [b.canonicalGroup]: b.hash } };
  await beginDataset(f.store, input);
  await stageSchedules(f.store, input.id, [a]);
  assert.deepEqual(await f.store.schedules(a.canonicalGroup), []);
  await assert.rejects(finishDataset(f.store, input.id), /Incomplete/u);
  assert.equal((await f.store.all("SELECT * FROM jobs")).length, 0);
  await stageSchedules(f.store, input.id, [b]); await finishDataset(f.store, input.id);
  const older = structuredClone(a); older.hash = "f".repeat(64); older.lessons[0].variants[0].subject = "УСТАРЕВШЕЕ";
  older.timeline.find(e => e.number === 1).variants[0].subject = "УСТАРЕВШЕЕ";
  await installSchedules(f.store, [older], { generation: 1 });
  assert.equal((await f.store.schedules(a.canonicalGroup))[0].hash, a.hash);
  assert.equal((await f.store.schedules(b.canonicalGroup))[0].canonicalGroup, "8ТС");
});

test("a repeat start resumes group selection only after choosing a language", async t => {
  const f = await personalFixture(); t.after(() => f.close());
  for (let i = 1; i <= 11; i++) await f.store.run("INSERT INTO catalog(id,payload) VALUES(?,?)",
    i + "А", JSON.stringify({ id: i + "А", displayName: i + "А" }));
  let n = 0;
  async function tap(raw) {
    await enqueuePersonalUpdate(f.store, collectPersonalUpdate(raw), +now);
    await processPersonalInbox(f.store, await f.store.first("SELECT * FROM inbox WHERE update_id=?", n), now, { brandedMenu: true });
    const row = await f.store.first("SELECT payload FROM jobs WHERE kind='reply' AND status='pending' ORDER BY rowid DESC LIMIT 1");
    return JSON.parse(row.payload).keyboard.inline_keyboard.flat();
  }
  for (const [id, lang] of [[100, "ru"], [200, "en"]]) {
    const start = () => tap(message(id, "/start", ++n));
    for (const keys of [await start(), await start()]) {
      assert.deepEqual(keys.map(b => b.text), ["Русский", "English"]);
      assert.ok(keys.every(b => b.style === "primary"));
    }
    await tap(callback(id, "lang:" + lang, ++n));
    const groups = await start();
    assert.equal(groups.find(b => b.callback_data === "personal:groups:1").style, "primary");
    assert.equal(groups.find(b => b.callback_data === "personal:groups:0").style, undefined);
    assert.equal((await f.store.user(id)).language, lang);
  }
});

test("a missing group gets a specific explanation, not a placeholder card", async t => {
  const { store, close } = await personalFixture();
  t.after(close);
  await installSchedules(store, [await sampleSchedule("22МД", "2026-11-11")]);
  await installSchedules(store, [await sampleSchedule("8ТС")], { id: "b".repeat(64), generation: 2 });
  for (const [id, lang] of [[100, "ru"], [101, "en"]]) {
    await store.run("INSERT INTO users(user_id,language) VALUES(?,?)", id, lang);
    await enqueuePersonalUpdate(store, collectPersonalUpdate(callback(id, "group:22МД", id)), +now);
    await processPersonalInbox(store, await store.first("SELECT * FROM inbox WHERE update_id=?", id), now);
    const jobs = await store.all("SELECT kind,payload FROM jobs WHERE user_id=?", id);
    assert.ok(!jobs.some(j => ["card", "pin"].includes(j.kind)));
    const replies = jobs.filter(j => j.kind === "reply").map(j => JSON.parse(j.payload).text).join(" ");
    assert.match(replies, lang === "ru" ? /Группы 22МД нет в последних расписаниях[\s\S]*сюда придет карточка/u
      : /Group 22МД isn’t in the latest timetables[\s\S]*send the card here/u);
    assert.doesNotMatch(replies, /Расписания на этот день пока нет|No timetable for this day/u);
  }
});

test("joining after multiple publications covers later dates even without a new group revision", async t => {
  const { store, close } = await personalFixture();
  t.after(close);
  const at = new Date("2026-12-11T15:40:00+03:00");
  const dates = ["2026-12-11", "2026-12-12", "2026-12-14"];
  for (const [i, date] of ["2026-12-10", ...dates].entries()) {
    await installSchedules(store, [await sampleSchedule("8ТС", date)], { id: "abcd"[i].repeat(64), generation: i + 1 });
  }
  async function tap(action, n) {
    await enqueuePersonalUpdate(store, collectPersonalUpdate(callback(100, action, n)), +at);
    await processPersonalInbox(store, await store.first("SELECT * FROM inbox WHERE update_id=?", n), at);
  }
  const pending = async () => (await store.all("SELECT date FROM jobs WHERE user_id=100 AND kind='card' AND status='pending' ORDER BY date")).map(row => row.date);
  await tap("group:8ТС", 1);
  assert.deepEqual(await pending(), dates);
  await store.run("UPDATE jobs SET status='done' WHERE user_id=100");
  await tap("group:8ТС", 2);
  assert.deepEqual(await pending(), dates.slice(0, 2));
  await tap("toggle:paused", 3);
  await tap("toggle:paused", 4);
  assert.deepEqual(await pending(), dates);
  await store.run("UPDATE jobs SET status='done' WHERE kind<>'card'");
  const sent = [];
  const client = { async call(method) {
    if (method === "sendMessage") { sent.push(method); return { message_id: sent.length }; }
    return true;
  } };
  for (let i = 0; i < 6; i++) await deliverUser(store, client, 100, { now: new Date(+at + 5000 * i) });
  assert.equal(sent.length, 3);
  assert.deepEqual((await store.all("SELECT date FROM cards WHERE user_id=100 ORDER BY date")).map(row => row.date), dates);
});

test("onboarding, duplicate webhook, repeat start, language/group change, support once and pause", async t => {
  const f = await personalFixture(); t.after(() => f.close());
  await installSchedules(f.store, [await sampleSchedule(), await sampleSchedule("8ТС")]);
  let n = 0;
  async function input(raw) {
    const u = collectPersonalUpdate(raw); assert.ok(u); await enqueuePersonalUpdate(f.store, u, now.getTime());
    const row = await f.store.first("SELECT * FROM inbox WHERE update_id=?", u.update_id); await processPersonalInbox(f.store, row, now); return u;
  }
  const start = message(100, "/start", ++n); await input(start); await input(start);
  assert.equal((await f.store.all("SELECT * FROM inbox")).length, 1);
  await input(callback(100, "lang:en", ++n)); await input(callback(100, "group:8СА", ++n));
  const user = await f.store.user(100); assert.equal(user.language, "en"); assert.equal(user.group_id, "8СА"); assert.equal(user.support_seen, 1);
  const epoch = user.epoch;
  await input(message(100, "/start", ++n)); assert.equal((await f.store.user(100)).epoch, epoch);
  await input(callback(100, "group:8ТС", ++n)); assert.equal((await f.store.user(100)).epoch, epoch + 1);
  assert.equal((await f.store.user(100)).support_seen, 1);
  await input(callback(100, "toggle:paused", ++n));
  assert.equal((await f.store.user(100)).paused, 1);
  const oldJobs = await f.store.all("SELECT * FROM jobs WHERE kind='card'"); assert.ok(oldJobs.some(j => j.epoch < epoch + 2));
  const client = { call() { throw new Error("Should not send stale jobs"); } };
  // Cancelled jobs do not reach Telegram after changing subscriptions.
  await f.store.run("UPDATE jobs SET status='done' WHERE kind<>'card'");
  for (let i = 0; i < 3; i++) await deliverUser(f.store, client, 100, { now });
  assert.equal((await f.store.all("SELECT * FROM operations")).length, 0);
  assert.equal(await enqueuePersonalUpdate(f.store, collectPersonalUpdate(message(100, "private conversation"))), false);
});

test("a refused global Telegram slot records no send intent or chat stamp", async t => {
  const f = await personalFixture(); t.after(() => f.close()); await f.store.run("INSERT INTO users(user_id) VALUES(100)");
  const user = await f.store.user(100), before = user.last_api_at;
  await f.store.run("INSERT INTO rate_gate(key,next_at) VALUES('telegram',?) ON CONFLICT(key) DO UPDATE SET next_at=excluded.next_at", now.getTime() + 60000);
  let calls = 0;
  const client = { async call() { calls++; return { message_id: 5 }; } };
  assert.ok((await telegramOperation(f.store, client, user, "send", "sendMessage", { text: "x" }, now.getTime())).retryAt > now.getTime());
  assert.equal(calls, 0);
  assert.equal(await f.store.first("SELECT 1 FROM operations"), null);
  assert.equal((await f.store.user(100)).last_api_at, before);
  await f.store.run("UPDATE rate_gate SET next_at=0");
  assert.equal((await telegramOperation(f.store, client, user, "send", "sendMessage", { text: "x" }, now.getTime())).done, true);
  assert.equal(calls, 1);
  assert.equal((await f.store.first("SELECT status FROM operations WHERE id='100:send'")).status, "succeeded");
  assert.equal((await f.store.user(100)).last_api_at, now.getTime());
});

test("a slot claimed with the lease is not reused once stale or under cooldown", async t => {
  const f = await personalFixture(); t.after(() => f.close()); await f.store.run("INSERT INTO users(user_id) VALUES(100)");
  const user = await f.store.user(100), at = Date.now();
  await f.store.run("INSERT INTO rate_gate(key,next_at) VALUES('telegram',?) ON CONFLICT(key) DO UPDATE SET next_at=excluded.next_at", at + 30000);
  let calls = 0;
  const client = { async call() { calls++; return true; } };
  const stale = await telegramOperation(f.store, client, user, "edit", "editMessageText", { text: "x" }, at, { preclaimed: at - 700, queuedEdit: true });
  assert.ok(stale.retryAt >= at + 30000, JSON.stringify(stale));
  assert.equal(calls, 0, "a stale preclaim goes back through rate_gate");
  assert.equal((await telegramOperation(f.store, client, user, "edit", "editMessageText", { text: "x" }, at, { preclaimed: Date.now(), queuedEdit: true })).done, true);
  assert.equal(calls, 1, "a fresh preclaim sends without another claim");
});

test("durable send intent: timeout/restart is uncertain, 429 waits, 403 blocks, safe edit retry", async t => {
  const f = await personalFixture(); t.after(() => f.close()); await f.store.run("INSERT INTO users(user_id) VALUES(100)");
  const user = await f.store.user(100); let calls = 0;
  const timeout = { async call() { calls++; throw new Error("network timeout"); } };
  assert.equal((await telegramOperation(f.store, timeout, user, "send", "sendMessage", { text: "x" }, now.getTime())).uncertain, true);
  assert.equal((await telegramOperation(f.store, timeout, user, "send", "sendMessage", { text: "x" }, now.getTime() + 2000)).uncertain, true);
  assert.equal(calls, 1);
  const limited = { async call() { throw Object.assign(new Error(), { errorCode: 429, apiRejected: true, parameters: { retry_after: 25 } }); } };
  const result = await telegramOperation(f.store, limited, user, "limited", "sendMessage", { text: "x" }, now.getTime() + 3000);
  assert.equal(result.retryAt, now.getTime() + 28000);
  const blocked = { async call() { throw Object.assign(new Error(), { errorCode: 403, apiRejected: true }); } };
  assert.equal((await telegramOperation(f.store, blocked, user, "blocked", "sendMessage", { text: "x" }, now.getTime() + 29000)).blocked, true);
  assert.equal((await f.store.user(100)).blocked, 1);
  const ok = { async call() { calls++; return true; } };
  const retry = await telegramOperation(f.store, timeout, user, "edit", "editMessageText", {}, now.getTime() + 31000);
  assert.ok(retry.retryAt);
  assert.equal((await telegramOperation(f.store, ok, user, "edit", "editMessageText", {}, now.getTime() + 37000)).done, true);
});

test("delivery edits the same card across repeated history toggles without changing pins", async t => {
  const f = await personalFixture(); t.after(() => f.close());
  const s = await sampleSchedule(); await installSchedules(f.store, [s]);
  await f.store.run("INSERT INTO users(user_id,group_id) VALUES(100,'8СА')");
  const user = await f.store.user(100); await f.store.enqueue(user, "card", s.date, { payload: { manual: true, history: true }, due: now.getTime() });
  const calls = [], client = { async call(method, body) { calls.push([method, body]); return method === "sendMessage" ? { message_id: 88 } : true; } };
  let ms = now.getTime();
  async function drain() { for (let i = 0; i < 5; i++) { ms += 2000; await deliverUser(f.store, client, 100, { now: new Date(ms) }); } }
  await drain();
  for (const mode of ["full", "compact", "full"]) {
    await f.store.run("UPDATE cards SET mode=? WHERE user_id=100", mode); await f.store.enqueue(user, "card", s.date, { payload: { manual: true, history: true }, due: ms }); await drain();
  }
  assert.equal(calls.filter(([method]) => method === "sendMessage").length, 1);
  assert.equal(calls.filter(([method]) => method === "editMessageText").length, 3);
  assert.ok(calls.every(([, body]) => !body.message_id || body.message_id === 88));
  assert.equal((await f.store.user(100)).pin_message_id, null);
});

test("Personal routing respects group updates, owner ID and disabled flag", async () => {
  const routed = [], env = { PERSONAL_ENABLED: "true", PERSONAL_SHARED_SECRET: "test", ADMIN_USER_ID: "100", DB: { prepare() { return { bind() { return this; }, async first() { return { reserved: true }; } }; } },
    PERSONAL: { async fetch(url, options) { routed.push(JSON.parse(options.body)); return new Response("{}"); } } };
  assert.ok(pilotAllowed(100)); assert.ok(pilotAllowed(999));
  assert.ok(await relayPersonalUpdate(env, message(100, "/student")));
  assert.ok(await relayPersonalUpdate(env, message(999, "/start")));
  const group = message(100, "/student"); group.message.chat.type = "group"; assert.equal(await relayPersonalUpdate(env, group), null);
  assert.equal(await relayPersonalUpdate({ ...env, PERSONAL_ENABLED: "false" }, message(100, "/student")), null);
  assert.equal(routed.length, 2); assert.equal(routed[0].action, "start");
});

for (const count of [100, 300, 1500]) test(`mock load ${count}: fanout targets only the changed group; latest subscription wins`, { skip: process.env.RUN_PERSONAL_LOAD_TESTS !== "true" }, async t => {
  const f = await personalFixture(); t.after(() => f.close()); const s = await sampleSchedule();
  const insert = f.sqlite.prepare("INSERT INTO users(user_id,group_id) VALUES(?,?)");
  f.sqlite.exec("BEGIN"); for (let id = 1; id <= count; id++) insert.run(id, id % 2 ? "8СА" : "8ТС"); f.sqlite.exec("COMMIT");
  await installSchedules(f.store, [s]);
  for (let i = 0; i < Math.ceil(count / 24) + 1; i++) await fanoutBatch(f.store, now.getTime());
  const jobs = await f.store.all("SELECT * FROM jobs"); assert.equal(jobs.length, Math.ceil(count / 2)); assert.ok(jobs.every(j => j.user_id % 2));
  // Replace outdated work without generating an additional job per user.
  await f.store.enqueue(await f.store.user(1), "card", s.date, { due: now.getTime() });
  assert.equal((await f.store.all("SELECT * FROM jobs")).length, jobs.length);
  const calls = [], client = { async call(method, body) { calls.push({ method, body }); return method === "sendMessage" ? { message_id: 10000 + calls.length } : true; } };
  let ms = now.getTime(), turns = 0;
  while (true) {
    const job = await f.store.first("SELECT * FROM jobs WHERE status='pending' ORDER BY priority,due,id LIMIT 1");
    if (!job) break;
    ms = Math.max(ms + 84, job.due);
    await deliverUser(f.store, client, job.user_id, { now: new Date(ms) });
    assert.ok(++turns < count * 12, "queue must converge");
  }
  const sends = calls.filter(c => c.method === "sendMessage"), pins = calls.filter(c => c.method === "pinChatMessage");
  assert.equal(sends.length, Math.ceil(count / 2)); assert.equal(pins.length, sends.length);
  assert.ok(calls.every(c => c.body.chat_id % 2));
  assert.equal(new Set(sends.map(c => c.body.chat_id)).size, sends.length);
  assert.equal((await f.store.all("SELECT * FROM cards")).length, sends.length);
});

test("quota degradation stops manual work too", async t => {
  const f = await personalFixture(); t.after(() => f.close());
  assert.equal((await f.store.budget(now)).mode, "normal");
  await f.store.run("UPDATE budgets SET rows_written=23000"); assert.equal((await f.store.budget(now)).mode, "saving");
  await f.store.run("UPDATE budgets SET rows_written=29000"); assert.equal((await f.store.budget(now)).mode, "stopped");
  await f.store.run("INSERT INTO users(user_id) VALUES(100)"); const u = await f.store.user(100);
  await f.store.enqueue(u, "reply", "manual", { due: now.getTime(), priority: 0, payload: { manual: true, text: "status" } });
  const calls = []; await deliverUser(f.store, { async call(method) { calls.push(method); return { message_id: 1 }; } }, 100, { mode: "stopped", now });
  assert.deepEqual(calls, []);
});

test("empty catalog groups do not delay the subscribed group, and a returning blocked user catches up", async t => {
  const f = await personalFixture(); t.after(() => f.close());
  const a = await sampleSchedule("1А"), b = await sampleSchedule("2Б"), c = await sampleSchedule("8Са");
  await f.store.run("INSERT INTO users(user_id,group_id) VALUES(100,'8СА')");
  await installSchedules(f.store, [a, b, c]);
  assert.equal((await f.store.first("SELECT COUNT(*) n FROM fanout")).n,1);
  await fanoutBatch(f.store, now.getTime());
  assert.equal((await f.store.all("SELECT * FROM jobs WHERE user_id=100")).length, 1);
  assert.equal((await f.store.first("SELECT count(*) n FROM fanout WHERE status='pending'")).n, 0);
  await f.store.run("UPDATE users SET blocked=1,next_due=NULL WHERE user_id=100");
  await f.store.run("UPDATE jobs SET status='blocked'");
  const u = collectPersonalUpdate(message(100, "/start", 900)); await enqueuePersonalUpdate(f.store, u);
  await processPersonalInbox(f.store, await f.store.first("SELECT * FROM inbox WHERE update_id=900"), now);
  assert.equal((await f.store.user(100)).blocked, 0);
  assert.equal((await f.store.first("SELECT count(*) n FROM jobs WHERE kind='card' AND status='pending'")).n, 1);
});

test("finished manual work cannot permanently promote later background jobs or retain an old deadline", async t => {
  const f = await personalFixture(); t.after(() => f.close()); await f.store.run("INSERT INTO users(user_id) VALUES(100)");
  const user = await f.store.user(100);
  await f.store.enqueue(user, "card", "2026-11-12", { priority: 0, due: 1000, payload: { manual: true } });
  await f.store.run("UPDATE jobs SET status='done'");
  await f.store.enqueue(user, "card", "2026-11-12", { priority: 3, due: 5000 });
  const job = await f.store.first("SELECT * FROM jobs"); assert.equal(job.priority, 3); assert.equal(job.due, 5000);
});
test("support details render from the private binding without entering the job payload", async t => {
  const f = await personalFixture();
  t.after(() => f.close());
  const details = { mtbankContract: "00000000", mtbankCard: "0000000000000000",
    belarusbankCard: "1111111111111111" };
  await enqueuePersonalUpdate(f.store, { update_id: 77, userId: 100, action: "donate", messageId: 55, acknowledged: true });
  await processPersonalInbox(f.store, await f.store.first("SELECT * FROM inbox WHERE update_id=77"));
  const job = await f.store.first("SELECT payload FROM jobs WHERE kind='reply'");
  assert.equal(JSON.parse(job.payload).supportDetails, true);
  assert.ok(!job.payload.includes(details.belarusbankCard));
  const calls = [];
  await deliverUser(f.store, { async call(method, body) { calls.push({ method, body }); return true; } }, 100,
    { supportDetails: JSON.stringify(details), now: new Date(Date.now() + 1000) });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "editMessageText");
  assert.equal(calls[0].body.message_id, 55);
  assert.match(calls[0].body.text, /Все функции бесплатны\nПоддержка автора добровольная/u);
  assert.match(calls[0].body.text, /00000000/u);
  assert.match(calls[0].body.text, /0000 0000 0000 0000/u);
  assert.match(calls[0].body.text, /1111 1111 1111 1111/u);
  assert.doesNotMatch(calls[0].body.text, /IBAN|Пополнение счета/u);
  assert.equal(calls[0].body.reply_markup.inline_keyboard[0][0].callback_data, "personal:support");
});

test("rejection receipts retain only code and classification", async t => {
  const { store, close } = await personalFixture(); t.after(close);
  await store.run("INSERT INTO users(user_id) VALUES(100)");
  const user = await store.user(100);
  for (const [i, description] of ["message not found", "not enough rights", "invalid message", "unknown"].entries()) {
    const code = i === 3 ? 409 : 400;
    const client = { async call() { throw { errorCode: code, description, apiRejected: true }; } };
    await telegramOperation(store, client, user, "reject" + i, "unpinChatMessage", {}, now.getTime() + i*5000);
    const row = await store.first("SELECT result FROM operations WHERE id=?", "100:reject" + i);
    assert.deepEqual(JSON.parse(row.result), { code, class: ["not_found","rights","bad_request","other"][i], replaceable: false });
  }
});

test("no upcoming dates after a published weekend do not imply a missing group", async t => {
  const { store, close } = await personalFixture();
  t.after(close);
  await installSchedules(store, [await sampleSchedule("8ТС", "2026-11-11")]);
  for (const [id, lang] of [[100, "ru"], [101, "en"]]) {
    await store.run("INSERT INTO users(user_id,language) VALUES(?,?)", id, lang);
    await enqueuePersonalUpdate(store, collectPersonalUpdate(callback(id, "group:8ТС", id)), +now);
    await processPersonalInbox(store, await store.first("SELECT * FROM inbox WHERE update_id=?", id), now);
    const jobs = await store.all("SELECT kind,payload FROM jobs WHERE user_id=?", id);
    assert.ok(!jobs.some(j => ["card", "pin"].includes(j.kind)));
    const replies = jobs.filter(j => j.kind === "reply").map(j => JSON.parse(j.payload).text).join(" ");
    assert.match(replies, lang === "ru" ? /на ближайшие дни еще не вышло/u : /next timetable isn’t out yet/u);
    assert.doesNotMatch(replies, /нет в последних|isn’t in the latest/u);
  }
});
