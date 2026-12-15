import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { makeTapBench } from "../scripts/measure-tap-latency.js";
import { privacyVersion } from "../src/personal/privacy.js";

test("workerd acknowledges a durable callback before processing and retries a full inbox", async () => {
  const bench = await makeTapBench({ d1Ms: 40, telegramMs: 20 });
  try {
    const tap = await bench.tap(10, "tomorrow");
    assert.deepEqual(tap.response, { method: "answerCallbackQuery", callback_query_id: "10" });
    const row = () => bench.db.prepare("SELECT status FROM inbox WHERE update_id=10").first("status");
    assert.equal(await row(), "pending");
    assert.equal(bench.telegram.length, 0);
    await bench.drain();
    assert.equal(await row(), "done");
    assert.equal(bench.telegram.filter(call => call.method === "editMessageText").length, 1);
    assert.equal((await bench.tap(10, "tomorrow")).status, 200);
    await bench.drain();
    assert.equal(bench.telegram.filter(call => call.method === "editMessageText").length, 1);
    for (let id = 20; id < 25; id++)
      await bench.db.prepare("INSERT INTO inbox(update_id,user_id,payload,received_at) VALUES(?,100,'{}',?)").bind(id, Date.now()).run();
    assert.equal((await bench.tap(30, "today")).status, 503);
    assert.equal(await bench.db.prepare("SELECT 1 FROM inbox WHERE update_id=30").first(), null);
  } finally { await bench.dispose(); }
});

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
    assert.equal(result.d1.main.calls, 1); // The three ingress checks share a batch.
    assert.equal(result.d1.personal.invocations["/privacy/entry"], undefined);
    assert.equal(result.d1.personal.invocations["/inbox/:id"], undefined);
    assert.equal(result.d1.personal.invocations["/delivery/:id"], undefined);
    assert.equal(result.d1.main.written, 2); // Durable ingress limits.
    assert.ok(result.d1.personal.written <= 24);
    assert.ok(result.d1.personal.calls <= 23);
    const [inbox] = result.inbox;
    assert.equal(inbox.status, "done");
    assert.ok(inbox.completed_at >= inbox.received_at);
    assert.equal(result.reply, null);
    const edit = result.telegram.find(call => call.method === "editMessageText");
    assert.ok(inbox.completed_at >= edit.completedAt);
    assert.ok(await bench.db.prepare("SELECT value FROM settings WHERE key='screen-v1:100:77'").first());
  } finally { await bench.dispose(); }
});

test("workerd erases a 15,000-row inbox in three invocations and reports progress and completion", async () => {
  const bench = await makeTapBench({ d1Ms: 60, telegramMs: 80 });
  const { db } = bench;
  const chat = { id: 100, type: "private" }, from = { id: 100 };
  const command = (update_id, text) => bench.webhook({ update_id, message: { chat, from, text } }).then(r => r.json());
  const confirm = update_id => bench.webhook({ update_id, callback_query: {
    id: String(update_id), from, message: { message_id: 77, chat }, data: "privacy:delete",
  } }).then(r => r.json());
  const progress = () => db.prepare("SELECT main_erased,inbox_cursor FROM privacy_accounts WHERE user_id=100").first();
  try {
    await db.prepare("WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<15000) "
      + "INSERT INTO inbox(update_id,user_id,payload,status,received_at) "
      + "SELECT n-7501,CASE WHEN n%100=0 THEN 100 ELSE 101 END,'{}','done',? FROM seq").bind(Date.now()).run();
    assert.equal((await command(16000, "/delete")).reply_markup.inline_keyboard[0][0].callback_data, "privacy:delete");
    await bench.stats(true);
    const started = performance.now();
    assert.deepEqual(await confirm(16001), { method: "answerCallbackQuery", callback_query_id: "16001" });
    const initialMs = Math.round(performance.now() - started);
    assert.equal((await progress()).main_erased, 1);
    assert.ok((await progress()).inbox_cursor > -6500);
    const during = await command(16002, "/start");
    assert.match(during.text, /Удаляю твои данные/u);
    assert.deepEqual((await bench.tap(16003, "today")).response, { method: "answerCallbackQuery", callback_query_id: "16003" });
    assert.equal(await db.prepare("SELECT 1 FROM inbox WHERE update_id=16003").first(), null);
    const tickTimes = [];
    for (let tick = 0; tick < 2; tick++) {
      const at = performance.now();
      const result = await (await bench.personalPost("/tick/privacy")).json();
      tickTimes.push(Math.round(performance.now() - at));
      assert.equal(result.deleted, tick === 1);
    }
    assert.equal(await progress(), null);
    assert.equal(await db.prepare("SELECT COUNT(*) AS remaining FROM inbox").first("remaining"), 14850);
    assert.equal(await db.prepare("SELECT 1 FROM settings WHERE key='delete-notice:100'").first(), null);
    assert.deepEqual(bench.telegram.map(call => [call.method, call.messageId]), [["editMessageText", 77], ["editMessageText", 77]]);
    const beforeRepeat = await bench.stats(false);
    assert.equal((await command(16004, "/delete")).text, "Данных для удаления нет");
    assert.equal((await confirm(16005)).text, "Данных для удаления нет");
    assert.equal(await progress(), null);
    const afterRepeat = await bench.stats(false);
    assert.equal(afterRepeat.personal.written, beforeRepeat.personal.written);
    assert.ok(afterRepeat.personal.read - beforeRepeat.personal.read < 10);
    console.log("Privacy erasure workerd:", { initialMs, tickTimes, rowsRead: beforeRepeat.personal.read,
      rowsWritten: beforeRepeat.personal.written });
  } finally { await bench.dispose(); }
});

for (const fault of ["429", "network"]) {
  test(`workerd durably queues an inline edit after ${fault} and retries the same message`, async () => {
    const bench = await makeTapBench({ d1Ms: 1, telegramMs: 10 });
    try {
      bench.failNextEdit(fault);
      assert.equal((await bench.tap(10, "tomorrow")).response.method, "answerCallbackQuery");
      await bench.drain();
      const reply = () => bench.db.prepare("SELECT status,due,json_extract(payload,'$.editId') AS target FROM jobs WHERE id='100:reply:screen'").first();
      const pending = await reply();
      assert.equal(pending.status, "pending");
      assert.equal(pending.target, 77);
      assert.ok(pending.due > Date.now());
      assert.equal(await bench.db.prepare("SELECT COUNT(*) FROM operations").first("COUNT(*)"), 0);
      // Advance the persisted cooldown on the isolated fixture, not production.
      await bench.db.batch([
        bench.db.prepare("UPDATE rate_gate SET next_at=0 WHERE key='telegram'"),
        bench.db.prepare("UPDATE users SET last_api_at=0 WHERE user_id=100"),
        bench.db.prepare("UPDATE jobs SET due=0 WHERE id='100:reply:screen'"),
      ]);
      await bench.personalPost("/delivery/100");
      assert.equal((await reply()).status, "done");
      assert.deepEqual(bench.telegram.map(call => [call.method, call.messageId]),
        [["editMessageText", 77], ["editMessageText", 77]]);
    } finally { await bench.dispose(); }
  });
}

test("workerd defers callback privacy without changing entry or deletion", async () => {
  const bench = await makeTapBench({ d1Ms: 1, telegramMs: 10 });
  const { db, mainDb } = bench;
  const message = (update_id, userId, text) => bench.webhook({ update_id,
    message: { chat: { id: userId, type: "private" }, from: { id: userId }, text } });
  const callback = (update_id, userId, data) => bench.webhook({ update_id, callback_query: { id: String(update_id),
    from: { id: userId }, data, message: { message_id: 77, chat: { id: userId, type: "private" } } } });
  const account = id => db.prepare("SELECT last_active_at,consent_version FROM privacy_accounts WHERE user_id=?").bind(id).first();
  try {
    assert.deepEqual((await bench.tap(20, "tomorrow", 0, 101)).response, {
      method: "answerCallbackQuery", callback_query_id: "20", text: "Сначала отправь /start",
    });
    assert.equal(await account(101), null);
    assert.equal((await (await message(21, 101, "/start")).json()).method, "sendMessage");
    assert.equal(await account(101), null);
    const agree = await callback(22, 101, `privacy:agree:${privacyVersion}:start`);
    assert.equal((await agree.json()).method, "answerCallbackQuery");
    await bench.drain();
    assert.equal((await account(101)).consent_version, privacyVersion);
    const deletion = await (await message(23, 101, "/delete")).json();
    assert.equal(deletion.reply_markup.inline_keyboard[0][0].callback_data, "privacy:delete");
    assert.equal((await (await callback(24, 101, "privacy:delete")).json()).method, "answerCallbackQuery");
    assert.equal(await account(101), null);

    await db.prepare("DELETE FROM privacy_accounts WHERE user_id=100").run();
    assert.equal((await bench.tap(25, "tomorrow")).response.method, "answerCallbackQuery");
    await bench.drain();
    const first = await account(100);
    assert.ok(first.last_active_at > 0);
    assert.equal(first.consent_version, null);
    await bench.tap(26, "today");
    await bench.drain();
    assert.deepEqual(await account(100), first);
    await db.prepare("UPDATE privacy_accounts SET last_active_at=? WHERE user_id=100").bind(Date.now() - 15 * 86400000).run();
    await bench.tap(27, "tomorrow");
    await bench.drain();
    assert.ok((await account(100)).last_active_at >= first.last_active_at);
    await db.prepare("UPDATE privacy_accounts SET deleting=1 WHERE user_id=100").run();
    assert.deepEqual((await bench.tap(28, "today")).response, { method: "answerCallbackQuery",
      callback_query_id: "28", text: "Удаляю твои данные, пару минут" });
    assert.equal(await db.prepare("SELECT 1 FROM inbox WHERE update_id=28").first(), null);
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

test("workerd waits until a future interactive job is due and does not report it as busy", async () => {
  const bench = await makeTapBench({ d1Ms: 1, telegramMs: 10 });
  try {
    const due = Date.now() + 1000;
    await bench.db.prepare("INSERT INTO jobs(id,user_id,epoch,kind,date,priority,due,payload) "
      + "VALUES('future',100,1,'reply','future',-2,?,'{\"manual\":true}')").bind(due).run();
    const result = await (await bench.personalPost("/delivery/100")).json();
    assert.deepEqual(result, { ok: true, busy: false, pending: true, nextDue: due });
  } finally { await bench.dispose(); }
});

test("workerd replays a queued tap after the same user's background delivery gives up its lock", async () => {
  const bench = await makeTapBench({ d1Ms: 1, telegramMs: 10 });
  try {
    const result = await bench.measure("background");
    assert.equal(result.inbox[0].status, "done");
    assert.ok(result.telegram.some(call => call.background && call.method === "sendMessage"));
    assert.ok(result.marks[0].editMs > 0);
    assert.equal(result.d1.personal.invocations["/tick/delivery"], undefined);
    assert.ok(result.d1.personal.invocations["/inbox/:id"] >= 1, "the release wakes the durable tap");
  } finally { await bench.dispose(); }
});

test("workerd applies both date taps 300 ms apart without Cron or extra Personal writes", async () => {
  const bench = await makeTapBench({ d1Ms: 60, telegramMs: 80 });
  try {
    const result = await bench.measure("rapid");
    assert.deepEqual(result.inbox.map(row => row.status), ["done", "done"]);
    assert.ok(result.marks.every(mark => mark.editMs > 0));
    assert.deepEqual(result.telegram.filter(call => call.method === "editMessageText").map(call => call.date),
      [bench.tomorrow, bench.today]);
    assert.equal(result.d1.personal.invocations["/tick/delivery"], undefined);
    assert.ok(result.d1.personal.written <= 48);
  } finally { await bench.dispose(); }
});

test("workerd edits week, homework and information screens inline after two Personal round trips", async () => {
  for (const scenario of ["week", "hw", "feedback", "privacy", "support", "updates:0"]) {
    const bench = await makeTapBench({ d1Ms: 1, telegramMs: 10 });
    try {
      const result = await bench.measure(scenario);
      assert.equal(result.inbox[0].status, "done");
      assert.ok(result.marks[0].editMs > 0, scenario);
      assert.equal(result.d1.personal.invocations["/delivery/:id"], undefined, scenario);
      // budget+inbox, lease+prefetch, optional group data, final writes, budget flush
      assert.ok(result.d1.personal.calls <= 5, scenario + ": " + result.d1.personal.calls);
      assert.equal(result.reply, null, scenario);
    } finally { await bench.dispose(); }
  }
});

test("workerd recovers a navigation tap after a lock outlives the old retry window", async () => {
  const bench = await makeTapBench({ d1Ms: 1, telegramMs: 10 });
  try {
    const result = await bench.measure("locked");
    assert.equal(result.inbox[0].status, "done");
    assert.ok(result.marks[0].editMs > 0);
    assert.equal(result.d1.personal.invocations["/tick/inbox"], undefined);
    assert.ok(result.d1.personal.written <= 15);
  } finally { await bench.dispose(); }
});

test("workerd gives a pending navigation tap the next lock before card and pin tasks", async () => {
  const bench = await makeTapBench({ d1Ms: 1, telegramMs: 10 });
  try {
    const { db } = bench;
    await db.batch([
      db.prepare("INSERT INTO jobs(id,user_id,epoch,kind,date,priority,due,payload) VALUES(?,100,1,'card',?,0,0,'{\"manual\":true}')")
        .bind(`100:card:${bench.today}`, bench.today),
      db.prepare("INSERT INTO jobs(id,user_id,epoch,kind,date,priority,due,payload) VALUES('100:pin:',100,1,'pin','',1,0,'{\"manual\":true}')"),
      db.prepare("INSERT INTO inbox(update_id,user_id,payload,received_at) VALUES(10,100,?,?)")
        .bind(JSON.stringify({ update_id: 10, userId: 100, action: "tomorrow", acknowledged: true, messageId: 77 }), Date.now()),
    ]);
    const plan = await db.prepare("EXPLAIN QUERY PLAN SELECT 1 FROM inbox WHERE user_id=? AND status='pending'").bind(100).all();
    assert.ok(plan.results.some(row => /SEARCH.*inbox_user_pending/.test(row.detail)));
    await bench.personalPost("/delivery/100?background=1");
    assert.equal(bench.telegram.length, 0);
    assert.equal(await db.prepare("SELECT token FROM locks WHERE user_id=100").first(), null);
    await bench.personalPost("/inbox/10");
    assert.deepEqual(bench.telegram.map(call => [call.method, call.messageId]), [["editMessageText", 77]]);
    assert.equal(await db.prepare("SELECT status FROM inbox WHERE update_id=10").first("status"), "done");
    await db.prepare("UPDATE users SET last_api_at=0 WHERE user_id=100").run();
    await db.prepare("UPDATE rate_gate SET next_at=0 WHERE key='telegram'").run();
    await bench.personalPost("/delivery/100?background=1");
    assert.equal(bench.telegram[1]?.method, "sendMessage");
  } finally { await bench.dispose(); }
});

test("workerd shows the /start menu before its card and serves the next tap first", async () => {
  const bench = await makeTapBench({ d1Ms: 1, telegramMs: 100 });
  try {
    await bench.db.prepare("UPDATE privacy_accounts SET consent_version=? WHERE user_id=100").bind(privacyVersion).run();
    const start = await bench.webhook({ update_id: 8, message: { message_id: 6, chat: { id: 100, type: "private" },
      from: { id: 100 }, text: "/start" } });
    assert.equal(start.status, 200);
    for (let attempt = 0; !bench.telegram.length && attempt < 120; attempt++) await wait(10);
    assert.equal(bench.telegram[0]?.method, "sendMessage");
    assert.equal(bench.telegram[0].date, undefined, "the menu goes out before a timetable card");
    assert.equal((await bench.tap(10, "tomorrow")).response.method, "answerCallbackQuery");
    const d1 = await bench.drain();
    // One delivery loop serves the card tail; a second request wakes it.
    assert.ok(d1.personal.invocations["/delivery/:id"] <= 7, JSON.stringify(d1.personal.invocations));
    assert.equal(await bench.db.prepare("SELECT status FROM inbox WHERE update_id=10").first("status"), "done");
    const methods = bench.telegram.map(call => call.method);
    assert.deepEqual(methods.slice(0, 3), ["sendMessage", "editMessageText", "sendMessage"]);
    assert.ok(bench.telegram[2].date);
    const pin = methods.indexOf("pinChatMessage");
    assert.ok(pin === -1 || pin > 2);
  } finally { await bench.dispose(); }
});

test("workerd closes an inbox update stuck for half an hour without a reply", async () => {
  const bench = await makeTapBench({ d1Ms: 1, telegramMs: 5 });
  try {
    const old = Date.now() - 31 * 60000, fresh = Date.now() - 60000;
    await bench.db.prepare("INSERT INTO inbox(update_id,user_id,payload,received_at) VALUES(?,?,?,?),(?,?,?,?)").bind(
      41, 100, JSON.stringify({ update_id: 41, userId: 100, action: "today" }), old,
      42, 100, JSON.stringify({ update_id: 42, userId: 100, action: "today" }), fresh).run();
    const result = await (await bench.personalPost("/tick/inbox")).json();
    await bench.drain();
    const status = id => bench.db.prepare("SELECT status,payload FROM inbox WHERE update_id=?").bind(id).first();
    assert.deepEqual(await status(41), { status: "rejected", payload: "{}" });
    assert.equal((await status(42)).status, "done");
    assert.equal(result.pending, false);
  } finally { await bench.dispose(); }
});

test("workerd keeps a tap refused by the budget out of the queue entirely", async () => {
  const bench = await makeTapBench({ d1Ms: 1, telegramMs: 5 });
  try {
    await bench.db.exec("CREATE TRIGGER probe_inbox AFTER INSERT ON inbox BEGIN INSERT INTO settings(key,value) VALUES('probe:'||NEW.update_id,'1'); END");
    const day = new Date().toISOString().slice(0, 10);
    await bench.db.prepare("INSERT INTO budgets(day,requests,rows_read,rows_written) VALUES(?,0,0,999999) "
      + "ON CONFLICT(day) DO UPDATE SET rows_written=999999").bind(day).run();
    assert.equal((await bench.tap(51, "tomorrow")).status, 503);
    await bench.drain();
    assert.equal(await bench.db.prepare("SELECT 1 FROM settings WHERE key='probe:51'").first(), null);
    assert.equal(await bench.db.prepare("SELECT 1 FROM inbox WHERE update_id=51").first(), null);
  } finally { await bench.dispose(); }
});

test("workerd Cron serves a free user past a busy one and leaves the busy user's old update", async () => {
  const bench = await makeTapBench({ d1Ms: 1, telegramMs: 5 });
  try {
    const old = Date.now() - 31 * 60000;
    await bench.db.prepare("INSERT INTO users(user_id) VALUES(300) ON CONFLICT DO NOTHING").run();
    await bench.db.prepare("INSERT INTO locks(user_id,token,expires_at) VALUES(300,'busy',?) ON CONFLICT(user_id) DO UPDATE SET token='busy',expires_at=excluded.expires_at")
      .bind(Date.now() + 60000).run();
    await bench.db.prepare("INSERT INTO inbox(update_id,user_id,payload,received_at) VALUES(61,300,?,?),(62,100,?,?)").bind(
      JSON.stringify({ update_id: 61, userId: 300, action: "today" }), old,
      JSON.stringify({ update_id: 62, userId: 100, action: "today" }), Date.now()).run();
    await bench.personalPost("/tick/inbox");
    await bench.drain();
    const status = id => bench.db.prepare("SELECT status FROM inbox WHERE update_id=?").bind(id).first("status");
    assert.equal(await status(62), "done", "the free user is served");
    assert.equal(await status(61), "pending", "an old update under a live lease is left to its holder");
  } finally { await bench.dispose(); }
});

test("workerd Cron never answers an update older than half an hour beyond one cleanup batch", async () => {
  const bench = await makeTapBench({ d1Ms: 1, telegramMs: 5 });
  try {
    const old = Date.now() - 40 * 60000;
    const insert = bench.db.prepare("INSERT INTO inbox(update_id,user_id,payload,received_at) VALUES(?,?,?,?)");
    await bench.db.batch(Array.from({ length: 22 }, (_, i) =>
      insert.bind(i + 1, 300, JSON.stringify({ update_id: i + 1, userId: 300, action: "today" }), old + i)));
    await insert.bind(30, 100, JSON.stringify({ update_id: 30, userId: 100, action: "today" }), Date.now()).run();
    const result = await (await bench.personalPost("/tick/inbox")).json();
    await bench.drain();
    const count = status => bench.db.prepare("SELECT COUNT(*) n FROM inbox WHERE user_id=300 AND status=?").bind(status).first("n");
    assert.equal(await count("rejected"), 20);
    assert.equal(await count("pending"), 2, "the stale rest waits for the next cleanup, unanswered");
    assert.equal(await bench.db.prepare("SELECT status FROM inbox WHERE update_id=30").first("status"), "done");
    assert.equal(result.pending, false);
  } finally { await bench.dispose(); }
});

test("workerd Cron moves past a user whose update is busy to the next user", async () => {
  const bench = await makeTapBench({ d1Ms: 1, telegramMs: 5 });
  try {
    await bench.db.prepare("INSERT INTO inbox(update_id,user_id,payload,received_at) VALUES(71,300,?,?),(72,100,?,?)").bind(
      JSON.stringify({ update_id: 71, userId: 300, action: "hw:media", mediaGroup: "album" }), Date.now(),
      JSON.stringify({ update_id: 72, userId: 100, action: "today" }), Date.now()).run();
    const result = await (await bench.personalPost("/tick/inbox")).json();
    await bench.drain();
    const status = id => bench.db.prepare("SELECT status FROM inbox WHERE update_id=?").bind(id).first("status");
    assert.equal(await status(71), "pending", "an album still gathering is left alone");
    assert.equal(await status(72), "done", "the next user is served in the same pass");
    assert.equal(result.pending, false, "the pump does not spin on the busy album");
  } finally { await bench.dispose(); }
});

test("workerd Cron skips users found busy earlier in the same pump", async () => {
  const bench = await makeTapBench({ d1Ms: 1, telegramMs: 5 });
  try {
    const insert = bench.db.prepare("INSERT INTO inbox(update_id,user_id,payload,received_at) VALUES(?,?,?,?)");
    await bench.db.batch([300, 301, 302, 303].map((user, i) => insert.bind(81 + i, user,
      JSON.stringify({ update_id: 81 + i, userId: user, action: "hw:media", mediaGroup: "album" + i }), Date.now())));
    await insert.bind(90, 100, JSON.stringify({ update_id: 90, userId: 100, action: "today" }), Date.now()).run();
    const first = await (await bench.personalPost("/tick/inbox")).json();
    assert.deepEqual(first.busy, [300, 301, 302]);
    assert.equal(first.pending, true);
    const second = await (await bench.personalPost("/tick/inbox?skip=" + first.busy.join(","))).json();
    await bench.drain();
    assert.deepEqual(second.busy, [303], "the users already found busy are not tried again");
    assert.equal(await bench.db.prepare("SELECT status FROM inbox WHERE update_id=90").first("status"), "done");
  } finally { await bench.dispose(); }
});

test("workerd Cron closes a stale update even behind a fresh one", async () => {
  const bench = await makeTapBench({ d1Ms: 1, telegramMs: 5 });
  try {
    const insert = bench.db.prepare("INSERT INTO inbox(update_id,user_id,payload,received_at) VALUES(?,?,?,?)");
    await insert.bind(95, 100, JSON.stringify({ update_id: 95, userId: 100, action: "today" }), Date.now()).run();
    await insert.bind(96, 300, JSON.stringify({ update_id: 96, userId: 300, action: "today" }), Date.now() - 40 * 60000).run();
    await bench.personalPost("/tick/inbox");
    await bench.drain();
    assert.equal(await bench.db.prepare("SELECT status FROM inbox WHERE update_id=96").first("status"), "rejected");
  } finally { await bench.dispose(); }
});

test("a tap serves the person's overdue card at once instead of waiting for the night due lane", async () => {
  const bench = await makeTapBench({ d1Ms: 1, telegramMs: 1, userLease: true });
  try {
    await bench.tap(1, "today");
    await bench.drain();
    const overdue = Date.now() - 600000;
    await bench.db.prepare("UPDATE users SET next_due=?,last_api_at=0 WHERE user_id=100").bind(overdue).run();
    await bench.db.prepare("UPDATE rate_gate SET next_at=0").run();
    // A menu sync waits for the daytime wave; it must not hold the card back.
    await bench.db.prepare("INSERT OR REPLACE INTO jobs(id,user_id,epoch,kind,date,priority,due,payload) "
      + "SELECT '100:commands:ru',100,epoch,'commands','ru',5,0,'{}' FROM users WHERE user_id=100").run();
    const response = await bench.personalPost("/delivery/100");
    assert.equal(response.status, 200);
    await bench.drain();
    const next = await bench.db.prepare("SELECT next_due FROM users WHERE user_id=100").first("next_due");
    assert.ok(next === null || next > overdue, "the due lane work ran inside the interactive delivery");
  } finally { await bench.dispose(); }
});
