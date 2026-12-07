import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { withStateLock } from "../cloudflare/d1-store.js";
import { admitInteractive } from "../cloudflare/ingress-admission.js";

test("runtime lock accounting preserves admission and avoids counting existing locks", { timeout: 20000 }, async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    name: "runtime-locks",
    modules: true,
    script: "export default {fetch(){return new Response('ok')}}",
    compatibilityDate: "2026-09-14",
    d1Databases: { DB: "runtime-locks" },
  }));
  try {
    const database = await mf.getD1Database("DB");
    await database.prepare("CREATE TABLE runtime_locks(name TEXT PRIMARY KEY, owner TEXT NOT NULL, locked_until INTEGER NOT NULL)").run();
    await database.prepare("WITH RECURSIVE n(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM n WHERE id<316) "
      + "INSERT INTO runtime_locks SELECT 'fixture:'||id,'1',1 FROM n").run();
    const admissions = [], batchSizes = [];
    const DB = {
      prepare: sql => database.prepare(sql),
      async batch(statements) {
        batchSizes.push(statements.length);
        const results = await database.batch(statements);
        admissions.push(...results.map(result => result.meta));
        return results;
      },
    };

    assert.equal(await admitInteractive({ DB }, 1, 120000), true);
    assert.equal(await admitInteractive({ DB }, 1, 120001), true);
    assert.deepEqual(batchSizes.splice(0), [3, 3, 3, 3], "without the table, both legacy batches retry in full");
    const legacy = await database.prepare("SELECT owner FROM runtime_locks WHERE name IN ('ingress:all:60','ingress:1:60','ingress:1:10')").all();
    assert.deepEqual(legacy.results.map(row => row.owner), ["2", "2", "2"], "fallback never charges twice");
    const before = admissions.splice(0).slice(-3);
    await database.prepare("CREATE TABLE security_storage_counts(name TEXT PRIMARY KEY, rows INTEGER NOT NULL CHECK(rows>=0))").run();
    const migration = await readFile(new URL("../migrations/0012_runtime_lock_accounting.sql", import.meta.url), "utf8");
    for (const sql of migration.replace(/^--.*$/gmu, "").replace(/;\s*END;/gu, "__END__;")
      .split(";").map(s => s.trim().replaceAll("__END__", "; END")).filter(Boolean)) await database.prepare(sql).run();

    assert.equal(await admitInteractive({ DB }, 1, 120002), true);
    assert.deepEqual(batchSizes.splice(0), [3]);
    const after = admissions.splice(0);
    assert.ok(before.every((meta, index) => meta.rows_read > 300 && after[index].rows_read < 10));
    assert.deepEqual(before.map(x => x.rows_written), after.map(x => x.rows_written));
    console.log(JSON.stringify({ scenario: "three-admission-rules", before: before.map(x => x.rows_read), after: after.map(x => x.rows_read) }));
    assert.equal(await admitInteractive({ DB, INTERACTIVE_BURST_LIMIT: 1 }, 2, 120003), true);
    assert.equal(await admitInteractive({ DB, INTERACTIVE_BURST_LIMIT: 1 }, 2, 120004), false);
    assert.deepEqual(admissions.splice(0).map(meta => Number(meta.changes > 0)), [1, 1, 1, 1, 1, 0]);
    assert.equal((await withStateLock(DB, async () => true, { name: "test-ephemeral" })).acquired, true);
    const counted = await database.prepare("SELECT rows FROM security_storage_counts WHERE name='runtime_locks'").first("rows");
    const actual = await database.prepare("SELECT COUNT(*) AS n FROM runtime_locks").first("n");
    assert.equal(counted, actual);

    await database.prepare("CREATE TABLE teacher_users(user_id INTEGER PRIMARY KEY)").run();
    await database.prepare("INSERT INTO teacher_users VALUES(10)").run();
    const teacher = {};
    const env = { DB, INTERACTIVE_TOTAL_LIMIT: 3, INTERACTIVE_USER_LIMIT: 1 };
    assert.equal(await admitInteractive(env, 10, 180000, { teacher }), true);
    assert.equal(teacher.enrolled, true);
    const otherTeacher = {};
    assert.equal(await admitInteractive(env, 11, 180001, { teacher: otherTeacher }), true);
    assert.equal(otherTeacher.enrolled, false);
    const knownOnDenial = {};
    assert.equal(await admitInteractive(env, 10, 180002, { teacher: knownOnDenial }), false);
    assert.equal(knownOnDenial.enrolled, true, "global check still returns routing before the user denial");
    const globalDenial = {};
    assert.equal(await admitInteractive(env, 12, 180003, { teacher: globalDenial }), false);
    assert.equal(globalDenial.enrolled, undefined);
    assert.equal(await admitInteractive(env, 10, 180004), false, "local denial cache still applies");
    assert.deepEqual(admissions.splice(0).map(meta => Number(meta.changes > 0)),
      [1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0], "user denial only charges the global counter");
    assert.equal(await database.prepare("SELECT owner FROM runtime_locks WHERE name='ingress:all:60'").first("owner"), "3");
    assert.equal(await database.prepare("SELECT owner FROM runtime_locks WHERE name='ingress:10:10'").first("owner"), "1");
    assert.equal(await database.prepare("SELECT owner FROM runtime_locks WHERE name='ingress:12:60'").first(), null);

    const concurrent = await Promise.all(Array.from({ length: 6 }, () => admitInteractive(
      { DB, INTERACTIVE_USER_LIMIT: 2 }, 20, 240000,
    )));
    assert.equal(concurrent.filter(Boolean).length, 2);
  } finally {
    await mf.dispose();
  }
});
