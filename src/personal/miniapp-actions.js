import { homeworkTextLimit } from "./update.js";
import { attachmentKeyValid, homeworkMediaLimits, validHomeworkMedia } from "./homework-media.js";

export const itemIdValid = id => (typeof id === "string" || typeof id === "number")
  && /^[1-9]\d{0,15}$/u.test(String(id)) && Number.isSafeInteger(Number(id));
const date = /^\d{4}-\d{2}-\d{2}$/u;
export function appAction(body, allowMedia = false) {
  const { action } = body;
  if (typeof action !== "string" || action.length > 100) return null;
  if (action === "hw:add" || action === "hw:set") {
    if (typeof body.text !== "string" || !body.text.trim() || body.text.length > homeworkTextLimit) return null;
    if (action === "hw:set") return itemIdValid(body.id) ? { action, id: Number(body.id), text: body.text.trim() } : null;
    if (typeof body.subject !== "string" || !body.subject.length || body.subject.length > 180
      || !(body.date === null || typeof body.date === "string" && date.test(body.date))) return null;
    return { action, subject: body.subject, date: body.date, text: body.text.trim() };
  }
  if (action.startsWith("hw:dropmedia:") && itemIdValid(action.slice("hw:dropmedia:".length))) {
    const { drop } = body;
    if (!Array.isArray(drop) || !drop.length || drop.length > 20 ||
        !drop.every(pair => Array.isArray(pair) && pair.length === 2 && Number.isInteger(pair[0])
          && pair[0] >= 0 && pair[0] < 20 && attachmentKeyValid(pair[1])) ||
        new Set(drop.map(pair => pair[0])).size !== drop.length) return null;
    return { action, drop };
  }
  if (action === "hw:media" && allowMedia && itemIdValid(body.id) && validHomeworkMedia({ media: body.media, caption: "" }))
    return { action, id: Number(body.id), media: body.media };
  return /^(?:remind:(?:on|off)|toggle:(?:sound|changes|auto_pin|pin|paused)|lang:(?:ru|en)|group:\d{1,3}[\p{L}]{1,6}|hw:after:(?:keep|done|delete|settings)|hw:(?:done|reopen|remove|removemedia|clearmedia):[1-9]\d{0,15}|hw:dropmedia:[1-9]\d{0,15}:(?:0|[1-9]\d?):[a-f0-9]{24}|hw:(?:move|date):[1-9]\d{0,15}:\d{4}-\d{2}-\d{2})$/u.test(action) ? { action } : null;
}

export async function appUpdateId(userId, requestId) {
  if (typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{8,100}$/u.test(requestId)) return null;
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(userId + ":" + requestId));
  const view = new DataView(bytes);
  return -(2 ** 48 + view.getUint16(0) * 2 ** 32 + view.getUint32(2));
}

export function canAttach(state, item, type) {
  return ["p", "d"].includes(type) && item && (item.media ?? []).filter(file => file.t === type).length < homeworkMediaLimits[type]
    && state.items.reduce((sum, entry) => sum + (entry.media?.length ?? 0), state.draft?.media?.length ?? 0) < homeworkMediaLimits.total;
}
