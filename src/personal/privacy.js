export const privacyVersion = 1;
const DAY = 86_400_000;

export async function accountPrivacy(store, id, { now, channel, entry = false, accept, legacy = false }) {
  const row = await store.first("SELECT * FROM privacy_accounts WHERE user_id=?", id);
  if (row?.deleting) return { allowed: false, deleting: true };
  if (accept === privacyVersion) {
    const saved = await store.run("INSERT INTO privacy_accounts(user_id,consent_version,consented_at,last_active_at) VALUES(?,?,?,?) "
      + "ON CONFLICT(user_id) DO UPDATE SET consent_version=excluded.consent_version,consented_at=excluded.consented_at,"
      + "last_active_at=excluded.last_active_at WHERE deleting=0 AND consent_version IS NOT excluded.consent_version",
    id, privacyVersion, now, now);
    if (saved.meta?.changes) return { allowed: true, accepted: true };
    const current = await store.first("SELECT consent_version,deleting FROM privacy_accounts WHERE user_id=?", id);
    return { allowed: current?.consent_version === privacyVersion && !current.deleting };
  }
  if (!row && !legacy) return { allowed: false, prompt: entry };
  if (!row || row.last_active_at <= now - 14 * DAY) {
    await store.run("INSERT INTO privacy_accounts(user_id,last_active_at) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE "
      + "SET last_active_at=excluded.last_active_at WHERE deleting=0 AND last_active_at<=?", id, now, now - 14 * DAY);
  }
  if (!entry || row?.consent_version === privacyVersion) return { allowed: true };
  const field = channel === "app" ? "app_notice_version" : "bot_notice_version";
  if (row?.[field] === privacyVersion) return { allowed: true };
  const shown = await store.run(`UPDATE privacy_accounts SET ${field}=? WHERE user_id=? AND deleting=0
    AND consent_version IS NOT ? AND ${field} IS NOT ?`, privacyVersion, id, privacyVersion, privacyVersion);
  return { allowed: true, prompt: Boolean(shown.meta?.changes) };
}

const settingNames = ["homework", "miniapp-v17", "rating-20261120-v1", "rating-update-20261123-v1"];

function accountRows(id) {
  return [
    ...["inbox", "cards"].map(table => [table, "user_id=?", id]),
    ...["jobs", "operations"].map(table => [table, "id>=? AND id<? AND user_id=?", `${id}:`, `${id};`, id]),
    ["jobs", "user_id=? AND kind='owner_alert'", id],
    ["settings", "key IN (?,?,?,?)", ...settingNames.map(key => `${key}:${id}`)],
    ...["screen-v1", "commands-v1"].map(prefix =>
      ["settings", "key>=? AND key<?", `${prefix}:${id}:`, `${prefix}:${id};`]),
  ];
}

const profileRows = id => [
  ["DELETE FROM users WHERE user_id=?", id],
  ["DELETE FROM privacy_accounts WHERE user_id=?", id],
  ["DELETE FROM locks WHERE user_id=?", id],
];

export function purgeAccountStatements(id) {
  return [...accountRows(id).map(([table, where, ...params]) => [`DELETE FROM ${table} WHERE ${where}`, ...params]), ...profileRows(id)];
}

export const eraseBatchSize = 64;

export async function deleteAccount(store, id, now, deleteMain) {
  let deleted = false;
  await store.lock(id, now, async (_token, _work, complete) => {
    // Keep a retryable marker if either database is temporarily unavailable.
    // While present it also rejects new consent and data-bearing requests.
    await store.batch([
      ["INSERT INTO privacy_accounts(user_id,last_active_at,deleting) VALUES(?,?,1) "
        + "ON CONFLICT(user_id) DO UPDATE SET deleting=1 WHERE deleting=0", id, now],
      ["UPDATE users SET paused=1,blocked=1,next_due=NULL WHERE user_id=? AND blocked=0", id],
    ]);
    await deleteMain(id);
    // Let a previously admitted upload finish before dropping its reservation.
    // No new upload can reserve a slot after the deletion marker is written.
    if (await store.first("SELECT 1 FROM inbox WHERE user_id=? AND status='uploading' AND received_at>? LIMIT 1",
      id, now - 120000)) return;
    const targets = accountRows(id);
    const found = targets.map(([table, where, ...params]) => [`SELECT 1 FROM ${table} WHERE ${where} LIMIT 1`, ...params]);
    const batch = targets.map(([table, where, ...params]) =>
      [`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${where} LIMIT ${eraseBatchSize})`, ...params]);
    // Keep requests small enough for D1 even for accounts with old histories.
    await store.batch(batch);
    if ((await store.batch(found)).some(result => result.results.length)) return;
    await complete(profileRows(id));
    deleted = true;
  });
  return deleted;
}
