import { dateInTimezone } from "../dates.js";
import { cleanIdea } from "./ideas.js";
import { itemIdValid } from "./miniapp-actions.js";
import { privacyVersion } from "./privacy.js";

export function reviewRequest(input) {
  const op = input?.op;
  if (op === "list") return { op };
  if (op === "add") {
    const text = cleanIdea(input.text);
    return text ? { op, text } : null;
  }
  if (!itemIdValid(input?.id)) return null;
  const id = Number(input.id);
  if (op === "vote" && typeof input.on === "boolean") return { op, id, on: input.on };
  return op === "remove" ? { op, id } : null;
}

const allowed = "SELECT 1 FROM privacy_accounts WHERE user_id=? AND deleting=0 AND consent_version=?";
export const reviewsPage = "SELECT r.id,r.text,r.day,r.votes,r.user_id=? AS mine,"
  + "EXISTS(SELECT 1 FROM review_votes WHERE review_id=r.id AND user_id=?) AS voted "
  + "FROM reviews r INDEXED BY reviews_visible WHERE visible=1 AND id>0 ORDER BY id DESC LIMIT 50";

export async function reviewBoard(store, userId, owner, action, now, admit) {
  if (!action) return 400;
  const identity = [userId, privacyVersion];
  if (!await store.first(allowed, ...identity)) return 403;
  const day = dateInTimezone(now, "Europe/Minsk");
  if (action.op !== "list" && !await admit()) return 503;
  if (action.op === "add") {
    const saved = await store.run("INSERT INTO reviews(user_id,day,text) SELECT ?,?,? WHERE EXISTS(" + allowed
      + ") ON CONFLICT(user_id,day) DO NOTHING", userId, day, action.text, ...identity);
    if (!saved.meta.changes) return 409;
  } else if (action.op === "vote") {
    const row = await store.first("SELECT user_id=? AS mine FROM reviews WHERE id=? AND visible=1", userId, action.id);
    if (!row) return 404;
    if (row.mine) return 403;
    if (action.on) await store.run("INSERT OR IGNORE INTO review_votes(review_id,user_id) SELECT id,? FROM reviews "
      + "WHERE id=? AND visible=1 AND user_id<>? AND EXISTS(" + allowed + ")", userId, action.id, userId, ...identity);
    else await store.run("DELETE FROM review_votes WHERE review_id=? AND user_id=?", action.id, userId);
  } else if (action.op === "remove") {
    // Keep an empty daily marker so deletion cannot reset the posting limit.
    const [changed] = await store.batch([
      ["UPDATE reviews SET visible=0,text='' WHERE id=? AND visible=1 AND (user_id=? OR ?=1) AND EXISTS(" + allowed + ")",
        action.id, userId, Number(owner), ...identity],
      ["DELETE FROM review_votes WHERE review_id=? AND changes()>0", action.id],
    ]);
    if (!changed.meta.changes) return 404;
  }
  const [page, today] = await store.batch([
    [reviewsPage, userId, userId],
    ["SELECT 1 FROM reviews WHERE user_id=? AND day=?", userId, day],
  ]);
  return { ok: true, owner, posted: Boolean(today.results.length),
    reviews: page.results.map(row => ({ ...row, mine: Boolean(row.mine), voted: Boolean(row.voted) })) };
}

export const pruneReviews = now => ["DELETE FROM reviews WHERE id IN (SELECT id FROM reviews WHERE day<? ORDER BY day LIMIT 12)",
  dateInTimezone(new Date(now - 90 * 86400000), "Europe/Minsk")];
