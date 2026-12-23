import { dateInTimezone } from "../dates.js";
import { cleanIdea } from "./ideas.js";
import { attachmentKeyValid, mediaKey } from "./homework-media.js";
import { itemIdValid } from "./miniapp-actions.js";
import { privacyVersion } from "./privacy.js";

const reviewPhotoTtlMs = 60 * 60 * 1000;
const utf8 = new TextEncoder();

// Pending uploads live under one setting per account until the review is
// posted. Only the server-picked Telegram file references are stored there.
export const reviewPhotoSettingKey = id => "review-photo:" + id;
export const reviewPhotoTokenValid = value => typeof value === "string" && /^[a-zA-Z0-9_-]{8,100}$/u.test(value);
export const validReviewPhoto = photo => Boolean(photo && typeof photo === "object" && !Array.isArray(photo)
  && photo.t === "p" && mediaKey(photo.id) && mediaKey(photo.u)
  && (photo.s === undefined || (mediaKey(photo.s) && photo.s !== photo.id))
  && Object.keys(photo).every(key => key === "t" || key === "id" || key === "u" || key === "s"));

const cleanReviewPhoto = ({ t, id, u, s }) => ({ t, id, u, ...(s ? { s } : {}) });

export async function reviewAttachmentKey(photo) {
  const unique = mediaKey(photo.u), id = mediaKey(photo.id);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256",
    utf8.encode("mgmk-review-photo:" + (unique ? photo.u : id))));
  return Array.from(hash.subarray(0, 12), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function beginReviewPhoto(store, userId, requestId, now) {
  if (!reviewPhotoTokenValid(requestId)) return { status: 400 };
  const pending = await store.setting(reviewPhotoSettingKey(userId));
  if (pending?.requestId === requestId && validReviewPhoto(pending.photo)
    && Number.isFinite(pending.at) && now - pending.at <= reviewPhotoTtlMs) return { ok: true, existing: true };
  return { ok: true };
}

export async function saveReviewPhoto(store, userId, requestId, photo, now) {
  if (!reviewPhotoTokenValid(requestId) || !validReviewPhoto(photo)) return { status: 400 };
  await store.setSetting(reviewPhotoSettingKey(userId),
    { requestId, at: now, photo: cleanReviewPhoto(photo) });
  return { ok: true };
}

export async function readReviewPhoto(store, id, key, full = false) {
  if (!itemIdValid(id) || !attachmentKeyValid(key)) return null;
  const row = await store.first("SELECT photo FROM reviews WHERE id=? AND visible=1", Number(id));
  if (!row?.photo) return null;
  let photo;
  try { photo = JSON.parse(row.photo); } catch { return null; }
  if (!validReviewPhoto(photo) || await reviewAttachmentKey(photo) !== key) return null;
  return { id: full ? photo.id : photo.s ?? photo.id, type: "p" };
}

export function reviewRequest(input) {
  const op = input?.op;
  if (op === "list") return { op };
  if (op === "add") {
    const text = cleanIdea(input.text);
    if (!text) return null;
    if (input.photo === undefined || input.photo === null) return { op, text };
    return reviewPhotoTokenValid(input.photo) ? { op, text, photo: input.photo } : null;
  }
  if (!itemIdValid(input?.id)) return null;
  const id = Number(input.id);
  if (op === "vote" && typeof input.on === "boolean") return { op, id, on: input.on };
  return op === "remove" ? { op, id } : null;
}

const allowed = "SELECT 1 FROM privacy_accounts WHERE user_id=? AND deleting=0 AND consent_version=?";
export const reviewAccountAllowed = (store, userId) => store.first(allowed, userId, privacyVersion).then(Boolean);
export const reviewsPage = "SELECT r.id,r.text,r.day,r.votes,r.photo,r.user_id=? AS mine,"
  + "EXISTS(SELECT 1 FROM review_votes WHERE review_id=r.id AND user_id=?) AS voted "
  + "FROM reviews r INDEXED BY reviews_visible WHERE visible=1 AND id>0 ORDER BY id DESC LIMIT 50";

export async function reviewBoard(store, userId, owner, action, now, admit) {
  if (!action) return 400;
  const identity = [userId, privacyVersion];
  if (!await store.first(allowed, ...identity)) return 403;
  const day = dateInTimezone(now, "Europe/Minsk");
  if (action.op !== "list" && !await admit()) return 503;
  if (action.op === "add") {
    let photo = null, pendingKey = null;
    if (action.photo) {
      pendingKey = reviewPhotoSettingKey(userId);
      const pending = await store.setting(pendingKey);
      if (pending?.requestId !== action.photo || !validReviewPhoto(pending.photo)
        || !Number.isFinite(pending.at) || now.getTime() - pending.at > reviewPhotoTtlMs) return 422;
      photo = JSON.stringify(cleanReviewPhoto(pending.photo));
    }
    const [saved] = await store.batch([
      ["INSERT INTO reviews(user_id,day,text,photo) SELECT ?,?,?,? WHERE EXISTS(" + allowed
        + ") ON CONFLICT(user_id,day) DO NOTHING", userId, day, action.text, photo, ...identity],
      ...(pendingKey ? [["DELETE FROM settings WHERE key=? AND changes()>0", pendingKey]] : []),
    ]);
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
      ["UPDATE reviews SET visible=0,text='',photo=NULL WHERE id=? AND visible=1 AND (user_id=? OR ?=1) AND EXISTS(" + allowed + ")",
        action.id, userId, Number(owner), ...identity],
      ["DELETE FROM review_votes WHERE review_id=? AND changes()>0", action.id],
    ]);
    if (!changed.meta.changes) return 404;
  }
  const [page, today] = await store.batch([
    [reviewsPage, userId, userId],
    ["SELECT 1 FROM reviews WHERE user_id=? AND day=?", userId, day],
  ]);
  const reviews = await Promise.all(page.results.map(async row => {
    const { photo, ...rest } = row;
    let attachment = null;
    if (photo) try {
      const stored = JSON.parse(photo);
      if (validReviewPhoto(stored)) attachment = { key: await reviewAttachmentKey(stored) };
    } catch { /* Treat malformed stored metadata as no photo. */ }
    return { ...rest, mine: Boolean(row.mine), voted: Boolean(row.voted), ...(attachment && { photo: attachment }) };
  }));
  return { ok: true, owner, posted: Boolean(today.results.length), reviews };
}

export const pruneReviews = now => ["DELETE FROM reviews WHERE id IN (SELECT id FROM reviews WHERE day<? ORDER BY day LIMIT 12)",
  dateInTimezone(new Date(now - 90 * 86400000), "Europe/Minsk")];
export const pruneReviewPhotos = now => ["DELETE FROM settings WHERE key>=? AND key<? "
  + "AND json_valid(value) AND json_extract(value,'$.at')<?", "review-photo:", "review-photo;", now - reviewPhotoTtlMs];
