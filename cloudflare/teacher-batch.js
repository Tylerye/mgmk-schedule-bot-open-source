import { escapeHtml } from "../src/schedule/format.js";
import { createHash } from "node:crypto";
import { isMessageNotModified, TelegramClient } from "../src/telegram.js";
import { assignmentText, noticeKeyboard } from "../src/personal/teacher-notices.js";
import { hourName, subjectLabel } from "../miniapp/app/subjects.js";
import { themeIcon } from "../src/chat-theme.js";

// Same transaction as insertPair. Each new assignment is due immediately.
// Never append to an older pending job or reuse a slot during its author send.
export function batchStatement(db, author, groupKey, item, at) {
  const prefix = "thwj:" + author + ":" + groupKey + ":";
  return db.prepare("INSERT INTO teacher_settings(key,value) SELECT COALESCE(("
    + "SELECT key FROM teacher_settings WHERE key>=? AND key<? AND json_extract(value,'$.done')=1 "
    + "AND max(json_extract(value,'$.due')+60000,coalesce(json_extract(value,'$.keepUntil'),0))<=? LIMIT 1),?),? "
    + "WHERE changes()>0 ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .bind(prefix, prefix + "\u{10ffff}", at, prefix + item.id,
      JSON.stringify({ author, group: item.group, ids: [item.id], due: at, keepUntil: keepUntil(item), copies: { [item.id]: "unknown" } }));
}

const revision = item => createHash("sha256").update(JSON.stringify(item.hour
  ? [item.date, item.text, item.room] : [item.date, item.text])).digest("hex").slice(0, 32);
const keepUntil = item => Date.parse(item.date + "T21:00:00Z") + 7 * 86400000;
const currentRevision = (job, items) => job.removed ? "removed" : items.length ? revision(items[0]) : null;

// Join the in-flight delivery, even if its key was recycled from an older
// assignment. Do not steal its claim or race it with a second dispatcher.
export function editStatement(db, author, groupKey, item, at, removed = false) {
  const prefix = "thwj:" + author + ":" + groupKey + ":";
  return db.prepare("UPDATE teacher_settings SET value=json_set(json_remove(value,'$.done'),"
    + "'$.wanted',?,'$.removed',?,'$.keepUntil',?) WHERE changes()>0 AND key=("
    + "SELECT key FROM teacher_settings WHERE key>=? AND key<? AND json_extract(value,'$.ids[0]')=? "
    + "ORDER BY key LIMIT 1)")
    .bind(removed ? "removed" : revision(item), removed ? item.subject : null, keepUntil(item),
      prefix, prefix + "\u{10ffff}", item.id);
}

const copyPath = id => '$.copies."' + id + '"';

// The transaction records an ambiguous outcome before any network I/O.
// Only a fresh insert gets this callback. Neither cron nor retries resend it.
export async function authorCopy(env, author, item, groupKey, { lang, sound = true } = {}) {
  const prefix = "thwj:" + author + ":" + groupKey + ":";
  const body = assignmentMessage(env, { user_id: author, language: lang, sound }, [item]);
  body.text += (lang === "en" ? "\nSent to group " : "\nОтправлено группе ") + escapeHtml(item.group);
  let status;
  try {
    await new TelegramClient({ token: env.BOT_TOKEN, timeoutMs: 6000 }).call("sendMessage", body);
    status = "sent";
  } catch (error) {
    if (!(error.errorCode >= 400 && error.errorCode < 500)) return;
    status = "failed";
  }
  await env.DB.prepare("UPDATE teacher_settings SET value=json_set(value,?,?) WHERE key>=? AND key<? "
    + "AND json_extract(value,?)='unknown'").bind(copyPath(item.id), status, prefix, prefix + "\u{10ffff}", copyPath(item.id)).run();
}

async function live(env, job) {
  const response = await env.PERSONAL.fetch("https://personal.internal/teacher-recipients", {
    method: "POST", headers: { authorization: "Bearer " + env.PERSONAL_SHARED_SECRET, "content-type": "application/json" },
    body: JSON.stringify({ author: job.author, group: job.group }), signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) throw Error("audience unavailable");
  const { users, nextAt } = await response.json();
  const keys = ["apply:" + job.author, ...job.ids.map(id => "thwt:" + job.author + ":" + id), ...users.map(u => "apply:" + u.user_id)];
  const { results } = await env.DB.prepare("SELECT key,value FROM teacher_settings WHERE key IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(keys)).all();
  const data = new Map(results.map(r => [r.key, JSON.parse(r.value)]));
  if (data.get("apply:" + job.author)?.status !== "approved") return { eligible: new Map(), items: [], nextAt };
  const items = job.ids.map(id => data.get("thwt:" + job.author + ":" + id)).filter(i => i?.id && i.group === job.group);
  const eligible = new Map();
  for (const user of users) {
    if (data.get("apply:" + user.user_id)?.status === "approved") continue;
    const token = createHash("sha256").update(job.ids[0] + ":" + user.user_id).digest("hex").slice(0, 32);
    eligible.set(token, user);
  }
  return { eligible, items, nextAt };
}

export function assignmentMessage(env, user, items, edited = false) {
  const en = user.language === "en";
  const url = env.MINIAPP_URL || env.WORKER_PUBLIC_ORIGIN.replace(/\/$/u, "") + "/app/";
  const lines = [];
  const groupedHomework = items.length > 1 && items.every(item => !item.hour);
  let size = 0;
  for (const item of items) {
    const line = assignmentText(item, en, true, groupedHomework ? lines.length : -1, edited);
    const length = line.replace(/&(?:amp|lt|gt|quot|#39);/gu, "_").length;
    if (size + length > 4000) {
      lines.push((en ? "More in the app · " : "Еще в приложении · ") + (items.length - lines.length));
      break;
    }
    lines.push(line);
    size += length + 2;
  }
  return { chat_id: user.user_id, text: lines.join("\n\n"), parse_mode: "HTML", disable_notification: !user.sound,
    reply_markup: noticeKeyboard(url, en, true), link_preview_options: { is_disabled: true } };
}

function changeMessage(env, user, subject, removed) {
  const en = user.language === "en";
  const label = escapeHtml(subjectLabel(subject));
  const hour = ["curator_hour", "information_hour"].find(type => hourName(type) === subject);
  const text = hour ? hourName(hour, en) + (en ? (removed ? " · deleted" : " · updated") : (removed ? " · запись удалена" : " · обновление")) : en ? label + (removed ? " homework was deleted" : " homework was changed")
    : "ДЗ по предмету «" + label + "» " + (removed ? "удалено" : "изменено");
  return { chat_id: user.user_id, text: themeIcon("homework", true) + " " + text, parse_mode: "HTML",
    disable_notification: !user.sound,
    reply_markup: noticeKeyboard(env.MINIAPP_URL || env.WORKER_PUBLIC_ORIGIN.replace(/\/$/u, "") + "/app/", en, true) };
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function dispatchTeacherBatch(env, { clock = Date.now, wait = sleep, target } = {}) {
  if (!env.MINIAPP_PREVIEW || env.MINIAPP_PREVIEW === "off" || !env.PERSONAL) return;
  const start = clock();
  const prefix = target ? "thwj:" + target.author + ":" + target.groupKey + ":" : "thwj:";
  const filter = target ? "AND json_extract(value,'$.ids[0]')=? " : "";
  const row = await env.DB.prepare("SELECT key,value FROM teacher_settings WHERE key>=? AND key<? "
    + "AND json_extract(value,'$.done') IS NULL AND json_extract(value,'$.due')<=? "
    + "AND coalesce(json_extract(value,'$.until'),0)<=? " + filter + "LIMIT 1")
    .bind(prefix, prefix + "\u{10ffff}", start, start, ...(target ? [target.id] : [])).first();
  if (!row) return;
  const job = JSON.parse(row.value);
  const save = async () => {
    const value = JSON.stringify(job);
    // Keep concurrent author receipts and edits. A final checkpoint with
    // an older revision leaves a new pass due, including edits during I/O.
    const result = await env.DB.prepare("UPDATE teacher_settings SET value=json_set("
      + "CASE WHEN ? AND json_extract(value,'$.wanted') IS NOT NULL AND json_extract(value,'$.wanted') IS NOT ? "
      + "THEN json_remove(?, '$.done') ELSE ? END, '$.copies', json(coalesce(json_extract(value,'$.copies'),'{}')), "
      + "'$.wanted',json_extract(value,'$.wanted'),'$.removed',json_extract(value,'$.removed'),"
      + "'$.keepUntil',json_extract(value,'$.keepUntil')) WHERE key=? "
      + "AND json_remove(value,'$.copies','$.wanted','$.removed','$.keepUntil')=json_remove(?,'$.copies','$.wanted','$.removed','$.keepUntil')")
      .bind(job.done && list.length ? 1 : 0, job.pass ?? null, value, value, row.key, row.value).run();
    row.value = value;
    return result.meta.changes === 1;
  };
  let snapshot = await live(env, job);
  job.recipients ??= [...snapshot.eligible.keys()].map(token => ({ token, status: "pending" }));
  job.cursor ??= 0;
  const list = job.recipients;
  if (job.cursor === list.length && list.length) job.cursor = 0;
  if (!job.cursor) job.pass = currentRevision(job, snapshot.items);
  // An expired lease cannot tell which sends reached Telegram. Do not retry
  // that slice. A known 429 releases its claim below and is safe to resume.
  if (job.claim) {
    while (job.cursor < job.end) list[job.cursor++].status = "unknown";
  }
  job.claim = crypto.randomUUID();
  job.until = clock() + 60000;
  job.end = Math.min(job.cursor + 10, list.length);
  if (!list.length) job.done = true;
  if (!await save() || job.done) return;
  const api = new TelegramClient({ token: env.BOT_TOKEN, timeoutMs: 4000 });
  let next = start;
  for (let chunk = 0; chunk < 3; chunk++) {
    if (chunk) {
      try { snapshot = await live(env, job); }
      catch (error) {
        // No send in this slice yet. Release it for cron.
        delete job.claim;
        job.until = 0;
        await save();
        throw error;
      }
    }
    while (job.cursor < job.end) {
      const entry = list[job.cursor];
      // Keep ambiguous or refused attempts terminal. Revisit only
      // confirmed recipients who still have a different revision.
      const current = currentRevision(job, snapshot.items);
      if (entry.status !== "pending" && (entry.status !== "sent" || entry.revision === current)) {
        job.cursor++;
        continue;
      }
      const user = snapshot.eligible.get(entry.token);
      if (!user || (!snapshot.items.length && !job.removed) || (job.removed && entry.status === "pending")) {
        if (entry.status === "pending") entry.status = "skip";
        else entry.revision = current;
      }
      else {
        const slot = Math.max(next, snapshot.nextAt, (user.last_api_at || 0) + 1050);
        if (Math.max(clock(), slot) >= start + 22000) {
          job.until = slot;
          break;
        }
        if (slot > clock()) await wait(slot - clock());
        if (clock() >= start + 25000) break;
        // A correction can arrive even inside a ten-recipient slice or
        // during the wait for this chat. Read the one assignment by PK.
        if (job.ids.length === 1 && !job.removed) {
          const fresh = await env.DB.prepare("SELECT value FROM teacher_settings WHERE key=?")
            .bind("thwt:" + job.author + ":" + job.ids[0]).first();
          const item = fresh && JSON.parse(fresh.value);
          if (!item || item.group !== job.group || item.id !== job.ids[0]) {
            if (entry.status === "pending") entry.status = "skip";
            job.cursor++;
            continue;
          }
          snapshot.items = [item];
          if (entry.status === "sent" && entry.revision === revision(item)) {
            job.cursor++;
            continue;
          }
        }
        next = clock() + 160;
        const updating = entry.status === "sent";
        const nextRevision = currentRevision(job, snapshot.items);
        const subject = job.removed || snapshot.items[0].subject;
        const short = () => changeMessage(env, user, subject, job.removed);
        try {
          if (!updating) {
            const result = await api.call("sendMessage", assignmentMessage(env, user, snapshot.items));
            if (Number.isSafeInteger(result?.message_id)) entry.messageId = result.message_id;
          } else if (entry.messageId) {
            const body = job.removed ? short() : assignmentMessage(env, user, snapshot.items, true);
            const { disable_notification, ...edit } = body;
            try { await api.call("editMessageText", { ...edit, message_id: entry.messageId }); }
            catch (error) {
              if (!isMessageNotModified(error) && !(error.apiRejected && /message to edit not found|message can.t be edited/iu.test(error.description))) throw error;
            }
          }
          entry.status = "sent";
          entry.revision = nextRevision;
          if (updating && env.TEACHER_HOMEWORK_CHANGE_NOTICES === "true") {
            // An unconfirmed extra notification is terminal, even on 429.
            await api.call("sendMessage", short()).catch(() => {});
          }
        } catch (error) {
          if (error.errorCode === 429) {
            job.until = clock() + Math.max(1, Number(error.parameters?.retry_after) || 30) * 1000;
            break;
          }
          entry.status = "error";
        }
      }
      job.cursor++;
    }
    const partial = job.cursor < job.end;
    if (!partial) {
      job.end = Math.min(job.cursor + 10, list.length);
    }
    if (job.cursor === list.length) {
      // A newer snapshot in the tail may already cover every recipient.
      const current = currentRevision(job, snapshot.items);
      job.pass = list.some(e => e.status === "sent" && e.revision !== current) ? null : current;
      job.done = true;
    }
    if (job.done || partial || chunk === 2) {
      delete job.claim;
      if (!partial) job.until = 0;
      await save();
      return;
    }
    if (!await save()) return;
  }
}
