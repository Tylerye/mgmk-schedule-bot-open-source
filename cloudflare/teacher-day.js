import { addDays, dateInTimezone, timeInTimezone } from "../src/dates.js";
import { heading, lessonHeading, themedButton, themeIcon } from "../src/chat-theme.js";
import { personalDateLabel } from "../src/personal/view.js";
import { escapeHtml } from "../src/schedule/format.js";
import { miniAppMenuUrl, previewAllowed } from "../src/personal/miniapp-access.js";
import { TelegramClient, isMessageNotModified } from "../src/telegram.js";
import { teacherApplication } from "./teacher-apply.js";

const zone = "Europe/Minsk";
const botId = env => Number(env.BOT_TOKEN?.split(":", 1)[0]);

// No stored navigation state. The callback carries the displayed date and
// owner, never a teacher key or an edit target supplied by the caller.
function navigation(env, tap) {
  const match = /^tday:(\d{1,16}):(today|tomorrow|previous|next|full|compact):(\d{4}-\d{2}-\d{2})$/u.exec(tap.data);
  const message = tap.message;
  if (!tap.id || !match || match[1] !== String(tap.from.id) || !message.from?.is_bot || message.from.id !== botId(env)
    || !Number.isSafeInteger(message.message_id) || message.message_id <= 0
    || !message.reply_markup?.inline_keyboard?.some(row => row.some(b => b.callback_data === tap.data))
    || !Number.isFinite(Date.parse(match[3])) || addDays(match[3], 0) !== match[3]) return null;
  return { action: match[2], date: match[3] };
}

function keyboard(id, date, full, url, branded, en = false) {
  const options = { branded, plain: true };
  const button = (text, action, icon) => themedButton(text, { callback_data: `tday:${id}:${action}:${date}` }, icon, options);
  return { inline_keyboard: [
    [themedButton((en ? "App" : "Приложение"), { web_app: { url } }, "app", { ...options, style: "primary" })],
    [button((en ? "Today" : "Сегодня"), "today", "today"), button((en ? "Tomorrow" : "Завтра"), "tomorrow", "tomorrow")],
    [button((en ? "Earlier" : "Раньше"), "previous", "back"), button((en ? "Next day" : "Ближайший день"), "next", "next")],
    [full ? button((en ? "Remaining classes" : "Оставшиеся пары"), "compact", "view") : button((en ? "Show all classes" : "Показать все пары"), "full", "view")],
  ] };
}

export function previewTeacherCard(item, days, nav, now, branded, en = false) {
  const today = dateInTimezone(now, zone), time = timeInTimezone(now, zone);
  const { action, date } = nav;
  const remaining = (event, day) => day.date > today || (day.date === today && event.end > time);
  let day;
  if (action === "previous") day = days.filter(d => d.date < date && d.events.length).at(-1);
  else if (action === "next") day = days.find(d => d.events.some(e => remaining(e, d)));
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
  else if (!day.events.length) lines.push("", (en ? "No classes listed" : "Занятия не указаны"));
  else {
    const events = full ? day.events : day.events.filter(e => remaining(e, day));
    if (!events.length) lines.push("", (en ? "<i>Classes are over</i>" : "<i>Занятия закончились</i>"), (en ? "Tap “Show all classes” to see past lessons" : "Нажмите «Показать все пары», чтобы посмотреть прошедшие"));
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
  return { text: lines.join("\n"), date: shown, full };
}

export async function teacherDayReply(env, update, now = new Date()) {
  const tap = update.callback_query, message = tap?.message ?? update.message;
  const from = tap?.from ?? message?.from, id = from?.id;
  if (env.PERSONAL_ENABLED !== "true" || !env.PERSONAL || !env.PERSONAL_SHARED_SECRET
    || message?.chat?.type !== "private" || message.chat.id !== id || from?.is_bot
    || (!tap && !/^\/start(?:@\w+)?(?:\s|$)/iu.test(message.text?.trim() ?? ""))
    || !previewAllowed(env.MINIAPP_PREVIEW, id, from?.username, env.ADMIN_USER_ID)) return null;
  const url = miniAppMenuUrl({ ...env, MINIAPP_URL: env.MINIAPP_URL || env.WORKER_PUBLIC_ORIGIN?.replace(/\/$/u, "") + "/app/" }, id);
  if (!url) return null;
  const today = dateInTimezone(now, zone);
  const nav = tap ? navigation(env, tap) : { action: "next", date: today };
  if (!nav) return null;
  const answer = text => ({ method: "answerCallbackQuery", callback_query_id: tap.id, ...(text && { text }) });
  if (tap && env.MINIAPP_USER && !(await env.MINIAPP_USER.limit({ key: "tday:" + id })).success)
    return answer("Слишком много нажатий, попробуйте через минуту");
  const item = await teacherApplication(env.DB, id);
  if (item?.status !== "approved" || !item.key || !item.label || (item.userId != null && item.userId !== id)) return null;
  if (nav.action === "today" || nav.action === "next") nav.date = today;
  if (nav.action === "tomorrow") nav.date = addDays(today, 1);
  // Reuse the same cached week for today, tomorrow and the closest day.
  const botDay = nav.action === "previous" ? addDays(nav.date, -7)
    : nav.date >= today && nav.date <= addDays(today, 6) ? today : nav.date;
  const branded = env.TEACHER_BRANDED_MENU === "true";
  const send = (text, replyMarkup = keyboard(id, today, false, url, branded)) => ({
    method: "sendMessage", chat_id: id, parse_mode: "HTML", text,
    disable_notification: true, reply_markup: replyMarkup,
  });
  const retry = "Не получилось загрузить расписание. Попробуйте через минуту";
  let card, en;
  try {
    const response = await env.PERSONAL.fetch("https://personal.internal/miniapp/directory", {
      method: "POST", headers: { authorization: "Bearer " + env.PERSONAL_SHARED_SECRET, "content-type": "application/json" },
      body: JSON.stringify({ userId: id, kind: "teacher", id: item.key, week: true, botDay,
        botCard: true, curator: item.curator, previewUsername: from.username }),
    });
    if (response.status === 403 && tap) return answer("Откройте кабинет заново через /start");
    const result = response.ok && await response.json();
    if (!result?.ok || result.status !== "ready") return tap ? answer(retry) : send(retry);
    en = result.lang === "en";
    card = previewTeacherCard(item, result.days, nav, now, branded, en);
  } catch { return tap ? answer(retry) : send(retry); }
  const replyMarkup = keyboard(id, card.date, card.full, url, branded, en);
  if (!tap) return send(card.text, replyMarkup);
  const client = new TelegramClient({ token: env.BOT_TOKEN, timeoutMs: 5000 });
  try {
    await client.editMessage(id, message.message_id, card.text, { replyMarkup, customEmojiOnly: true });
  } catch (error) {
    if (!isMessageNotModified(error)) return answer(en ? "Could not update the card. Open /start" : "Не получилось обновить карточку. Откройте /start");
  }
  return answer();
}
