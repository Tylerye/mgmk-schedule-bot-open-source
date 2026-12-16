import bells from "../../config/bells.json" with { type: "json" };
import { addDays, dateInTimezone, dayKey, timeInTimezone } from "../dates.js";
import { assignmentText } from "./teacher-notices.js";
import { escapeHtml } from "../schedule/format.js";
import { scheduleViewTimeline } from "../schedule/view-timeline.js";
import { plannedDay } from "./week.js";
import { serviceSubject, subjectChoice, subjectDisplay, subjectKey, subjectName } from "./subjects.js";
import { lessonHeading, themeIcon } from "../chat-theme.js";
import { button, personalDateLabel, screenText, t } from "./view.js";
import { homeworkTextLimit } from "./update.js";
import { canAttach } from "./miniapp-actions.js";
import { homeworkAttachmentKey, homeworkMediaLimits, mediaCounts, mediaLabel, mediaRequests } from "./homework-media.js";

const zone = "Europe/Minsk";
const limit = 100;
const pageSize = 6;
const nextAfterLesson = { keep: "done", done: "delete", delete: "keep" };
const expiresAfterLesson = mode => mode === "done" || mode === "delete";
const homeworkKey = id => "homework:" + id;
const short = (value, max) => Array.from(value).slice(0, max).join("");
const allLessons = schedule => schedule?.untimedLessons
  ? (schedule.lessons ?? []).concat(schedule.untimedLessons) : schedule?.lessons ?? [];
const subjectsOf = schedule => allLessons(schedule).flatMap(lesson => lesson.variants.map(variant => subjectName(variant.subject)).filter(Boolean));

export async function homeworkTimetable(store, group, now, from) {
  const today = dateInTimezone(now, zone), rangeEnd = addDays(today, 28);
  const { schedules, plan, publishedDates } = await store.weekSchedules(group, from && from < today ? from : today, rangeEnd);
  return homeworkCalendar({ schedules, plan, publishedDates }, today, rangeEnd);
}

export function homeworkCalendar({ schedules, plan, publishedDates }, today, rangeEnd) {
  const published = new Map(schedules.map(schedule => [schedule.date, schedule]));
  for (const date of publishedDates) if (!published.has(date)) published.set(date, null);
  // Only a unique practice in this group's active plan can identify a generic PDF row.
  const practices = new Map();
  if (plan?.days && plan.effectiveFrom <= today) for (const day of Object.values(plan.days)) {
    for (const [, entry] of day.lessons ?? []) {
      const name = entry.split("/")[0].trim();
      if (/^(?:УП|учебная практика)(?:\s|$)/iu.test(name)) practices.set(subjectKey(name), name);
    }
  }
  const practice = practices.size === 1 ? practices.values().next().value : null;
  if (practice) for (const [date, schedule] of published) {
    if (date < plan.effectiveFrom || !subjectsOf(schedule).some(name => subjectKey(name) === genericPractice)) continue;
    const project = lesson => !lesson.variants ? lesson : { ...lesson, variants: lesson.variants.map(v =>
      ({ ...v, subject: practiceName(v.subject, practice) })) };
    published.set(date, { ...schedule, lessons: schedule.lessons.map(project),
      ...(schedule.untimedLessons && { untimedLessons: schedule.untimedLessons.map(project) }), timeline: schedule.timeline?.map(project) });
  }
  return { today, rangeEnd, plan, published, practice };
}

// The same weekly plan is projected over four weeks. Keep derived data local
// to this calendar, never across users or subsequent publications.
function daySchedule(calendar, date) {
  if (calendar.published.has(date)) return calendar.published.get(date);
  const planned = calendar.planned ??= new Map();
  if (!planned.has(date)) planned.set(date, plannedDay(calendar.plan, date));
  return planned.get(date);
}
const unknownDay = day => day?.degraded && !day.lessons?.length;
const genericPractice = subjectKey("Учебная практика");
const practiceName = (name, practice) => practice && subjectKey(name) === genericPractice ? practice : name;
// A class that has already started is not offered as a due date: homework is
// written during the class and is meant for the next one. Forecasts saved
// before 09.12.2026 have no `started` mark and keep counting until the end.
const lessonStillAhead = (lesson, time, started) => started || !lesson.end ? lesson.start > time : lesson.end > time;
const earliestDate = item => item.relative?.from ?? item.date;
function lessonKeys(calendar, date, after, started = false) {
  const days = calendar.lessonKeys ??= new Map();
  // For a full, unpublished day only the subjects matter. Reuse that
  // weekday's set inside this calendar, never for a PDF or a timed cutoff.
  const weekly = !after && date >= calendar.plan?.effectiveFrom && !calendar.published.has(date)
    && !bells.shortDates.includes(date);
  const slot = after ? date + ":" + after + ":" + started : weekly ? dayKey(date) : date;
  if (!days.has(slot)) {
    const schedule = daySchedule(calendar, date);
    // A lesson with no bell counts on a full date, but cannot be
    // promised as a future occurrence after a time-of-day cutoff.
    const names = subjectsOf(after ? { lessons: schedule?.timeline?.filter(lesson =>
      lesson.type === "lesson" && lessonStillAhead(lesson, after, started)) } : schedule);
    const keys = calendar.subjectKeys ??= new Map();
    days.set(slot, new Set(names.map(name => {
      if (!keys.has(name)) keys.set(name, subjectKey(name));
      return keys.get(name);
    })));
  }
  return days.get(slot);
}

export function earliestHomework(items, group, now) {
  const earliest = addDays(dateInTimezone(now, zone), -28);
  return items.reduce((from, item) => {
    const date = earliestDate(item);
    return !item.done && item.group === group && date >= earliest && (from === undefined || date < from) ? date : from;
  }, undefined);
}

// Many tasks walk the same 28-day range. Keep successors request-local.
function followingDay(calendar, date) {
  const next = calendar.nextDates ??= new Map();
  if (!next.has(date)) next.set(date, addDays(date, 1));
  return next.get(date);
}

// A forecast stores the chosen occurrence, counted from when the user saved
// it. Older dated entries keep their original date as an anchor.
function resolveHomework(item, timetable) {
  if (item.done) return item;
  if (timetable.practice && subjectKey(item.subject) === genericPractice)
    item = { ...item, subject: timetable.practice };
  const { today, rangeEnd, published } = timetable;
  if (unknownDay(published.get(item.date))) return { ...item, uncertainDate: true };
  const anchor = earliestDate(item);
  if (anchor < addDays(today, -28) || anchor > rangeEnd) return item;
  const key = subjectKey(item.subject);
  if (!item.relative && (!published.has(item.date) || lessonKeys(timetable, item.date).has(key)))
    return { ...item, preliminary: !published.has(item.date) && item.preliminary };
  const lastDate = addDays(anchor, 28);
  let remaining = item.relative?.number ?? 1;
  for (let date = item.relative ? anchor : addDays(anchor, 1); date <= lastDate && date <= rangeEnd; date = followingDay(timetable, date)) {
    if (date < today && !published.has(date)) continue;
    const after = date === anchor ? item.relative?.after : null;
    if (lessonKeys(timetable, date, after, item.relative?.started === true).has(key) && --remaining === 0)
      return { ...item, date, preliminary: !published.has(date) };
  }
  return { ...item, date: null };
}

export function projectHomework(state, user, timetable) {
  return { ...state, items: state.items.map(item => item.group === user.group_id ? resolveHomework(item, timetable) : item) };
}

export function lessonOver(item, schedule, now) {
  if (item.done || item.keepOpen || item.preliminary || !item.date || !schedule
    || schedule.preliminary || schedule.date !== item.date) return false;
  const key = subjectKey(item.subject);
  const lessons = scheduleViewTimeline(schedule).filter(event => event.type === "lesson");
  const matches = lesson => lesson.variants.some(variant => subjectKey(variant.subject) === key);
  if (schedule.untimedLessons?.some(matches)) return false;
  let index = lessons.findIndex(matches);
  if (index < 0) return false;
  while (lessons[index + 1]?.number === lessons[index].number + 1 && matches(lessons[index + 1])) index++;
  const { end } = lessons[index];
  const today = dateInTimezone(now, zone);
  return Boolean(end) && (item.date < today || (item.date === today && end <= timeInTimezone(now, zone)));
}

export function normalizeHomework(state, user, timetable, now) {
  const today = dateInTimezone(now, zone);
  const cutoff = addDays(today, -14);
  const items = [];
  for (let item of state.items) {
    if (timetable && item.date && item.group === user.group_id && !item.done && !item.keepOpen
      && expiresAfterLesson(state.afterLesson)) {
      const target = resolveHomework(item, timetable);
      if (lessonOver(target, timetable.published.get(target.date), now)) {
        if (state.afterLesson === "delete") continue;
        item = { ...item, date: target.date, preliminary: false, relative: undefined, done: true, doneAt: target.date };
      }
    }
    if (item.done) {
      const doneAt = item.doneAt ?? item.date ?? today;
      if (doneAt <= cutoff) continue;
      if (!item.doneAt && !item.date) item = { ...item, doneAt };
    }
    items.push(item);
  }
  return { ...state, items };
}

export function listSubjects({ today, plan, published, practice }) {
  const names = new Map(), seen = new Set();
  const add = name => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    if (serviceSubject(name)) return;
    const choice = subjectChoice(practiceName(name, practice));
    if (practice && choice.key === subjectKey(practice)) {
      const original = subjectChoice("Учебная практика");
      for (const alias of [original.key, ...original.legacy]) choice.legacy.add(alias);
    }
    const previous = names.get(choice.key);
    if (!previous) names.set(choice.key, choice);
    else for (const key of choice.legacy) previous.legacy.add(key);
  };
  for (let i = 0; i < 7; i++) {
    const date = addDays(today, i);
    if (date >= plan?.effectiveFrom)
      for (const [, entry] of plan.days[dayKey(date)]?.lessons ?? []) add(subjectName(entry.split("/")[0]));
  }
  for (const schedule of published.values()) for (const name of subjectsOf(schedule)) add(name);
  return [...names.values()].sort((a, b) => a.label.localeCompare(b.label, "ru"));
}

export const homeworkDateChoices = 4;
// Bootstrap needs every subject. Visit each day once, counting a double
// lesson or several subgroups only once. The chat can stop at four matches.
export function homeworkDateIndex(calendar, now, only) {
  const { today, rangeEnd, practice } = calendar;
  const time = timeInTimezone(now, zone), dates = new Map();
  const actual = key => practice && key === genericPractice ? subjectKey(practice) : key;
  const wanted = actual(only);
  for (let date = today; date <= rangeEnd; date = followingDay(calendar, date)) {
    for (const key of lessonKeys(calendar, date, date === today ? time : null, true)) {
      if (wanted && key !== wanted) continue;
      if (!dates.has(key)) dates.set(key, []);
      const matches = dates.get(key);
      if (matches.length < homeworkDateChoices) matches.push({ date, preliminary: !calendar.published.has(date) || Boolean(calendar.published.get(date)?.preliminary) });
    }
    if (wanted && dates.get(wanted)?.length === homeworkDateChoices) break;
  }
  return key => dates.get(actual(key)) ?? [];
}
export function homeworkDates(calendar, key, now) {
  return homeworkDateIndex(calendar, now, key)(key);
}

export const readHomework = (store, id) => store.setting(homeworkKey(id), { items: [], draft: null });

export function homeworkMediaCaption(item, user) {
  const subject = subjectDisplay(item.subject).label;
  return item.date ? subject + " · " + personalDateLabel(item, user, { compact: true }) : subject;
}
export function homeworkMediaRequests(item, user) {
  return mediaRequests(item.media, homeworkMediaCaption(item, user)).map(([method, body]) => {
    if (method !== "sendMediaGroup") body.reply_markup = { inline_keyboard: [[{
      text: user.language === "en" ? "Hide" : "Скрыть", callback_data: "hide:homework",
    }]] };
    return [method, body];
  });
}
export async function readCardHomework(store, user, now, through) {
  if (!user.has_homework) return null;
  const state = await readHomework(store, user.user_id);
  // Same-day items are already checked against the card's published schedule.
  const earliest = earliestHomework(state.items, user.group_id, now);
  if (!earliest || earliest > through || (earliest === through && !state.items.some(item => !item.done
    && item.group === user.group_id && (item.relative?.from === through || /^(?:УП |учеб)/iu.test(item.subject))))) return state;
  const calendar = await homeworkTimetable(store, user.group_id, now, earliest);
  return { ...projectHomework(state, user, calendar), practice: calendar.practice };
}

export async function affectedHomeworkCards(store, user, now, sourceDate, oldSchedule, cards) {
  if (!user.has_homework || !cards.length) return [];
  const state = await readHomework(store, user.user_id);
  const earliest = earliestHomework(state.items, user.group_id, now);
  if (!earliest || earliest > sourceDate) return [];
  const calendar = await homeworkTimetable(store, user.group_id, now, earliest);
  const available = new Set(cards.filter(card => card.parts[0]?.id && card.date >= calendar.today).map(card => card.date));
  if (!available.size) return [];
  const previous = { ...calendar, published: new Map(calendar.published) };
  if (oldSchedule) previous.published.set(sourceDate, oldSchedule);
  else previous.published.delete(sourceDate);
  const dates = new Set();
  for (const item of state.items) {
    if (item.done || item.group !== user.group_id || earliestDate(item) > sourceDate) continue;
    const before = resolveHomework(item, previous).date, after = resolveHomework(item, calendar).date;
    if (before === after) continue;
    if (available.has(before)) dates.add(before);
    if (available.has(after)) dates.add(after);
  }
  return [...dates];
}
export const discardHomeworkDraft = id => ["UPDATE settings SET value=json_set(value,'$.draft',NULL) "
  + "WHERE key=? AND json_type(value,'$.draft')='object'", homeworkKey(id)];

export function orderedHomework(items, schedule, group, date, includeUnnumbered = false, practice = null) {
  const due = items.filter(item => !item.done && item.group === group && item.date === date);
  if (!due.length) return [];
  if (unknownDay(schedule)) return due.map(item => ({ item: { ...item, uncertainDate: true } }));
  const lessonNumbers = new Map();
  for (const lesson of allLessons(schedule)) for (const { subject } of lesson.variants) {
    const key = subjectKey(practiceName(subject, practice));
    lessonNumbers.set(key, Math.min(lesson.number, lessonNumbers.get(key) ?? Infinity));
  }
  return due.map(item => ({ item, number: lessonNumbers.get(subjectKey(item.subject)) }))
    .filter(task => includeUnnumbered || task.item.uncertainDate || task.number !== undefined)
    .sort((a, b) => (a.number ?? 99) - (b.number ?? 99) || a.item.id - b.item.id);
}

function attachmentLine(media, en, icon) {
  const label = mediaLabel(mediaCounts(media), en);
  return label && icon + " (" + label + ")";
}

export function homeworkBlock({ item, number }, en, preview = false, attachmentIcon = themeIcon("attachment", false)) {
  const text = preview ? (item.text ?? "").replace(/[^\S\r\n]+/gu, " ") : item.text;
  const excerpt = preview && text.length > 160 ? short(text, 160) + "…" : text;
  const subject = escapeHtml(subjectDisplay(item.subject).label);
  const title = number ? lessonHeading({ number }, en, subject + ":") : "<b>" + subject + ":</b>";
  return [title, item.uncertainDate && (en ? "Check the date in the PDF" : "Сверь дату с PDF"), excerpt && escapeHtml(excerpt), attachmentLine(item.media, en, attachmentIcon)].filter(Boolean).join("\n");
}

function homeworkHeading(en, branded) {
  return screenText("homework", "<b>" + (en ? "Homework" : "ДЗ") + "</b>", branded);
}

export async function homeworkScreen(store, user, update, now, branded, statements, savedState, refreshDates, teacherItems) {
  const en = user.language === "en", tr = (ru, english) => en ? english : ru;
  const attachment = themeIcon("attachment", branded);
  const itemButton = (label, action, options = {}) => button(label, action, { branded, ...options });
  const back = itemButton(t(user).back, "hw", { icon: "back" });
  const main = itemButton(t(user).main, "menu");
  const header = screenText("homework", "<b>" + tr("Мое ДЗ", "My homework") + "</b>", branded);
  const screen = (text, rows = [], withMenu = false, previous = back) => ({
    text: header + "\n\n" + text, keyboard: { inline_keyboard: [...rows, withMenu ? [back, main] : [previous]] },
  });
  const [_, requested = "list", arg, value, attachmentKey] = update.action.split(":");
  const toItem = id => itemButton(t(user).back, "hw:show:" + id, { icon: "back" });
  const app = update.source === "miniapp";
  const toggleAfterLesson = requested === "after" && (arg === "settings" || app);
  let state = savedState ?? await readHomework(store, user.user_id);
  let calendar;
  const mayExpire = item => !item.done && !item.keepOpen && item.date && item.group === user.group_id;
  const timetable = () => calendar ??= homeworkTimetable(store, user.group_id, now,
    state.items.reduce((from, item) => expiresAfterLesson(state.afterLesson) && mayExpire(item)
      && !item.preliminary && (from === undefined || item.date < from) ? item.date : from,
    earliestHomework(state.items, user.group_id, now)));
  const normalize = async data => normalizeHomework(data, user,
    expiresAfterLesson(data.afterLesson) && data.items.some(mayExpire) ? await timetable() : null, now);
  if (toggleAfterLesson) {
    const mode = Object.hasOwn(nextAfterLesson, state.afterLesson) ? state.afterLesson : "keep";
    state = { ...state, afterLesson: app && arg !== "settings" ? arg : nextAfterLesson[mode] };
  }
  state = await normalize(state);
  const aliases = { remove: "delete", removemedia: "clearmedia", date: "move" };
  const action = requested === "after" ? "list" : (app && aliases[requested]) || requested;
  const { items } = state;
  const draft = state.draft?.until > now.getTime() && state.draft?.group === user.group_id ? state.draft : null;
  const entry = items.find(item => String(item.id) === String(update.id ?? arg));
  if (app && !toggleAfterLesson && action !== "add" && (!entry || entry.group !== user.group_id))
    return action === "dropmedia" && (attachmentKey || update.drop) ? { conflict: true } : { invalid: true };
  const persist = async nextDraft => {
    const normalized = await normalize({ ...state, draft: nextDraft });
    statements.push(["INSERT INTO settings(key,value) VALUES(?,?) "
      + "ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value IS NOT excluded.value",
    homeworkKey(user.user_id), JSON.stringify(normalized)]);
  };
  if (toggleAfterLesson) {
    await persist(state.draft);
    return { afterLesson: state.afterLesson };
  }
  const resolve = async item => item.group === user.group_id && !item.done ? resolveHomework(item, await timetable()) : item;
  const refresh = date => { if (date && date >= dateInTimezone(now, zone)) refreshDates?.add(date); };
  const expired = () => app ? { invalid: true } : screen(tr("Этот шаг устарел\nОткрой «Мое ДЗ» и попробуй еще раз", "Open My homework and try again"));
  const dateLabel = date => date ? personalDateLabel({ date }, user) : tr("Дата пока неизвестна", "Date pending");
  const targetLabel = item => dateLabel(item.date) + (item.uncertainDate ? tr(" · сверь с PDF", " · check PDF") : item.date && item.preliminary ? tr(" (по плану)", " (planned)") : "");
  const compactDate = date => date.slice(8) + "." + date.slice(5, 7);
  const weekdays = en ? ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] : ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
  const dueFields = (selected, matches) => ({
    date: selected.date, preliminary: selected.preliminary,
    relative: selected.preliminary ? { from: dateInTimezone(now, zone), after: timeInTimezone(now, zone), number: matches.indexOf(selected) + 1, started: true } : undefined,
  });
  const buttons = (count, page, prefix) => {
    const last = Math.max(0, Math.ceil(count / pageSize) - 1);
    return [page > 0 && itemButton(t(user).back, prefix + (page - 1), { icon: "back" }),
      page < last && itemButton(tr("Дальше", "Next"), prefix + (page + 1), { icon: "next" })].filter(Boolean);
  };
  const dateRows = (dates, callback) => dates.map(day => [
    itemButton(weekdays[new Date(day.date + "T12:00:00Z").getUTCDay()] + ", " + compactDate(day.date)
      + (day.preliminary ? tr(" · по плану", " · planned") : ""), callback(day.date), { icon: "today" }),
  ]);
  const askText = (subject, editing, date, attachmentsOnly = false) => {
    const first = tr(editing ? "Замени текст ДЗ" : "Запиши ДЗ", editing ? "Replace homework text" : "Write homework")
      + " · " + subjectDisplay(subject).label + (date ? " · " + dateLabel(date) : "");
    const hint = (!editing || attachmentsOnly)
      ? tr(attachmentsOnly ? "Отправь фото и файлы\nВсего до 15 фото и 5 файлов на задание"
        : "Напиши задание или отправь фото и файлы\nДо 15 фото и 5 файлов, можно с подписью",
      attachmentsOnly ? "Send photos or files\nUp to 15 photos and 5 files per assignment"
        : "Write the assignment or send photos and files\nUp to 15 photos and 5 files, optionally with a caption")
      : tr("Напиши здесь в чате задание или отправь ссылку", "Type in this chat or send a link");
    return { first, view: { text: "<b>" + escapeHtml(first) + "</b>\n\n" + hint
      + "\n" + tr("До 1000 символов", "Up to 1,000 characters"),
      keyboard: { inline_keyboard: [[itemButton(tr("Отмена", "Cancel"), "hw:cancel:" + update.update_id, { plain: true })],
        [main]] }, editId: editing && !attachmentsOnly ? update.messageId ?? null : null } };
  };
  const detail = async (item, notice = "", current = null) => {
    if (app) return { silent: true };
    const target = current ?? await resolve(item);
    const due = tr("Срок — ", "Due — ") + targetLabel(target);
    return screen([notice, "<b>" + escapeHtml(subjectDisplay(item.subject).label) + ":</b>", item.text && escapeHtml(item.text),
      attachmentLine(item.media, en, attachment), due, item.done && tr("Выполнено", "Done")].filter(Boolean).join("\n\n"), [
      ...(item.media?.length ? [[itemButton(tr("Показать вложения", "Show attachments"), "hw:showmedia:" + item.id,
        { icon: "homework" })]] : []),
      [itemButton(tr(item.done ? "Вернуть в список" : "Выполнено", item.done ? "Reopen" : "Mark done"),
        "hw:" + (item.done ? "reopen:" : "done:") + item.id, { icon: "completed" })],
      [itemButton(tr("Изменить", "Edit"), "hw:change:" + item.id, { icon: "table" }),
        ...(item.group === user.group_id && !item.done ? [itemButton(tr("Перенести", "Move"), "hw:move:" + item.id, { icon: "today" })] : [])],
      [itemButton(tr("Удалить", "Delete"), "hw:remove:" + item.id, { style: "danger", icon: "homework" })],
    ], true);
  };

  if (app && action === "add") {
    const calendar = await timetable();
    const subject = listSubjects(calendar).find(item => item.key === update.subject || item.legacy.has(update.subject) || item.label === update.subject);
    if (!subject || items.length >= limit) return { invalid: true };
    const dates = homeworkDates(calendar, subject.key, now);
    const selected = dates.find(day => day.date === update.date);
    if (update.date && !selected) return { invalid: true };
    items.push({ id: -update.update_id, group: user.group_id, key: subject.key, subject: subject.label,
      ...(selected ? dueFields(selected, dates) : { date: null, preliminary: false }), text: update.text, done: false });
    refresh(update.date);
    await persist(state.draft);
    return { silent: true };
  }
  if (app && (action === "set" || action === "media")) {
    if (action === "media") {
      if (!canAttach(state, entry, update.media.t)) return { invalid: true };
      entry.media = [...(entry.media ?? []), update.media];
    } else entry.text = update.text;
    if (!entry.done) refresh((await resolve(entry)).date);
    await persist(state.draft);
    return { silent: true };
  }
  if (action === "day") {
    const source = user.group_id && items.some(item => !item.done && item.group === user.group_id && earliestDate(item) <= arg) ? await timetable() : null;
    const schedule = source && (source.published.has(arg) ? source.published.get(arg) : await store.schedule(user.group_id, arg));
    const tasks = orderedHomework(source ? projectHomework(state, user, source).items : items, schedule, user.group_id, arg);
    const pages = [[]];
    let length = 0;
    for (const task of tasks) {
      const size = (task.item.text?.length ?? 0) + subjectDisplay(task.item.subject).label.length + 90;
      if (length + size > 3500) { pages.push([]); length = 0; }
      pages.at(-1).push(homeworkBlock(task, en, false, attachment));
      length += size;
    }
    const page = Math.min(Number(value ?? 0), pages.length - 1);
    const rows = pages.length > 1 ? [[
      page > 0 && itemButton("‹", "hw:day:" + arg + ":" + (page - 1), { plain: true }),
      page + 1 < pages.length && itemButton("›", "hw:day:" + arg + ":" + (page + 1), { plain: true }),
    ].filter(Boolean)] : [];
    rows.push([itemButton(tr("Все ДЗ", "All homework"), "hw", { icon: "homework" }),
      itemButton(tr("К расписанию", "Back to timetable"), "preview:" + arg + ":compact", { icon: "back" })],
    [main]);
    const title = homeworkHeading(en, branded) + " · " + dateLabel(arg) + (pages.length > 1 ? " · " + (page + 1) + "/" + pages.length : "");
    return { text: title + "\n\n" + (pages[page].join("\n\n") || tr("На этот день ДЗ нет", "No homework on this date")),
      keyboard: { inline_keyboard: rows } };
  }
  if (action === "teachers" || action === "list") {
    let assignments = [];
    if (!app && teacherItems) {
      try { assignments = await teacherItems(); }
      catch { if (action === "teachers") return screen(tr("Попробуй открыть еще раз", "Try again")); }
    }
    const label = tr("От преподавателей", "From teachers");
    if (action === "teachers") {
      if (!assignments.length) return screen(tr("Заданий от преподавателей пока нет", "No teacher assignments yet"));
      const pages = [[]];
      for (const task of assignments) {
        const block = assignmentText(task, en, branded);
        // Telegram counts characters after entity parsing.
        if (pages.at(-1).join("\n\n").replace(/&(?:amp|lt|gt);/gu, "_").length
          + block.replace(/&(?:amp|lt|gt);/gu, "_").length > 3800) pages.push([]);
        pages.at(-1).push(block);
      }
      const page = Math.min(Number(arg) || 0, pages.length - 1);
      const nav = [page && itemButton(t(user).back, "hw:teachers:" + (page - 1), { icon: "back" }),
        page + 1 < pages.length && itemButton(tr("Дальше", "Next"), "hw:teachers:" + (page + 1), { icon: "next" })].filter(Boolean);
      return screen("<b>" + label + "</b>\n\n" + pages[page].join("\n\n"), nav.length ? [nav] : []);
    }
    const projected = items.some(item => !item.done && item.group === user.group_id) ? projectHomework(state, user, await timetable()).items : items;
    const all = [...projected].sort((a, b) => Number(a.done) - Number(b.done) || (a.date ?? "9999").localeCompare(b.date ?? "9999"));
    const page = Math.min(/^\d+$/u.test(arg ?? "") ? Number(arg) : 0, Math.max(0, Math.ceil(all.length / pageSize) - 1));
    const shown = all.slice(page * pageSize, (page + 1) * pageSize);
    const number = index => page * pageSize + index + 1;
    const rows = shown.map((item, i) => [itemButton(number(i) + ". " + subjectDisplay(item.subject).short
      + (item.uncertainDate ? tr(" · сверь с PDF", " · check PDF") : "") + (item.done ? " ✓" : "") + (item.date ? " · " + compactDate(item.date) : ""),
      "hw:show:" + item.id, item.media?.length ? { icon: "attachment" } : { plain: true })]);
    if (assignments.length) rows.unshift([itemButton(label, "hw:teachers:0", { icon: "homework" })]);
    if (all.length > pageSize) rows.push(buttons(all.length, page, "hw:list:"));
    if (user.group_id) rows.push([itemButton(tr("Записать ДЗ", "Add homework"), "hw:pick:0", { icon: "table" })]);
    rows.push([main]);
    const hint = shown.length || assignments.length ? tr("Выбери задание", "Choose an assignment")
      : tr("Здесь пока пусто", "No assignments yet");
    return { text: header + (hint ? "\n\n" + hint : ""),
    keyboard: { inline_keyboard: rows } };
  }
  if (action === "cancel") {
    if (!state.draft || String(state.draft.promptUpdate) !== arg) return expired();
    await persist(null);
    const edited = items.find(item => item.id === state.draft.edit);
    if (edited) return detail(edited, "", edited.done || edited.date !== state.draft.date ? edited : state.draft.target ?? edited);
    return screen(tr("Черновик отменен", "Draft discarded"));
  }
  if (action === "pick" || action === "subject") {
    if (!user.group_id) return expired();
    if (items.length >= limit) return screen(tr("У тебя уже 100 заданий\nУдали одно старое, чтобы добавить новое", "You have 100 assignments\nDelete an old one to add another"));
    const subjects = listSubjects(await timetable());
    if (action === "pick") {
      if (!subjects.length) return screen(tr("Пока нет списка предметов для твоей группы", "There are no subjects for your group yet"));
      const rows = subjects.map(({ key, label, short: compact }) => [
        itemButton(label.length <= 28 ? label : compact, "hw:subject:" + key, { plain: true }),
      ]);
      return screen(tr("Выбери предмет", "Choose a subject"), rows);
    }
    const selected = subjects.find(({ key, legacy }) => key === arg || legacy.has(arg));
    if (!selected) return expired();
    const { label: subject, key } = selected;
    const prompt = askText(subject);
    await persist({ group: user.group_id, key, subject, prompt: prompt.first, promptUpdate: update.update_id, until: now.getTime() + 86_400_000, plainUntil: now.getTime() + 600_000 });
    return prompt.view;
  }
  if (action === "edit" || (action === "addmedia" && entry?.group === user.group_id)) {
    if (!entry || !user.group_id) return expired();
    const attachmentsOnly = action === "addmedia";
    const { date, preliminary } = await resolve(entry);
    const prompt = askText(entry.subject, true, date, attachmentsOnly);
    await persist({ group: user.group_id, edit: entry.id, subject: entry.subject, date: entry.date, prompt: prompt.first,
      promptUpdate: update.update_id, until: now.getTime() + 86_400_000, plainUntil: now.getTime() + 600_000,
      target: { date, preliminary }, ...(attachmentsOnly ? { editMode: "media" } : { editId: prompt.view.editId }) });
    return prompt.view;
  }
  if (action === "text" || action === "plain" || action === "media") {
    if (action === "media" && (!draft?.id || draft.promptUpdate !== update.mediaPrompt
      || (update.mediaGroup && !draft.albums?.includes(update.mediaGroup)))) return { silent: true };
    if (!draft || (action !== "media" && (draft.text || draft.editMode === "media"))
      || (action === "text" && draft.prompt !== update.homeworkPrompt)) return expired();
    let content = draft.text || draft.caption || "";
    if (action !== "media") {
      const jobId = user.user_id + ":reply:" + draft.promptUpdate + ":0";
      const prefix = jobId + ":";
      // A queued edit has a completed reply job instead of a sendMessage receipt.
      const edited = draft.editId && (action === "plain" || draft.editId === update.homeworkPromptId);
      const prompt = edited
        ? await store.first("SELECT 1 FROM jobs WHERE id=? AND status='done'", jobId)
        : await store.first("SELECT 1 FROM operations WHERE id>=? AND id<? AND method='sendMessage' AND +status='succeeded' "
          + (action === "text" ? "AND json_extract(result,'$.message_id')=? " : "") + "LIMIT 1",
          prefix, jobId + ";", ...(action === "text" ? [update.homeworkPromptId] : []));
      if (!prompt) return expired();
      content = update.homeworkText.trim();
    }
    const previous = draft.edit === undefined ? back
      : itemButton(t(user).back, "hw:cancel:" + draft.promptUpdate, { icon: "back" });
    if (!content && !draft.media?.length && !draft.mediaTrimmed)
      return screen(tr("Напиши в чат или ответь на приглашение текстом до 1000 символов",
        "Type in chat or reply to the prompt with up to 1,000 characters"), [], false, previous);
    const id = draft.id ?? update.update_id;
    const rows = draft.edit !== undefined ? [[itemButton(tr("Сохранить", "Save"), "hw:save:" + id, { icon: "completed" })]]
      : dateRows(homeworkDates(await timetable(), subjectKey(draft.subject), now), date => "hw:save:" + id + ":" + date);
    if (!rows.length) return screen(tr("Этого урока пока нет в расписании. Попробуй снова, когда появится дата", "No upcoming classes yet. Try again when a date is available"));
    if (action !== "media") await persist({ ...draft, id, text: content });
    const limitNotice = draft.mediaTrimmed && tr("Взяли первые 15 фото и 5 файлов в пределах доступного места", "Kept up to 15 photos and 5 files within the available space");
    const question = draft.editMode === "media" ? tr("Сохранить вложения?", "Save attachments?")
      : draft.edit !== undefined ? tr("Сохранить новый текст?", "Save the new text?") : tr("К какому уроку?", "Which class is it due for?");
    const preview = ["<b>" + escapeHtml(subjectDisplay(draft.subject).label) + ":</b>", content && escapeHtml(content),
      attachmentLine(draft.media, en, attachment), limitNotice].filter(Boolean).join("\n");
    return { text: preview + "\n\n" + question, keyboard: { inline_keyboard: [...rows, [previous]] } };
  }
  if (action === "date" || action === "save") {
    const media = draft?.media ?? [];
    const content = draft?.text || draft?.caption || "";
    if ((!content && !media.length) || String(draft?.id) !== arg) return expired();
    if (draft.edit !== undefined) {
      const edited = items.find(item => item.id === draft.edit);
      if (!edited || action !== "save" || value !== undefined) return expired();
      if (draft.editMode === "media" && media.length) {
        edited.media = [...(edited.media ?? []), ...media];
        if (!edited.text && content) edited.text = content;
        if (!edited.done) refresh((await resolve(edited)).date);
      } else if (draft.editMode !== "media" && edited.text !== content) {
        edited.text = content;
        refresh((await resolve(edited)).date);
      }
      await persist(null);
      return detail(edited, tr("Сохранено", "Saved"));
    }
    if (items.length >= limit || !value) return expired();
    const key = subjectKey(draft.subject);
    const dates = homeworkDates(await timetable(), key, now);
    const selected = dates.find(day => day.date === value);
    if (!selected) return screen(tr("Дата поменялась\nВыбери урок из нового расписания", "The date has changed\nPick a class from the updated timetable"),
      dateRows(dates, date => "hw:save:" + arg + ":" + date));
    if (action === "date") return screen(["<b>" + escapeHtml(subjectDisplay(draft.subject).label) + ":</b>",
      content && escapeHtml(content), attachmentLine(media, en, attachment), dateLabel(value)].filter(Boolean).join("\n\n"), [
      [itemButton(tr("Сохранить", "Save"), "hw:save:" + arg + ":" + value, { icon: "completed" })],
    ]);
    const saved = { id: draft.id, group: draft.group, subject: draft.subject, key, ...dueFields(selected, dates),
      text: content, done: false, ...(media.length ? { media } : {}) };
    items.push(saved);
    refresh(value);
    await persist(null);
    return detail(saved, tr("Сохранено", "Saved"));
  }
  if (!entry) return expired();
  if (action === "show") return detail(entry);
  if (action === "change") {
    const { photos, files } = mediaCounts(entry.media);
    const canAdd = entry.group === user.group_id && (photos < homeworkMediaLimits.p || files < homeworkMediaLimits.d)
      && items.reduce((total, item) => total + (item.media?.length ?? 0), 0) < homeworkMediaLimits.total;
    return screen(tr("Что изменить?", "What would you like to edit?"), [
      [itemButton(tr("Заменить текст", "Replace text"), "hw:edit:" + entry.id, { icon: "table" })],
      ...(canAdd ? [[itemButton(tr("Добавить фото или файлы", "Add photos or files"), "hw:addmedia:" + entry.id, { icon: "homework" })]] : []),
      ...(entry.media?.length && entry.text ? [[itemButton(tr("Удалить вложения", "Remove attachments"), "hw:removemedia:" + entry.id,
        { style: "danger", icon: "homework" })]] : []),
    ], false, toItem(entry.id));
  }
  if (action === "removemedia" && entry.media?.length) return screen(
    entry.text ? tr("Удалить все вложения?", "Remove all attachments?")
      : tr("Добавь текст, чтобы сохранить задание без вложений", "Add text to keep the assignment without attachments"),
    entry.text ? [[itemButton(tr("Да, удалить вложения", "Yes, remove attachments"), "hw:clearmedia:" + entry.id,
      { style: "danger", icon: "homework" })]] : []);
  const dropMedia = action === "dropmedia";
  const targets = dropMedia ? update.drop ?? [[Number(value), attachmentKey]] : [];
  for (const [index, key] of targets) {
    const file = entry.media?.[index];
    if (key && (!file || await homeworkAttachmentKey(file) !== key)) return { conflict: true };
    if (!file) return expired();
  }
  if ((action === "clearmedia" || dropMedia) && entry.media?.length) {
    const removed = new Set(targets.map(([index]) => index));
    const remaining = dropMedia ? entry.media.filter((_, position) => !removed.has(position)) : [];
    if (!remaining.length && !entry.text) return expired();
    if (remaining.length) entry.media = remaining;
    else delete entry.media;
    if (!entry.done) refresh((await resolve(entry)).date);
    await persist(state.draft?.edit === entry.id ? null : state.draft);
    return detail(entry, tr("Вложения удалены", "Attachments removed"));
  }
  if (action === "showmedia" && entry.media?.length) return { mediaItem: entry.id };
  if (action === "done" || action === "reopen") {
    const done = action === "done";
    if (entry.done !== done) {
      const target = await resolve({ ...entry, done: false });
      refresh(target.date);
      if (done) Object.assign(entry, { date: target.date, preliminary: target.preliminary, relative: undefined });
      entry.done = done;
      if (done) entry.doneAt = dateInTimezone(now, zone);
      else {
        delete entry.doneAt;
        entry.keepOpen = true;
      }
      await persist(state.draft);
    }
    return detail(entry);
  }
  if (action === "remove") return screen(tr("Удалить это задание?", "Delete this assignment?"), [
    [itemButton(tr("Да, удалить", "Yes, delete"), "hw:delete:" + entry.id, { style: "danger", icon: "homework" })],
    [itemButton(tr("Отмена", "Cancel"), "hw:show:" + entry.id, { icon: "back" })],
  ]);
  if (action === "delete") {
    if (!entry.done) refresh((await resolve(entry)).date);
    items.splice(items.indexOf(entry), 1);
    await persist(state.draft?.edit === entry.id ? null : state.draft);
    return screen(tr("Задание удалено", "Assignment deleted"));
  }
  if (action === "move" && !entry.done && entry.group === user.group_id) {
    if (!value) return screen(tr("Выбери новую дату", "Choose a new date"),
      dateRows(homeworkDates(await timetable(), subjectKey(entry.subject), now), date => "hw:move:" + entry.id + ":" + date), false, toItem(entry.id));
    const matches = homeworkDates(await timetable(), subjectKey(entry.subject), now);
    const selected = matches.find(day => day.date === value);
    if (!selected) return expired();
    if (entry.date !== value || entry.preliminary !== selected.preliminary || entry.keepOpen) {
      refresh((await resolve(entry)).date);
      refresh(value);
      Object.assign(entry, dueFields(selected, matches));
      delete entry.keepOpen;
      await persist(state.draft);
    }
    return detail(entry, tr("Срок обновлён", "Due date updated"));
  }
  return expired();
}

export function homeworkOnCard(rendered, schedule, user, state, branded) {
  if (!state?.items.length) return rendered;
  const tasks = orderedHomework(state.items, schedule, user.group_id, schedule.date, false, state.practice);
  if (!tasks.length) return rendered;
  const en = user.language === "en";
  const parts = [...rendered.parts];
  const last = parts.length - 1;
  const closing = "</blockquote>";
  const heading = "\n\n<blockquote expandable>" + screenText("homework", "<b><u>" + (en ? "Homework" : "Домашнее задание") + "</u></b>", branded);
  let summary = "";
  for (const task of tasks) {
    const block = "\n\n" + homeworkBlock(task, en, true, themeIcon("attachment", branded));
    if (parts[last].length + heading.length + summary.length + block.length + closing.length > 4000) break;
    summary += block;
  }
  if (summary) parts[last] += heading + summary + closing;
  return { ...rendered, parts, keyboard: {
    inline_keyboard: [...rendered.keyboard.inline_keyboard.slice(0, -1),
      [button(en ? "Homework for this date" : "ДЗ к этому дню", "hw:day:" + schedule.date, { branded, icon: "homework" })],
      ...rendered.keyboard.inline_keyboard.slice(-1)],
  } };
}
