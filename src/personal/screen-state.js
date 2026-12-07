import { createHash } from 'node:crypto';

export const richScreen = html => html ? { html, skip_entity_detection: true } : null;

export const screenHash = (text, keyboard) => createHash('sha256')
  .update(JSON.stringify([text, keyboard ?? { inline_keyboard: [] }])).digest('hex');

// On an automatic pass, a pre-v2.9.2 view button still matches the same
// timetable. Send the new keyboard when another part of the render changes.
export function matchesCardScreen(hash, text, keyboard) {
  if (hash === screenHash(text, keyboard)) return true;
  const rows = keyboard?.inline_keyboard;
  const index = rows?.findIndex(row => row[0]?.callback_data?.startsWith("personal:view:")) ?? -1;
  if (index < 0 || rows[index][0].style !== undefined) return false;
  const [{ icon_custom_emoji_id: icon, ...button }, ...rest] = rows[index];
  const legacy = rows.slice();
  legacy[index] = [{ ...button, style: "primary", ...(icon && { icon_custom_emoji_id: icon }) }, ...rest];
  return hash === screenHash(text, { ...keyboard, inline_keyboard: legacy });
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
