import { commandsWhenIdle, manualJobsOnly, personalQuota } from './quota.js';
import { dateInTimezone } from '../dates.js';
import { creditSample } from './rpc-probe.js';
const stoppedDays = new WeakMap();
// Only already debited, unused allowances. A cold isolate can overestimate
// expenditure, never admit work against a refund that D1 hasn't earned.
const credits = new WeakMap();
const emptyCredit = { read: 0, written: 0 };
function creditFor(db, day) {
  let pool = credits.get(db);
  if (!pool || pool.day < day) {
    pool = { day, pending: emptyCredit };
    credits.set(db, pool);
  }
  return pool.day === day ? pool : null;
}
const notice = "COALESCE(json_extract(jobs.payload,'$.missingNotice'),json_extract(excluded.payload,'$.missingNotice'))";
const keepMissingNotice = payload => `CASE WHEN ${notice} IS NULL THEN ${payload} ELSE json_set(${payload},'$.missingNotice',json(${notice})) END`;
const replaceJob = `payload=${keepMissingNotice('excluded.payload')},revision=excluded.revision,status='pending',completed_at=NULL`;
const samePendingJob = "jobs.status='pending' AND jobs.epoch=excluded.epoch";
const decodeCard = row => row && { ...row, parts: JSON.parse(row.parts), schedule: row.schedule_payload ? JSON.parse(row.schedule_payload) : null };
const decodeUser = row => row && { ...row, auto_pin: row.auto_pin === null ? true : JSON.parse(row.auto_pin) };
const selectUser = (id, commandKeys = [], privacy = false) => ["SELECT u.*, p.value AS auto_pin, EXISTS(SELECT 1 FROM settings WHERE key=?) AS has_homework"
  + (commandKeys.length ? ",(SELECT json_group_object(key,json(value)) FROM settings WHERE key IN (?,?,?)) AS command_markers " : " ")
  + (privacy ? ",a.user_id AS privacy_id,a.consent_version AS privacy_version,a.deleting AS privacy_deleting,a.last_active_at AS privacy_active "
    + "FROM (SELECT ? AS id) request LEFT JOIN users u ON u.user_id=request.id LEFT JOIN privacy_accounts a ON a.user_id=request.id "
    : "FROM users u ")
  + "LEFT JOIN settings p ON p.key=?" + (privacy ? "" : " WHERE u.user_id=?"),
  `homework:${id}`, ...commandKeys, ...(privacy ? [id, `auto-pin:${id}`] : [`auto-pin:${id}`, id])];
const ownsLock = ' AND EXISTS(SELECT 1 FROM locks WHERE user_id=? AND token=?)';
const ownsProfile = " AND EXISTS(SELECT 1 FROM users WHERE user_id=? AND lease_token=?)";
const readyJob = " FROM jobs WHERE user_id=? AND status='pending' AND due<=?";
const deliveryFilter = mode => mode === "normal" ? commandsWhenIdle("jobs") : manualJobsOnly(mode);
const noWaitingInbox = user => `NOT EXISTS(SELECT 1 FROM inbox WHERE user_id=${user} AND status='pending' `
  + "AND ((update_id>0 AND (json_extract(payload,'$.acknowledged')=1 OR json_type(payload,'$.callbackId')='text')) "
  + "OR (update_id<0 AND json_extract(payload,'$.action') GLOB 'group:*')))";
// A queued screen or callback can be the fallback of an earlier tap.
export const deliveryInboxPriority = alias => ` AND (${alias}.kind IN ('reply','callback','rating-response') OR ${noWaitingInbox(alias + ".user_id")})`;
const inboxBeforeTail = deliveryInboxPriority("jobs");
const selectJob = (id, due, mode, token, guard = ownsLock) => ["SELECT *" + readyJob + deliveryFilter(mode)
  + inboxBeforeTail + (token ? guard : '') + " ORDER BY priority,due,id LIMIT 1", id, due, ...(token ? [id, token] : [])];
export function jobConflictUpdate({ publication = false } = {}) {
  // An automatic refresh can also satisfy a pending manual request. Keep its
  // priority and verification, while allowing a publication to create a card.
  const payload = publication
    ? `CASE WHEN ${samePendingJob} AND json_extract(jobs.payload,'$.manual')=1 THEN json_remove(jobs.payload,'$.existingOnly','$.history') ELSE excluded.payload END`
    : "excluded.payload";
  return `ON CONFLICT(id) DO UPDATE SET epoch=excluded.epoch,priority=CASE WHEN ${samePendingJob} THEN MIN(jobs.priority,excluded.priority) ELSE excluded.priority END,`
    + `due=CASE WHEN ${samePendingJob} THEN MIN(jobs.due,excluded.due) ELSE excluded.due END,`
    + `payload=${keepMissingNotice(payload)},revision=excluded.revision,status='pending',completed_at=NULL`;
}
// D1 and the future SQLite runtime share this small async SQL interface.
// All mutable data below belongs to the separate personal database.
export class PersonalStore {
  constructor(db, env = {}) {
    this.db = db;
    this.leaseSchema = env.PERSONAL_USER_LEASE !== undefined;
    this.userLease = env.PERSONAL_USER_LEASE === "true";
    this.quota = personalQuota(env); this.canRecover = Boolean(env.LEGACY); this.read = 0; this.written = 0;
  }
  // Explicit false is the post-migration fallback. It must still exclude
  // leases taken just before the switch. Unconfigured installations may run
  // an older schema until they apply the migration.
  activeLock(user, at = "?") {
    const old = "(SELECT token FROM locks WHERE user_id=" + user + " AND expires_at>" + at + ")";
    return this.leaseSchema
      ? "COALESCE(" + old + ",(SELECT lease_token FROM users WHERE user_id=" + user + " AND lease_until>" + at + "))"
      : old;
  }
  lockTimes(ms) { return this.leaseSchema ? [ms, ms] : [ms]; }
  measure(result) {
    if (result?.meta?.size_after > 0) this.sizeAfter = result.meta.size_after;
    this.read += result?.meta?.rows_read ?? 0;
    this.written += result?.meta?.rows_written ?? 0;
    return result;
  }
  statement(sql, args = []) { return this.db.prepare(sql).bind(...args); }
  async all(sql, ...args) {
    // Reads prefetched in one batch under the same lease are used once.
    const key = this.primed?.size ? sql + "\u0000" + JSON.stringify(args) : null;
    if (key && this.primed.has(key)) {
      const rows = this.primed.get(key);
      this.primed.delete(key);
      return rows;
    }
    return this.measure(await this.statement(sql, args).all()).results;
  }
  prime(statements, results) {
    this.primed ??= new Map();
    statements.forEach(([sql, ...args], index) => {
      if (results[index]) this.primed.set(sql + "\u0000" + JSON.stringify(args), results[index].results ?? []);
    });
  }
  async prefetch(statements) {
    if (statements.length) this.prime(statements, await this.batch(statements));
  }
  async first(sql, ...args) { return (await this.all(sql, ...args))[0] ?? null; }
  async run(sql, ...args) { return this.measure(await this.statement(sql, args).run()); }
  async batch(statements) {
    if (!statements.length) return [];
    const isJob = sql => sql.startsWith("INSERT INTO jobs(id,user_id,epoch,kind,date,priority,due,payload)");
    const jobs = statements.filter(([sql]) => isJob(sql)).length;
    let offset = jobs;
    // Reserve a unique range once, in the same transaction as all job writes.
    const batch = jobs ? [this.statement("UPDATE job_revision_sequence SET value=value+? WHERE id=1", [jobs])] : [];
    for (let [sql, ...args] of statements) {
      if (isJob(sql)) {
        sql = sql.replace("priority,due,payload)", "priority,due,payload,revision)")
          .replace("VALUES(?,?,?,?,?,?,?,?)", "VALUES(?,?,?,?,?,?,?,?,(SELECT value-? FROM job_revision_sequence WHERE id=1))")
          .replace("revision=jobs.revision+1", "revision=excluded.revision");
        args.splice(8, 0, --offset);
      }
      batch.push(this.statement(sql, args));
    }
    const results = await this.db.batch(batch);
    results.forEach(result => this.measure(result));
    return jobs ? results.slice(1) : results;
  }
  async setting(key, fallback = null) {
    const row = await this.first("SELECT value FROM settings WHERE key=?", key);
    return row ? JSON.parse(row.value) : fallback;
  }
  setSetting(key, value) {
    return this.run(...this.settingStatement(key, value));
  }
  settingStatement(key, value) {
    return ["INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value IS NOT excluded.value", key, JSON.stringify(value)];
  }
  async appEntry(id, privacy, v1) {
    const user = v1 ? selectUser(id) : ["SELECT group_id,language,blocked FROM users WHERE user_id=?", id];
    const statements = [privacy, user, ["SELECT value FROM settings WHERE key=?", "homework:" + id]];
    const results = await this.batch(statements);
    this.prime(statements, results);
    return results[1].results[0];
  }
  async user(id, { commandKeys, privacy } = {}) {
    return decodeUser(await this.first(...selectUser(id, commandKeys, privacy)));
  }
  async pendingJob(id, due, mode) {
    return this.first(...selectJob(id, due, mode));
  }
  async groups() { return (await this.all("SELECT payload FROM catalog WHERE id>=''")).map(r => JSON.parse(r.payload)); }
  async schedules(group) {
    return (await this.all("SELECT s.payload FROM snapshots s JOIN active_versions a ON a.dataset_id=s.dataset_id WHERE s.group_id=? ORDER BY a.date", group)).map(r => JSON.parse(r.payload));
  }
  upcomingStatement(group, today, limit = 2) {
    return ["SELECT s.payload FROM active_versions a CROSS JOIN snapshots s "
      + "WHERE a.date>=? AND s.dataset_id=a.dataset_id AND s.group_id=? ORDER BY a.date LIMIT ?", today, group, limit];
  }
  async upcomingSchedules(group, today, limit = 2) {
    const rows = await this.all(...this.upcomingStatement(group, today, limit));
    return rows.map(row => JSON.parse(row.payload));
  }
  async schedule(group, date) {
    const row = await this.first("SELECT s.payload FROM active_versions a JOIN snapshots s ON s.dataset_id=a.dataset_id WHERE a.date=? AND s.group_id=?", date, group);
    return row ? JSON.parse(row.payload) : null;
  }
  async schedulesForDates(group, dates) {
    if (dates.length === 1) {
      const schedule = await this.schedule(group, dates[0]);
      return schedule ? [schedule] : [];
    }
    const rows = await this.all("SELECT s.payload FROM json_each(?) dates CROSS JOIN active_versions a ON a.date=dates.value "
      + "JOIN snapshots s ON s.dataset_id=a.dataset_id AND s.group_id=?", JSON.stringify(dates), group);
    return rows.map(row => JSON.parse(row.payload));
  }
  previewStatement(group, date) {
    // Arrow buttons need only the neighboring published dates for this group.
    const active = " FROM active_versions a CROSS JOIN snapshots s ON s.dataset_id=a.dataset_id AND s.group_id=? ";
    return ["SELECT a.date,s.payload" + active + "WHERE a.date=? "
      + "UNION ALL SELECT * FROM (SELECT a.date,NULL" + active + "WHERE a.date<? ORDER BY a.date DESC LIMIT 1) "
      + "UNION ALL SELECT * FROM (SELECT a.date,NULL" + active + "WHERE a.date>? ORDER BY a.date LIMIT 1)",
      group, date, group, date, group, date];
  }
  async previewSchedules(group, date) {
    const rows = await this.all(...this.previewStatement(group, date));
    return rows.map(row => row.payload ? JSON.parse(row.payload) : { date: row.date });
  }
  weekStatement(group, start, end, delivery) {
    // Two exact primary keys, only on upcoming published days without a pin.
    const refused = delivery ? ", CASE WHEN a.date>=? AND s.payload IS NOT NULL THEN EXISTS("
      + "SELECT 1 FROM jobs j LEFT JOIN operations o ON o.id=?||':send-card:'||s.group_id||':'||a.date||':0' "
      + "WHERE j.id=?||':card:'||a.date AND j.epoch=? AND ((j.status='cancelled' AND json_extract(j.payload,'$.needsChatStart')=1) "
      + "OR (j.status='failed' AND o.status='failed' AND json_extract(o.result,'$.code')=400 "
      + "AND json_extract(o.result,'$.class') IN ('chat_not_found','not_found')))) END AS refused " : "";
    return ["SELECT a.date, s.payload, NULL AS effective_from " + refused
      + "FROM active_versions a LEFT JOIN snapshots s ON s.dataset_id=a.dataset_id AND s.group_id=? "
      + "WHERE a.date BETWEEN ? AND ? UNION ALL "
      + "SELECT NULL, p.value, json_extract(m.value,'$.effectiveFrom')" + (delivery ? ", NULL" : "") + " FROM settings m JOIN settings p ON p.key=? "
      + "WHERE m.key='weekly:manifest' AND json_extract(m.value,'$.effectiveFrom')<=? "
      + "AND EXISTS (SELECT 1 FROM json_each(m.value,'$.groups') WHERE value=?) ORDER BY 1",
    ...(delivery ? [delivery.today, String(delivery.id), String(delivery.id), delivery.epoch] : []),
    group, start, end, "weekly:" + group, end, group];
  }
  async weekSchedules(group, start, end, extra = [], delivery) {
    const statement = this.weekStatement(group, start, end, delivery);
    // The report is optional. If its batch fails, still serve the timetable.
    const rows = extra.length
      ? await this.batch([statement, ...extra]).then(([week]) => week.results, () => this.all(...statement))
      : await this.all(...statement);
    const plan = rows.find(row => row.effective_from);
    return { ...(rows.some(row => row.refused) && { chatStartNeeded: true }),
      schedules: rows.filter(row => row.date && row.payload).map(row => JSON.parse(row.payload)),
      publishedDates: rows.filter(row => row.date).map(row => row.date),
      plan: plan ? { ...JSON.parse(plan.payload), effectiveFrom: plan.effective_from } : null };
  }
  cardStatement(user, date) {
    return ["SELECT * FROM cards WHERE user_id=? AND group_id=? AND date=?", user.user_id, user.group_id, date];
  }
  async card(user, date) {
    return decodeCard(await this.first(...this.cardStatement(user, date)));
  }
  async scheduleAndCard(user, date) {
    const row = await this.first("SELECT s.payload AS snapshot,c.* FROM active_versions a "
      + "JOIN snapshots s ON s.dataset_id=a.dataset_id AND s.group_id=? "
      + "LEFT JOIN cards c ON c.user_id=? AND c.group_id=s.group_id AND c.date=a.date WHERE a.date=?",
      user.group_id, user.user_id, date);
    if (!row) return null;
    const { snapshot, ...card } = row;
    return { schedule: JSON.parse(snapshot), card: card.user_id == null ? null : decodeCard(card) };
  }
  jobStatement(user, kind, date = "", { priority = 2, due = Date.now(), payload = {}, replacePending = false } = {}) {
    const id = `${user.user_id}:${kind}:${date}`;
    const conflict = replacePending
      ? "ON CONFLICT(id) DO UPDATE SET epoch=excluded.epoch,priority=excluded.priority,due=excluded.due," + replaceJob
      : jobConflictUpdate();
    return ["INSERT INTO jobs(id,user_id,epoch,kind,date,priority,due,payload) VALUES(?,?,?,?,?,?,?,?) "
      + conflict.replace('revision=excluded.revision', 'revision=jobs.revision+1'), id, user.user_id, user.epoch, kind, date, priority, due, JSON.stringify(payload)];
  }
  async enqueue(user, kind, date, options) { return this.batch([this.jobStatement(user, kind, date, options)]); }
  async lock(id, now, action, { deliveryMode, dueOnly = false, onInbox, admit, inboxWork, clock, ideaJob } = {}) {
    const profile = this.userLease && (dueOnly || deliveryMode !== undefined);
    const token = (profile && dueOnly ? "due:" : onInbox ? "delivery:" : "") + crypto.randomUUID();
    const target = ideaJob ? " AND kind='idea' AND id=?" : "";
    const admission = dueOnly
      ? ["EXISTS(SELECT 1 FROM users WHERE user_id=? AND paused=0 AND blocked=0 AND next_due<=? AND "
        + (profile ? "NOT EXISTS(SELECT 1 FROM jobs WHERE user_id=users.user_id AND status='pending' AND kind<>'commands')"
          + " AND NOT EXISTS(SELECT 1 FROM inbox WHERE user_id=users.user_id AND status='pending')" : noWaitingInbox("users.user_id"))
        + ")", id, now]
      : deliveryMode === undefined ? admit ?? ["1"]
        : ["EXISTS(SELECT 1 FROM users WHERE user_id=? AND blocked=0) AND EXISTS(SELECT 1" + readyJob
          + target + deliveryFilter(deliveryMode) + inboxBeforeTail + ")", id, id, now, ...(ideaJob ? [ideaJob] : [])];
    // Registration, deletion and inbox keep their original lock, even when
    // the profile is absent or about to disappear. Both claims are atomic.
    const guard = profile ? ownsProfile : ownsLock;
    const claim = profile
      ? ["UPDATE users SET lease_token=?,lease_until=? WHERE user_id=? AND lease_until<=?"
        + " AND NOT EXISTS(SELECT 1 FROM locks WHERE user_id=? AND expires_at>?) AND " + admission[0] + " RETURNING lease_token AS token",
        token, now + 90000, id, now, id, now, ...admission.slice(1)]
      : ["INSERT INTO locks(user_id,token,expires_at) SELECT ?,?,? WHERE "
      // Privacy admission contains OR. The lease guard must cover both alternatives.
      + (admit ? "(" + admission[0] + ")" : admission[0]) + (this.leaseSchema ? " AND NOT EXISTS(SELECT 1 FROM users WHERE user_id=? AND lease_until>?)" : "")
      + " ON CONFLICT(user_id) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at WHERE locks.expires_at<=? RETURNING token",
    id, token, now + 90000, ...admission.slice(1), ...(this.leaseSchema ? [id, now] : []), now];
    // A hard stop after Telegram leaves the due token behind. Repair before
    // replacing it, in the same transaction. Use the original Minsk day
    // even if the next delivery runs after midnight. No cards on a clean lease.
    const recover = this.leaseSchema ? [[
      "UPDATE cards SET parts=json_set(parts,'$[0].hash',NULL) "
      + "WHERE user_id=(SELECT user_id FROM users WHERE user_id=? AND lease_token GLOB 'due:*' AND lease_until<=?) "
      + "AND NOT EXISTS(SELECT 1 FROM locks WHERE user_id=? AND expires_at>?) "
      + "AND date IN (SELECT date((lease_until-90000)/1000,'unixepoch','+3 hours') FROM users WHERE user_id=? "
      + "UNION ALL SELECT date((lease_until-90000)/1000,'unixepoch','+3 hours','+1 day') FROM users WHERE user_id=?) "
      + "AND json_array_length(parts)=1 AND json_extract(parts,'$[0].hash') IS NOT NULL", id, now, id, now, id, id,
    ]] : [];
    const claimBatch = async statements => (await this.batch([...recover, claim, ...statements])).slice(recover.length);
    let row, work;
    if (inboxWork) {
      const { commandKeys, privacy, prefetch = [], slot } = inboxWork;
      const [sql, ...args] = selectUser(id, commandKeys, privacy);
      const [locked, first, user, ...rest] = await claimBatch([
        ["SELECT update_id FROM inbox WHERE user_id=? AND status='pending'" + ownsLock
          + " ORDER BY received_at,update_id LIMIT 1", id, id, token],
        [sql + (privacy ? " WHERE 1" : "") + ownsLock, ...args, id, token], ...prefetch, ...(slot ? [slot(["EXISTS(SELECT 1 FROM locks WHERE user_id=? AND token=?)", id, token])] : [])]);
      row = locked.results[0];
      // The slot claim is last; it is wasted only when the lease is busy or the screen is unchanged.
      work = { first: first.results[0], user: decodeUser(user.results[0]), slotAt: slot && rest.at(-1)?.results?.[0]?.slot_at };
      if (row?.token === token) this.prime(prefetch, rest);
    } else if (deliveryMode === undefined) row = recover.length ? (await claimBatch([]))[0].results[0] : await this.first(...claim);
    else {
      const [sql, ...args] = selectUser(id);
      const selected = ideaJob ? ["SELECT *" + readyJob + target + guard, id, now, ideaJob, id, token]
        : selectJob(id, now, deliveryMode, token, guard);
      const [locked, user, job] = await claimBatch([[sql + guard, ...args, id, token], selected]);
      row = locked.results[0];
      work = { user: decodeUser(user.results[0]), job: job.results[0] };
    }
    if (row?.token !== token) return false;
    // A due edit holds the profile until its guarded receipt (or finally).
    // Stamp even when a concurrent publication invalidates that receipt.
    let editAt, invalidate;
    const deferEditStamp = profile && dueOnly ? (at, repair) => { editAt = at; invalidate = repair; } : undefined;
    const releaseProfile = (update) => {
      const [sql, ...args] = update ?? ["UPDATE users SET lease_token=NULL WHERE user_id=?", id];
      const fields = (editAt == null ? "" : "last_api_at=?,") + (update ? "lease_token=NULL,lease_until=0," : "lease_until=0,");
      if (editAt != null) args.unshift(editAt);
      return [sql.replace("UPDATE users SET ", "UPDATE users SET " + fields)
        + " AND lease_token=? RETURNING user_id" + (onInbox
          ? ",(SELECT update_id FROM inbox WHERE user_id=? AND status='pending' ORDER BY received_at,update_id LIMIT 1) AS pending" : ""),
        ...args, token, ...(onInbox ? [id] : [])];
    };
    const unlock = () => profile ? releaseProfile() : ["UPDATE locks SET expires_at=0" + (onInbox ? ",token=?" : "") + " WHERE user_id=? AND token=?"
      + (onInbox ? " RETURNING (SELECT update_id FROM inbox WHERE user_id=? AND status='pending' ORDER BY received_at,update_id LIMIT 1) AS pending" : ""),
    ...(onInbox ? [token.slice("delivery:".length)] : []), id, token, ...(onInbox ? [id] : [])];
    const wakeInbox = result => {
      const pending = result?.results?.[0]?.pending;
      if (pending != null) onInbox(pending);
    };
    let released = false;
    const complete = async (statements, finalProfile) => {
      this.rpcStage = 6;
      if (profile && (statements.length || finalProfile)) {
        // D1 batch has no JS transaction callback. SQLite RAISE is trigger-only,
        // so fail JSON validation on a lost lease to roll back the WHOLE batch,
        // including card receipts, job revisions and any pin follow-ups.
        const assertOwner = ["SELECT json(CASE WHEN EXISTS(SELECT 1 FROM users WHERE user_id=? AND lease_token=? AND lease_until>?)"
          + " THEN 'true' ELSE 'lost lease' END)", id, token, clock?.() ?? now];
        const result = await this.batch([assertOwner, ...statements, releaseProfile(finalProfile)]);
        released = Boolean(result.at(-1)?.results?.length);
        if (released) wakeInbox(result.at(-1));
        return result.slice(1, finalProfile ? undefined : -1);
      }
      if (finalProfile) statements = [...statements, finalProfile];
      const result = await this.batch([...statements, unlock()]);
      released = true;
      wakeInbox(result.at(-1));
      return result.slice(0, -1);
    };
    try { await action(token, work, complete, guard, deferEditStamp); return true; }
    finally {
      if (!released) {
        // A failed guarded commit must not release a possibly stale hash.
        // If this batch fails too, the expired token is the crash marker.
        try {
          wakeInbox(invalidate ? (await this.batch([invalidate, unlock()]))[1] : await this.run(...unlock()));
        } catch (error) {
          this.rpcStage = 7;
          throw error;
        }
      }
    }
  }
  backgroundPaused(row) {
    return row.rows_written >= this.quota.background || row.rows_read >= 800000 || row.requests >= 22000;
  }
  budgetLimits(lane = 'interactive') {
    return lane === 'service' ? [28000, 950000, this.quota.written]
      : lane === 'background' ? [22000, 800000, this.quota.background]
      : lane === 'source' ? [26000, 900000, this.quota.source]
      // Its own ceiling, well below the source and interactive ones: the
      // directory stops first and never takes the room a PDF publication or a
      // button press needs.
      : lane === 'directory' ? [24000, 700000, this.quota.source - 1000]
      : [27900, 948000, this.quota.written - 100];
  }
  recoveryCandidate(now) {
    if (!this.canRecover) return ["0"];
    return ["((EXISTS(SELECT 1 FROM settings WHERE key='source-error' AND value<>'null') "
      + "OR EXISTS(SELECT 1 FROM datasets WHERE status='staging' AND generation<? AND date>=?)) "
      + "AND NOT EXISTS(SELECT 1 FROM settings WHERE key='recovery' AND "
      + "(json_extract(value,'$.at')>? OR (json_extract(value,'$.day')=? AND "
      + "COALESCE(json_extract(value,'$.count'),3)>=3))))",
    now.getTime() - 300000, dateInTimezone(now, "Europe/Minsk"),
    now.getTime() - 20 * 60000, now.toISOString().slice(0, 10)];
  }
  async accountIdleTick(now) {
    const day = now.toISOString().slice(0, 10), cached = stoppedDays.get(this.db);
    if (cached?.day === day && cached.lane === 'interactive' && cached.until > now.getTime()) return false;
    // Probe jobs_ready(status,priority,due) once per supported priority.
    // Unknown priorities conservatively wake the router, including legacy jobs.
    const [recovery, ...recoveryArgs] = this.recoveryCandidate(now);
    // Do not create a budget row on a quiet UTC rollover. All real work
    // still goes through the atomic router reservation below.
    const idle = await this.first("SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM inbox WHERE status='pending')"
      + " AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.status='pending' AND j.priority IN (-2,-1,0,1,2,3,4,5) AND j.due<=?"
      + " AND EXISTS(SELECT 1 FROM users u WHERE u.user_id=j.user_id AND u.blocked=0))"
      + " AND NOT EXISTS(SELECT 1 FROM jobs WHERE status='pending' AND priority < -2)"
      + " AND NOT EXISTS(SELECT 1 FROM jobs WHERE status='pending' AND priority > 5)"
      + " AND NOT EXISTS(SELECT 1 FROM fanout WHERE status='pending')"
      + " AND NOT EXISTS(SELECT 1 FROM users WHERE paused=0 AND blocked=0 AND next_due<=?)"
      + " AND NOT (" + recovery + " AND NOT EXISTS(SELECT 1 FROM budgets WHERE day=? AND rows_written+220>=?))",
      now.getTime(), now.getTime(), ...recoveryArgs, day, this.quota.source);
    return Boolean(idle);
  }
  takeCredit(day) {
    const pool = creditFor(this.db, day);
    if (!pool) return emptyCredit;
    const pending = pool.pending;
    pool.pending = emptyCredit; // take synchronously, before any D1 await
    return pending;
  }
  // Also used for a definitive zero-row refusal. Never replay a debit
  // whose outcome is unknown. A late completion cannot evict tomorrow's pool.
  async returnCredit(day, credit, { immediate = false, restored = false } = {}) {
    let { read, written } = credit;
    if (!read && !written) return;
    const pool = creditFor(this.db, day);
    if (!pool && !immediate && read >= 0 && written >= 0) return;
    const next = pool && { read: pool.pending.read + read, written: pool.pending.written + written };
    if (!immediate && next && read >= 0 && written >= 0 && next.written <= 200 && next.read <= 12000) {
      pool.pending = next;
      if (!restored) creditSample(this.probe, "pooled", credit);
      return;
    }
    // This adjustment already costs a write. Settle the whole same-day
    // balance, including earlier completions that could otherwise be lost
    // on eviction. Detach before I/O, never replay on an ambiguous result.
    if (next) {
      pool.pending = emptyCredit;
      ({ read, written } = next);
    }
    // Charge for this UPDATE too, with one extra row for boundary races.
    let result;
    try {
      result = await this.run("UPDATE budgets SET rows_read=rows_read+?,rows_written=rows_written+? WHERE day=?",
        2 - read, 2 - written, day);
    } finally {
      if (this.probe) {
        const applied = result?.meta?.changes === 1;
        const own = restored ? emptyCredit : credit;
        creditSample(this.probe, applied ? "paid" : "unknown", own);
        creditSample(this.probe, applied ? "shared" : "uncertainShared",
          { read: read - own.read, written: written - own.written });
        if (!applied) this.probe.unknown++;
      }
    }
  }
  async budget(now = new Date(), requests = 1, { service = false, router = false, userWork = false, lane = service ? 'service' : 'interactive', with: statements = [] } = {}) {
    const day = now.toISOString().slice(0, 10); // Account daily quotas use UTC.
    const cached = stoppedDays.get(this.db);
    // Exhausting background/source allowance must never cache a manual stop.
    if (!service && cached?.day === day && cached.lane === lane && cached.until > now.getTime()) return {mode:"stopped"};
    // The Mini App directory reserves what one snapshot read costs: many
    // concurrent misses must not exhaust the shared allowance by reservation.
    this.reserved = lane === 'directory' ? { read: 1000, written: 4 }
      : { read: service ? 500 : 2000, written: service || router ? 20 : userWork ? 100 : 200 };
    // The service allowance is INSIDE the unchanged daily ceiling. Lightweight
    // orchestration does not reserve the full delivery batch's write allowance.
    const limits = this.budgetLimits(lane);
    const credit = this.takeCredit(day);
    // Keep INSERT positive. Only an existing reservation on this same day
    // can fund a credit, and admission checks the same net cost as the debit.
    const r = this.reserved.read - credit.read, w = this.reserved.written - credit.written;
    this.reservationDay = day;
    const reserve = ["INSERT INTO budgets(day,requests,rows_read,rows_written) VALUES(?,?,?,?) "
      + "ON CONFLICT(day) DO UPDATE SET requests=requests+excluded.requests,rows_read=rows_read+?,rows_written=rows_written+? "
      + "WHERE requests+excluded.requests<? AND rows_read+?<? AND rows_written+?<? RETURNING *",
    day, requests, this.reserved.read, this.reserved.written, r, w, limits[0], r, limits[1], w, limits[2]];
    // A tap reserves its allowance and becomes durable in one round trip.
    const [reserved, ...results] = statements.length ? await this.batch([reserve, ...statements]) : [];
    const row = reserved ? reserved.results[0] ?? null : await this.first(...reserve);
    if (!row) {
      // The directory fallback is only valid above its read ceiling. A
      // concurrent refund can restore normal admission at any moment.
      if (!service && lane !== "directory") stoppedDays.set(this.db, { day, lane, until: now.getTime() + 60000 });
      this.reserved = null;
      await this.returnCredit(day, credit);
      return {mode:'stopped', results};
    }
    if (router) this.routerCredit = credit;
    return { ...row, mode: this.backgroundPaused(row) ? 'saving' : 'normal', results };
  }
  async flushBudget(now = new Date(), { immediate = false } = {}) {
    if (!this.reserved) return;
    const reserved = this.reserved;
    this.reserved = null;
    await this.returnCredit(this.reservationDay ?? now.toISOString().slice(0, 10),
      { read: reserved.read - this.read, written: reserved.written - this.written }, { immediate });
  }
}
