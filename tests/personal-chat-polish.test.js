import test from "node:test";
import assert from "node:assert/strict";
import { homeworkMediaRequests, homeworkOnCard, homeworkScreen } from "../src/personal/homework.js";
import { supportKeyboard } from "../src/personal/view.js";
import { themeIcon } from "../src/chat-theme.js";
import { subjectKey } from "../src/personal/subjects.js";

const now = new Date("2026-12-12T10:00Z");
const user = { user_id: 100, language: "ru", group_id: "A" };
const subject = "Математика", date = "2026-12-18";
const schedule = { date, lessons: [{ number: 2, variants: [{ subject }] }] };
const item = { id: 1, subject, date, group: "A", text: "§ 1", media: [{ t: "p", id: "p" }] };
const store = { weekSchedules: async () => ({ schedules: [schedule], publishedDates: [date] }), first: async () => ({}) };
const show = (action, state = { items: [item] }, statements = []) => homeworkScreen(store, user,
  { action, messageId: 77, update_id: 11, homeworkText: "§ 2" }, now, true, statements, state, null, true);
const keys = screen => screen.keyboard.inline_keyboard.flat();
const icon = name => themeIcon(name, true).split('"')[1];

test("card keeps one blank line and closes the expandable quote", () => {
  const view = { parts: ["Кураторский час"], keyboard: { inline_keyboard: [[]] } };
  const render = parts => homeworkOnCard({ ...view, parts }, schedule, user, { items: [item] }, true).parts[0];
  const text = render(view.parts);
  assert.ok(text.startsWith(view.parts[0] + "\n\n<blockquote expandable>" + themeIcon("homework", true)));
  assert.ok(text.endsWith(themeIcon("attachment", true) + " (1 фото)</blockquote>"));
  assert.equal(render(["x".repeat(3990)]).length, 3990);
});

test("list uses themed attachment and paging buttons", async () => {
  const state = { items: Array.from({ length: 7 }, (_, i) => ({ ...item, id: i+1 })) };
  const buttons = keys(await show("hw", state));
  assert.equal(buttons[0].icon_custom_emoji_id, icon("attachment"));
  assert.ok(!buttons[0].text.includes("📎"));
  assert.ok(buttons.some(b => b.text === "Дальше" && b.icon_custom_emoji_id === icon("next")));
  assert.ok(keys(await show("hw:list:1", state)).some(b => b.text === "Назад" && b.icon_custom_emoji_id === icon("back")));
});

test("only the prompt title is bold", async () => {
  assert.equal((await show("hw:subject:" + subjectKey(subject))).text,
    "<b>Запиши ДЗ · Математика</b>\n\nНапиши задание или отправь фото и файлы\nДо 15 фото и 5 файлов, можно с подписью\nДо 1000 символов");
});

test("date choice shows a compact preview and matching dates", async () => {
  const draft = { subject, group: "A", id: 3, promptUpdate: 9, until: +now+5000, media: item.media, caption: "§ 2" };
  const view = await homeworkScreen(store, user, { action: "hw:media", mediaPrompt: 9 }, now, true, [],
    { items: [], draft }, null, true);
  assert.equal(view.text, "<b>Математика:</b>\n§ 2\n" + themeIcon("attachment", true) + " (1 фото)\n\nК какому уроку?");
  for (const screen of [view, await show("hw:move:1")]) {
    assert.equal(keys(screen)[0].text, "Пт, 18.12");
    assert.equal(keys(screen)[0].icon_custom_emoji_id, icon("today"));
  }
});

test("back and cancel return to this assignment", async () => {
  for (const action of ["hw:move:1", "hw:change:1"])
    assert.equal(keys(await show(action)).at(-1).callback_data, "personal:hw:show:1");
  const jobs = [];
  await show("hw:edit:1", undefined, jobs);
  const state = JSON.parse(jobs[0][2]);
  const cancelled = await show("hw:cancel:11", state);
  assert.ok(keys(cancelled).some(b => b.callback_data === "personal:hw:change:1"));
  assert.match(cancelled.text, /§ 1/u);
});

test("replace edits the same message", async () => {
  const view = await show("hw:edit:1");
  assert.equal(view.editId, 77);
  assert.match(view.text, /^<b>Замени текст ДЗ · [^\n]+<\/b>\n\n[^.<>]+\nДо 1000 символов$/u);
});

test("only single media messages carry a hide control", () => {
  for (const t of ["p", "d"]) {
    const [, body] = homeworkMediaRequests({ ...item, media: [{ t, id: "a" }] }, user)[0];
    assert.equal(body.reply_markup.inline_keyboard[0][0].text, "Скрыть");
  }
  assert.equal(homeworkMediaRequests({ ...item, media: [...item.media, ...item.media] }, user)[0][1].reply_markup, undefined);
});

test("support keeps payment details without the channel", () => {
  const buttons = supportKeyboard(user, true).inline_keyboard.flat();
  assert.ok(buttons.some(b => b.callback_data === "personal:donate"));
  assert.ok(!buttons.some(b => b.url));
});

test("day uses the same lesson heading without attachments", async () => {
  const view = await show("hw:day:" + date, { items: [{ ...item, media: [] }] });
  assert.ok(view.text.includes("<b>2-й урок · Математика:</b>"));
  assert.ok(!view.text.includes(themeIcon("attachment", true)));
});

test("assignment and legacy date confirmation omit zero counters", async () => {
  const draft = { ...item, until: +now + 60000 };
  for (const action of ["hw:show:1", "hw:date:1:" + date]) {
    const view = await show(action, { items: [item], draft });
    assert.ok(view.text.includes("<b>Математика:</b>"));
    assert.ok(view.text.includes(themeIcon("attachment", true) + " (1 фото)"));
    assert.doesNotMatch(view.text, /Файлы:|Фото:/u);
  }
});
