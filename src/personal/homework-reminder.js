import { themeIcon, themedButton } from "../chat-theme.js";
import { addDays } from "../dates.js";
import { earliestHomework, homeworkBlock, homeworkTimetable, normalizeHomework, orderedHomework, projectHomework } from "./homework.js";
import { plannedDay } from "./week.js";
import { miniAppAllowed, miniAppMenuUrl } from "./miniapp-access.js";
import { telegramOperation } from "./delivery.js";

// Minsk is UTC+3. Each minute in [19:00, 19:30) can pick up a missed pass.
export function reminderTime(env, now) {
  return ["owner", "all"].includes(env.PERSONAL_HOMEWORK_REMINDERS)
    && env.PERSONAL_DELIVERY_ENABLED !== "false" && now.getUTCHours() === 16 && now.getUTCMinutes() < 30;
}
export function reminderAllowed(env, id) {
  return miniAppAllowed(env.PERSONAL_HOMEWORK_REMINDERS, id, env.ADMIN_USER_ID) && Boolean(miniAppMenuUrl(env, id));
}
const tomorrow = now => addDays(now.toISOString().slice(0, 10), 1);
const key = date => "homework-reminder:" + date;

// Start with the settings primary key, never the entire users or operations table.
// A relative occurrence or a displaced older lesson may now resolve to tomorrow.
function eligible(env, date, id, details = false) {
  const lower = addDays(date, -29);
  return ["SELECT u.user_id" + (details ? ",u.epoch,u.group_id,u.sound,u.language,u.last_api_at,h.value" : "")
    + " FROM settings h CROSS JOIN users u WHERE "
    + (id ? "h.key=?" : "h.key>='homework:' AND h.key<'homework;'")
    + " AND u.user_id=CAST(substr(h.key,10) AS INTEGER) AND u.blocked=0 AND u.paused=0 AND u.group_id IS NOT NULL"
    + " AND json_extract(h.value,'$.remind') IS NOT 0"
    + " AND EXISTS(SELECT 1 FROM json_each(h.value,'$.items') i WHERE i.value->>'group'=u.group_id"
    + " AND coalesce(i.value->>'done',0)=0 AND coalesce(i.value->>'$.relative.from',i.value->>'date') BETWEEN ? AND ?)"
    + " AND NOT EXISTS(SELECT 1 FROM privacy_accounts a WHERE a.user_id=u.user_id AND a.deleting=1)"
    + " AND NOT EXISTS(SELECT 1 FROM inbox WHERE user_id=u.user_id AND status='pending')"
    + " AND NOT EXISTS(SELECT 1 FROM operations WHERE id=u.user_id||':'||?)",
  ...(id ? ["homework:" + id] : []), lower, date, key(date)];
}

export async function reminderCandidates(store, env, now) {
  if (!reminderTime(env, now)) return [];
  const owner = env.PERSONAL_HOMEWORK_REMINDERS === "owner" ? Number(env.ADMIN_USER_ID) : null;
  if (owner !== null && !reminderAllowed(env, owner)) return [];
  const date = tomorrow(now);
  if (owner !== null) return (await store.all(...eligible(env, date, owner))).map(row => row.user_id);
  // Ten recipients leave room for every retry. Resume in settings primary key order.
  const cursorKey = "reminders:cursor";
  const cursor = await store.setting(cursorKey, {});
  const current = cursor.date === date;
  if (current && cursor.resumeAt > now.getTime()) return [];
  const [query, ...params] = eligible(env, date, null);
  const rows = await store.all(query + " AND h.key>? ORDER BY h.key LIMIT 10",
    ...params, current ? cursor.after : "homework:");
  const full = rows.length === 10;
  await store.setSetting(cursorKey, { date, after: full ? "homework:" + rows.at(-1).user_id : "homework:",
    resumeAt: full ? 0 : now.getTime() + 10 * 60000 });
  return rows.map(row => row.user_id).filter(id => reminderAllowed(env, id));
}

const weekdays = ["на воскресенье","на понедельник","ко вторнику","на среду","на четверг","на пятницу","на субботу"];
const english = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
export function reminderMessage(tasks, user, date, url, branded) {
  const en = user.language === "en", day = new Date(date).getUTCDay();
  const attachment = themeIcon("attachment", branded);
  let text = themeIcon("homework", branded) + " <b>" + (en ? "Homework for " + english[day] : "ДЗ " + weekdays[day])
    + " · " + date.slice(8) + "." + date.slice(5,7) + "</b>";
  for (const task of tasks) {
    const block = homeworkBlock(task, en, false, attachment);
    if (text.length + block.length > 3950) {
      const excerpt = homeworkBlock(task, en, true, attachment);
      if (text.length + excerpt.length <= 3950) text += "\n\n" + excerpt;
      text += en ? "\n\nOpen the app for all assignments" : "\n\nВсе задания целиком — в приложении";
      break;
    }
    text += "\n\n" + block;
  }
  const button = themedButton(en ? "Open homework" : "Открыть ДЗ", { web_app: { url: url + "?homework=" + date } },
    "homework", { branded, style: "primary" });
  return { chat_id: user.user_id, text, parse_mode: "HTML", disable_notification: !user.sound, disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [[button]] } };
}

export async function sendReminder(store, client, env, id, now, clock = () => now.getTime()) {
  if (!reminderTime(env, now) || !reminderAllowed(env, id)) return;
  const date = tomorrow(now);
  const user = await store.first(...eligible(env, date, id, true));
  if (!user) return;
  const state = JSON.parse(user.value);
  const calendar = await homeworkTimetable(store, user.group_id, now, earliestHomework(state.items, user.group_id, now));
  const projected = projectHomework(normalizeHomework(state, user, calendar, now), user, calendar);
  const schedule = calendar.published.has(date) ? calendar.published.get(date) : plannedDay(calendar.plan, date);
  const tasks = orderedHomework(projected.items, schedule, user.group_id, date, true);
  if (!tasks.length) return;

  // No budget, lock or message intent until a real assignment survives projection.
  // Recheck the snapshot atomically on lease acquisition, including pending edits.
  const [query, ...args] = eligible(env, date, id);
  const admit = ["EXISTS(" + query + " AND u.epoch=? AND u.group_id=? AND u.sound=? AND u.last_api_at=? AND h.value=?)",
    ...args, user.epoch, user.group_id, user.sound, user.last_api_at, user.value];
  const budget = await store.budget(now, 1, { lane: "background", userWork: true });
  try {
    if (budget.mode !== "normal") return;
    let retry = false;
    const locked = await store.lock(id, clock(), async () => {
      if (!reminderTime(env, new Date(clock()))) return;
      const body = reminderMessage(tasks, user, date, miniAppMenuUrl(env, id), env.PERSONAL_BRANDED_MENU === "true");
      const outcome = await telegramOperation(store, client, user, key(date), "sendMessage", body, clock(), { clock });
      // Only pre-send contention can be retried. Once Telegram has been
      // contacted, the daily operation excludes this reminder on every pass.
      retry = Boolean(outcome.retryAt && !outcome.attempted);
    }, { admit });
    return !locked || retry;
  } finally { await store.flushBudget(now); }
}
