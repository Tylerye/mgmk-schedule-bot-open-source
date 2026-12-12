// A skipped night tick may resume only jobs from a newly activated version.
// Keep a small map for simultaneous dates. Prune expired entries on activation.
const key = "night:publications";
export function nightMarker(dataset, now) {
  return ["INSERT INTO settings(key,value) SELECT ?,json_object(?,json_object('date',?,'generation',?,'at',?)) "
    + "WHERE changes()=1 AND EXISTS(SELECT 1 FROM active_versions WHERE date=? AND dataset_id=? AND generation=?) "
    + "ON CONFLICT(key) DO UPDATE SET value=json_patch((SELECT json_group_object(key,json(value)) "
    + "FROM json_each(settings.value) WHERE json_extract(value,'$.at')>?),excluded.value)",
    key, dataset.id, dataset.date, dataset.generation, now, dataset.date, dataset.id, dataset.generation, now-120000];
}

export async function pendingPublications(store, now) {
  const row = await store.first("SELECT value FROM settings WHERE key=?", key);
  if (!row) return [];
  return Object.entries(JSON.parse(row.value)).filter(([, v]) => !v.owner && v.at <= now && v.at > now-95000);
}

const active = "EXISTS(SELECT 1 FROM active_versions WHERE date=? AND dataset_id=? AND generation=?)";
export async function claimPublication(store, id, now) {
  if (!/^[a-f0-9]{64}$/u.test(id)) return null;
  const path = '$."' + id + '"';
  const item = await store.first("SELECT json_extract(value,?) AS data FROM settings WHERE key=?", path, key);
  if (!item?.data) return null;
  const v = JSON.parse(item.data);
  if (v.owner || now < v.at+29000 || now >= v.at+95000) return null;
  const owner = crypto.randomUUID();
  const result = await store.run("UPDATE settings SET value=json_set(value,?,json(?)) WHERE key=? AND json_extract(value,?)=? AND "
    + active + " AND EXISTS(SELECT 1 FROM jobs WHERE status='pending' AND due<=? AND json_extract(payload,'$.publication')=?)",
    path, JSON.stringify({ ...v, owner, until: now+44000 }), key, path, item.data, v.date, id, v.generation, now+1200, id);
  return result.meta.changes ? owner : null;
}

export async function ownsPublication(store, id, owner, now) {
  if (!/^[a-f0-9]{64}$/u.test(id) || !owner) return false;
  const path = '$."' + id + '"';
  return Boolean(await store.first("SELECT 1 FROM settings s JOIN active_versions a ON a.date=json_extract(s.value,?||'.date') "
    + "WHERE s.key=? AND a.dataset_id=? AND a.generation=json_extract(s.value,?||'.generation') "
    + "AND json_extract(s.value,?||'.owner')=? AND json_extract(s.value,?||'.until')>?",
    path, key, id, path, path, owner, path, now));
}
