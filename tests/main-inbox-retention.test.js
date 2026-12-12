import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { mainInboxTarget, retainMainInbox } from "../cloudflare/inbox-retention.js";
import { rowidCandidates, rowidDeletion } from "../src/rowid-retention.js";
import { sqliteAdapter } from "./helpers/sqlite-adapter.js";

test("Main retention seeks by rowid and deletes only old, already processed payload", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    for (const migration of [
      "0001_initial", "0002_webhook_inbox", "0004_attention", "0005_acknowledgements",
      "0006_recruitments", "0007_event_reminders", "0008_teachers", "0013_account_privacy",
    ]) db.exec(await readFile("migrations/" + migration + ".sql", "utf8"));
    const now = Date.parse("2026-12-06T00:00:00Z");
    const target = mainInboxTarget(now);
    for (const [sql, ...args] of [rowidCandidates(target), rowidDeletion(target, [11])]) {
      const plan = db.prepare("EXPLAIN QUERY PLAN " + sql).all(...args).map(row => row.detail).join("\n");
      assert.match(plan, /SEARCH telegram_inbox USING INTEGER PRIMARY KEY/u);
      assert.match(plan, /SEARCH telegram_updates USING INTEGER PRIMARY KEY/u);
      assert.doesNotMatch(plan, /SCAN (?:telegram_inbox|telegram_updates)/u);
    }
    db.exec(`INSERT INTO telegram_inbox VALUES
      (11,'{}','2026-11-25T00:00:00Z'),(22,'{}','2026-11-25T00:00:00Z'),(33,'{}','2026-12-05T00:00:00Z');
      INSERT INTO telegram_updates VALUES (11,'2026-11-26T00:00:00Z'),(33,'2026-12-05T00:00:00Z');`);
    assert.equal(await retainMainInbox(sqliteAdapter(db), now), 1);
    assert.deepEqual(db.prepare("SELECT update_id FROM telegram_inbox ORDER BY update_id").all().map(row => row.update_id), [22, 33]);
  } finally { db.close(); }
});
