import { TelegramClient } from "../src/telegram.js";
import { escapeHtml } from "../src/teachers.js";
import { themedButton, themeIcon } from "../src/chat-theme.js";
import { miniAppMenuUrl } from "../src/personal/miniapp-access.js";
import { displayGroup, groupKey } from "../src/personal/catalog.js";

// "Я преподаватель" for the preview accounts. One row per person in the
// existing key-value table teacher_settings (no migration): a request waits
// for the owner, who confirms or ignores it in the bot. The schedule itself
// comes from the student PDFs (Mini App directory), not from the pilot seats.
const rowKey = id => "apply:" + id;
const text = (value, max) => typeof value === "string" ? value.normalize("NFC").replace(/[\u0000-\u001f\u007f]/gu, "").trim().slice(0, max) : "";
const canonical = group => groupKey(displayGroup(group));

// Short fingerprint of what the owner was shown. Any change to the request
// (another teacher, curator group or a resubmission) gives a new value.
export function applicationVersion(item) {
  const source = [item?.key, item?.curator ?? "", item?.at].join("|");
  let value = 2166136261;
  for (let i = 0; i < source.length; i++) value = Math.imul(value ^ source.charCodeAt(i), 16777619);
  return (value >>> 0).toString(36);
}

export async function teacherApplication(db, id) {
  const row = await db.prepare("SELECT value FROM teacher_settings WHERE key=?").bind(rowKey(id)).first();
  try { return row ? JSON.parse(row.value) : null; } catch { return null; }
}

// What the Mini App needs: status and the chosen teacher.
export const applicationView = item => item && { status: item.status, key: item.key, label: item.label, curator: item.curator ?? null };

function client(env) {
  return new TelegramClient({ token: env.BOT_TOKEN, timeoutMs: 8000, abortSignal: AbortSignal.timeout(20000) });
}
const appUrl = (env, id) => miniAppMenuUrl({ ...env, MINIAPP_URL: env.WORKER_PUBLIC_ORIGIN?.replace(/\/$/u, "") + "/app/" }, id);

function ownerText(item, decided) {
  const name = escapeHtml(item.first || "профиль");
  const who = '<a href="tg://user?id=' + item.userId + '">' + name + "</a>" + (item.username ? " · @" + escapeHtml(item.username) : "");
  const lines = [themeIcon("group", item.branded) + " <b>Заявка преподавателя</b>",
    escapeHtml(item.label) + (item.curator ? " · куратор " + escapeHtml(item.curator) : ""),
    "Ключ в расписании: " + escapeHtml(item.key), "Профиль: " + who];
  if (decided === "approved") lines.push("", "Подтверждено. Человеку ушло одно сообщение");
  if (decided === "ignored") lines.push("", "Скрыто. У человека остается «на проверке»");
  return lines.join("\n");
}

function applicantText(item) {
  return [themeIcon("completed", item.branded) + " <b>Заявка отправлена</b>", escapeHtml(item.label),
    item.curator ? "Куратор группы " + escapeHtml(item.curator) : "Без кураторской группы",
    "", "Владелец проверит профиль, бот напишет сюда"].join("\n");
}

// Only the request that actually changed the row may send notifications.
// The client names a teacher and a group; the name the owner sees, the key that
// grants rights and the curator group all come from the server's directory.
export async function applyTeacher(env, id, user, input, directory) {
  const requested = text(input?.key, 120), wanted = text(input?.curator, 20) || null;
  if (!requested || typeof directory !== "function") return { ok: false, status: 400 };
  let teachers, groups;
  try { [teachers, groups] = await Promise.all([directory("teacher"), wanted ? directory("group") : []]); }
  catch { return { ok: false, status: 503 }; }
  const found = Array.isArray(teachers) && teachers.find(item => item?.id === requested && typeof item.label === "string");
  const group = wanted && Array.isArray(groups)
    && groups.find(item => typeof item?.label === "string" && canonical(item.label) === canonical(wanted));
  if (!found || (wanted && !group)) return { ok: false, status: 400 };
  const key = found.id, label = text(found.label, 80), curator = group ? text(group.label, 20) : null;
  if (!label) return { ok: false, status: 400 };
  const branded = env.TEACHER_BRANDED_MENU === "true";
  const item = { status: "pending", key, label, curator, userId: id, username: user?.username ?? null,
    first: text(user?.first_name, 64), at: new Date().toISOString(), branded };
  const saved = await env.DB.prepare("INSERT INTO teacher_settings(key,value) VALUES(?,?) "
    + "ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE json_extract(value,'$.status')='pending' "
    + "AND (json_extract(value,'$.key') IS NOT ? OR json_extract(value,'$.label') IS NOT ? OR json_extract(value,'$.curator') IS NOT ?)")
    .bind(rowKey(id), JSON.stringify(item), key, label, curator).run();
  if (!saved.meta.changes) return { ok: true, item: await teacherApplication(env.DB, id) };
  const telegram = client(env);
  // One failure must not block the other recipient or invite an ambiguous retry.
  await Promise.allSettled([
    telegram.call("sendMessage", { chat_id: Number(env.ADMIN_USER_ID), text: ownerText(item), parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: [[themedButton("Подтвердить", { callback_data: "tapply:ok:" + id + ":" + applicationVersion(item) }, "completed", { branded, plain: true }),
        themedButton("Игнорировать", { callback_data: "tapply:no:" + id }, "paused", { branded, plain: true })]] } }),
    telegram.call("sendMessage", { chat_id: id, text: applicantText(item), parse_mode: "HTML" }),
  ]);
  return { ok: true, item };
}

// The owner's tap in the bot. Only the owner, only in the private chat.
export async function decideTeacher(env, tap) {
  const match = /^tapply:(ok|no):(\d{1,15})(?::([0-9a-z]{1,8}))?$/u.exec(tap?.data ?? "");
  if (!match || String(tap.from?.id) !== String(env.ADMIN_USER_ID) || tap.message?.chat?.id !== tap.from.id) return null;
  const id = Number(match[2]);
  const row = await env.DB.prepare("SELECT value FROM teacher_settings WHERE key=?").bind(rowKey(id)).first();
  let item = null;
  try { item = row ? JSON.parse(row.value) : null; } catch { /* A broken row is treated as missing. */ }
  const answer = message => ({ method: "answerCallbackQuery", callback_query_id: tap.id, text: message });
  if (!item) return answer("Заявка не найдена");
  // Approve exactly the request shown in this message, never a later edit.
  if (match[1] === "ok" && item.status !== "approved" && match[3] !== applicationVersion(item))
    return answer("Заявка изменилась. Подтвердите ее в новом сообщении");
  const telegram = client(env);
  if (match[1] === "no") {
    await telegram.call("editMessageText", { chat_id: tap.message.chat.id, message_id: tap.message.message_id, text: ownerText(item, "ignored"), parse_mode: "HTML" }).catch(() => {});
    return answer("Скрыто");
  }
  if (item.status !== "approved") {
    // One confirmed account per teacher. Applications are few, a key-range read.
    const taken = await env.DB.prepare("SELECT key FROM teacher_settings WHERE key>='apply:' AND key<'apply;' AND key<>? "
      + "AND json_extract(value,'$.status')='approved' AND json_extract(value,'$.key')=? LIMIT 1").bind(rowKey(id), item.key).first();
    if (taken) return answer("У этого преподавателя уже есть подтвержденный аккаунт");
    item.status = "approved"; item.approvedAt = new Date().toISOString();
    const saved = await env.DB.prepare("UPDATE teacher_settings SET value=? WHERE key=? AND value=?")
      .bind(JSON.stringify(item), rowKey(id), row.value).run();
    if (!saved.meta.changes) return answer("Заявка изменилась. Подтвердите ее в новом сообщении");
    const url = appUrl(env, id);
    await telegram.call("sendMessage", { chat_id: id, parse_mode: "HTML",
      text: themeIcon("completed", item.branded) + " <b>Готово, вы преподаватель в МГМК</b>\n"
        + "Ваши уроки с группами и кабинетами — в приложении. Там же неделя, окна и ваши группы",
      ...(url && { reply_markup: { inline_keyboard: [[themedButton("Открыть приложение", { web_app: { url } }, "app", { branded: item.branded, plain: true })]] } }) }).catch(() => {});
  }
  await telegram.call("editMessageText", { chat_id: tap.message.chat.id, message_id: tap.message.message_id, text: ownerText(item, "approved"), parse_mode: "HTML" }).catch(() => {});
  return answer("Подтверждено");
}
