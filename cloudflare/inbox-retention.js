import { rowidStart, walkRows } from "../src/rowid-retention.js";

const retentionDays = 7;
const key = "telegram_inbox";

export function mainInboxTarget(now) {
  const cutoff = new Date(now - retentionDays * 86400000).toISOString();
  return {
    table: "telegram_inbox",
    where: "received_at<? AND EXISTS(SELECT 1 FROM telegram_updates WHERE update_id=telegram_inbox.update_id AND processed_at<?)",
    args: [cutoff, cutoff],
  };
}

export async function retainMainInbox(db, now) {
  const cursor = await db.prepare("SELECT row_cursor FROM privacy_retention_cursors WHERE name=?").bind(key).first();
  const result = await walkRows({
    all: async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results,
    run: (sql, ...args) => db.prepare(sql).bind(...args).run(),
  }, mainInboxTarget(now), { cursor: cursor?.row_cursor ?? rowidStart, deleteLimit: 8 });
  const next = result.exhausted ? rowidStart : result.next;
  if ((cursor?.row_cursor ?? rowidStart) !== next)
    await db.prepare("INSERT INTO privacy_retention_cursors(name,row_cursor) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET row_cursor=excluded.row_cursor")
      .bind(key, next).run();
  return result.selected;
}
