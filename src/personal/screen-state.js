import { createHash } from 'node:crypto';

export const richScreen = html => html ? { html, skip_entity_detection: true } : null;

export const screenHash = (text, keyboard) => createHash('sha256')
  .update(JSON.stringify([text, keyboard ?? { inline_keyboard: [] }])).digest('hex');

// On an automatic pass, a pre-v2.9.2 view button still matches the same
// timetable. Send the new keyboard when another part of the render changes.
export function matchesCardScreen(hash, text, keyboard) {
  if (hash === screenHash(text, keyboard)) return true;
  let rows = keyboard?.inline_keyboard;
  // Never update a whole cohort only to change the menu marker.
  if (rows?.some(row => row.some(b => b.callback_data === "personal:menu:card"))) {
    rows = rows.map(row => row.map(b => b.callback_data === "personal:menu:card" ? { ...b, callback_data: "personal:menu" } : b));
    if (hash === screenHash(text, { ...keyboard, inline_keyboard: rows })) return true;
  }
  const index = rows?.findIndex(row => row[0]?.callback_data?.startsWith("personal:view:")) ?? -1;
  if (index < 0 || rows[index][0].style !== undefined) return false;
  const [{ icon_custom_emoji_id: icon, ...button }, ...rest] = rows[index];
  const legacy = rows.slice();
  legacy[index] = [{ ...button, style: "primary", ...(icon && { icon_custom_emoji_id: icon }) }, ...rest];
  if (hash === screenHash(text, { ...keyboard, inline_keyboard: legacy })) return true;
  if (rows === keyboard.inline_keyboard) return false;
  const marked = keyboard.inline_keyboard.slice();
  marked[index] = legacy[index];
  return hash === screenHash(text, { ...keyboard, inline_keyboard: marked });
}

export const screenStateStatement = (userId, messageId, receipt = true) => ["SELECT EXISTS(SELECT 1 FROM cards c,json_each(c.parts) p "
  + "WHERE c.user_id=? AND json_extract(p.value,'$.id')=?) AS timetable"
  + (receipt ? ",(SELECT value FROM settings WHERE key=?) AS receipt" : ""),
userId, messageId, ...(receipt ? [`screen-v1:${userId}:${messageId}`] : [])];

export async function readScreenState(store, user, messageId, receipt = true) {
  if (!messageId) return { timetable: false, hash: null };
  if (user.pin_message_id === messageId) return { timetable: true, hash: null };
  const row = await store.first(...screenStateStatement(user.user_id, messageId, receipt));
  return { timetable: Boolean(row.timetable), hash: row.receipt == null ? null : JSON.parse(row.receipt) };
}
