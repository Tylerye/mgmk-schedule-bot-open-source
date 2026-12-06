import { purgeAccountStatements } from "./privacy.js";

const DAY = 86_400_000;
export const personalRetentionDays = { inbox: 14, jobs: 30, operations: 30, inactive: 180 };
const dormantLimit = 12;
const pageSize = 24;
const cursorKey = "retention:inactive-cursor";
const operationCursorKey = "retention:operations-cursor";
const terminal = "status IN ('done','superseded','cancelled') AND kind NOT IN ('alert','owner_alert')";
const operationStatus = "status IN ('succeeded','failed','retry') AND instr(id, ':alert:')=0";

const operationWindow = `FROM operations INDEXED BY privacy_operations_age WHERE ${operationStatus}
  AND started_at<? AND (started_at,rowid)>(?,?) ORDER BY started_at,rowid LIMIT 24`;

export function retentionQueries(now, operationCursor = [0, 0]) {
  return [
    ["inbox", "update_id", "SELECT update_id FROM inbox WHERE status='done' AND payload='{}' AND completed_at<? ORDER BY completed_at LIMIT 4", now - personalRetentionDays.inbox * DAY],
    ["inbox", "update_id", "SELECT update_id FROM inbox WHERE status='uploading' AND received_at<? ORDER BY received_at LIMIT 4", now - 60 * 60 * 1000],
    ["jobs", "id", `SELECT id FROM jobs INDEXED BY jobs_retention WHERE ${terminal} AND completed_at<? ORDER BY completed_at LIMIT 12`, now - personalRetentionDays.jobs * DAY],
    // Bound the age-index pass before checking whether a user still has pending delivery.
    ["operations", "id", `SELECT candidate.id FROM (SELECT id,user_id ${operationWindow}) candidate `
      + "WHERE NOT EXISTS(SELECT 1 FROM jobs WHERE user_id=candidate.user_id AND status='pending')",
    now - personalRetentionDays.operations * DAY, ...operationCursor],
  ];
}

export async function retentionCandidates(store, now = Date.now()) {
  const candidates = await store.batch(retentionQueries(now).map(([, , select, ...params]) => [select, ...params]));
  const [inbox, uploading, jobs, operations] = candidates.map(result => result.results.length);
  return { inbox, uploading, jobs, operations, bounded: true };
}

export const dormantQuery = "SELECT user_id,last_active_at FROM privacy_accounts INDEXED BY privacy_inactive "
  + "WHERE deleting=0 AND last_active_at<? AND (last_active_at,user_id)>(?,?) ORDER BY last_active_at,user_id LIMIT ?";

async function smallDormantAccount(store, id, cutoff) {
  return store.first("SELECT 1 FROM privacy_accounts p JOIN users u ON u.user_id=p.user_id "
    + "WHERE p.user_id=?1 AND p.deleting=0 AND p.last_active_at<?2 AND (u.paused=1 OR u.blocked=1) "
    + "AND NOT EXISTS(SELECT 1 FROM jobs WHERE user_id=p.user_id AND kind='owner_alert') "
    + "AND NOT EXISTS(SELECT 1 FROM inbox WHERE user_id=p.user_id AND status IN ('pending','uploading')) "
    + ["inbox", "cards"].map(table => `AND NOT EXISTS(SELECT 1 FROM ${table} WHERE user_id=p.user_id LIMIT 1 OFFSET ${dormantLimit})`).join(" ")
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
  let end = null;
  let profiles = 0;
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

export async function maintainPersonalRecords(store, { now = Date.now(), enabled = false, dryRun = true, ownerId } = {}) {
  if (!enabled || dryRun) return { ...await retentionCandidates(store, now), applied: false };
  const cursor = await store.setting(operationCursorKey, [0, 0]);
  const age = now - personalRetentionDays.operations * DAY;
  const [sample, ...results] = await store.batch([
    [`SELECT started_at,rowid ${operationWindow}`, age, ...cursor],
    ...retentionQueries(now, cursor).map(([table, key, select, ...params]) =>
      [`DELETE FROM ${table} WHERE ${key} IN (${select}) RETURNING ${key}`, ...params]),
  ]);
  const last = sample.results.at(-1);
  if (last || cursor[0]) await store.setSetting(operationCursorKey, last ? [last.started_at, last.rowid] : [0, 0]);
  const [inbox, uploading, jobs, operations] = results.map(result => result.results.length);
  return { inbox, uploading, jobs, operations, profiles: await pruneInactive(store, now, ownerId),
    bounded: true, applied: true };
}
