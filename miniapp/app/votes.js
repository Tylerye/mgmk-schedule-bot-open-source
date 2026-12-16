// The server accepts an absolute state. Coalesce taps before sending and keep
// one request per row in flight. Replies for other rows never replace this one.
export function voteQueue(save, paint, failed, reload, cooldown = { until: 0 }) {
  const pending = new Map(), committed = new Map();
  let revision = 0;
  function show(entry) {
    const { item, on, base, votes } = entry;
    item.voted = on;
    item.votes = Math.max(0, votes + Number(on) - Number(base));
  }
  async function flush(entry) {
    const { item, on } = entry;
    if (entry.sending) return;
    if (Date.now() < cooldown.until) {
      entry.on = entry.base;
      pending.delete(item.id);
      show(entry);
      paint();
      return;
    }
    if (entry.base === on) { pending.delete(item.id); return; }
    entry.sending = true;
    try {
      const row = await save(item.id, on);
      entry.votes = row?.votes ?? (entry.votes + Number(on) - Number(entry.base));
      entry.base = on;
      committed.set(item.id, ++revision);
    } catch (error) {
      // Discard even taps made in flight. A lost response may hide a commit.
      clearTimeout(entry.timer);
      pending.delete(item.id);
      entry.on = entry.base;
      show(entry);
      committed.set(item.id, ++revision);
      paint();
      if (Date.now() < cooldown.until) return;
      if ([429, 503].includes(error?.status)) cooldown.until = Date.now() + 60000;
      failed(error);
      if (Date.now() >= cooldown.until) await reload();
      return;
    }
    entry.sending = false;
    show(entry);
    if (entry.base === entry.on) { clearTimeout(entry.timer); pending.delete(item.id); }
    else if (!entry.timer) void flush(entry);
    paint();
  }
  return {
    revision: () => revision,
    merge(rows, before, previous) {
      for (const row of rows) {
        const entry = pending.get(row.id);
        if (entry) { entry.item = row; show(entry); }
        else if (committed.get(row.id) > before) {
          const old = previous?.find(item => item.id === row.id);
          if (old) { row.votes = old.votes; row.voted = old.voted; }
        }
      }
      return rows;
    },
    toggle(item) {
      if (Date.now() < cooldown.until) return;
      const entry = pending.get(item.id) ?? { item, base: item.voted, votes: item.votes, on: item.voted };
      pending.set(item.id, entry);
      entry.on = !entry.on;
      show(entry);
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => { entry.timer = null; void flush(entry); }, 280);
      paint();
    },
  };
}
