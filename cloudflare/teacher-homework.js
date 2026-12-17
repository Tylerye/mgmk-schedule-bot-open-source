import bells from "../config/bells.json" with { type: "json" };
import { bellEvents } from "../src/schedule/timeline.js";
import { hourName, subjectId } from "../miniapp/app/subjects.js";
import { addDays, dateInTimezone, timeInTimezone } from "../src/dates.js";
import { displayGroup, groupKey, isGroupLabel } from "../src/personal/catalog.js";
import { InputError } from "./request-json.js";
import { teacherApplication } from "./teacher-apply.js";

import { batchStatement, editStatement } from "./teacher-batch.js";

const day = now => dateInTimezone(now, "Europe/Minsk");
// Older 8-Сба student records and the current 8Са PDF share one feed.
const canonical = group => groupKey(displayGroup(group));
const groupPrefix = group => "thw:" + canonical(group) + ":";
const upper = prefix => prefix + "\u{10ffff}";
const rows = result => result.results.map(row => JSON.parse(row.value));
const teacherList = (db, prefix) => db.prepare("SELECT value FROM teacher_settings "
  + "WHERE key>=? AND key<? AND value<>'{}' ORDER BY key DESC LIMIT 50").bind(prefix, upper(prefix));

// The Personal deletion marker blocks new requests. Revoke the seat before
// walking its PK range, so late edits cannot move an item behind the cursor.
export async function eraseTeacherData(db, userId) {
  const prefix = "thwt:" + userId + ":";
  // A single anonymous generation invalidates in-flight applications without
  // retaining an account ID after deletion. Both changes commit together.
  await db.batch([
    db.prepare("INSERT INTO teacher_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .bind("application-generation", JSON.stringify(crypto.randomUUID())),
    db.prepare("DELETE FROM teacher_settings WHERE key=?").bind("apply:" + userId),
  ]);
  const jobs = "thwj:" + userId + ":";
  await db.prepare("DELETE FROM teacher_settings WHERE key>=? AND key<?").bind(jobs, upper(jobs)).run();
  for (;;) {
    const { results } = await db.prepare("SELECT key,json_extract(value,'$.group') AS label,"
      + "json_extract(value,'$.date') AS date,json_extract(value,'$.id') AS id "
      + "FROM teacher_settings WHERE key>=? AND key<? ORDER BY key LIMIT 100")
      .bind(prefix, upper(prefix)).all();
    if (!results.length) return;
    const copies = results.filter(r => r.label && r.date && r.id && prefix + r.id === r.key)
      .map(r => groupPrefix(r.label) + r.date + ":" + r.id);
    // Exact indexed keys only. Keep both sides in one retryable transaction.
    await db.batch([
      ...(copies.length ? [db.prepare("DELETE FROM teacher_settings WHERE key IN (SELECT value FROM json_each(?))")
        .bind(JSON.stringify(copies))] : []),
      db.prepare("DELETE FROM teacher_settings WHERE key>=? AND key<=?").bind(prefix, results.at(-1).key),
    ]);
    if (results.length < 100) return;
  }
}

export async function groupHomework(db, group, now = new Date()) {
  if (!group || !isGroupLabel(group)) return [];
  const prefix = groupPrefix(group);
  return rows(await db.prepare("SELECT value FROM teacher_settings WHERE key>=? AND key<? ORDER BY key LIMIT 50")
    .bind(prefix + addDays(day(now), -7) + ":", upper(prefix)).all());
}

function field(value, max) {
  if (typeof value !== "string" || /[\p{Cc}\p{Cs}]/u.test(value)) return null;
  const clean = value.normalize("NFC").trim();
  return clean && Array.from(clean).length <= max ? clean : null;
}

// Cache only successful projections, never bindings, requests, identity checks
// or promises that would carry an outstanding I/O operation between isolates.
const lessonCache = new Map();
export function clearLessonCache() { lessonCache.clear(); }
const ttl = 600000;
async function weekLessons(personal, scope, id, previewUsername, botDay, signal, fresh, homeworkGroup) {
  const kind = "teacher";
  const key = JSON.stringify([scope, kind, id, botDay, homeworkGroup]);
  const cached = lessonCache.get(key);
  if (!fresh && scope && cached?.expires > Date.now()) return cached.projection;
  let data;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      const response = await personal("miniapp/directory", {
        kind, id, week: true, botDay, previewUsername, homework: true, homeworkGroup,
      }, { signal });
      data = await response.json();
      if (!data.ok || data.status !== "ready" || !Array.isArray(data.days)) throw new InputError(503, "directory");
      break;
    } catch (error) {
      if (attempt || signal.aborted || (error.status && error.status < 500)) throw error;
    }
  }
  const lessons = [];
  // Only the authenticated teacher's own directory can supply these rows.
  // Never infer an assignment right from notes, a room or a curator hour.
  for (const { date, events, untimedLessons } of data.days) {
    const slots = Array.isArray(untimedLessons) ? bellEvents(bells, date) : [];
    const late = slots.length ? untimedLessons.filter(e => e.type === "lesson" && Number.isInteger(e.number)
      && e.number > 8 && e.number <= 24 && !slots.some(slot => slot.type === "lesson" && slot.number === e.number)) : [];
    for (const event of events.filter(e => e.type === "lesson" && e.start).concat(late)) {
      const subject = field(event.subject, 80);
      if (!subject) continue;
      for (const name of event.groups ?? []) if (isGroupLabel(name))
        lessons.push({ date, start: event.start ?? null, group: displayGroup(name), subject, assignmentKey: event.assignmentKey });
    }
  }
  const periods = [];
  if (homeworkGroup) for (const { date, start, hour } of data.periods ?? []) {
    const subject = hourName(hour);
    if (subject) periods.push({ date, start, hour, subject, group: displayGroup(homeworkGroup) });
  }
  const projection = { lessons, keys: data.identityKeys ?? [], periods };
  if (scope) {
    lessonCache.delete(key);
    if (lessonCache.size >= 96) lessonCache.delete(lessonCache.keys().next().value);
    lessonCache.set(key, { projection, expires: Date.now() + ttl });
  }
  return projection;
}

// A shortened name may identify a single chain of increasingly specific
// initials. Two incompatible expansions make the short name unsafe.
function matchesAssignment(id, candidate, keys, seats, complete) {
  if (!candidate || !(candidate.startsWith(id) || id.startsWith(candidate))) return false;
  const prefix = candidate.length < id.length ? candidate : id;
  const exact = candidate === id && id.split("|")[1]?.length >= 2;
  if (!complete) return exact;
  // A shorter approved key is a different account, never an alias for
  // another approved teacher. Retain the full exact owner's own lessons.
  if (!exact && seats.some(key => key !== id && (key.startsWith(prefix) || prefix.startsWith(key)))) return false;
  let longest = candidate.length > id.length ? candidate : id;
  for (const key of keys) if (key?.startsWith(prefix)) {
    if (key.startsWith(longest)) longest = key;
    else if (!longest.startsWith(key)) return false;
  }
  return true;
}

async function options(db, personal, teacher, previewUsername, now, scope, fresh, feedback) {
  const today = day(now);
  const monday = addDays(today, -((new Date(today).getUTCDay() + 6) % 7));
  const deadline = AbortSignal.timeout(6000);
  // Only the current week also requests the curator's upcoming periods.
  const results = await Promise.allSettled([-7, 0, 7].map(async offset => {
    deadline.throwIfAborted();
    let abort;
    const expired = new Promise((_, reject) => {
      abort = () => reject(new InputError(503, "directory"));
      deadline.addEventListener("abort", abort, { once: true });
    });
    try {
      return await Promise.race([expired,
        weekLessons(personal, scope, teacher.key, previewUsername, addDays(monday, offset), deadline, fresh,
          offset === 0 && isGroupLabel(teacher.curator) ? teacher.curator : undefined)]);
    } finally { deadline.removeEventListener("abort", abort); }
  }));
  const good = results.filter(r => r.status === "fulfilled");
  feedback.partial = good.length < results.length;
  if (!good.length) throw new InputError(503, "directory");
  // Keep one spelling for equivalent subjects across weeks.
  const groups = new Map(), labels = new Map(), unique = new Map();
  const keys = new Set(good.flatMap(result => result.value.keys));
  const approved = [];
  // A second approved teacher may be absent from every current source.
  // Read only the application key range, and only for shortened matches.
  if (good.some(r => r.value.lessons.some(l => l.assignmentKey !== teacher.key
    || teacher.key.split("|")[1]?.length < 2))) {
    const prefix = "apply:";
    const seats = await db.prepare("SELECT json_extract(value,'$.key') AS id FROM teacher_settings "
      + "WHERE key>=? AND key<? AND json_extract(value,'$.status')='approved'")
      .bind(prefix, upper(prefix)).all();
    for (const seat of seats.results) if (typeof seat.id === "string") approved.push(seat.id);
  }
  for (const result of good) for (const { assignmentKey, ...lesson } of result.value.lessons) {
    if (!matchesAssignment(teacher.key, assignmentKey, keys, approved, good.length === results.length)) {
      if (assignmentKey && good.length === results.length) {
        feedback.denied.add(canonical(lesson.group) + ":" + subjectId(lesson.subject));
      }
      continue;
    }
    const id = subjectId(lesson.subject);
    if (!id) continue;
    const group = canonical(lesson.group);
    const key = group + ":" + id;
    groups.set(group, lesson.group);
    labels.set(key, lesson.subject);
    unique.set(key + ":" + lesson.date + ":" + lesson.start, { lesson, group, key });
  }
  const time = timeInTimezone(now, "Europe/Minsk");
  const periods = good.flatMap(result => result.value.periods)
    .filter(p => p.date > today || (p.date === today && p.start > time));
  if (!unique.size && !periods.length && good.length < results.length) throw new InputError(503, "directory");
  return [...unique.values()].map(({ lesson, group, key }) => ({ ...lesson, group: groups.get(group), subject: labels.get(key) }))
    .concat(periods)
    .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
}

function homeworkText(value) {
  if (typeof value !== "string") return null;
  const lines = value.replace(/\t/gu, " ").replace(/\r\n?/gu, "\n");
  if (/[\p{Cc}\p{Cs}]/u.test(lines.replace(/\n/gu, ""))) return null;
  const text = lines.normalize("NFC").trim().replace(/\n(?: *\n)+/gu, "\n\n");
  return text.split("\n").length <= 20 && Array.from(text).length <= 1000 ? text : null;
}

function validate(input, today) {
  const text = homeworkText(input.text), { date } = input;
  if (!text) throw new InputError(400, "text");
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(date)
    || date < today || date > addDays(today, 30) || !Number.isFinite(Date.parse(date)) || addDays(date, 0) !== date)
    throw new InputError(400, "date");
  return { text, date };
}

async function allowedLesson(getLessons, group, subject, date, room) {
  const requested = field(group, 24), course = field(subject, 80);
  if (!requested || !isGroupLabel(requested) || !course) throw new InputError(400, "lesson");
  const key = subjectId(course);
  const hour = ["curator_hour", "information_hour"].find(type => subjectId(hourName(type)) === key);
  const { lessons, feedback } = await getLessons();
  const lesson = lessons.find(item => canonical(item.group) === canonical(requested)
    && subjectId(item.subject) === key && item.hour === hour && (!hour || item.date === date));
  if (!lesson) {
    if (feedback.partial) throw new InputError(503, "directory");
    const ambiguous = feedback.denied.has(canonical(requested) + ":" + key);
    throw new InputError(400, hour ? "period" : ambiguous ? "ambiguous" : "lesson");
  }
  if (!hour) return { group: lesson.group, subject: lesson.subject };
  const place = field(room, 40);
  if (!place) throw new InputError(400, "room");
  return { group: lesson.group, subject: lesson.subject, hour, room: place };
}

// Count issued tasks, not just remaining ones. Both copies are inserted by
// one statement. The indexed 20th-key check runs inside the same transaction.
const insertPair = "WITH copies(k) AS (VALUES(?),(?)) INSERT INTO teacher_settings(key,value) "
  + "SELECT k,? FROM copies WHERE NOT EXISTS (SELECT 1 FROM teacher_settings "
  + "WHERE key>=? AND key<? LIMIT 1 OFFSET 19) "
  + "AND NOT EXISTS(SELECT 1 FROM teacher_settings WHERE key>=? AND key<? "
  + "AND json_extract(value,'$.group')=? AND json_extract(value,'$.subject')=? "
  + "AND json_extract(value,'$.date')=? AND json_extract(value,'$.text')=? AND json_extract(value,'$.room') IS ?) "
  + "AND EXISTS(SELECT 1 FROM teacher_settings WHERE key=? AND json_extract(value,'$.status')='approved' AND json_extract(value,'$.key')=? AND json_extract(value,'$.curator') IS ?)";

async function add(db, prefix, userId, teacher, input, getLessons, now, onCreated) {
  const today = day(now), { text, date } = validate(input, today);
  const lesson = await allowedLesson(getLessons, input.group, input.subject, date, input.room);
  const { group, subject } = lesson;
  const id = today + ":" + now.getTime() + ":" + crypto.randomUUID();
  const item = { id, ...lesson, date, text, teacher: teacher.label, at: now.toISOString() };
  const issued = prefix + today + ":";
  const since = new Date(now.getTime() - 180000);
  const [written, , list] = await db.batch([
    db.prepare(insertPair).bind(prefix + id, groupPrefix(group) + date + ":" + id, JSON.stringify(item), issued, upper(issued),
      prefix + day(since) + ":" + since.getTime(), upper(prefix), group, subject, date, text, item.room ?? null, "apply:" + userId, teacher.key, teacher.curator ?? null),
    batchStatement(db, userId, canonical(group), item, now.getTime()),
    teacherList(db, prefix),
  ]);
  if (!written.meta.changes) {
    const current = await teacherApplication(db, userId);
    if (current?.status !== "approved" || current.key !== teacher.key
      || (current.curator ?? null) !== (teacher.curator ?? null)) throw new InputError(403, "teacher");
    const items = rows(list);
    const existing = items.find(r => r.group === group && r.subject === subject && r.date === date
      && r.text === text && r.room === item.room && Date.parse(r.at) >= since.getTime());
    if (existing) return { ok: true, item: existing, items };
    throw new InputError(429, "daily limit");
  }
  onCreated?.(item, canonical(group));
  return { ok: true, item, items: rows(list) };
}

const groupRow = item => groupPrefix(item.group) + item.date + ":" + item.id;

async function findItem(db, prefix, id) {
  if (typeof id !== "string" || !/^\d{4}-\d{2}-\d{2}:\d{13}:[a-f0-9-]{36}$/u.test(id))
    throw new InputError(400, "id");
  const key = prefix + id;
  const row = await db.prepare("SELECT value FROM teacher_settings WHERE key>=? AND key<? LIMIT 1")
    .bind(key, upper(key)).first();
  const item = row && JSON.parse(row.value);
  if (item?.id !== id) throw new InputError(404, "item");
  return { item, key, row };
}

async function change(db, prefix, input, today, getLessons, userId, teacher, now, onChanged) {
  const { id } = input;
  const { item, key, row } = await findItem(db, prefix, id);
  if (input.op === "edit") {
    if ((input.group !== undefined && input.group !== item.group)
      || (input.subject !== undefined && input.subject !== item.subject)) throw new InputError(400, "immutable");
    const updated = { ...item, ...validate(input, today) };
    const lesson = await allowedLesson(getLessons, item.group, item.subject, updated.date, input.room);
    updated.subject = lesson.subject;
    if (lesson.hour) updated.room = lesson.room;
    // Compare both old copies in the same statement. A concurrent delete,
    // correction or account revocation cannot leave a second group key.
    const old = groupRow(item);
    const move = item.date !== updated.date;
    const notify = move || item.text !== updated.text || item.room !== updated.room;
    const [changed, ...rest] = await db.batch([
      db.prepare("UPDATE teacher_settings SET " + (move ? "key=CASE WHEN key=? THEN ? ELSE key END," : "") + "value=? "
        + "WHERE key IN (?,?) AND (SELECT count(*) FROM teacher_settings WHERE key IN (?,?) AND value=?)=2 "
        + "AND EXISTS(SELECT 1 FROM teacher_settings WHERE key=? AND json_extract(value,'$.status')='approved' AND json_extract(value,'$.key')=? AND json_extract(value,'$.curator') IS ?)")
        .bind(...(move ? [old, groupRow(updated)] : []), JSON.stringify(updated), old, key, old, key, row.value, "apply:" + userId, teacher.key, teacher.curator ?? null),
      ...(notify ? [editStatement(db, userId, canonical(item.group), updated, now.getTime())] : []),
      teacherList(db, prefix),
    ]);
    if (!changed.meta.changes) throw new InputError(409, "changed");
    if (notify) onChanged?.(updated, canonical(item.group));
    return { ok: true, item: updated, items: rows(rest.at(-1)) };
  }
  // Same-day removal erases the content but keeps a quota marker. Older
  // entries no longer count against today's limit and can be deleted outright.
  const forget = id.startsWith(today + ":") ? "UPDATE teacher_settings SET value='{}'" : "DELETE FROM teacher_settings";
  const [removed, , , list] = await db.batch([
    db.prepare(forget + " WHERE key=? AND value=? AND EXISTS(SELECT 1 FROM teacher_settings WHERE key=? "
      + "AND json_extract(value,'$.status')='approved' AND json_extract(value,'$.key')=? AND json_extract(value,'$.curator') IS ?)")
      .bind(key, row.value, "apply:" + userId, teacher.key, teacher.curator ?? null),
    db.prepare("DELETE FROM teacher_settings WHERE changes()>0 AND key=? AND value=?")
      .bind(groupRow(item), row.value),
    editStatement(db, userId, canonical(item.group), item, now.getTime(), true),
    teacherList(db, prefix),
  ]);
  if (!removed.meta.changes) throw new InputError(404, "item");
  onChanged?.(item, canonical(item.group));
  return { ok: true, items: rows(list) };
}

// Called over the authenticated Personal binding. The student's group is
// always read under their Personal lease, never taken from Telegram buttons.
export async function studentAssignments(db, { userId, group }) {
  if (!Number.isSafeInteger(userId) || !isGroupLabel(group)
    || (await teacherApplication(db, userId))?.status === "approved") return [];
  return groupHomework(db, group);
}

export async function teacherHomework(db, userId, input, personal, previewUsername, now = new Date(), origin, onCreated, onChanged) {
  const teacher = await teacherApplication(db, userId);
  if (teacher?.status !== "approved" || !teacher.key || !teacher.label
    || (teacher.userId != null && teacher.userId !== userId)) throw new InputError(403, "teacher");
  const prefix = "thwt:" + userId + ":";
  if (input.op === "list") return { ok: true, items: rows(await teacherList(db, prefix).all()) };
  // Only browsing may use Main's TTL. Personal checks the publication and
  // weekly plan versions before serving its own cached rows on every write.
  const feedback = { denied: new Set() };
  const getLessons = async () => ({ lessons: await options(db, personal, teacher, previewUsername, now, origin, input.op !== "options", feedback), feedback });
  if (input.op === "options") {
    const { lessons } = await getLessons();
    const group = field(input.group, 24), course = field(input.subject, 80);
    const prefix = group && isGroupLabel(group) ? canonical(group) + ":" : null;
    const ambiguous = prefix ? (course ? feedback.denied.has(prefix + subjectId(course))
      : [...feedback.denied].some(key => key.startsWith(prefix))) : !lessons.length && feedback.denied.size > 0;
    return { ok: true, lessons, ...(feedback.partial && { partial: true }), ...(ambiguous && { ambiguous: true }) };
  }
  // Replaying an issued ID is read-only, even after the merge window.
  if (input.op === "add" && input.id !== undefined) {
    const { item } = await findItem(db, prefix, input.id);
    return { ok: true, item, items: rows(await teacherList(db, prefix).all()) };
  }
  if (input.op === "add") return add(db, prefix, userId, teacher, input, getLessons, now, onCreated);
  if (input.op === "remove" || input.op === "edit") return change(db, prefix, input, day(now), getLessons, userId, teacher, now, onChanged);
  throw new InputError(400, "op");
}
