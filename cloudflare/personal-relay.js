import { bearerMatches } from "../src/secret-compare.js";
import { collectPersonalUpdate } from "../src/personal/update.js";
import { previewAllowed } from "../src/personal/miniapp-access.js";
import { deletionReply } from "./account-privacy.js";

export function pilotAllowed(id) {
  return Number.isSafeInteger(id) && id > 0;
}
export async function relayPersonalUpdate(env, update, teacherAccounts = [], { teacher, deferPrivacy = false } = {}) {
  if (env.PERSONAL_ENABLED !== "true" || !env.PERSONAL || !env.PERSONAL_SHARED_SECRET) return null;
  const collected = collectPersonalUpdate(update, Number(env.BOT_TOKEN?.split(":", 1)[0]));
  if (!collected || !pilotAllowed(collected.userId)) return null;
  if (/^diagnostics(?::\d+)?$/u.test(collected.action) && String(collected.userId) !== String(env.ADMIN_USER_ID)) return null;
  const from = update.callback_query?.from ?? update.message?.from;
  // The owner's existing teacher-preview /start is routed before this relay.
  // Explicit /student and personal: buttons provide an independent owner entry.
  if (String(collected.userId) !== String(env.ADMIN_USER_ID)) {
    const reserved = teacherAccounts.some(t => String(t.userId ?? "") === String(from.id));
    if (reserved || (env.TEACHERS_ENABLED === "true"
      && (teacher ?? Boolean(await env.DB.prepare("SELECT 1 FROM teacher_users WHERE user_id=?").bind(from.id).first())))) return null;
  }
  const preview = previewAllowed(env.MINIAPP_PREVIEW, collected.userId, from.username, env.ADMIN_USER_ID);
  const response = await env.PERSONAL.fetch("https://personal.internal/inbox", {
    method: "POST", headers: { authorization: `Bearer ${env.PERSONAL_SHARED_SECRET}`, "content-type": "application/json" }, body: JSON.stringify({ ...collected,
      requirePrivacy: true, ...(deferPrivacy && { deferPrivacy: true }),
      ...(preview && { preview: true, previewUsername: from.username }),
      ...(collected.callbackId ? { acknowledged: true } : {}) }),
  });
  if (!response.ok) return new Response(JSON.stringify({ ok: false, error: "personal inbox unavailable" }), { status: 503, headers: { "content-type": "application/json" } });
  if (deferPrivacy) {
    const result = await response.json();
    if (result.privacy === "deleting") return deletionReply(update.callback_query, from);
    if (result.privacy === "entry") return Response.json({
      method: "answerCallbackQuery", callback_query_id: collected.callbackId,
      text: from.language_code?.startsWith("en") ? "Send /start first" : "Сначала отправь /start",
    });
  }
  // Telegram executes this lightweight method from the webhook response. Only
  // the spinner acknowledgement uses it: messages keep durable intents/receipts.
  return new Response(JSON.stringify(collected.callbackId
    ? { method: 'answerCallbackQuery', callback_query_id: collected.callbackId }
    : { ok: true, queued: true }), { headers: { "content-type": "application/json" } });
}

export async function relayPersonalSource(request, env, pathname) {
  if (pathname === "/internal/personal/recover") {
    if (request.method !== "POST" || env.PERSONAL_ENABLED !== "true" || !env.PERSONAL_SHARED_SECRET
      || !bearerMatches(request, env.PERSONAL_SHARED_SECRET)) return new Response(null, { status: 403 });
    const response = await fetch(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/actions/workflows/sync-personal.yml/dispatches`, {
      method: "POST", redirect:"manual", headers: { authorization: `Bearer ${env.GITHUB_ACTIONS_TOKEN}`, accept: "application/vnd.github+json", "content-type": "application/json", "user-agent": "mgmk-personal-recovery" },
      body: JSON.stringify({ ref: env.GITHUB_REF || "main" }), signal: AbortSignal.timeout(10000),
    });
    return new Response(JSON.stringify({ ok: response.status === 204 }), { status: response.status === 204 ? 200 : 503 });
  }
  if (request.method !== "POST" || !bearerMatches(request, env.PARSER_SHARED_SECRET)) return new Response(null, { status: 403 });
  if (!/^\/internal\/personal\/(catalog|begin|stage|finish|source-error|source-status|week-source-status|week-source|health|alert)$/u.test(pathname)) return new Response(null, { status: 404 });
  if (env.PERSONAL_ENABLED !== "true" || !env.PERSONAL || !env.PERSONAL_SHARED_SECRET) return new Response(JSON.stringify({ enabled: false }), { status: 503 });
  return env.PERSONAL.fetch(`https://personal.internal/${pathname.split("/").at(-1)}`, {
    method: "POST", headers: { authorization: `Bearer ${env.PERSONAL_SHARED_SECRET}`, "content-type": "application/json" }, body: request.body,
  });
}
