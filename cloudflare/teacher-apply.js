import { AUTHOR_CONTACT } from "../miniapp/app/legal.js";
import { TelegramClient } from "../src/telegram.js";
import { escapeHtml } from "../src/teachers.js";
import { themedButton, themeIcon } from "../src/chat-theme.js";
import { miniAppMenuUrl } from "../src/personal/miniapp-access.js";
import { displayGroup, groupKey } from "../src/personal/catalog.js";

// "Я преподаватель" for the preview accounts. One row per person in the
// existing key-value table teacher_settings (no migration): a request waits
// for the owner, who confirms or rejects it in the bot. The schedule itself
// comes from the student PDFs (Mini App directory), not from the pilot seats.
const rowKey = id => "apply:" + id;
const text = (value, max) => typeof value === "string" ? value.normalize("NFC").replace(/[\u0000-\u001f\u007f]/gu, "").trim().slice(0, max) : "";
const canonical = group => groupKey(displayGroup(group));

// Short fingerprint of what the owner was shown. Any change to the request
// (another teacher, curator group or a resubmission) gives a new value.
export function applicationVersion(item) {
  const source = [item?.key, item?.curator ?? "", item?.at, ...(item?.nonce ? [item.nonce] : [])].join("|");
  let value = 2166136261;
  for (let i = 0; i < source.length; i++) value = Math.imul(value ^ source.charCodeAt(i), 16777619);
  return (value >>> 0).toString(36);
}

export async function applicationGeneration(db) {
  return (await db.prepare("SELECT value FROM teacher_settings WHERE key=?").bind("application-generation").first())?.value ?? null;
}

export async function teacherApplication(db, id) {
  const row = await db.prepare("SELECT value FROM teacher_settings WHERE key=?").bind(rowKey(id)).first();
  try { return row ? JSON.parse(row.value) : null; } catch { return null; }
}

// What the Mini App needs: status and the chosen teacher.
export const applicationView = item => item && { status: item.status, key: item.key, label: item.label, curator: item.curator ?? null,
  ...(item.curatorRequest && { curatorRequest: { group: item.curatorRequest.group, status: item.curatorRequest.status } }),
  ...(item.status === "rejected" && { retryVersion: applicationVersion(item), retryAfter: (item.owner?.notifiedAt ?? 0) + 600000 }) };

function client(env) {
  return new TelegramClient({ token: env.BOT_TOKEN, timeoutMs: 8000, abortSignal: AbortSignal.timeout(20000) });
}
const appUrl = (env, id) => miniAppMenuUrl({ ...env, MINIAPP_URL: env.WORKER_PUBLIC_ORIGIN?.replace(/\/$/u, "") + "/app/" }, id);

function curatorMessage(env, item, decision) {
  const request = item.curatorRequest;
  const branded = env.TEACHER_BRANDED_MENU === "true";
  const suffix = item.userId + ":" + request.version;
  const text = themeIcon("group", branded) + " <b>Заявка на кураторство</b>\n"
    + escapeHtml(item.label) + " · " + escapeHtml(request.group)
    + (decision ? "\n\n" + decision : "");
  return { chat_id: Number(env.ADMIN_USER_ID), text, parse_mode: "HTML",
    reply_markup: { inline_keyboard: decision ? [] : [[
      themedButton("Подтвердить", { callback_data: "tapply:curator-ok:" + suffix }, "completed", { branded, plain: true }),
      themedButton("Отказать", { callback_data: "tapply:curator-reject:" + suffix }, "paused", { branded, plain: true }),
    ]] } };
}

export async function changeCurator(env, id, input, directory, generation) {
  const removing = input.op === "curator-remove";
  const wanted = removing ? null : text(input.curator, 20);
  if (!removing && !wanted) return { ok: false, status: 400 };
  const row = await env.DB.prepare("SELECT value FROM teacher_settings WHERE key=?").bind(rowKey(id)).first();
  const item = row && JSON.parse(row.value);
  if (item?.status !== "approved" || (item.userId != null && item.userId !== id)) return { ok: false, status: 403 };
  const previous = item.curatorRequest;
  if (!removing && previous?.status === "pending") return { ok: false, status: 409 };
  if (!removing && canonical(item.curator ?? "") === canonical(wanted)) return { ok: true };
  if (removing && !item.curator && !previous) return { ok: true };
  if (!removing && previous?.at > Date.now() - 600000) return { ok: false, status: 429 };
  if (removing) {
    item.curator = null;
    delete item.curatorRequest;
  } else {
    let groups;
    try { groups = await directory("group"); } catch { return { ok: false, status: 503 }; }
    const group = Array.isArray(groups) && groups.find(g => typeof g?.label === "string" && canonical(g.label) === canonical(wanted));
    if (!group) return { ok: false, status: 400 };
    item.userId ??= id;
    item.curatorRequest = { group: group.label, status: "pending", at: Date.now(),
      version: crypto.randomUUID().slice(0, 8) };
  }
  const saved = await env.DB.prepare("UPDATE teacher_settings SET value=? WHERE key=? AND value IS ? "
    + "AND (SELECT value FROM teacher_settings WHERE key='application-generation') IS ?")
    .bind(JSON.stringify(item), rowKey(id), row.value, generation).run();
  if (!saved.meta.changes) return { ok: false, status: 409 };
  if (!removing) await notifyTelegram(client(env), "sendMessage", curatorMessage(env, item));
  return { ok: true };
}

function ownerText(item, decided) {
  const name = escapeHtml(item.first || "профиль");
  const who = '<a href="tg://user?id=' + item.userId + '">' + name + "</a>" + (item.username ? " · @" + escapeHtml(item.username) : "");
  const lines = [themeIcon("group", item.branded) + " <b>Заявка преподавателя</b>",
    escapeHtml(item.label) + (item.curator ? " · куратор " + escapeHtml(item.curator) : ""),
    "Ключ в расписании: " + escapeHtml(item.key), "Профиль: " + who];
  if (decided === "approved") lines.push("", "Подтверждено");
  if (decided === "rejected") lines.push("", "В заявке отказано");
  return lines.join("\n");
}

function applicantText(item) {
  return [themeIcon("completed", item.branded) + " <b>Заявка отправлена</b>", escapeHtml(item.label),
    item.curator ? "Куратор группы " + escapeHtml(item.curator) : "Без кураторской группы",
    "", "Статус заявки можно посмотреть в приложении"].join("\n");
}

// Only the request that actually changed the row may send notifications.
// The client names a teacher and a group; the name the owner sees, the key that
// grants rights and the curator group all come from the server's directory.
export async function applyTeacher(env, id, user, input, directory, generation) {
  if (generation === undefined) generation = await applicationGeneration(env.DB);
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
  const identity = { key, label, curator, userId: id, username: user?.username ?? null,
    first: text(user?.first_name, 64), branded };
  // Claim the notification before the network call. Losing the response must
  // never turn an ambiguous attempt into a second send.
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await env.DB.prepare("SELECT value FROM teacher_settings WHERE key=?").bind(rowKey(id)).first();
    const old = row && JSON.parse(row.value);
    const now = Date.now();
    // Only a form opened from this rejection may start a fresh request.
    // Never replay a retry after deletion, another decision or a competing edit.
    const retry = old?.status === "rejected";
    if (input.retryVersion != null && (!retry || input.retryVersion !== applicationVersion(old))) return { ok: false, status: 409 };
    if (retry && !input.retryVersion) return { ok: false, status: 409 };
    if (retry && now < applicationView(old).retryAfter) return { ok: false, status: 429 };
    if (old && !retry && old.status !== "pending") return { ok: true, item: old };
    const changed = retry || old?.key !== key || old.label !== label || old.curator !== curator;
    const item = changed ? { ...identity, status: "pending", at: new Date(now).toISOString(),
      nonce: crypto.randomUUID(), owner: old?.owner, applicantResult: "unknown" } : old;
    const notify = !item.owner || item.owner.result === "rejected"
      || (item.owner.version !== applicationVersion(item) && now - item.owner.notifiedAt >= 600000);
    const receipt = changed || item.applicantResult === "rejected";
    if (!notify && !receipt) return { ok: true, item };
    if (notify) item.owner = { version: applicationVersion(item), notifiedAt: now, ownerNotified: false,
      attempt: crypto.randomUUID(), result: "unknown" };
    if (receipt) item.applicantResult = "unknown";
    const saved = await env.DB.prepare("INSERT INTO teacher_settings(key,value) SELECT ?,? "
      + "WHERE (SELECT value FROM teacher_settings WHERE key='application-generation') IS ? "
      + "ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value IS ?")
      .bind(rowKey(id), JSON.stringify(item), generation, row?.value ?? null).run();
    if (!saved.meta.changes) {
      if (await applicationGeneration(env.DB) !== generation) break;
      continue;
    }
    const telegram = client(env);
    const [ownerResult, applicantResult] = await Promise.all([
      notify && notifyTelegram(telegram, "sendMessage", ownerMessage(env, item)),
      receipt && notifyTelegram(telegram, "sendMessage", { chat_id: id, text: applicantText(item), parse_mode: "HTML" }),
    ]);
    // An edit can supersede the application while the owner request is in
    // flight. Keep its throttle, but never attach an old applicant receipt.
    if (notify) {
      item.owner.result = ownerResult;
      item.owner.ownerNotified = ownerResult === "sent";
      await env.DB.prepare("UPDATE teacher_settings SET value=json_set(value,'$.owner',json(?)) "
        + "WHERE key=? AND json_extract(value,'$.owner.attempt')=?")
        .bind(JSON.stringify(item.owner), rowKey(id), item.owner.attempt).run();
    }
    if (receipt) {
      item.applicantResult = applicantResult;
      await recordResult(env.DB, id, item, "applicantResult", applicantResult);
    }
    return { ok: true, item };
  }
  return { ok: false, status: 409 };
}

function ownerMessage(env, item) {
  const branded = item.branded, suffix = item.userId + ":" + applicationVersion(item);
  return { chat_id: Number(env.ADMIN_USER_ID), text: ownerText(item), parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [[
      themedButton("Подтвердить", { callback_data: "tapply:ok:" + suffix }, "completed", { branded, plain: true }),
      themedButton("Отказать", { callback_data: "tapply:reject:" + suffix }, "paused", { branded, plain: true }),
    ]] } };
}

async function notifyTelegram(telegram, method, body) {
  try { await telegram.call(method, body); return "sent"; }
  catch (error) { return error.apiRejected ? "rejected" : "unknown"; }
}

function recordResult(db, id, item, field, result) {
  return db.prepare("UPDATE teacher_settings SET value=json_set(value,?,?) WHERE key=? "
    + "AND json_extract(value,'$.nonce') IS ? AND json_extract(value,'$.at') IS ?")
    .bind("$." + field, result, rowKey(id), item.nonce ?? null, item.at ?? null).run();
}

// Include old hidden requests. Opening a page or a card never decides it.
async function pendingPage(env, after = "") {
  const { results } = await env.DB.prepare("SELECT key,value FROM teacher_settings WHERE key>? AND key<'apply;' "
    + "AND (json_extract(value,'$.status')='pending' OR (json_extract(value,'$.status')='approved' "
    + "AND json_extract(value,'$.curatorRequest.status')='pending')) ORDER BY key LIMIT 9").bind(rowKey(after)).all();
  const style = { branded: env.TEACHER_BRANDED_MENU === "true", plain: true };
  const rows = results.slice(0, 8).map(({ key, value }) => {
    const item = JSON.parse(value);
    const label = item.curatorRequest?.status === "pending" ? item.label + " · кураторство" : item.label;
    return [themedButton(label, { callback_data: "tapply:view:" + key.slice(6) }, "group", style)];
  });
  if (results.length > 8) rows.push([themedButton("Дальше", { callback_data: "tapply:list:" + results[7].key.slice(6) }, "next", style)]);
  return { chat_id: Number(env.ADMIN_USER_ID), text: rows.length ? "Заявки преподавателей · выберите заявку" : "Нет заявок на проверке",
    ...(rows.length && { reply_markup: { inline_keyboard: rows } }) };
}

export async function pendingTeachers(env, message) {
  if (!/^\/applications(?:@\w+)?$/iu.test(message?.text?.trim() ?? "") || message.chat?.type !== "private"
    || !Number.isSafeInteger(message.from?.id) || message.from.is_bot || message.sender_chat
    || message.chat.id !== message.from.id || String(message.from.id) !== String(env.ADMIN_USER_ID)) return null;
  return { method: "sendMessage", ...(await pendingPage(env)) };
}

// The owner's tap in the bot. Only the owner, only in the private chat.
export async function decideTeacher(env, tap, onApproved) {
  const match = /^tapply:(ok|no|reject|view|list|curator-ok|curator-reject):(\d{1,15})(?::([0-9a-z]{1,8}))?$/u.exec(tap?.data ?? "");
  if (!match || !Number.isSafeInteger(tap.from?.id) || tap.from.is_bot || String(tap.from.id) !== String(env.ADMIN_USER_ID)
    || tap.message?.chat?.id !== tap.from.id || (tap.message.chat.type && tap.message.chat.type !== "private")) return null;
  const id = Number(match[2]);
  const answer = message => ({ method: "answerCallbackQuery", callback_query_id: tap.id, text: message });
  const telegram = client(env);
  const show = async body => answer(await notifyTelegram(telegram, "editMessageText",
    { ...body, message_id: tap.message.message_id }) === "sent" ? "" : "Откройте /applications еще раз");
  if (match[1] === "list") return show(await pendingPage(env, match[2]));
  const row = await env.DB.prepare("SELECT value FROM teacher_settings WHERE key=?").bind(rowKey(id)).first();
  let item = null;
  try { item = row ? JSON.parse(row.value) : null; } catch { /* A broken row is treated as missing. */ }
  if (!item || item.userId !== id) return answer("Заявка не найдена");
  const stale = () => answer("Заявка изменилась. Проверьте ее еще раз");
  const curator = item.status === "approved" && item.curatorRequest?.status === "pending";
  if (match[1] === "view" && curator) return show(curatorMessage(env, item));
  if (match[1].startsWith("curator-")) {
    if (!curator || match[3] !== item.curatorRequest.version) return stale();
    const approved = match[1] === "curator-ok";
    if (approved) {
      item.curator = item.curatorRequest.group;
    } else item.curatorRequest.status = "rejected";
    const body = curatorMessage(env, item, approved ? "Подтверждено" : "В заявке отказано");
    if (approved) delete item.curatorRequest;
    const saved = await env.DB.prepare("UPDATE teacher_settings SET value=? WHERE key=? AND value IS ?")
      .bind(JSON.stringify(item), rowKey(id), row.value).run();
    return saved.meta.changes ? show(body) : stale();
  }
  if (match[1] === "view") return item.status === "pending" ? show(ownerMessage(env, item)) : stale();
  if (match[3] !== applicationVersion(item)) {
    // A throttled edit may have no newer message. A stale approval may
    // refresh the owner's buttons, but can never approve the changed data.
    if (match[1] === "ok" && match[3] && item.status === "pending") {
      const result = await notifyTelegram(telegram, "editMessageText",
        { ...ownerMessage(env, item), message_id: tap.message.message_id });
      await recordResult(env.DB, id, item, "refreshResult", result);
    }
    return stale();
  }
  const close = async decision => {
    const result = await notifyTelegram(telegram, "editMessageText", { chat_id: tap.message.chat.id,
      message_id: tap.message.message_id, text: ownerText(item, decision), parse_mode: "HTML" });
    await recordResult(env.DB, id, item, "decisionResult", result);
    return result;
  };
  // Old messages still say "Ignore". Never turn those taps into a rejection.
  if (match[1] === "no") return item.status === "pending" ? show(ownerMessage(env, item)) : stale();
  if (match[1] === "reject") {
    if (item.status !== "pending") return stale();
    const saved = await env.DB.prepare("UPDATE teacher_settings SET value=json_set(value,'$.status','rejected','$.rejectedAt',?,'$.rejectionResult','unknown') "
      + "WHERE key=? AND json_extract(value,'$.status')='pending' AND json_extract(value,'$.nonce') IS ? "
      + "AND json_extract(value,'$.at') IS ? AND json_extract(value,'$.key')=? AND json_extract(value,'$.curator') IS ?")
      .bind(new Date().toISOString(), rowKey(id), item.nonce ?? null, item.at ?? null, item.key, item.curator ?? null).run();
    if (!saved.meta.changes) return stale();
    // Only the winner of the conditional update may send. A lost response
    // stays unknown even if the owner taps again or Telegram replays the update.
    const notification = await notifyTelegram(telegram, "sendMessage", { chat_id: id, parse_mode: "HTML",
      text: '<b>Заявку не подтвердили</b>\nЕсли есть вопросы, <a href="https://t.me/' + AUTHOR_CONTACT + '">напишите автору</a>' });
    await recordResult(env.DB, id, item, "rejectionResult", notification);
    if (notification !== "sent") {
      await close("rejected");
      return answer("Отказ сохранен. Доставка уведомления не подтверждена");
    }
    return answer(await close("rejected") === "sent" ? "В заявке отказано" : "Отказ сохранен, сообщение не обновилось");
  }
  if (item.status === "pending") {
    const unique = "SELECT 1 FROM teacher_settings WHERE key>='apply:' AND key<'apply;' AND key<>? "
      + "AND json_extract(value,'$.status')='approved' AND json_extract(value,'$.key')=? LIMIT 1";
    item.approvedAt = new Date().toISOString();
    const saved = await env.DB.prepare("UPDATE teacher_settings SET value=json_set(value,'$.status','approved',"
      + "'$.approvedAt',?,'$.approvalResult','unknown') WHERE key=? AND json_extract(value,'$.status')='pending' "
      + "AND json_extract(value,'$.nonce') IS ? AND json_extract(value,'$.at') IS ? AND json_extract(value,'$.key')=? "
      + "AND json_extract(value,'$.curator') IS ? AND NOT EXISTS(" + unique + ")")
      .bind(item.approvedAt, rowKey(id), item.nonce ?? null, item.at ?? null, item.key, item.curator ?? null, rowKey(id), item.key).run();
    if (!saved.meta.changes) return await env.DB.prepare(unique).bind(rowKey(id), item.key).first()
      ? answer("У этого преподавателя уже есть подтвержденный аккаунт") : stale();
    const url = appUrl(env, id);
    item.approvalResult = await notifyTelegram(telegram, "sendMessage", { chat_id: id, parse_mode: "HTML",
      text: themeIcon("completed", item.branded) + " <b>Готово, вы преподаватель в МГМК</b>\n"
        + "Ваши уроки с группами и кабинетами — в приложении. Там же неделя, окна и ваши группы",
      ...(url && { reply_markup: { inline_keyboard: [[themedButton("Открыть приложение", { web_app: { url } }, "app", { branded: item.branded, plain: true })]] } }) });
    // Only the winner starts delivery, after the welcome attempt. A failed
    // card request must not roll back approval or replay the greeting.
    onApproved?.(item);
    await recordResult(env.DB, id, item, "approvalResult", item.approvalResult);
  } else if (item.status !== "approved") return stale();
  await close("approved");
  return answer(item.approvalResult && item.approvalResult !== "sent"
    ? "Подтверждено. Доставка уведомления не подтверждена" : "Подтверждено");
}
