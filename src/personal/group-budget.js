// Request-local capabilities, never sent over HTTP or persisted in a queue.
// Each parent owns a fresh debit. Losing the parent loses only the refund.
const read = 2000, written = 100;
export class GroupBudget {
  constructor(store, startedAt) {
    this.store = store;
    this.day = new Date(startedAt).toISOString().slice(0, 10);
    this.end = Date.parse(this.day) + 86400000;
    this.credit = { read: 0, written: 0 };
    this.free = 0;
  }
  async reserve(count, now) {
    if (this.closed || this.free || count < 2 || count > 6 || !Number.isInteger(count)
      || now < this.end - 86400000 || now + 30000 >= this.end) return false;
    // Reconcile completed calls on the next debit. Never wait for a slower
    // sibling. Completions arriving during this query belong to the next one.
    const credit = { ...this.credit };
    const r = count * read - credit.read, w = count * written - credit.written;
    const row = await this.store.first("UPDATE budgets SET requests=requests+?,rows_read=rows_read+?,rows_written=rows_written+?"
      + " WHERE day=? AND requests+?<? AND rows_read+?<? AND rows_written+?<? RETURNING day",
      count, r, w, this.day, ...[count, r, w].flatMap((n, i) => [n, this.store.budgetLimits("background")[i]]));
    if (!row) return false;
    this.credit.read -= credit.read;
    this.credit.written -= credit.written;
    this.free = count;
    return true;
  }
  async dispatch(run, target) {
    if (this.closed || !this.free) throw Error("No background slot");
    this.free--;
    let open = true, taken = false;
    try {
      // Only this loopback invocation receives the callback. Consume before
      // any await, including when two calls arrive in the same event turn.
      const cost = await run(() => {
        if (taken || !open || this.closed || Date.now() >= this.end) throw Error("Invalid background slot");
        taken = true;
        return { ...target, end: this.end };
      });
      if (!taken || ![cost?.read, cost?.written].every(n => Number.isSafeInteger(n) && n >= 0))
        throw Error("Missing background receipt");
      this.credit.read += read - cost.read;
      this.credit.written += written - cost.written;
    } finally { open = false; }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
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
