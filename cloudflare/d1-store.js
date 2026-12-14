import { clockQuery, applyClocks } from "./maintenance-clock.js";
import { EMPTY_STATE } from "../src/state-shape.js";

export class D1StateStore {
  constructor(database) {
    this.database = database;
    this.state = structuredClone(EMPTY_STATE);
  }

  async load(withClocks = false) {
    const row = await this.database.prepare("SELECT json" + (withClocks ? ", " + clockQuery + " AS clocks" : "")
      + " FROM app_state WHERE id = 1").first();
    this.clocks = JSON.parse(row?.clocks ?? "{}");
    if (row?.json) {
      const loaded = JSON.parse(row.json);
      this.state = {
        ...structuredClone(EMPTY_STATE),
        ...loaded,
        version: 3,
        health: { ...structuredClone(EMPTY_STATE.health), ...(loaded.health ?? {}) },
      };
    }
    if (withClocks) applyClocks(this.state.health, this.clocks);
    this.savedJson = JSON.stringify(this.state);
    this.savedContentJson = JSON.stringify({ ...this.state, health: null });
    this.savedHealth = { ...this.state.health };
    return this.state;
  }

  configureChat(chatId) {
    const normalized = String(chatId);
    if (!normalized.startsWith("-")) throw new Error("Configured Telegram chat must be a group or supergroup");
    if (String(this.state.chatId ?? "") === normalized) return false;
    this.state.chatId = normalized;
    this.state.health.nextLiveReconcileAt = 0;
    this.state.pinnedSchedule = null;
    this.state.pinCapability = null;
    this.state.pendingUnpinMessageIds = [];
    for (const record of Object.values(this.state.schedules)) {
      for (const key of [
        "messageId", "messageChatId", "publishedScheduleHash", "publishedSchedule", "renderHash", "sentHash",
        "pinnedHash", "previousMessageId", "sentAt", "editedAt", "viewMode",
        "changeSummary", "corrected", "changeNotifications", "changeNotificationSequence", "renderInputKey",
      ]) delete record[key];
    }
    return true;
  }

  async save() {
    const serialized = JSON.stringify(this.state);
    if (serialized === this.savedJson) return;
    const healthPatch = Object.fromEntries(Object.entries(this.state.health)
      .filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(this.savedHealth?.[key])));
    const contentJson = JSON.stringify({ ...this.state, health: null });
    // Most minute ticks only change health. Do not serialize the entire 90 KB
    // timetable snapshot into a D1 request just to advance a timestamp.
    if (contentJson === this.savedContentJson) await patchHealth(this.database, healthPatch);
    else await this.database.prepare(
      "INSERT INTO app_state (id, json, updated_at) VALUES (1, ?, ?) "
      + "ON CONFLICT(id) DO UPDATE SET json = json_set(excluded.json, '$.health', "
      + "json_patch(COALESCE(json_extract(app_state.json, '$.health'), '{}'), json(?))), updated_at = excluded.updated_at",
    ).bind(serialized, new Date().toISOString(), JSON.stringify(healthPatch)).run();
    this.savedJson = serialized;
    this.savedContentJson = contentJson;
    this.savedHealth = { ...this.state.health };
  }
}

// Source discovery uses its own lease and only patches health. A concurrent
// Telegram snapshot must neither block discovery nor overwrite these fields.
export async function patchHealth(database, patch, { heartbeatKey, now = new Date(), lane, tick, teacherStatus } = {}) {
  const serialized = JSON.stringify(patch);
  const args = [JSON.stringify(EMPTY_STATE), serialized, now.toISOString(), serialized];
  let condition = "";
  if (lane && tick) {
    condition = " WHERE COALESCE(json_extract(app_state.json,?),0)<?";
    args.push("$.health." + lane + "Stamp.tick", tick);
  } else if (teacherStatus) {
    condition = " WHERE COALESCE(json_extract(app_state.json,'$.health.teacherCards.status'),'ok')<>?";
    args.push(teacherStatus);
  } else if (heartbeatKey) {
    if (!/^[A-Za-z]+$/u.test(heartbeatKey)) throw new Error("Invalid heartbeat key");
    const clocks = new Set(["lastCronCompletedAt", "lastReconcileSuccessAt", "lastSourcePollAt", "lastSourcePollSuccessAt", "nextSourcePollAt", "lastQueuesSuccessAt", "lastAttentionSuccessAt"]);
    condition = " WHERE (COALESCE(json_extract(app_state.json,?), '')<=?";
    args.push(`$.health.${heartbeatKey}`, new Date(now.getTime() - 180000).toISOString());
    for (const key of Object.keys(patch).filter(key => !clocks.has(key))) {
      condition += " OR json_extract(app_state.json,?) IS NOT json_extract(?,?)";
      args.push(`$.health.${key}`, serialized, `$.${key}`);
    }
    condition += ")";
  }
  await database.prepare(
    "INSERT INTO app_state (id, json, updated_at) VALUES (1, json_set(?, '$.health', json(?)), ?) "
    + "ON CONFLICT(id) DO UPDATE SET json = json_set(app_state.json, '$.health', "
    + "json_patch(COALESCE(json_extract(app_state.json, '$.health'), '{}'), json(?))), updated_at = excluded.updated_at" + condition,
  ).bind(...args).run();
}

// Telegram work is bounded to 25 seconds. An interrupted invocation must not
// stall more than the next minute tick; slow discovery has a separate lease.
export async function sourceTickSeen(database, name, interval) {
  if (interval === null) return false;
  return Boolean(await database.prepare("SELECT 1 FROM runtime_locks WHERE "
    + "(name=? AND (locked_until>? OR COALESCE(json_extract(CASE WHEN json_valid(owner) THEN owner ELSE '{}' END,'$.interval'),-1)>=?)) "
    + "OR (name=? AND locked_until>=?) LIMIT 1")
    .bind(name, Date.now(), interval, `maintenance-admission:${name}`, interval).first());
}

export async function withStateLock(database, task, { name = "state", leaseMs = name === "state" ? 60_000 : 180_000, interval = null } = {}) {
  const lane = name === 'state' ? 'live' : name;
  if (interval !== null && (!['state', 'source'].includes(name) || !Number.isSafeInteger(interval) || interval < 0)) throw new Error('Invalid maintenance interval');
  const token = crypto.randomUUID();
  const owner = interval === null ? token : JSON.stringify({ token, interval });
  const now = Date.now();
  const saved = "CASE WHEN json_valid(runtime_locks.owner) THEN runtime_locks.owner ELSE '{}' END";
  // Ordinary internal calls preserve the tick marker too: they must not reopen
  // a completed signed tick for replay. Old plain-token rows remain compatible.
  const nextOwner = interval === null
    ? "CASE WHEN json_type(" + saved + ",'$.interval')='integer' THEN json_set(" + saved + ",'$.token',excluded.owner) ELSE excluded.owner END"
    : 'excluded.owner';
  const acquired = await database.prepare(
    "INSERT INTO runtime_locks(name,owner,locked_until) SELECT ?,?,? WHERE "
    + (interval === null ? '1' : 'NOT EXISTS(SELECT 1 FROM runtime_locks legacy WHERE legacy.name=? AND legacy.locked_until>=?)')
    + " ON CONFLICT(name) DO UPDATE SET owner=" + nextOwner + ",locked_until=excluded.locked_until WHERE runtime_locks.locked_until<=?"
    + (interval === null ? '' : " AND COALESCE(json_extract(" + saved + ",'$.interval'),-1)<?"),
  ).bind(name, owner, now + leaseMs, ...(interval === null ? [] : [`maintenance-admission:${lane}`, interval]), now, ...(interval === null ? [] : [interval])).run();
  // An inserted lock can also update its durable storage counter.
  if (!(acquired.meta?.changes > 0)) return { acquired: false };
  try { return { acquired: true, value: await task() }; }
  finally {
    const persistent = name === 'state' || name === 'source';
    const owned = "(owner=? OR json_extract(CASE WHEN json_valid(owner) THEN owner ELSE '{}' END,'$.token')=?)";
    if (!persistent) await database.prepare('DELETE FROM runtime_locks WHERE name=? AND ' + owned).bind(name, owner, token).run();
    else await database.prepare("UPDATE runtime_locks SET owner=CASE WHEN json_type(CASE WHEN json_valid(owner) THEN owner ELSE '{}' END,'$.interval')='integer' THEN json_set(owner,'$.token','') ELSE '' END,locked_until=0 WHERE name=? AND " + owned).bind(name, owner, token).run();
  }
}
