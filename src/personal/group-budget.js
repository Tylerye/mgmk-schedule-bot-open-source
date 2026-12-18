import { creditSample } from "./rpc-probe.js";

// Request-local capabilities, never sent over HTTP or persisted in a queue.
// Each parent owns a fresh debit. Losing the parent loses only the refund.
const read = 2000, written = 100;
// A card that lost its Telegram slot must not wait behind a whole wave of
// lower-priority pins. Fund at most one trailing group before rechecking
// the durable queue. Even a locked card still lets those pins progress.
export function groupDeliveryRows(rows, lanes) {
  if (!rows.some(row => row.publishing)) return rows;
  const tail = rows.findIndex(row => row.first_priority > 1);
  return tail < 0 ? rows : rows.slice(0, tail + lanes);
}

export class GroupBudget {
  constructor(store, startedAt) {
    this.store = store;
    this.day = new Date(startedAt).toISOString().slice(0, 10);
    this.end = Date.parse(this.day) + 86400000;
    this.credit = { read: 0, written: 0 };
    this.free = 0;
  }
  async reserve(count, now, ahead = false) {
    if (this.closed || this.free || count < 2 || count > 6 || !Number.isInteger(count)
      || now < this.end - 86400000 || now + 30000 >= this.end) return false;
    // Reconcile completed calls on the next debit. Never wait for a slower
    // sibling. Completions arriving during this query belong to the next one.
    const credit = this.credit;
    this.credit = { read: 0, written: 0 };
    const pending = this.store.takeCredit(this.day);
    const r = count * read - credit.read - pending.read, w = count * written - credit.written - pending.written;
    const limits = this.store.budgetLimits("background");
    // Speculative slots must leave room for a cold directory read. Check
    // the net balance atomically, not the router's earlier snapshot.
    if (ahead) limits[1] = Math.min(limits[1], this.store.budgetLimits("directory")[1] - 1000);
    const p = this.store.probe;
    let row;
    try {
      row = await this.store.first("UPDATE budgets SET requests=requests+?,rows_read=rows_read+?,rows_written=rows_written+?"
        + " WHERE day=? AND requests+?<? AND rows_read+?<? AND rows_written+?<? RETURNING day",
        count, r, w, this.day, ...[count, r, w].flatMap((n, i) => [n, limits[i]]));
    } catch (error) {
      // Do not restore or replay credits on an ambiguous debit.
      if (p) {
        p.lostReserve++;
        p.debitR += r;
        p.debitW += w;
        creditSample(p, "unknown", credit);
        creditSample(p, "uncertainShared", pending);
      }
      throw error;
    }
    if (!row) {
      if (p) p.refused++;
      this.credit.read += credit.read;
      this.credit.written += credit.written;
      await this.store.returnCredit(this.day, pending, { restored: true });
      return false;
    }
    if (p) {
      p.reserve++;
      p.slots += count;
      creditSample(p, "reused", pending);
      creditSample(p, "rolled", credit);
    }
    this.free = count;
    return true;
  }
  async dispatch(run, target) {
    if (this.closed || !this.free) throw Error("No background slot");
    this.free--;
    const p = this.store.probe;
    if (p) p.dispatched++;
    let open = true, taken = false;
    try {
      // Only this loopback invocation receives the callback. Consume before
      // any await, including when two calls arrive in the same event turn.
      const cost = await run(() => {
        if (taken || !open || this.closed || Date.now() >= this.end) throw Error("Invalid background slot");
        taken = true;
        if (p) p.taken++;
        return { ...target, end: this.end };
      });
      if (!taken || ![cost?.read, cost?.written].every(n => Number.isSafeInteger(n) && n >= 0)) {
        if (p) p.invalid++;
        throw Error("Missing background receipt");
      }
      if (p) {
        p.cost++;
        if (target.due) p.due++;
        else if (cost.kind === 1) p.cards++;
        else if (cost.kind === 2) p.pins++;
        else if (cost.kind === 3) p.other++;
        else p.idle++;
        p.read += cost.read;
        p.written += cost.written;
      }
      this.credit.read += read - cost.read;
      this.credit.written += written - cost.written;
    } catch (error) {
      if (p) p[taken ? "after" : "before"]++;
      throw error;
    } finally { open = false; }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.store.probe) this.store.probe.free = this.free;
    // Only undispatched slots and confirmed replies can be refunded. Keep
    // requests conservative, even for cancelled starts. flushBudget performs
    // the final adjustment together with the router's own measured costs.
    this.store.reserved.read += this.credit.read + this.free * read;
    this.store.reserved.written += this.credit.written + this.free * written;
  }
}

// Keep room for the intent, receipt, retry and lease release. Do not start
// another Telegram operation when a large job has consumed its allowance.
export function checkBackgroundHeadroom(store) {
  if (store.groupEnd && (store.read + 200 > read || store.written + 30 > written || Date.now() >= store.groupEnd))
    throw Error("Background slot exhausted");
}

// One local allocator for a due group. Start the block only when the first
// edit is ready. A failed or late reservation falls back to the single gate.
export function dueSlots(store, count) {
  if (!Number.isInteger(count) || count < 2 || count > 8) throw Error("Invalid due block");
  let reservation, used = 0;
  return async () => {
    const p = store.probe;
    if (p) p.dueSlot++;
    if (used >= count) {
      if (p) p.denied++;
      return null;
    }
    const index = used++, now = Date.now();
    reservation ??= store.first("INSERT INTO rate_gate(key,next_at) VALUES('telegram',?) "
      + "ON CONFLICT(key) DO UPDATE SET next_at=MAX(rate_gate.next_at,?)+? "
      + "WHERE rate_gate.next_at<=? RETURNING next_at", now + count * 84, now, count * 84, now + 84);
    let row;
    try { row = await reservation; }
    catch (error) {
      if (p) p.gateError++;
      throw error;
    }
    if (!row) {
      if (p) p.denied++;
      return null;
    }
    return { at: row.next_at - (count - index) * 84, end: row.next_at };
  };
}
