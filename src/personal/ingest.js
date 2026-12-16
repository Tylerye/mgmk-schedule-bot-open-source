import { dailyTeacherIndex } from "./miniapp-directory.js";
import { nightMarker } from "./night-publication.js";
import { backgroundPolicy } from "../background-policy.js";
import { mergeCatalog, groupKey } from "./catalog.js";
import { jobConflictUpdate } from './store.js';
import { enqueueMissingFanout, missingFanoutPrefix, missingFanoutStatement } from './missing-groups.js';
import { degradedReasons, degradedRowsLimit, degradedRowLength } from "./degraded.js";

const validDate = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
export const MAX_STAGE_SCHEDULES = 24;
export const MAX_STAGE_BYTES = 196608;

const validHash = v => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v);
const text = (v, max = 3000) => typeof v === "string" && v.length <= max;
const time = v => typeof v === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(v);

export function compactSchedule(schedule) {
  const lesson = l => ({ number: l.number, variants: l.variants.map(v => ({ subject: v.subject, room: v.room, teacher: v.teacher })),
    notes: l.notes.map(n => ({ text: n.text })) });
  return { ...schedule, rows: undefined, lessons: schedule.lessons.map(lesson),
    ...(schedule.untimedLessons && { untimedLessons: schedule.untimedLessons.map(lesson) }),
    notes: schedule.notes.map(n => ({ text: n.text })), statuses: schedule.statuses.map(n => ({ text: n.text })),
    timeline: schedule.timeline.map(e => e.type === "lesson" ? { type: "lesson", ...lesson(e), start: e.start, end: e.end } : e) };
}
export function validSchedule(s, dataset, manifest) {
  if (!s || !validDate(s.date) || s.date !== dataset.date || s.canonicalGroup !== groupKey(s.group) || !manifest[s.canonicalGroup]
    || s.hash !== manifest[s.canonicalGroup] || !validHash(s.hash) || !text(s.displayGroup, 40) || !Array.isArray(s.lessons)
    || s.lessons.length > 24 || !Array.isArray(s.timeline) || s.timeline.length > 60 || !Array.isArray(s.notes) || !Array.isArray(s.statuses)) return false;
  if (s.degraded !== undefined && (!degradedReasons.includes(s.degraded?.reason) || !Array.isArray(s.degraded.rows)
    || s.degraded.rows.length > degradedRowsLimit || !s.degraded.rows.every(row => text(row, degradedRowLength)))) return false;
  const note = n => n && text(n.text);
  const validLesson = l => Number.isInteger(l.number) && l.number > 0 && l.number <= 24 && Array.isArray(l.variants)
    && l.variants.length > 0 && l.variants.length <= 12 && l.variants.every(v => text(v.subject) && v.subject.trim() && text(v.room) && text(v.teacher))
    && Array.isArray(l.notes) && l.notes.length <= 30 && l.notes.every(note);
  if (s.untimedLessons !== undefined && !Array.isArray(s.untimedLessons)) return false;
  const rows = s.untimedLessons ? s.lessons.concat(s.untimedLessons) : s.lessons;
  return rows.length <= 24 && new Set(rows.map(l => l.number)).size === rows.length && rows.every(validLesson)
    && s.notes.length <= 50 && s.statuses.length <= 50 && s.notes.every(note) && s.statuses.every(note)
    && s.timeline.every(e => ["lesson", "break", "large_break", "lunch", "assembly", "curator_hour", "information_hour"].includes(e.type)
      && time(e.start) && time(e.end) && e.start < e.end && (e.type !== "lesson" || validLesson(e)))
    && s.timeline.filter(e => e.type === "lesson").length === s.lessons.length
    && s.lessons.every(l => JSON.stringify(l) === JSON.stringify((({ type, start, end, ...l }) => l)(s.timeline.find(e => e.type === "lesson" && e.number === l.number) ?? {})));
}

export async function mergeCatalogObservations(store, observations, seedVersion) {
  if (!Array.isArray(observations) || observations.length > 10 || observations.some(o => !o || !validDate(o.date))) throw new Error("Invalid catalog batch");
  const catalog = mergeCatalog([], observations);
  // Merge only touched groups, under the write transaction. Two simultaneously
  // uploaded PDFs must not replace one another's dates or aliases.
  const statements = catalog.map(group => [
    "INSERT INTO catalog(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=json_set(catalog.payload,"
    + "'$.dates',json((SELECT json_group_array(value) FROM (SELECT value FROM json_each(catalog.payload,'$.dates') UNION SELECT value FROM json_each(excluded.payload,'$.dates') ORDER BY value))),"
    + "'$.sourceLabels',json((SELECT json_group_array(value) FROM (SELECT value FROM json_each(catalog.payload,'$.sourceLabels') UNION SELECT value FROM json_each(excluded.payload,'$.sourceLabels'))))) "
    + "WHERE EXISTS(SELECT value FROM json_each(excluded.payload,'$.dates') EXCEPT SELECT value FROM json_each(catalog.payload,'$.dates')) "
    + "OR EXISTS(SELECT value FROM json_each(excluded.payload,'$.sourceLabels') EXCEPT SELECT value FROM json_each(catalog.payload,'$.sourceLabels'))",
    group.id, JSON.stringify(group),
  ]);
  if (validHash(seedVersion)) statements.push([
    "INSERT INTO settings(key,value) VALUES('catalog-seed-version',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value<>excluded.value",
    JSON.stringify(seedVersion),
  ]);
  await store.batch(statements);
}

export async function beginDataset(store, input) {
  if (!validHash(input.id) || !validDate(input.date) || !Number.isSafeInteger(input.generation) || input.generation <= 0
    || !input.manifest || typeof input.manifest !== "object" || Array.isArray(input.manifest) || Object.keys(input.manifest).length < 1
    || Object.keys(input.manifest).length > 200 || Object.entries(input.manifest).some(([id, hash]) => !/^\d{1,3}[\p{L}]{1,6}$/u.test(id) || !validHash(hash))
    || !Array.isArray(input.observations) || input.observations.length > 10) throw new Error("Invalid dataset manifest");
  // Catalog discovery is independent of which schedules parsed successfully.
  if (input.observations.length) await mergeCatalogObservations(store, input.observations);
  const existing = await store.first("SELECT * FROM datasets WHERE id=?", input.id);
  const manifest = JSON.stringify(input.manifest);
  if (existing && (existing.manifest !== manifest || existing.date !== input.date || existing.generation !== input.generation)) throw new Error("Dataset identity conflict");
  if (existing) return existing.status === "ready";
  await store.run("INSERT OR IGNORE INTO datasets(id,date,generation,manifest,expected_count,source_id,fingerprint) VALUES(?,?,?,?,?,?,?)",
    input.id, input.date, input.generation, manifest, Object.keys(input.manifest).length,
    typeof input.sourceId === "string" ? input.sourceId.slice(0, 100) : null, typeof input.fingerprint === "string" ? input.fingerprint.slice(0, 1000) : null);
  return false;
}

export async function stageSchedules(store, id, schedules) {
  const dataset = await store.first("SELECT * FROM datasets WHERE id=?", id);
  if (!dataset || !Array.isArray(schedules) || schedules.length > MAX_STAGE_SCHEDULES || !schedules.length) throw new Error("Invalid staging batch");
  const manifest = JSON.parse(dataset.manifest);
  if (schedules.some(s => !validSchedule(s, dataset, manifest))) throw new Error("Invalid staged schedule");
  if (dataset.status === "ready") return;
  await store.batch(schedules.map(s => ["INSERT INTO snapshots(dataset_id,group_id,hash,payload) VALUES(?,?,?,?) "
    + "ON CONFLICT(dataset_id,group_id) DO UPDATE SET hash=excluded.hash,payload=excluded.payload WHERE snapshots.payload<>excluded.payload", id, s.canonicalGroup, s.hash, JSON.stringify(s)]));
}

export async function activeSourceStatus(store, sourceId, date = null) {
  const active = await store.first("SELECT a.date,a.generation,d.source_id,d.fingerprint FROM active_versions a "
    + "JOIN datasets d ON d.id=a.dataset_id WHERE a.date=COALESCE(?,(SELECT json_extract(value,'$.date') FROM settings WHERE key=?))",
    date, `source:${sourceId}`);
  const known = active?.source_id === sourceId ? { date: active.date, generation: active.generation, fingerprint: active.fingerprint } : null;
  return { enabled: true, known, activeGeneration: active?.generation ?? null };
}

export const pinMorning = day => Date.parse(day + "T06:30:00+03:00");

// A missing group gets no ordinary delivery. Wake only subscribers pinned to
// the preceding publication, never an old backlog or an earlier live deadline.
export function wakeMissingPins(dataset) {
  const due = pinMorning(dataset.date);
  return ["UPDATE users INDEXED BY users_due SET next_due=? WHERE paused=0 AND blocked=0 "
    + "AND (next_due IS NULL OR next_due>?) AND group_id IS NOT NULL AND pin_message_id>0 "
    + "AND pin_date=(SELECT date FROM active_versions WHERE date<? ORDER BY date DESC LIMIT 1) "
    + "AND NOT EXISTS(SELECT 1 FROM active_versions WHERE date=?) "
    + "AND NOT EXISTS(SELECT 1 FROM settings WHERE key='auto-pin:'||users.user_id AND value='false') "
    + "AND NOT EXISTS(SELECT 1 FROM snapshots WHERE dataset_id=? AND group_id=users.group_id) "
    + "AND EXISTS(SELECT 1 FROM cards c WHERE c.user_id=users.user_id AND c.group_id=users.group_id "
    + "AND c.date=users.pin_date AND json_extract(c.parts,'$[0].id')=users.pin_message_id)",
    due, due, dataset.date, dataset.date, dataset.id];
}

export async function finishDataset(store, id, now = Date.now(), resume = false) {
  const dataset = await store.first("SELECT * FROM datasets WHERE id=?", id);
  if (!dataset) throw new Error("Unknown dataset");
  if (dataset.status === "ready") return false;
  const rows = await store.all("SELECT group_id,hash,payload FROM snapshots WHERE dataset_id=? ORDER BY group_id", id);
  const manifest = JSON.parse(dataset.manifest);
  if (rows.length !== dataset.expected_count || rows.some(r => manifest[r.group_id] !== r.hash)) throw new Error("Incomplete dataset; delivery prohibited");
  // Activation and creation of fanout cursors are one transaction. Generations
  // are assigned by the existing source job; older jobs cannot replace newer.
  const statements = [
    ["UPDATE datasets SET status='ready' WHERE id=?", id],
    ["UPDATE datasets SET status='superseded' WHERE date=? AND generation<? AND status='staging'", dataset.date, dataset.generation],
    // Unchanged groups keep any unfinished cursor; a changed group starts over.
    ["INSERT OR IGNORE INTO fanout(dataset_id,group_id,cursor) "
      + "SELECT s.dataset_id,s.group_id,COALESCE(pending.cursor,0) FROM snapshots s "
      + "LEFT JOIN active_versions a ON a.date=? "
      + "LEFT JOIN snapshots old ON old.dataset_id=a.dataset_id AND old.group_id=s.group_id AND old.hash=s.hash "
      + "LEFT JOIN fanout pending ON pending.dataset_id=old.dataset_id AND pending.group_id=old.group_id AND pending.status='pending' "
      + "WHERE s.dataset_id=? AND (a.generation IS NULL OR a.generation<?) "
      + "AND (old.group_id IS NULL OR pending.group_id IS NOT NULL) "
      + "AND EXISTS(SELECT 1 FROM users u WHERE u.group_id=s.group_id AND u.paused=0 AND u.blocked=0 AND u.user_id>COALESCE(pending.cursor,0))",
      dataset.date, id, dataset.generation],
    ...(dataset.source_id ? [missingFanoutStatement(dataset, now)] : []),
    wakeMissingPins(dataset),
  ];
  const activation = statements.length;
  statements.push(
    ["INSERT INTO active_versions(date,dataset_id,generation) VALUES(?,?,?) ON CONFLICT(date) DO UPDATE SET dataset_id=excluded.dataset_id,generation=excluded.generation "
      + "WHERE active_versions.generation<excluded.generation", dataset.date, id, dataset.generation],
    ...(resume ? [nightMarker(dataset, now)] : []),
    ...(dataset.source_id ? [["INSERT INTO settings(key,value) SELECT ?,? "
      + "WHERE EXISTS(SELECT 1 FROM active_versions WHERE date=? AND dataset_id=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      `source:${dataset.source_id}`, JSON.stringify({ fingerprint: dataset.fingerprint, date: dataset.date, generation: dataset.generation }), dataset.date, id]] : []),
    ["UPDATE settings SET value='null' WHERE key='source-error' AND value<>'null' "
      + "AND (json_extract(value,'$.date') IS NULL OR json_extract(value,'$.date')=?) "
      + "AND COALESCE(json_extract(value,'$.generation'),0)<=? "
      + "AND EXISTS(SELECT 1 FROM active_versions WHERE date=? AND dataset_id=?)",
      dataset.date, dataset.generation, dataset.date, id],
  );
  const index = dailyTeacherIndex(id, rows);
  if (new TextEncoder().encode(index).length < 1500000)
    statements.push(["INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM active_versions WHERE date=? AND dataset_id=?) "
      + "ON CONFLICT(key) DO UPDATE SET value=excluded.value", "teacher-index:" + dataset.date, index, dataset.date, id]);
  const results = await store.batch(statements);
  return Number(results[activation]?.meta?.changes) > 0;
}

export async function fanoutBatch(store, now = Date.now()) {
  // Do not spend one minute per empty group before reaching the pilot owner.
  // New/resumed subscribers obtain their own current snapshots on entry.
  const [, selected] = await store.batch([["UPDATE fanout SET status='done' WHERE status='pending' "
    + "AND group_id NOT GLOB '!missing:*' "
    + "AND EXISTS(SELECT 1 FROM datasets d WHERE d.id=fanout.dataset_id AND d.status='ready') "
    + "AND NOT EXISTS(SELECT 1 FROM users u WHERE u.group_id=fanout.group_id AND u.paused=0 AND u.blocked=0 AND u.user_id>fanout.cursor)"],
  ["SELECT f.*,d.date,a.dataset_id active_dataset FROM fanout f JOIN datasets d ON d.id=f.dataset_id "
    + "LEFT JOIN active_versions a ON a.date=d.date WHERE f.status='pending' AND d.status='ready' "
    + "ORDER BY d.generation DESC,f.group_id GLOB '!missing:*' LIMIT 1"]]);
  const event = selected.results[0];
  if (!event) return;
  if (event.active_dataset !== event.dataset_id) { await store.run("UPDATE fanout SET status='superseded' WHERE dataset_id=? AND status='pending'", event.dataset_id); return; }
  if (event.group_id.startsWith(missingFanoutPrefix)) return enqueueMissingFanout(store, event, now);
  // A batch spans subscribed groups in one bounded transaction,
  // rather than making late groups wait behind one HTTP invocation per group.
  // Reserve a revision range once; unused revisions are harmless gaps. All
  // selection and cursor advancement happens under the same D1 transaction,
  // so concurrent pumps cannot requeue recipients from a completed batch.
  // At most 24 new jobs (6 D1 writes each), 24 cursor/index updates
  // (2 each), and one sequence write fit the existing 200-write reservation.
  const limit = 24;
  // Jobs do not change subscription eligibility. Reuse the same bounded set
  // for allocation, enqueue and progress inside this transaction.
  const recipients = "SELECT u.user_id,u.group_id,u.epoch FROM fanout f "
    + "CROSS JOIN users u ON u.group_id=f.group_id "
    + "WHERE f.dataset_id=? AND f.status='pending' AND u.paused=0 AND u.blocked=0 AND u.user_id>f.cursor "
    + "AND EXISTS(SELECT 1 FROM active_versions WHERE date=? AND dataset_id=f.dataset_id) "
    + "ORDER BY f.group_id,u.user_id LIMIT ?";
  await store.batch([
    ["UPDATE job_revision_sequence SET value=value+? WHERE id=1 AND EXISTS(" + recipients + ")", limit, event.dataset_id, event.date, 1],
    ["INSERT INTO jobs(id,user_id,epoch,kind,date,priority,due,payload,revision) "
      + "SELECT CAST(u.user_id AS TEXT)||':card:'||?,u.user_id,u.epoch,'card',?,1,?,?,"
      + "(SELECT value FROM job_revision_sequence WHERE id=1)-?+ROW_NUMBER() OVER (ORDER BY u.group_id,u.user_id) "
      + "FROM (" + recipients + ") u WHERE 1 " + jobConflictUpdate({ publication: true }),
      event.date, event.date, now, backgroundPolicy(new Date(now)).night ? JSON.stringify({ publication: event.dataset_id }) : '{}', limit, event.dataset_id, event.date, limit],
    ["WITH progress AS MATERIALIZED (SELECT group_id,MAX(user_id) next_cursor FROM (" + recipients + ") GROUP BY group_id) "
      + "UPDATE fanout SET cursor=COALESCE((SELECT next_cursor FROM progress WHERE group_id=fanout.group_id),cursor),"
      + "status=CASE WHEN EXISTS(SELECT 1 FROM users u WHERE u.group_id=fanout.group_id AND u.paused=0 AND u.blocked=0 "
      + "AND u.user_id>COALESCE((SELECT next_cursor FROM progress WHERE group_id=fanout.group_id),fanout.cursor)) "
      + "THEN 'pending' ELSE 'done' END WHERE dataset_id=? AND status='pending' AND group_id IN (SELECT group_id FROM progress)",
      event.dataset_id, event.date, limit, event.dataset_id],
  ]);
}
