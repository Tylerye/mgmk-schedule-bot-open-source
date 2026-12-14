import { escapeHtml } from "../src/schedule/format.js";
import { createHash } from "node:crypto";
import { TelegramClient } from "../src/telegram.js";
import { assignmentText, noticeKeyboard } from "../src/personal/teacher-notices.js";

// Same transaction as insertPair. Each new assignment is due immediately.
// Never append to an older pending job or reuse a slot during its author send.
export function batchStatement(db, author, groupKey, item, at) {
  const prefix = "thwj:" + author + ":" + groupKey + ":";
  return db.prepare("INSERT INTO teacher_settings(key,value) SELECT COALESCE(("
    + "SELECT key FROM teacher_settings WHERE key>=? AND key<? AND json_extract(value,'$.done')=1 "
    + "AND (json_extract(value,'$.due')<? OR NOT EXISTS "
    + "(SELECT 1 FROM json_each(teacher_settings.value,'$.copies') c WHERE c.value='unknown')) LIMIT 1),?),? "
    + "WHERE changes()>0 ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .bind(prefix, prefix + "\u{10ffff}", at - 60000, prefix + item.id,
      JSON.stringify({ author, group: item.group, ids: [item.id], due: at, copies: { [item.id]: "unknown" } }));
}

// An edit gets one fixed job per assignment. While it is pending, later edits
// add nothing: the dispatcher reads the current text before every send.
// Nobody has the assignment yet while its first job has not started, so that
// job alone delivers the new text.
export function editStatement(db, author, groupKey, item, at) {
  const prefix = "thwj:" + author + ":" + groupKey + ":";
  return db.prepare("INSERT INTO teacher_settings(key,value) SELECT ?,? WHERE changes()>0 "
    + "AND NOT EXISTS(SELECT 1 FROM teacher_settings WHERE key>=? AND key<? AND json_extract(value,'$.ids[0]')=? "
    + "AND json_extract(value,'$.edited') IS NULL AND json_extract(value,'$.done') IS NULL "
    + "AND json_extract(value,'$.recipients') IS NULL) "
    + "ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE json_extract(teacher_settings.value,'$.done')=1")
    .bind(prefix + item.id + ":e", JSON.stringify({ author, group: item.group, ids: [item.id], due: at, edited: true }),
      prefix, prefix + "\u{10ffff}", item.id);
}

const copyPath = id => '$.copies."' + id + '"';

// The transaction records an ambiguous outcome before any network I/O.
// Only a fresh insert gets this callback. Neither cron nor retries resend it.
export async function authorCopy(env, author, item, groupKey, { lang, sound = true } = {}) {
  const prefix = "thwj:" + author + ":" + groupKey + ":";
  const body = message(env, { user_id: author, language: lang, sound }, [item]);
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

function message(env, user, items, edited = false) {
  const en = user.language === "en";
  const url = env.MINIAPP_URL || env.WORKER_PUBLIC_ORIGIN.replace(/\/$/u, "") + "/app/";
  const lines = [];
  let size = 0;
  for (const item of items) {
    const line = assignmentText(item, en, true, items.length > 1 ? lines.length : -1, edited);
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
    // Author receipts update copies concurrently. Preserve them while comparing
    // every dispatcher-owned field, including the claim and assignment IDs.
    const result = await env.DB.prepare("UPDATE teacher_settings SET value=json_set(?, '$.copies', "
      + "json(coalesce(json_extract(value,'$.copies'),'{}'))) WHERE key=? "
      + "AND json_remove(value,'$.copies')=json_remove(?,'$.copies')")
      .bind(value, row.key, row.value).run();
    row.value = value;
    return result.meta.changes === 1;
  };
  let snapshot = await live(env, job);
  job.recipients ??= [...snapshot.eligible.keys()].map(token => ({ token, status: "pending" }));
  job.cursor ??= 0;
  const list = job.recipients;
  // An expired lease cannot tell which sends reached Telegram. Do not retry
  // that slice. A known 429 releases its claim below and is safe to resume.
  if (job.claim) {
    while (job.cursor < job.end) list[job.cursor++].status = "unknown";
  }
  job.claim = crypto.randomUUID();
  job.until = clock() + 60000;
  job.end = Math.min(job.cursor + 10, list.length);
  if (job.cursor === list.length) job.done = true;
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
      const user = snapshot.eligible.get(entry.token);
      if (!user || !snapshot.items.length) entry.status = "skip";
      else {
        const slot = Math.max(next, snapshot.nextAt, (user.last_api_at || 0) + 1050);
        if (Math.max(clock(), slot) >= start + 22000) {
          job.until = slot;
          break;
        }
        if (slot > clock()) await wait(slot - clock());
        if (clock() >= start + 25000) break;
        next = clock() + 160;
        const body = message(env, user, snapshot.items, job.edited);
        try {
          await api.call("sendMessage", body);
          entry.status = "sent";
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
    if (job.cursor === list.length) job.done = true;
    if (job.done || partial || chunk === 2) {
      delete job.claim;
      if (!partial) job.until = 0;
      await save();
      return;
    }
    if (!await save()) return;
  }
}
