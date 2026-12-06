// SQLite rowids on app-generated tables are ordered by insertion. On webhook
// inboxes they can be sparse or signed, so age is always checked separately.
export const rowidStart = Number.MIN_SAFE_INTEGER;

export function rowidCandidates({ table, where, args }, cursor = rowidStart, scanLimit = 128) {
  return [`SELECT rowid AS position,(${where}) AS eligible FROM ${table} NOT INDEXED WHERE rowid>? ORDER BY rowid LIMIT ?`,
    ...args, cursor, scanLimit];
}

export function rowidDeletion({ table, where, args }, selected) {
  return [`DELETE FROM ${table} WHERE rowid IN (${selected.map(() => "?").join(",")}) AND (${where})`,
    ...selected, ...args];
}

export async function walkRows({ all, run }, target, { cursor = rowidStart, scanLimit = 128, deleteLimit = 16 } = {}) {
  const rows = await all(...rowidCandidates(target, cursor, scanLimit));
  const matches = rows.filter(row => row.eligible);
  const selected = matches.slice(0, deleteLimit).map(row => row.position);
  if (selected.length) await run(...rowidDeletion(target, selected));
  // If the delete cap cut into the page, pick up at the last processed hit.
  const cut = matches.length > deleteLimit;
  const next = cut ? selected.at(-1) : rows.at(-1)?.position ?? rowidStart;
  return { next, selected: selected.length, exhausted: !cut && rows.length < scanLimit };
}
