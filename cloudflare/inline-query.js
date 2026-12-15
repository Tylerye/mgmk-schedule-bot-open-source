import { INLINE_QUERY_LIMIT } from "../src/personal/inline.js";

// Telegram sends an inline_query on every edit of the input. This path never
// touches Main D1: no admission rows, no inbox, no duplicate check. Abuse is
// limited by the Workers rate limiter only. The answer goes back in the
// webhook response itself, so there is no separate Bot API call.
//
// No premium icons: an inline message is sent by the user, not by the bot.
// Bot API allows custom emoji only for bots with a purchased Fragment username
// or in messages the bot sends directly while its owner has Premium.

const DEFAULT_BOT = "MGMK_app";
const PERSONAL_TIMEOUT_MS = 2500;

// Android keeps the previous button when an answer has none, so even a
// failed or limited answer says what happened.
const RETRY = { ru: "Не получилось ответить — набери еще раз", en: "Could not answer, type again" };
const empty = (id, language = "ru") => ({ method: "answerInlineQuery", inline_query_id: id, results: [], cache_time: 5,
  is_personal: true, button: { text: RETRY[language], start_parameter: "inline" } });

export const inlineEnabled = env => env.INLINE_ENABLED === "true" && env.PERSONAL_ENABLED === "true"
  && Boolean(env.PERSONAL && env.PERSONAL_SHARED_SECRET);

export async function inlineReply(env, query) {
  if (!inlineEnabled(env)) return { ok: true, ignored: true };
  const from = query?.from;
  if (typeof query?.id !== "string" || !query.id || query.id.length > 64 || !Number.isSafeInteger(from?.id) || from.id <= 0
    || from.is_bot || typeof query.query !== "string" || query.query.length > INLINE_QUERY_LIMIT) return { ok: true, ignored: true };
  const language = from.language_code?.startsWith("en") ? "en" : "ru";
  // Typing sends a query per letter: INLINE_USER is a separate, softer limit.
  const limiter = env.INLINE_USER ?? env.INTERACTIVE_BURST;
  if (limiter && !(await limiter.limit({ key: "inline:" + from.id })).success) return empty(query.id, language);
  const bot = /^[A-Za-z][A-Za-z0-9_]{3,31}$/u.test(env.INLINE_BOT_USERNAME ?? "") ? env.INLINE_BOT_USERNAME : DEFAULT_BOT;
  try {
    const response = await env.PERSONAL.fetch("https://personal.internal/inline", {
      method: "POST", signal: AbortSignal.timeout(PERSONAL_TIMEOUT_MS),
      headers: { authorization: "Bearer " + env.PERSONAL_SHARED_SECRET, "content-type": "application/json" },
      // Only the numeric ID, the typed text and the interface language leave Main.
      body: JSON.stringify({ userId: from.id, query: query.query, bot, language }),
    });
    if (!response.ok) return empty(query.id, language);
    const answer = await response.json();
    if (!Array.isArray(answer?.results)) return empty(query.id, language);
    // One bot picture for every result, served by this Worker's own assets.
    const origin = /^https:\/\/[^/?#]+$/u.test(env.WORKER_PUBLIC_ORIGIN ?? "") ? env.WORKER_PUBLIC_ORIGIN : null;
    const thumbnail = origin && { thumbnail_url: origin + "/app/inline-thumb.jpg", thumbnail_width: 256, thumbnail_height: 256 };
    return { method: "answerInlineQuery", inline_query_id: query.id,
      results: thumbnail ? answer.results.map(result => ({ ...result, ...thumbnail })) : answer.results,
      cache_time: answer.cache_time, is_personal: answer.is_personal === true,
      ...(answer.button && { button: answer.button }) };
  } catch {
    return empty(query.id, language);
  }
}
