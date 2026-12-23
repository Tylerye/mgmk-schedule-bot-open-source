import { rowidCandidates, rowidDeletion, rowidStart } from "../rowid-retention.js";
import { isMessageNotModified, isMessageUneditable } from "../telegram.js";
import { miniAppDayKey } from "./miniapp-usage.js";
import { ideaAccountStatements } from "./ideas.js";

export const privacyVersion = 2;
export const activityWindowDays = 14;
const DAY = 86_400_000;

export function privacyActivityStatement(id, lastActive, now) {
  const cutoff = now - activityWindowDays * DAY;
  if (lastActive != null && lastActive > cutoff) return null;
  return ["INSERT INTO privacy_accounts(user_id,last_active_at) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE "
    + "SET last_active_at=excluded.last_active_at WHERE deleting=0 AND last_active_at<=?", id, now, cutoff];
}

export const privacyAccountStatement = id => ["SELECT * FROM privacy_accounts WHERE user_id=?", id];
export async function accountPrivacy(store, id, { now, channel, entry = false, accept, legacy = false, onboarding = false }) {
  const row = await store.first(...privacyAccountStatement(id));
  if (row?.deleting) return { allowed: false, deleting: true };
  if (accept === privacyVersion) {
    const saved = await store.run("INSERT INTO privacy_accounts(user_id,consent_version,consented_at,last_active_at) VALUES(?,?,?,?) "
      + "ON CONFLICT(user_id) DO UPDATE SET consent_version=excluded.consent_version,consented_at=excluded.consented_at,"
      + "last_active_at=excluded.last_active_at WHERE deleting=0 AND consent_version IS NOT excluded.consent_version",
    id, privacyVersion, now, now);
    if (saved.meta?.changes) return { allowed: true, accepted: true };
    const current = await store.first("SELECT consent_version,deleting FROM privacy_accounts WHERE user_id=?", id);
    return { allowed: current?.consent_version === privacyVersion && !current.deleting };
  }
  if (onboarding && row?.consent_version !== privacyVersion) return { allowed: false, prompt: entry };
  if (!row && !legacy) return { allowed: false, prompt: entry };
  const activity = privacyActivityStatement(id, row?.last_active_at, now);
  if (activity) await store.run(...activity);
  if (!entry || row?.consent_version === privacyVersion) return { allowed: true };
  const field = channel === "app" ? "app_notice_version" : "bot_notice_version";
  if (row?.[field] === privacyVersion) return { allowed: true };
  const shown = await store.run(`UPDATE privacy_accounts SET ${field}=? WHERE user_id=? AND deleting=0
    AND consent_version IS NOT ? AND ${field} IS NOT ?`, privacyVersion, id, privacyVersion, privacyVersion);
  return { allowed: true, prompt: Boolean(shown.meta?.changes) };
}

const settingNames = ["homework", "auto-pin", "miniapp-v17", "rating-20261120-v1", "rating-update-20261123-v1", "review-photo"];

function accountRows(id, ownerId) {
  return [
    ["cards", "user_id=?", id],
    ["settings", "key>=? AND key<? AND value=?", "thw-preview:", "thw-preview;", String(id)],
    ["inbox", "user_id=? AND status='pending'", id],
    ["inbox", "user_id=? AND status='uploading'", id],
    ...["jobs", "operations"].map(table => [table, "id>=? AND id<? AND user_id=?", `${id}:`, `${id};`, id]),
    ...(id === ownerId ? [["jobs", "id>=? AND id<? AND user_id=?", "owner:alert:", "owner:alert;", id]] : []),
    ["settings", "key IN (?,?,?,?,?,?,?)", ...settingNames.map(key => `${key}:${id}`), miniAppDayKey(id)],
    ...["screen-v1", "commands-v1", "commands-v2"].map(prefix =>
      ["settings", "key>=? AND key<?", `${prefix}:${id}:`, `${prefix}:${id};`]),
  ];
}

const profileRows = id => [
  ["DELETE FROM users WHERE user_id=?", id],
  ["DELETE FROM privacy_accounts WHERE user_id=?", id],
  ["DELETE FROM locks WHERE user_id=?", id],
];

export function purgeAccountStatements(id) {
  return [...ideaAccountStatements(id), ...accountRows(id).map(([table, where, ...params]) => [`DELETE FROM ${table} WHERE ${where}`, ...params]), ...profileRows(id)];
}

export const eraseBatchSize = 64;

const accountExists = "EXISTS(SELECT 1 FROM privacy_accounts WHERE user_id=?) OR EXISTS(SELECT 1 FROM users WHERE user_id=?)";
const noticeKey = id => `delete-notice:${id}`;
const scanPage = 1024, scanPages = 8, scanMs = 2500, deleteLimit = 384;

export async function deletionState(store, id) {
  const row = await store.first("SELECT (" + accountExists + ") AS present,"
    + " (SELECT deleting FROM privacy_accounts WHERE user_id=?) AS deleting", id, id, id);
  return { missing: !row.present, deleting: Boolean(row.deleting) };
}

async function sweepInbox(store, id, cursor) {
  const target = { table: "inbox", where: "user_id=?", args: [id] };
  const deadline = Date.now() + scanMs;
  let exhausted = false;
  let limit = 256;
  const selected = [];
  for (let page = 0; page < scanPages && !exhausted; page++) {
    const rows = await store.all(...rowidCandidates(target, cursor, limit));
    const matches = rows.filter(row => row.eligible);
    const remaining = deleteLimit - selected.length;
    selected.push(...matches.slice(0, remaining).map(row => row.position));
    const cut = matches.length > remaining;
    cursor = cut ? selected.at(-1) : rows.at(-1)?.position ?? cursor;
    exhausted = !cut && rows.length < limit;
    if (selected.length >= deleteLimit || Date.now() >= deadline) break;
    // Narrow the next read once there are many hits, without shrinking pages
    // in the usual case where almost all inbox rows belong to other users.
    limit = matches.length > eraseBatchSize ? Math.min(256, deleteLimit - selected.length) : scanPage;
  }
  const statements = [];
  for (let i = 0; i < selected.length; i += eraseBatchSize)
    statements.push(rowidDeletion(target, selected.slice(i, i + eraseBatchSize)));
  await store.batch([...statements, ["UPDATE privacy_accounts SET inbox_cursor=?,inbox_swept=? WHERE user_id=?",
    cursor, Number(exhausted), id]]);
  return exhausted;
}

async function finishNotice(store, id, bot, notice, now) {
  if (!bot || !notice || notice.sending || notice.silent) return true;
  if (notice.retryAt > now) return false;
  const key = noticeKey(id);
  const text = notice.lang === "en" ? "Your data was deleted. Open the Mini App to clear its cache on this phone"
    : "Твои данные удалены. Открой Mini App, чтобы очистить кеш на этом телефоне";
  const retry = async error => {
    const attempts = (notice.attempts ?? 0) + 1;
    if (attempts >= 3) return true;
    const after = Math.max(1, Number(error.parameters?.retry_after) || 30);
    await store.setSetting(key, { ...notice, attempts, retryAt: Date.now() + after * 1000 });
    return false;
  };
  if (notice.messageId) {
    try {
      await bot.call("editMessageText", { chat_id: id, message_id: notice.messageId, text });
      return true;
    } catch (error) {
      if (error.errorCode === 403 || isMessageNotModified(error)) return true;
      if (!isMessageUneditable(error)) return retry(error);
    }
    notice = { ...notice, messageId: null };
  }
  // An ambiguous send may have reached Telegram. Record the attempt first,
  // and only retry when Telegram explicitly rejected it with a rate limit.
  await store.setSetting(key, { ...notice, sending: true });
  try { await bot.call("sendMessage", { chat_id: id, text }); }
  catch (error) {
    if (error.errorCode === 429 && error.apiRejected) return retry(error);
  }
  return true;
}

// A confirmed deletion also retires the bot's own pins. Select only exact
// receipts, including queued rotations. Never discover pins from chat history.
async function deletionPins(store, id, now) {
  // The pending job was created in the same commit that replaced or cleared
  // the active pointer. Preserve its deadline even during account deletion.
  const rows = await store.all("SELECT mid,MAX(due) AS due FROM ("
    + "SELECT u.pin_message_id AS mid,0 AS due FROM users u JOIN cards c ON c.user_id=u.user_id "
    + "AND c.group_id=COALESCE(u.group_id,'@teacher') AND c.date=u.pin_date "
    + "WHERE u.user_id=? AND json_extract(c.parts,'$[0].id')=u.pin_message_id "
    + "UNION ALL SELECT json_extract(j.payload,'$.messageId'),j.due FROM jobs j "
    + "WHERE j.user_id=? AND j.kind='unpin' AND j.status='pending' "
    + "AND j.date=CAST(json_extract(j.payload,'$.messageId') AS TEXT) "
    + "AND NOT EXISTS(SELECT 1 FROM operations o WHERE o.id=j.user_id||':unpin:'||j.epoch||':'||j.revision||':'||j.date "
    + "AND o.status IN ('started','uncertain','succeeded'))) "
    + "WHERE NOT EXISTS(SELECT 1 FROM operations WHERE id=?||':expire-pin:'||mid AND status IN ('started','uncertain','succeeded')) "
    + "AND NOT EXISTS(SELECT 1 FROM operations o WHERE o.id>=? AND o.id<? AND o.status IN ('started','uncertain') "
    + "AND substr(o.id,-length(':'||mid))=':'||mid) "
    + "GROUP BY mid ORDER BY due,mid LIMIT 32", id, id, id, id + ":unpin:", id + ":unpin;");
  return rows.filter(r => Number.isSafeInteger(r.mid) && r.mid > 0 && r.due <= now + 86400000);
}

async function retirePins(store, id, bot, now, delivery) {
  if (!delivery?.pins?.length) return true;
  const key = noticeKey(id);
  if (delivery.pinDeadline <= now) return true;
  // One slot per pass. The next minute lane resumes the remainder.
  if (delivery.pins.length) {
    const pin = delivery.pins[0];
    if (pin.due > now || delivery.pinAfter > now) return false;
    const gate = await store.first("INSERT INTO rate_gate(key,next_at) VALUES('telegram',?) "
      + "ON CONFLICT(key) DO UPDATE SET next_at=excluded.next_at WHERE rate_gate.next_at<=? RETURNING next_at", now + 84, now);
    if (!gate) {
      const current = await store.first("SELECT next_at FROM rate_gate WHERE key='telegram'");
      delivery.pinAfter = Math.min(delivery.pinDeadline, current?.next_at ?? now + 1000);
      await store.setSetting(key, delivery);
      return false;
    }
    // Persist the remaining work BEFORE the attempt. A crash or uncertain
    // response cannot cause a second unpin of a subsequently re-pinned card.
    delivery.pins.shift();
    delete delivery.pinAfter;
    await store.setSetting(key, delivery);
    try { await bot.call("unpinChatMessage", { chat_id: id, message_id: pin.mid }); }
    catch (error) {
      if (error.apiRejected && error.errorCode === 429) {
        const delay = Math.max(1, Number(error.parameters?.retry_after) || 30) * 1000;
        if (delay > 86400000 || pin.retry) {
          // No early retry and no permanent block on account erasure.
          if (delay > 86400000) delivery.pins = [];
        } else delivery.pins.unshift({ ...pin, retry: true });
        const resume = now + delay;
        delivery.pinAfter = Math.min(delivery.pinDeadline, resume);
        await store.batch([["UPDATE rate_gate SET next_at=MAX(next_at,?) WHERE key='telegram'", resume],
          store.settingStatement(key, delivery)]);
        return !delivery.pins.length;
      }
    }
  }
  return !delivery.pins.length;
}

async function erasePersonalRows(store, id, now, ownerId, progress) {
  // Let a previously admitted upload finish before dropping its reservation.
  // No new upload can reserve a slot after the deletion marker is written.
  if (await store.first("SELECT 1 FROM inbox WHERE user_id=? AND status='uploading' AND received_at>? LIMIT 1",
    id, now - 120000)) return false;
  const targets = accountRows(id, ownerId);
  const batch = targets.map(([table, where, ...params]) =>
    [`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${where} LIMIT ${eraseBatchSize})`, ...params]);
  // Keep requests small enough for D1 even for accounts with old histories.
  // Ideas and votes are few per person (a daily limit), so they go in one step.
  await store.batch([...ideaAccountStatements(id), ...batch]);
  if (!progress?.inbox_swept && !await sweepInbox(store, id, progress?.inbox_cursor ?? rowidStart)) return false;
  const exists = targets.map(([table, where]) => `EXISTS(SELECT 1 FROM ${table} WHERE ${where})`).join(" OR ");
  return !await store.first("SELECT 1 WHERE " + exists, ...targets.flatMap(target => target.slice(2)));
}

export async function deleteAccount(store, id, now, deleteMain, ownerId, { notice, bot, orphan = false } = {}) {
  let deleted = false;
  const acquired = await store.lock(id, now, async (_token, _work, complete) => {
    const progress = await store.first("SELECT deleting,main_erased,inbox_cursor,inbox_swept FROM privacy_accounts WHERE user_id=?", id);
    const key = noticeKey(id);
    let delivery = await store.setting(key);
    const legacyNotice = bot && progress?.deleting && !delivery && !notice
      ? { lang: (await store.first("SELECT language FROM users WHERE user_id=?", id))?.language } : null;
    const newNotice = !delivery && (notice || legacyNotice);
    // Keep a retryable marker if either database is temporarily unavailable.
    // While present it also rejects new consent and data-bearing requests.
    const mark = progress?.deleting ? [] : [
      ["INSERT INTO privacy_accounts(user_id,last_active_at,deleting) VALUES(?,?,1) "
        + "ON CONFLICT(user_id) DO UPDATE SET deleting=1 WHERE deleting=0", id, now],
      ["UPDATE users SET paused=1,blocked=1,next_due=NULL WHERE user_id=? AND blocked=0", id],
    ];
    if (newNotice) {
      delivery = newNotice;
      mark.push(store.settingStatement(key, delivery));
    }
    if (bot && !progress?.deleting) {
      const pins = await deletionPins(store, id, now);
      if (pins.length) {
        delivery = { ...(delivery ?? { silent: true }), pins, pinDeadline: now + 86400000 };
        mark.push(store.settingStatement(key, delivery));
      }
    }
    await store.batch(mark);
    if (bot && !await retirePins(store, id, bot, now, delivery)) return;
    let erased = false;
    try {
      if (!progress?.main_erased) {
        await deleteMain(id);
        await store.run("UPDATE privacy_accounts SET main_erased=1 WHERE user_id=?", id);
      }
      erased = await erasePersonalRows(store, id, now, ownerId, progress);
    } finally {
      if (!erased && newNotice?.messageId && bot) {
        const text = delivery.lang === "en" ? "I’m deleting your data. This should take a couple of minutes. I’ll let you know when it’s done"
          : "Удаляю данные. Это займет пару минут, я напишу, когда закончу";
        try { await bot.call("editMessageText", { chat_id: id, message_id: delivery.messageId, text }); }
        catch { /* The completion edit or fallback will report the outcome. */ }
      }
    }
    if (erased) {
      await store.run("DELETE FROM users WHERE user_id=?", id);
      if (!await finishNotice(store, id, bot, delivery, now)) return;
      await complete([...profileRows(id).slice(1), ["DELETE FROM settings WHERE key=?", key]]);
      deleted = true;
    }
  }, { admit: [orphan ? "NOT (" + accountExists + ")" : accountExists, id, id] });
  return acquired ? { deleted } : { deleted: false, busy: true, ...(!orphan && await deletionState(store, id)) };
}
