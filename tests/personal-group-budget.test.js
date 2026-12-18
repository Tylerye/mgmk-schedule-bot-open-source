import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { personalFixture } from "./helpers/personal-fixture.js";
import { deleteAccount } from "../src/personal/privacy.js";
import { GroupBudget, checkBackgroundHeadroom, groupDeliveryRows } from "../src/personal/group-budget.js";
import { PersonalStore } from "../src/personal/store.js";

const env = { PERSONAL_USER_LEASE: "true", PERSONAL_GROUP_BUDGET: "true" };
const disabled = { PERSONAL_USER_LEASE: "false" };
async function setup(t) {
  const f = await personalFixture(["0012_user_lease.sql"]);
  t.after(() => f.close());
  const store = new PersonalStore(f.db, env);
  return { ...f, store };
}
const noon = new Date("2099-01-02T12:00Z");
test("a publication funds one trailing group before retrying cards, then drains all pins", () => {
  const pins = Array.from({ length: 42 }, (_, user_id) => ({ user_id, first_priority: 2, publishing: 0 }));
  const rows = [{ first_priority: 0 }, { first_priority: 1, publishing: 1 }, ...pins];
  assert.deepEqual(groupDeliveryRows(rows, 6), rows.slice(0, 8));
  assert.deepEqual(groupDeliveryRows(pins, 6), pins);
  assert.deepEqual(groupDeliveryRows(rows.slice(0, 2), 6), rows.slice(0, 2));
  rows[1].publishing = 0;
  assert.deepEqual(groupDeliveryRows(rows, 6), rows);
});
async function router(db) {
  const store = new PersonalStore(db, env);
  await store.budget(noon, 1, { router: true, lane: "background" });
  return new GroupBudget(store, +noon);
}
test("a slot is local to one RPC and only confirmed costs or unstarted slots are credited once", async t => {
  const { db, store } = await setup(t);
  const a = await router(db);
  assert.equal(await a.reserve(4, +noon), true);
  let replay;
  await a.dispatch(take => {
    replay = take;
    assert.equal(take().id, 12);
    assert.throws(take);
    return { read: 30, written: 10 };
  }, { id: 12 });
  assert.throws(replay);
  await assert.rejects(a.dispatch(take => { take(); throw Error("timeout after API"); }, { id: 13 }));
  await assert.rejects(a.dispatch(() => ({}), { id: 14 }));
  a.close(); a.close();
  await Promise.all([a.store.flushBudget(noon), a.store.flushBudget(noon)]);
  const row = await store.first("SELECT * FROM budgets");
  // Two unconfirmed slots retain 200 W and 4000 R, the cancelled one
  // returns its allowance, plus the receipt and router accounting.
  assert.deepEqual([row.requests, row.rows_written, row.rows_read], [5, 214, 4034]);
  assert.equal(await a.reserve(4, +noon), false);
  await assert.rejects(a.dispatch(() => {}, {}));
});
test("concurrent groups share each hard background limit, fallback leaves room for one lane", async t => {
  for (const [field, cost, cap] of [["requests", 1, 22000], ["rows_read", 2000, 800000], ["rows_written", 100, 22000]]) {
    const { db, store } = await setup(t);
    const a = await router(db), b = await router(db);
    await store.run("UPDATE budgets SET " + field + "=?", cap - cost * 6);
    assert.deepEqual(await Promise.all([a.reserve(4, +noon), b.reserve(4, +noon)]), [true, false]);
    assert.equal((await store.budget(noon, 1, { lane: "background", userWork: true })).mode, "normal");
    assert.equal((await store.budget(noon, 1, { lane: "background", userWork: true })).mode, "stopped");
  }
});
test("slot rollover, headroom and reconciliation across successive groups", async t => {
  const { db, store } = await setup(t);
  const a = await router(db);
  for (const n of [0, 1, 7, 44]) assert.equal(await a.reserve(n, +noon), false);
  assert.equal(await a.reserve(2, a.end - 500), false);
  assert.equal(await a.reserve(2, a.end), false);
  assert.equal(await a.reserve(2, +noon), true);
  for (let i = 0; i < 2; i++) await a.dispatch(take => {
    take(); return { read: 100, written: 10 };
  }, { id: i });
  assert.equal(await a.reserve(3, +noon), true);
  const row = await store.first("SELECT * FROM budgets");
  assert.deepEqual([row.requests, row.rows_read, row.rows_written], [6, 8200, 340]);
  for (const over of [{ read: 1999 }, { written: 99 }, { groupEnd: 1 }])
    assert.throws(() => checkBackgroundHeadroom({ groupEnd: a.end, ...over }));
});

test("the next debit consumes a same-day refund once, including racing callers", async t => {
  const { db, store } = await setup(t);
  const a = new PersonalStore(db);
  await a.budget(noon);
  a.read = 24;
  a.written = 8;
  await Promise.all([a.flushBudget(noon), a.flushBudget(noon)]);
  assert.equal((await store.first("SELECT rows_written FROM budgets")).rows_written, 200);
  await Promise.all([1, 2].map(() => new PersonalStore(db).budget(noon, 1, { router: true })));
  const row = await store.first("SELECT * FROM budgets");
  assert.deepEqual([row.requests, row.rows_written, row.rows_read], [3, 48, 4024]);
});

test("isolated maintenance settles on its original day even across cold bindings and rollover", async t => {
  const { db, store } = await setup(t);
  const cold = () => new PersonalStore({ prepare: db.prepare.bind(db), batch: db.batch.bind(db) });
  const later = new Date(+noon + 86400000);
  for (let i = 1; i <= 3; i++) {
    const pass = cold();
    const row = await pass.budget(noon, 1, { lane: "background" });
    assert.equal(row.requests, i); // the bindings own the same physical table
    pass.read = 45;
    pass.written = 3;
    if (i === 3) await pass.takeCredit(later.toISOString().slice(0, 10));
    await Promise.all([pass.flushBudget(later, { immediate: true }), pass.flushBudget(later, { immediate: true })]);
    const persisted = await store.first("SELECT * FROM budgets WHERE day=?", "2099-01-02");
    assert.deepEqual([persisted.rows_read, persisted.rows_written], [i * 47, i * 5]);
    assert.deepEqual(pass.takeCredit("2099-01-02"), { read: 0, written: 0 });
  }
  assert.equal(await store.first("SELECT 1 FROM budgets WHERE day='2099-01-03'"), null);
});

test("lost immediate settlement cannot replay a refund after D1 applied it", async t => {
  const { store } = await setup(t);
  await store.budget(noon, 1, { lane: "background" });
  const run = store.run.bind(store);
  store.run = async (...args) => { await run(...args); throw Error("lost adjustment"); };
  await assert.rejects(store.flushBudget(noon, { immediate: true }), /lost adjustment/u);
  await store.flushBudget(noon, { immediate: true });
  const row = await store.first("SELECT * FROM budgets");
  assert.deepEqual([row.rows_read, row.rows_written], [3, 3]);
  assert.deepEqual(store.takeCredit("2099-01-02"), { read: 0, written: 0 });
});

test("group and ordinary reservations can settle each other's credits", async t => {
  const { db, store } = await setup(t);
  const group = await router(db), one = new PersonalStore(db);
  await one.budget(noon);
  one.read = 30;
  one.written = 10;
  await one.flushBudget(noon);
  assert.equal(await group.reserve(2, +noon), true);
  assert.equal((await store.first("SELECT rows_written FROM budgets")).rows_written, 230);
  for (let id = 1; id <= 2; id++) await group.dispatch(take => {
    take(); return { read: 100, written: 20 };
  }, { id });
  group.close();
  await group.store.flushBudget(noon);
  assert.equal((await store.first("SELECT rows_written FROM budgets")).rows_written, 230);
  const next = await new PersonalStore(db).budget(noon, 1, { router: true });
  assert.deepEqual([next.requests, next.rows_written, next.rows_read], [5, 72, 2232]);
});

test("refund is dropped at UTC rollover, overruns debit immediately even after rollover", async t => {
  const { db, store } = await setup(t);
  const late = new PersonalStore(db);
  await late.budget(noon);
  await store.budget(noon);
  await store.flushBudget(noon);
  const tomorrow = new Date(+noon + 86400000);
  const next = await new PersonalStore(db).budget(tomorrow);
  assert.deepEqual([next.rows_read, next.rows_written], [2000, 200]);
  late.written = 205;
  late.read = 2040;
  await late.flushBudget(tomorrow);
  const days = await store.all("SELECT * FROM budgets ORDER BY day");
  assert.deepEqual(days.map(r => [r.rows_read, r.rows_written]), [[4042,407], [2000,200]]);
});

test("refusal retains a credit, an ambiguous debit never replays it", async t => {
  const { db, store } = await setup(t);
  await store.budget(noon);
  store.written = 10;
  await store.flushBudget(noon);
  await store.run("UPDATE budgets SET rows_written=22000");
  assert.equal((await new PersonalStore(db).budget(noon, 1, { lane: "background" })).mode, "stopped");
  const next = await new PersonalStore(db).budget(noon);
  assert.equal(next.rows_written, 22010);
  const last = new PersonalStore(db);
  await last.budget(noon);
  await last.flushBudget(noon);
  const lost = new PersonalStore(db);
  const first = lost.first.bind(lost);
  lost.first = async (...args) => { await first(...args); throw Error("lost receipt"); };
  await assert.rejects(lost.budget(noon), /lost receipt/u);
  assert.equal((await new PersonalStore(db).budget(noon)).rows_written, 22411);
});
test("advance funding leaves room for directory reads and ordinary groups still run", async t => {
  const { db, store } = await setup(t);
  const group = await router(db);
  await store.run("UPDATE budgets SET rows_read=687000");
  assert.equal(await group.reserve(6, +noon, true), false);
  assert.equal(group.free, 0);
  assert.equal(await group.reserve(2, +noon), true);
  assert.equal((await new PersonalStore(db).budget(noon, 1, { lane: "directory" })).mode, "normal");
  assert.equal((await store.first("SELECT rows_read FROM budgets")).rows_read, 692000);
});

test("directory admission recovers immediately after a group returns unused slots", async t => {
  const { db, store } = await setup(t);
  const group = await router(db);
  await store.run("UPDATE budgets SET rows_read=690000");
  assert.equal(await group.reserve(6, +noon), true);
  const read = () => new PersonalStore(db).budget(noon, 1, { lane: "directory" });
  assert.equal((await read()).mode, "stopped");
  group.close();
  await group.store.flushBudget(noon);
  assert.equal((await read()).mode, "normal");
});

test("a concurrent settlement clears both refunds before a cold directory read", async t => {
  const { db, store } = await setup(t);
  await store.run("INSERT INTO budgets(day,rows_read) VALUES('2099-01-02',698000)");
  const calls = [new PersonalStore(db), new PersonalStore(db)];
  await Promise.all(calls.map(s => s.budget(noon)));
  for (const s of calls) { s.read = 30; s.written = 10; }
  await Promise.all(calls.map(s => s.flushBudget(noon)));
  assert.deepEqual(store.takeCredit("2099-01-02"), { read: 0, written: 0 });
  const cold = new PersonalStore({ ...db });
  const next = await cold.budget(noon, 1, { lane: "directory" });
  assert.deepEqual([next.mode, next.rows_read, next.rows_written], ["normal", 699062, 26]);
});

test("a lost settlement reply cannot double-refund or consume a later completion", async t => {
  const { db, store } = await setup(t);
  const a = new PersonalStore(db), b = new PersonalStore(db);
  for (const s of [a, b, store]) await s.budget(noon);
  await a.flushBudget(noon);
  const run = b.run.bind(b);
  b.run = async (...args) => {
    await store.flushBudget(noon);
    await run(...args);
    throw Error("lost adjustment");
  };
  await assert.rejects(b.flushBudget(noon), /lost adjustment/u);
  await b.flushBudget(noon);
  const next = await new PersonalStore(db).budget(noon);
  assert.deepEqual([next.requests, next.rows_written, next.rows_read], [4, 205, 2005]);
});

test("profile and legacy claims exclude each other across flag changes and wake the oldest tap", async t => {
  const { db, store } = await setup(t);
  const old = new PersonalStore(db, disabled);
  const due = { dueOnly: true };
  await store.run("INSERT INTO users(user_id,next_due) VALUES(7,1)");
  await old.lock(7, 1, async () => assert.equal(await store.lock(7, 2, assert.fail, due), false));
  const pending = [];
  await store.lock(7, 3, async (token, work, complete) => {
    assert.equal(await old.lock(7, 4, assert.fail), false);
    assert.equal(await store.lock(7, 4, assert.fail, due), false);
    await old.run("INSERT INTO inbox(update_id,user_id,payload,received_at) VALUES(8,7,'{}',4)");
    await complete([], ["UPDATE users SET next_due=? WHERE user_id=?", 25, 7]);
    assert.equal((await old.user(7)).lease_token, null);
  }, { ...due, onInbox: id => pending.push(id) });
  assert.deepEqual(pending, [8]);
  assert.equal((await old.user(7)).next_due, 25);
  assert.equal(await store.lock(7, 26, assert.fail, due), false);
  await store.run("UPDATE inbox SET status='done' WHERE update_id=8");
  await assert.rejects(store.lock(7, 26, async () => { throw Error("interrupted"); }, due));
  assert.equal(await old.lock(7, 27, async () => {}), true);
  await store.lock(7, 28, async (token, work, complete) => {
    await old.run("UPDATE users SET lease_token='new',lease_until=99999 WHERE user_id=7");
    await assert.rejects(complete([["UPDATE users SET blocked=1 WHERE user_id=7"]],
      ["UPDATE users SET next_due=? WHERE user_id=?", 66, 7]));
    assert.equal((await old.user(7)).blocked, 0);
  }, due);
  const user = await old.user(7);
  assert.deepEqual([user.lease_token, user.next_due], ["new", 25]);
  assert.equal(await old.lock(7, 100000, () => old.run("DELETE FROM users WHERE user_id=7")), true);
  assert.equal(await store.lock(7, 100001, () => store.run("INSERT INTO users(user_id) VALUES(7)")), true);
});
test("an existing privacy account cannot bypass a running profile lease during deletion", async t => {
  const f = await personalFixture(["0005_partial_queue_indexes.sql", "0006_partial_diagnostics_indexes.sql",
    "0007_inbox_uploading_index.sql", "0008_account_privacy.sql", "0009_ideas.sql", "0010_idea_replies.sql",
    "0011_retention_indexes.sql", "0012_user_lease.sql"]);
  t.after(() => f.close());
  const current = new PersonalStore(f.db, env), fallback = new PersonalStore(f.db, disabled);
  await current.run("INSERT INTO users(user_id,next_due) VALUES(7,1)");
  await current.run("INSERT INTO privacy_accounts(user_id,last_active_at) VALUES(7,1)");
  let calls = 0;
  const erase = () => deleteAccount(fallback, 7, 4, async () => { calls++; });
  await current.lock(7, 3, async () => {
    assert.equal((await erase()).busy, true);
    assert.equal(calls, 0);
    assert.equal((await current.user(7)).blocked, 0);
  }, { dueOnly: true });
  assert.equal((await erase()).deleted, true);
  assert.equal(calls, 1);
  assert.equal(await current.user(7), null);
});

test("workerd releases nested due callbacks before the parent response, including rejected delivery", async t => {
  const script = (await build({ entryPoints: ["personal/entry.js"], bundle: true, write: false,
    format: "esm", platform: "neutral", external: ["cloudflare:workers"],
    plugins: [{ name: "observe-disposal", setup(builder) {
      builder.onLoad({ filter: /[\\/]personal[\\/]worker\.js$/ }, () => ({ contents: `
        export async function runReserved(env, ctx, target) {
          await target.dueSlot();
          if (target.reject) throw Error("rejected");
          return { read: 1, written: 1 };
        }
        export default { async fetch(request, env, ctx) {
          let released = 0, called = 0, rejected = 0, beforeFailure;
          for (let i = 0; i < 10; i++) {
            const dueSlot = Object.assign(() => { called++; return { at: 1, end: 2 }; }, { [Symbol.dispose]() { released++; } });
            try { await ctx.exports.Background({ props: { group: true } }).deliver(() => ({ dueSlot, reject: i >= 8 })); }
            catch { rejected++; }
            if (i === 7) { await new Promise(resolve => setTimeout(resolve, 20)); beforeFailure = released; }
          }
          await new Promise(resolve => setTimeout(resolve, 20));
          return Response.json({ called, rejected, beforeFailure, released });
        } };
      ` }));
    } }] })).outputFiles[0].text;
  const mf = new Miniflare(convertV4MiniflareOptions({ name: "personal", modules: true, script,
    compatibilityDate: "2026-09-14", compatibilityFlags: ["nodejs_compat"] }));
  t.after(() => mf.dispose());
  assert.deepEqual(await (await mf.dispatchFetch("https://personal.internal/")).json(),
    { called: 10, rejected: 2, beforeFailure: 8, released: 10 });
});

test("workerd production entrypoint dispatches due and delivery via loopback, with HTTP fallback unavailable", async t => {
  const script = (await build({ entryPoints: ["personal/entry.js"], bundle: true, write: false,
    format: "esm", platform: "neutral", external: ["node:crypto", "cloudflare:workers"] })).outputFiles[0].text;
  const mf = new Miniflare(convertV4MiniflareOptions({ name: "personal", modules: true, script,
    compatibilityDate: "2026-09-14", compatibilityFlags: ["nodejs_compat"], d1Databases: { DB: "grouped" },
    bindings: { ...env, PERSONAL_SHARED_SECRET: "test", ADMIN_USER_ID: "100", BOT_TOKEN: "fake" },
    outboundService: () => { throw Error("unexpected external call"); } }));
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  for (const file of (await readdir("personal/migrations")).filter(f => f.endsWith(".sql")).sort()) {
    const source = await readFile("personal/migrations/" + file, "utf8");
    for (const sql of source.replace(/--[^\n]*/gu, "").replace(/;\s*END;/gi, "__END__").split(";").map(s => s.replaceAll("__END__", "; END;")).filter(s => s.trim()))
      await db.prepare(sql).run();
  }
  const post = path => mf.dispatchFetch("https://personal.internal/tick/" + path,
    { method: "POST", headers: { authorization: "Bearer test" } });
  await db.prepare("INSERT INTO users(user_id,group_id,next_due) VALUES(11,'x',1),(12,'x',1)").run();
  assert.equal((await post("due")).status, 200);
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM users WHERE next_due=1 OR lease_token IS NOT NULL").first("n"), 0);
  const store = new PersonalStore(db);
  for (const id of [11, 12]) await store.enqueue(await store.user(id), "rating-response", "", { due: 1 });
  assert.equal((await post("delivery")).status, 200);
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM jobs WHERE status='cancelled'").first("n"), 2);
  assert.equal(await db.prepare("SELECT SUM(requests) n FROM budgets").first("n"), 6);
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM locks").first("n"), 0);
});

test("a guarded tap can reserve one next slot, never bypass a longer cooldown", async t => {
  const { telegramSlotStatement, telegramOperation } = await import("../src/personal/delivery.js");
  const { store } = await setup(t);
  const now = +noon;
  assert.equal((await store.first(...telegramSlotStatement(now))).slot_at, now);
  assert.equal(await store.first(...telegramSlotStatement(now, ["0"])), null);
  assert.equal(await store.first(...telegramSlotStatement(now)), null);
  const reserved = await store.first(...telegramSlotStatement(now, ["1"]));
  assert.equal(reserved.slot_at, now + 84);
  assert.equal(await store.first(...telegramSlotStatement(now, ["1"])), null);
  await store.run("UPDATE rate_gate SET next_at=? WHERE key='telegram'", now + 2000);
  assert.equal(await store.first(...telegramSlotStatement(now + 84, ["1"])), null);
  const client = { call: () => assert.fail("slot superseded by 429") };
  const result = await telegramOperation(store, client, { user_id: 1, last_api_at: 0 }, "", "editMessageText", {}, now + 84,
    { queuedEdit: true, inline: true, reservedAt: now, preclaimed: reserved.slot_at, clock: () => now + 84, deferEditStamp() {} });
  assert.equal(result.retryAt, now + 2000);
});

test("429 in a due block invalidates its remaining slots, including in another child", async t => {
  const { dueSlots } = await import("../src/personal/group-budget.js");
  const { telegramOperation } = await import("../src/personal/delivery.js");
  const { store, db } = await setup(t);
  let now = +noon;
  t.mock.method(Date, "now", () => now);
  const take = dueSlots(store, 4);
  const client = { async call() { throw Object.assign(Error("limit"), { errorCode: 429, parameters: { retry_after: 2 } }); } };
  const send = async (id, api) => {
    const child = new PersonalStore(db, env);
    child.dueSlot = take;
    return telegramOperation(child, api, { user_id: id, last_api_at: 0 }, "", "editMessageText", {}, now,
      { queuedEdit: true, clock: Date.now, deferEditStamp() {} });
  };
  assert.ok((await send(1, { call: async () => true })).done);
  assert.equal((await store.first("SELECT next_at FROM rate_gate")).next_at, now + 336);
  now += 84;
  assert.equal((await send(2, client)).retryAt, now + 2000);
  now += 84;
  assert.equal((await send(3, { call: () => assert.fail("stale slot") })).retryAt, now + 1916);
});
