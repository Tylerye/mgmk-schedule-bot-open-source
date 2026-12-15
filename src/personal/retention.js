import { dateInTimezone } from "../dates.js";
import { rowidCandidates, rowidStart, walkRows } from "../rowid-retention.js";
import { purgeAccountStatements } from "./privacy.js";
import { pruneReviews } from "./reviews.js";
import { pruneMiniAppUsage } from "./miniapp-usage.js";

const DAY = 86_400_000;
export const personalRetentionDays = { inbox: 14, jobs: 30, operations: 30, inactive: 180 };
const dormantLimit = 12, pageSize = 24;
const cursorKey = "retention:inactive-cursor";
const legacyCursor = "retention:legacy-cursor";

export function retentionTargets(now) {
  return {
    inbox: { table: "inbox", where: "status IN ('done','rejected','conflict') AND payload='{}' AND completed_at<?",
      args: [now - personalRetentionDays.inbox * DAY], limit: 8 },
    uploading: { table: "inbox", where: "status='uploading' AND received_at<?", args: [now - 3_600_000], limit: 4 },
    jobs: { table: "jobs", where: "status IN ('done','superseded','cancelled') AND kind NOT IN ('alert','owner_alert') AND completed_at<?",
      args: [now - personalRetentionDays.jobs * DAY], limit: 12 },
    operations: { table: "operations", where: "status IN ('succeeded','failed','retry') AND instr(id, ':alert:')=0 AND started_at<?"
      + " AND NOT EXISTS(SELECT 1 FROM jobs WHERE user_id=operations.user_id AND status='pending')",
    args: [now - personalRetentionDays.operations * DAY], limit: 24 },
  };
}

export async function retentionCandidates(store, now = Date.now()) {
  const entries = Object.entries(retentionTargets(now));
  const results = await store.batch(entries.map(([, target]) => rowidCandidates(target)));
  return { ...Object.fromEntries(entries.map(([name, target], index) =>
    [name, Math.min(target.limit, results[index].results.filter(row => row.eligible).length)])), bounded: true };
}

const legacyBatchSize = 16;
async function seedLegacyProfiles(store, now) {
  const cursor = await store.setting(legacyCursor, 0);
  if (cursor === null) return;
  const rows = await store.all("SELECT user_id FROM users WHERE rowid>? ORDER BY rowid LIMIT ?", cursor, legacyBatchSize);
  await store.batch(rows.map(({ user_id }) =>
    ["INSERT OR IGNORE INTO privacy_accounts(user_id,last_active_at) SELECT user_id,? FROM users WHERE user_id=?", now, user_id]));
  await store.setSetting(legacyCursor, rows.length < legacyBatchSize ? null : rows.at(-1).user_id);
}

export const dormantQuery = "SELECT user_id,last_active_at FROM privacy_accounts INDEXED BY privacy_inactive "
  + "WHERE deleting=0 AND last_active_at<? AND (last_active_at,user_id)>(?,?) ORDER BY last_active_at,user_id LIMIT ?";

async function smallDormantAccount(store, id, cutoff) {
  return store.first("SELECT 1 FROM privacy_accounts p JOIN users u ON u.user_id=p.user_id "
    + "WHERE p.user_id=?1 AND p.deleting=0 AND p.last_active_at<?2 AND (u.paused=1 OR u.blocked=1) "
    + "AND NOT EXISTS(SELECT 1 FROM inbox WHERE user_id=p.user_id AND status='pending') "
    + "AND NOT EXISTS(SELECT 1 FROM inbox WHERE user_id=p.user_id AND status='uploading') "
    + `AND NOT EXISTS(SELECT 1 FROM cards WHERE user_id=p.user_id LIMIT 1 OFFSET ${dormantLimit})`
    + ` AND NOT EXISTS(SELECT 1 FROM jobs WHERE id>=?3 AND id<?4 LIMIT 1 OFFSET ${dormantLimit})`
    + ` AND NOT EXISTS(SELECT 1 FROM operations WHERE id>=?3 AND id<?4 LIMIT 1 OFFSET ${dormantLimit})`
    + " AND NOT EXISTS(SELECT 1 FROM jobs WHERE id>=?3 AND id<?4 AND status IN ('pending','uncertain'))"
    + " AND NOT EXISTS(SELECT 1 FROM operations WHERE id>=?3 AND id<?4 AND status IN ('started','uncertain'))"
    + ` AND NOT EXISTS(SELECT 1 FROM settings WHERE key>=?5 AND key<?6 LIMIT 1 OFFSET ${dormantLimit})`,
  id, cutoff, `${id}:`, `${id};`, `screen-v1:${id}:`, `screen-v1:${id};`);
}

async function pruneInactive(store, now, ownerId) {
  const cutoff = now - personalRetentionDays.inactive * DAY;
  const cursor = await store.setting(cursorKey, [0, 0]);
  const page = await store.all(dormantQuery, cutoff, ...cursor, pageSize);
  let end = null, profiles = 0;
  for (const candidate of page) {
    const id = candidate.user_id;
    end = [candidate.last_active_at, id];
    if (id === ownerId || !await smallDormantAccount(store, id, cutoff)) continue;
    await store.lock(id, now, async (_token, _work, complete) => {
      if (!await smallDormantAccount(store, id, cutoff)) return;
      await complete(purgeAccountStatements(id));
      profiles = 1;
    });
    break;
  }
  if (end || cursor[0]) await store.setSetting(cursorKey, end ?? [0, 0]);
  return profiles;
}

export function pruneTeacherIndexes(now) {
  const cutoff = dateInTimezone(new Date(now - 14 * DAY), "Europe/Minsk");
  return ["DELETE FROM settings WHERE key>=? AND key<?", "teacher-index:0000-01-01", "teacher-index:" + cutoff];
}

export async function maintainPersonalRecords(store, { now = Date.now(), enabled = false, dryRun = true, ownerId } = {}) {
  if (!enabled || dryRun) return { ...await retentionCandidates(store, now), applied: false };
  const stats = {};
  const db = { all: store.all.bind(store), run: store.run.bind(store) };
  for (const [name, target] of Object.entries(retentionTargets(now))) {
    const key = "retention:rowid:" + name;
    const cursor = await store.setting(key, rowidStart);
    const result = await walkRows(db, target, { cursor, deleteLimit: target.limit });
    const next = result.exhausted ? rowidStart : result.next;
    if (next !== cursor) await store.setSetting(key, next);
    stats[name] = result.selected;
  }
  await seedLegacyProfiles(store, now);
  await store.run(...pruneMiniAppUsage(new Date(now)));
  await store.run(...pruneTeacherIndexes(now));
  await store.run(...pruneReviews(now));
  return { ...stats, profiles: await pruneInactive(store, now, ownerId), bounded: true, applied: true };
}
