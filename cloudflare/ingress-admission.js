const caches = new WeakMap();
const tableCount = "(SELECT COUNT(*) FROM runtime_locks)";
const durableCount = "COALESCE((SELECT rows FROM security_storage_counts WHERE name='runtime_locks')," + tableCount + ")";

function incrementAdmission(database, count, name, slot, limit, teacherId) {
  return database.prepare("INSERT INTO runtime_locks(name,owner,locked_until) SELECT ?, '1', ? WHERE " + count + "<100000 "
    + "ON CONFLICT(name) DO UPDATE SET owner=CASE WHEN runtime_locks.locked_until=excluded.locked_until "
    + "THEN CAST(CAST(runtime_locks.owner AS INTEGER)+1 AS TEXT) ELSE '1' END,locked_until=excluded.locked_until "
    + "WHERE runtime_locks.locked_until<excluded.locked_until OR "
    + "(runtime_locks.locked_until=excluded.locked_until AND CAST(runtime_locks.owner AS INTEGER)<?)"
    + (teacherId ? " RETURNING EXISTS(SELECT 1 FROM teacher_users WHERE user_id=?) AS enrolled" : ""))
    .bind(name, slot, limit, ...(teacherId ? [teacherId] : [])).run();
}

function positive(value, fallback) {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("Invalid ingress limit");
  return number;
}

async function admitAlbum(database, user, album, now) {
  const key = `ingress:album:${user}:60`;
  const recent = () => database.prepare("SELECT 1 FROM runtime_locks, json_each(runtime_locks.owner) "
    + "WHERE name=? AND locked_until>? AND json_each.key=? AND json_each.value>?")
    .bind(key, now, album, now).first();
  if (await recent()) return true;
  const active = "(SELECT json_group_object(key,value) FROM json_each(runtime_locks.owner) WHERE value>?4)";
  const result = await database.prepare(`INSERT INTO runtime_locks(name,owner,locked_until)
    SELECT ?1,json_object(?2,?3),?3 WHERE ${durableCount}<100000
    ON CONFLICT(name) DO UPDATE SET
      owner=json_patch(${active},excluded.owner),locked_until=MAX(runtime_locks.locked_until,excluded.locked_until)
    WHERE NOT EXISTS(SELECT 1 FROM json_each(runtime_locks.owner) WHERE key=?2 AND value>?4)
      AND (SELECT count(*) FROM json_each(runtime_locks.owner) WHERE value>?4)<6`).bind(key, album, now + 60000, now).run();
  return result.meta?.changes > 0 || Boolean(await recent());
}

export async function admitInteractive(env, id, now = Date.now(), { album, teacher } = {}) {
  let cache = caches.get(env.DB);
  if (!cache) {
    cache = new Map();
    caches.set(env.DB, cache);
  }
  const user = String(id);
  if (!album && cache.get(user) > now) return false;
  for (const binding of ["INTERACTIVE_BURST", "INTERACTIVE_USER", "INTERACTIVE_TOTAL"]) {
    if (!env[binding] || (album && binding === "INTERACTIVE_BURST")) continue;
    const subject = binding === "INTERACTIVE_TOTAL" ? "all" : user;
    const admission = await env[binding].limit({ key: `${env.WORKER_PUBLIC_ORIGIN ?? "instance"}:${subject}` });
    if (!admission.success) return false;
  }
  if (album) {
    const key = `${env.WORKER_PUBLIC_ORIGIN ?? "instance"}:${user}:${album}`;
    if (env.INTERACTIVE_ALBUM && !(await env.INTERACTIVE_ALBUM.limit({ key })).success) return false;
    return admitAlbum(env.DB, user, album, now);
  }
  const rules = [
    ["all", 60, positive(env.INTERACTIVE_TOTAL_LIMIT, 120)],
    [user, 60, positive(env.INTERACTIVE_USER_LIMIT, 30)],
    [user, 10, positive(env.INTERACTIVE_BURST_LIMIT, 10)],
  ];
  let count = durableCount;
  for (const [subject, period, limit] of rules) {
    const slot = Math.floor(now / (period * 1000));
    const name = `ingress:${subject}:${period}`;
    // Reuse a durable ingress round trip for routing. The membership check is a PK lookup.
    const teacherId = teacher && subject === "all" ? id : null;
    let result;
    try {
      result = await incrementAdmission(env.DB, count, name, slot, limit, teacherId);
    } catch (error) {
      // The oldest supported local databases predate the accounting table.
      const missingTable = [error?.message, error?.cause?.message].some(
        message => /no such table: (?:main\.)?security_storage_counts\b/u.test(message ?? ""),
      );
      if (count === tableCount || !missingTable) throw error;
      count = tableCount;
      result = await incrementAdmission(env.DB, count, name, slot, limit, teacherId);
    }
    if (!(result.meta?.changes > 0)) {
      if (cache.size >= 4096) cache.delete(cache.keys().next().value);
      cache.set(user, (slot + 1) * period * 1000);
      return false;
    }
    if (teacherId) teacher.enrolled = Boolean(result.results?.[0]?.enrolled);
  }
  return true;
}
