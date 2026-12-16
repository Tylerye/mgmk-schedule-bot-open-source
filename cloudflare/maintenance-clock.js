// The per-lane row is authoritative for errors, recovery and version changes.
// Collected clocks never modify it. A receipt is usable only against the same
// direct stamp; even a delayed write cannot acknowledge a subsequent error.
const row = "maintenance:success";
export const clockQuery = "(SELECT owner FROM runtime_locks WHERE name='maintenance:success')";
const keys = { live: "lastReconcileSuccessAt", source: "lastSourcePollSuccessAt",
  queues: "lastQueuesSuccessAt", attention: "lastAttentionSuccessAt" };

export function applyClocks(health, clocks) {
  for (const [lane, stamp] of Object.entries(clocks)) {
    const key = keys[lane];
    if (!key) continue;
    const direct = health[lane + "Stamp"];
    if (!direct || direct.tick !== stamp.anchor || direct.version !== stamp.version
      || health[lane + "Error"]) continue;
    if (health[key] >= stamp.at) continue;
    health[key] = stamp.at;
    if (!health.lastCronCompletedAt || health.lastCronCompletedAt < stamp.at) health.lastCronCompletedAt = stamp.at;
    if (lane === "source") {
      health.lastSourcePollAt = stamp.at;
      health.nextSourcePollAt = new Date(Date.parse(stamp.at)+60000).toISOString();
    }
  }
}

export async function collectClock(env, lane, tick, context) {
  const key = keys[lane];
  const version = env.CF_VERSION_METADATA?.id ?? "local";
  const now = Date.now();
  if (!key) return null;
  const result = await env.DB.prepare("SELECT json_extract(json,?) AS direct,json_extract(json,?) AS at,json_extract(json,?) AS error,"
      + clockQuery + " AS clocks FROM app_state WHERE id=1").bind("$.health."+lane+"Stamp", "$.health."+key, "$.health."+lane+"Error").first();
  const direct = JSON.parse(result?.direct ?? "null");
  if (!direct || direct.version !== version || result.error) return null;
  const previous = JSON.parse(result.clocks ?? "{}")[lane];
  const since = previous?.anchor === direct.tick && previous.version === version ? previous.at : null;
  const age = now - Math.max(Date.parse(result.at ?? direct.at), Date.parse(since) || 0);
  if (!Number.isFinite(age)) return null;
  if (tick <= direct.tick || tick <= previous?.tick) return {};
  const stamp = { tick, anchor: direct.tick, version, at: new Date(now).toISOString() };
  // A fresh success can join a sibling's write, but never start its own.
  // This aligns the three-minute clocks with the two-minute source poll.
  if (age < (lane === "source" ? 110000 : 170000)) return { stamp, optional: true };
  // On sparse night checks and the last chance before readiness expires,
  // confirm persistence independently even if the HTTP caller disappeared.
  if (age >= 225000) context.waitUntil((async () => {
    await new Promise(resolve => setTimeout(resolve, 2500));
    const saved = await env.DB.prepare("SELECT owner FROM runtime_locks WHERE name=?").bind(row).first();
    if (!(JSON.parse(saved?.owner ?? "{}")[lane]?.tick >= tick)) await saveClocks(env.DB, { [lane]: stamp });
  })());
  return { stamp };
}

export async function saveClocks(db, stamps) {
  if (!Object.keys(stamps).length) return;
  const newer = " FROM json_each(excluded.owner) e WHERE json_extract(e.value,'$.tick')>"
    + "COALESCE(json_extract(runtime_locks.owner,'$.'||e.key||'.tick'),-1)";
  await db.prepare("INSERT INTO runtime_locks(name,owner,locked_until) VALUES(?,?,0) ON CONFLICT(name) DO UPDATE SET "
    + "owner=json_patch(runtime_locks.owner,(SELECT json_group_object(e.key,json(e.value))" + newer + "))"
    + " WHERE EXISTS(SELECT 1" + newer + ")").bind(row, JSON.stringify(stamps)).run();
}

export function clockCollector(env, tick) {
  const pending = {};
  const writes = [];
  let timer;
  function flush() {
    clearTimeout(timer);
    timer = null;
    const batch = { ...pending };
    for (const lane of Object.keys(batch)) delete pending[lane];
    const write = saveClocks(env.DB, batch);
    write.catch(() => {}); // observed below even if another HTTP lane stalls
    writes.push(write);
  }
  return {
    add(lane, result) {
      const stamp = result?.stamp;
      if (!result?.ok || result.duplicate || result.lane !== lane || stamp?.tick !== tick
        || stamp.version !== (env.CF_VERSION_METADATA?.id ?? "local") || !(stamp.anchor < tick)
        || !Number.isFinite(Date.parse(stamp.at)) || Date.parse(stamp.at) < tick || Date.parse(stamp.at) > Date.now()+1000) return;
      pending[lane] = stamp;
      if (!timer && !result.optional) timer = setTimeout(flush, 550);
    },
    async finish() { if (timer) flush(); await Promise.all(writes); },
  };
}
