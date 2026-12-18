// Temporary, opt-in. The same six immutable windows apply across isolates.
// Each accepted batch costs one settings write (+2 for a new key and its
// counter trigger) and one budget write. No retries on an unknown result.
const begin = Date.parse("2026-12-18T13:30:00Z");
const windows = [
  ["2026-12-18T14:30Z", 32], ["2026-12-18T15:30Z", 32], ["2026-12-19T00:00Z", 60],
  ["2026-12-19T07:00Z", 36], ["2026-12-19T10:00Z", 42], ["2026-12-19T13:25Z", 46],
].map(([end, limit]) => [Date.parse(end), limit]);

const stopped = new WeakMap();
export function startProbe(enabled, now, ordinal, due = false, db) {
  if (!enabled || now < begin || !Number.isSafeInteger(ordinal) || ordinal < 1 || ordinal > 7500) return;
  const index = windows.findIndex(([end]) => now < end);
  if (index < 0 || stopped.get(db) === index) return;
  return {
    index, minute: Math.floor((now - begin) / 60000), dueRouter: Number(due),
    reserve: 0, refused: 0, lostReserve: 0, debitR: 0, debitW: 0,
    slots: 0, free: 0, taken: 0, dueSlot: 0, denied: 0, gateError: 0, cost: 0, invalid: 0,
    dispatched: 0, before: 0, after: 0, http: 0, httpFailed: 0,
    due: 0, cards: 0, pins: 0, other: 0, idle: 0, stages: Array(8).fill(0), rejected: Array(5).fill(0),
    sharedR: 0, sharedW: 0, uncertainSharedR: 0, uncertainSharedW: 0,
    read: 0, written: 0, pooledR: 0, pooledW: 0, reusedR: 0, reusedW: 0,
    rolledR: 0, rolledW: 0, paidR: 0, paidW: 0, unknownR: 0, unknownW: 0, unknown: 0,
  };
}

export function creditSample(p, field, credit) {
  if (!p) return;
  p[field + "R"] += credit.read;
  p[field + "W"] += credit.written;
}

// Charge a bounded attempt to the parent before settlement. This includes
// the reads of a competing writer that sees a full or budget-blocked window.
export function prepareProbe(store) {
  const p = store.probe;
  if (!p || !store.reserved || store.read + 6 > store.reserved.read
    || stopped.get(store.db) === p.index || Date.now() >= windows[p.index][0]
    || (!p.lostReserve && p.dispatched + p.http < 2)) return false;
  store.read += 6;
  return true;
}

export async function saveProbe(store) {
  const p = store.probe;
  const [end, limit] = windows[p.index];
  if (Date.now() >= end || stopped.get(store.db) === p.index) return;
  // Only counters from this parent. No error messages or user/job keys.
  const item = JSON.stringify(p);
  if (item.length > 768) return;
  const key = "rpc-window-v1:" + p.index;
  const day = store.reservationDay;
  const cap = Math.min(store.quota.background - 2000, store.quota.written - 8000);
  const [write] = await store.db.batch([
    store.statement("INSERT INTO settings(key,value) SELECT ?,json_array(json(?)) "
      + "WHERE unixepoch()>=? AND unixepoch()<? AND EXISTS(SELECT 1 FROM budgets "
      + "WHERE day=? AND rows_written+4<? AND rows_read+12<700000) "
      + "ON CONFLICT(key) DO UPDATE SET value=json_insert(settings.value,'$[#]',json(?)) "
      + "WHERE json_array_length(settings.value)<?",
    [key, item, (windows[p.index-1]?.[0] ?? begin) / 1000, end / 1000, day, cap, item, limit]),
    store.statement("UPDATE budgets SET rows_written=rows_written+4 "
      + "WHERE day=? AND changes()=1", [day]),
  ]);
  // Only an optimization. SQL enforces the limit across all cold bindings.
  if (write.meta?.changes === 0) stopped.set(store.db, p.index);
}
