import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { personalFixture } from "./helpers/personal-fixture.js";
import { deleteAccount } from "../src/personal/privacy.js";
import { GroupBudget, checkBackgroundHeadroom } from "../src/personal/group-budget.js";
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
