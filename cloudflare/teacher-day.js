import { addDays, dateInTimezone } from "../src/dates.js";
import { themedButton } from "../src/chat-theme.js";
import { previewTeacherCard } from "../src/personal/teacher-card.js";
import { miniAppMenuUrl, previewAllowed } from "../src/personal/miniapp-access.js";
import { TelegramClient, isMessageNotModified } from "../src/telegram.js";
import { patchHealth } from "./d1-store.js";
import { teacherApplication } from "./teacher-apply.js";
export { previewTeacherCard };

const zone = "Europe/Minsk";
const botId = env => Number(env.BOT_TOKEN?.split(":", 1)[0]);

const schedules = new WeakMap();
async function requestCard(env, item, command = {}, cache) {
  const { userId, key, label, curator } = item;
  const response = await env.PERSONAL.fetch("https://personal.internal/teacher-card", {
    method: "POST", headers: { authorization: "Bearer " + env.PERSONAL_SHARED_SECRET, "content-type": "application/json" },
    body: JSON.stringify({ userId, key, label, curator, ...command }),
  });
  if (!response.ok) throw Error("Teacher card unavailable");
  const result = await response.json();
  if (!["queued", "pending", "skipped", "busy", "unavailable", "existing", "delivered", "empty", "inactive"].includes(result.outcome))
    throw Error("Invalid teacher card result");
  if (cache && result.outcome === "skipped" && Number.isSafeInteger(result.nextCheckAt)
    && result.nextCheckAt > cache.now && result.nextCheckAt <= cache.now + 310000)
    cache.entries.set(userId, { version: cache.version, until: result.nextCheckAt });
  return result;
}

export async function issueFirstTeacherCard(env, item) {
  if (env.TEACHER_AUTOCARDS !== "true" || env.PERSONAL_ENABLED !== "true" || !env.PERSONAL || !env.PERSONAL_SHARED_SECRET
    || !previewAllowed(env.MINIAPP_PREVIEW, item.userId, null, env.ADMIN_USER_ID)) return;
  let { outcome } = await requestCard(env, item, { start: true });
  if (outcome === "busy") {
    // Busy means no job was committed. Re-read approval after the lease race.
    await new Promise(resolve => setTimeout(resolve, 320));
    const current = await teacherApplication(env.DB, item.userId);
    if (current?.status !== "approved" || current.userId !== item.userId || current.approvedAt !== item.approvedAt) return;
    outcome = (await requestCard(env, current, { start: true })).outcome;
  }
  if (["busy", "unavailable"].includes(outcome)) throw Error("Teacher publication deferred");
}

export async function publishApprovedTeachers(env, now = new Date()) {
  if (env.TEACHER_AUTOCARDS !== "true" || env.PERSONAL_ENABLED !== "true" || !env.PERSONAL || !env.PERSONAL_SHARED_SECRET) return;
  const { results } = await env.DB.prepare("SELECT key,value FROM teacher_settings WHERE key>='apply:' AND key<'apply;' "
    + "AND json_extract(value,'$.status')='approved' ORDER BY key").all();
  const items = results.map(row => {
    const item = JSON.parse(row.value);
    return row.key === "apply:" + item.userId && item.key && item.label
      && previewAllowed(env.MINIAPP_PREVIEW, item.userId, null, env.ADMIN_USER_ID) ? item : null;
  }).filter(Boolean);
  const entries = schedules.get(env.DB) ?? new Map();
  schedules.set(env.DB, entries);
  const approved = new Set(items.map(item => item.userId));
  for (const id of entries.keys()) if (!approved.has(id)) entries.delete(id);
  const check = async item => {
    const version = JSON.stringify([item.key, item.label, item.curator, item.version]);
    const old = entries.get(item.userId);
    if (old?.version === version && old.until > now.getTime()) return "skipped";
    entries.delete(item.userId);
    return (await requestCard(env, item, {}, { entries, version, now: now.getTime() })).outcome;
  };
  let failed = false;
  for (let i = 0; i < items.length; i += 4) {
    const batch = await Promise.allSettled(items.slice(i, i + 4).map(check));
    if (batch.some(r => r.status === "rejected" || ["busy", "unavailable"].includes(r.value))) failed = true;
  }
  if (failed) throw Error("Teacher publication deferred");
}

export async function checkTeacherCards(env, now) {
  let status = "ok";
  try { await publishApprovedTeachers(env, now); }
  catch { status = "failed"; }
  return patchHealth(env.DB, { teacherCards: { status, failedAt: status === "failed" ? now.toISOString() : null } },
    { teacherStatus: status, now });
}

// No stored navigation state. The callback carries the displayed date and
// owner, never a teacher key or an edit target supplied by the caller.
function navigation(env, tap) {
  const match = /^(?:tday|tcard):(\d{1,16}):(today|tomorrow|previous|next|full|compact):(\d{4}-\d{2}-\d{2})$/u.exec(tap.data);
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
  let en = from.language_code?.startsWith("en") === true;
  const retry = () => en ? "Could not load the schedule. Try again in a minute" : "Не получилось загрузить расписание. Попробуйте через минуту";
  const menu = text => {
    const [app, days] = keyboard(id, today, false, url, branded, en).inline_keyboard;
    return send(text, { inline_keyboard: [days, app] });
  };
  const auto = tap?.data.startsWith("tcard:");
  if ((auto || !tap) && env.TEACHER_AUTOCARDS === "true" && item.userId === id) {
    try {
      if (auto && !["full", "compact"].includes(nav.action)) return answer();
      const { outcome, lang } = await requestCard(env, item, auto
        ? { view: { date: nav.date, mode: nav.action, messageId: message.message_id } } : { start: true, confirmDelivery: true });
      if (lang) en = lang === "en";
      if (auto && outcome === "queued") return answer();
      if (!auto && outcome === "delivered") return { ok: true, delivered: true };
      if (!auto && outcome === "existing") return menu(en ? "Open schedule" : "Открыть расписание");
      if (!auto && outcome === "empty") return menu(en ? "No upcoming classes published yet" : "Расписания ближайших занятий пока нет");
      if (!auto && outcome === "inactive") return menu(en ? "Automatic delivery is unavailable" : "Автоматическая выдача сейчас недоступна");
      if (outcome === "pending" || outcome === "queued") {
        const text = en ? "Your card is queued" : "Карточка уже в очереди";
        return auto ? answer(text) : menu(text);
      }
      if (outcome !== "skipped") return auto ? answer(retry()) : menu(retry());
    } catch { return auto ? answer(retry()) : menu(retry()); }
  }
  if (auto) return answer("Откройте кабинет заново через /start");
  let card;
  try {
    const response = await env.PERSONAL.fetch("https://personal.internal/miniapp/directory", {
      method: "POST", headers: { authorization: "Bearer " + env.PERSONAL_SHARED_SECRET, "content-type": "application/json" },
      body: JSON.stringify({ userId: id, kind: "teacher", id: item.key, week: true, botDay,
        botCard: true, curator: item.curator, previewUsername: from.username }),
    });
    if (response.status === 403 && tap) return answer("Откройте кабинет заново через /start");
    const result = response.ok && await response.json();
    if (!result?.ok || result.status !== "ready") return tap ? answer(retry()) : menu(retry());
    en = result.lang === "en";
    card = previewTeacherCard(item, result.days, nav, now, branded, en);
  } catch { return tap ? answer(retry()) : menu(retry()); }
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
