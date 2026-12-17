import { createHash } from "node:crypto";
import { previewAllowed } from "./miniapp-access.js";
import { groupKey, displayGroup, isGroupLabel } from "./catalog.js";
import { themedButton, themeIcon } from "../chat-theme.js";
import { assignmentDetails, hourName, subjectLabel } from "../../miniapp/app/subjects.js";
import { escapeHtml } from "../schedule/format.js";

const canonical = name => groupKey(displayGroup(name));
const slot = name => "thw-preview:" + createHash("sha256").update(name.toLowerCase()).digest("hex");

// Username-only preview entries need a verified Telegram ID for delivery.
// Keep only one current ID per configured name. Do not retain the username.
export async function rememberPreview(store, env, id, name) {
  if (env.MINIAPP_PREVIEW === "all" || !name || previewAllowed(env.MINIAPP_PREVIEW, id, null, env.ADMIN_USER_ID)
    || !previewAllowed(env.MINIAPP_PREVIEW, id, name, env.ADMIN_USER_ID)) return;
  await store.run("INSERT INTO settings(key,value) SELECT ?,? WHERE EXISTS "
    + "(SELECT 1 FROM privacy_accounts WHERE user_id=? AND deleting=0) "
    + "ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value<>excluded.value",
  slot(name), String(id), id);
}

export async function audience(store, env) {
  if (env.MINIAPP_PREVIEW === "all") return [];
  const ids = new Set(), keys = [];
  for (const raw of String(env.MINIAPP_PREVIEW ?? "").split(",")) {
    const name = raw.trim().toLowerCase().replace(/^@/u, "");
    if (name === "owner") ids.add(Number(env.ADMIN_USER_ID));
    else if (/^\d+$/u.test(name)) ids.add(Number(name));
    else if (name !== "off" && /^[a-z0-9_]{3,32}$/u.test(name)) keys.push(slot(name));
  }
  if (keys.length) for (const row of await store.all(
    "SELECT value FROM settings WHERE key IN (SELECT value FROM json_each(?))", JSON.stringify(keys))) ids.add(Number(row.value));
  return [...ids].filter(id => Number.isSafeInteger(id) && id > 0);
}

export async function noticeRecipients(store, env, author, group) {
  if (env.MINIAPP_PREVIEW === "all") {
    // Main verifies the approved author and excludes teacher accounts before delivery.
    if (!Number.isSafeInteger(author) || author <= 0 || !isGroupLabel(group)) return [];
    const key = canonical(group);
    const ids = key === "8СА" ? [key, "8СБА"] : [key];
    const labels = new Set([...ids, group, displayGroup(group)]);
    const catalog = await store.all("SELECT payload FROM catalog WHERE id IN (SELECT value FROM json_each(?))",
      JSON.stringify(ids));
    for (const row of catalog) {
      const entry = JSON.parse(row.payload);
      for (const label of [entry.id, entry.label, entry.displayName, ...entry.sourceLabels ?? []])
        if (typeof label === "string" && canonical(label) === key) labels.add(label);
    }
    const users = await store.all("SELECT user_id,language,sound,last_api_at,group_id FROM users INDEXED BY users_group_active "
      + "WHERE group_id IN (SELECT value FROM json_each(?)) AND paused=0 AND blocked=0 AND user_id<>? "
      + "AND NOT EXISTS (SELECT 1 FROM privacy_accounts WHERE user_id=users.user_id AND deleting=1)",
    JSON.stringify([...labels]), author);
    return users.filter(user => canonical(user.group_id) === key);
  }
  const preview = await audience(store, env);
  if (!preview.includes(author)) return [];
  const ids = preview.filter(id => id !== author);
  if (!ids.length || !isGroupLabel(group)) return [];
  // Keep the small preview list first. With IN, SQLite walks users_due for every active user.
  const users = await store.all("SELECT user_id,language,sound,last_api_at,group_id FROM json_each(?) AS preview "
    + "CROSS JOIN users WHERE users.user_id=preview.value AND blocked=0 AND paused=0 AND group_id IS NOT NULL AND NOT EXISTS "
    + "(SELECT 1 FROM privacy_accounts WHERE user_id=users.user_id AND deleting=1)", JSON.stringify(ids));
  return users.filter(user => canonical(user.group_id) === canonical(group));
}

export async function readTeacherItems(env, user) {
  if (!env.LEGACY || !user.group_id || !env.PERSONAL_SHARED_SECRET) return [];
  const response = await env.LEGACY.fetch("https://legacy.internal/internal/personal/teacher-homework", {
    method: "POST", headers: { authorization: "Bearer " + env.PERSONAL_SHARED_SECRET, "content-type": "application/json" },
    body: JSON.stringify({ userId: user.user_id, group: user.group_id }),
  });
  if (!response.ok) throw new Error("teacher homework unavailable");
  return (await response.json()).items;
}

export function assignmentText(item, en, branded, mergedIndex = -1, edited = false) {
  const date = new Date(item.date + "T12:00:00Z");
  const weekday = (en ? "Sun Mon Tue Wed Thu Fri Sat" : "вс пн вт ср чт пт сб").split(" ")[date.getUTCDay()];
  const month = (en ? "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec"
    : "января февраля марта апреля мая июня июля августа сентября октября ноября декабря").split(" ")[date.getUTCMonth()];
  const subject = escapeHtml(hourName(item.hour, en) ?? subjectLabel(item.subject));
  const title = themeIcon("homework", branded) + " <b>" + (edited ? (en ? "Homework updated" : "ДЗ изменено") : en ? "New homework" : "Новое ДЗ");
  const heading = item.hour ? themeIcon("homework", branded) + " <b>" + subject
    + (edited ? (en ? " · updated" : " · обновление") : "") + "</b>" : mergedIndex < 0 ? title + ": " + subject + "</b>"
    : (mergedIndex === 0 ? title + "</b>\n" : "") + "<b>" + subject + "</b>";
  const due = (item.hour ? (en ? "Date: " : "Дата: ") : (en ? "Due: " : "Срок: ")) + weekday + ", " + date.getUTCDate() + " " + month;
  const teacher = escapeHtml(item.teacher.replace(/(\p{Lu}\.)\s+(?=\p{Lu}\.)/gu, "$1"));
  return heading + "\n" + due + "\n" + (en ? "Teacher: " : "Преподаватель: ") + teacher
    + "\n<blockquote>" + escapeHtml(assignmentDetails(item, en)) + "</blockquote>";
}

export const noticeKeyboard = (url, en, branded) => ({ inline_keyboard: [[themedButton(
  en ? "Open in the app" : "Открыть в приложении", { web_app: { url } }, "app", { branded, plain: true, style: "primary" })]] });
