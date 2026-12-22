import { checkBackgroundHeadroom } from "./group-budget.js";
import { miniAppUsageText } from "./miniapp-usage.js";
import { sendWithThemeFallback, themeIcon, themedButton } from "../chat-theme.js";
import { createHash } from "node:crypto";
import { renderPersonal, t, button, subjectChanges, choosePersonalPin, nextRenderAt, nextPersonalPinAt, noticeParts, supportDetailsText, widgetGroup, screenText } from "./view.js";
import { buildScheduleWidget } from "./widget.js";
import { lessonDetailsChanges } from "./lesson-summary.js";
import { escapeHtml } from "../schedule/format.js";
import { ownerAlertDailyLimit } from "./parser-alert.js";
import { pinMorning } from "./ingest.js";
import { maintenanceHealth, maintenanceKey } from "./queue-retention.js";
import { addDays, dateInTimezone } from "../dates.js";
import { backgroundPolicy } from '../background-policy.js';
import { matchesCardScreen, readScreenState, screenHash as hashScreen, richScreen } from './screen-state.js';
import { affectedHomeworkCards, homeworkMediaRequests, homeworkOnCard, readCardHomework, readHomework } from "./homework.js";
import { missingGroupText } from './missing-groups.js';
import { renderTeacher, teacherChange, teacherGroup } from "./teacher-card.js";
import { PRIVATE_COMMAND_LANGUAGES, privateCommands, privateCommandsVersion } from "../bot-commands.js";

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const cardEmojiIds = text => Array.from(text.matchAll(/<tg-emoji emoji-id="(\d+)">/gu), match => match[1]);
const buttonEmojiIds = markup => markup?.inline_keyboard?.flat().flatMap(button => button.icon_custom_emoji_id ?? []) ?? [];
const sameEmojiIds = (expected, actual) => expected.length === actual.length && expected.every((id, index) => id === actual[index]);
const notModified = error => /message is not modified/iu.test(error.description ?? "");
const sendMethods = ["sendMessage", "sendRichMessage", "sendWidget"];
export const sendInterval = 1050;
const actionInterval = 120;
export const deliveryChatInterval = `CASE WHEN j.kind='commands' THEN 0 WHEN j.kind IN ('pin','unpin','callback') THEN ${actionInterval} ELSE ${sendInterval} END`;

function confirmedCardTheme(body, text, markup, result) {
  const textIds = cardEmojiIds(body.text);
  const buttonIds = buttonEmojiIds(body.reply_markup);
  if (!sameEmojiIds(textIds, cardEmojiIds(text)) || !sameEmojiIds(buttonIds, buttonEmojiIds(markup))) return false;
  if (typeof result?.text !== "string") return true;
  const entities = result.entities?.filter(entity => entity.type === "custom_emoji").map(entity => entity.custom_emoji_id) ?? [];
  return sameEmojiIds(textIds, entities) && sameEmojiIds(buttonIds, buttonEmojiIds(result.reply_markup));
}

const claimSql = "INSERT INTO rate_gate(key,next_at) VALUES('telegram',?) ON CONFLICT(key) DO UPDATE SET next_at=excluded.next_at "
  + "WHERE rate_gate.next_at<=? RETURNING next_at";
// An inline tap claims its global slot in the same batch as its user lease.
// Only the guarded inbox batch may reserve the immediately following slot.
export const telegramSlotStatement = (claimedAt, guard) => {
  const [condition, ...args] = guard ?? ["1"];
  return ["INSERT INTO rate_gate(key,next_at) SELECT 'telegram',? WHERE " + condition
    + " ON CONFLICT(key) DO UPDATE SET next_at=MAX(excluded.next_at,rate_gate.next_at+84)"
    + " WHERE rate_gate.next_at<=? RETURNING next_at-84 AS slot_at", claimedAt + 84, ...args, claimedAt + (guard ? 84 : 0)];
};
// A slot claimed with the lease is used only while it is fresh and no 429
// cooldown was seen since; otherwise the send claims again through rate_gate.
// The claim itself went through rate_gate, so it already respects every
// cooldown recorded before it. Only a 429 that another isolate records in the
// next 600 ms can slip past: that costs at most one early request per tap,
// whose own 429 is handled below like any other. Re-reading rate_gate before
// every send would add a D1 round trip to each button press instead.
const PRECLAIM_FRESH_MS = 600;
let cooldownUntil = 0;
async function claimTelegramSlot(store, user, interval, now, clock, deadline = Infinity) {
  let claimedAt;
  for (let attempt = 0; ; attempt++) {
    claimedAt = clock?.() ?? now;
    if (user.last_api_at + interval > claimedAt) return { retryAt: user.last_api_at + interval };
    if (await store.first(claimSql, claimedAt + 84, claimedAt)) {
      const receivedAt = clock?.() ?? now;
      return receivedAt > deadline ? { retryAt: Math.max(receivedAt, claimedAt + 84) } : { claimedAt };
    }
    const retryAt = Math.max(claimedAt + 84, (await store.first("SELECT next_at FROM rate_gate WHERE key='telegram'")).next_at);
    const delay = retryAt - (clock?.() ?? now);
    // A neighboring lane can win the same short slot while D1 is busy.
    // Wait inside this invocation instead of rewriting the job and relaunching it.
    if (!clock || attempt >= 2 || delay > 170 || Math.max(retryAt, clock()) >= deadline) return { retryAt };
    await new Promise(resolve => setTimeout(resolve, Math.max(1, delay)));
  }
}

// Every send has a durable intent. If a process stops between intent and
// receipt, the attempt remains uncertain and is never resent automatically.
export async function telegramOperation(store, client, user, key, method, body, now = Date.now(), {
  queuedEdit = false, checkCardTheme = false, clock, deferEditStamp, preclaimed, reservedAt, inline = false, once = false, chatStartAt,
  automaticFirstCard = false,
} = {}) {
  const id = `${user.user_id}:${key}`;
  const sendsMessage = sendMethods.includes(method);
  // Repeating an edit targets the same message. The job and screen hash are
  // the existing receipt, so queued text edits need no separate intent.
  const journal = method !== "setMyCommands" && !(queuedEdit && method === 'editMessageText');
  const old = journal ? await store.first("SELECT * FROM operations WHERE id=?", id) : null;
  if (old?.status === "succeeded") return { done: true, result: JSON.parse(old.result) };
  if (old?.status === "uncertain" || (old?.status === "started" && (sendsMessage || once))) {
    if (old.status === "started") await store.run("UPDATE operations SET status='uncertain' WHERE id=?", id);
    return { uncertain: true };
  }
  if (old?.status === "failed") {
    const failure = old.result ? JSON.parse(old.result) : {};
    // A later explicit chat start can repair a first send refused before the
    // bot had a private chat. Keep the same durable key, never replay uncertainty.
    // Older sendMessage receipts used not_found for a missing private chat.
    if (!(method === "sendMessage" && key.startsWith("send-card:") && failure.code === 400
      && ["chat_not_found", "not_found"].includes(failure.class)
      && Number.isSafeInteger(chatStartAt) && chatStartAt > old.started_at))
      return { failed: true, ...failure };
  }
  // A fresh PDF is not evidence that Telegram can now reach an app-only user.
  // Check one indexed predecessor only for a new, automatic first message.
  // The original refusal remains the receipt. Never invent a send for this date.
  if (!old && automaticFirstCard && !user.pin_message_id) {
    const prefix = user.user_id + ":send-card:" + user.group_id;
    const prior = await store.first("SELECT id,status,result,method FROM operations WHERE id>=? AND id<? ORDER BY id DESC LIMIT 1",
      prefix + ":", prefix + ";");
    if (prior?.status === "failed" && prior.method === "sendMessage" && prior.id.endsWith(":0")) {
      const failure = JSON.parse(prior.result ?? "{}");
      if (failure?.code === 400 && failure.class === "chat_not_found"
        && !await store.first("SELECT 1 FROM cards WHERE user_id=? LIMIT 1", user.user_id))
        return { needsChatStart: true };
    }
  }
  // A new scheduler revision is not proof that the previous API call failed.
  // Keep the installed receipt format. Restrict the check to one user's
  // rotation keys, never all operations. A different target remains usable.
  if (once && !old && /^(?:un)?pin:/u.test(key)) {
    const bucket = user.user_id + ":" + key.split(":")[0];
    const suffix = ":" + body.message_id;
    if (await store.first("SELECT 1 FROM operations WHERE id>=? AND id<? AND status IN ('started','uncertain') "
      + "AND substr(id,-length(?))=? LIMIT 1", bucket + ":", bucket + ";", suffix, suffix)) return { uncertain: true };
  }
  const command = method === "setMyCommands";
  const interval = command ? 0 : sendsMessage ? sendInterval : actionInterval;
  // The intent and the chat stamp follow a successful global claim. In the
  // claim batch, each runs only when the preceding statement changed a row.
  const intent = (at, claimed = "1") => [
    ...(journal ? [["INSERT INTO operations(id,user_id,method,status,started_at) SELECT ?,?,?,'started',? WHERE " + claimed
      + " ON CONFLICT(id) DO UPDATE SET status='started',started_at=excluded.started_at", id, user.user_id, method, at]] : []),
    ...(command ? [] : [["UPDATE users SET last_api_at=? WHERE user_id=? AND " + claimed, at, user.user_id]]),
  ];
  store.rpcStage = 3;
  checkBackgroundHeadroom(store);
  // A deferred tap must wait for the preceding slot and recheck the durable
  // gate after waiting. A changed gate may mean a cross-isolate 429 or
  // another reservation. Prefer a retry to bypassing a possible cooldown.
  if (inline && preclaimed > (reservedAt ?? now) && clock) {
    const delay = preclaimed - clock();
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
    const gate = await store.first("SELECT next_at FROM rate_gate WHERE key='telegram'");
    if (gate?.next_at !== preclaimed + 84 || clock() >= preclaimed + 84) preclaimed = undefined;
  }
  const sendAt = clock?.() ?? Date.now();
  let slot = Number.isFinite(preclaimed) && (user.last_api_at ?? 0) + interval <= preclaimed
    && sendAt >= preclaimed && sendAt - preclaimed <= PRECLAIM_FRESH_MS && sendAt >= cooldownUntil ? { claimedAt: preclaimed } : null;
  if (deferEditStamp && !inline && store.dueSlot && clock) {
    const block = await store.dueSlot();
    if (block) {
      const delay = block.at - clock();
      if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
      // A 429 in another invocation advances the same durable gate.
      const gate = await store.first("SELECT next_at FROM rate_gate WHERE key='telegram'");
      const at = clock();
      if (gate?.next_at === block.end && at >= block.at && at < block.at + 84
        && at >= cooldownUntil && at >= user.last_api_at + interval) slot = { claimedAt: at };
    }
  }
  let recorded = false;
  const first = clock?.() ?? now;
  if (!slot && !deferEditStamp && (user.last_api_at ?? 0) + interval <= first) {
    const [claim] = await store.batch([telegramSlotStatement(first), ...intent(first, "changes()=1")]);
    if (claim?.results?.[0]) { slot = { claimedAt: first }; recorded = true; }
  }
  slot ??= await claimTelegramSlot(store, user, interval, now, clock, inline ? now + 170 : Infinity);
  if (slot.retryAt) return slot;
  const { claimedAt } = slot;
  if (deferEditStamp) deferEditStamp(claimedAt);
  else if (!recorded) await store.batch(intent(claimedAt));
  try {
    store.rpcStage = 4;
    let themeAccepted;
    const result = body.text === undefined ? await client.call(method, body)
      : await sendWithThemeFallback(async (text, markup) => {
        let result;
        try {
          result = await client.call(method, { ...body, text, ...(markup ? { reply_markup: markup } : {}) });
        } catch (error) {
          if (!checkCardTheme || method !== "editMessageText" || !notModified(error)) throw error;
          result = true;
        }
        if (checkCardTheme) themeAccepted = confirmedCardTheme(body, text, markup, result);
        return result;
      }, body.text, body.reply_markup, { customEmojiOnly: true });
    const cardTheme = themeAccepted === undefined ? null : { themeAccepted };
    const stable = sendsMessage ? { message_id: result?.message_id, ...cardTheme } : cardTheme || true;
    if (sendsMessage && !Number.isSafeInteger(stable.message_id)) throw new Error("Missing Telegram receipt");
    if (method === "sendMessage") stable.content_hash = digest([body.text, body.reply_markup ?? { inline_keyboard: [] }]);
    store.rpcStage = 5;
    if (journal) await store.run("UPDATE operations SET status='succeeded',result=? WHERE id=?", JSON.stringify(stable), id);
    return { done: true, result: stable };
  } catch (error) {
    // Transport/rejection handling below can itself fail while writing D1.
    store.rpcStage = 5;
    if (method === "editMessageText" && notModified(error)) {
      if (journal) await store.run("UPDATE operations SET status='succeeded',result='true' WHERE id=?", id);
      return { done: true, result: true };
    }
    const ambiguous = (sendsMessage || once) && !error.apiRejected;
    if (ambiguous) {
      await store.run("UPDATE operations SET status='uncertain' WHERE id=?", id);
      return { uncertain: true };
    }
    const code = error.apiRejected && Number.isInteger(error.errorCode) ? error.errorCode : null;
    const refusal = code === null ? {} : { code, class:
      code === 400 && /chat not found/iu.test(error.description ?? "") ? "chat_not_found"
      : code === 403 || /not enough rights|forbidden|administrator rights/i.test(error.description ?? "") ? "rights"
        : code === 404 || /not found/i.test(error.description ?? "") ? "not_found"
        : code === 400 ? "bad_request" : "other" };
    if (error.errorCode === 403 && error.apiRejected) {
      await store.batch([["UPDATE users SET blocked=1,next_due=NULL WHERE user_id=?", user.user_id], ...(journal ? [["UPDATE operations SET status='retry',result=? WHERE id=?", JSON.stringify(refusal), id]] : [])]);
      return { blocked: true };
    }
    if (error.errorCode === 429) {
      const retryAt = (clock?.() ?? now) + Math.max(1, Number(error.parameters?.retry_after) || 30) * 1000;
      cooldownUntil = Math.max(cooldownUntil, retryAt);
      await store.batch([["UPDATE rate_gate SET next_at=MAX(next_at,?) WHERE key='telegram'", retryAt], ...(journal ? [["UPDATE operations SET status='retry',result=? WHERE id=?", JSON.stringify(refusal), id]] : [])]);
      const count = await store.setting("429", 0);
      await store.setSetting("429", count + 1);
      return { retryAt, attempted: true };
    }
    const permanent = error.apiRejected && error.errorCode >= 400 && error.errorCode < 500;
    const replaceable = permanent && method === 'editMessageText' && /message to edit not found/iu.test(error.description ?? '');
    const missingPin = permanent && method === 'pinChatMessage' && /message to pin not found/iu.test(error.description ?? '');
    const failure = { ...refusal, replaceable, ...(missingPin ? { missingPin: true } : {}) };
    if (journal) await store.run("UPDATE operations SET status=?,result=? WHERE id=?", permanent ? "failed" : "retry", JSON.stringify(failure), id);
    return permanent ? { failed: true, ...failure } : { retryAt: now + 5000, attempted: true };
  }
}

export async function editInlineScreen(store, client, user, reply, preclaimed, reservedAt) {
  let claimedAt;
  const options = { queuedEdit: true, inline: true, reservedAt, clock: Date.now, deferEditStamp: at => { claimedAt = at; } };
  const target = { chat_id: user.user_id, message_id: reply.editId, reply_markup: reply.keyboard };
  const rich = richScreen(reply.richHtml);
  if (rich) {
    const result = await telegramOperation(store, client, user, "", "editMessageText", { ...target, rich_message: rich },
      Date.now(), { ...options, preclaimed });
    // Like queued delivery, a definitive Rich Message rejection falls back to
    // text at the same target. A missing target is replaced by the queue.
    if (!result.failed || result.replaceable) return { ...result, claimedAt, rich: true };
    preclaimed = undefined;
  }
  const result = await telegramOperation(store, client, user, "", "editMessageText", {
    ...target, text: reply.text, parse_mode: "HTML", disable_web_page_preview: true, disable_notification: true,
  }, Date.now(), { ...options, preclaimed });
  return { ...result, claimedAt, rich: false };
}

function finishJobStatement(job, status = "done") {
  const completedAt = ['done','superseded','cancelled'].includes(status) ? Date.now() : null;
  const clearHomework = job.kind === "reply"
    ? ",payload=CASE WHEN json_extract(payload,'$.homework')=1 THEN '{}' ELSE payload END" : "";
  return ["UPDATE jobs SET status=?,completed_at=COALESCE(completed_at,?)" + clearHomework + " WHERE id=? AND revision=?",
    status, completedAt, job.id, job.revision];
}
const finishJob = (store, job, status) => store.run(...finishJobStatement(job, status));
const doneJob = job => ["UPDATE jobs SET status='done',completed_at=COALESCE(completed_at,?) WHERE id=? AND revision=?", Date.now(), job.id, job.revision];
async function applyOutcome(store, job, outcome) {
  if (outcome.done) return true;
  if (outcome.needsChatStart) {
    await store.run("UPDATE jobs SET status='cancelled',completed_at=?,payload=json_set(payload,'$.needsChatStart',1) "
      + "WHERE id=? AND revision=? AND status='pending'", Date.now(), job.id, job.revision);
    return false;
  }
  if (outcome.retryAt) {
    if (outcome.retryAt !== job.due) await store.run("UPDATE jobs SET due=? WHERE id=? AND revision=?", outcome.retryAt, job.id, job.revision);
  }
  else await finishJob(store, job, outcome.uncertain ? "uncertain" : outcome.blocked ? "blocked" : "failed");
  return false;
}

async function deliverHomeworkMedia(store, client, user, job, requests, now, clock, complete) {
  const key = `${user.user_id}:hwmedia:${job.date}:${job.revision}`;
  const previous = await store.first("SELECT status,result FROM operations WHERE id=?", key);
  const plan = digest(requests);
  const end = requests.length;
  const unavailable = ["sendMessage", { text: user.language === "en" ? "Attachments are unavailable" : "Вложения недоступны" }];
  const saved = previous?.result ? JSON.parse(previous.result) : null;
  const progress = (cursor, status) => ["UPDATE operations SET status=?,result=? WHERE id=?",
    status, JSON.stringify({ cursor, plan }), key];
  const finish = (status, statements = []) => complete([...statements,
    status === "done" ? doneJob(job) : ["UPDATE jobs SET status=? WHERE id=? AND revision=?", status, job.id, job.revision]]);
  if (previous?.status === "started") return finish("uncertain", [progress(saved?.cursor ?? 0, "uncertain")]);
  if (previous?.status === "succeeded") return finish("done");
  if (previous?.status === "uncertain") return finish("uncertain");
  if (previous?.status === "failed" || (saved && saved.plan !== plan)) return finish("failed");
  let recorded = previous?.status, lastClaim;
  const cooldown = () => lastClaim === undefined ? []
    : [["UPDATE users SET last_api_at=? WHERE user_id=?", lastClaim, user.user_id]];
  const defer = (cursor, retryAt, extra = []) => complete([
    ...(recorded === "started" ? [progress(cursor, "retry")] : []), ...extra, ...cooldown(),
    ["UPDATE jobs SET due=? WHERE id=? AND revision=?", retryAt, job.id, job.revision],
  ]);
  for (let cursor = saved?.cursor ?? 0; cursor <= end; cursor++) {
    const [method, body] = requests[cursor] ?? unavailable;
    checkBackgroundHeadroom(store);
    let slot = await claimTelegramSlot(store, user, sendInterval, now, clock);
    const wait = slot.retryAt - (clock?.() ?? now);
    if (clock && wait > 0 && wait <= 1100) {
      await new Promise(resolve => setTimeout(resolve, wait + 4));
      slot = await claimTelegramSlot(store, user, sendInterval, now, clock);
    }
    if (slot.retryAt) return defer(cursor, slot.retryAt);
    // Advancing the cursor commits the previous receipt and records the next
    // intent in one write. A crash with the current intent stays ambiguous.
    const data = JSON.stringify({ cursor, plan });
    if (!recorded) await store.run("INSERT INTO operations(id,user_id,method,status,result,started_at) VALUES(?,?,'sendHomeworkMedia','started',?,?)",
      key, user.user_id, data, slot.claimedAt);
    else if (recorded === "started") await store.run("UPDATE operations SET result=? WHERE id=?", data, key);
    else await store.run(...progress(cursor, "started"));
    recorded = "started";
    lastClaim = slot.claimedAt;
    user.last_api_at = lastClaim;
    try {
      const result = await client.call(method, { chat_id: user.user_id, disable_notification: true, ...body });
      if (method === "sendMediaGroup"
        ? !Array.isArray(result) || result.length !== body.media.length || result.some(message => !Number.isSafeInteger(message?.message_id))
        : !Number.isSafeInteger(result?.message_id)) throw new Error("Missing Telegram receipt");
    } catch (error) {
      if (!error.apiRejected) return finish("uncertain", [progress(cursor, "uncertain"), ...cooldown()]);
      if (error.errorCode === 400 && cursor < end) { cursor = end - 1; continue; }
      if (error.errorCode === 429) {
        const retryAt = (clock?.() ?? now) + Math.max(1, Number(error.parameters?.retry_after) || 30) * 1000;
      cooldownUntil = Math.max(cooldownUntil, retryAt);
        const rejected = await store.setting("429", 0);
        await store.setSetting("429", rejected + 1);
        return defer(cursor, retryAt, [["UPDATE rate_gate SET next_at=MAX(next_at,?) WHERE key='telegram'", retryAt]]);
      }
      if (error.errorCode === 403) return finish("blocked", [progress(cursor, "failed"),
        ["UPDATE users SET blocked=1,next_due=NULL,last_api_at=? WHERE user_id=?", lastClaim, user.user_id]]);
      if (error.errorCode >= 500) return defer(cursor, (clock?.() ?? now) + 5000);
      return finish("failed", [progress(cursor, "failed"), ...cooldown()]);
    }
    if (cursor >= end - 1) return finish("done", [progress(cursor, "succeeded"), ...cooldown()]);
  }
}

const pinCards = cards => cards.map(c => ({ date: c.date, messageId: c.parts[0]?.id,
  teacher: Boolean(c.schedule?.teacherDay),
  ...(c.schedule?.teacherDay && { lastEnd: c.schedule.timeline.reduce((end, e) => e.end > end ? e.end : end, "") }),
  hasContent: Boolean(c.schedule?.teacherDay ? c.schedule.timeline.length || c.schedule.notes?.length
    : c.schedule?.lessons?.length || c.schedule?.untimedLessons?.length || c.schedule?.statuses?.length) }));
const currentPin = user => ({ messageId: user.pin_message_id, date: user.pin_date });
const needsLegacyPinTheme = (user, card, branded) => branded && user.auto_pin && !user.paused && user.pin_message_id
  && card.date === user.pin_date && card.parts[0]?.id === user.pin_message_id && card.parts[0].themeAccepted === undefined;
async function loadCards(store, user, excludeDate = "", now = new Date()) {
  if (user.group_id === teacherGroup) {
    const today = dateInTimezone(now, "Europe/Minsk");
    const old = user.pin_message_id && user.pin_date && user.pin_date < today && user.pin_date !== excludeDate;
    const rows = await store.all("SELECT * FROM cards WHERE user_id=? AND group_id=? AND date>=? AND date<>? "
      + (old ? "UNION ALL SELECT * FROM cards WHERE user_id=? AND group_id=? AND date=? " : "") + "ORDER BY date",
      user.user_id, teacherGroup, today, excludeDate, ...(old ? [user.user_id, teacherGroup, user.pin_date] : []));
    const cards = rows.map(c => ({ ...c, parts: JSON.parse(c.parts), schedule: JSON.parse(c.schedule_payload) }));
    return { cards, schedules: cards.filter(c => c.date >= today).map(c => c.schedule).filter(Boolean) };
  }
  // Midnight can still change yesterday's card. A delayed tick must also
  // catch up from its original deadline. Older pins only need a receipt.
  const due = !excludeDate && user.next_due != null ? Math.min(+now, user.next_due) : +now;
  const since = addDays(dateInTimezone(new Date(due), "Europe/Minsk"), -1);
  const oldPin = user.pin_message_id && user.pin_date && user.pin_date < since && user.pin_date !== excludeDate;
  const rows = await store.all("SELECT c.*,s.payload AS active_payload FROM cards c LEFT JOIN active_versions a ON a.date=c.date "
    + "LEFT JOIN snapshots s ON s.dataset_id=a.dataset_id AND s.group_id=c.group_id "
    + "WHERE c.user_id=? AND c.group_id=? AND c.date>=? AND c.date<>? "
    + (oldPin ? "UNION ALL SELECT c.*,NULL FROM cards c WHERE c.user_id=? AND c.group_id=? AND c.date=? " : "")
    + "ORDER BY c.date", user.user_id, user.group_id, since, excludeDate,
    ...(oldPin ? [user.user_id, user.group_id, user.pin_date] : []));
  const schedules = [];
  const cards = rows.map(({ active_payload, ...card }) => {
    if (active_payload) schedules.push(JSON.parse(active_payload));
    return { ...card, parts: JSON.parse(card.parts), schedule: card.schedule_payload ? JSON.parse(card.schedule_payload) : null };
  });
  return { cards, schedules };
}
function ownsPin(user, cards) {
  return user.group_id && Number.isSafeInteger(user.pin_message_id)
    && user.pin_message_id > 0 && cards.some(c => c.date === user.pin_date && c.parts[0]?.id === user.pin_message_id);
}


async function expiredPin(store, user, cards, now, emptyDataset) {
  if (!ownsPin(user, cards)) return false;
  const today = dateInTimezone(now, "Europe/Minsk");
  if (user.pin_date >= today || now.getTime() < pinMorning(today)) return false;
  // @teacher has no group snapshot. Only an explicit empty daily projection
  // from that teacher's current PDF can retire a pin without a replacement.
  if (user.group_id === teacherGroup) {
    const current = cards.find(c => c.date === today)?.schedule;
    if (current && (!current.teacherDay || current.timeline.length || current.notes?.length)) return false;
    const dataset = current?.dataset ?? emptyDataset;
    return Boolean(dataset && await store.first("SELECT 1 FROM active_versions WHERE date=? AND dataset_id=?", today, dataset));
  }
  // Only an activated timetable counts. Never race a real card still in fanout.
  const row = await store.first("SELECT a.date,s.payload FROM active_versions a LEFT JOIN snapshots s "
    + "ON s.dataset_id=a.dataset_id AND s.group_id=? WHERE a.date>? AND a.date<=? ORDER BY a.date DESC LIMIT 1",
    user.group_id, user.pin_date, today);
  if (!row) return false;
  if (row.date < today) return true;
  const day = JSON.parse(row.payload);
  return !day?.lessons?.length && !day?.untimedLessons?.length && !day?.statuses?.length && !day?.degraded;
}

async function nextDue(store, user, schedules, cards, now) {
  const deadlines = schedules.filter(s => cards.some(c => c.date === s.date))
    .map(s => nextRenderAt(s, now, { mode: cards.find(c => c.date === s.date).mode ?? "compact" }));
  if (user.auto_pin && !user.paused) {
    deadlines.push(nextPersonalPinAt(pinCards(cards), currentPin(user), now));
    if (user.group_id !== teacherGroup && ownsPin(user, cards)) {
      // Keep ordinary edits on their fast path. Once they run out, only
      // schedule a morning for an already activated newer publication.
      const today = dateInTimezone(now, "Europe/Minsk");
      const before = +now < pinMorning(today);
      const earliest = pinMorning(before ? today : addDays(today, 1));
      if (!deadlines.some(n => n != null && n <= earliest)) {
        const row = await store.first("SELECT date FROM active_versions WHERE date>? AND date>=? ORDER BY date LIMIT 1",
          user.pin_date, before ? user.pin_date : addDays(today, 1));
        if (row) deadlines.push(Math.max(earliest, pinMorning(row.date)));
      }
    }
  }
  const values = deadlines.filter(n => n !== null);
  return values.length ? Math.min(...values) : null;
}
function dueStatement(user, value) {
  return ["UPDATE users SET next_due=? WHERE user_id=? AND next_due IS NOT ?", value, user.user_id, value];
}
async function pinStatement(store, user, cards, now, manual = false, publication) {
  if (!user.auto_pin || user.paused) return [];
  const desired = choosePersonalPin(pinCards(cards), currentPin(user), now);
  if (!desired && !await expiredPin(store, user, cards, now)) return [];
  // A pending check reads current cards; replacing it would only bump revisions.
  const pending = await store.first("SELECT id, json_extract(payload,'$.manual') AS manual FROM jobs WHERE id=? AND status='pending' AND epoch=?",
    `${user.user_id}:pin:`, user.epoch);
  if (pending) {
    if (!manual || pending.manual) return [];
    // Keep the same revision and retry deadline, including a Telegram cooldown.
    return [["UPDATE jobs SET payload=json_set(payload,'$.manual',json('true')) WHERE id=?", pending.id]];
  }
  // New timetable cards have priority 1. Finish sending them before follow-up
  // background pins; explicit requests keep their original priority.
  return [store.jobStatement(user, "pin", "", { priority: manual ? 1 : 2, due: now.getTime(),
    payload: { ...(user.group_id === teacherGroup && { teacherPin: true }), ...(manual ? { manual: true } : {}), publication } })];
}

function ideaNotice(idea, reply, english, branded, app) {
  const title = reply
    ? english ? "The developer replied to your idea" : "Разработчик ответил на твою идею"
    : english ? "Your idea has a new status" : "Статус твоей идеи изменился";
  const status = english ? { open: "Proposed", planned: "In development", done: "Completed" }
    : { open: "Предложена", planned: "В разработке", done: "Выполнена" };
  const chars = Array.from(idea.text);
  const quote = escapeHtml(chars.length > 140 ? chars.slice(0, 139).join("") + "…" : idea.text);
  const text = [themeIcon("feedback", branded) + " <b>" + title + "</b>",
    english ? "“" + quote + "”" : "«" + quote + "»",
    (english ? "Status: " : "Статус: ") + status[idea.status],
    idea.reply && (english ? "Reply: " : "Ответ: ") + escapeHtml(idea.reply)].filter(Boolean).join("\n");
  const keyboard = app ? { inline_keyboard: [[themedButton(english ? "Open ideas" : "Открыть идеи",
    { web_app: { url: app + "?open=ideas" } }, "app", { branded })]] } : null;
  return { text, keyboard };
}

export async function deliverUser(store, client, id, { now = new Date(), mode = "normal", ownerId, supportDetails, clock,
  catchUp = false, interactive = false, widgetEnabled = false, brandedMenu = false, miniAppUrl = null, onInbox, resume, ideaJob } = {}) {
  const jobMode = interactive ? 'saving' : mode;
  return store.lock(id, now.getTime(), async (token, claimed, complete, lockGuard, deferEditStamp) => {
    store.rpcStage = 2;
    const work = catchUp ? { user: await store.user(id) } : claimed;
    let { user } = work;
    if (!user || user.blocked) return;
    if (catchUp) {
      if (mode !== "normal" || user.paused || user.next_due === null || user.next_due > now.getTime()) return;
      if (!user.group_id) user = { ...user, group_id: teacherGroup };
      const due = await enqueueDueLocked(store, user, now, brandedMenu, { client, clock, token, complete, lockGuard, miniAppUrl, deferEditStamp });
      if (due.handled) return;
      user.next_due = due.next;
      // Preserve the worker's existing per-user delivery cooldown. The job
      // remains durable if another pass must deliver it after the cooldown.
      if (user.last_api_at > now.getTime() - sendInterval) return;
    }
    const job = catchUp ? await store.pendingJob(id, now.getTime(), jobMode) : work.job;
    if (!job) return;
    if (store.groupEnd) store.rpcKind = job.kind === "card" ? 1 : ["pin", "unpin"].includes(job.kind) ? 2 : 3;
    const payload = JSON.parse(job.payload);
    const teacher = (job.kind === "card" && payload.teacher?.teacherDay === true)
      || (job.kind === "pin" && payload.teacherPin === true) || (job.kind === "alert" && payload.teacherAlert === true);
    if (teacher) {
      if ((user.group_id && user.group_id !== teacherGroup) || user.paused || !miniAppUrl
        || !await store.first("SELECT 1 FROM privacy_accounts WHERE user_id=? AND deleting=0", id)) {
        await finishJob(store, job, "cancelled"); return;
      }
      user = { ...user, group_id: teacherGroup };
    }
    if (resume && (payload.publication !== resume.id || !await resume.valid())) return;
    // Old pending rows must never fall through to generic delivery.
    if (job.kind === "rating-response" || (job.kind === "alert" && /^(?:(?:format-)?rating-|miniapp-v17|beta-|notice-20261202-v18|miniapp-release-v2-|(?:theme-)?updates-20261124-v14|ideas-20261210-v2-1)/u.test(job.date))) {
      await finishJob(store, job, "cancelled");
      return;
    }
    if (job.kind === "alert" && payload.manual && !user.paused && await store.first(
      "SELECT 1 FROM inbox WHERE user_id=? AND status='pending' AND json_extract(payload,'$.action')='pause' LIMIT 1", id)) return;
    // Cleanup belongs to a message, even after a group, language or pause change.
    // Re-check the active pin under the user's delivery lock before every attempt.
    const unpin = job.kind === "unpin";
    const manual = payload.manual || unpin;
    const unsafeUnpin = unpin && (!Number.isSafeInteger(payload.messageId) || payload.messageId <= 0
      || String(payload.messageId) !== job.date || user.pin_message_id === payload.messageId);
    if ((user.paused && job.kind === "alert") || unsafeUnpin
      || (job.epoch !== user.epoch && !unpin && job.kind !== "owner_alert") || (user.paused && !manual)) { await finishJob(store, job, "cancelled"); return; }
    if (mode === "stopped" || (mode !== "normal" && !manual)) return;
    const op = (key, method, body, checkCardTheme = false) => telegramOperation(store, client, user, key, method, body, now.getTime(), {
      once: method === "unpinChatMessage" || method === "pinChatMessage",
      queuedEdit: job.kind === 'card' || job.kind === 'reply', checkCardTheme, clock,
      automaticFirstCard: job.kind === "card" && !teacher && !manual && method === "sendMessage"
        && key === `send-card:${user.group_id}:${job.date}:0`,
      chatStartAt: job.kind === "card" && !teacher && !user.paused && key === `send-card:${user.group_id}:${job.date}:0`
        ? payload.chatStartAt : undefined });
    const sendBody = (text, keyboard, silent = true) => ({ chat_id: id, text, parse_mode: "HTML", disable_web_page_preview: true,
      disable_notification: silent, ...(keyboard ? { reply_markup: keyboard } : {}) });
    if (job.kind === "idea") {
      // Read the latest public text only under the recipient's lease. Never
      // retain a second copy in the queue or use a stale, replaced job.
      const idea = String(id) !== String(ownerId) && await store.first(
        "SELECT i.text,i.status,i.reply FROM ideas i JOIN jobs j ON j.id=? AND j.revision=? AND j.status='pending' "
        + "WHERE i.id=? AND i.user_id=? AND i.status<>'hidden'", job.id, job.revision, Number(job.date), id);
      if (!idea || (payload.op === "reply" && !idea.reply) || (payload.op === "status" && idea.status === "open")) {
        await finishJob(store, job, "cancelled"); return;
      }
      const { text, keyboard } = ideaNotice(idea, payload.op === "reply", user.language === "en", brandedMenu, miniAppUrl);
      const result = await op("idea:" + payload.event, "sendMessage", sendBody(text, keyboard, !user.sound));
      if (await applyOutcome(store, job, result)) await complete([doneJob(job)]);
    } else if (job.kind === "owner_alert") {
      if (String(id) !== String(ownerId) || typeof payload.text !== "string" || !job.id.startsWith("owner:alert:")) {
        await finishJob(store, job, "cancelled"); return;
      }
      const start = Date.parse(now.toISOString().slice(0, 10));
      const end = start + 86400000;
      const usage = await store.first("SELECT COUNT(*) n FROM operations WHERE id>=? AND id<? AND started_at>=? AND started_at<? AND id<>?",
        `${id}:owner:alert:`, `${id}:owner:alert;`, start, end, `${id}:${job.id}`);
      if (usage.n >= ownerAlertDailyLimit) {
        await applyOutcome(store, job, { retryAt: end }); return;
      }
      const result = await op(job.id, "sendMessage", { chat_id: id, text: payload.text, disable_web_page_preview: true });
      if (await applyOutcome(store, job, result)) await finishJob(store, job);
    } else if (job.kind === "hwmedia") {
      const state = await readHomework(store, id);
      const item = state && state.items.find(entry => String(entry.id) === job.date);
      if (!item?.media?.length) { await finishJob(store, job, "cancelled"); return; }
      return deliverHomeworkMedia(store, client, user, job, homeworkMediaRequests(item, user), now.getTime(), clock, complete);
    } else if (job.kind === "commands") {
      if (!PRIVATE_COMMAND_LANGUAGES.includes(job.date)) { await finishJob(store, job, "cancelled"); return; }
      const language = job.date || user.language;
      const version = privateCommandsVersion(language, Boolean(miniAppUrl), String(id) === String(ownerId));
      const key = `commands-v2:${id}:${job.date}`;
      if (await store.setting(key) === version) { await complete([doneJob(job)]); return; }
      const commands = privateCommands(language, Boolean(miniAppUrl), String(id) === String(ownerId));
      const result = await op("", "setMyCommands", { scope: { type: "chat", chat_id: id }, language_code: job.date, commands });
      if (await applyOutcome(store, job, result)) {
        await complete([["INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value IS NOT excluded.value", key, JSON.stringify(version)],
          doneJob(job)]);
      }
    } else if (job.kind === "callback") {
      const result = await op(`callback:${job.date}`, "answerCallbackQuery", { callback_query_id: payload.callbackId });
      if (await applyOutcome(store, job, result)) await finishJob(store, job);
    } else if (job.kind === "reply" && payload.widgetDate) {
      if (!widgetEnabled || user.group_id !== widgetGroup) { await finishJob(store, job, "cancelled"); return; }
      const schedule = payload.widgetSchedule;
      const w = t(user);
      const textKeyboard = { inline_keyboard: [[button(w.schedule, `widget-text:${payload.widgetDate}`)]] };
      const key = `schedule-widget:${job.date}:${job.revision}`;
      const widget = schedule && buildScheduleWidget(schedule, user);
      // Telegram enforces the compressed limit. A definite rejection uses
      // the text path below, so the Worker does not need to compress the HTML.
      if (widget && new TextEncoder().encode(widget.html).byteLength <= 32768) {
        const result = await op(key, "sendWidget", { chat_id: id, html: widget.html, caption: widget.caption,
          disable_notification: true, reply_markup: textKeyboard });
        if (!result.failed) {
          if (await applyOutcome(store, job, result)) await finishJob(store, job);
          return;
        }
      }
      const unavailable = user.language === "en" ? "HTML widget unavailable. Text timetable:" : "HTML-виджет недоступен. Расписание текстом:";
      const result = await op(key + ":text", "sendMessage", sendBody(widget ? escapeHtml(unavailable + "\n\n" + widget.caption) : w.missing, schedule ? textKeyboard : undefined));
      if (await applyOutcome(store, job, result)) await finishJob(store, job);
    } else if (job.kind === "reply" || job.kind === "alert" || job.kind === "diagnostics") {
      if (job.kind === "alert" && payload.scheduleHash) {
        const latest = payload.teacherAlert
          ? user.changes && await store.first("SELECT schedule_hash AS hash FROM cards WHERE user_id=? AND group_id=? AND date=? "
            + "AND NOT EXISTS(SELECT 1 FROM jobs WHERE id=? AND status='pending' AND json_extract(payload,'$.teacher.hash')<>?)",
          id, teacherGroup, payload.date, `${id}:card:${payload.date}`, payload.scheduleHash)
          : await store.first("SELECT s.hash FROM active_versions a JOIN snapshots s ON s.dataset_id=a.dataset_id WHERE a.date=? AND s.group_id=?", payload.date, user.group_id);
        if (latest?.hash !== payload.scheduleHash) { await finishJob(store, job, "superseded"); return; }
      }
      if (job.kind === "alert" && payload.pinMessageId) { await finishJob(store, job, "superseded"); return; }
      const partIndex = payload.partIndex ?? 0;
      let text = payload.texts?.[partIndex] ?? payload.text;
      const details = job.kind === "reply" && payload.supportDetails === true;
      if (details) text = screenText("support", supportDetailsText(user, supportDetails), payload.branded);
      if (job.kind === "diagnostics") {
        if (String(id) !== String(ownerId)) { await finishJob(store, job, "cancelled"); return; }
        text = await diagnosticText(store, now, null, { showUpdateRating: true, currentJob: job.id, branded: brandedMenu });
      }
      // The menu after a new group waits for the timetable and its pin: the
      // per-user send interval can delay a card past an already due reply.
      // After a minute it goes anyway, so a stuck card never hides the menu.
      if (job.kind === "reply" && payload.after && now.getTime() - (payload.queuedAt ?? 0) < 60000) {
        const ahead = await store.first("SELECT MAX(due) AS due FROM jobs WHERE user_id=? AND status='pending' "
          + "AND kind IN ('card','pin') AND epoch=?", id, user.epoch);
        if (ahead?.due != null) {
          await store.run("UPDATE jobs SET due=? WHERE id=? AND revision=?",
            Math.max(ahead.due, now.getTime()) + sendInterval, job.id, job.revision);
          return;
        }
      }
      // Old queued replies also pass here. Never let navigation edit a
      // timetable or the current pin, even if the target changed since enqueue.
      const cacheScreen = job.kind === "reply" && String(id) !== String(ownerId);
      const saved = job.kind === "reply" ? await readScreenState(store, user, payload.editId, cacheScreen) : null;
      const protectedMessage = saved?.timetable;
      const editId = protectedMessage ? null : payload.editId;
      const rich = job.kind === "reply" ? richScreen(payload.richHtml) : null;
      const method = editId ? "editMessageText" : rich ? "sendRichMessage" : "sendMessage";
      const content = rich
        ? { chat_id: id, rich_message: rich, reply_markup: payload.keyboard, ...(editId ? {} : { disable_notification: true }) }
        : sendBody(text, payload.keyboard, job.kind !== "alert" || !user.sound);
      const body = { ...content, ...(editId ? { message_id: editId } : {}) };
      // Only standalone screens are cached: automatic cards and the owner's
      // teacher preview can be edited by other delivery paths.
      const screenKey = `screen-v1:${id}:${editId}`;
      const standalone = cacheScreen && Boolean(editId);
      const screenHash = hashScreen(rich ?? text, payload.keyboard);
      const unchanged = standalone && saved.hash === screenHash;
      const operationSuffix = details ? "support-details" : digest(body);
      const result = unchanged ? { done: true } : await op(`${job.kind}:${job.date}:${job.revision}:${partIndex}:${operationSuffix}`, method, body);
      if (rich && result.failed && !result.replaceable) {
        // A definitive Rich Message rejection can fall back to text at the
        // same target. An ambiguous send remains uncertain in its journal.
        await store.run("UPDATE jobs SET payload=? WHERE id=? AND revision=?",
          JSON.stringify({ ...payload, richHtml: null }), job.id, job.revision);
        return;
      }
      if (result.failed && editId) {
        // The user may have cleared the chat: create one replacement screen
        await store.run("UPDATE jobs SET payload=?,status='pending' WHERE id=? AND revision=?", JSON.stringify({...payload,editId:null}),job.id,job.revision);
        return;
      }
      if (await applyOutcome(store, job, result)) {
        const progress = payload.texts && partIndex + 1 < payload.texts.length
          ? ["UPDATE jobs SET payload=? WHERE id=? AND revision=?", JSON.stringify({ ...payload, partIndex: partIndex + 1 }), job.id, job.revision]
          : finishJobStatement(job);
        const sentPicker = payload.picker && !editId && result.result?.message_id;
        await complete([...(standalone && !unchanged ? [store.settingStatement(screenKey, screenHash)] : []),
          ...(sentPicker ? [["UPDATE users SET screen=? WHERE user_id=? AND group_id IS NULL",
            "groups:" + sentPicker, id]] : []), progress]);
      }
    } else if (job.kind === "unpin") {
      if (await store.first("SELECT 1 FROM operations WHERE id=? AND status IN ('started','uncertain')",
        id + ":expire-pin:" + payload.messageId)) { await finishJob(store, job, "uncertain"); return; }
      // A card can be pinned again in the same epoch. Only retries share a receipt.
      const result = await op(`unpin:${job.epoch}:${job.revision}:${payload.messageId}`, "unpinChatMessage", { chat_id: id, message_id: payload.messageId });
      if (await applyOutcome(store, job, result)) await finishJob(store, job);
    } else if (job.kind === "pin" && (Object.hasOwn(payload, "cleanupOnly") || job.date.startsWith("cleanup-"))) {
      // A maintenance request may only remove the one historical message
      // confirmed by the saved receipt. Never fall through to pin/recreate.
      const messageId = payload.cleanupOnly;
      const stop = status => finishJob(store, job, status);
      const today = dateInTimezone(now, "Europe/Minsk");
      const cutoff = +now < pinMorning(today) ? addDays(today, -1) : today;
      if (user.paused || !user.auto_pin || messageId !== user.pin_message_id || user.pin_date >= cutoff
        || user.pin_date !== payload.pinDate || !Number.isSafeInteger(messageId)) return stop("cancelled");
      const cards = await store.all("SELECT date,parts,schedule_payload FROM cards WHERE user_id=? AND group_id=? AND date>=?",
        id, user.group_id, user.pin_date);
      const decoded = cards.map(c => ({ date: c.date, parts: JSON.parse(c.parts), schedule: JSON.parse(c.schedule_payload) }));
      const eligible = new Date(pinMorning(cutoff));
      if (!await expiredPin(store, user, decoded, eligible)
        || pinCards(decoded).some(c => c.date >= cutoff && c.hasContent)
        || await store.first("SELECT 1 FROM jobs WHERE id IN (?,?) AND status IN ('pending','uncertain')",
          id + ":unpin:" + messageId, id + ":pin:")) return stop("cancelled");
      const key = "expire-pin:" + messageId;
      const prior = await store.first("SELECT status FROM operations WHERE id=?", id + ":" + key);
      if (prior && prior.status !== "succeeded") return stop(["uncertain", "started"].includes(prior.status) ? "uncertain" : "cancelled");
      if (!prior) {
        let chat;
        try { checkBackgroundHeadroom(store); chat = await client.call("getChat", { chat_id: id }); }
        catch { return stop("failed"); }
        if (chat?.id !== id || chat.type !== "private") return stop("cancelled");
        const top = chat.pinned_message;
        if (top) {
          if (top.message_id !== messageId || !top.from?.is_bot || !Number.isSafeInteger(top.from.id)) return stop("cancelled");
          try {
            checkBackgroundHeadroom(store);
            if ((await client.getMe()).id !== top.from.id) return stop("cancelled");
          } catch { return stop("failed"); }
          const result = await telegramOperation(store, client, user, key, "unpinChatMessage",
            { chat_id: id, message_id: messageId }, +now, { clock, once: true });
          if (!result.done) return stop(result.uncertain ? "uncertain" : "failed");
        }
      }
      await complete([doneJob(job)], ["UPDATE users SET pin_message_id=NULL,pin_date=NULL WHERE user_id=? AND pin_message_id=?", id, messageId]);
    } else if (job.kind === "pin") {
      if (user.paused || user.auto_pin === false || user.auto_pin === 0) { await finishJob(store, job, "cancelled"); return; }
      const today = dateInTimezone(now, "Europe/Minsk");
      const old = user.pin_date && user.pin_date < today;
      const projection = "SELECT date,parts,mode,schedule_payload FROM cards WHERE user_id=? AND group_id=? AND date";
      const cards = await store.all(projection + ">=? " + (old ? "UNION ALL " + projection + "=? " : "") + "ORDER BY date",
        id, user.group_id, today, ...(old ? [id, user.group_id, user.pin_date] : []));
      const decoded = cards.map(c => ({ ...c, parts: JSON.parse(c.parts), schedule: c.schedule_payload ? JSON.parse(c.schedule_payload) : null }));
      const desired = choosePersonalPin(pinCards(decoded), currentPin(user), now, payload.verify === true);
      if (!desired) {
        if (!await expiredPin(store, user, decoded, now, payload.emptyDataset)) { await finishJob(store, job); return; }
        const messageId = user.pin_message_id;
        const prior = await store.first("SELECT status FROM jobs WHERE id=?", id + ":unpin:" + messageId);
        if (prior?.status === "uncertain" || prior?.status === "pending") { await finishJob(store, job, "cancelled"); return; }
        const result = await telegramOperation(store, client, user, "expire-pin:" + messageId, "unpinChatMessage",
          { chat_id: id, message_id: messageId }, +now, { clock, once: true });
        if (result.done || result.uncertain || result.failed) {
          const schedules = teacher ? decoded.filter(c => c.date >= today && c.schedule).map(c => c.schedule)
            : await store.schedulesForDates(user.group_id, cards.map(c => c.date));
          const next = await nextDue(store, { ...user, pin_message_id: null, pin_date: null }, schedules, decoded, now);
          if (result.done) await complete([doneJob(job)], ["UPDATE users SET pin_message_id=NULL,pin_date=NULL,next_due=? WHERE user_id=?", next, id]);
          else await complete([finishJobStatement(job, result.uncertain ? "uncertain" : "failed")],
            ["UPDATE users SET next_due=? WHERE user_id=?", next, id]);
        } else await applyOutcome(store, job, result);
        return;
      }
      const samePin = desired.messageId === user.pin_message_id && desired.date === user.pin_date;
      if (samePin && payload.verify) {
        let chat;
        try {
          checkBackgroundHeadroom(store);
          chat = await client.call("getChat", { chat_id: id });
        } catch (error) {
          if (!error.apiRejected || error.errorCode === 429) {
            await applyOutcome(store, job, { retryAt: now.getTime() + Math.max(5, Number(error.parameters?.retry_after) || 0) * 1000 });
          } else await finishJob(store, job, "failed");
          return;
        }
        if (chat?.pinned_message?.message_id === desired.messageId) { await finishJob(store, job); return; }
      }
      const result = await op(`pin:${user.epoch}:${job.revision}:${desired.messageId}`, "pinChatMessage", { chat_id: id, message_id: desired.messageId, disable_notification: true });
      if (result.missingPin) {
        if (teacher) { await finishJob(store, job, "failed"); return; }
        // Only a definite missing-message response permits replacement. Preserve
        // the old ID in the send key so a crash/timeout cannot duplicate it.
        const card = cards.find(c => c.date === desired.date);
        const parts = JSON.parse(card.parts);
        parts[0] = { ...parts[0], id: null, hash: null, replacementFor: desired.messageId };
        await store.batch([
          ["UPDATE cards SET parts=? WHERE user_id=? AND group_id=? AND date=?", JSON.stringify(parts), id, user.group_id, desired.date],
          store.jobStatement(user, "card", desired.date, { priority: 0, due: now.getTime(), payload: payload.manual ? { manual: true } : {} }),
          doneJob(job),
        ]);
        return;
      }
      if (await applyOutcome(store, job, result)) {
        // Pin announcements removed: the automatic pin itself is sufficient
        if (samePin) { await finishJob(store, job); return; }
        const schedules = teacher ? decoded.map(c => c.schedule).filter(Boolean)
          : await store.schedulesForDates(user.group_id, cards.map(c => c.date));
        const next = await nextDue(store, { ...user, pin_message_id: desired.messageId, pin_date: desired.date }, schedules, decoded, now);
        // Persist the new pin and its deadline in one row update. Leave the
        // indexed deadline out of the statement when it is already current.
        const pin = user.next_due === next
          ? ["UPDATE users SET pin_message_id=?,pin_date=? WHERE user_id=?", desired.messageId, desired.date, id]
          : ["UPDATE users SET pin_message_id=?,pin_date=?,next_due=? WHERE user_id=?", desired.messageId, desired.date, next, id];
        const statements = [];
        if (user.pin_message_id && user.pin_message_id !== desired.messageId) statements.push(store.jobStatement(user, "unpin", String(user.pin_message_id), { priority: payload.manual ? 1 : 2, due: now.getTime(), payload: {
          messageId: user.pin_message_id, manual: true, publication: payload.publication,
        } }));
        statements.push(doneJob(job));
        await complete(statements, pin);
      }
    } else if (job.kind === "card") {
      if (teacher && (payload.teacher.date !== job.date || !await store.first(
        "SELECT 1 FROM active_versions WHERE date=? AND dataset_id=?", job.date, payload.teacher.dataset))) {
        await finishJob(store, job, "superseded"); return;
      }
      const snapshot = teacher ? { schedule: payload.teacher, card: await store.card(user, job.date) }
        : await store.scheduleAndCard(user, job.date);
      if (!snapshot) {
        // Keep a previously published card (including its pin) intact. A new
        // notice uses the same send identity a future real card would use.
        if (payload.missingNotice?.group !== user.group_id || user.paused
          || (await store.card(user, job.date))?.parts.length) {
          await finishJob(store, job, 'cancelled');
          return;
        }
        const text = missingGroupText(user, job.date);
        const keyboard = { inline_keyboard: [] };
        const result = await op(`send-card:${user.group_id}:${job.date}:0`, 'sendMessage', sendBody(text, keyboard, !user.sound));
        if (await applyOutcome(store, job, result)) {
          const hash = result.result.content_hash;
          if (hash !== digest([text, keyboard])) {
            await finishJob(store, job, 'cancelled');
            return;
          }
          await complete([
            ['INSERT INTO cards(user_id,group_id,date,parts) VALUES(?,?,?,?)', id, user.group_id, job.date,
              JSON.stringify([{ id: result.result.message_id, hash }])],
            doneJob(job),
          ]);
        }
        return;
      }
      const { schedule } = snapshot;
      const card = snapshot.card ?? { parts: [], mode: "compact", schedule: null };
      const lessonChanges = lessonDetailsChanges(schedule, card);
      const options = { mode: payload.mode ?? card.mode, now, branded: brandedMenu, lessonChanges, miniAppUrl };
      const rendered = teacher ? renderTeacher(schedule, user, options)
        : homeworkOnCard(renderPersonal(schedule, user, options), schedule, user, await readCardHomework(store, user, now, schedule.date), brandedMenu);
      const parts = [...card.parts];
      const count = Math.max(parts.length, rendered.parts.length);
      let changed = false;
      for (let index = 0; index < count; index++) {
        const text = rendered.parts[index] ?? t(user).emptyPart;
        const keyboard = index === 0 ? rendered.keyboard : { inline_keyboard: [] };
        const hash = digest([text, keyboard]);
        const verify = index === 0 && (Boolean(payload.verifyMessageId) && parts[index]?.id === payload.verifyMessageId
          || needsLegacyPinTheme(user, card, brandedMenu));
        if (!verify && (parts[index]?.hash === hash || (!index && !teacher && matchesCardScreen(parts[index]?.hash, text, keyboard)))) continue;
        if (payload.existingOnly && !parts[index]?.id) { await finishJob(store, job, "cancelled"); return; }
        if (changed) {
          // One API operation per lane; persist progress before continuing.
          await store.run("INSERT INTO cards(user_id,group_id,date,parts) VALUES(?,?,?,?) ON CONFLICT(user_id,group_id,date) DO UPDATE SET parts=excluded.parts WHERE cards.parts IS NOT excluded.parts",
            id, user.group_id, job.date, JSON.stringify(parts));
          return;
        }
        const method = parts[index]?.id ? "editMessageText" : "sendMessage";
        const body = { ...sendBody(text, keyboard, !user.sound), ...(parts[index]?.id ? { message_id: parts[index].id } : {}) };
        const key = method === "sendMessage" ? `send-card:${user.group_id}:${job.date}:${index}${parts[index]?.replacementFor ? ":replace:"+parts[index].replacementFor : ""}`
          : `edit-card:${user.epoch}:${job.revision}:${user.group_id}:${job.date}:${index}:${parts[index].id}:${hash}`;
        const result = await op(key, method, body, index === 0 && brandedMenu);
        if (!teacher && result.failed && result.replaceable && parts[index]?.id && !payload.existingOnly) {
          parts[index]={...parts[index],id:null,hash:null,replacementFor:parts[index].id};
          await store.run("UPDATE cards SET parts=? WHERE user_id=? AND group_id=? AND date=?", JSON.stringify(parts),id,user.group_id,job.date);
          return;
        }
        if (await applyOutcome(store, job, result)) {
          const metadata = index === 0 && lessonChanges ? { lessonChanges } : {};
          const themeAccepted = result.result.themeAccepted;
          parts[index] = { ...metadata, id: parts[index]?.id ?? result.result.message_id, hash: method === "sendMessage" ? result.result.content_hash : hash,
            ...(themeAccepted === undefined ? {} : { themeAccepted }) };
          if (parts[index].hash !== hash) {
            // A recovered receipt may contain an older render. Keep its ID and
            // let the next lane edit it before completing schedule metadata.
            await store.run("INSERT INTO cards(user_id,group_id,date,parts) VALUES(?,?,?,?) ON CONFLICT(user_id,group_id,date) DO UPDATE SET parts=excluded.parts WHERE cards.parts IS NOT excluded.parts",
              id, user.group_id, job.date, JSON.stringify(parts));
            return;
          }
          changed = true;
          if (verify && count > 1) {
            await store.run("UPDATE jobs SET payload=? WHERE id=? AND revision=?", JSON.stringify({ ...payload, verifyMessageId: null }), job.id, job.revision);
          }
        } else return;
      }
      const changes = teacher ? [teacherChange(schedule, user, brandedMenu)] : subjectChanges(card.schedule, schedule, user.language);
      if (parts[0]?.lessonChanges !== lessonChanges) {
        if (lessonChanges) parts[0].lessonChanges = lessonChanges;
        else delete parts[0].lessonChanges;
        changed = true;
      }
      const statements = [];
      const serialized = JSON.stringify(schedule);
      if (teacher && options.mode !== card.mode) {
        statements.push(["UPDATE cards SET mode=? WHERE user_id=? AND group_id=? AND date=?", options.mode, id, teacherGroup, job.date]);
        card.mode = options.mode;
      }
      if (changed || card.schedule_hash !== schedule.hash || card.schedule_payload !== serialized) {
        statements.push(["INSERT INTO cards(user_id,group_id,date,parts,schedule_hash,schedule_payload) VALUES(?,?,?,?,?,?) ON CONFLICT(user_id,group_id,date) DO UPDATE SET parts=excluded.parts,schedule_hash=excluded.schedule_hash,schedule_payload=excluded.schedule_payload WHERE cards.parts IS NOT excluded.parts OR cards.schedule_hash IS NOT excluded.schedule_hash OR cards.schedule_payload IS NOT excluded.schedule_payload",
          id, user.group_id, job.date, JSON.stringify(parts), schedule.hash, serialized]);
      }
      if (card.schedule && card.schedule.hash !== schedule.hash && changes.length && user.changes && !user.paused) {
        // An alert is coalesced by date. A restart never replays intermediate
        // versions; the latest text replaces a still-pending alert.
        statements.push(store.jobStatement(user, "alert", `change:${job.date}`, { priority: 1, due: now.getTime(),
          payload: { ...(teacher && { teacherAlert: true }), texts: teacher ? changes : noticeParts(`${t(user).changed} · ${job.date}`, changes),
            scheduleHash: schedule.hash, date: job.date } }));
      }
      if (!user.paused && !payload.history && !payload.existingOnly) {
        const { cards, schedules } = await loadCards(store, user, job.date, now);
        if (!teacher && card.schedule_hash !== schedule.hash) {
          for (const date of await affectedHomeworkCards(store, user, now, schedule.date, card.schedule, cards)) {
            if (!await store.first("SELECT 1 FROM jobs WHERE id=? AND status='pending' AND epoch=?", `${id}:card:${date}`, user.epoch))
              statements.push(store.jobStatement(user, "card", date, { priority: 3, due: now.getTime(), payload: { existingOnly: true } }));
          }
        }
        cards.push({ ...card, date: job.date, parts, schedule });
        statements.push(...await pinStatement(store, user, cards, now, payload.manual === true, payload.publication));
        schedules.push(schedule);
        const next = await nextDue(store, user, schedules, cards, now);
        if (user.next_due !== next) return complete([...statements, doneJob(job)], dueStatement(user, next));
      }
      statements.push(doneJob(job));
      await complete(statements);
    } else await finishJob(store, job, "cancelled");
  }, { deliveryMode: catchUp ? undefined : jobMode, dueOnly: catchUp, onInbox, clock, ideaJob });
}

// A profile lease protects today's and tomorrow's single-part receipts.
// Other dates and legacy locks still need an explicit pre-send marker.
async function editDueCard(store, user, candidate, next, date, { client, clock, token, complete, lockGuard, deferEditStamp }) {
  const { card, rendered, hash } = candidate;
  const id = user.user_id, group = user.group_id, day = card.date;
  const original = JSON.stringify(card.parts);
  const pending = JSON.stringify([{ ...card.parts[0], hash: null }]);
  const teacher = group === teacherGroup;
  const guard = lockGuard + (teacher
    ? " AND EXISTS(SELECT 1 FROM users WHERE user_id=? AND group_id IS NULL AND epoch=? AND paused=0 AND blocked=0 AND next_due=?)"
      + " AND EXISTS(SELECT 1 FROM active_versions WHERE date=? AND dataset_id=?)"
    : " AND EXISTS(SELECT 1 FROM users WHERE user_id=? AND group_id=? AND epoch=? AND paused=0 AND blocked=0 AND next_due=?)"
      + " AND EXISTS(SELECT 1 FROM active_versions a JOIN snapshots s ON a.dataset_id=s.dataset_id WHERE a.date=? AND s.group_id=? AND s.hash=?)");
  const args = teacher ? [id, token, id, user.epoch, user.next_due, day, card.schedule.dataset]
    : [id, token, id, group, user.epoch, user.next_due, day, group, card.schedule_hash];
  const update = "UPDATE cards SET parts=? WHERE user_id=? AND group_id=? AND date=? AND parts=?" + guard;
  const today = dateInTimezone(date, "Europe/Minsk");
  const protectedEdit = deferEditStamp && (day === today || day === addDays(today, 1));
  const before = protectedEdit ? original : pending;
  const idle = " AND NOT EXISTS(SELECT 1 FROM jobs WHERE user_id=? AND status='pending')"
    + " AND NOT EXISTS(SELECT 1 FROM inbox WHERE user_id=? AND status='pending')";
  if (protectedEdit) {
    if (!await store.first("SELECT 1 FROM cards WHERE user_id=? AND group_id=? AND date=? AND parts=?" + guard + idle,
      id, group, day, original, ...args, id, id)) return false;
  } else if (!(await store.run(update + idle, pending, id, group, day, original, ...args, id, id)).meta.changes) return false;
  const stamp = protectedEdit ? at => deferEditStamp(at, [
    "UPDATE cards SET parts=? WHERE user_id=? AND group_id=? AND date=? AND parts=?" + lockGuard,
    pending, id, group, day, original, id, token,
  ]) : deferEditStamp;
  const part = card.parts[0];
  const result = await telegramOperation(store, client, user, "", "editMessageText", {
    chat_id: id, message_id: part.id, text: rendered.parts[0], parse_mode: "HTML",
    disable_web_page_preview: true, disable_notification: !user.sound, reply_markup: rendered.keyboard,
  }, date.getTime(), { queuedEdit: true, checkCardTheme: rendered.parts[0].includes("<tg-emoji "), clock, deferEditStamp: stamp });
  if (result.blocked) return true; // telegramOperation already disabled the recipient.
  const statements = [];
  let expectedParts = before;
  if (result.done || (result.replaceable && !teacher)) {
    const updated = result.done ? { ...part, hash, themeAccepted: result.result.themeAccepted }
      : { ...part, id: null, hash: null, replacementFor: part.id };
    const parts = [updated];
    expectedParts = JSON.stringify(parts);
    statements.push([update, expectedParts, id, group, day, before, ...args]);
  }
  const cardGuard = " AND EXISTS(SELECT 1 FROM cards WHERE user_id=? AND group_id=? AND date=? AND parts=?)";
  const cardArgs = [id, group, day, expectedParts];
  if (!result.done) {
    // Recheck ownership in the same transaction as the fallback enqueue.
    const job = store.jobStatement(user, 'card', day, { priority: 3, due: result.retryAt ?? date.getTime(),
      payload: teacher ? { teacher: card.schedule, existingOnly: true } : {} });
    job[0] = job[0].replace("VALUES(?,?,?,?,?,?,?,?)", "SELECT * FROM (VALUES(?,?,?,?,?,?,?,?)) WHERE 1=1" + guard + cardGuard)
      + " WHERE jobs.status<>'pending'";
    job.push(...args, ...cardArgs);
    statements.push(job);
    if (result.failed && (teacher || !result.replaceable))
      statements.push(["UPDATE jobs SET status='failed' WHERE id=? AND revision=(SELECT value FROM job_revision_sequence WHERE id=1)", job[1]]);
  }
  await complete(statements, ["UPDATE users SET next_due=? WHERE user_id=?" + guard + cardGuard, next, id, ...args, ...cardArgs]);
  return true;
}

async function enqueueDueLocked(store, fresh, date, brandedMenu, direct) {
  const now = date.getTime(), { schedules: loaded, cards } = await loadCards(store, fresh, "", date);
  // An expiry check must not revive old edits (or recreate deleted messages).
  // Preserve earlier overdue deadlines, including midnight status changes.
  const today = dateInTimezone(date, "Europe/Minsk");
  const schedules = fresh.pin_date && fresh.pin_date < today && fresh.next_due >= pinMorning(today)
    ? loaded.filter(s => s.date >= today) : loaded;
  const through = schedules.at(-1)?.date;
  const teacher = fresh.group_id === teacherGroup;
  const homework = through && !teacher ? await readCardHomework(store, fresh, date, through) : null;
  const statements = [];
  let candidate;
  for (const schedule of schedules) {
    const card = cards.find(c => c.date === schedule.date);
    // New publications are queued by durable fanout, never by a clock tick.
    if (!card) continue;
    const options = { mode: card.mode, now: date, branded: brandedMenu, lessonChanges: lessonDetailsChanges(schedule, card) };
    const rendered = teacher ? renderTeacher(schedule, fresh, { ...options, miniAppUrl: direct?.miniAppUrl })
      : homeworkOnCard(renderPersonal(schedule, fresh, options), schedule, fresh, homework, brandedMenu);
    const count = Math.max(card.parts.length, rendered.parts.length);
    // Older receipts recorded the intended hash even after losing custom emoji.
    // Check just the active pin on a scheduled pass, alongside ordinary edits.
    if ((!teacher && needsLegacyPinTheme(fresh, card, brandedMenu)) || !Array.from({ length: count }, (_, i) =>
      matchesCardScreen(card.parts[i]?.hash, rendered.parts[i] ?? t(fresh).emptyPart, i ? undefined : rendered.keyboard)).every(Boolean)) {
      const pending = await store.first("SELECT 1 FROM jobs WHERE id=? AND status='pending' AND epoch=?", `${fresh.user_id}:card:${schedule.date}`, fresh.epoch);
      if (!pending) {
        statements.push(store.jobStatement(fresh, "card", schedule.date, { priority: 3, due: now,
          payload: teacher ? { teacher: schedule } : {} }));
        if (direct && count === 1 && card.parts[0]?.id && rendered.parts.length === 1
          && card.schedule_hash === schedule.hash && card.schedule_payload === JSON.stringify(schedule))
          candidate = { card, rendered, hash: digest([rendered.parts[0], rendered.keyboard]) };
      }
    }
  }
  statements.push(...await pinStatement(store, fresh, cards, date));
  const next = await nextDue(store, fresh, schedules, cards, date);
  if (candidate && statements.length === 1 && fresh.last_api_at <= now - actionInterval
    && await editDueCard(store, fresh, candidate, next, date, direct)) return { handled: true };
  if (fresh.next_due !== next) statements.push(dueStatement(fresh, next));
  await store.batch(statements);
  return { next };
}

export async function enqueueDue(store, now = Date.now(), userId = null, brandedMenu = false) {
  const users = userId === null
    ? await store.all("SELECT * FROM users WHERE paused=0 AND blocked=0 AND next_due IS NOT NULL AND next_due<=? ORDER BY next_due LIMIT 4", now)
    : await store.all("SELECT * FROM users WHERE user_id=? AND paused=0 AND blocked=0 AND next_due<=?", userId, now);
  for (const user of users) {
    await store.lock(user.user_id, now, async () => {
      const fresh = await store.user(user.user_id);
      if (!fresh || fresh.paused || fresh.blocked || fresh.next_due === null || fresh.next_due > now) return;
      await enqueueDueLocked(store, fresh.group_id ? fresh : { ...fresh, group_id: teacherGroup }, new Date(now), brandedMenu);
    });
  }
}
export async function deliveryHealth(store, now = new Date(), currentJob = null) {
  const due = await store.first("SELECT COUNT(*) count,MIN(next_due) oldest FROM users WHERE paused=0 AND blocked=0 AND next_due<=?", now.getTime());
  const jobs = await store.first("SELECT COUNT(*) count,MIN(j.due) oldest FROM jobs j INDEXED BY jobs_ready CROSS JOIN users u ON u.user_id=j.user_id WHERE j.status='pending' AND j.due<=? AND u.blocked=0"
    + (currentJob ? " AND j.id<>?" : ""), now.getTime(), ...(currentJob ? [currentJob] : []));
  const lag = value => value == null ? 0 : Math.max(0, Math.floor((now.getTime()-value)/1000));
  const dueLagSeconds = lag(due.oldest), jobLagSeconds = lag(jobs.oldest);
  const late = Math.max(dueLagSeconds, jobLagSeconds) > (backgroundPolicy(now).staleAfterMs / 1000);
  return { dueUsers: due.count, dueLagSeconds, pendingJobs: jobs.count, jobLagSeconds, late };
}
// Owner status: first whether everything reaches people, then the technical part.
// Old failures and unconfirmed sends are history; only the last 24 hours warn.
const RECENT_MS = 24 * 3600000;
export function waitText(seconds) {
  if (!seconds) return "без задержки";
  if (seconds < 60) return "меньше минуты";
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? minutes + " мин" : Math.floor(minutes / 60) + " ч" + (minutes % 60 ? " " + (minutes % 60) + " мин" : "");
}
export async function diagnosticText(store, now = new Date(), delivery = null, { showUpdateRating = false, sourceError, currentJob, branded } = {}) {
  delivery ??= await deliveryHealth(store, now, currentJob);
  const since = now.getTime() - RECENT_MS;
  const uncertain = await store.first("SELECT COUNT(*) count,SUM(method='sendMessage' AND instr(id,':send-card:')>0) cards "
    + "FROM operations WHERE (status='uncertain' OR (status='started' AND method IN ('sendMessage','sendRichMessage','sendWidget'))) "
    + "AND status>'' AND started_at>=?", since);
  const failed = await store.first("SELECT COUNT(*) count,COUNT(DISTINCT j.user_id) people,"
    + "SUM(j.kind='card') cards,SUM(j.kind='reply') replies,"
    + "COUNT(DISTINCT CASE WHEN j.kind='card' AND o.status='failed' AND json_extract(o.result,'$.code')=400 "
    + "AND json_extract(o.result,'$.class')='chat_not_found' THEN j.user_id END) needsStart "
    + "FROM jobs j LEFT JOIN users u ON u.user_id=j.user_id AND u.epoch=j.epoch AND u.blocked=0 AND u.paused=0 "
    + "LEFT JOIN operations o ON o.id=j.user_id||':send-card:'||u.group_id||':'||j.date||':0' "
    + "WHERE j.status='failed' AND j.id>'' AND j.due BETWEEN ? AND ?", since, +now);
  const source = sourceError ?? await store.setting("source-error", null);
  const today = dateInTimezone(now, "Europe/Minsk");
  const dates = showUpdateRating ? await store.all(
    "SELECT a.date,(SELECT group_concat(group_id, ', ') FROM snapshots WHERE dataset_id=a.dataset_id "
    + "AND json_type(payload,'$.degraded')='object') bad FROM active_versions a "
    + "WHERE a.date=? OR a.date=(SELECT min(date) FROM active_versions WHERE date>?) ORDER BY a.date", today, today) : [];
  const summary = (label, row) => label + (row ? " " + row.date + " · " + (row.bad ? "сверить с PDF: " + row.bad : "ок") : " · PDF нет");
  const budget = await store.first("SELECT * FROM budgets WHERE day=?", now.toISOString().slice(0, 10));
  const policy = backgroundPolicy(now);
  const mode = budget && store.backgroundPaused(budget) ? 'saving' : 'normal';
  const appUsage = showUpdateRating ? await miniAppUsageText(store, now) : "";
  const maintenance = showUpdateRating && maintenanceHealth(await store.setting(maintenanceKey), +now);
  const number = value => Number(value ?? 0).toLocaleString("ru-RU").replace(/\s/gu, " ");
  const [requests, reads, writes] = store.budgetLimits("service");
  const usage = (label, used, limit) => `${label}: ${number(used)} из ${number(limit)} · ${Math.round(used * 100 / limit)}%`;
  const remaining = limit => number(Math.max(0, limit - budget.rows_written));
  const other = failed.count - failed.cards - failed.replies;
  const title = (icon, label) => showUpdateRating ? themeIcon(icon, branded) + " <b>" + label + "</b>" : label;
  const saving = mode === "saving";
  const limited = await store.setting("429", 0);
  return [
    title(delivery.late || saving ? "live" : "completed",
      delivery.late ? "Доставка опаздывает" : saving ? "Фон на паузе" : "Доставка вовремя"),
    `В очереди сейчас: ${delivery.pendingJobs}` + (delivery.pendingJobs ? " · " + waitText(delivery.jobLagSeconds) : ""),
    delivery.dueUsers ? `Ждут обновления карточки: ${delivery.dueUsers} · дольше всех ${waitText(delivery.dueLagSeconds)}`
      : "Ждут обновления карточки: никто",
    "Режим: " + (saving ? "экономия, фон на паузе" : policy.night ? "ночной · обновления раз в 15 мин" : "обычный · обновления каждую минуту"),
    "",
    "Парсер PDF: " + (source ? "ошибка, оставлена прошлая версия" : dates.some(row => row.bad) ? "есть замечания" : "ок"),
    ...(showUpdateRating ? [summary("Сегодня", dates.find(row => row.date === today)),
      summary("Следующая дата", dates.find(row => row.date > today))] : []),
    "",
    title("table", "Бюджет D1 · Personal"),
    ...(budget ? [usage("Записи", budget.rows_written, writes), usage("Чтения", budget.rows_read, reads),
      usage("Запросы", budget.requests, requests),
      `До 03:00 Минска осталось записей: ${remaining(writes)}`,
      `До паузы фона по записям: ${remaining(store.quota.background)}`] : ["За эти сутки данных пока нет"]),
    ...(maintenance ? ["", ...(maintenance.day === now.toISOString().slice(0, 10)
      ? [`Очистка за сутки: до ${number(maintenance.spent)} из 5 000 записей`] : []),
      ...(maintenance.deferred === "budget" ? ["Очистка отложена по прогнозу расхода D1"]
        : maintenance.deferred === "delivery" ? ["Последнюю очистку отложили из-за доставки"] : []),
      ...maintenance.warnings] : []),
    ...(appUsage ? ["", appUsage] : []),
    ...(limited ? [`Ограничения Telegram (429) всего: ${number(limited)}`] : []),
    ...(failed.count || uncertain.count ? ["", title("live", "За последние 24 часа"),
      ...(failed.count ? [`Не выполнено заданий: ${failed.count} · пользователей: ${failed.people}`,
        [failed.cards && "Карточки: " + failed.cards, failed.replies && "Ответы: " + failed.replies,
          other && "Другие задания: " + other].filter(Boolean).join(" · ")] : []),
      ...(failed.needsStart ? [`Нужно отправить боту /start в личке · пользователей: ${failed.needsStart}`] : []),
      ...(uncertain.count ? [`Без подтверждения доставки: ${uncertain.count}`
        + (uncertain.cards ? ` · карточек: ${uncertain.cards}` : ""), "Автоповтора нет, чтобы не было дублей"] : [])] : []),
  ].join("\n");
}
