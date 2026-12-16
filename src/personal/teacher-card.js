import { dateInTimezone, timeInTimezone } from "../dates.js";
import { heading, lessonHeading, themeIcon, themedButton } from "../chat-theme.js";
import { personalDateLabel } from "./view.js";
import { escapeHtml } from "../schedule/format.js";
const zone = "Europe/Minsk";
export const teacherGroup = "@teacher";

export function renderTeacher(schedule, user, { mode, now, branded, miniAppUrl }) {
  const en = user.language === "en", full = mode === "full";
  const { date, timeline: events, label } = schedule;
  const { text } = previewTeacherCard({ label }, [{ date, events, notes: schedule.notes, source: "pdf" }], { action: mode, date }, now, branded, en);
  const rows = [];
  if (miniAppUrl) rows.push([themedButton(en ? "App" : "Приложение", { web_app: { url: miniAppUrl } },
    "app", { branded, plain: true, style: "primary" })]);
  rows.push([themedButton(full ? (en ? "Remaining classes" : "Оставшиеся пары") : (en ? "Show all classes" : "Показать все пары"),
    { callback_data: `tcard:${user.user_id}:${full ? "compact" : "full"}:${date}` }, "view", { branded, plain: true })]);
  return { parts: [text], keyboard: { inline_keyboard: rows } };
}

export function teacherChange(schedule, user, branded) {
  const date = schedule.date.split("-").reverse().join(".");
  return heading("changes", user.language === "en" ? `Schedule updated for ${date}` : `Расписание на ${date} изменилось`, branded);
}

export function previewTeacherCard(item, days, nav, now, branded, en = false) {
  const today = dateInTimezone(now, zone), time = timeInTimezone(now, zone);
  const { action, date } = nav;
  const remaining = (event, day) => day.date > today || (day.date === today && event.end > time);
  let day;
  if (action === "previous") day = days.filter(d => d.date < date && (d.events.length || d.notes?.length)).at(-1);
  else if (action === "next") day = days.find(d => (d.date >= today && d.notes?.length) || d.events.some(e => remaining(e, d)));
  else day = days.find(d => d.date === date);
  // Preserve the reference on a failed lookup so an old card still has
  // working controls. Today/tomorrow always mean the exact calendar date.
  const shown = day?.date ?? date;
  const full = action === "full" || (action === "previous" && Boolean(day));
  const name = escapeHtml(item.label.replace(/(\p{Lu}\.)(?=\p{Lu}\.)/gu, "$1 "));
  const lines = [heading("schedule", (en ? "Schedule · " : "Расписание · ") + name, branded), personalDateLabel({ date: shown }, { language: en ? "en" : "ru" })];
  if (day?.preliminary) lines.push((en ? "<i>Weekly plan</i>" : "<i>По недельному плану</i>"));
  if (!day && action === "previous") lines.push("", (en ? "No classes in the previous seven days" : "За предыдущие семь дней занятий не нашлось"));
  else if (!day && action === "next") lines.push("", (en ? "No classes in the next seven days" : "На ближайшие семь дней занятий пока нет"));
  else if (!day || (day.source === "none" && !day.events.length)) lines.push("", (en ? "No schedule yet for this day" : "Расписания на этот день пока нет"));
  else if (!day.events.length && !day.notes?.length) lines.push("", (en ? "No classes listed" : "Занятия не указаны"));
  else {
    const events = full ? day.events : day.events.filter(e => remaining(e, day));
    if (!events.length && !day.notes?.length) lines.push("", (en ? "<i>Classes are over</i>" : "<i>Занятия закончились</i>"), (en ? "Tap “Show all classes” to see past lessons" : "Нажмите «Показать все пары», чтобы посмотреть прошедшие"));
    for (const event of events) {
      const current = shown === today && event.start <= time && time < event.end;
      const title = event.type === "curator_hour" ? (en ? "<b>Tutor period</b> · " : "<b>Кураторский час</b> · ") + event.start + "–" + event.end : lessonHeading(event, en);
      const groups = event.groups.length > 1 ? (en ? "Groups " : "Группы ") : (en ? "Group " : "Группа ");
      const place = groups + escapeHtml(event.groups.join(", ")) + (event.room ? (en ? " · room " : " · каб. ") + escapeHtml(event.room) : "");
      const marker = current ? (en ? " · Now" : " · Сейчас") : !remaining(event, day) && branded ? "  " + themeIcon("completed", true) : "";
      const block = title + marker + "\n<b>" + place + "</b>";
      if (lines.join("\n").length + block.length > 3950) { lines.push("", (en ? "See all classes in the app" : "Все занятия — в приложении")); break; }
      lines.push("", block);
    }
  }
  for (const note of day?.notes ?? []) {
    const line = escapeHtml(note);
    if (lines.join("\n").length + line.length > 4030) break;
    lines.push("", line);
  }
  return { text: lines.join("\n"), date: shown, full };
}
