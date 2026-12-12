const caches = new WeakMap();
const tableCount = "(SELECT COUNT(*) FROM runtime_locks)";
const durableCount = "COALESCE((SELECT rows FROM security_storage_counts WHERE name='runtime_locks')," + tableCount + ")";

function incrementAdmission(database, count, { name, slot, limit, teacherId }) {
  const capacity = `${count}<100000`;
  return database.prepare("INSERT INTO runtime_locks(name,owner,locked_until) SELECT ?, '1', ? WHERE " + capacity + " "
    + "ON CONFLICT(name) DO UPDATE SET owner=CASE WHEN runtime_locks.locked_until=excluded.locked_until "
    + "THEN CAST(CAST(runtime_locks.owner AS INTEGER)+1 AS TEXT) ELSE '1' END,locked_until=excluded.locked_until "
    + "WHERE runtime_locks.locked_until<excluded.locked_until OR "
    + "(runtime_locks.locked_until=excluded.locked_until AND CAST(runtime_locks.owner AS INTEGER)<?)"
    + (teacherId ? " RETURNING EXISTS(SELECT 1 FROM teacher_users WHERE user_id=?) AS enrolled" : ""))
    .bind(name, slot, limit, ...(teacherId ? [teacherId] : []));
}

// Keep the decimal minute prefix readable by a rolling older Worker. The
// suffix is [ten-second slot, spent, accepted]. A burst denial still charges
// the minute, a minute denial never touches the burst. Import a legacy burst
// only while converting that user's current minute.
function userAdmission(db, count, minute, burst) {
  const prior = "substr(runtime_locks.owner,instr(runtime_locks.owner,' ')+1)";
  const slot = "json_extract(" + prior + ",'$[0]')";
  const spent = "CASE WHEN " + slot + "=?3 THEN json_extract(" + prior + ",'$[1]') "
    + "WHEN instr(runtime_locks.owner,' ')=0 THEN COALESCE((SELECT CAST(owner AS INTEGER) FROM runtime_locks "
    + "WHERE name=?6 AND locked_until=?3),0) ELSE 0 END";
  return db.prepare("INSERT INTO runtime_locks(name,owner,locked_until) SELECT ?1,'1 '||json_array(CAST(?3 AS INTEGER),1,1),?2 "
    + "WHERE CASE WHEN changes()=1 THEN " + count + "<100000 ELSE 0 END "
    + "ON CONFLICT(name) DO UPDATE SET owner=CASE WHEN runtime_locks.locked_until<?2 THEN excluded.owner ELSE "
    + "(CAST(runtime_locks.owner AS INTEGER)+1)||' '||CASE WHEN " + slot + ">?3 THEN json_set(" + prior + ",'$[2]',0) "
    + "ELSE json_array(CAST(?3 AS INTEGER),CAST(MIN(?5,(" + spent + ")+1) AS INTEGER),(" + spent + ")<?5) END END,locked_until=?2 "
    + "WHERE runtime_locks.locked_until<?2 OR (runtime_locks.locked_until=?2 AND CAST(runtime_locks.owner AS INTEGER)<?4) "
    + "RETURNING json_extract(substr(owner,instr(owner,' ')+1),'$[2]') AS accepted")
    .bind(minute.name, minute.slot, burst.slot, minute.limit, burst.limit, burst.name);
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
  ].map(([subject, period, limit]) => {
    const slot = Math.floor(now / (period * 1000));
    return { name: `ingress:${subject}:${period}`, slot, period, limit, teacherId: teacher && subject === "all" ? id : null };
  });
  const batch = count => env.DB.batch([incrementAdmission(env.DB, count, rules[0]), userAdmission(env.DB, count, rules[1], rules[2])]);
  let results;
  try {
    results = await batch(durableCount);
  } catch (error) {
    // D1 rolls back the batch on error. Retry only when the old schema has
    // no accounting table, so successful counters are never charged twice.
    const missingTable = [error?.message, error?.cause?.message].some(
      message => /no such table: (?:main\.)?security_storage_counts\b/u.test(message ?? ""),
    );
    if (!missingTable) throw error;
    results = await batch(tableCount);
  }
  if (teacher && results[0]?.meta?.changes > 0) teacher.enrolled = Boolean(results[0].results?.[0]?.enrolled);
  const rejected = !results[0]?.meta?.changes ? rules[0] : !results[1]?.meta?.changes ? rules[1]
    : results[1].results?.[0]?.accepted === 1 ? null : rules[2];
  if (rejected) {
    if (cache.size >= 4096) cache.delete(cache.keys().next().value);
    cache.set(user, (rejected.slot + 1) * rejected.period * 1000);
    return false;
  }
  return true;
}
