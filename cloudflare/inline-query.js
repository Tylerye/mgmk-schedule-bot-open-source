import { INLINE_QUERY_LIMIT } from "../src/personal/inline.js";
import { createLogger } from "../src/logger.js";
import { TelegramClient } from "../src/telegram.js";

// Telegram sends an inline_query on every edit of the input. This path never
// touches Main D1: no admission rows, no inbox, no duplicate check. Abuse is
// limited by the Workers rate limiter only. The answer goes back in the
// webhook response itself. Premium icons are the one exception: a webhook
// response cannot report a rejection, so a branded answer is sent through the
// Bot API first and the plain answer stays the webhook fallback.

const DEFAULT_BOT = "MGMK_app";
const PERSONAL_TIMEOUT_MS = 2500;

const empty = id => ({ method: "answerInlineQuery", inline_query_id: id, results: [], cache_time: 5, is_personal: true });

// The same answer without premium icons: text falls back to the emoji inside
// <tg-emoji>, buttons drop icon_custom_emoji_id.
export function plain(reply) {
  return { ...reply, results: reply.results.map(result => ({ ...result,
    input_message_content: { ...result.input_message_content,
      message_text: result.input_message_content.message_text.replace(/<tg-emoji emoji-id="\d+">([^<]*)<\/tg-emoji>/gu, "$1") },
    ...(result.reply_markup && { reply_markup: { inline_keyboard: result.reply_markup.inline_keyboard.map(row =>
      row.map(({ icon_custom_emoji_id: _icon, ...button }) => button)) } }) })) };
}

export const inlineEnabled = env => env.INLINE_ENABLED === "true" && env.PERSONAL_ENABLED === "true"
  && Boolean(env.PERSONAL && env.PERSONAL_SHARED_SECRET);

export async function inlineReply(env, query) {
  if (!inlineEnabled(env)) return { ok: true, ignored: true };
  const from = query?.from;
  if (typeof query?.id !== "string" || !query.id || query.id.length > 64 || !Number.isSafeInteger(from?.id) || from.id <= 0
    || from.is_bot || typeof query.query !== "string" || query.query.length > INLINE_QUERY_LIMIT) return { ok: true, ignored: true };
  const limiter = env.INLINE_USER ?? env.INTERACTIVE_BURST;
  if (limiter && !(await limiter.limit({ key: "inline:" + from.id })).success) return empty(query.id);
  const bot = /^[A-Za-z][A-Za-z0-9_]{3,31}$/u.test(env.INLINE_BOT_USERNAME ?? "") ? env.INLINE_BOT_USERNAME : DEFAULT_BOT;
  try {
    const response = await env.PERSONAL.fetch("https://personal.internal/inline", {
      method: "POST", signal: AbortSignal.timeout(PERSONAL_TIMEOUT_MS),
      headers: { authorization: "Bearer " + env.PERSONAL_SHARED_SECRET, "content-type": "application/json" },
      // Only the numeric ID, the typed text and the interface language leave Main.
      body: JSON.stringify({ userId: from.id, query: query.query, bot, branded: env.INLINE_BRANDED === "true",
        language: from.language_code?.startsWith("en") ? "en" : "ru" }),
    });
    if (!response.ok) return empty(query.id);
    const answer = await response.json();
    if (!Array.isArray(answer?.results)) return empty(query.id);
    // One bot picture for every result, served by this Worker's own assets.
    const origin = /^https:\/\/[^/?#]+$/u.test(env.WORKER_PUBLIC_ORIGIN ?? "") ? env.WORKER_PUBLIC_ORIGIN : null;
    const thumbnail = origin && { thumbnail_url: origin + "/app/inline-thumb.jpg", thumbnail_width: 256, thumbnail_height: 256 };
    const reply = { method: "answerInlineQuery", inline_query_id: query.id,
      results: thumbnail ? answer.results.map(result => ({ ...result, ...thumbnail })) : answer.results,
      cache_time: answer.cache_time, is_personal: answer.is_personal === true,
      ...(answer.button && { button: answer.button }) };
    if (env.INLINE_BRANDED !== "true" || !reply.results.length) return reply;
    const { method, ...fields } = reply;
    try {
      await new TelegramClient({ token: env.BOT_TOKEN, logger: createLogger("error"), timeoutMs: 2500 }).call(method, fields);
      return { ok: true };
    } catch {
      return plain(reply);
    }
  } catch {
    return empty(query.id);
  }
}
