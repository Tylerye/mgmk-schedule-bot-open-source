import { groupDayFields, displayRoom } from "./group-day.js";
import bells from "../../config/bells.json" with { type: "json" };
import { bellEvents } from "../schedule/timeline.js";
import { addDays, dayKey, dateInTimezone, timeInTimezone } from "../dates.js";
import { scheduleViewTimeline } from "../schedule/view-timeline.js";
import { displayGroup, groupKey } from "./catalog.js";
import { planEntryVariants } from "./subjects.js";
import { plannedDay, weekRange } from "./week.js";

// Teacher detail uses publication indexes. Lists and rooms still use snapshots.
const ZONE = "Europe/Minsk";
const MAX_ITEMS = 400;
const LATIN = { A: "А", B: "В", C: "С", E: "Е", H: "Н", K: "К", M: "М", O: "О", P: "Р", T: "Т", X: "Х", Y: "У",
  a: "а", c: "с", e: "е", o: "о", p: "р", x: "х", y: "у", k: "к" };
const short = (value, limit = 180) => typeof value === "string" ? value.slice(0, limit) : "";
const clean = value => String(value ?? "").normalize("NFKC").replace(/\s+/gu, " ").trim();
// Case, ё/е and Latin look-alikes never split one person or one room.
export function fold(value) {
  return clean(value).replace(/[ABCEHKMOPTXYacexopyk]/gu, ch => LATIN[ch]).toLowerCase().replaceAll("ё", "е");
}

// PDF cells give "Иванов А.А.", "Иванов АА", "Иванов А" (narrow column) or a
// bare surname. Keep the surname as printed and the initials as letters.
export function parseTeacher(raw) {
  const text = clean(raw);
  const match = /^(\p{Lu}[\p{L}'’-]*)\s*(.*)$/u.exec(text);
  if (!match) return null;
  const initials = match[2].split(/[\s.]+/u).filter(Boolean).flatMap(word =>
    word.length <= 3 && word === word.toUpperCase() ? Array.from(word) : [word[0]])
    .filter(ch => /\p{L}/u.test(ch)).slice(0, 3).join("").toUpperCase();
  const cyrillic = value => /\p{Script=Cyrillic}/u.test(match[1]) ? value.replace(/[ABCEHKMOPTXYacexopyk]/gu, ch => LATIN[ch]) : value;
  return { surname: cyrillic(match[1]), initials: cyrillic(initials), key: fold(match[1]) + "|" + fold(initials) };
}

export function teacherLabel({ surname, initials }) {
  return initials ? surname + " " + Array.from(initials).map(ch => ch + ".").join("") : surname;
}

// A truncated "Иванов А" joins "Иванов А.Б." only when that is the single
// longer match. Namesakes ("Чуприс А.В." and "Чуприс А.С.") stay separate.
export function teacherIndex(names) {
  const entries = new Map();
  for (const raw of names) {
    const teacher = parseTeacher(raw);
    if (teacher && !entries.has(teacher.key)) entries.set(teacher.key, teacher);
  }
  const bySurname = new Map();
  for (const entry of entries.values()) {
    const surname = entry.key.split("|")[0];
    bySurname.set(surname, [...bySurname.get(surname) ?? [], entry]);
  }
  const alias = new Map(), result = new Map();
  for (const group of bySurname.values()) for (const entry of group) {
    const initials = entry.key.split("|")[1];
    const longer = group.filter(other => other.key.split("|")[1].startsWith(initials));
    const longest = Math.max(...longer.map(other => other.key.length));
    const best = longer.filter(other => other.key.length === longest);
    const target = best.length === 1 ? best[0] : entry;
    alias.set(entry.key, target.key);
    if (!result.has(target.key)) result.set(target.key, { id: target.key, label: teacherLabel(target) });
  }
  return { alias, items: [...result.values()].sort((a, b) => a.label.localeCompare(b.label, "ru")) };
}

function teacherMatches(raw, id) {
  const teacher = parseTeacher(raw);
  if (!teacher) return false;
  const [surname, initials] = id.split("|");
  const [otherSurname, other] = teacher.key.split("|");
  return surname === otherSurname && (other.startsWith(initials) || initials.startsWith(other));
}

// instr() is byte-exact: drop the first letter (Ё/Е, Latin capitals) and cut
// at any е/ё so spelling variants still pass the prefilter.
function surnameNeedle(surname) {
  const part = Array.from(surname).slice(1).join("").split(/[еёЕЁ]/u).sort((a, b) => b.length - a.length)[0] ?? "";
  return part.length >= 3 ? part : "";
}

// The list joins "120А", "120а" and "120A" into one room, so the byte-exact
// instr() prefilter may use only what every spelling shares: the digits.
// Without three digits there is no safe needle and every snapshot is read.
export function roomNeedle(room) {
  const digits = (clean(room).match(/\d+/gu) ?? []).sort((a, b) => b.length - a.length)[0] ?? "";
  return digits.length >= 3 ? digits : "";
}

export function roomLabel(room) {
  return clean(room);
}

// One PDF cell may list several rooms: "208, 312", "30а / 126" or "329 309".
// A trailing dash or dot ("СЗ-") is cell noise, not part of the room.
const roomNumber = /^\d{1,3}[а-яa-z]?$/iu;
export function splitRooms(room) {
  return clean(room).split(/\s*[,/;]\s*/u).flatMap(part => {
    const words = part.split(" ");
    return words.length > 1 && words.every(word => roomNumber.test(word)) ? words : [part];
  }).map(part => part.replace(/[-.]+$/u, "").trim()).filter(Boolean);
}

function lessons(schedule) {
  return scheduleViewTimeline(schedule).filter(event => event.type === "lesson");
}

// Lessons of one teacher or room across groups. A stream lesson (one teacher,
// one room, several groups) becomes one event listing every group.
function searchableLessons(schedule) {
  const timed = lessons(schedule);
  return schedule.untimedLessons ? timed.concat(schedule.untimedLessons) : timed;
}

function detailDay(date, entries, published, rows) {
  const events = [], notes = [], untimedLessons = [];
  for (const event of rows) {
    if (event.start && event.end) events.push(event.room === displayRoom(event.room) ? event : { ...event, room: displayRoom(event.room) });
    else {
      untimedLessons.push({ type: event.type, number: event.number, subject: event.subject, groups: event.groups,
        ...(event.assignmentKey && { assignmentKey: event.assignmentKey }) });
      notes.push(short([event.number + "-й урок · время уточните в колледже", event.subject,
        event.groups.join(", "), event.room, event.teacher].filter(Boolean).join(" · "), 500));
    }
  }
  return { ...dayShell(date, entries, published), events, ...(notes.length && { notes, untimedLessons }) };
}

function matchingEvents(entries, match) {
  const events = new Map();
  for (const { schedule, label } of entries) for (const lesson of searchableLessons(schedule)) for (const variant of lesson.variants ?? []) {
    if (!match(variant)) continue;
    const key = [lesson.number, lesson.start, fold(variant.subject), fold(variant.room), fold(variant.teacher)].join("|");
    const event = events.get(key) ?? { type: "lesson", number: lesson.number, start: lesson.start, end: lesson.end,
      subject: short(variant.subject), room: short(variant.room, 60), teacher: short(variant.teacher), groups: [] };
    if (!event.groups.includes(label)) event.groups.push(label);
    events.set(key, event);
  }
  return [...events.values()].sort((a, b) => (a.start ?? "99").localeCompare(b.start ?? "99") || a.number - b.number
    || a.room.localeCompare(b.room, "ru"));
}

// Bucket by surname, retaining the original initials. The final match still
// handles short initials and namesakes exactly as in the snapshot reader.
export function teacherBuckets(entries) {
  const buckets = Object.create(null);
  for (const event of matchingEvents(entries, () => true)) {
    const name = parseTeacher(event.teacher)?.key.split("|")[0];
    if (name) (buckets[name] ??= []).push(event);
  }
  return buckets;
}

export function dailyTeacherIndex(dataset, rows) {
  const entries = rows.map(({ payload }) => {
    const schedule = JSON.parse(payload);
    return { schedule, label: displayGroup(schedule.displayGroup ?? schedule.group) };
  });
  return JSON.stringify({ dataset, teachers: teacherBuckets(entries) });
}

export function weeklyTeacherIndex(manifest, entries) {
  const days = {};
  // Keep the PDF reader's preliminary-day rule even on a day without a
  // matching lesson. The old prefilter tests the entire weekly group.
  const presence = entries.map(([, plan]) => [JSON.stringify(plan), Object.keys(plan.days)]);
  for (let i = 0; i < 7; i++) {
    const date = addDays(manifest.effectiveFrom, i);
    days[dayKey(date)] = teacherBuckets(entries.flatMap(([, plan]) => {
      const schedule = plannedDay({ ...plan, effectiveFrom: manifest.effectiveFrom }, date, { regular: true });
      return schedule ? [{ schedule, label: displayGroup(plan.label) }] : [];
    }));
  }
  return JSON.stringify({ format: 2, fingerprint: manifest.fingerprint, days, presence });
}

function range(now, week) {
  const span = weekRange(now);
  return week ? span : { ...span, start: span.today, end: span.today };
}

function dates(from, to) {
  const list = [];
  for (let date = from; date <= to && list.length < 7; date = addDays(date, 1)) list.push(date);
  return list;
}

const minskNow = now => new Date(now.getTime() + 3 * 3600000).toISOString().slice(0, 19) + "+03:00";

// The heavy reads below scan every group's snapshot for the span. Their result
// depends only on the published versions and the weekly plans, so an isolate
// keeps it until either changes (checked with one small query per request).
// Concurrent misses of one key share a single read. The cache is bounded by
// the number of keys and by an estimate of the memory it holds: parsed
// schedules measured 2.75 bytes per JSON character (11.11.26 PDF, 42 groups),
// so 4 bytes per character of every schedule kept, planned days included, is
// a safe upper bound. An entry above a quarter of the bound is not kept.
const SOURCE_TTL_MS = 10 * 60000, SOURCE_LIMIT = 120, SOURCE_BYTES = 16 * 1024 * 1024;
const SOURCE_ENTRY_BYTES = SOURCE_BYTES / 4, BYTES_PER_CHAR = 4;
const sourceCache = new Map(), sourceReads = new Map();
let sourceBytes = 0;
class DirectoryBusy extends Error {}

// A shared read counter can close the directory for everyone late in the day.
// Keep a small, atomic allowance for cold reads only, independent of the bot's
// reservations. Never override a request or write stop. One rolling UTC row,
// at most 200 misses for browsing and another 40 for application validation.
export async function reserveDirectoryRead(store, now, application) {
  const day = now.toISOString().slice(0, 10);
  const [requests, read, written] = store.budgetLimits("directory");
  const result = await store.run(
    "INSERT INTO settings(key,value) SELECT 'directory:reserve',json_object('day',?,'used',1) "
    + "FROM budgets WHERE day=? AND rows_read+1000>=? AND rows_read+1000<? "
    + "AND requests+1<? AND rows_written+244<? "
    + "ON CONFLICT(key) DO UPDATE SET value=CASE WHEN json_extract(settings.value,'$.day')<? THEN excluded.value "
    + "ELSE json_set(settings.value,'$.used',json_extract(settings.value,'$.used')+1) END "
    + "WHERE json_extract(settings.value,'$.day')<? OR (json_extract(settings.value,'$.day')=? "
    + "AND json_extract(settings.value,'$.used')<?)",
    day, day, read, store.budgetLimits("source")[1], requests, written, day, day, day, application ? 240 : 200);
  return Boolean(result.meta.changes);
}
export function clearDirectoryCache() { sourceCache.clear(); sourceReads.clear(); sourceBytes = 0; }

function forget(key) {
  const entry = sourceCache.get(key);
  if (!entry) return;
  sourceCache.delete(key);
  sourceBytes -= entry.size;
}

function keep(key, entry, now) {
  forget(key);
  for (const [old, value] of sourceCache) if (now - value.at >= SOURCE_TTL_MS) forget(old);
  sourceCache.set(key, entry);
  sourceBytes += entry.size;
  while (sourceCache.size > SOURCE_LIMIT || sourceBytes > SOURCE_BYTES)
    forget(sourceCache.keys().next().value);
}

function hash(text) {
  let value = 2166136261;
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 16777619);
  return (value >>> 0).toString(36) + ":" + text.length;
}

async function sourceVersion(store, from, to) {
  const row = await store.first("SELECT (SELECT group_concat(date||'='||dataset_id||'@'||generation,',') FROM active_versions WHERE date BETWEEN ? AND ?) published,"
    + "(SELECT value FROM settings WHERE key='weekly:manifest') plans", from, to);
  return versionKey(row);
}

function versionKey(row) {
  return (row?.published ?? "") + "|" + hash(row?.plans ?? "");
}

async function sources(store, from, to, needle, planNeedle, options = {}) {
  const context = options.context ?? {};
  context.version ??= await sourceVersion(store, from, to);
  const key = JSON.stringify([context.version, from, to, needle, planNeedle, Boolean(options.allPlans), options.surname]);
  const at = Date.now(), hit = sourceCache.get(key);
  if (hit && at - hit.at < SOURCE_TTL_MS) {
    sourceCache.delete(key); sourceCache.set(key, hit);
    return hit.value;
  }
  if (hit) forget(key);
  if (!sourceReads.has(key)) {
    // A miss reads many rows: it is charged to the directory's own daily
    // allowance, so a refusal here never stops the bot's buttons.
    const read = (async () => {
      if (context.charge && !await context.charge()) throw new DirectoryBusy("budget");
      const entry = await readSources(store, from, to, needle, planNeedle, options);
      if (entry.size <= SOURCE_ENTRY_BYTES) keep(key, { at: Date.now(), ...entry }, Date.now());
      return entry.value;
    })().finally(() => sourceReads.delete(key));
    sourceReads.set(key, read);
  }
  return sourceReads.get(key);
}

// Published snapshots for the span (all groups or those containing needle)
// plus, only when some day has no PDF yet, the weekly plans. Two SQL at most.
async function readSources(store, from, to, needle, planNeedle, { allPlans = false, surname } = {}) {
  let size = 0;
  const indexed = new Map();
  const loadPlans = () => surname ? store.all("SELECT m.value AS manifest,p.key,p.value,i.value AS teacherPlan FROM settings m "
      + "LEFT JOIN settings i ON i.key='teacher-index:plan' AND json_extract(i.value,'$.format')=2 AND json_extract(i.value,'$.fingerprint')=json_extract(m.value,'$.fingerprint') "
      + "LEFT JOIN settings p ON p.key>CASE WHEN i.key IS NULL THEN 'weekly:' ELSE 'weekly;' END "
      + "AND p.key<'weekly;' AND p.key<>'weekly:manifest' AND instr(p.value,?)>0 WHERE m.key='weekly:manifest'", planNeedle)
      : store.all("SELECT m.value AS manifest,p.key,p.value FROM settings m LEFT JOIN settings p "
      + "ON p.key>'weekly:' AND p.key<'weekly;' AND p.key<>'weekly:manifest' AND instr(p.value,?)>0 "
      + "WHERE m.key='weekly:manifest'", planNeedle);
  const loadPublished = () => surname ? store.all("SELECT a.date,s.payload,json_extract(i.value,?) AS events,i.key AS indexed "
    + "FROM active_versions a LEFT JOIN settings i ON i.key='teacher-index:'||a.date AND json_extract(i.value,'$.dataset')=a.dataset_id "
    + "LEFT JOIN snapshots s ON s.dataset_id=CASE WHEN i.key IS NULL THEN a.dataset_id END AND instr(s.payload,?)>0 "
    + "WHERE a.date BETWEEN ? AND ? ORDER BY a.date", '$.teachers."' + surname + '"', needle, from, to)
    : store.all("SELECT a.date,s.payload FROM active_versions a LEFT JOIN snapshots s "
      + "ON s.dataset_id=a.dataset_id AND instr(s.payload,?)>0 WHERE a.date BETWEEN ? AND ? ORDER BY a.date",
    needle, from, to);
  // Lists always need both sources. A detail view still skips the weekly
  // read when all requested dates have a PDF.
  const [rows, weekly] = await Promise.all([loadPublished(), allPlans ? loadPlans() : null]);
  for (const row of rows) if (row.indexed) {
    indexed.set(row.date, JSON.parse(row.events ?? "[]"));
    size += row.events?.length ?? 0;
  }
  const published = new Set(rows.map(row => row.date));
  const byDate = new Map();
  for (const row of rows) if (row.payload) {
    size += row.payload.length;
    const schedule = JSON.parse(row.payload);
    byDate.set(row.date, [...byDate.get(row.date) ?? [], { schedule, label: displayGroup(schedule.displayGroup ?? schedule.group) }]);
  }
  const missing = dates(from, to).filter(date => !published.has(date));
  const plans = [], planKeys = new Set();
  if (missing.length || allPlans) {
    const rows = weekly ?? await loadPlans();
    const manifest = rows[0] ? JSON.parse(rows[0].manifest) : null;
    if (rows[0]?.teacherPlan) {
      const plan = JSON.parse(rows[0].teacherPlan);
      if (allPlans && surname) for (const day of Object.values(plan.days))
        for (const event of day[surname] ?? []) planKeys.add(parseTeacher(event.teacher)?.key);
      const visible = new Set(plan.presence.flatMap(([raw, days]) => raw.includes(planNeedle) ? days : []));
      for (const date of missing) if (date >= manifest.effectiveFrom && visible.has(dayKey(date))) {
        // A weekly index can predate the announcement and is keyed by weekday.
        // Apply the exception to a copy for this date only.
        const usual = plan.days[dayKey(date)]?.[surname] ?? [];
        const events = !bells.shortDates.includes(date) ? usual : usual.map(event => {
          const slot = bellEvents(bells, date).find(item => item.number === event.number);
          return { ...event, start: slot?.start ?? null, end: slot?.end ?? null };
        });
        indexed.set(date, events);
        size += JSON.stringify(events).length;
        byDate.set(date, [{ plan: true }]);
      }
    }
    const groups = new Set(manifest?.groups ?? []);
    for (const row of rows) if (row.key && groups.has(row.key.slice(7))) {
      size += row.value.length;
      const plan = { ...JSON.parse(row.value), effectiveFrom: manifest.effectiveFrom };
      plans.push(plan);
      for (const date of missing) {
        const schedule = plannedDay(plan, date);
        if (!schedule) continue;
        size += JSON.stringify(schedule).length;
        byDate.set(date, [...byDate.get(date) ?? [], { schedule, label: displayGroup(plan.label ?? row.key.slice(7)), plan: true }]);
      }
    }
  }
  if (allPlans && surname) for (const variant of planVariants(plans)) {
    const key = parseTeacher(variant.teacher)?.key;
    if (key?.startsWith(surname + "|")) planKeys.add(key);
  }
  return { value: { published, byDate, plans, indexed, planKeys }, size: size * BYTES_PER_CHAR + 1024 };
}

// Teacher and room of every lesson in the weekly plans, whatever the day.
function planVariants(plans) {
  return plans.flatMap(plan => Object.values(plan.days ?? {}).flatMap(day => (day?.lessons ?? [])
    .flatMap(([, entry, room]) => planEntryVariants(entry, room).map(({ teacher, room: place }) => ({ teacher, room: place })))));
}

async function language(store, userId) {
  const user = await store.first("SELECT language FROM users WHERE user_id=?", userId);
  return user?.language === "en" ? "en" : "ru";
}

async function groupList(store) {
  const rows = await store.all("SELECT id,json_extract(payload,'$.displayName') AS name FROM catalog");
  return rows.map(row => ({ id: row.id, label: short(displayGroup(row.name ?? row.id), 40) }))
    .sort((a, b) => Number.parseInt(a.id, 10) - Number.parseInt(b.id, 10) || a.id.localeCompare(b.id, "ru")).slice(0, MAX_ITEMS);
}

// The nearest school day with data: today, else the next published date.
async function basisDay(store, today, context) {
  const row = await store.first("SELECT (SELECT date||'='||dataset_id||'@'||generation FROM active_versions "
    + "WHERE date>=? ORDER BY date LIMIT 1) published, (SELECT value FROM settings WHERE key='weekly:manifest') plans", today);
  context.version = versionKey(row);
  return row?.published?.slice(0, 10) ?? today;
}

function freeRooms(entries, time) {
  const rooms = new Map(), uncertain = new Set();
  for (const { schedule } of entries) for (const lesson of schedule.untimedLessons ?? [])
    for (const variant of lesson.variants) for (const room of splitRooms(variant.room)) uncertain.add(fold(room));
  let first = null, last = null;
  for (const { schedule } of entries) for (const lesson of lessons(schedule)) for (const variant of lesson.variants ?? []) {
    for (const room of splitRooms(variant.room)) {
      const key = fold(room), entry = rooms.get(key) ?? { label: room, slots: [] };
      entry.slots.push([lesson.start, lesson.end]);
      rooms.set(key, entry);
    }
    if (!first || lesson.start < first) first = lesson.start;
    if (!last || lesson.end > last) last = lesson.end;
  }
  if ((!first || time >= last) && entries.some(entry => entry.schedule.untimedLessons?.length))
    return { state: "unknown", time, at: null, rooms: [] };
  if (!first) return { state: "no-classes", time, at: null, rooms: [] };
  if (time >= last) return { state: "after", time, at: null, rooms: [] };
  // In a break or before classes, answer for the next lesson that starts.
  const all = [...rooms.values()].flatMap(entry => entry.slots);
  const at = all.some(([start, end]) => start <= time && time < end) ? time
    : all.map(([start]) => start).filter(start => start > time).sort()[0];
  const free = [];
  for (const { label: room, slots } of rooms.values()) {
    if (uncertain.has(fold(room)) || slots.some(([start, end]) => start <= at && at < end)) continue;
    const next = slots.map(([start]) => start).filter(start => start > at).sort()[0] ?? null;
    free.push({ id: room, label: room, until: next });
  }
  free.sort((a, b) => (Number.parseInt(a.id, 10) || 9999) - (Number.parseInt(b.id, 10) || 9999) || a.id.localeCompare(b.id, "ru"));
  return { state: time < first ? "before" : at === time ? "lessons" : "break", time, at, rooms: free.slice(0, MAX_ITEMS) };
}

async function listView(store, kind, now, context) {
  const today = dateInTimezone(now, ZONE);
  if (kind === "group") return { ok: true, status: "ready", kind, items: await groupList(store) };
  const date = await basisDay(store, today, context);
  const { byDate, plans } = await sources(store, date, date, "", "", { allPlans: true, context });
  const entries = byDate.get(date) ?? [];
  const variants = [...entries.flatMap(({ schedule }) => searchableLessons(schedule).flatMap(lesson => lesson.variants ?? [])), ...planVariants(plans)];
  if (kind === "teacher") {
    const names = variants.map(variant => variant.teacher);
    return { ok: true, status: "ready", kind, date, items: teacherIndex(names).items.slice(0, MAX_ITEMS).map(({ id, label }) => ({ id, label })) };
  }
  // One room spelled in another case or with Latin look-alikes is one item.
  const byKey = new Map();
  for (const room of variants.flatMap(variant => splitRooms(variant.room))) if (!byKey.has(fold(room))) byKey.set(fold(room), room);
  const items = [...byKey.values()].sort((a, b) => (Number.parseInt(a, 10) || 9999) - (Number.parseInt(b, 10) || 9999) || a.localeCompare(b, "ru"))
    .slice(0, MAX_ITEMS).map(room => ({ id: room, label: room }));
  const free = date === today ? { date, preliminary: entries.some(entry => entry.plan), ...freeRooms(entries, timeInTimezone(now, ZONE)) } : null;
  return { ok: true, status: "ready", kind, date, items, free };
}

function dayShell(date, entries, published) {
  const preliminary = !published.has(date) && entries.length > 0;
  return { date, source: published.has(date) ? "pdf" : entries.length ? "plan" : "none", preliminary };
}

export async function directoryView(store, userId, query = {}, now = new Date(), { charge, span } = {}) {
  try { return await view(store, userId, query, now, { charge, span }); }
  catch (error) { if (error instanceof DirectoryBusy) return { ok: false, status: "busy" }; throw error; }
}

async function view(store, userId, query, now, context) {
  const kind = query?.kind;
  if (!["group", "teacher", "room"].includes(kind)) return { ok: false, status: "bad-request" };
  const id = typeof query.id === "string" ? clean(query.id).slice(0, 180) : "";
  if (!id) return listView(store, kind, now, context);
  const span = context.span ?? range(now, query.week === true);
  const base = { ok: true, kind, id, now: minskNow(now), today: span.today, week: { from: span.start, to: span.end } };

  if (kind === "group") {
    const group = groupKey(id);
    const [lang, data] = await Promise.all([language(store, userId), store.weekSchedules(group, span.start, span.end)]);
    const published = new Set(data.publishedDates);
    const byDate = new Map(data.schedules.map(schedule => [schedule.date, schedule]));
    const label = displayGroup(data.schedules[0]?.displayGroup ?? data.plan?.label ?? id);
    const days = dates(span.start, span.end).map(date => {
      const schedule = byDate.get(date) ?? (published.has(date) ? null : plannedDay(data.plan, date));
      return { ...dayShell(date, schedule ? [schedule] : [], published), ...groupDayFields(schedule, lang) };
    });
    return { ...base, status: "ready", id: group, label, days };
  }

  if (kind === "teacher") {
    const key = id.includes("|") ? fold(id) : parseTeacher(id)?.key;
    if (!key || !/^[^|]+\|[^|]*$/u.test(key)) return { ...base, status: "not-found", label: id, days: [] };
    const [surname, initials] = key.split("|");
    const needle = surnameNeedle(surname);
    const homework = query.homework === true && Boolean(query.botDay);
    const personal = !homework && (query.personalWeek === true || Boolean(query.botDay));
    const { published, byDate, indexed, planKeys } = await sources(store, span.start, span.end, needle, needle,
      { context, allPlans: homework || personal, surname: /^[\p{L}'’-]+$/u.test(surname) ? surname : undefined });
    const keys = new Set(planKeys), spanDates = dates(span.start, span.end);
    // Collect the whole range before resolving Monday's shorthand. A second
    // expansion can be present only on Friday or only in the semester plan.
    const rows = new Map();
    if (homework || personal) for (const date of spanDates) {
      const all = indexed.get(date) ?? matchingEvents(byDate.get(date) ?? [], () => true);
      rows.set(date, all);
      for (const event of all) {
        const candidate = parseTeacher(event.teacher)?.key;
        if (candidate?.startsWith(surname + "|")) keys.add(candidate);
      }
    }
    const days = spanDates.map(date => {
      const entries = byDate.get(date) ?? [];
      const source = rows.get(date) ?? indexed.get(date);
      const matches = source
        ? source.filter(event => teacherMatches(event.teacher, key))
        : matchingEvents(entries, variant => teacherMatches(variant.teacher, key));
      if (personal) {
        const uncertain = new Set();
        const certain = matches.filter(event => {
          const other = parseTeacher(event.teacher).key;
          if (other === key && initials.length >= 2) return true;
          const shorter = other.length < key.length ? other : key;
          let longest = other.length > key.length ? other : key;
          for (const candidate of keys) if (candidate.startsWith(shorter)) {
            if (candidate.startsWith(longest)) longest = candidate;
            else if (!longest.startsWith(candidate)) { uncertain.add(event.number); return false; }
          }
          return true;
        });
        const day = detailDay(date, entries, published, certain);
        if (uncertain.size) (day.notes ??= []).push((query.english
          ? "Ambiguous initials. Check the original timetable for lessons "
          : "Неоднозначные инициалы. Сверьте с расписанием колледжа уроки № ") + [...uncertain].join(", "));
        return day;
      }
      if (!homework) return detailDay(date, entries, published, matches);
      return detailDay(date, entries, published, matches.map(event =>
        ({ ...event, assignmentKey: parseTeacher(event.teacher)?.key })));
    });
    const seen = days.flatMap(day => day.events.map(event => event.teacher));
    const index = teacherIndex(seen);
    const label = index.items.find(item => item.id === index.alias.get(key))?.label ?? index.items[0]?.label
      ?? teacherLabel({ surname: surname.charAt(0).toUpperCase() + surname.slice(1), initials: initials.toUpperCase() });
    return { ...base, status: "ready", id: key, label, days, ...(homework && { identityKeys: [...keys] }) };
  }

  const room = roomLabel(id);
  const roomKey = fold(room);
  const needle = roomNeedle(room);
  const { published, byDate } = await sources(store, span.start, span.end, needle, needle, { context });
  const days = dates(span.start, span.end).map(date => {
    const entries = byDate.get(date) ?? [];
    return detailDay(date, entries, published, matchingEvents(entries, variant => splitRooms(variant.room).some(part => fold(part) === roomKey)));
  });
  return { ...base, status: "ready", id: room, label: room, days };
}
