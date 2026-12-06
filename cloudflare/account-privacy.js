import { collectPersonalUpdate } from "../src/personal/update.js";
import { privacyVersion } from "../src/personal/privacy.js";
import { withStateLock } from "./d1-store.js";

export const privacyEnabled = env => env.PERSONAL_PRIVACY_V28 === "true";

export function collegeScheduleUrl(env) {
  const folder = env.DRIVE_FOLDER_ID;
  return /^[\w-]{15,120}$/u.test(folder ?? "") ? "https://drive.google.com/drive/folders/" + folder : null;
}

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

export function privacyPrompt(env, chatId, lang, command) {
  const en = lang === "en";
  const origin = env.WORKER_PUBLIC_ORIGIN?.replace(/\/$/u, "");
  const policy = origin && origin.startsWith("https://") ? `${origin}/app/?policy=1&lang=${lang}` : null;
  const college = collegeScheduleUrl(env);
  const text = en ? [
    "Unofficial МГМК timetable bot. The college publishes the official timetable",
    "The bot stores your Telegram ID, group, language and settings to show your timetable. It saves homework if you use it",
    "The bot runs on Telegram and Cloudflare outside Belarus. GitHub processes the college PDFs",
    "You can delete your data in Profile or with /delete",
    "If you’re under 16, ask your parents for permission",
  ] : [
    "Неофициальный бот расписания МГМК. Официальное расписание публикует колледж",
    "Бот хранит твой Telegram ID, группу, язык и настройки, чтобы показывать расписание. Если пользуешься ДЗ, бот сохраняет и его",
    "Бот работает в Telegram и Cloudflare за пределами Беларуси. GitHub обрабатывает PDF колледжа",
    "Удалить данные можно в Профиле или командой /delete",
    "Если тебе меньше 16, спроси разрешения у родителей",
  ];
  return response("sendMessage", { chat_id: chatId, text: text.join("\n\n"), disable_notification: true,
    reply_markup: { inline_keyboard: [
      ...(policy ? [[{ text: en ? "Privacy policy" : "Политика", url: policy }]] : []),
      [{ text: en ? "I agree" : "Согласен", callback_data: `privacy:agree:${privacyVersion}:${command}` }],
      ...(college ? [[{ text: en ? "Open the college timetable" : "Открыть расписание колледжа", url: college }]] : []),
    ] } });
}

export async function telegramPrivacy(env, update) {
  const callback = update.callback_query, message = callback?.message ?? update.message;
  const from = callback?.from ?? message?.from;
  if (message?.chat?.type !== "private" || !Number.isSafeInteger(from?.id) || from.id <= 0
    || from.is_bot || message.chat.id !== from.id) return {};
  const language = readLanguage(from);
  const en = language === "en";
  const command = !callback && /^\/(start|student|delete|teacher)(?:@\w+)?(?:\s|$)/iu.exec(message.text ?? "")?.[1]?.toLowerCase();
  const consent = /^privacy:agree:(\d{1,5}):(start|student|teacher)$/u.exec(callback?.data ?? "");
  const deleteConfirmed = callback?.data === "privacy:delete";
  if (command === "delete") return { stop: response("sendMessage", { chat_id: from.id,
    text: en ? "Delete your profile, settings and homework? Messages from the bot will stop" : "Удалить профиль, настройки и ДЗ? Бот перестанет присылать сообщения",
    reply_markup: { inline_keyboard: [[{ text: en ? "Delete my data" : "Удалить мои данные", callback_data: "privacy:delete" }]] } }) };
  if (deleteConfirmed) {
    const done = await accountRequest(env, "delete", { userId: from.id });
    return { stop: done?.deleted ? response("editMessageText", { chat_id: from.id, message_id: message.message_id,
      text: en ? "Your data was deleted. Open the Mini App to clear its cache on this phone" : "Твои данные удалены. Открой Mini App, чтобы очистить кеш на этом телефоне" })
      : response("answerCallbackQuery", { callback_query_id: callback.id, show_alert: true,
        text: en ? "Try deleting again in a minute" : "Попробуй удалить данные еще раз через минуту" }) };
  }
  const action = collectPersonalUpdate(update, Number(env.BOT_TOKEN?.split(":", 1)[0]));
  const teacherButton = callback?.data?.startsWith("teacher:");
  if (!action && !command && !consent && !teacherButton) return {};
  const teacher = env.TEACHERS_ENABLED === "true"
    && Boolean(await env.DB.prepare("SELECT 1 FROM teacher_users WHERE user_id=?").bind(from.id).first());
  const entry = Boolean(command);
  const status = await accountRequest(env, "entry", { userId: from.id, channel: "bot", entry,
    ...(consent && { accept: Number(consent[1]) }), legacy: teacher, lang: language });
  if (!status) return { stop: failed() };
  if (status.deleting) return { stop: Response.json({ ok: true }) };
  const notice = status.prompt ? privacyPrompt(env, from.id, status.lang, command || "start") : null;
  if (!status.allowed) return { stop: notice ?? (callback
    ? response("answerCallbackQuery", { callback_query_id: callback.id, text: en ? "Send /start first" : "Сначала отправь /start" })
    : Response.json({ ok: true })) };
  if (consent && !status.accepted) return { stop: response("answerCallbackQuery", { callback_query_id: callback.id }) };
  const start = consent && { update_id: update.update_id,
    message: { ...message, text: "/" + consent[2], from } };
  return { notice, update: start || update };
}

const prefix = (statement, key) => [statement, key + ":", key + ";"];

export async function deleteMainAccount(database, id) {
  const teacher = await database.prepare("SELECT teacher_id FROM teacher_users WHERE user_id=?").bind(id).first();
  const batch = async () => {
    const actor = String(id);
    const statements = [
      ["UPDATE announcement_reminder_parts SET members=(SELECT json_group_array(value) FROM json_each(members) WHERE CAST(value AS TEXT)<>?) "
        + "WHERE reminder_id IN (SELECT r.id FROM announcement_audience a JOIN announcement_reminders r ON r.request_id=a.request_id WHERE a.user_id=?)", actor, actor],
      ...["attention_members", "announcement_audience", "recruitment_members"].map(table => [`DELETE FROM ${table} WHERE user_id=?`, actor]),
      ...["attention_requests", "announcement_reminders", "recruitments", "event_reminders"].map(table =>
        [`UPDATE ${table} SET actor_id='0' WHERE actor_id=?`, actor]),
      ["DELETE FROM telegram_inbox WHERE json_extract(payload,'$.message.from.id')=?", id],
      ["DELETE FROM telegram_inbox WHERE json_extract(payload,'$.callback_query.from.id')=?", id],
      ["DELETE FROM runtime_locks WHERE name IN (?,?,?)", `ingress:${id}:10`, `ingress:${id}:60`, `ingress:album:${id}:60`],
    ];
    if (teacher) {
      const key = teacher.teacher_id;
      statements.push(
        ...["teacher_inbox", "teacher_publications", "teacher_notices"].map(table => [`DELETE FROM ${table} WHERE teacher_id=?`, key]),
        ...["view", "render"].map(type => prefix("DELETE FROM teacher_settings WHERE key>=? AND key<?", `${type}:${key}`)),
        ["DELETE FROM teacher_settings WHERE key=?", `maintenance:${key}`],
        ["DELETE FROM teacher_users WHERE user_id=?", id],
      );
    }
    await database.batch(statements.map(([sql, ...args]) => database.prepare(sql).bind(...args)));
  };
  // The teacher lane uses the same lease while it sends cards and writes receipts.
  return teacher ? (await withStateLock(database, batch, { name: `teacher:${teacher.teacher_id}`, leaseMs: 60000 })).acquired
    : (await batch(), true);
}
