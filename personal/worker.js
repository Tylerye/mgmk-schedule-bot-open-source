import { GroupBudget, groupDeliveryRows, dueSlots } from "../src/personal/group-budget.js";
import { creditSample, prepareProbe, saveProbe, startProbe } from "../src/personal/rpc-probe.js";
import { pendingPublications, claimPublication, ownsPublication } from "../src/personal/night-publication.js";
import { reminderAllowed, reminderTime, reminderCandidates, sendReminder } from "../src/personal/homework-reminder.js";
import { bearerMatches } from "../src/secret-compare.js";
import { deliveryInboxPriority, PersonalStore } from "../src/personal/store.js";
import { admittedUpdate, earlierScreenReply, enqueuePersonalUpdate, enqueueStatement, isInlineNavigation, isScheduleTap, processPersonalInbox, screenHandoffMs } from "../src/personal/inbox.js";
import { activeSourceStatus, beginDataset, stageSchedules, finishDataset, fanoutBatch, mergeCatalogObservations, MAX_STAGE_BYTES, MAX_STAGE_SCHEDULES } from "../src/personal/ingest.js";
import { deliverUser, deliveryChatInterval, diagnosticText, sendInterval } from "../src/personal/delivery.js";
import { TelegramClient } from "../src/telegram.js";
import { activateWeeklyPlan, weeklySourceStatus } from "../src/personal/weekly-plan.js";
import { readJson, InputError } from "../cloudflare/request-json.js";
import { validHomeworkUpdate } from "../src/personal/update.js";
import { pilotAllowed } from "../cloudflare/personal-relay.js";
import { commandsWhenIdle, manualJobsOnly } from '../src/personal/quota.js';
import { backgroundPolicy } from '../src/background-policy.js';
import { deliveryHealth } from '../src/personal/delivery.js';
import { albumDelay, attachmentKeyValid, homeworkAttachmentKey } from "../src/personal/homework-media.js";
import { enqueueHomeworkMedia } from "../src/personal/homework-media-inbox.js";
import { appEnabled, miniAppMenuUrl, previewAllowed } from "../src/personal/miniapp-access.js";
import { appMedia, miniAppView } from "../src/personal/miniapp.js";
import { beginReviewPhoto, readReviewPhoto, reviewAccountAllowed, reviewBoard, reviewRequest, saveReviewPhoto } from "../src/personal/reviews.js";
import { directoryView, reserveDirectoryRead } from "../src/personal/miniapp-directory.js";
import { noticeRecipients, readTeacherItems, rememberPreview } from "../src/personal/teacher-notices.js";
import { teacherWeek } from "../src/personal/teacher-day.js";
import { nextTeacherCheck, publishTeacher } from "../src/personal/teacher-publication.js";
import { teacherGroup } from "../src/personal/teacher-card.js";
import { appAction, canAttach, itemIdValid } from "../src/personal/miniapp-actions.js";
import { readHomework, homeworkMediaCaption } from "../src/personal/homework.js";
import { enqueueParserAlert, validParserAlert } from "../src/personal/parser-alert.js";
import { accountPrivacy, deleteAccount, deletionState, privacyAccountStatement, privacyVersion } from "../src/personal/privacy.js";
import { maintainPersonalRecords } from "../src/personal/retention.js";
import { maintenanceHealth, maintenanceKey } from "../src/personal/queue-retention.js";
import { changeIdea, ideaRequest, ideasAllowed, ideasView } from "../src/personal/ideas.js";
import { answerInline, INLINE_QUERY_LIMIT } from "../src/personal/inline.js";

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const logger = { info() {}, warn() {}, error() {} }; // Do not log user payloads.
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const FINISH_PUMP_MS = 24000;
const CRON_PUMP_MS = 50000;
const FINISH_SETTLE_MS = 29000;
const DELIVERY_WAVE_USERS = 44;
const STALE_INBOX_MS = 30 * 60000, BUSY_SKIP_LIMIT = 30;
const uploadConflict = reason => json({ ok: false, reason }, 409);
async function mediaReceipt(store, input, result) {
  if (!input.compact) return json(result);
  // Read after commit, including when another request completed this ID.
  const { userId, requirePrivacy } = input;
  const row = await store.first("SELECT s.value,u.group_id FROM settings s JOIN users u ON u.user_id=? "
    + "WHERE s.key=? AND u.blocked=0"
    + (requirePrivacy ? " AND EXISTS(SELECT 1 FROM privacy_accounts WHERE user_id=u.user_id AND deleting=0)" : ""),
    userId, "homework:" + userId);
  const item = row && JSON.parse(row.value).items.find(i => i.group === row.group_id && String(i.id) === String(input.itemId ?? input.id));
  if (!item) return json(result); // Main falls back to the canonical bootstrap.
  return json({ ...result, item: { id: item.id, media: await appMedia(item) } });
}
function priorUpload(row, cutoff) {
  if (row.status === "pending" || (row.status === "uploading" && row.received_at > cutoff))
    return uploadConflict("upload_busy");
  if (row.status === "uploading" || row.status === "conflict") return uploadConflict("upload_uncertain");
  return json({ ok: false }, 409);
}
async function uploadUser(store, input, group) {
  const user = await store.user(input.userId, { privacy: input.requirePrivacy });
  if (!user?.user_id || user.blocked || user.group_id !== group
    || (input.requirePrivacy && (!user.privacy_id || user.privacy_deleting))) return null;
  return user;
}
async function inboxConflict(store, env, update, status) {
  if (update.action !== "hw:media") return json({ ok: false }, 409);

  const state = await readHomework(store, update.userId);
  const item = state.items.find(entry => String(entry.id) === String(update.id));
  if (!item || !await uploadUser(store, update, item.group)) return json({ ok: false }, 403);
  return uploadConflict(status === "pending" ? "upload_busy" : "upload_uncertain");
}
// The update enters the queue only when the budget reservation before it in
// the same batch changed its row: a refused tap is never visible to Cron.
const admitAfterReserve = ([sql, ...args]) => [sql + " AND changes()=1", ...args];
const DELIVERY_LANES = 6;
// Seek to each distinct priority so sparse queues can use the due bound.
const pendingPriorities = "WITH RECURSIVE priorities(priority) AS ("
  + "SELECT MIN(priority) FROM jobs WHERE status='pending' UNION ALL "
  + "SELECT (SELECT MIN(j.priority) FROM jobs j WHERE j.status='pending' AND j.priority>priorities.priority) "
  + "FROM priorities WHERE priority IS NOT NULL) ";
const priorityRange = " AND priority IN (SELECT priority FROM priorities)";

async function internal(env, path) {
  const r = await env.SELF.fetch(`https://personal.internal${path}`, { method: "POST", headers: { authorization: `Bearer ${env.PERSONAL_SHARED_SECRET}` }, body: "{}" });
  if (!r.ok) throw new Error(`Personal lane failed: ${r.status}`);
  return r.json();
}
async function profileLinks(env, userId) {
  if (!env.LEGACY || !env.PERSONAL_SHARED_SECRET) throw Error("Main service unavailable");
  const response = await env.LEGACY.fetch("https://legacy.internal/internal/personal/privacy-links", {
    method: "POST", headers: { authorization: `Bearer ${env.PERSONAL_SHARED_SECRET}`, "content-type": "application/json" },
    body: JSON.stringify({ userId }), signal: AbortSignal.timeout(3000),
  });
  const result = response.ok && await response.json();
  if (typeof result.teacher !== "boolean" || typeof result.shared !== "boolean") throw Error("Profile check deferred");
  return result;
}
async function eraseMainAccount(env, userId) {
  if (!env.LEGACY) throw new Error("Main service unavailable");
  const result = await env.LEGACY.fetch("https://legacy.internal/internal/personal/privacy-delete", {
    method: "POST", headers: { authorization: `Bearer ${env.PERSONAL_SHARED_SECRET}`, "content-type": "application/json" },
    body: JSON.stringify({ userId }),
  });
  if (!result.ok || !(await result.json()).deleted) throw new Error("Main deletion deferred");
}
async function kick(env, { inbox = true, delivery = true, due = false, fanout = false, resume = "", deadline = Date.now() + FINISH_PUMP_MS } = {}) {
  // Bounded orchestration: each inbox/user runs in a separate HTTP invocation
  // with its own CPU budget. A minute Cron resumes after isolate termination.
  let calls = 0;
  // Users whose update was busy stay skipped for the rest of this pump.
  const busyUsers = new Set();
  // Fresh fanout inserts a dense wave of immediately due rows. The ordered
  // index can stop at the first entries, without enumerating priorities.
  const deliveryPath = fanout || resume ? "/tick/delivery?publication=1" + resume : "/tick/delivery";
  const failedLanes = new Set();
  const run = async path => {
    calls++;
    const lane = path.split("?")[0];
    try {
      const result = await internal(env, path);
      failedLanes.delete(lane);
      return result;
    } catch {
      const retry = !failedLanes.has(lane);
      if (retry) console.warn(JSON.stringify({ event: "personal_pump_lane_error", lane }));
      failedLanes.add(lane);
      return { pending: retry, delivery: retry };
    }
  };
  // Queue a normal-sized release before selecting the first delivery wave.
  // Leave room for other work when a backlog spans more than ten batches.
  const fanoutPath = `/fanout?due=${Date.now()}`;
  for (let batch = 1; fanout && batch < 10 && Date.now() < deadline; batch++) {
    fanout = Boolean((await run(fanoutPath)).pending);
    delivery = true;
  }
  // At most four router calls per wave. Preserve the previous 48-call bound
  // but allow more delivery-only waves after fanout/due work has finished.
  while (calls <= 44 && Date.now() < deadline) {
    let nextDue = null;
    let dueAdvanced = false;
    let deliverAgain = false;
    if (fanout) { fanout = Boolean((await run(fanoutPath)).pending); delivery = true; }
    if (due) {
      const wave = await run('/tick/due');
      due = Boolean(wave.pending);
      dueAdvanced = due && wave.advanced;
      delivery ||= Boolean(wave.delivery);
    }
    if (inbox) {
      const result = await run("/tick/inbox" + (busyUsers.size ? "?skip=" + [...busyUsers].join(",") : ""));
      for (const id of result.busy ?? []) if (busyUsers.size < BUSY_SKIP_LIMIT) busyUsers.add(id);
      inbox = Boolean(result.pending);
      delivery ||= Boolean(result.delivery);
    }
    if (delivery) {
      const result = await run(deliveryPath);
      delivery = Boolean(result.pending); nextDue = result.nextDue ?? null;
      deliverAgain = delivery && result.ready === true;
      // A short Telegram-wide cooldown can clear during this pump. Waiting
      // once avoids retry writes and a whole extra Cron interval at night.
      if (result.cooldown && !inbox && !due && !fanout && nextDue < deadline) {
        await wait(Math.max(20, nextDue - Date.now()));
        delivery = true;
        continue;
      }
    }
    if (!inbox && !delivery && !due && !fanout) break;
    if (deliverAgain) continue;
    if (nextDue !== null) await wait(Math.max(100, Math.min(1100, nextDue - Date.now())));
    else if (!dueAdvanced) await wait(1100);
  }
}

export async function runReserved(env, context, { id, due, publication, owner, end, dueSlot }, failed) {
  const now = new Date();
  if (env.PERSONAL_GROUP_BUDGET !== "true" || env.PERSONAL_DELIVERY_ENABLED === "false"
    || now.getTime() >= end || !pilotAllowed(id)) throw Error("Invalid background dispatch");
  const store = new PersonalStore(env.DB, env);
  store.groupEnd = end;
  if (due) store.dueSlot = dueSlot;
  const resume = publication ? { id: publication, valid: () => ownsPublication(store, publication, owner, Date.now()) } : null;
  try {
    await deliver(store, env, context, id, now, "normal", due, false, resume);
  } catch (error) {
    // The lease has already been released or left for guarded recovery.
    // Keep the original rejection even if its parent is no longer around.
    if (failed) {
      try { await failed(store.rpcStage ?? 1, due ? 4 : store.rpcKind ?? 0); } catch { /* best effort */ }
    }
    throw error;
  }
  return { read: store.read, written: store.written, ...(failed && { kind: store.rpcKind ?? 0 }) };
}

function deliver(store, env, context, id, now, mode, catchUp, interactive, resume, ideaJob) {
  return deliverUser(store, new TelegramClient({ token: env.BOT_TOKEN, logger, timeoutMs: 8000 }), id,
    { now, mode, ownerId: env.ADMIN_USER_ID, supportDetails: env.PERSONAL_SUPPORT_DETAILS, miniAppUrl: miniAppMenuUrl(env, id),
      clock: Date.now, catchUp, resume, ideaJob, interactive, widgetEnabled: env.PERSONAL_WIDGET_ENABLED === "true", brandedMenu: env.PERSONAL_BRANDED_MENU === "true",
      onInbox: wakeAfterDelivery(env, context, id) });
}

// A moderation action has already reserved an interactive budget. Allow one
// normal chat interval outside the lease, then claim only this author's job.
async function sendIdeaNotice(store, env, context, job) {
  const author = await store.first("SELECT last_api_at FROM users WHERE user_id=? AND blocked=0", job.user_id);
  if (!author) return;
  const delay = author.last_api_at + sendInterval - Date.now();
  if (delay > 0 && delay <= sendInterval) await wait(delay);
  await deliver(store, env, context, job.user_id, new Date(), "normal", false, false, null, job.id);
}

// During skipped night ticks seek just this priority in jobs_ready. An empty
// probe reserves nothing and never starts the regular background pump.
async function retryIdeaNotices(env, context) {
  const store = new PersonalStore(env.DB, env), now = new Date();
  const jobs = await store.all("SELECT j.id,j.user_id FROM jobs j JOIN users u ON u.user_id=j.user_id "
    + "WHERE j.status='pending' AND j.priority=4 AND j.kind='idea' AND j.due<=? AND u.blocked=0 ORDER BY j.due LIMIT 4", now.getTime());
  if (!jobs.length) return;
  const budget = await store.budget(now, 1, { lane: "background" });
  try {
    if (budget.mode === "normal") for (const job of jobs) await sendIdeaNotice(store, env, context, job);
  } finally { await store.flushBudget(now); }
}

async function runUserLanes(env, store, context, users, startedAt, { due = false, publication, owner } = {}) {
  const parallel = due ? 4 : DELIVERY_LANES, startWindowMs = due ? 2200 : 8500;
  const path = id => due ? `/due/${id}` : `/delivery/${id}?background=1`
    + (publication ? `&resume=${publication}&owner=${owner}` : "");
  const group = env.PERSONAL_GROUP_BUDGET === "true" && context.exports?.Background && users.length > 1
    ? new GroupBudget(store, startedAt) : null;
  // Only pre-fund sequential starts while draining the priority-2 backlog
  // (normally automatic pins). Keep the original pacing for publications,
  // interactive work and due edits with short-lived Telegram slots.
  let prepay = !due && users.every(row => row.first_priority === 2);
  // Keep independent CPU invocations. Pipeline D1/Telegram I/O across
  // recipients while spacing starts and enforcing the durable rate gate.
  const inFlight = new Set();
  let lastStart = 0;
  let failed = 0;
  let individual = !group, dueSlot;
  try {
    for (const [index, { user_id: id }] of users.entries()) {
      if (inFlight.size >= parallel) await Promise.race(inFlight);
      if (lastStart && Date.now() - startedAt >= startWindowMs) break;
      const count = Math.min(parallel - inFlight.size, users.length - index);
      const batch = Math.min(parallel, users.length - index);
      if (prepay && !individual && !group.free && count < batch) {
        prepay = await group.reserve(batch, Date.now(), true);
      }
      if (!individual && !group.free && count > 1) {
        individual = !await group.reserve(count, Date.now());
        if (due && !individual && store.userLease) dueSlot = dueSlots(store, count);
      }
      if (lastStart) await wait(Math.max(0, 105 - (Date.now() - lastStart)));
      lastStart = Date.now();
      const p = store.probe, rpc = Boolean(group?.free);
      if (p && !rpc) p.http++;
      const failedStage = p && rpc ? (stage, kind) => {
        if (Number.isInteger(stage) && stage >= 1 && stage <= 7) p.stages[stage]++;
        if (Number.isInteger(kind) && kind >= 0 && kind <= 4) p.rejected[kind]++;
      } : undefined;
      const request = rpc
        ? group.dispatch(take => context.exports.Background({ props: { group: true } }).deliver(take, failedStage),
          { id, due, publication, owner, dueSlot })
        : internal(env, path(id));
      const lane = request.catch(() => {
        failed++;
        if (p && !rpc) p.httpFailed++;
      }).finally(() => inFlight.delete(lane));
      inFlight.add(lane);
    }
  } finally {
    await Promise.all(inFlight);
    group?.close();
  }
  if (failed) console.warn(JSON.stringify({ event: "personal_delivery_lane_error", failed }));
}

// One interactive delivery loop per user in an isolate. A second request
// wakes the running loop instead of racing it for the same lease.
const interactiveLoops = new Map();
async function deliverInteractive(env, id) {
  const key = String(id), running = interactiveLoops.get(key);
  if (running) { running.again = true; running.wake?.(); return; }
  const loop = { again: false, wake: null };
  interactiveLoops.set(key, loop);
  const pause = ms => new Promise(resolve => {
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); loop.wake = null; resolve(); }
    loop.wake = done;
  });
  try {
    do {
      loop.again = false;
      await deliverInteractiveRounds(env, id, loop, pause);
    } while (loop.again);
  } finally { interactiveLoops.delete(key); }
}

async function deliverInteractiveRounds(env, id, loop, pause) {
  // Keep CPU-isolated delivery invocations, but service the person who tapped
  // immediately instead of putting them behind four other users and a Cron.
  let busyRetries = 0;
  for (let round = 0; round < 6; round++) {
    loop.again = false;
    const result = await internal(env, `/delivery/${id}`);
    if (!result.pending || result.stopped || result.paused) return;
    if (result.busy) {
      if (busyRetries >= 2) return;
      await pause(busyRetries++ === 0 ? 140 : 320);
      continue;
    }
    const delay = Math.max(100, (result.nextDue ?? Date.now()) - Date.now());
    if (delay > 1500 && !loop.again) return;
    await pause(loop.again ? 0 : delay);
  }
}

async function processInboxRow(store, env, row, now, context) {
  const acquired = await processPersonalInbox(store, row, now, {
    ownerId: env.ADMIN_USER_ID,
    widgetEnabled: env.PERSONAL_WIDGET_ENABLED === "true",
    miniAppUrl: miniAppMenuUrl(env, row.user_id),
    reminders: reminderAllowed(env, row.user_id),
    teacherItems: user => readTeacherItems(env, user),
    syncCommands: true,
    brandedMenu: env.PERSONAL_BRANDED_MENU === "true",
    inlineClient: context && new TelegramClient({ token: env.BOT_TOKEN, logger, timeoutMs: 8000 }),
    onInbox: context && wakeAfterDelivery(env, context, row.user_id),
  });
  if (acquired?.earlier != null) return { ok:true, busy:true, earlier:acquired.earlier };
  return { ok: true, busy: acquired === false, delivery: Boolean(acquired?.delivery) };
}

async function retryInteractiveInbox(env, update) {
  const path = `/inbox/${update.update_id}`;
  const tap = update.source !== "miniapp" && (update.acknowledged || Boolean(update.callbackId));
  const deadline = Date.now() + 1500;
  for (let attempt = 0; tap || attempt < 2; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return;
    await wait(Math.min(remaining, attempt === 0 ? 140 : tap ? 120 : 320));
    let result = await internal(env, path);
    if (result.earlier != null) {
      const earlier = await internal(env, `/inbox/${result.earlier}`);
      if (earlier.busy || earlier.stopped) continue;
      result = await internal(env, path);
    }
    // Delivery releases its lease and wakes the queued update in the same tail.
    if (result.stopped || result.paused || result.handoff) return;
    if (!result.busy) {
      if (result.delivery) await deliverInteractive(env, update.userId);
      return;
    }
  }
}

function wakeAfterDelivery(env, context, userId) {
  return update_id => {
    context.waitUntil((async () => {
      const result = await internal(env, `/inbox/${update_id}`);
      if (result.busy && !result.handoff) await retryInteractiveInbox(env, { update_id, userId });
      else if (result.delivery) await deliverInteractive(env, userId);
    })().catch(() => {}));
  };
}

async function processQueuedBotUpdate(store, env, context, update, now) {
  // Keep the existing short menu path but take it off the webhook response.
  // /start is processed here as well: its own lane only added an invocation,
  // a budget reservation and an inbox read before the first reply.
  let processed = isInlineNavigation(update) || update.action === "start" || (update.action.startsWith("hw:showmedia:") && update.acknowledged === true)
    ? await processInboxRow(store, env, { update_id: update.update_id, user_id: update.userId, payload: JSON.stringify(update) }, now, context)
    : await internal(env, `/inbox/${update.update_id}`);
  for (let i = 0; processed.earlier != null && i < 4; i++) {
    const older = await internal(env, `/inbox/${processed.earlier}`);
    if (older.busy || older.stopped) break;
    processed = await internal(env, `/inbox/${update.update_id}`);
  }
  if (processed.busy && !processed.handoff) context.waitUntil(retryInteractiveInbox(env, update).catch(() => {}));
  else if (!processed.busy && !processed.stopped && processed.delivery !== false)
    context.waitUntil(deliverInteractive(env, update.userId).catch(() => {}));

}

export default {
  async fetch(request, env, context) {
    if (!bearerMatches(request, env.PERSONAL_SHARED_SECRET)) return json({ ok: false }, 403);
    if (request.method !== "POST") return json({ ok: false }, 405);
    const url = new URL(request.url);
    const path = url.pathname;
    const paused = env.PERSONAL_DELIVERY_ENABLED === "false";
    if (paused && path !== "/tick/privacy" && (path.startsWith("/tick") || path.startsWith("/delivery/") || path.startsWith('/due/') || /^\/inbox\/-?\d+$/u.test(path))) {
      return json({ ok: true, paused: true, pending: false });
    }
    const store = new PersonalStore(env.DB, env);
    const now = new Date();
    let started = false;
    // Internal relay only. A matching uploading -> terminal/pending CAS
    // consumes the reservation exactly once. Lost callbacks cannot refund.
    const resumeUpload = grant => {
      if (!grant || grant.day !== now.toISOString().slice(0, 10)) return false;
      store.reserved = grant.reserved;
      store.read += grant.read;
      store.written += grant.written;
      started = true;
      return true;
    };
    try {

      // Inline mode is read-only: no budget reservation, no counters, no writes.
      // Leaving "started" false also skips flushBudget in the finally block.
      if (path === "/inline") {
        const item = await readJson(request, 1024);
        const userId = item?.userId, query = item?.query ?? "";
        if (!Number.isSafeInteger(userId) || userId <= 0 || typeof query !== "string" || query.length > INLINE_QUERY_LIMIT)
          return json({ ok: false }, 400);
        const bot = typeof item.bot === "string" && /^[A-Za-z][A-Za-z0-9_]{3,31}$/u.test(item.bot) ? item.bot : undefined;
        return json(await answerInline(store, { userId, query, now, bot, branded: item.branded === true,
          language: item.language === "en" ? "en" : "ru" }));
      }
      if (path === "/teacher-card") {
        const item = await readJson(request, 2048);
        const id = item?.userId;
        if (paused || !miniAppMenuUrl(env, id) || !previewAllowed(env.MINIAPP_PREVIEW, id, null, env.ADMIN_USER_ID)
          || typeof item.key !== "string" || typeof item.label !== "string") return json({ ok: false }, 403);
        const interactive = Boolean(item.start || item.view);
        const details = {};
        let outcome = await publishTeacher(store, item, now, async () => {
          if (started) return true;
          const budget = await store.budget(now, 1, { lane: interactive ? "interactive" : "background" });
          started = true;
          return budget.mode === "normal";
        }, details);
        const handled = outcome === "queued";
        if (handled && item.start && item.confirmDelivery) {
          // Wait for just the first isolated round. Only a saved message ID
          // can replace a visible webhook response. Leave pinning to the loop.
          const round = await internal(env, `/delivery/${id}`);
          if (round.pending) context.waitUntil(deliverInteractive(env, id).catch(() => {}));
          const card = await store.card({ user_id: id, group_id: teacherGroup }, details.date);
          outcome = card?.parts[0]?.id ? "delivered"
            : (await store.first("SELECT status FROM jobs WHERE id=?", id + ":card:" + details.date))?.status === "pending"
              ? "pending" : "unavailable";
        } else if (handled && interactive) context.waitUntil(deliverInteractive(env, id).catch(() => {}));
        return json({ ok: true, handled, outcome, ...(interactive && { lang: details.lang }),
          ...(!interactive && outcome === "skipped" && { nextCheckAt: nextTeacherCheck(now) }) });
      }
      if (path === "/teacher-recipients") {
        if (!appEnabled(env) || paused) return json({ ok: false }, 503);
        const { author, group } = await readJson(request, 512);
        if (!pilotAllowed(author)) return json({ ok: false }, 400);
        const users = await noticeRecipients(store, env, author, group);
        const gate = await store.first("SELECT next_at FROM rate_gate WHERE key='telegram'");
        return json({ users, nextAt: gate?.next_at ?? 0 });
      }
      if (path === "/privacy/entry" || path === "/privacy/delete" || path === "/privacy/delete-status") {
        const { userId, channel, entry, accept, legacy, lang: requestedLang, messageId } = await readJson(request, 512);
        if (!Number.isSafeInteger(userId) || userId <= 0) return json({ ok: false }, 400);
        if (path === "/privacy/delete-status") {
          const state = await deletionState(store, userId);
          if (state.missing && (await profileLinks(env, userId)).teacher) state.missing = false;
          return json(state);
        }
        if (path === "/privacy/delete") {
          const orphan = (await deletionState(store, userId)).missing;
          if (orphan && !(await profileLinks(env, userId)).teacher) return json({ deleted: true, missing: true });
          if (messageId != null && (!Number.isSafeInteger(messageId) || messageId <= 0)) return json({ ok: false }, 400);
          const budget = await store.budget(now, 1, { lane: "interactive" }); started = true;
          if (budget.mode === "stopped") return json({ ok: false }, 503);
          const notice = messageId || channel === "app" ? { messageId, lang: requestedLang === "en" ? "en" : "ru" } : null;
          const bot = new TelegramClient({ token: env.BOT_TOKEN, logger, timeoutMs: 2000 });
          const result = await deleteAccount(store, userId, now.getTime(), id => eraseMainAccount(env, id), Number(env.ADMIN_USER_ID), { bot, notice, orphan });
          return json({ ...result, deleted: result.deleted || Boolean(result.missing) }, result.deleted || result.missing ? 200 : 202);
        }
        // The account read is reused by accountPrivacy: one D1 round trip.
        await store.prefetch([privacyAccountStatement(userId)].concat([["SELECT language,sound,group_id FROM users WHERE user_id=?", userId]]));
        const user = await store.first("SELECT language,sound,group_id FROM users WHERE user_id=?", userId);
        const lang = user?.language ?? (requestedLang === "en" ? "en" : "ru");
        const result = await accountPrivacy(store, userId, { now: now.getTime(), channel, entry, accept, legacy: legacy || Boolean(user),
          onboarding: entry && !user?.group_id && Boolean(miniAppMenuUrl(env, userId)) && previewAllowed(env.MINIAPP_PREVIEW, userId, null, env.ADMIN_USER_ID) });
        return json({ ...result, lang, sound: user?.sound !== 0 });
      }
      if (path === "/tick/homework") {
        const date = now.toISOString().slice(0, 10);
        const measure = env.PERSONAL_HOMEWORK_REMINDER_METER_DATE === date && reminderTime(env, now);
        let reads = 0, writes = 0, failed = 0;
        const ids = await reminderCandidates(store, env, now);
        const retry = [];
        const attempt = async id => {
          try {
            const result = await internal(env, "/tick/homework/" + id);
            reads += result.reads ?? 0;
            writes += result.writes ?? 0;
            return result.retry;
          } catch {
            failed++;
            console.warn(JSON.stringify({ event: "personal_homework_recipient_error" }));
          }
        };
        for (const id of ids) {
          if (!reminderTime(env, new Date())) break;
          if (pilotAllowed(id) && await attempt(id)) retry.push(id);
        }
        // Short contention with a command or a Telegram slot. Never retry an
        // ambiguous send. The recipient endpoint also checks the wall clock.
        if (retry.length) {
          await wait(1500);
          for (const id of retry) await attempt(id);
        }
        if (measure) {
          // One aggregate per minute, without recipient identifiers. A later
          // invocation of the same minute adds its own measured work.
          const sample = JSON.stringify({ reads: reads + store.read, writes: writes + store.written, failed, passes: 1 });
          await store.run("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=json_object("
            + "'reads',json_extract(value,'$.reads')+json_extract(excluded.value,'$.reads'),"
            + "'writes',json_extract(value,'$.writes')+json_extract(excluded.value,'$.writes'),"
            + "'failed',json_extract(value,'$.failed')+json_extract(excluded.value,'$.failed'),"
            + "'passes',json_extract(value,'$.passes')+1)",
          "homework-window:" + date + ":" + String(now.getUTCMinutes()).padStart(2, "0"), sample);
        }
        return json({ ok: true });
      }
      if (/^\/tick\/homework\/\d+$/u.test(path)) {
        const id = Number(path.split("/").at(-1));
        const retry = pilotAllowed(id) && await sendReminder(store,
          new TelegramClient({ token: env.BOT_TOKEN, logger, timeoutMs: 8000 }), env, id, now, Date.now);
        return json({ ok: true, retry, ...(env.PERSONAL_HOMEWORK_REMINDER_METER_DATE === now.toISOString().slice(0, 10)
          && { reads: store.read, writes: store.written }) });
      }
      if (path === "/tick/privacy") {
        const pending = await store.first("SELECT p.user_id FROM privacy_accounts p LEFT JOIN settings s ON s.key='delete-notice:'||p.user_id "
          + "WHERE p.deleting=1 AND COALESCE(json_extract(s.value,'$.pinAfter'),0)<=? "
          + "AND COALESCE(json_extract(s.value,'$.pins[0].due'),0)<=? ORDER BY p.user_id LIMIT 1", +now, +now);
        if (!pending) return json({ ok: true, idle: true });
        const budget = await store.budget(now, 1, { lane: "interactive" }); started = true;
        if (budget.mode === "stopped") return json({ ok: true, paused: true });
        const bot = new TelegramClient({ token: env.BOT_TOKEN, logger, timeoutMs: 2000 });
        const result = await deleteAccount(store, pending.user_id, now.getTime(), id => eraseMainAccount(env, id), Number(env.ADMIN_USER_ID), { bot });
        return json({ ok: true, ...result });
      }
      if (path === "/tick/retention") {
        const budget = await store.budget(now, 1, { lane: "background" }); started = true;
        if (budget.mode !== "normal") return json({ ok: true, paused: true });
        const result = await maintainPersonalRecords(store, { now: now.getTime(), enabled: true, dryRun: false, budget,
          routine: now.getUTCHours() % 4 === 0 && now.getUTCMinutes() === 15, ownerId: Number(env.ADMIN_USER_ID),
          linked: async id => { const links = await profileLinks(env, id); return links.teacher || links.shared; } });
        return json({ ok: true, ...result });
      }
      if (path === "/miniapp/review-photo") {
        const input = await readJson(request, 2048);
        const { userId } = input;
        if (!appEnabled(env) || !pilotAllowed(userId)) return json({ ok: false }, 404);
        if (!["begin", "save", "file"].includes(input.op)) return json({ ok: false }, 400);
        if (!await reviewAccountAllowed(store, userId)) return json({ ok: false }, 403);
        if (input.op === "file") {
          if (!itemIdValid(input.id) || !attachmentKeyValid(input.key)) return json({ ok: false }, 400);
          const file = await readReviewPhoto(store, input.id, input.key, input.full === true);
          return file ? json(file) : json({ ok: false }, 404);
        }
        if (paused) return uploadConflict("uploads_paused");
        const budget = await store.budget(now, 1, { lane: "interactive" }); started = true;
        if (budget.mode === "stopped") return json({ ok: false }, 503);
        const result = input.op === "begin"
          ? await beginReviewPhoto(store, userId, input.requestId, now.getTime())
          : await saveReviewPhoto(store, userId, input.requestId, input.photo, now.getTime());
        return result.status ? json({ ok: false }, result.status) : json(result);
      }
      if (path === "/miniapp/reviews") {
        const input = await readJson(request, 4096);
        if (!appEnabled(env) || !pilotAllowed(input.userId)) return json({ ok: false }, 404);
        const owner = String(input.userId) === String(env.ADMIN_USER_ID);
        const result = await reviewBoard(store, input.userId, owner, reviewRequest(input), now, async () => {
          if (paused) return false;
          const budget = await store.budget(now, 1, { lane: "interactive" }); started = true;
          return budget.mode !== "stopped";
        });
        return typeof result === "number" ? json({ ok: false }, result) : json(result);
      }
      if (path === "/miniapp/ideas") {
        const input = await readJson(request, 4096);
        const { userId } = input;
        if (!appEnabled(env) || !pilotAllowed(userId)
          || !ideasAllowed(env.PERSONAL_IDEAS, userId, env.ADMIN_USER_ID)) return json({ ok: false }, 404);
        const idea = ideaRequest(input);
        const user = idea?.op === "vote"
          ? await store.first("SELECT group_id,(SELECT status FROM ideas WHERE id=?) AS status FROM users WHERE user_id=? AND blocked=0", idea.id, userId)
          : await store.first("SELECT group_id FROM users WHERE user_id=? AND blocked=0", userId);
        if (!user?.group_id) return json({ ok: false }, 403);
        if (user.status === "done") return json({ ok: false }, 409);
        if (!idea) return json({ ok: false }, 400);
        const owner = String(userId) === String(env.ADMIN_USER_ID);
        if ((idea.op === "reply" || idea.op === "delete") && !owner) return json({ ok: false }, 403);
        if (idea.op !== "list") {
          if (paused) return json({ ok: false }, 503);
          // A write is charged to the button lane, like any other tap.
          const budget = await store.budget(now, 1, { lane: "interactive" }); started = true;
          if (budget.mode === "stopped") return json({ ok: false }, 503);
          let notice;
          const outcome = await changeIdea(store, userId, idea, now.getTime(), owner, job => { notice = job; });
          if (outcome !== "ok") return json({ ok: false }, outcome);
          if (notice && budget.mode === "normal") {
            const response = json(await ideasView(store, userId, owner, idea));
            context.waitUntil(sendIdeaNotice(store, env, context, notice).finally(() => store.flushBudget(now))
              .catch(() => console.warn(JSON.stringify({ event: "idea_notice_deferred" }))));
            started = false;
            return response;
          }
        }
        return json(await ideasView(store, userId, owner, idea));
      }
      if (["/miniapp/bootstrap", "/miniapp/directory", "/miniapp/file", "/miniapp/thumbs", "/miniapp/upload", "/miniapp/upload-rejected"].includes(path)) {
        if (!appEnabled(env)) return json({ ok: false }, 404);
        const input = await readJson(request, 1024);
        const { userId } = input;
        if (!pilotAllowed(userId))
          return json({ ok: false }, 403);
        if (path === "/miniapp/upload-rejected") {
          if (!Number.isSafeInteger(input.update_id) || input.update_id >= 0
            || !itemIdValid(input.itemId) || typeof input.reservationId !== "string") return json({ ok: false }, 400);
          const released = await store.run((input.uncertain ? "UPDATE inbox SET status='conflict',payload='{}'" : "DELETE FROM inbox")
            + " WHERE update_id=? AND user_id=? AND status='uploading' "
            + "AND json_extract(payload,'$.id')=? AND json_extract(payload,'$.reservationId')=?",
          input.update_id, userId, Number(input.itemId), input.reservationId);
          if (released.meta.changes && input.grant?.reservationId === input.reservationId) resumeUpload(input.grant);
          return json({ ok: true });
        }
        if (path === "/miniapp/directory") {
          if (!["teacher","group","room"].includes(input.kind)) return json({ ok: false }, 400);
          if (input.botDay !== undefined) {
            if (!previewAllowed(env.MINIAPP_PREVIEW, userId, input.previewUsername, env.ADMIN_USER_ID)) return json({ ok: false }, 403);
            const view = await teacherWeek(store, input, now);
            return json(view, view.ok ? 200 : view.status === "busy" ? 429 : view.status === "denied" ? 403 : 400);
          }
          // Only a cache miss reads the snapshots; it is charged to the daily budget.
          const result = await directoryView(store, userId, input, now, { charge: async () => {
            const budget = await store.budget(now, 1, { lane: "directory" }); started = true;
            if (budget.mode !== "stopped") return true;
            return reserveDirectoryRead(store, now, input.application === true);
          } });
          // A daily safeguard cannot be cleared by waiting one rate-limit window.
          return json(result, result.status === "busy" ? 503 : 200);
        }
        if (path === "/miniapp/file" || path === "/miniapp/upload" || path === "/miniapp/thumbs") {
          if (!itemIdValid(input.itemId)) return json({ ok: false }, 403);
          const reading = path !== "/miniapp/upload";
          const row = reading && await store.first("SELECT s.value,u.group_id FROM settings s JOIN users u ON u.user_id=? "
            + "WHERE s.key=? AND u.blocked=0"
            + (input.requirePrivacy ? " AND EXISTS(SELECT 1 FROM privacy_accounts a WHERE a.user_id=u.user_id AND a.deleting=0)" : ""),
            userId, "homework:" + userId);
          if (reading && !row) return json({ ok: false }, 404);
          const state = reading ? JSON.parse(row.value) : await readHomework(store, userId);
          const item = state.items.find(entry => String(entry.id) === String(input.itemId)
            && (!reading || entry.group === row.group_id));
          if (!item) return json({ ok: false }, 404);
          if (path === "/miniapp/thumbs") {
            if (!Array.isArray(input.files) || !input.files.length || input.files.length > 10) return json({ ok: false }, 400);
            const ids = [], originals = [];
            for (const ref of input.files) {
              if (!Number.isInteger(ref?.index) || ref.index < 0 || !attachmentKeyValid(ref.key)) return json({ ok: false }, 400);
              const file = item.media?.[ref.index];
              if (file?.t !== "p" || await homeworkAttachmentKey(file) !== ref.key) return json({ ok: false }, 409);
              ids.push(file.s ?? null);
              if (input.album === true) originals.push(file.id);
            }
            return json({ ids, ...(input.album === true && { originals }) });
          }
          if (path === "/miniapp/file") {
            if (!Number.isInteger(input.index) || input.index < 0) return json({ ok: false }, 400);
            const file = item.media?.[input.index];
            if (input.key !== undefined) {
              if (!attachmentKeyValid(input.key)) return json({ ok: false }, 400);
              if (!file || await homeworkAttachmentKey(file) !== input.key) return json({ ok: false }, 409);
            }
            return file ? json({ id: file.id, type: file.t, name: file.n }) : json({ ok: false }, 404);
          }
          if (!Number.isSafeInteger(input.update_id) || input.update_id >= 0 || !["p", "d"].includes(input.type))
            return json({ ok: false }, 400);
          const user = await uploadUser(store, input, item.group);
          if (!user) return json({ ok: false }, 403);
          const cutoff = now.getTime() - 120000;
          const current = () => store.first("SELECT status,received_at FROM inbox WHERE update_id=? AND user_id=?", input.update_id, userId);
          const prior = await current();
          if (prior?.status === "done") return await mediaReceipt(store, input, { complete: true });
          if (paused) return uploadConflict("uploads_paused");
          if (prior) return priorUpload(prior, cutoff);
          if (input.statusOnly) {
            const busy = await store.first("SELECT 1 FROM inbox WHERE user_id=? AND status='uploading' AND received_at>? LIMIT 1", userId, cutoff);
            return busy ? uploadConflict("upload_busy") : json({ missing: true });
          }
          if (!canAttach(state, item, input.type)) return uploadConflict("attachment_limit");
          const budget = await store.budget(now, input.combined ? 2 : 1, { lane: "interactive" }); started = true;
          if (budget.mode === "stopped") return json({ ok: false }, 503);
          const reservationId = crypto.randomUUID();
          const reservation = await store.run("INSERT OR IGNORE INTO inbox(update_id,user_id,status,payload,received_at,completed_at) "
            + "SELECT ?,?,'uploading',?,?,? WHERE (SELECT rows FROM security_storage_counts WHERE name='inbox')<100000 "
            + "AND NOT EXISTS(SELECT 1 FROM inbox WHERE user_id=? AND status='uploading' AND received_at>?)"
            + (input.requirePrivacy ? " AND EXISTS(SELECT 1 FROM privacy_accounts WHERE user_id=? AND deleting=0)" : ""),
            input.update_id, userId, JSON.stringify({ id: Number(item.id), reservationId }), now.getTime(), now.getTime(), userId, cutoff,
            ...(input.requirePrivacy ? [userId] : []));
          if (!reservation.meta.changes) {
            // A concurrent request may have finished while we were reserving.
            if (!await uploadUser(store, input, item.group)) return json({ ok: false }, 403);
            const raced = await current();
            if (raced?.status === "done") return await mediaReceipt(store, input, { complete: true });
            if (raced) return priorUpload(raced, cutoff);
            const slot = await store.first("SELECT (SELECT rows FROM security_storage_counts WHERE name='inbox') AS queued,"
              + "EXISTS(SELECT 1 FROM inbox WHERE user_id=? AND status='uploading' AND received_at>?) AS busy", userId, cutoff);
            if (slot.queued != null && slot.queued < 100000 && slot.busy) return uploadConflict("upload_busy");
            return json({ ok: false }, 409);
          }
          const caption = item.media?.length ? "" : homeworkMediaCaption(item, user);
          if (!input.combined) return json({ caption, reservationId });
          started = false;
          return json({ caption, reservationId, grant: { reservationId, day: now.toISOString().slice(0, 10),
            reserved: store.reserved, read: store.read, written: store.written } });
        }
        if (input.checkEntry) {
          const user = await store.appEntry(userId, privacyAccountStatement(userId), input.v === 1);
          const consent = await accountPrivacy(store, userId, { now: now.getTime(), channel: "app",
            entry: input.countOpen === true, legacy: Boolean(user),
            onboarding: input.onboarding && !user?.group_id && Boolean(miniAppMenuUrl(env, userId)) });
          if (consent.prompt || !consent.allowed) return json({ ok: true, status: consent.deleting ? "deleting" : "consent",
            lang: user?.language ?? (input.lang === "en" ? "en" : "ru"), version: privacyVersion, existing: consent.allowed });
        }
        if (input.previewUsername) await rememberPreview(store, env, userId, input.previewUsername);
        return new Response(await miniAppView(store, userId, now, input.v === 1,
          input.countOpen === true && String(userId) !== String(env.ADMIN_USER_ID), reminderAllowed(env, userId),
          input.onboarding === true && Boolean(miniAppMenuUrl(env, userId))),
          { headers: { "x-app-entry": input.checkEntry ? "1" : "0", "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
      }
      const update = path === "/inbox" ? await readJson(request, 8192) : null;
      const app = update?.source === "miniapp";
      if (update && typeof update === "object") {
        // Check the trusted relay's identity before enqueueing. Never retain the username.
        if (app || update.preview !== true || !previewAllowed(env.MINIAPP_PREVIEW, update.userId, update.previewUsername, env.ADMIN_USER_ID))
          delete update.preview;
        else if (/^(start|lang:|group:|hw$)/u.test(update.action))
          await rememberPreview(store, env, update.userId, update.previewUsername);
        delete update.previewUsername;
      }
      if (app && (!appEnabled(env)
        || (typeof update.action === "string" && update.action.startsWith("remind:") && !reminderAllowed(env, update.userId))
        || paused)) return json({ ok: false }, 403);
      if (path === "/inbox" && (!Number.isSafeInteger(update.update_id) || (app ? update.update_id >= 0 : update.update_id < 0)
        || !Number.isSafeInteger(update.userId) || update.userId <= 0 || !pilotAllowed(update.userId)
        || typeof update.action !== "string" || update.action.length > 100 || (app ? !appAction(update, true) : !validHomeworkUpdate(update))))
        return json({ ok: false }, 400);
      if (app) {
        const prior = await store.first("SELECT status FROM inbox WHERE update_id=? AND user_id=?", update.update_id, update.userId);
        if (prior?.status === "done") return update.action === "hw:media"
          ? await mediaReceipt(store, update, { ok: true }) : json({ ok: true });
        if (prior?.status === "rejected") return json({ ok: false }, 422);
        if (prior?.status === "conflict") return await inboxConflict(store, env, update, prior.status);
      }
      if (!app && update?.action === "hw:media") {

        const { queued, busy } = await enqueueHomeworkMedia(store, update, now);
        if (busy) return json({ ok: false }, 503);
        if (queued && !paused) {
          context.waitUntil((async () => {
            if (update.mediaGroup) await wait(albumDelay);
            const result = await internal(env, `/inbox/${update.update_id}`);
            if (result.busy && !result.handoff) await retryInteractiveInbox(env, update);
            else if (result.delivery) await deliverInteractive(env, update.userId);
          })().catch(() => {}));
        }
        return json({ ok: true, queued });
      }
      if (path === "/week-source-status") return json(await weeklySourceStatus(store));
      if (path === "/alert") {
        const body = await readJson(request, 96_000);
        if (!validParserAlert(body)) return json({ ok: false }, 400);
        const result = await enqueueParserAlert(store, env.ADMIN_USER_ID, body, now.getTime());
        if (result.queued && !paused) context.waitUntil(deliverInteractive(env, Number(env.ADMIN_USER_ID)).catch(() => {}));
        return json({ ok: true, ...result });
      }
      const resumeId = url.searchParams.get("resume");
      const source = ['/source-status', '/catalog', '/begin', '/stage', '/finish', '/source-error', '/week-source', '/tick/recover'].includes(path);
      if (path === "/tick" && await store.accountIdleTick(now))
        return json({ ok: true, inbox: 0, fanout: 0, due: 0, delivery: 0, recover: false });
      let inboxRow;
      if (/^\/inbox\/-?\d+$/u.test(path)) {
        inboxRow = await store.first("SELECT i.*," + store.activeLock("i.user_id") + " AS lock_token,"
          + earlierScreenReply("i.user_id", "i.update_id", "json_extract(i.payload,'$.messageId')", "?", "?")
          + " AS earlier_screen FROM inbox i WHERE i.update_id=? AND i.status='pending'",
        ...store.lockTimes(now.getTime()), now.getTime() - screenHandoffMs, now.getTime(), Number(path.split("/")[2]));
        if (!inboxRow || !pilotAllowed(inboxRow.user_id)) return json({ ok: true });
        const pending = JSON.parse(inboxRow.payload);
        if (inboxRow.lock_token || (inboxRow.earlier_screen && isScheduleTap(pending))
          || (pending.action === "hw:media" && pending.mediaGroup && now.getTime() < inboxRow.received_at + albumDelay)) {
          return json({ ok: true, busy: true, handoff: inboxRow.lock_token?.startsWith("delivery:") === true });
        }
      }
      const botInbox = path === "/inbox" && !app;
      const grant = app && update.action === "hw:media" && update.grant;
      let prepaid = false;
      if (grant) {
        delete update.grant;
        const queued = await store.run("UPDATE inbox SET status='pending',payload=?,completed_at=NULL WHERE update_id=? AND user_id=? "
          + "AND status='uploading' AND json_extract(payload,'$.id')=? AND json_extract(payload,'$.reservationId')=?",
          JSON.stringify(update), update.update_id, update.userId, update.id, grant.reservationId);
        if (!queued.meta.changes) return uploadConflict("upload_uncertain");
        prepaid = resumeUpload(grant);
      }
      const budget = prepaid ? { mode: "normal" } : await store.budget(now, path === "/tick" ? 2 : 1, {
        with: botInbox ? [admitAfterReserve(enqueueStatement(update, now.getTime()))] : [],
        service: path === "/health",
        router: ["/tick", "/tick/inbox", "/tick/delivery", "/tick/due", "/tick/fanout"].includes(path),
        userWork: /^\/(inbox|delivery|due)\/-?\d+$/u.test(path),
        lane: resumeId || path === "/tick/resume" ? "background" : path === '/health' ? 'service' : (['/tick/fanout', '/tick/due', '/fanout'].includes(path) || path.startsWith('/due/')) ? 'background'
          : source ? 'source' : 'interactive',
      }); started = true;
      if (budget.mode === "stopped") {
        // A refused reservation changes no row, so the batched admission
        // (guarded by changes()=1) never entered the queue.
        // Uploaders must not mistake an uncommitted source for a successful
        // activation. A bounded Actions retry/recovery will resume it later.
        return json({ok:!source,stopped:true,pending:false}, source || app || path === "/inbox" ? 503 : 200);
      }

      if (path === "/tick/due" || path === "/tick/delivery") {
        store.probe = startProbe(env.PERSONAL_RPC_PROBE === "true", +now, budget.requests, path === "/tick/due", store.db);
        creditSample(store.probe, "reused", store.routerCredit);
      }
      if (path === "/tick/resume") {
        const owner = budget.mode === "normal" && backgroundPolicy(now).night
          ? await claimPublication(store, url.searchParams.get("id"), now.getTime()) : null;
        return json({ ok: true, owner });
      }
      const owner = resumeId && url.searchParams.get("owner");
      const resume = resumeId ? { id: resumeId, valid: () => ownsPublication(store, resumeId, owner, Date.now()) } : null;
      if (resume && (budget.mode !== "normal" || (path === "/tick/delivery" && !await resume.valid()))) return json({ ok: true, pending: false });
      if (path === "/tick") {
        const [recovery, ...args] = budget.rows_written + 200 < store.quota.source ? store.recoveryCandidate(now) : ["0"];
        const work = await store.first(pendingPriorities + "SELECT (SELECT COUNT(*) FROM (SELECT 1 FROM inbox WHERE status='pending' LIMIT 1)) inbox,"
          + "(SELECT COUNT(*) FROM (SELECT 1 FROM fanout f JOIN datasets d ON d.id=f.dataset_id WHERE f.status='pending' AND d.status='ready' LIMIT 1)) fanout,"
          + "(SELECT COUNT(*) FROM (SELECT 1 FROM users WHERE paused=0 AND blocked=0 AND next_due<=? LIMIT 1)) due,"
          + "EXISTS(SELECT 1 FROM jobs j WHERE j.status='pending' AND j.due<=?" + priorityRange + manualJobsOnly(budget.mode)
          + " AND EXISTS(SELECT 1 FROM users u WHERE u.user_id=j.user_id AND u.blocked=0)) delivery,"
          + "(SELECT j.due FROM jobs j WHERE j.status='pending' AND j.priority=1 AND j.kind='card' AND j.due>? AND j.due<=? "
          + "AND EXISTS(SELECT 1 FROM users u WHERE u.user_id=j.user_id AND u.blocked=0) ORDER BY j.due LIMIT 1) publicationDue,"
          + recovery + " recover", now.getTime(), now.getTime(), now.getTime() - FINISH_SETTLE_MS, now.getTime(), ...args);
        if (budget.mode !== 'normal') { work.due = 0; work.fanout = 0; }
        return json({ ok: true, ...work, recover: Boolean(work.recover) });
      }
      if (path === "/health") {
        const counts = await store.first("SELECT (SELECT COUNT(*) FROM catalog) groups,(SELECT COUNT(*) FROM active_versions) days,"
          + "(SELECT COUNT(*) FROM users) users,(SELECT json_group_object(name,rows) FROM security_storage_counts "
          + "WHERE name IN ('jobs','inbox','operations','snapshots','datasets','fanout','settings','reviews','review_votes')) storage");
        counts.storage = JSON.parse(counts.storage);
        counts.maintenance = maintenanceHealth(await store.setting(maintenanceKey), +now);
        const sourceError = Boolean(await store.setting("source-error"));
        const deliveryStopped = budget.rows_written + 200 >= store.quota.written - 100 || budget.rows_read + 2000 >= 948000 || budget.requests + 2 >= 27900;
        const delivery = await deliveryHealth(store, now);
        const backgroundPaused = budget.mode !== 'normal';
        return json({ ok: !paused, paused, deliveryStopped, backgroundPaused,
          degraded: backgroundPaused || delivery.late, ...delivery,
          background: backgroundPolicy(now), quota: store.quota, sourceError, ...counts, budget, diagnostics: await diagnosticText(store, now, delivery, { sourceError }) });
      }
      if (path === "/inbox") {
        if (app) {
          if (update.action === "hw:media") {
            if (!grant) await store.run("UPDATE inbox SET status='pending',payload=?,completed_at=NULL WHERE update_id=? AND user_id=? AND status='uploading' AND json_extract(payload,'$.id')=?",
              JSON.stringify(update), update.update_id, update.userId, update.id);
          } else await enqueuePersonalUpdate(store, update);
          const status = () => store.first("SELECT update_id,user_id,payload,status FROM inbox WHERE update_id=? AND user_id=?", update.update_id, update.userId);
          let row = await status();
          if (row?.status === "pending") {
            let result = await processInboxRow(store, env, row, now);
            if (result.earlier != null && update.action.startsWith("group:")) {
              const earlier = await internal(env, `/inbox/${result.earlier}`);
              if (!earlier.busy && !earlier.stopped) result = await processInboxRow(store, env, row, now);
            }
            if (result.delivery) context.waitUntil(deliverInteractive(env, update.userId).catch(() => {}));
            row = await status();
          }
          if (row?.status === "done") return update.action === "hw:media"
            ? await mediaReceipt(store, update, { ok: true }) : json({ ok: true });
          if (row?.status === "rejected") return json({ ok: false }, 422);
          return await inboxConflict(store, env, update, row?.status);
        }
        const admitted = budget.results?.length ? admittedUpdate(budget.results[0]) : await enqueuePersonalUpdate(store, update);
        if (!admitted) {
          if (update.deferPrivacy) {
            const account = await store.first("SELECT (SELECT deleting FROM privacy_accounts WHERE user_id=?) AS deleting,"
              + "EXISTS(SELECT 1 FROM users WHERE user_id=?) AS legacy", update.userId, update.userId);
            if (account.deleting) return json({ ok: true, queued: false, privacy: "deleting" });
            if (account.deleting == null && !account.legacy) return json({ ok: true, queued: false, privacy: "entry" });
          }
          // A full queue is retryable. A stored update or deliberately ignored
          // draft input must not keep Telegram retrying.
          if (update.action !== "hw:text" && update.action !== "hw:plain"
            && !await store.first("SELECT 1 FROM inbox WHERE update_id=?", update.update_id))
            return json({ ok: false, queued: false }, 503);
          return json({ ok: true, queued: false });
        }
        if (!paused) {
          started = false;
          context.waitUntil(processQueuedBotUpdate(store, env, context, update, now)
            .finally(() => store.flushBudget(now)).catch(() => {}));
        }
        return json({ ok: true, queued: true });
      } else if (path === "/week-source") {
        return json(await activateWeeklyPlan(store, await readJson(request, 320_000)));
      } else if (path === "/source-status") {
        const body = await readJson(request, 4096);
        return json(await activeSourceStatus(store, String(body.id).slice(0, 100), typeof body.date === "string" ? body.date : null));
      } else if (path === "/catalog") {
        const body = await readJson(request, 8192);
        await mergeCatalogObservations(store, body.observations, body.seedVersion);
      } else if (path === "/begin") {
        const body = await readJson(request, 32768);
        const ready = await beginDataset(store, body);
        return json({ ok: true, ready, maxStageSchedules: MAX_STAGE_SCHEDULES,
          catalogSeedKnown: Boolean(body.seedVersion) && await store.setting("catalog-seed-version") === body.seedVersion });
      } else if (path === "/stage") {
        const body = await readJson(request, MAX_STAGE_BYTES); await stageSchedules(store, body.id, body.schedules);
      } else if (path === "/finish") {
        const body = await readJson(request, 4096);
        const activated = await finishDataset(store, body.id, now.getTime(), !paused && budget.mode === "normal" && backgroundPolicy(now).night);
        // Start delivery as soon as a new source is durable. Cron still recovers
        // interrupted pumps; repeated finish calls never replay a publication.
        if (activated && !paused && budget.mode === 'normal')
          context.waitUntil(kick(env, { inbox: false, delivery: true, fanout: true }).catch(() => {}));
        const active = activated || Boolean(await store.first("SELECT 1 FROM active_versions WHERE dataset_id=?", body.id));
        return json({ ok: true, active, activated });
      } else if (path === "/source-error") {
        const body = await readJson(request, 4096);
        const date = typeof body.date === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(body.date) ? body.date : null;
        const generation = Number.isSafeInteger(body.generation) && body.generation > 0 ? body.generation : null;
        const error = { at: now.toISOString(),
          ...(date ? { date } : {}), ...(generation ? { generation } : {}),
          ...(Array.isArray(body.groups) ? { groups: body.groups.filter(g => /^\d{1,3}[\p{L}]{1,6}$/u.test(g)).slice(0, 200) } : {}),
          ...(Number.isSafeInteger(body.structuralErrors) ? { structuralErrors: body.structuralErrors } : {}) };
        await store.run("INSERT INTO settings(key,value) SELECT 'source-error',? "
          + "WHERE NOT EXISTS(SELECT 1 FROM active_versions WHERE date=? AND generation>=?) "
          + "ON CONFLICT(key) DO UPDATE SET value=CASE WHEN json_extract(settings.value,'$.date') IS ? "
          + "THEN json_patch(settings.value,excluded.value) ELSE excluded.value END "
          + "WHERE json_extract(settings.value,'$.date') IS NOT ? OR ? IS NULL "
          + "OR COALESCE(json_extract(settings.value,'$.generation'),0)<=?",
          JSON.stringify(error), date, generation, date, date, generation, generation);
      } else if (path === "/tick/recover") {
        const old = await store.setting("recovery", {}), day = now.toISOString().slice(0, 10);
        if (env.LEGACY && (old.day !== day || old.count < 3) && (!old.at || now.getTime() - old.at >= 20 * 60000)) {
          await store.setSetting("recovery", { day, count: old.day === day ? old.count + 1 : 1, at: now.getTime() });
          await env.LEGACY.fetch("https://legacy.internal/internal/personal/recover", { method: "POST", headers: { authorization: `Bearer ${env.PERSONAL_SHARED_SECRET}` } });
        }
      } else if (path === "/tick/inbox") {
        // Cron serves the oldest update of a user nobody is serving now. A busy
        // user no longer stops the pass, and a lease holder's update is left
        // to it, including by the cleanup below.
        const free = "status='pending' AND " + store.activeLock("inbox.user_id") + " IS NULL";
        // An update that could not be processed for half an hour is closed
        // without a reply: retrying it kept every Cron busy (07.12.2026).
        // Only fresh updates are ever processed, so the 21st stale one waits
        // for the next cleanup instead of being answered half an hour late.
        // The cleanup looks for stale rows on its own, not only at the head
        // of the queue, so an old row behind a fresh one is closed too.
        const stale = now.getTime() - STALE_INBOX_MS;
        await store.run("UPDATE inbox SET status='rejected',payload='{}',completed_at=? WHERE update_id IN "
          + "(SELECT update_id FROM inbox WHERE " + free + " AND received_at<? ORDER BY update_id LIMIT 20)", now.getTime(), ...store.lockTimes(now.getTime()), stale);
        const fresh = (fields, skip) => store.first("SELECT " + fields + " FROM inbox WHERE " + free + " AND received_at>=?"
          + (skip.length ? " AND user_id NOT IN (" + skip.map(() => "?").join(",") + ")" : "")
          + " ORDER BY update_id LIMIT 1", ...store.lockTimes(now.getTime()), stale, ...skip);
        // A busy user is left to its lease holder; the pass moves on to the
        // next user, a few at most, so one slow user never blocks the rest.
        // The pump passes back the users found busy earlier in this Cron.
        const busy = (url.searchParams.get("skip") ?? "").split(",")
          .filter(id => /^-?[1-9]\d{0,15}$/u.test(id)).slice(0, BUSY_SKIP_LIMIT).map(Number);
        const found = [];
        let result = null, empty = false;
        for (let attempt = 0; attempt < 3; attempt++) {
          const row = await fresh("update_id,user_id", busy);
          if (!row) { empty = true; break; }
          result = await internal(env, `/inbox/${row.update_id}`);
          // The global pump finds an arbitrary ID. A mixed chat/app queue
          // can have an earlier admission with a numerically larger ID.
          if (result.earlier != null) result = await internal(env, `/inbox/${result.earlier}`);
          if (!result?.busy) break;
          busy.push(row.user_id); found.push(row.user_id); result = null;
        }
        return json({ ok: true, delivery: Boolean(result?.delivery), busy: found,
          pending: !empty && Boolean(await fresh("1", busy)) });
      } else if (inboxRow) {
        return json(await processInboxRow(store, env, inboxRow, now, context));
      } else if (path === "/tick/fanout") {
        // One batch spans groups while fitting the existing D1 reservation.
        return json(await internal(env, '/fanout'));
      } else if (path === '/fanout') {
        const batchDue = Number(url.searchParams.get('due'));
        // One pump's batches become eligible together, independent of which
        // group was first in the cursor scan. Each job is still inserted once.
        const clock = now.getTime();
        if (budget.mode === 'normal' && !paused)
          await fanoutBatch(store, Number.isSafeInteger(batchDue) && batchDue > 0 && batchDue <= clock ? batchDue : clock);
        return json({ok:true,pending:Boolean(await store.first("SELECT 1 FROM fanout f JOIN datasets d ON d.id=f.dataset_id WHERE f.status='pending' AND d.status='ready' LIMIT 1"))});
      }
      else if (path === "/tick/due") {
        // Skip accounts that cannot claim a due lease so they cannot keep
        // eight ready accounts out of every successive window.
        const ready = "SELECT user_id FROM users WHERE paused=0 AND blocked=0 AND next_due<=?"
          + (store.userLease ? " AND NOT EXISTS(SELECT 1 FROM jobs WHERE user_id=users.user_id AND status='pending' AND kind<>'commands')"
            + " AND NOT EXISTS(SELECT 1 FROM inbox WHERE user_id=users.user_id AND status='pending')" : "")
          + " ORDER BY next_due,user_id";
        const users = await store.all(ready + " LIMIT 8", now.getTime());
        await runUserLanes(env, store, context, users, now.getTime(), { due: true });
        const next = await store.first(pendingPriorities
          + "SELECT (" + ready + " LIMIT 1) user_id,"
          + "EXISTS(SELECT 1 FROM jobs j WHERE j.status='pending' AND j.due<=?" + priorityRange
          + " AND EXISTS(SELECT 1 FROM users u WHERE u.user_id=j.user_id AND u.blocked=0)) delivery", now.getTime(), Date.now() + 1200);
        return json({ok:true,pending:next.user_id !== null,delivery:Boolean(next.delivery),
          advanced:Boolean(next.user_id !== null && users.length && next.user_id !== users[0].user_id)});
      } else if (/^\/due\/\d+$/u.test(path)) {
        const id = Number(path.split('/')[2]);
        if (budget.mode === 'normal' && pilotAllowed(id)) {
          await deliver(store, env, context, id, now, budget.mode, true, false);
        }
      }
      else if (path === "/tick/delivery") {
        const gate = await store.first("SELECT next_at FROM rate_gate WHERE key='telegram'");
        if (gate?.next_at > now.getTime() + 170) {
          return json({ ok: true, pending: false, cooldown: true, nextDue: gate.next_at });
        }
        const publication = url.searchParams.get("publication") === "1";
        const prefix = publication ? "" : pendingPriorities;
        const range = resume ? " AND json_extract(j.payload,'$.publication')=?" : publication ? "" : priorityRange;
        const scope = resume ? [resume.id] : [];
        const eligibility = (budget.mode === "normal" ? commandsWhenIdle("j") : manualJobsOnly(budget.mode)) + deliveryInboxPriority("j");
        const rows = await store.all(prefix + "SELECT user_id,MIN(priority) AS first_priority,MAX(priority=1 AND kind='card') AS publishing "
          + "FROM (SELECT j.user_id,j.priority,j.kind,j.due,u.last_api_at FROM jobs j "
          + "JOIN users u ON u.user_id=j.user_id WHERE j.status='pending' AND j.due<=? AND u.last_api_at+" + deliveryChatInterval + "<=?"
          + range + eligibility + " AND u.blocked=0 ORDER BY j.priority,j.due LIMIT 128) "
          + "GROUP BY user_id ORDER BY MIN(priority),MIN(due),MIN(last_api_at) LIMIT ?", now.getTime(), now.getTime(), ...scope, DELIVERY_WAVE_USERS);
        const batch = env.PERSONAL_GROUP_BUDGET === "true" && context.exports?.Background
          ? groupDeliveryRows(rows, DELIVERY_LANES) : rows;
        await runUserLanes(env, store, context, batch, now.getTime(), { publication: resume?.id, owner });
        // Skip still-cooling users without allocating their locks, intents and
        // HTTP lanes. Other subscribers can advance immediately; only a wave
        // with no eligible recipient waits for the earliest durable deadline.
        const clock = Date.now();
        const next = await store.first(prefix + "SELECT CASE WHEN EXISTS(SELECT 1 FROM jobs j JOIN users u ON u.user_id=j.user_id "
          + "WHERE j.status='pending' AND j.due<=? AND u.blocked=0 AND u.last_api_at+" + deliveryChatInterval + "<=?" + range + eligibility + " LIMIT 1) THEN ? "
          + "ELSE (SELECT MIN(MAX(j.due,u.last_api_at+" + deliveryChatInterval + ")) FROM jobs j JOIN users u ON u.user_id=j.user_id "
          + "WHERE j.status='pending' AND j.due<=? AND u.blocked=0" + range + eligibility + ") END due",
          clock, clock, ...scope, clock, clock + 1200, ...scope);
        return json({ ok: true, pending: next?.due != null && next.due <= Date.now() + 1200,
          nextDue: next?.due ?? null, ready: rows.length === DELIVERY_WAVE_USERS && next?.due === clock });
      } else if (/^\/delivery\/\d+$/u.test(path)) {
        const id = Number(path.split("/")[2]);
        if (pilotAllowed(id)) {
          const background = url.searchParams.get("background") === "1";
          const acquired = await deliver(store, env, context, id, now, budget.mode, false, !background, resume);
          if (background) return json({ ok: true });
          // A person who just tapped must not wait for the background due lane,
          // which runs once in 15 minutes at night: serve their overdue card now.
          if (budget.mode === "normal" && await store.first(
            "SELECT 1 FROM users WHERE user_id=? AND paused=0 AND blocked=0 AND next_due<=?", id, now.getTime()))
            await deliver(store, env, context, id, new Date(), budget.mode, true, false);
          const next = await store.first("SELECT (SELECT MIN(due) FROM jobs WHERE user_id=? AND status='pending'" + manualJobsOnly("saving")
            + ") due,CASE WHEN ? THEN " + store.activeLock("?3", "?4") + " IS NOT NULL ELSE 0 END AS locked",
          id, acquired === false ? 1 : 0, id, Date.now());
          return json({ ok: true, busy: Boolean(next?.locked) && next.due != null && next.due <= now.getTime(),
            pending: next?.due != null, nextDue: next?.due ?? null });
        }
      } else return json({ ok: false }, 404);
      return json({ ok: true });
    } catch (error) {
      return json({ ok: false, error: error instanceof InputError ? error.message : "Personal operation failed" }, error instanceof InputError ? error.status : 400);
    } finally {
      // The next quarter-hour sweep may run in a different isolate. Settle
      // its unused reservation within the sweep's existing control allowance.
      const sample = prepareProbe(store);
      try {
        if (started) await store.flushBudget(now, { immediate: path === "/tick/retention" });
      } finally {
        if (sample) {
          try { context.waitUntil(saveProbe(store).catch(() => {})); } catch { /* never replace the response */ }
        }
      }
    }
  },
  async scheduled(controller, env, context) {
    const tick = new Date(controller.scheduledTime ?? Date.now());
    context.waitUntil(internal(env, "/tick/privacy").catch(() => {
        console.warn(JSON.stringify({ event: "personal_privacy_deletion_deferred" }));
      }));
    if (tick.getUTCMinutes() % 15 === 0)
      context.waitUntil(internal(env, "/tick/retention").catch(() => {
        console.warn(JSON.stringify({ event: "personal_retention_lane_error" }));
      }));
    if (!backgroundPolicy(tick).run) {
      if (env.PERSONAL_DELIVERY_ENABLED !== "false" && env.PERSONAL_IDEAS === "all")
        context.waitUntil(retryIdeaNotices(env, context).catch(() => console.warn(JSON.stringify({ event: "idea_notice_deferred" }))));
      if (env.PERSONAL_DELIVERY_ENABLED !== "false") context.waitUntil((async () => {
        const entries = await pendingPublications(new PersonalStore(env.DB, env), Date.now());
        // At most one extra pump per skipped minute. A superseded or empty
        // earlier publication must not hide another date with real work.
        for (const [id, publication] of entries.slice(0, 4)) {
          const delay = publication.at + FINISH_SETTLE_MS - Date.now();
          if (delay > 0) await wait(delay);
          const { owner } = await internal(env, "/tick/resume?id=" + encodeURIComponent(id));
          if (owner) return kick(env, { inbox: false, resume: "&resume=" + id + "&owner=" + owner,
            deadline: Date.now() + 33000 });
        }
      })().catch(() => console.warn(JSON.stringify({ event: "personal_publication_deferred" }))));
      return;
    }
    if (reminderTime(env, tick))
      context.waitUntil(internal(env, "/tick/homework").catch(() => {
        console.warn(JSON.stringify({ event: "personal_homework_reminder_error" }));
      }));
    // A delayed trigger still gets the previous recovery window. On-time
    // triggers can use most of the minute without adding another lease.
    const deadline = Math.max((controller.scheduledTime ?? Date.now()) + CRON_PUMP_MS, Date.now() + FINISH_PUMP_MS);
    context.waitUntil(internal(env, "/tick").then(async work => {
      const recovery = work.recover ? internal(env, "/tick/recover").catch(() => {
        console.warn(JSON.stringify({ event: "personal_source_recovery_lane_error" }));
      }) : null;
      // A fresh publication has its own pump. Give it the HTTP grace window
      // before starting a second delivery-only pump over the same users.
      // Inbox and due-card maintenance still start on the regular tick.
      if (work.publicationDue && !work.inbox && !work.due && (work.fanout || work.delivery)) {
        const remaining = work.publicationDue + FINISH_SETTLE_MS - Date.now();
        if (remaining > 0 && Date.now() + remaining < deadline) await wait(remaining);
      }
      const delivery = work.inbox || work.delivery || work.due || work.fanout
        ? kick(env, { inbox: Boolean(work.inbox), delivery: Boolean(work.delivery), due: Boolean(work.due), fanout: Boolean(work.fanout), deadline })
        : null;
      await Promise.all([recovery, delivery]);
    }).catch(() => {}));
  },
};
