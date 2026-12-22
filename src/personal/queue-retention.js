import { addDays, dateInTimezone } from "../dates.js";
import { rowidCandidates, rowidDeletion, rowidStart } from "../rowid-retention.js";

const DAY = 86400000, slotMs = DAY / 96;
export const maintenanceKey = "retention:progress-v2";
export const queueWriteLimit = 5000;
const streams = ["operations", "jobs", "inbox"];
const counters = "SELECT name,rows FROM security_storage_counts WHERE name IN "
  + "('operations','jobs','inbox','settings','datasets','snapshots','fanout','reviews','review_votes')";

// Reserve Main's entire allocation, even on quiet days. Personal's own
// thresholds still apply. The linear projection includes maintenance to date.
export function allowance(now, budget, quota, history, used) {
  const part = (now % DAY) / DAY, left = 1 - part;
  const forecast = field => {
    const current = budget[field];
    const mean = history.length ? history.reduce((n, r) => n + r[field], 0) / history.length : current / Math.max(part, .25);
    return Math.ceil(current + left * Math.max(mean, current / Math.max(part, .25)));
  };
  const writes = forecast("rows_written"), reads = forecast("rows_read");
  const personal = Math.min(100000 - 29000, quota.written);
  // One delivery wave at current scale plus interactive traffic. Never
  // borrow from source/interactive reserves to drain the maintenance queue.
  const room = Math.min(quota.background - 2000, personal - 8000) - writes;
  const slot = Math.floor(part * 96);
  const slice = Math.min(queueWriteLimit - (95 - slot) * 4, Math.ceil((slot + 1) * queueWriteLimit / 96) + 24);
  // Measured on migrated D1: two writes per terminal deletion (including
  // counter trigger). Leave four writes per invocation for control and budget.
  const rows = Math.max(0, Math.min(32, Math.floor((Math.min(room, slice - used) - 4) / 2)));
  return { writes, reads, rows: reads > 880000 || budget.rows_read > 735000 ? 0 : rows };
}

export function growthWarning(samples, size) {
  const warnings = [];
  if (size >= 100000000) warnings.push("Personal ≥100 МБ");
  const last = samples.at(-1), first = samples[0];
  if (!last) return warnings;
  for (const [name, count] of Object.entries(last.counts)) {
    const cap = name === "reviews" ? 5000 : name === "review_votes" ? 50000 : 100000;
    const days = (last.at - first.at) / DAY;
    const growth = days >= 2 ? (count - first.counts[name]) / days : 0;
    if (count >= cap * .6 || growth > 0 && (cap - count) / growth < 90) warnings.push(name + " близко к порогу");
    if (streams.includes(name) && samples.length >= 4
      && samples.slice(-3).every((s, i) => s.counts[name] > samples.at(i - 4).counts[name])) warnings.push(name + " растет 3 дня");
  }
  return warnings;
}

export function maintenanceHealth(state, now) {
  if (!state) return { warnings: ["нет замера очистки"] };
  const warnings = growthWarning(state.samples, state.size);
  if (now - state.at > 3600000 || !state.scannedAt || now - state.scannedAt > DAY) warnings.push("очистка отстает");
  if (state.pressure >= 8) warnings.push("Старые записи еще остаются · проходов подряд: " + state.pressure);
  for (const [name, page] of Object.entries(state.pages ?? {})) {
    if (now - (page.cycleAt ?? state.firstScan) > 3 * DAY) warnings.push(name + " обход дольше 3 дней");
  }
  return { warnings, at: state.at, scannedAt: state.scannedAt, size: state.size, day: state.day,
    spent: state.used, removed: state.removed, forecast: state.forecast, deferred: state.deferred, pages: state.pages };
}

// Each read visits at most a fixed rowid window. Keep raw cursor values
// private, including negative inbox ids. Recheck predicates during DELETE.
function pageQuery(target, cursor, limit) {
  const [sql, ...args] = rowidCandidates(target, cursor, limit);
  const field = target.table === "operations" ? "started_at" : "completed_at";
  return [sql.replace(" AS position,", " AS position," + field + " AS stamp,"), ...args];
}

// Only skip windows where every timestamp is still too recent. New arrivals
// in a signed rowid gap also have their full retention period ahead of them.
// Forget the hint after at most three days, and always recheck on DELETE.
function resumeWindow(state, name, now) {
  let start = state.cursor[name] ?? rowidStart;
  const spans = (state.young?.[name] ?? []).filter(span => span.until > now);
  for (const span of spans) if (start >= span.from && start < span.to) start = span.to;
  const last = state.pages[name];
  // Catch up only across clean operation pages. Keep the same delete cap,
  // budget, delivery priority and per-row eligibility checks.
  const catchUp = name === "operations" && last?.queuedInPage === 0 && last.visited >= 192
    && now - (last.cycleAt ?? state.firstScan) > 3 * DAY && state.forecast.reads < 780000;
  return { start, spans, limit: last?.queuedInPage >= 32 ? 48 : catchUp ? 384 : 192 };
}

function rememberYoung(state, name, window, page, cutoff, now) {
  const { spans, start, limit } = window;
  if (page.length && page.every(r => r.stamp != null && r.stamp > cutoff)) {
    const until = Math.min(now + 3 * DAY, now + Math.min(...page.map(r => r.stamp)) - cutoff);
    const prior = spans.find(s => s.to === start && s.until >= now + DAY);
    if (prior && until >= now + DAY) {
      prior.to = page.at(-1).position;
      prior.until = Math.min(prior.until, until);
    } else if (page.length === limit) spans.push({ from:start, to:page.at(-1).position, until });
  }
  state.young ??= {};
  state.young[name] = spans.sort((a,b) => a.from - b.from).slice(-24);
}

export async function planHomework(store, cursor, now, max) {
  // Avoid retaining a user's id as a cursor. Limit both the number of
  // settings visited and the number of JSON documents returned to JS.
  const rows = await store.all("SELECT rowid AS pos,CASE WHEN key>='homework:' AND key<'homework;' THEN 1 ELSE 0 END AS hw "
    + "FROM settings NOT INDEXED WHERE rowid>? ORDER BY rowid LIMIT 96", cursor);
  const candidates = rows.filter(r => r.hw).slice(0, 6);
  const cutoff = addDays(dateInTimezone(new Date(now), "Europe/Minsk"), -14);
  const changes = [];
  for (const { pos } of candidates) {
    const row = await store.first("SELECT key,value FROM settings WHERE rowid=? AND key>='homework:' AND key<'homework;'", pos);
    if (!row || !/^homework:[1-9]\d*$/u.test(row.key)) continue;
    let data;
    try { data = JSON.parse(row.value); } catch { continue; }
    if (!Array.isArray(data?.items)) continue;
    const remaining = data.items.filter(item => {
      const date = item?.doneAt ?? item?.date;
      return item?.done !== true || !/^\d{4}-\d{2}-\d{2}$/u.test(date) || date > cutoff
        || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date;
    });
    if (remaining.length === data.items.length) continue;
    const user = Number(row.key.slice(9));
    if (!Number.isSafeInteger(user)) continue;
    // Do not race a reopen, an active edit, pending inbox or an erasure.
    changes.push(["UPDATE settings SET value=? WHERE key=? AND value=? AND " + store.activeLock("?") + " IS NULL "
      + "AND NOT EXISTS(SELECT 1 FROM inbox WHERE user_id=? AND status='pending') "
      + "AND NOT EXISTS(SELECT 1 FROM inbox WHERE user_id=? AND status='uploading') "
      + "AND NOT EXISTS(SELECT 1 FROM privacy_accounts WHERE user_id=? AND deleting=1)",
    JSON.stringify({ ...data, items: remaining }), row.key, row.value, user, now, ...(store.leaseSchema ? [user, now] : []), user, user, user]);
    if (changes.length === max) return { cursor: pos, changes };
  }
  return { cursor: candidates.length === 6 ? candidates.at(-1).pos : rows.length < 96 ? rowidStart : rows.at(-1).pos, changes };
}

// A single snapshot and CAS for all three cursors. No claims survive a
// rollback. Idle pages advance even when all their rows are protected.
export async function maintainQueues(store, targets, now, budget) {
  const day = new Date(now).toISOString().slice(0, 10), slot = Math.floor(now / slotMs);
  const old = await store.setting(maintenanceKey);
  const expected = old ? JSON.stringify(old) : null;
  if (old?.slot >= slot) return { duplicate: true };
  const same = old?.day === day;
  const state = { ...old, day, slot, at: now, used: (same ? old.used : 0) + 4 + (old ? 0 : 2),
    removed: same ? old.removed : {}, pages: old?.pages ?? {}, cursor: old?.cursor ?? {} };
  const history = await store.all("SELECT rows_written,rows_read FROM budgets WHERE day>=? AND day<? ORDER BY day", addDays(day, -3), day);
  if (!same) {
    const counts = Object.fromEntries((await store.all(counters)).map(row => [row.name, row.rows]));
    state.samples = [...old?.samples ?? [], { at: now, counts }].slice(-8);
  }
  state.size = store.sizeAfter ?? old?.size;
  const { rows, ...forecast } = allowance(now, budget, store.quota, history, state.used - 4);
  state.forecast = forecast;
  const busy = rows && await store.first("SELECT 1 WHERE EXISTS(SELECT 1 FROM fanout WHERE status='pending') "
    + "OR EXISTS(SELECT 1 FROM users WHERE paused=0 AND blocked=0 AND next_due<=?) "
    + "OR EXISTS(SELECT 1 FROM jobs j CROSS JOIN users u ON u.user_id=j.user_id WHERE j.status='pending' "
    + "AND j.priority IN (-2,-1,0,1,2,3,4,5) AND j.due<=? AND u.blocked=0)", now, now);
  const changes = [];
  state.deferred = !rows ? "budget" : busy ? "delivery" : null;
  if (!state.deferred) {
    const homework = await planHomework(store, state.cursor.homework ?? rowidStart, now, Math.min(3, rows));
    changes.push(...homework.changes);
    state.cursor.homework = homework.cursor;
    const positions = streams.map(name => resumeWindow(state, name, now));
    const pages = await store.batch(streams.map((name,i) => pageQuery(targets[name], positions[i].start, positions[i].limit)));
    const windows = pages.map(p => p.results.filter(r => r.eligible));
    const selected = streams.map(() => []);
    let left = rows - changes.length;
    for (let i = 0; left && windows.some(w => w.length); i++) {
      const index = (i + slot) % streams.length;
      if (windows[index].length) { selected[index].push(windows[index].shift().position); left--; }
    }
    state.pressure = windows.some(w => w.length) ? (old?.pressure ?? 0) + 1 : 0;
    state.scannedAt = now;
    state.firstScan ??= now;
    state.used += changes.length;
    for (const [i, name] of streams.entries()) {
      const page = pages[i].results, ids = selected[i], more = windows[i].length;
      const end = !more && page.length < positions[i].limit;
      rememberYoung(state, name, positions[i], page, targets[name].args[0], now);
      if (ids.length) changes.push(rowidDeletion(targets[name], ids));
      state.used += 2 * ids.length;
      state.removed[name] = (state.removed[name] ?? 0) + ids.length;
      const previous = state.pages[name] ?? {};
      const oldest = Math.min(...windows[i].map(r => r.stamp));
      state.pages[name] = { oldestPending: Number.isFinite(oldest) ? oldest : null,
        cycleAt: end ? now : previous.cycleAt, queuedInPage: more, visited: page.length };
      state.cursor[name] = more ? ids.at(-1) ?? state.cursor[name] ?? rowidStart
        : end ? rowidStart : page.at(-1).position;
    }
  }
  // Atomic compare-and-swap before any delete. A concurrent tick or stale
  // cursor must roll the entire batch back, including accounting.
  await store.batch([["SELECT json(CASE WHEN (SELECT value FROM settings WHERE key=?) IS ? THEN 'true' ELSE 'overlap' END)",
    maintenanceKey, expected], store.settingStatement(maintenanceKey, state), ...changes]);
  return { deferred: state.deferred, used: state.used, removed: state.removed };
}
