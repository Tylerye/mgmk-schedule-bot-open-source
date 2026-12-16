import { displayGroup } from "./catalog.js";
import { addDays } from "../dates.js";
import { scheduleViewTimeline } from "../schedule/view-timeline.js";
import { earliestHomework, homeworkCalendar, homeworkDateIndex, listSubjects, normalizeHomework, projectHomework, readHomework } from "./homework.js";
import { homeworkAttachmentKey, homeworkMediaLimits, mediaCounts } from "./homework-media.js";
import { subjectDisplay, subjectKey } from "./subjects.js";
import { plannedDay, weekRange } from "./week.js";
import { miniAppOpenStatements } from "./miniapp-usage.js";

export function appMedia(item) {
  return Promise.all((item.media ?? []).map(async (file, index) => ({
    index, type: file.t === "p" ? "photo" : "file", ...(file.n && { name: file.n }), key: await homeworkAttachmentKey(file),
    ...(file.t === "p" && file.s && { thumb: true }),
  })));
}

const utf8 = new TextEncoder();
const maxBytes = 64 * 1024;
const types = { lesson: "lesson", lunch: "lunch", break: "break", large_break: "break", assembly: "break",
  information_hour: "break", curator_hour: "break" };
const short = (value, limit = 180) => typeof value === "string" ? value.slice(0, limit) : null;

function dayView(date, calendar, lang) {
  const isPublished = calendar.published.has(date);
  const schedule = isPublished ? calendar.published.get(date) : plannedDay(calendar.plan, date);
  const events = schedule ? scheduleViewTimeline(schedule).flatMap(event => {
    if (!Object.hasOwn(types, event.type)) return [];
    const type = types[event.type];
    if (type !== "lesson") {
      const subject = event.type === "information_hour" ? (lang === "en" ? "Information period" : "Информационный час")
        : event.type === "curator_hour" ? (lang === "en" ? "Tutor period" : "Кураторский час")
        : event.type === "assembly" ? (lang === "en" ? "Morning assembly" : "Организационный момент") : null;
      return [{ type, start: event.start, end: event.end, ...(subject && { subject }) }];
    }
    const variants = (event.variants ?? []).slice(0, 12).map(variant => ({
      subject: short(variant.subject), room: short(variant.room, 60), teacher: short(variant.teacher),
      ...(variant.subgroup != null && { subgroup: short(String(variant.subgroup), 30) }),
    }));
    const [first, ...others] = variants;
    // Marks of one class (ЛР, ЛП…) that the bot card already shows.
    const notes = (event.notes ?? []).map(note => short(note?.text, 120)).filter(Boolean).slice(0, 3);
    return [{ type, number: event.number, start: event.start, end: event.end, ...first, variants: others, ...(notes.length && { notes }) }];
  }) : [];
  const notes = [...(schedule?.statuses ?? []), ...(schedule?.notes ?? [])]
    .map(note => short(note.text, 500)).filter(Boolean).slice(0, 8);
  return { date, source: schedule ? (isPublished ? "pdf" : "plan") : "none",
    preliminary: !isPublished && Boolean(schedule), events, ...(notes.length && { notes }),
    ...(schedule?.degraded && { degraded: schedule.degraded }),
    ...(schedule?.degraded && /^https:\/\//iu.test(schedule.source?.url ?? "") && { pdfUrl: schedule.source.url }) };
}

function boundedJson(result, today, neighborStart) {
  const encode = () => JSON.stringify(result);
  const fits = json => utf8.encode(json).byteLength <= maxBytes;
  let json = encode();
  if (fits(json)) return json;
  result.homeworkTotal = result.homework.length;
  result.truncated = true;
  result.homework = result.homework.filter(item => !item.done);
  json = encode();
  if (fits(json)) return json;

  // Keep the near-term items. Binary search avoids serializing the same large
  // response once for every discarded assignment.
  const items = result.homework;
  result.homework = [];
  json = encode();
  while (!fits(json)) {
    const days = result.week.days;
    const full = day => day.date !== today && (day.events.length || day.notes?.length || day.degraded?.rows.length);
    // The last day goes first (the next week); the week before goes before
    // the far days of the current one.
    const earlier = neighborStart ? days.findLastIndex(day => full(day) && day.date < neighborStart) : -1;
    const later = days.findLastIndex(full);
    const index = later >= 0 && days[later].date > result.week.to ? later : earlier >= 0 ? earlier : later;
    if (index >= 0) {
      const day = days[index];
      days[index] = { ...day, events: [], notes: undefined, ...(day.degraded && { degraded: { reason: day.degraded.reason, rows: [] } }) };
    }
    else {
      const day = days.find(item => item.date === today);
      if (!day) break;
      if (day.events.length) day.events.length = Math.floor(day.events.length / 2);
      else if (day.notes?.length) day.notes = [];
      else if (day.degraded?.rows.length) day.degraded = { reason: day.degraded.reason, rows: [] };
      else if (result.subjects?.length) result.subjects.length = Math.floor(result.subjects.length / 2);
      else break;
    }
    json = encode();
  }
  let low = 0, high = items.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    result.homework = items.slice(0, mid);
    if (fits(encode())) low = mid;
    else high = mid - 1;
  }
  result.homework = items.slice(0, low);
  return encode();
}

export async function miniAppView(store, id, now, v1 = false, countOpen = false, reminders = false, onboarding = false) {
  const user = v1 ? await store.user(id) : await store.first("SELECT group_id,language,blocked FROM users WHERE user_id=?", id);
  const lang = user?.language === "en" ? "en" : "ru";
  if (!user || user.blocked || !user.group_id) {
    const groups = onboarding && !user?.blocked ? (await store.groups()).filter(g => g.id)
      .map(g => ({ id: g.id, label: displayGroup(g.displayName || g.label || g.id) })) : null;
    return JSON.stringify({ ok: true, status: !user ? "no-user" : user.blocked ? "blocked" : "no-group", lang,
      ...(v1 && !user?.blocked && { subscription: { sound: user ? Boolean(user.sound) : true, paused: Boolean(user?.paused) } }),
      ...(groups && { onboardGroups: groups }) });
  }

  const range = weekRange(now), { today } = range;
  const state = await readHomework(store, id);
  const groupState = { ...state, items: state.items.filter(item => item.group === user.group_id) };
  // After Saturday classes the default week is the next one, but the days that
  // already passed this week stay reachable by swiping back.
  const thisMonday = addDays(today, -((new Date(today + "T12:00:00Z").getUTCDay() + 6) % 7));
  let from = thisMonday < range.start ? thisMonday : range.start;
  // The Mini App also swipes to the week before and the week after, as soon as
  // a day of that week is published (the college often sends Monday on Friday).
  const lastMonday = addDays(from, -7), nextMonday = addDays(range.start, 7);
  if (v1) from = lastMonday;
  const nextSearchEnd = addDays(today, 7);
  let through = range.end > nextSearchEnd ? range.end : nextSearchEnd;
  const anchor = earliestHomework(groupState.items, user.group_id, now);
  if (anchor && anchor < from) from = anchor;
  if (v1 || anchor) through = addDays(today, 28);
  const data = await store.weekSchedules(user.group_id, from, through, countOpen ? miniAppOpenStatements(id, today) : []);
  const calendar = homeworkCalendar(data, today, through);
  const datesFor = v1 && homeworkDateIndex(calendar, now);
  const days = Array.from({ length: 6 }, (_, index) => dayView(addDays(range.start, index), calendar, lang));
  if (thisMonday < range.start) days.push(...Array.from({ length: 6 }, (_, index) => dayView(addDays(thisMonday, index), calendar, lang)));
  if (v1) for (const monday of [lastMonday, nextMonday]) {
    const week = Array.from({ length: 6 }, (_, index) => addDays(monday, index));
    if (week.some(date => calendar.published.has(date))) days.push(...week.map(date => dayView(date, calendar, lang)));
  }
  if (!days.some(day => day.date === today)) days.push(dayView(today, calendar, lang));
  if (!days.some(day => day.date >= today && day.events.some(event => event.type === "lesson"))) {
    for (let date = addDays(range.end > today ? range.end : today, 1); date <= through && date <= nextSearchEnd; date = addDays(date, 1)) {
      const day = dayView(date, calendar, lang);
      if (day.events.some(event => event.type === "lesson")) { days.push(day); break; }
    }
  }
  days.sort((a, b) => a.date.localeCompare(b.date));
  for (let index = days.length - 1; index > 0; index--) if (days[index].date === days[index - 1].date) days.splice(index, 1);
  const normalized = normalizeHomework(groupState, user, calendar, now);
  const projected = projectHomework(normalized, user, calendar).items;
  const homework = (await Promise.all(projected.map(async item => ({
    subject: short(subjectDisplay(item.subject).label), date: item.date ?? null, preliminary: Boolean(item.preliminary),
    ...(item.uncertainDate && { uncertainDate: true }),
    id: item.id, text: short(item.text, 2000) ?? "", done: Boolean(item.done),
    ...(v1 && { dates: datesFor(subjectKey(item.subject)) }),
    media: v1 ? await appMedia(item) : mediaCounts(item.media),
  })))).sort((a, b) => Number(a.done) - Number(b.done) || (a.date ?? "9999").localeCompare(b.date ?? "9999"));
  const minsk = new Date(now.getTime() + 3 * 3600000).toISOString().slice(0, 19) + "+03:00";
  return boundedJson({ ok: true, status: "ready", lang, now: minsk,
    ...(v1 && { settings: { ...(reminders && { remind: state.remind !== false }), sound: Boolean(user.sound), changes: Boolean(user.changes), paused: Boolean(user.paused),
      autoPin: Boolean(user.auto_pin), afterLesson: state.afterLesson ?? "keep", language: lang },
    subjects: listSubjects(calendar).map(({ key, label }) => ({ key, label, dates: datesFor(key) })), mediaLimits: homeworkMediaLimits }),
    group: { id: user.group_id, label: displayGroup(data.schedules[0]?.displayGroup ?? data.plan?.label ?? user.group_id) },
    week: { from: range.start, to: range.end, days }, homework }, today, v1 ? thisMonday : null);
}
