import test from "node:test";
import assert from "node:assert/strict";
import { sendWithThemeFallback, themeIcon } from "../src/chat-theme.js";

const rejected = description => Object.assign(new Error(description), { apiRejected: true, errorCode: 400, description });

test("a no-op edit keeps custom emoji instead of retrying without them", async () => {
  // «Ближайший день» on the card already showing that day: Telegram names
  // "reply markup" in the not-modified error, which is not a format rejection.
  const text = themeIcon("schedule", true) + " <b>Расписание · Пример А. Б.</b>";
  const keyboard = { inline_keyboard: [[{ text: "Сегодня", callback_data: "teacher:today", icon_custom_emoji_id: "1" }]] };
  const calls = [];
  const send = async (body, markup) => {
    calls.push([body, markup]);
    throw rejected("Bad Request: message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message");
  };
  for (const customEmojiOnly of [false, true]) {
    calls.length = 0;
    await assert.rejects(sendWithThemeFallback(send, text, keyboard, { customEmojiOnly }), /not modified/u);
    assert.deepEqual(calls, [[text, keyboard]]);
  }
});

test("a real emoji rejection still falls back to plain text", async () => {
  const text = themeIcon("schedule", true) + " <b>Расписание</b>";
  const calls = [];
  const send = async body => {
    calls.push(body);
    if (body.includes("<tg-emoji")) throw rejected("Bad Request: ENTITY_TEXT_INVALID custom emoji");
    return { ok: true };
  };
  assert.deepEqual(await sendWithThemeFallback(send, text, undefined), { ok: true });
  assert.equal(calls.length, 2);
  assert.doesNotMatch(calls[1], /tg-emoji/u);
  assert.match(calls[1], /^📚/u);
});
