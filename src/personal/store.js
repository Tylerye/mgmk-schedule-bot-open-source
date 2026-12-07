import { commandsWhenIdle, manualJobsOnly, personalQuota } from './quota.js';
import { dateInTimezone } from '../dates.js';
const stoppedDays = new WeakMap();
const idleReadEstimate = new WeakMap();
const notice = "COALESCE(json_extract(jobs.payload,'$.missingNotice'),json_extract(excluded.payload,'$.missingNotice'))";
const keepMissingNotice = payload => `CASE WHEN ${notice} IS NULL THEN ${payload} ELSE json_set(${payload},'$.missingNotice',json(${notice})) END`;
const replaceJob = `payload=${keepMissingNotice('excluded.payload')},revision=excluded.revision,status='pending',completed_at=NULL`;
const samePendingJob = "jobs.status='pending' AND jobs.epoch=excluded.epoch";
const decodeCard = row => row && { ...row, parts: JSON.parse(row.parts), schedule: row.schedule_payload ? JSON.parse(row.schedule_payload) : null };
const decodeUser = row => row && { ...row, auto_pin: row.auto_pin === null ? true : JSON.parse(row.auto_pin) };
const selectUser = (id, commandKeys = [], privacy = false) => ["SELECT u.*, p.value AS auto_pin, EXISTS(SELECT 1 FROM settings WHERE key=?) AS has_homework"
  + (commandKeys.length ? ",(SELECT json_group_object(key,json(value)) FROM settings WHERE key IN (?,?,?)) AS command_markers " : " ")
  + (privacy ? ",a.user_id AS privacy_id,a.deleting AS privacy_deleting,a.last_active_at AS privacy_active "
    + "FROM (SELECT ? AS id) request LEFT JOIN users u ON u.user_id=request.id LEFT JOIN privacy_accounts a ON a.user_id=request.id "
    : "FROM users u ")
  + "LEFT JOIN settings p ON p.key=?" + (privacy ? "" : " WHERE u.user_id=?"),
  `homework:${id}`, ...commandKeys, ...(privacy ? [id, `auto-pin:${id}`] : [`auto-pin:${id}`, id])];
const ownsLock = ' AND EXISTS(SELECT 1 FROM locks WHERE user_id=? AND token=?)';
const readyJob = " FROM jobs WHERE user_id=? AND status='pending' AND due<=?";
const deliveryFilter = mode => mode === "normal" ? commandsWhenIdle("jobs") : manualJobsOnly(mode);
const noWaitingInbox = user => `NOT EXISTS(SELECT 1 FROM inbox WHERE user_id=${user} AND status='pending' AND update_id>0 `
  + "AND (json_extract(payload,'$.acknowledged')=1 OR json_type(payload,'$.callbackId')='text'))";
// A queued screen or callback can be the fallback of an earlier tap.
export const deliveryInboxPriority = alias => ` AND (${alias}.kind IN ('reply','callback','rating-response') OR ${noWaitingInbox(alias + ".user_id")})`;
const inboxBeforeTail = deliveryInboxPriority("jobs");
const selectJob = (id, due, mode, token) => ["SELECT *" + readyJob + deliveryFilter(mode)
  + inboxBeforeTail + (token ? ownsLock : '') + " ORDER BY priority,due,id LIMIT 1", id, due, ...(token ? [id, token] : [])];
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
  constructor(db, env = {}) { this.db = db; this.quota = personalQuota(env); this.canRecover = Boolean(env.LEGACY); this.read = 0; this.written = 0; }
  measure(result) {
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
  async user(id, { commandKeys, privacy } = {}) {
    return decodeUser(await this.first(...selectUser(id, commandKeys, privacy)));
  }
  async pendingJob(id, due, mode) {
    return this.first(...selectJob(id, due, mode));
  }
  async groups() { return (await this.all("SELECT payload FROM catalog")).map(r => JSON.parse(r.payload)); }
  async schedules(group) {
    return (await this.all("SELECT s.payload FROM snapshots s JOIN active_versions a ON a.dataset_id=s.dataset_id WHERE s.group_id=? ORDER BY a.date", group)).map(r => JSON.parse(r.payload));
  }
  upcomingStatement(group, today) {
    return ["SELECT s.payload FROM active_versions a CROSS JOIN snapshots s "
      + "WHERE a.date>=? AND s.dataset_id=a.dataset_id AND s.group_id=? ORDER BY a.date LIMIT 2", today, group];
  }
  async upcomingSchedules(group, today) {
    const rows = await this.all(...this.upcomingStatement(group, today));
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
  campaignReceipt(userId, campaign, messageId = null) {
    // The status index scans unrelated successful sends for a bound GLOB.
    // Both bounds use the primary key. ':' immediately precedes ';' in ASCII.
    const prefix = `${userId}:alert:${campaign}`;
    return this.first("SELECT id,result FROM operations WHERE id>=? AND id<? AND method='sendMessage' AND +status='succeeded'"
      + (messageId === null ? "" : " AND json_extract(result,'$.message_id')=?") + " ORDER BY rowid LIMIT 1",
    prefix + ":", prefix + ";", ...(messageId === null ? [] : [messageId]));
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
  weekStatement(group, start, end) {
    return ["SELECT a.date, s.payload, NULL AS effective_from "
      + "FROM active_versions a LEFT JOIN snapshots s ON s.dataset_id=a.dataset_id AND s.group_id=? "
      + "WHERE a.date BETWEEN ? AND ? UNION ALL "
      + "SELECT NULL, p.value, json_extract(m.value,'$.effectiveFrom') FROM settings m JOIN settings p ON p.key=? "
      + "WHERE m.key='weekly:manifest' AND json_extract(m.value,'$.effectiveFrom')<=? "
      + "AND EXISTS (SELECT 1 FROM json_each(m.value,'$.groups') WHERE value=?) ORDER BY 1",
    group, start, end, "weekly:" + group, end, group];
  }
  async weekSchedules(group, start, end, extra = []) {
    const statement = this.weekStatement(group, start, end);
    // The report is optional. If its batch fails, still serve the timetable.
    const rows = extra.length
      ? await this.batch([statement, ...extra]).then(([week]) => week.results, () => this.all(...statement))
      : await this.all(...statement);
    const plan = rows.find(row => row.effective_from);
    return { schedules: rows.filter(row => row.date && row.payload).map(row => JSON.parse(row.payload)),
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
  async lock(id, now, action, { deliveryMode, dueOnly = false, onInbox, admit, inboxWork } = {}) {
    const token = (onInbox ? "delivery:" : "") + crypto.randomUUID();
    const admission = dueOnly
      ? ["EXISTS(SELECT 1 FROM users WHERE user_id=? AND paused=0 AND blocked=0 AND next_due<=? AND "
        + noWaitingInbox("users.user_id") + ")", id, now]
      : deliveryMode === undefined ? admit ?? ["1"]
        : ["EXISTS(SELECT 1 FROM users WHERE user_id=? AND blocked=0) AND EXISTS(SELECT 1" + readyJob
          + deliveryFilter(deliveryMode) + inboxBeforeTail + ")", id, id, now];
    const claim = ["INSERT INTO locks(user_id,token,expires_at) SELECT ?,?,? WHERE "
      + admission[0]
      + " ON CONFLICT(user_id) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at WHERE locks.expires_at<=? RETURNING token",
    id, token, now + 90000, ...admission.slice(1), now];
    let row, work;
    if (inboxWork) {
      const { updateId, commandKeys, privacy, prefetch = [], slot } = inboxWork;
      const [sql, ...args] = selectUser(id, commandKeys, privacy);
      const [locked, first, user, ...rest] = await this.batch([claim,
        ["SELECT update_id FROM inbox WHERE user_id=? AND status='pending' AND update_id<=?" + ownsLock
          + " ORDER BY update_id LIMIT 1", id, updateId, id, token],
        [sql + (privacy ? " WHERE 1" : "") + ownsLock, ...args, id, token], ...prefetch, ...(slot ? [slot(["EXISTS(SELECT 1 FROM locks WHERE user_id=? AND token=?)", id, token])] : [])]);
      row = locked.results[0];
      // The slot claim is last; it is wasted only when the lease is busy or the screen is unchanged.
      work = { first: first.results[0], user: decodeUser(user.results[0]), slot: Boolean(slot && rest.at(-1)?.results?.[0]) };
      if (row?.token === token) this.prime(prefetch, rest);
    } else if (deliveryMode === undefined) row = await this.first(...claim);
    else {
      const [sql, ...args] = selectUser(id);
      const [locked, user, job] = await this.batch([claim, [sql + ownsLock, ...args, id, token], selectJob(id, now, deliveryMode, token)]);
      row = locked.results[0];
      work = { user: decodeUser(user.results[0]), job: job.results[0] };
    }
    if (row?.token !== token) return false;
    const unlock = ["UPDATE locks SET expires_at=0" + (onInbox ? ",token=?" : "") + " WHERE user_id=? AND token=?"
      + (onInbox ? " RETURNING (SELECT update_id FROM inbox WHERE user_id=? AND status='pending' ORDER BY update_id LIMIT 1) AS pending" : ""),
    ...(onInbox ? [token.slice("delivery:".length)] : []), id, token, ...(onInbox ? [id] : [])];
    const wakeInbox = result => {
      const pending = result?.results?.[0]?.pending;
      if (pending != null) onInbox(pending);
    };
    let released = false;
    const complete = async statements => {
      const result = await this.batch([...statements, unlock]);
      released = true;
      wakeInbox(result.at(-1));
      return result.slice(0, -1);
    };
    try { await action(token, work, complete); return true; }
    finally { if (!released) wakeInbox(await this.run(...unlock)); }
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
    // Match the normal router admission headroom, even for the last idle tick.
    const estimate = idleReadEstimate.get(this.db) ?? 8;
    const [recovery, ...recoveryArgs] = this.recoveryCandidate(now);
    const result = await this.run("UPDATE budgets SET requests=requests+2,rows_read=rows_read+?,rows_written=rows_written+2"
      + " WHERE day=? AND requests+2<22000 AND rows_read+2000<800000 AND rows_written+20<?"
      + " AND NOT EXISTS(SELECT 1 FROM inbox WHERE status='pending')"
      + " AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.status='pending' AND j.priority IN (-2,-1,0,1,2,3,4,5) AND j.due<=?"
      + " AND EXISTS(SELECT 1 FROM users u WHERE u.user_id=j.user_id AND u.blocked=0))"
      + " AND NOT EXISTS(SELECT 1 FROM jobs WHERE status='pending' AND priority < -2)"
      + " AND NOT EXISTS(SELECT 1 FROM jobs WHERE status='pending' AND priority > 5)"
      + " AND NOT EXISTS(SELECT 1 FROM fanout WHERE status='pending')"
      + " AND NOT EXISTS(SELECT 1 FROM users WHERE paused=0 AND blocked=0 AND next_due<=?)"
      + " AND NOT (rows_written+220<? AND " + recovery + ")",
      estimate, day, this.quota.background, now.getTime(), now.getTime(), this.quota.source, ...recoveryArgs);
    if (!result.meta.changes) return false;
    const measured = this.read + 1;
    if (estimate !== measured || this.written !== 1) {
      this.reserved = { read: estimate, written: 2 };
      await this.flushBudget(now);
      idleReadEstimate.set(this.db, measured);
    }
    return true;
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
    const reserve = ["INSERT INTO budgets(day,requests,rows_read,rows_written) VALUES(?,?,?,?) ON CONFLICT(day) DO UPDATE SET requests=requests+excluded.requests,rows_read=rows_read+excluded.rows_read,rows_written=rows_written+excluded.rows_written WHERE requests+excluded.requests<? AND rows_read+excluded.rows_read<? AND rows_written+excluded.rows_written<? RETURNING *", day, requests, this.reserved.read, this.reserved.written, ...limits];
    // A tap reserves its allowance and becomes durable in one round trip.
    const [reserved, ...results] = statements.length ? await this.batch([reserve, ...statements]) : [];
    const row = reserved ? reserved.results[0] ?? null : await this.first(...reserve);
    if (!row) {
      if (!service) stoppedDays.set(this.db, { day, lane, until: now.getTime() + 60000 });
      this.reserved = null;
      return {mode:'stopped', results};
    }
    return { ...row, mode: this.backgroundPaused(row) ? 'saving' : 'normal', results };
  }
  async flushBudget(now = new Date()) {
    // Measured D1 meta includes index writes. Reserve 2 additional writes/reads
    // for this accounting query and boundary races rather than undercount it.
    if (!this.reserved) return;
    await this.run("UPDATE budgets SET rows_read=rows_read+?,rows_written=rows_written+? WHERE day=?",
      this.read + 2 - this.reserved.read, this.written + 2 - this.reserved.written, now.toISOString().slice(0, 10));
    this.reserved = null;
  }
}
