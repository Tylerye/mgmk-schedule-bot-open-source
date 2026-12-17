import { heading, lessonHeading, themedButton, themeIcon } from "../chat-theme.js";
import { createHash } from "node:crypto";
import { dateInTimezone, timeInTimezone, addDays } from "../dates.js";
import { escapeHtml, dateTitle } from "../schedule/format.js";
import { scheduleViewTimeline } from "../schedule/view-timeline.js";
import { currentLesson, hasLessonSummary, lessonSummary } from "./lesson-summary.js";
import { degradedNotice } from "./degraded.js";
import { displayGroup } from "./catalog.js";
import { displayRoom } from "./group-day.js";

// Public contact only, never used to grant access to the bot
export const AUTHOR_USERNAME = "your_username";

export const words = {
  ru: { menu: "<b>Привет! Это расписание МГМК</b>\n\nЖми «Сегодня» или «Завтра», чтобы глянуть пары\nКак только колледж выложит расписание или замены, бот напишет сюда", updates: "Обновления", week: "На неделю", table: "Таблица", textView: "Обычный текст", main: "Главное меню", schedule: "Расписание", today: "Сегодня", tomorrow: "Завтра", next: "Ближайший день",
    settings: "Настройки", help: "Как пользоваться", support: "Поддержать автора", group: "Группа", language: "Язык",
    feedback: "Обратная связь", privacy: "О боте и данных", contact: "Написать автору",
    feedbackText: "<b>Есть идея или что-то не работает?</b>\n\nНапиши @{contact}\nЕсли дело в расписании, скинь группу и дату — так проще найти, что случилось",
    privacyText: "<b>О боте и данных</b>\n\nБот запоминает твой Telegram ID, группу, язык и настройки\nЕсли пользуешься ДЗ, бот хранит текст и ссылки на файлы\nОценки и отметки об отправке тоже сохраняются\n\nTelegram, Cloudflare и GitHub работают за пределами Беларуси\nGitHub разбирает PDF с расписанием\n\nВыполненные ДЗ чистятся после 14 дней\nЧасть служебных записей чистится через 7–30 дней\nПрофиль на паузе может удалиться после 180 дней без входа\n\nУдалить данные можно командой /delete или в настройках профиля приложения\nСообщения и файлы в чате удаляются отдельно в Telegram\n\nЕсли ты преподаватель, можешь попросить скрыть свое имя\nВопросы и жалобы на ДЗ — @{contact}",
    sound: "Звук", changes: "Замены", auto_pin: "Закреп", pin: "Сообщение о закрепе", pause: "Автообновления",
    resume: "Возобновить автообновления", back: "Назад", more: "Далее", choose: "<b>В какой ты группе?</b>\n\nНайди свою в списке или просто напиши ее название сюда",
    missing: "<b>Расписания на этот день пока нет</b>\n\nКогда колледж опубликует расписание, бот пришлет его сюда",
    full: "Показать все пары", compact: "Скрывать прошедшие", past: "Прошедшие пары", remaining: "Оставшиеся пары", ended: "На сегодня все", lesson: "урок", room: "Кабинет",
    break: "Перемена", large_break: "Большая перемена", lunch: "Обед", curator_hour: "Кураторский час", information_hour: "Информационный час",
    supportText: "<b>Поддержать автора</b>\n\nВсе функции бесплатны\nПоддержка автора добровольная",
    donate: "Реквизиты", later: "Позже", details: "<b>Реквизитов пока нет</b>", closed: "<b>Привет! Это расписание МГМК</b>\n\nКакой день посмотрим?",
    helpText: "<b>Как пользоваться</b>\n\n«Сегодня» и «Завтра» открывают пары на день\nЕсли расписания еще нет, нажми «Ближайший день»\n\n«На неделю» показывает учебные дни с понедельника по субботу\n\nВ любом чате напиши @MGMK_app и группу, например @MGMK_app 22МД завтра\n\nВ «Мое ДЗ» нажми «Записать ДЗ», выбери предмет, отправь задание и выбери дату\n\nЗакреп и уведомления можно изменить в настройках",
    settingsText: "<b>Настройки</b>\n\nСмотри на значок рядом с подписью\n🟢 вкл · 🔴 выкл\n\n<blockquote expandable><b>Что тут можно поменять</b>\nЗакреп — расписание будет сверху чата\nЗвук — новое расписание придет со звуком\nЗамены — бот предупредит, если пара поменяется\nАвтообновления — выключи, если пока не нужны новые карточки\nКнопками дни можно смотреть всегда\nДЗ после урока — оставлять задание, отмечать выполненным или удалять</blockquote>",
    changed: "Изменения в расписании", added: "добавлен", removed: "отменен", on: "вкл", off: "выкл", saving: "Автообновления пока на паузе\nРасписание можно открыть кнопками",
    part: "часть", emptyPart: "Остальное расписание теперь в предыдущих сообщениях", pinned: "Закреплено расписание", pilot: "Этот экран пока открыт для участников теста" },
  en: { settingsText: "<b>Settings</b>\n\nLook for the dot next to the label\n🟢 on · 🔴 off\n\n<blockquote expandable><b>What each switch does</b>\nPin keeps the timetable at the top\nSound alerts you when a new card arrives\nChanges sends a separate alert when a class changes\nTurn off Auto-updates to pause new cards\nThe day buttons still work\nHomework after class keeps, completes or deletes the assignment</blockquote>", menu: "<b>Hey! This is the МГМК timetable</b>\n\nTap Today or Tomorrow to see your classes\nThe bot will post here when the college shares a new timetable or changes", updates: "What’s new", week: "This week", table: "Table", textView: "Plain text", main: "Main menu", schedule: "Timetable", today: "Today", tomorrow: "Tomorrow", next: "Next school day",
    settings: "Settings", help: "How to use", support: "Support the author", group: "Group", language: "Language",
    feedback: "Feedback", privacy: "About and privacy", contact: "Message the author",
    feedbackText: "<b>Got an idea or spotted a problem?</b>\n\nMessage @{contact}\nIf it’s about the timetable, include your group and the date",
    privacyText: "<b>About the bot and your data</b>\n\nThe bot saves your Telegram ID, group, language and settings\nIf you use homework, the bot keeps the text and links to files\nRatings and delivery records are saved too\n\nTelegram, Cloudflare and GitHub operate outside Belarus\nGitHub processes the timetable PDFs\n\nCompleted homework is cleared after 14 days\nSome service records are cleared after 7–30 days\nA paused profile may be deleted after 180 days without use\n\nDelete your data with /delete or in your profile settings in the app\nYou can delete chat messages and files separately in Telegram\n\nIf you teach at the college, you can ask me to hide your name\nQuestions or homework reports — @{contact}",
    sound: "Sound", changes: "Change alerts", auto_pin: "Pin", pin: "Pin announcement", pause: "Auto-updates",
    resume: "Resume automatic updates", back: "Back", more: "Next", choose: "<b>Which group are you in?</b>\n\nPick yours below or type its name here",
    missing: "<b>No timetable for this day yet</b>\n\nThe bot will post it here when it’s ready",
    full: "Show all classes", compact: "Hide finished classes", past: "Finished classes", remaining: "Remaining classes", ended: "All done for today", lesson: "lesson", room: "Room",
    break: "Break", large_break: "Long break", lunch: "Lunch", curator_hour: "Tutor period", information_hour: "Information period",
    supportText: "<b>Want to support the bot?</b>\n\nAll features are free\nSupporting the author is optional",
    donate: "Payment details", later: "Later", details: "<b>Payment details aren’t available yet</b>", closed: "<b>Hey! This is the МГМК timetable</b>\n\nWhich day do you want to see?",
    helpText: "<b>How to use the bot</b>\n\nTap Today or Tomorrow for your classes. If the timetable is missing, tap Next school day\n\nThis week shows Monday through Saturday\n\nIn any chat, type @MGMK_app and a group, for example @MGMK_app 22МД tomorrow\n\nIn My homework, tap Add homework, choose a subject, send the task and pick a date\n\nOpen Settings to change pins and alerts",
    changed: "Timetable changes", added: "added", removed: "cancelled", on: "on", off: "off", saving: "Auto-updates are on hold for now\nYou can still open the timetable",
    part: "part", emptyPart: "The timetable now fits in the earlier messages", pinned: "Pinned timetable", pilot: "This screen is open to testers for now" },
};
export const t = user => words[user?.language === "en" ? "en" : "ru"];
// Cohorts share immutable rendering in a warm isolate. This bounded cache is
// optional: correctness never depends on which isolate serves the next user.
const cohortRenders = new Map();
export const widgetGroup = "8СА";
export const widgetLabel = user => user.language === "en" ? "Day by lesson · HTML" : "День по урокам · HTML";


export function button(text, action, options = {}) {
  const [kind, option] = action.split(":");
  const icon = kind === "toggle" ? (option === "pin" ? "auto_pin" : option)
    : ({ groups: "group", week: "schedule", lang: "language", donate: "support", preview: "view", later: "back" })[kind] ?? kind;
  return themedButton(text, { callback_data: "personal:" + action }, options.icon ?? icon, options);
}

export function screenText(key, text, branded) {
  const end = text.indexOf("</b>");
  if (!text.startsWith("<b>") || end === -1) return text;
  return heading(key, text.slice(3, end), branded) + text.slice(end + 4);
}

export function menu(user, widgetEnabled = false, branded = false, miniAppUrl = null, hideSupport = false) {
  const w = t(user);
  const item = (label, action) => button(label, action, { branded });
  return { inline_keyboard: [
    ...(miniAppUrl ? [[themedButton(user.language === "en" ? "App" : "Приложение",
      { web_app: { url: miniAppUrl } }, "app", { branded, style: "primary" })]] : []),
    [item(w.today, "today"), item(w.tomorrow, "tomorrow")],
    [item(w.next, "next"), item(w.week, "week")],
    [button(user.language === "en" ? "My homework" : "Мое ДЗ", "hw", { branded, icon: "homework" })],
    ...(widgetEnabled && user.group_id === widgetGroup ? [[item(widgetLabel(user), "widget")]] : []),
    [item(w.settings, "settings"), item(w.help, "help")],
    [item(w.updates, "updates:0")],
    [item(w.feedback, "feedback"), item(w.privacy, "privacy")],
    ...(hideSupport ? [] : [[item(w.support, "support")]]),
  ] };
}

export const backToMenu = (user, branded) => ({ inline_keyboard: [[button(t(user).main, "menu", { branded })]] });
export function informationText(user, action) {
  return t(user)[`${action}Text`].replaceAll("{contact}", escapeHtml(AUTHOR_USERNAME));
}
export const informationKeyboard = (user, branded) => ({ inline_keyboard: [
  [themedButton(t(user).contact, { url: `https://t.me/${AUTHOR_USERNAME}` }, "feedback", { branded })],
  ...backToMenu(user, branded).inline_keyboard,
] });
export const supportKeyboard = (user, branded) => ({ inline_keyboard: [
  [button(t(user).donate, "donate", { branded })],
  ...backToMenu(user, branded).inline_keyboard,
] });
export function supportDetailsText(user, binding) {
  const w = t(user);
  let details;
  try { details = JSON.parse(binding); } catch { return w.details; }
  const { mtbankContract, mtbankCard, belarusbankCard } = details ?? {};
  if (![mtbankContract, mtbankCard, belarusbankCard].every(value => typeof value === "string")
    || !/^\d{8}$/u.test(mtbankContract) || !/^\d{16}$/u.test(mtbankCard)
    || !/^\d{16}$/u.test(belarusbankCard)) return w.details;
  const card = value => `<code>${value.match(/\d{4}/gu).join(" ")}</code>`;
  const erip = "ЕРИП → Банковские, финансовые услуги → Банки, НКФО";
  const english = user.language === "en";
  return [
    w.supportText,
    `<blockquote expandable><b>МТБанк · ЕРИП и карта</b>\n${erip} → МТБанк → Пополнение карты\n${english ? "Contract number" : "Номер договора"} · <code>${mtbankContract}</code>\n${english ? "Card number" : "Номер карты"} · ${card(mtbankCard)}</blockquote>`,
    `<blockquote expandable><b>Беларусбанк · ${english ? "Card" : "Карта"}</b>\n${english ? "Card number" : "Номер карты"} · ${card(belarusbankCard)}</blockquote>`,
    english ? "<i>Thanks for your support</i>" : "<i>Спасибо за поддержку</i>",
  ].join("\n\n");
}
function homeworkAfterLessonButton(user, branded, mode) {
  const en = user.language === "en";
  const names = en ? { keep: "keep", done: "mark done", delete: "delete" }
    : { keep: "оставлять", done: "в выполненные", delete: "удалять" };
  const title = en ? "Homework after class: " : "ДЗ после урока: ";
  const selected = Object.hasOwn(names, mode) ? mode : "keep";
  const styles = { keep: "success", done: "primary", delete: "danger" };
  return button(title + names[selected], "hw:after:settings",
    { branded, style: styles[selected], icon: "homework" });
}

export function settingsKeyboard(user, branded, afterLesson, remind) {
  const w = t(user);
  const toggle = (label, key, enabled) => button(
    label + ": " + (enabled ? "🟢 " + w.on : "🔴 " + w.off),
    "toggle:" + key, { branded, style: enabled ? "success" : "danger" },
  );
  return { inline_keyboard: [
    [button(w.group, "groups:0", { branded, style: "primary" }), button(w.language, "language", { branded, style: "primary" })],
    ...["auto_pin", "sound", "changes"].map(key => [toggle(w[key], key, user[key])]),
    [toggle(w.pause, "paused", !user.paused)],
    [homeworkAfterLessonButton(user, branded, afterLesson)],
    ...(typeof remind === "boolean" ? [[button(
      (user.language === "en" ? "Homework reminders" : "Напоминать о ДЗ") + " · " + (remind ? w.on : w.off),
      "remind:" + (remind ? "off" : "on"), { branded, style: remind ? "success" : "danger", icon: "homework" },
    )]] : []),
    ...backToMenu(user, branded).inline_keyboard,
  ] };
}
export function groupsKeyboard(groups, user, page = 0, branded, miniAppUrl = null) {
  const pages = Math.max(1, Math.ceil(groups.length / 10));
  page = Math.max(0, Math.min(pages - 1, page));
  const items = groups.slice(page * 10, (page + 1) * 10);
  const rows = [];
  for (let i = 0; i < items.length; i += 2) rows.push(items.slice(i, i + 2).map(g => button(displayGroup(g.displayName), `group:${g.id}`, { branded, style: g.id === user.group_id ? "success" : undefined })));
  rows.push([...(page ? [button(t(user).back, `groups:${page - 1}`, { branded, icon: "back", style: "primary" })] : []), button(`${page + 1}/${pages}`, `groups:${page}`, { branded, icon: "table" }),
    ...(page + 1 < pages ? [button(t(user).more, `groups:${page + 1}`, { branded, icon: "next", style: "primary" })] : [])]);
  if (!user.group_id && miniAppUrl) {
    rows.unshift([themedButton(user.language === "en" ? "Open the app" : "Открыть приложение",
      { web_app: { url: miniAppUrl } }, "app", { branded, style: "primary" })]);
  } else rows.push(...backToMenu(user, branded).inline_keyboard);
  return { inline_keyboard: rows };
}

// Pick pins from known OWN publications, keep the current pin if no future
// day is published, and never backtrack at midnight or over missing dates.
export function choosePersonalPin(cards, current, now = new Date(), verify = false) {
  const today = dateInTimezone(now, "Europe/Minsk"), time = timeInTimezone(now, "Europe/Minsk");
  const eligible = cards.filter(c => c.hasContent && c.messageId && c.date >= today).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  const todayCard = eligible.find(c => c.date === today);
  const future = eligible.find(c => c.date > today);
  const scheduled = time >= (eligible[0]?.teacher ? "16:00" : "16:30") ? future ?? todayCard
    : todayCard ?? (!current?.messageId ? future : undefined);
  // An early first request can pin tomorrow before today's PDF arrives.
  // Only an unfinished teacher day can temporarily displace that future pin.
  const lateToday = scheduled?.teacher && scheduled.date === today && time < "16:00"
    && scheduled.lastEnd > time && current?.date > today;
  if (scheduled && (!current?.date || scheduled.date >= current.date || lateToday)) {
    return verify || scheduled.messageId !== current?.messageId ? scheduled : null;
  }
  return verify ? eligible.find(c => c.messageId === current?.messageId) ?? null : null;
}
export function initialDates(schedules, now = new Date()) {
  const today = dateInTimezone(now, "Europe/Minsk");
  return [schedules.find(s => s.date === today), schedules.filter(s => s.date > today).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0)[0]].filter(Boolean);
}
export function selectedDate(schedules, action, now = new Date()) {
  const today = dateInTimezone(now, "Europe/Minsk");
  if (action === "today") return today;
  if (action === "tomorrow") return addDays(today, 1);
  const rows = schedules.filter(s => s.date >= today).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  return (action === "next" ? rows.find(s => s.date > today) ?? rows[0] : rows[0])?.date ?? today;
}

export function subjectChanges(before, after, language = "ru") {
  if (!before) return [];
  const w = words[language];
  const subjects = l => [...new Set(l.variants.map(v => v.subject))].sort().join(" / ");
  const byNumber = day => new Map(day.lessons.concat(day.untimedLessons ?? []).map(l => [l.number, subjects(l)]));
  const a = byNumber(before), b = byNumber(after);
  const changes = [...new Set([...a.keys(), ...b.keys()])].sort((x, y) => x - y).flatMap(n => {
    if (a.get(n) === b.get(n)) return [];
    return [`${n} ${w.lesson}: ${!a.has(n) ? `${w.added} — ${b.get(n)}` : !b.has(n) ? `${w.removed} — ${a.get(n)}` : `${a.get(n)} → ${b.get(n)}`}`];
  });
  if (before.degraded && !after.degraded)
    changes.unshift(language === "en" ? "The full timetable was restored" : "Полное расписание восстановлено");
  return changes;
}

// Split raw text BEFORE HTML escaping, so neither entities nor formatting tags
// are cut. Never truncate a subject, a subgroup tuple, or a note.
function textLines(raw) {
  const chars = Array.from(String(raw));
  const chunks = [];
  for (let i = 0; i < chars.length; i += 400) chunks.push(escapeHtml(chars.slice(i, i + 400).join("")));
  return chunks.length ? chunks : [""];
}
export function noticeParts(title, lines) {
  const parts = []; let body = "";
  for (const line of lines.flatMap(textLines)) {
    if (body.length + line.length > 3200) { parts.push(`<b>${escapeHtml(title)}</b>\n${body}`); body = ""; }
    body += `${body ? "\n" : ""}${line}`;
  }
  if (body) parts.push(`<b>${escapeHtml(title)}</b>\n${body}`);
  return parts;
}
export function personalDateLabel(schedule, user, { compact = false } = {}) {
  const day = new Date(`${schedule.date}T12:00:00Z`);
  if (compact) {
    const weekdays = user.language === "en" ? ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
      : ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
    return weekdays[day.getUTCDay()] + ", " + schedule.date.slice(8) + "." + schedule.date.slice(5, 7);
  }
  return user.language === "en" ? `${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][day.getUTCDay()]}, ${day.getUTCDate()} ${["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][day.getUTCMonth()]}` : dateTitle(schedule.date);
}

export function personalEventLines(event, user, { branded = false, completed = false } = {}) {
  const w = t(user);
  const time = event.start && event.end ? " · " + event.start + "–" + event.end : "";
  if (event.type !== "lesson") {
    const label = w[event.type] + time;
    if (event.type === "break") return [(branded ? themeIcon("break", true) + " " : "") + "<u><i>" + label + "</i></u>"];
    if (event.type === "lunch" || event.type === "large_break")
      return [heading(event.type, "<u>" + label + "</u>", branded)];
    return [heading("view", label, branded)];
  }

  const marker = completed ? "  " + themeIcon("completed", branded) : "";
  const lines = [lessonHeading(event, user.language === "en") + marker];
  for (const variant of event.variants) {
    lines.push(...textLines(variant.subject).map(line => `<b>${line}</b>`));
    const metadata = [variant.room && `${w.room} ${displayRoom(variant.room)}`, variant.teacher].filter(Boolean).join(" · ");
    if (metadata) lines.push(...textLines(metadata).map(line => `<i>${line}</i>`));
  }
  for (const note of event.notes) lines.push(...textLines(note.text).map(line => `<i>${line}</i>`));
  return lines;
}

export function renderPersonal(schedule, user, { mode = "compact", now = new Date(), lessonChanges, branded = false } = {}) {
  const w = t(user), today = dateInTimezone(now, "Europe/Minsk"), time = timeInTimezone(now, "Europe/Minsk");
  const timeline = scheduleViewTimeline(schedule);
  const ended = e => schedule.date < today || (schedule.date === today && e.end && e.end <= time);
  const summary = hasLessonSummary(schedule) && schedule.date === today ? lessonSummary(timeline, time, user.language === "en") : [];
  const changes = lessonChanges?.filter(change => schedule.date >= today && !timeline.some(e => e.type === "lesson" && e.number === change.number && ended(e)));
  // Both the chat preview and the pin use Telegram's live time, never a minute-based render hash.
  const active = summary.length ? currentLesson(timeline, time) : null;
  const end = active && Date.parse(schedule.date + "T" + active.end + ":00+03:00") / 1000;
  const cacheKey = JSON.stringify([schedule.hash, schedule.displayGroup, user.language === "en" ? "en" : "ru", mode, branded, timeline.map(ended), summary, end || null, changes]);
  if (cohortRenders.has(cacheKey)) return cohortRenders.get(cacheKey);
  const title = heading("schedule", w.schedule + " · " + escapeHtml(displayGroup(schedule.displayGroup)), branded) + "\n" + personalDateLabel(schedule, user);
  const lines = summary.map(line => {
    const chars = Array.from(line);
    return `<b>${escapeHtml(chars.length > 150 ? chars.slice(0, 149).join("") + "…" : line)}</b>`;
  });
  if (end) {
    const bell = user.language === "en" ? "Bell " : "Звонок ";
    const timer = themeIcon("live", branded) + " " + bell
      + '<tg-time unix="' + end + '" format="r">' + active.end + '</tg-time>';
    lines[1] = timer + (lines[1] ? " · " + lines[1] : "");
  }
  if (schedule.degraded) {
    const notice = user.language === "en" ? "Part of the timetable could not be read. Check the PDF" : degradedNotice;
    lines.unshift(`<b>${notice}</b>`, "");
  }
  if (changes?.length) {
    lines.push("", `<b>${w.changed}</b>`);
    for (const { number, room, time } of changes) {
      const details = [room && `${w.room} ${room.join(" → ")}`, time && time.join(" → ")].filter(Boolean);
      lines.push(...textLines(`${number} ${w.lesson} · ${details.join(" · ")}`));
    }
  }
  let visible = 0;
  let showedPast = false, showedRemaining = false;
  for (const e of timeline) {
    const completed = ended(e);
    if (mode === "compact" && completed) continue;
    visible++;
    if (e.type === "lesson") {
      if (completed && !showedPast) {
        lines.push("", "<b>" + w.past + "</b>");
        showedPast = true;
      } else if (!completed && showedPast && !showedRemaining) {
        lines.push("", "<b>" + w.remaining + "</b>");
        showedRemaining = true;
      }
    }
    lines.push("", ...personalEventLines(e, user, { branded, completed }));
  }
  const notes = schedule.degraded ? schedule.notes.filter(n => n.text !== degradedNotice) : schedule.notes;
  for (const n of [...schedule.statuses, ...notes]) lines.push("", ...textLines(n.text));
  if (!visible && schedule.lessons.length && !schedule.untimedLessons?.length) lines.push("", `<i>${w.ended}</i>`);
  if (schedule.degraded?.rows.length)
    lines.push("", ...schedule.degraded.rows.map(row => `<code>${escapeHtml(row)}</code>`));
  const bodies = []; let body = "";
  for (const line of lines) {
    if (body.length + line.length + 1 > 3300) { bodies.push(body); body = ""; }
    body += `${body ? "\n" : ""}${line}`;
  }
  bodies.push(body);
  const parts = bodies.map((body, index) => `${title}${bodies.length > 1 ? ` · ${w.part} ${index + 1}/${bodies.length}` : ""}\n\n${body}`);
  const keyboard = { inline_keyboard: [
    [button(mode === "full" ? w.compact : w.full, `view:${schedule.date}:${mode === "full" ? "compact" : "full"}`, { branded, plain: true })],
    [button(w.main, "menu:card", { branded, plain: true })],
  ] };
  if (schedule.degraded && /^https:\/\//u.test(schedule.source?.url ?? ""))
    keyboard.inline_keyboard.unshift([{ text: user.language === "en" ? "Open PDF" : "Открыть PDF", url: schedule.source.url }]);
  const hashes = parts.map((text, i) => createHash("sha256").update(JSON.stringify([text, i ? null : keyboard])).digest("hex"));
  const result = { parts, keyboard, hashes };
  if (cohortRenders.size >= 64) cohortRenders.delete(cohortRenders.keys().next().value);
  cohortRenders.set(cacheKey, result);
  return result;
}

export function nextRenderAt(schedule, now = new Date(), { mode = "compact" } = {}) {
  // The pilot also renders lesson starts. Pin deadlines remain independent.
  const timeline = scheduleViewTimeline(schedule);
  const boundaries = timeline.filter(e => e.end && (schedule.teacherDay || mode !== "full" || e.type === "lesson"))
    .map(e => Date.parse(`${schedule.date}T${e.end}:00+03:00`)).filter(ms => ms > now.getTime());
  const midnight = Date.parse(`${addDays(schedule.date, 1)}T00:00:00+03:00`);
  if (schedule.teacherDay) {
    for (const event of timeline) {
      const start = Date.parse(`${schedule.date}T${event.start}:00+03:00`);
      if (start > now.getTime()) boundaries.push(start);
    }
  } else if (hasLessonSummary(schedule)) {
    const lessons = timeline.filter(e => e.type === "lesson" && e.start && e.end);
    if (lessons.length) {
      boundaries.push(...[`00:00`, ...lessons.map(e => e.start)]
        .map(time => Date.parse(`${schedule.date}T${time}:00+03:00`)).filter(ms => ms > now.getTime()));
    }
  }
  if (midnight > now.getTime() && timeline.some(e => !e.end && (mode !== "full" || e.type === "lesson"))) boundaries.push(midnight);
  // Coalesce deadlines into three-minute windows.
  return boundaries.length ? Math.ceil(Math.min(...boundaries) / 180000) * 180000 : null;
}

export function nextPersonalPinAt(cards, current, now = new Date()) {
  // Evaluate actual candidates with the same monotonic rule as delivery.
  const boundaries = cards.filter(c => c.hasContent && c.messageId).flatMap(c => [
    Date.parse(`${c.date}T00:00:00+03:00`), Date.parse(`${c.date}T${c.teacher ? "16:00" : "16:30"}:00+03:00`),
  ]).filter(ms => ms > now.getTime()).sort((a,b) => a-b);
  return boundaries.find(ms => choosePersonalPin(cards, current, new Date(ms))) ?? null;
}
