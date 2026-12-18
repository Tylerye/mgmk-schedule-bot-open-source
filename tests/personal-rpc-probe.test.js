import test from "node:test";
import assert from "node:assert/strict";
import { personalFixture } from "./helpers/personal-fixture.js";
import { PersonalStore } from "../src/personal/store.js";
import { GroupBudget, dueSlots } from "../src/personal/group-budget.js";
import { startProbe, prepareProbe, saveProbe } from "../src/personal/rpc-probe.js";
import { telegramOperation } from "../src/personal/delivery.js";
import worker, { runReserved } from "../personal/worker.js";

const start = Date.parse("2026-12-18T13:30Z");
const end = Date.parse("2026-12-19T13:25Z");
const day = "2026-12-18";
const env = { PERSONAL_GROUP_BUDGET: "true", PERSONAL_USER_LEASE: "true", PERSONAL_SHARED_SECRET: "test" };

async function setup(t) {
  const f = await personalFixture(["0012_user_lease.sql"]);
  t.after(() => f.close());
  t.mock.timers.enable({ apis: ["Date"], now: start });
  f.sqlite.function("unixepoch", () => Math.floor(Date.now() / 1000));
  return f;
}

test("probe has fixed UTC boundaries, a finite admission range and no single-user writes", async t => {
  const { store } = await setup(t);
  for (const ms of [start - 1, end, end + 86400000]) assert.equal(startProbe(true, ms, 1), undefined);
  assert.equal(startProbe(false, start, 1), undefined);
  assert.equal(startProbe(true, start, 7501), undefined);
  assert.equal(startProbe(true, start, 7500).index, 0);
  assert.equal(startProbe(true, end - 1, 1).index, 5);
  await store.budget(new Date(start));
  store.probe = startProbe(true, start, 1);
  store.probe.http = 1;
  assert.equal(prepareProbe(store), false);
  store.probe.http = 2;
  t.mock.timers.tick(end - start);
  await saveProbe(store);
  assert.equal(await store.first("SELECT 1 FROM settings"), null);
});

test("concurrent probe writers respect all six caps, count their own cost and leave headroom", async t => {
  const { store, db } = await setup(t);
  for (const d of [day, "2026-12-19"]) await store.run("INSERT INTO budgets(day) VALUES(?)", d);
  const write = async i => {
    const s = new PersonalStore({ prepare: db.prepare.bind(db), batch: db.batch.bind(db) });
    s.probe = startProbe(true, Date.now(), i + 1);
    s.reservationDay = new Date().toISOString().slice(0, 10);
    s.probe.dispatched = 4;
    await saveProbe(s);
  };
  await store.run("UPDATE budgets SET rows_written=21999");
  await write(0);
  assert.equal(await store.first("SELECT 1 FROM settings"), null);
  await store.run("UPDATE budgets SET rows_written=0");
  for (const minutes of [0, 60, 120, 630, 1050, 1230]) {
    t.mock.timers.setTime(start + minutes * 60000);
    await Promise.all(Array.from({ length: 70 }, (_, i) => write(i)));
  }
  const rows = await store.all("SELECT json_array_length(value) n FROM settings ORDER BY key");
  assert.deepEqual(rows.map(x => x.n), [32, 32, 60, 36, 42, 46]);
  const days = await store.all("SELECT * FROM budgets ORDER BY day");
  for (const row of days) assert.deepEqual([row.rows_written, row.rows_read], [124 * 4, 0]);
});

test("charge each attempted probe before flush and stop trying after a zero-row result", async t => {
  const { db, store } = await setup(t);
  await store.budget(new Date(), 1, { router: true });
  store.probe = startProbe(true, start, 1, true, db);
  assert.equal(store.probe.dueRouter, 1);
  store.probe.http = 3;
  const before = store.read;
  assert.ok(prepareProbe(store));
  assert.equal(store.read, before + 6);
  await store.flushBudget(new Date(), { immediate: true });
  assert.equal((await store.first("SELECT rows_read FROM budgets")).rows_read, before + 8);
  await store.run("UPDATE budgets SET rows_written=21999");
  await saveProbe(store);
  assert.equal(startProbe(true, start, 2, false, db), undefined);
  assert.equal(startProbe(true, start + 3600000, 3, false, db).dueRouter, 0);
});

test("receipt persistence failure after Telegram rejection is a D1 failure", async t => {
  const { store, sqlite } = await setup(t);
  sqlite.exec("INSERT INTO users(user_id) VALUES(11); CREATE TRIGGER reject_receipt BEFORE UPDATE ON operations "
    + "BEGIN SELECT RAISE(ABORT,'receipt db failure'); END");
  const client = { async call() { throw Object.assign(Error("rejected"), { errorCode: 400, apiRejected: true }); } };
  await assert.rejects(telegramOperation(store, client, await store.user(11), "send-card:fake", "sendMessage",
    { text: "test" }), /receipt db failure/);
  assert.equal(store.rpcStage, 5);
});

test("probe distinguishes lost replies, invalid cost, unused slots and an unconfirmed adjustment", async t => {
  const { store } = await setup(t);
  await store.budget(new Date(), 1, { router: true });
  const p = store.probe = startProbe(true, start, 1);
  const group = new GroupBudget(store, start);
  assert.ok(await group.reserve(6, start));
  await group.dispatch(take => { take(); return { read: 10, written: 2 }; }, {});
  await assert.rejects(group.dispatch(() => { throw Error("before"); }, {}));
  await assert.rejects(group.dispatch(take => { take(); throw Error("after"); }, {}));
  await assert.rejects(group.dispatch(take => { take(); return {}; }, {}));
  group.close();
  assert.deepEqual([p.slots, p.dispatched, p.taken, p.cost, p.before, p.after, p.invalid, p.free],
    [6, 4, 3, 1, 1, 2, 1, 2]);
  store.run = async () => { throw Error("D1"); };
  await assert.rejects(store.flushBudget(), /D1/);
  assert.equal(p.paidW, 0);
  assert.equal(p.unknown, 1);
  assert.ok(p.unknownW > 0);
  await store.flushBudget();
  assert.equal(p.unknown, 1);
});

test("a failed probe cannot replace a successful router response or replay the refund", async t => {
  const { db, sqlite, store } = await setup(t);
  sqlite.exec("INSERT INTO users(user_id,next_due) VALUES(11,1),(12,1),(13,1),(14,1);"
    + "CREATE TRIGGER refuse BEFORE INSERT ON settings BEGIN SELECT RAISE(ABORT,'no sample'); END");
  const pending = [];
  const context = {
    waitUntil: promise => pending.push(promise),
    exports: { Background: () => ({ deliver: async take => {
      take();
      return { read: 10, written: 2 };
    } }) },
  };
  const response = await worker.fetch(new Request("https://personal.internal/tick/due",
    { method: "POST", headers: { authorization: "Bearer test" } }),
  { ...env, DB: db, PERSONAL_RPC_PROBE: "true" }, context);
  assert.equal(response.status, 200);
  assert.equal(pending.length, 1);
  await Promise.all(pending);
  assert.equal(await store.first("SELECT 1 FROM settings"), null);
  const row = await store.first("SELECT * FROM budgets");
  assert.equal(row.requests, 5);
  assert.ok(row.rows_written >= 8 && row.rows_written < 20);
});

test("first ambiguous group debit is observable even without a dispatch and is never refunded", async t => {
  const { store, db } = await setup(t);
  await store.budget(new Date(), 1, { router: true });
  const p = store.probe = startProbe(true, start, 1);
  const group = new GroupBudget(store, start);
  const first = store.first.bind(store);
  store.first = async (...args) => { await first(...args); throw Error("lost"); };
  await assert.rejects(group.reserve(4, start), /lost/);
  group.close();
  await store.flushBudget();
  await saveProbe(store);
  const cold = new PersonalStore(db);
  const [sample] = await cold.setting("rpc-window-v1:0");
  assert.deepEqual([sample.lostReserve, sample.debitR, sample.debitW, sample.dispatched], [1, 8000, 400, 0]);
  assert.equal(p.paidW, 0);
  assert.equal((await cold.first("SELECT rows_written FROM budgets")).rows_written, 424);
});

test("group credit is separate from other completions even on an ambiguous settlement", async t => {
  const { store, db } = await setup(t);
  for (const lost of [false, true]) {
    const neighbor = new PersonalStore(db);
    await store.budget(new Date(), 1, { router: true });
    await neighbor.budget(new Date());
    const p = store.probe = startProbe(true, start, 1);
    neighbor.read = 100;
    neighbor.written = 10;
    await neighbor.flushBudget();
    const ownW = store.reserved.written - store.written;
    if (lost) store.run = async () => { throw Error("lost adjustment"); };
    const flush = store.flushBudget(new Date(), { immediate: true });
    if (lost) await assert.rejects(flush, /lost adjustment/);
    else await flush;
    assert.equal(lost ? p.unknownW : p.paidW, ownW);
    assert.equal(lost ? p.uncertainSharedW : p.sharedW, 190);
  }
});

test("due gate denial and shared D1 errors are distinct from unused slots", async t => {
  const { store } = await setup(t);
  const p = store.probe = startProbe(true, start, 1);
  await store.run("INSERT INTO rate_gate VALUES('telegram',?)", start + 1000);
  const denied = dueSlots(store, 2);
  assert.equal(await denied(), null);
  store.first = async () => { throw Error("gate"); };
  const broken = dueSlots(store, 2);
  await Promise.all([assert.rejects(broken(), /gate/), assert.rejects(broken(), /gate/)]);
  assert.deepEqual([p.dueSlot, p.denied, p.gateError], [3, 1, 2]);
});

test("a later group debit separates applied, ambiguous and shared credits from the final settlement", async t => {
  const { store, db } = await setup(t);
  await store.budget(new Date(), 1, { router: true });
  const p = store.probe = startProbe(true, start, 1);
  const group = new GroupBudget(store, start);
  for (let i = 0; i < 2; i++) {
    assert.ok(await group.reserve(2, start));
    for (let j = 0; j < 2; j++) await group.dispatch(take => {
      take();
      return { read: 50, written: 10 };
    }, {});
  }
  const neighbor = new PersonalStore(db);
  await neighbor.budget(new Date());
  neighbor.read = 1900;
  neighbor.written = 195;
  await neighbor.flushBudget();
  store.first = async () => { throw Error("ambiguous"); };
  await assert.rejects(group.reserve(2, start), /ambiguous/);
  group.close();
  await store.flushBudget();
  assert.deepEqual([p.rolledR, p.rolledW, p.paidR, p.paidW], [3900, 180, 0, 0]);
  assert.deepEqual([p.unknownR, p.unknownW, p.uncertainSharedR, p.uncertainSharedW], [3900, 180, 100, 5]);
  assert.deepEqual([p.lostReserve, p.debitR, p.debitW], [1, 0, 15]);
  assert.equal(store.takeCredit(day).written, 17);
});

test("classify the actual claim, not lower-priority pins for the same recipient", async t => {
  const { db, store } = await setup(t);
  const target = { id: 11, end: start + 60000 };
  await store.run("INSERT INTO users(user_id, group_id) VALUES(11,'x')");
  const user = await store.user(11);
  await store.enqueue(user, "pin", "", { priority: 2, due: 1 });
  await store.enqueue(user, "rating-response", "", { priority: 1, due: 1 });
  const deliver = () => runReserved({ ...env, DB: db, BOT_TOKEN: "fake" }, {}, target, assert.fail);
  assert.equal((await deliver()).kind, 3);
  await store.enqueue(user, "card", day, { priority: 0, due: 1 });
  assert.equal((await deliver()).kind, 1);
  assert.equal((await deliver()).kind, 2);
  assert.equal((await deliver()).kind, 0);
});
