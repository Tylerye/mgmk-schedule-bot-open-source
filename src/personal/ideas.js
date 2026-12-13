import { miniAppAllowed, miniAppMode } from "./miniapp-access.js";
import { itemIdValid } from "./miniapp-actions.js";

// The idea wall: anyone with the Mini App can post a short suggestion and give
// one vote to each idea. Other people see only the text and the votes, never
// the author. The owner marks ideas as planned, done or hidden, answers an
// idea once (the answer can be changed or taken back) and can delete it.
export const ideaTextLimit = 300;
export const ideaReplyLimit = 500;
export const ideaMinLength = 5;
export const ideaDailyLimit = 3;
const DAY = 86_400_000;
const statuses = ["open", "planned", "done", "hidden"];
const activePage = 60, donePage = 20;

// PERSONAL_IDEAS: "off" (default), "owner" (only ADMIN_USER_ID) or "all".
export const ideasAllowed = (value, id, ownerId) => miniAppAllowed(miniAppMode(value), id, ownerId);

// One line of plain text: control characters and runs of spaces become one
// space. The client renders it with textContent, so markup stays text.
export function cleanIdea(text, min = ideaMinLength, limit = ideaTextLimit) {
  if (typeof text !== "string" || text.length > limit * 4) return null;
  const clean = text.toWellFormed().normalize("NFC").replace(/[\u200B\uFEFF\p{Bidi_Control}]/gu, "")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
  const length = Array.from(clean).length;
  return length >= min && length <= limit ? clean : null;
}

export function ideaRequest(input) {
  const op = input?.op;
  if (op === "list") return { op };
  if (op === "add") {
    const text = cleanIdea(input.text);
    return text ? { op, text } : null;
  }
  if (!itemIdValid(input?.id)) return null;
  const id = Number(input.id);
  if (op === "vote") return typeof input.on === "boolean" ? { op, id, on: input.on } : null;
  if (op === "remove" || op === "delete") return { op, id };
  // An empty answer takes the answer back.
  if (op === "reply") {
    if (input.text === "" || input.text === null) return { op, id, text: null };
    const text = cleanIdea(input.text, 1, ideaReplyLimit);
    return text ? { op, id, text } : null;
  }
  if (op === "status") return statuses.includes(input.status) ? { op, id, status: input.status } : null;
  return null;
}

const listSql = "SELECT i.id,i.text,i.status,i.votes,i.reply,i.user_id=? AS mine,"
  + "EXISTS(SELECT 1 FROM idea_votes v WHERE v.idea_id=i.id AND v.user_id=?) AS voted FROM ideas i WHERE ";
export const ideaListStatements = userId => [
  [listSql + "i.status IN ('open','planned') ORDER BY i.votes DESC,i.id DESC LIMIT " + activePage, userId, userId],
  [listSql + "i.status='done' ORDER BY i.id DESC LIMIT " + donePage, userId, userId],
];

export async function ideasView(store, userId, owner, action) {
  const [active, done] = await Promise.all(ideaListStatements(userId).map(statement => store.all(...statement)));
  // Surface a just-posted or moved idea even beyond the ranked page.
  // Normal list reads keep their original bounds and order.
  const adding = action?.op === "add";
  if (adding || (action?.op === "status" && action.status !== "hidden")) {
    const page = action.status === "done" ? done : active;
    const index = page.findIndex(row => adding ? row.mine && row.text === action.text : row.id === action.id);
    if (index > 0) page.unshift(...page.splice(index, 1));
    if (index < 0 && page.length === (page === done ? donePage : activePage)) {
      const row = adding
        ? await store.first(listSql + "i.user_id=? AND i.text=? AND i.status='open'", userId, userId, userId, action.text)
        : await store.first(listSql + "i.id=? AND i.status=?", userId, userId, action.id, action.status);
      if (row) page.unshift(row);
    }
  }
  const view = row => ({ id: row.id, text: row.text, status: row.status, votes: Math.max(0, row.votes),
    mine: Boolean(row.mine), voted: Boolean(row.voted), ...(row.reply && { reply: row.reply }) });
  return { ok: true, owner, limit: ideaTextLimit, min: ideaMinLength, ...(owner && { replyLimit: ideaReplyLimit }), ideas: [...active, ...done].map(view) };
}

// Writes return "ok" or the HTTP status the Mini App understands:
// 404 the idea is gone, 409 nothing to change, 429 the daily limit.
export async function changeIdea(store, userId, request, now, owner, queued) {
  if (request.op === "add") {
    const added = await store.run("INSERT INTO ideas(user_id,text,status,votes,created_at) SELECT ?,?,'open',0,? "
      + "WHERE EXISTS(SELECT 1 FROM users WHERE user_id=? AND blocked=0) "
      + "AND (SELECT COUNT(*) FROM ideas WHERE user_id=? AND created_at>?)<? "
      + "AND NOT EXISTS(SELECT 1 FROM ideas WHERE user_id=? AND text=?)",
    userId, request.text, now, userId, userId, now - DAY, ideaDailyLimit, userId, request.text);
    if (added.meta?.changes) return "ok";
    // A repeated send of the same text (a lost reply) is not an error.
    if (await store.first("SELECT 1 FROM ideas WHERE user_id=? AND text=? AND status<>'hidden'", userId, request.text)) return "ok";
    return await store.first("SELECT 1 FROM users WHERE user_id=? AND blocked=0", userId) ? 429 : 403;
  }
  if (request.op === "vote") {
    // The counter changes only together with the vote row, in one transaction.
    const [vote] = await store.batch(request.on ? [
      ["INSERT OR IGNORE INTO idea_votes(idea_id,user_id) SELECT id,? FROM ideas WHERE id=? AND status IN ('open','planned') "
        + "AND EXISTS(SELECT 1 FROM users WHERE user_id=? AND blocked=0)", userId, request.id, userId],
      ["UPDATE ideas SET votes=votes+1 WHERE id=? AND changes()>0", request.id],
    ] : [
      ["DELETE FROM idea_votes WHERE idea_id=? AND user_id=? "
        + "AND EXISTS(SELECT 1 FROM ideas WHERE id=? AND status IN ('open','planned'))", request.id, userId, request.id],
      ["UPDATE ideas SET votes=max(0,votes-1) WHERE id=? AND changes()>0", request.id],
    ]);
    if (vote.meta?.changes) return "ok";
    const idea = await store.first("SELECT status FROM ideas WHERE id=?", request.id);
    return !idea || idea.status === "hidden" ? 404 : idea.status === "done" ? 409 : "ok";
  }
  if (request.op === "remove") {
    const removed = await store.run("UPDATE ideas SET status='hidden' WHERE id=? AND status<>'hidden'"
      + (owner ? "" : " AND user_id=? AND EXISTS(SELECT 1 FROM users WHERE user_id=? AND blocked=0)"),
    request.id, ...(owner ? [] : [userId, userId]));
    return removed.meta?.changes ? "ok" : 404;
  }
  if (request.op === "status" || request.op === "reply") {
    if (!owner) return 403;
    const reply = request.op === "reply";
    const update = reply
      ? ["UPDATE ideas SET reply=? WHERE id=? AND reply IS NOT ?", request.text, request.id, request.text]
      : ["UPDATE ideas SET status=? WHERE id=? AND status<>?", request.status, request.id, request.status];
    // The edit and its outbox entry commit together. Only the current revision
    // may finish the job. A fresh event key survives job retention and retries.
    const notify = reply ? Boolean(request.text) : ["planned", "done"].includes(request.status);
    const [changed, notice] = await store.batch([update, notify ? [
      "INSERT INTO jobs(id,user_id,epoch,kind,date,priority,due,payload,revision) "
      + "SELECT u.user_id||':idea:'||i.id,u.user_id,u.epoch,'idea',i.id,4,?,json_object('event',?,'op',?),1 "
      + "FROM ideas i JOIN users u ON u.user_id=i.user_id WHERE changes()=1 AND i.id=? AND i.status<>'hidden' "
      + "AND u.user_id<>? AND u.blocked=0 AND u.paused=0 "
      + "ON CONFLICT(id) DO UPDATE SET epoch=excluded.epoch,due=excluded.due,payload=excluded.payload,"
      + "revision=jobs.revision+1,status='pending',completed_at=NULL RETURNING id,user_id",
      now, crypto.randomUUID(), request.op, request.id, userId,
    ] : [
      "UPDATE jobs SET status='cancelled',completed_at=? WHERE changes()=1 AND status='pending' "
      + "AND id=(SELECT user_id||':idea:'||id FROM ideas WHERE id=?)"
      + (reply ? " AND json_extract(payload,'$.op')='reply'" : ""), now, request.id,
    ]]);
    if (notice.results?.[0]) queued?.(notice.results[0]);
    if (changed.meta?.changes) return "ok";
    return reply && !await store.first("SELECT 1 FROM ideas WHERE id=?", request.id) ? 404 : 409;
  }
  // Only the owner deletes for good: the idea and the votes given to it.
  if (request.op === "delete") {
    if (!owner) return 403;
    const [, idea] = await store.batch([
      ["DELETE FROM idea_votes WHERE idea_id=?", request.id],
      ["DELETE FROM ideas WHERE id=?", request.id],
    ]);
    return idea.meta?.changes ? "ok" : 404;
  }
  return 400;
}

// Account deletion: the person's votes leave the counters, their own ideas
// leave the wall together with the votes other people gave them.
export const ideaAccountStatements = id => [
  ["UPDATE ideas SET votes=max(0,votes-1) WHERE id IN (SELECT idea_id FROM idea_votes WHERE user_id=?)", id],
  ["DELETE FROM idea_votes WHERE user_id=?", id],
  ["DELETE FROM idea_votes WHERE idea_id IN (SELECT id FROM ideas WHERE user_id=?)", id],
  ["DELETE FROM ideas WHERE user_id=?", id],
];
