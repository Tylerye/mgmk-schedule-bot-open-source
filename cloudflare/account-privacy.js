import { collectPersonalUpdate } from "../src/personal/update.js";
import { privacyVersion } from "../src/personal/privacy.js";
import { withStateLock } from "./d1-store.js";
import { eraseTeacherData } from "./teacher-homework.js";
import { themedButton, themeIcon } from "../src/chat-theme.js";
import { legalWords } from "../miniapp/app/legal.js";

export async function accountRequest(env, action, input) {
  if (!env.PERSONAL || !env.PERSONAL_SHARED_SECRET) return null;
  const result = await env.PERSONAL.fetch("https://personal.internal/privacy/" + action, {
    method: "POST", headers: { authorization: `Bearer ${env.PERSONAL_SHARED_SECRET}`, "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  return result.ok ? result.json() : null;
}

const response = (method, fields) => Response.json({ method, ...fields });
const failed = () => Response.json({ ok: false }, { status: 503 });
const readLanguage = user => user?.language_code?.startsWith("en") ? "en" : "ru";
const deletionReplies = new Map();
const empty = () => Response.json({ ok: true });

export function deletionReply(callback, from, now = Date.now()) {
  const previous = deletionReplies.get(from.id);
  if (previous != null && now - previous < 60000) {
    return callback ? response("answerCallbackQuery", { callback_query_id: callback.id }) : empty();
  }
  deletionReplies.delete(from.id);
  if (deletionReplies.size >= 1024) deletionReplies.delete(deletionReplies.keys().next().value);
  deletionReplies.set(from.id, now);
  const text = readLanguage(from) === "en" ? "I’m deleting your data. Give me a couple of minutes" : "Удаляю твои данные, пару минут";
  return callback ? response("answerCallbackQuery", { callback_query_id: callback.id, text })
    : response("sendMessage", { chat_id: from.id, text, disable_notification: true });
}

export function privacyPrompt(env, chatId, lang, command) {
  const copy = legalWords(lang);
  const origin = env.WORKER_PUBLIC_ORIGIN?.replace(/\/$/u, "");
  const policy = origin && origin.startsWith("https://") ? `${origin}/app/?policy=1&lang=${lang}` : null;
  const branded = env.TEACHER_BRANDED_MENU === "true";
  const icon = key => themeIcon(key, branded) + " ";
  const lines = lang === "en" ? [
    icon("group") + "For your timetable I save your Telegram ID, group, language and settings",
    icon("homework") + "If you use homework, I also save tasks and file links",
    icon("github") + "Telegram and Cloudflare run the bot outside Belarus. GitHub processes timetable PDFs there too",
    icon("settings") + "Delete your data in Profile settings or with /delete",
    "<i>Tap “I agree” to get started</i>",
  ] : [
    icon("group") + "Для расписания запомню твой Telegram ID, группу, язык и настройки",
    icon("homework") + "Для ДЗ сохраню задания и ссылки на файлы",
    icon("github") + "Бот работает в Telegram и Cloudflare за пределами Беларуси. Там же GitHub разбирает PDF расписания",
    icon("settings") + "Удалить данные можно в настройках профиля или командой /delete",
    "<i>Жми «Согласен», и начнем</i>",
  ];
  const title = themeIcon("privacy", branded) + " <b>" + copy.about + "</b>";
  return response("sendMessage", { chat_id: chatId, parse_mode: "HTML", text: [title, lines.slice(0, 2).join("\n"), ...lines.slice(2)].join("\n\n"),
    disable_notification: true, reply_markup: { inline_keyboard: [
      ...(policy ? [[themedButton(copy.privacy.title, { url: policy }, "privacy", { branded })]] : []),
      [themedButton(copy.agree, { callback_data: `privacy:agree:${privacyVersion}:${command}` }, "completed", { branded, style: "primary" })],
    ] } });
}

// /delete: what goes away, what stays in the chat, one red button.
function deletePrompt(env, language) {
  const branded = env.TEACHER_BRANDED_MENU === "true", en = language === "en";
  const copy = legalWords(language);
  const text = themeIcon("privacy", branded) + (en
    ? " <b>Delete your data?</b>\n\nI’ll delete your profile, group, settings and homework\nThe bot will stop sending you the timetable"
      + "\n\n<i>Messages in this chat stay. You can delete them in Telegram</i>"
    : " <b>Удалить твои данные?</b>\n\nУдалю профиль, группу, настройки и ДЗ\nБот перестанет присылать расписание"
      + "\n\n<i>Сообщения в этом чате останутся, их можно удалить в Telegram</i>");
  return { text, parse_mode: "HTML", reply_markup: { inline_keyboard: [[
    themedButton(copy.remove, { callback_data: "privacy:delete" }, "privacy", { branded, style: "danger" })]] } };
}

export async function telegramPrivacy(env, update, { teacher: enrolled, deferCallbacks = false } = {}) {
  const callback = update.callback_query, message = callback?.message ?? update.message;
  const from = callback?.from ?? message?.from;
  if (message?.chat?.type !== "private" || !Number.isSafeInteger(from?.id) || from.id <= 0
    || from.is_bot || message.chat.id !== from.id) return {};
  const language = readLanguage(from);
  const en = language === "en";
  const command = !callback && /^\/(start|student|app|delete|teacher)(?:@\w+)?(?:\s|$)/iu.exec(message.text ?? "")?.[1]?.toLowerCase();
  const consent = /^privacy:agree:(\d{1,5}):(start|student|app|teacher)$/u.exec(callback?.data ?? "");
  const deleteConfirmed = callback?.data === "privacy:delete";
  const missing = en ? "There’s no data to delete" : "Данных для удаления нет";
  if (command === "delete") {
    const status = await accountRequest(env, "delete-status", { userId: from.id });
    if (!status) return { stop: failed() };
    if (status.deleting) return { stop: deletionReply(null, from) };
    return { stop: response("sendMessage", { chat_id: from.id, ...(status.missing ? { text: missing } : deletePrompt(env, language)) }) };
  }
  if (deleteConfirmed) {
    const done = await accountRequest(env, "delete", { userId: from.id, messageId: message.message_id, lang: language });
    if (done?.deleting) return { stop: deletionReply(callback, from) };
    return { stop: response("answerCallbackQuery", { callback_query_id: callback.id,
      ...(done?.missing ? { text: missing }
        : !done || done.busy ? { text: en ? "Try deleting again in a minute" : "Попробуй удалить данные еще раз через минуту" } : {}) }) };
  }
  const action = collectPersonalUpdate(update, Number(env.BOT_TOKEN?.split(":", 1)[0]));
  const teacherButton = callback?.data?.startsWith("teacher:");
  if (!action && !command && !consent && !teacherButton) return {};
  const teacher = env.TEACHERS_ENABLED === "true"
    && (enrolled ?? Boolean(await env.DB.prepare("SELECT 1 FROM teacher_users WHERE user_id=?").bind(from.id).first()));
  if (deferCallbacks && callback && action && !teacher && !teacherButton) return { teacher, deferPrivacy: true };
  const entry = Boolean(command);
  const status = await accountRequest(env, "entry", { userId: from.id, channel: "bot", entry,
    ...(consent && { accept: Number(consent[1]) }), legacy: teacher, lang: language });
  if (!status) return { stop: failed() };
  if (status.deleting) return { stop: deletionReply(callback, from) };
  const notice = status.prompt ? privacyPrompt(env, from.id, status.lang, command || "start") : null;
  if (!status.allowed) return { stop: notice ?? (callback
    ? response("answerCallbackQuery", { callback_query_id: callback.id, text: en ? "Send /start first" : "Сначала отправь /start" })
    : Response.json({ ok: true })) };
  if (consent && !status.accepted) return { stop: response("answerCallbackQuery", { callback_query_id: callback.id }) };
  const start = consent && { update_id: update.update_id,
    message: { ...message, text: "/" + consent[2], from } };
  return { notice, update: start || update, teacher };
}

const prefix = (statement, key) => [statement, key + ":", key + ";"];

export async function deleteMainAccount(database, id) {
  const teacher = await database.prepare("SELECT teacher_id FROM teacher_users WHERE user_id=?").bind(id).first();
  const batch = async () => {
    await eraseTeacherData(database, id);
    const actor = String(id);
    const statements = [
      ["UPDATE announcement_reminder_parts SET members=(SELECT json_group_array(value) FROM json_each(members) WHERE CAST(value AS TEXT)<>?) "
        + "WHERE reminder_id IN (SELECT r.id FROM announcement_audience a JOIN announcement_reminders r ON r.request_id=a.request_id WHERE a.user_id=?)", actor, actor],
      ...["attention_members", "announcement_audience", "recruitment_members"].map(table => [`DELETE FROM ${table} WHERE user_id=?`, actor]),
      ...["attention_requests", "announcement_reminders", "recruitments", "event_reminders"].map(table =>
        [`UPDATE ${table} SET actor_id='0' WHERE actor_id=?`, actor]),
      ["DELETE FROM runtime_locks WHERE name IN (?,?,?)", `ingress:${id}:10`, `ingress:${id}:60`, `ingress:album:${id}:60`],
    ];
    if (teacher) {
      const key = teacher.teacher_id;
      statements.push(
        ...["teacher_inbox", "teacher_publications", "teacher_notices"].map(table => [`DELETE FROM ${table} WHERE teacher_id=?`, key]),
        ...["view", "render"].map(type => prefix("DELETE FROM teacher_settings WHERE key>=? AND key<?", `${type}:${key}`)),
        ["DELETE FROM teacher_settings WHERE key=?", `maintenance:${key}`],
        prefix("DELETE FROM teacher_settings WHERE key>=? AND key<?", `commands-v2:${key}`),
        ["DELETE FROM teacher_users WHERE user_id=?", id],
      );
    }
    await database.batch(statements.map(([sql, ...args]) => database.prepare(sql).bind(...args)));
  };
  // The teacher lane uses the same lease while it sends cards and writes receipts.
  return teacher ? (await withStateLock(database, batch, { name: `teacher:${teacher.teacher_id}`, leaseMs: 60000 })).acquired
    : (await batch(), true);
}
