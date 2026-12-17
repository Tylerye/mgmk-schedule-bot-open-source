import { timeInTimezone } from "../src/dates.js";
import { validHomeworkUpdate } from "../src/personal/update.js";
import { releasePage } from "../src/personal/releases.js";
import aliases from "../config/subject-aliases.json" with { type: "json" };
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import subjectNames from "./fixtures/subject-names.json" with { type: "json" };
import { serviceSubject, subjectDisplay, subjectKey } from "../src/personal/subjects.js";
import { plannedDay, weekPage, weekRange } from "../src/personal/week.js";
import { personalFixture, sampleSchedule, installSchedules } from "./helpers/personal-fixture.js";
import { collectPersonalUpdate, enqueuePersonalUpdate, processPersonalInbox } from "../src/personal/inbox.js";
import { deliverUser } from "../src/personal/delivery.js";
import { homeworkCalendar, homeworkDates, homeworkOnCard, homeworkScreen, lessonOver, normalizeHomework, projectHomework, readCardHomework, readHomework } from "../src/personal/homework.js";
import { sendWithThemeFallback } from "../src/chat-theme.js";
import { groupsKeyboard, informationKeyboard, menu, personalEventLines, renderPersonal, settingsKeyboard, supportKeyboard } from "../src/personal/view.js";

test("private homework follows its dated lesson, stays scoped to the owner, and is saved once", async t => {
  const f = await personalFixture();
  t.after(() => f.close());
  const tomorrow = await sampleSchedule("8Са", "2026-11-24");
  const later = await sampleSchedule("8Са", "2026-12-01");
  tomorrow.lessons[0].variants[0].subject = "БЕЛ.ЛИТ-РА";
  tomorrow.timeline.find(lesson => lesson.type === "lesson").variants[0].subject = "БЕЛ.ЛИТ-РА";
  const plan = { effectiveFrom: "2026-11-23", groups: ["8СА"] };
  await f.store.setSetting("weekly:manifest", plan);
  await f.store.setSetting("weekly:8СА", { days: { tuesday: { lessons: [
    [1, "Физика/Иванов", "210"], [2, "Белорусская литература/Иванов", "210"],
    [3, "Белорусский язык", ""], [4, "Химия", ""], [5, "Электротехника", ""],
    [6, "Информатика", ""], [7, "Основы технологии машиностроения", ""],
  ], hours: [] } } });
  await installSchedules(f.store, [tomorrow]);
  await installSchedules(f.store, [later], { id: "b".repeat(64) });
  await f.store.run("INSERT INTO users(user_id,group_id) VALUES (100,'8СА'),(200,'8СА')");
  let ms = Date.parse("2026-11-23T14:00:00+03:00");
  let updateId = 1;
  const calls = [];
  const client = { async call(method, body) {
    calls.push({ method, body });
    return method === "sendMessage" ? { message_id: 700 + calls.length } : true;
  } };
  const update = async (raw, id) => {
    const clean = collectPersonalUpdate({ update_id: updateId++, ...raw }, 42);
    assert.ok(clean);
    if (clean.callbackId) clean.acknowledged = true;
    assert.equal(await enqueuePersonalUpdate(f.store, clean, ms), true);
    const row = await f.store.first("SELECT * FROM inbox WHERE update_id=?", clean.update_id);
    await processPersonalInbox(f.store, row, new Date(ms));
    ms += 2000;
    await deliverUser(f.store, client, id, { now: new Date(ms) });
    ms += 2000;
    return calls.at(-1);
  };
  const tap = (action, id = 100, message_id = 77) => update({ callback_query: {
    id: "click", data: "personal:" + action, from: { id }, message: { message_id, chat: { type: "private", id } },
  } }, id);
  const buttons = call => call.body.reply_markup.inline_keyboard.flat();
  await tap("hw");
  const list = await tap("hw:pick:0");
  assert.deepEqual(buttons(list).filter(button => /лит/iu.test(button.text)).map(button => button.text), ["Белорусская литература"]);
  assert.ok(buttons(list).some(button => button.text === "Технология машиностроения"));
  assert.ok(buttons(list).filter(button => button.callback_data.startsWith("personal:hw:subject:")).length > 6);
  assert.ok(!buttons(list).some(button => button.callback_data.startsWith("personal:hw:pick:")));
  const physics = buttons(list).filter(button => /физика/iu.test(button.text));
  assert.equal(physics.length, 1, "plan and PDF subject aliases deduplicate");
  const prompt = await tap(physics[0].callback_data.slice(9));
  assert.equal(prompt.method, "sendMessage");
  assert.equal(prompt.body.reply_markup.force_reply, undefined);
  assert.ok(buttons(prompt).some(button => button.text === "Отмена"));
  const promptId = 700 + calls.length;
  const text = '§ 12 и <пример> https://example.org';
  const answer = (message_id, content, id = 100) => ({ message: {
    message_id: 800, from: { id }, chat: { type: "private", id }, text: content,
    reply_to_message: { message_id, from: { id: 42, is_bot: true }, text: prompt.body.text.replace(/<\/?b>/gu, "") },
  } });
  assert.equal(collectPersonalUpdate({ update_id: 89, ...answer(promptId, text) }, 41), null);
  assert.match((await update(answer(promptId + 1, "old prompt"), 100)).body.text, /устарел/u);
  const plain = (content, id = 100) => ({ message: { message_id: 800, from: { id }, chat: { type: "private", id }, text: content } });
  assert.equal(await enqueuePersonalUpdate(f.store, collectPersonalUpdate({ update_id: 999, ...plain("чужой текст", 200) }, 42), ms), false);
  const dates = await update(plain(text), 100);
  assert.equal(await enqueuePersonalUpdate(f.store, collectPersonalUpdate({ update_id: 998, ...plain("лишнее сообщение") }, 42), ms), false);
  assert.equal(await enqueuePersonalUpdate(f.store, collectPersonalUpdate({ update_id: 997, ...answer(promptId, "лишний ответ") }, 42), ms), false);
  assert.equal((await readHomework(f.store, 100)).draft.text, text);
  assert.match(dates.body.text, /&lt;пример&gt; https:\/\/example.org/u);
  assert.deepEqual(buttons(dates).filter(b => b.callback_data.startsWith("personal:hw:save:")).map(b => b.callback_data.slice(-10)),
    ["2026-11-24", "2026-12-01", "2026-12-08", "2026-12-15"]);
  const save = buttons(dates).find(b => b.callback_data.endsWith("2026-11-24")).callback_data.slice(9);
  const savedScreen = await tap(save);
  assert.match(savedScreen.body.text, /Сохранено/u);
  assert.deepEqual(savedScreen.body.reply_markup.inline_keyboard.at(-1).map(button => button.callback_data), ["personal:hw", "personal:menu"]);
  assert.match((await tap(save)).body.text, /устарел/u);
  const saved = await readHomework(f.store, 100);
  assert.equal(saved.items.length, 1);
  assert.equal(saved.items[0].text, text);
  assert.equal(saved.draft, null);
  assert.match((await tap("hw:show:" + saved.items[0].id, 200)).body.text, /устарел/u);
  assert.doesNotMatch((await tap("tomorrow", 200)).body.text, /§ 12/u);
  await f.store.setSetting("homework:100", { ...saved, items: [...saved.items,
    { id: 10001, group: "8СА", subject: "Белорусская литература", key: "legacy", date: tomorrow.date, text: "Прочитать рассказ", done: false },
    { id: 10002, group: "8СА", subject: "Физика", key: "legacy", date: later.date, text: "Другая дата", done: false },
  ] });
  assert.match((await tap("tomorrow")).body.text, /\n\n<blockquote expandable>📝 <b><u>Домашнее задание<\/u><\/b>\n\n[\s\S]*1-й урок[\s\S]*:<\/b>\nПрочитать рассказ\n\n[\s\S]*8-й урок[\s\S]*:<\/b>\n§ 12/u);
  const day = await tap("hw:day:" + tomorrow.date);
  assert.match(day.body.text, /1-й урок[\s\S]*Прочитать рассказ\n\n[\s\S]*8-й урок[\s\S]*§ 12 и &lt;пример&gt;/u);
  assert.doesNotMatch(day.body.text, /Другая дата|Мое ДЗ/u);
  assert.deepEqual(buttons(day).map(button => button.callback_data), ["personal:hw", "personal:preview:" + tomorrow.date + ":compact", "personal:menu"]);
  assert.equal((await f.store.first("SELECT COUNT(*) n FROM jobs WHERE payload LIKE '%example.org%'")).n, 0);
  const user = await f.store.user(100);
  await f.store.enqueue(user, "card", tomorrow.date, { due: ms });
  await deliverUser(f.store, client, 100, { now: new Date(ms += 2000) });
  assert.match(calls.at(-1).body.text, /<b><u>Домашнее задание<\/u><\/b>[\s\S]*§ 12/u);
  assert.ok(buttons(calls.at(-1)).some(b => b.callback_data === "personal:hw:day:2026-11-24"));
  assert.match((await tap("hw:done:" + saved.items[0].id)).body.text, /Выполнено/u);
  assert.doesNotMatch((await tap("tomorrow")).body.text, /§ 12/u);
  const abandoned = await tap(physics[0].callback_data.slice(9));
  const abandonedId = 700 + calls.length;
  await tap("menu");
  assert.equal((await readHomework(f.store, 100)).draft, null);
  const stale = answer(abandonedId, "personal message");
  stale.message.reply_to_message.text = abandoned.body.text.replace(/<\/?b>/gu, "");
  assert.equal(await enqueuePersonalUpdate(f.store, collectPersonalUpdate({ update_id: 996, ...stale }, 42), ms), false);
  const edit = await tap("hw:edit:" + saved.items[0].id);
  assert.equal(edit.body.reply_markup.force_reply, undefined);
  assert.match(edit.body.text, /^<b>Замени текст ДЗ/u);
  assert.equal(edit.method, "editMessageText");
  const editId = edit.body.message_id;
  assert.equal(editId, 77);
  const legacy = answer(editId, "6-6-6");
  legacy.message.reply_to_message.text = "Замени текст ДЗ · ФИЗИКА\n\nОтветь на это сообщение. Можно добавить ссылку";
  assert.equal(collectPersonalUpdate({ update_id: 1000, ...legacy }, 42), null);
  const editAnswer = answer(editId, "Новый текст");
  editAnswer.message.reply_to_message.text = edit.body.text.replace(/<\/?b>/gu, "");
  assert.match((await update(editAnswer, 100)).body.text, /Сохранить новый текст/u);
});

test("saving just before a lesson edits the pinned card and both dated views follow the daily PDF", async t => {
  const f = await personalFixture();
  t.after(() => f.close());
  const day = await sampleSchedule("8Са", "2026-11-25");
  const next = await sampleSchedule("8Са", "2026-12-02");
  await f.store.setSetting("weekly:manifest", { effectiveFrom: "2026-11-23", groups: ["8СА"] });
  await f.store.setSetting("weekly:8СА", { days: { wednesday: { lessons: [[8, "Электротехника", "210"]], hours: [] } } });
  next.lessons[1].variants[0].subject = "ЭЛТЕХНИКА";
  next.timeline.find(event => event.type === "lesson" && event.number === 8).variants[0].subject = "ЭЛТЕХНИКА";
  await installSchedules(f.store, [day]);
  await installSchedules(f.store, [next], { id: "b".repeat(64) });
  await f.store.run("INSERT INTO users(user_id,group_id) VALUES(100,'8СА')");
  const item = { id: 900, group: "8СА", subject: "Электротехника", date: day.date, text: "Закон Ома", done: false };
  await f.store.setSetting("homework:100", { items: [item], draft: null });
  const lesson = day.timeline.find(event => event.type === "lesson" && event.number === 1);
  // A class that has started is no longer offered for homework: save shortly before it.
  let ms = Date.parse(day.date + "T" + lesson.start + ":00+03:00") - 10 * 60000;
  const calls = [];
  const client = { async call(method, body) { calls.push({ method, body }); return { message_id: 500 + calls.length }; } };
  const deliver = () => deliverUser(f.store, client, 100, { now: new Date(ms += 2000), brandedMenu: true, mode: "saving" });
  await f.store.enqueue(await f.store.user(100), "card", day.date, { due: ms, payload: { manual: true, history: true } });
  await deliver();
  const pinned = (await f.store.card(await f.store.user(100), day.date)).parts[0].id;
  await f.store.run("UPDATE users SET pin_message_id=?,pin_date=? WHERE user_id=100", pinned, day.date);
  assert.doesNotMatch(calls[0].body.text, /Закон Ома/u);
  assert.match(calls[0].body.text, /<tg-emoji/u);

  let id = 1;
  const tap = async action => {
    const update = { update_id: id++, userId: 100, action, messageId: 42, acknowledged: true };
    assert.equal(await enqueuePersonalUpdate(f.store, update, ms), true);
    const row = await f.store.first("SELECT * FROM inbox WHERE update_id=?", update.update_id);
    await processPersonalInbox(f.store, row, new Date(ms), { brandedMenu: true });
    await deliver();
    return calls.at(-1);
  };
  await f.store.setSetting("homework:100", { items: [item], draft: {
    group: "8СА", subject: "Математика", id: 901, text: "Решить пример", until: ms + 60_000,
  } });
  assert.match((await tap("hw:save:901:" + day.date)).body.text, /Сохранено/u);
  await deliver();
  const edited = calls.at(-1);
  assert.equal(edited.method, "editMessageText");
  assert.equal(edited.body.message_id, pinned);
  assert.match(edited.body.text, /<tg-emoji[\s\S]*Решить пример/u);
  assert.ok(edited.body.reply_markup.inline_keyboard.every(row => row.every(button => button.icon_custom_emoji_id)));
  assert.equal((await f.store.user(100)).pin_message_id, pinned);
  assert.doesNotMatch(edited.body.text, /Закон Ома/u);
  assert.doesNotMatch((await tap("hw:day:" + day.date)).body.text, /Закон Ома/u);
  assert.match((await tap("hw:day:" + next.date)).body.text, /Закон Ома/u);
  assert.match((await tap("preview:" + next.date + ":compact")).body.text, /Закон Ома/u);
  await tap("hw:done:901");
  await deliver();
  assert.equal(calls.at(-1).body.message_id, pinned);
  assert.doesNotMatch(calls.at(-1).body.text, /Решить пример/u);
  await f.store.run("UPDATE cards SET parts=json_set(parts,'$[0].hash','previous-theme') WHERE user_id=100 AND date=?", day.date);
  await tap("today");
  await deliver();
  assert.equal(calls.at(-1).method, "editMessageText");
  assert.equal(calls.at(-1).body.message_id, pinned, "opening the day refreshes the old pin without a mode toggle");
  assert.equal((await f.store.card(await f.store.user(100), day.date)).mode, "compact");
  await tap("today");
  const count = calls.length;
  await deliver();
  assert.equal(calls.length, count, "no further edit when the pin already matches");

  ms = Date.parse(day.date + "T" + lesson.end + ":15+03:00");
  const saved = await readHomework(f.store, 100);
  await f.store.setSetting("homework:100", { items: saved.items, draft: { group: "8СА", subject: "Математика", id: 902, text: "Поздно", until: ms + 60_000 } });
  assert.match((await tap("hw:save:902:" + day.date)).body.text, /Дата поменялась/u);
  assert.ok(!(await readHomework(f.store, 100)).items.some(entry => entry.id === 902));
});

test("Telegram timer rejection preserves the timetable's custom emoji", async () => {
  const calls = [];
  const send = async (text, keyboard) => {
    calls.push({ text, keyboard });
    if (text.includes("<tg-time")) throw Object.assign(new Error("format"), {
      apiRejected: true, errorCode: 400, description: "Bad Request: can't parse entities",
    });
  };
  const emoji = '<tg-emoji emoji-id="123">📚</tg-emoji>';
  const keyboard = { inline_keyboard: [[{ text: "Меню", icon_custom_emoji_id: "123" }]] };
  await sendWithThemeFallback(send, emoji + ' <tg-time unix="12" format="r">08:00</tg-time>', keyboard, { customEmojiOnly: true });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], { text: emoji + " 08:00", keyboard });
});

test("only ordinary breaks get the hourglass emoji", () => {
  const render = type => personalEventLines({ type, start: "09:00", end: "09:10" }, { language: "ru" }, { branded: true })[0];
  assert.match(render("break"), /<tg-emoji emoji-id="5202158723576934145">⏳<\/tg-emoji> <u><i>Перемена/u);
  assert.match(render("lunch"), /<tg-emoji emoji-id="5197633344170405759">🍴<\/tg-emoji> <b><u>Обед/u);
  assert.match(render("large_break"), /<tg-emoji emoji-id="5195319567978637499">☕<\/tg-emoji> <b><u>Большая перемена/u);
});

test("a class that has started is not offered as a due date, older forecasts keep their count", async () => {
  const day = await sampleSchedule("8Са", "2026-11-25");
  const lesson = day.timeline.find(event => event.type === "lesson" && event.number === 1);
  const key = subjectKey(lesson.variants[0].subject);
  // The same class again a week later, in the weekly plan only.
  const plan = { effectiveFrom: "2026-11-23", groups: ["8СА"], days: { wednesday: { lessons: [[1, lesson.variants[0].subject, "210"]], hours: [] } } };
  const calendar = homeworkCalendar({ schedules: [day], plan, publishedDates: [] }, day.date, "2026-12-23");
  const at = (time, shift = 0) => new Date(Date.parse(day.date + "T" + time + ":00+03:00") + shift);
  const before = homeworkDates(calendar, key, at(lesson.start, -10 * 60000)).map(entry => entry.date);
  const during = homeworkDates(calendar, key, at(lesson.start, 60000)).map(entry => entry.date);
  assert.equal(before[0], day.date);
  assert.ok(!during.includes(day.date));
  assert.ok(during.length > 1 && during.length <= 4);
  assert.deepEqual(during, before.slice(1).concat(during.slice(before.length - 1)));
  const user = { group_id: "8СА" };
  const saved = { id: 1, group: "8СА", subject: lesson.variants[0].subject, date: during[0], preliminary: true, text: "x", done: false,
    relative: { from: day.date, after: timeInTimezone(at(lesson.start, 60000), "Europe/Minsk"), number: 1 } };
  const legacy = projectHomework({ items: [saved] }, user, { ...calendar, published: new Map() }).items[0];
  const current = projectHomework({ items: [{ ...saved, relative: { ...saved.relative, started: true } }] }, user, { ...calendar, published: new Map() }).items[0];
  assert.equal(legacy.date, day.date, "a forecast saved before the change still counts the class in progress");
  assert.notEqual(current.date, day.date);
});

test("a weekly forecast stores the selected occurrence and recalculates it from daily publications", async t => {
  const f = await personalFixture();
  t.after(() => f.close());
  const group = "8СА", monday = new Date("2026-11-23T19:00:00+03:00");
  await f.store.run("INSERT INTO users(user_id,group_id) VALUES(100,?)", group);
  await f.store.setSetting("weekly:manifest", { effectiveFrom: "2026-11-23", groups: [group] });
  await f.store.setSetting("weekly:" + group, { days: { wednesday: { lessons: [[1, "Математика", "210"]], hours: [] } } });
  await f.store.setSetting("homework:100", { items: [], draft: { group, subject: "Математика", id: 1, text: "Второе занятие", until: +monday + 60000 } });
  const show = async action => {
    const statements = [];
    const screen = await homeworkScreen(f.store, await f.store.user(100), { action }, monday, true, statements);
    await f.store.batch(statements);
    return screen;
  };
  assert.match((await show("hw:save:1:2026-12-02")).text, /2 декабря \(по плану\)/u);
  assert.equal((await readHomework(f.store, 100)).items[0].relative.number, 2);
  const list = await show("hw");
  assert.doesNotMatch(list.text, /Второе занятие/u);
  assert.equal(list.keyboard.inline_keyboard[0][0].text, "1. Математика · 02.12");
  assert.equal((await show("hw:move:1")).keyboard.inline_keyboard[0][0].text, "Ср, 25.11 · по плану");
  await installSchedules(f.store, [await sampleSchedule("8Са", "2026-11-24")]);
  await installSchedules(f.store, [await sampleSchedule("8Са", "2026-11-25")], { id: "b".repeat(64) });
  assert.doesNotMatch((await show("hw:day:2026-11-24")).text, /Второе занятие/u);
  assert.match((await show("hw:day:2026-11-25")).text, /Второе занятие/u);
  assert.match((await show("hw:show:1")).text, /25 ноября/u);
});

test("homework entered from the weekly plan follows the abbreviated PDF subject", async t => {
  const f = await personalFixture();
  t.after(() => f.close());
  const group = "101ТМ", date = "2026-12-02";
  const now = new Date("2026-12-01T18:00:00+03:00");
  await f.store.setSetting("weekly:manifest", { effectiveFrom: "2026-11-30", groups: [group] });
  await f.store.setSetting("weekly:" + group, { days: { wednesday: {
    lessons: [[1, "МЕТАЛЛОРЕЖУЩИЕ СТАНКИ", "210"]], hours: [],
  } } });
  await f.store.run("INSERT INTO users(user_id,group_id) VALUES(100,?)", group);
  const user = await f.store.user(100);
  await f.store.setSetting("homework:100", { items: [], draft: {
    group, subject: "МЕТАЛЛОРЕЖУЩИЕ СТАНКИ", id: 1, text: "Изучить станок\n\nЗаписать выводы\n\nПроверить расчеты", until: +now + 60000,
  } });
  const statements = [];
  await homeworkScreen(f.store, user, { action: "hw:save:1:" + date }, now, false, statements);
  await f.store.batch(statements);
  const pdf = await sampleSchedule(group, date);
  pdf.lessons[0].variants[0].subject = "МРСТАНКИ";
  pdf.timeline.find(event => event.type === "lesson").variants[0].subject = "МРСТАНКИ";
  await installSchedules(f.store, [pdf]);
  const detail = await homeworkScreen(f.store, user, { action: "hw:show:1" }, now, false, []);
  assert.match(detail.text, /2 декабря/u);
  assert.match(detail.text, /Изучить станок\n\nЗаписать выводы\n\nПроверить расчеты/u);
  assert.doesNotMatch(detail.text, /по плану/u);
  const state = await readCardHomework(f.store, { ...user, has_homework: 1 }, now, date);
  const card = homeworkOnCard({ parts: ["Расписание"], keyboard: { inline_keyboard: [[]] } }, pdf, user, state, false);
  assert.match(card.parts[0], /Изучить станок\n\nЗаписать выводы\n\nПроверить расчеты/u);
});


test("homework expires at the end of the first consecutive published block", () => {
  const subject = "Металлорежущие станки", date = "2026-12-01";
  const item = { subject, date };
  const make = (number, name, end) => ({ number, type: "lesson", variants: [{ subject: name }], end });
  const first = make(1, "МРСТАНКИ", "08:45"), second = make(2, subject, "09:40");
  const later = make(4, subject, "12:00");
  const pdf = { date, timeline: [first, { type: "break" }, second, later] };
  const now = time => new Date(date + "T" + time + ":00+03:00");
  assert.equal(lessonOver(item, pdf, now("09:39")), false);
  assert.equal(lessonOver(item, pdf, now("09:40")), true);
  assert.equal(lessonOver(item, { date, timeline: [first, later] }, now("08:45")), true);
  assert.equal(lessonOver(item, pdf, new Date("2026-12-02T00:01:00+03:00")), true);
  for (const extra of [{ date: null }, { done: true }, { preliminary: true }, { keepOpen: true }])
    assert.equal(lessonOver({ ...item, ...extra }, pdf, now("13:00")), false);
  assert.equal(lessonOver(item, { ...pdf, preliminary: true }, now("13:00")), false);
  assert.equal(lessonOver(item, { date, timeline: [{ ...first, end: null }] }, now("13:00")), false);
  assert.equal(lessonOver(item, null, now("13:00")), false);
});

test("lazy homework rules apply to the list, item, date and limit without touching delivery", async t => {
  const f = await personalFixture();
  t.after(() => f.close());
  const group = "101ТМ", date = "2026-12-01", now = new Date(date + "T19:00:00+03:00");
  const pdf = await sampleSchedule(group, date);
  await installSchedules(f.store, [pdf]);
  await f.store.run("INSERT INTO users(user_id,group_id) VALUES(100,?)", group);
  const subject = pdf.lessons[0].variants[0].subject;
  const item = { id: 1, date, subject, group, done: false, text: "Проверка срока" };
  const user = { ...(await f.store.user(100)), has_homework: 1 };
  const render = { parts: ["Расписание"], keyboard: { inline_keyboard: [[]] } };
  const baseline = homeworkOnCard(render, pdf, user, { items: [item] }, false);
  for (const afterLesson of [undefined, "keep", "done", "delete"]) {
    const state = { items: [item], draft: null, afterLesson };
    await f.store.setSetting("homework:100", state);
    const sql = [], refresh = new Set();
    const show = action => homeworkScreen(f.store, user, { action }, now, false, sql, undefined, refresh);
    const buttons = view => view.keyboard.inline_keyboard.flat();
    const list = buttons(await show("hw")).find(b => b.callback_data === "personal:hw:show:1");
    const detail = await show("hw:show:1"), daily = await show("hw:day:" + date);
    assert.equal(Boolean(list), afterLesson !== "delete");
    assert.equal(Boolean(list?.text.includes("✓")), afterLesson === "done");
    assert.equal(detail.text.includes("Выполнено"), afterLesson === "done");
    assert.equal(detail.text.includes(item.text), afterLesson !== "delete");
    assert.equal(daily.text.includes(item.text), !afterLesson || afterLesson === "keep");
    assert.deepEqual(homeworkOnCard(render, pdf, user, await readCardHomework(f.store, user, now, date), false), baseline);
    assert.deepEqual(sql, []);
    assert.equal(refresh.size, 0);
  }
  const old = Array.from({ length: 100 }, (_, i) => ({ ...item, id: i + 2, done: true, doneAt: "2026-11-17" }));
  await f.store.setSetting("homework:100", { items: old, draft: null });
  const pick = await homeworkScreen(f.store, user, { action: "hw:pick:0" }, now, false, []);
  assert.match(pick.text, /Выбери предмет/u);
  assert.equal((await readHomework(f.store, 100)).items.length, 100);
  const statements = [], refresh = new Set();
  await homeworkScreen(f.store, user, { action: "hw:after:settings" }, now, false, statements, undefined, refresh);
  assert.equal(statements.length, 1);
  assert.equal(refresh.size, 0);
  await f.store.batch(statements);
  assert.deepEqual(await readHomework(f.store, 100), { items: [], draft: null, afterLesson: "done" });
});

test("cleanup uses the exact Minsk date and preserves other groups' unfinished homework", () => {
  const now = new Date("2026-12-01T22:30:00Z");
  const group = "101ТМ";
  const items = [
    { id: 1, done: true, doneAt: "2026-11-19" },
    { id: 2, done: true, doneAt: "2026-11-18" },
    { id: 3, done: true, date: "2026-11-18" },
    { id: 4, done: true, date: null },
    { id: 5, group: "102Д", date: "2026-11-18", subject: "Математика" },
  ];
  for (const afterLesson of ["keep", "done", "delete"]) {
    const state = normalizeHomework({ items, draft: null, afterLesson }, { group_id: group }, null, now);
    assert.deepEqual(state.items.map(item => item.id), [1, 4, 5]);
    assert.equal(state.items[1].doneAt, "2026-12-02");
    assert.equal(items[3].doneAt, undefined);
  }
});

test("published forecast becomes done, reopening protects it, and moving clears the override", async t => {
  const f = await personalFixture();
  t.after(() => f.close());
  const group = "8СА", date = "2026-12-01", nextDate = "2026-12-02";
  const now = new Date("2026-12-01T20:00:00+03:00");
  await installSchedules(f.store, [await sampleSchedule(group, date)]);
  await installSchedules(f.store, [await sampleSchedule(group, nextDate)], { id: "b".repeat(64) });
  await f.store.run("INSERT INTO users(user_id,group_id) VALUES(100,?)", group);
  await f.store.setSetting("homework:100", { afterLesson: "done", draft: null, items: [{
    id: 1, group, subject: "Математика", date, done: false, text: "Пример",
    preliminary: true, relative: { from: date, number: 1 },
  }] });
  const user = await f.store.user(100);
  const tap = async action => {
    const sql = [];
    const result = await homeworkScreen(f.store, user, { action }, now, false, sql);
    assert.equal(sql.length, 1, action);
    await f.store.batch(sql);
    return result;
  };
  assert.match((await homeworkScreen(f.store, user, { action: "hw:show:1" }, now, false, [])).text, /Выполнено/u);
  const reopened = await tap("hw:reopen:1");
  assert.doesNotMatch(reopened.text, /Выполнено/u);
  let [item] = (await readHomework(f.store, 100)).items;
  assert.equal(item.keepOpen, true);
  assert.equal(item.doneAt, undefined);
  assert.equal(item.relative, undefined);
  await tap("hw:move:1:" + nextDate);
  [item] = (await readHomework(f.store, 100)).items;
  assert.equal(item.keepOpen, undefined);
  assert.equal(item.date, nextDate);
  await tap("hw:done:1");
  assert.equal((await readHomework(f.store, 100)).items[0].doneAt, date);
  assert.ok(collectPersonalUpdate({ update_id: 1, callback_query: {
    id: "cb", data: "personal:hw:after:settings", from: { id: 100 },
    message: { message_id: 1, chat: { id: 100, type: "private" } },
  } }));
});

test("weekly plan and published PDF use the same homework keys in the subject sample", () => {
  const exceptions = {
    // The sample has no coursework in its weekly plan.
    "101ТМ": { pdf: ["МРСТАНКИ кп"] },
  };
  assert.ok(Object.keys(subjectNames).length);
  for (const [group, { plan, pdf }] of Object.entries(subjectNames)) {
    const keys = names => new Set(names.map(subjectKey));
    const missing = (names, other) => names.filter(name => !serviceSubject(name) && !other.has(subjectKey(name))).sort();
    assert.deepEqual(missing(plan, keys(pdf)), [...(exceptions[group]?.plan ?? [])].sort(), group + " plan");
    assert.deepEqual(missing(pdf, keys(plan)), [...(exceptions[group]?.pdf ?? [])].sort(), group + " PDF");
  }
});

test("subject picker separates coursework, hides service entries and keeps old button keys", async () => {
  const group = "101ТМ", date = "2026-12-01", now = new Date(date + "T12:00:00+03:00");
  const plan = { effectiveFrom: date, days: { tuesday: { lessons: [
    [1, "МЕТАЛЛОРЕЖУЩИЕ СТАНКИ", "210"], [2, "БЕЛ. ЛИТ-РА Иванова Т. О.", "210"],
    [3, "Экзамен", "210"], [4, "Основы технологии машиностроения", "210"],
  ], hours: [] } } };
  const names = ["МРСТАНКИ", "МРСТАНКИ кп", "БЕЛ.ЛИТ-РА", "Д.и.ф.Зачёт", "Консультация", "ТЕХМАШИНОСТР"];
  const schedule = { date, lessons: names.map(subject => ({ variants: [{ subject }] })) };
  const store = { weekSchedules: async () => ({ schedules: [schedule], plan, publishedDates: [date] }),
    setting: async () => ({ items: [], draft: null }) };
  const user = { user_id: 1, group_id: group, language: "ru" };
  const { keyboard } = await homeworkScreen(store, user, { action: "hw:pick:0" }, now, false, []);
  const rows = keyboard.inline_keyboard.slice(0, -1);
  assert.ok(rows.every(row => row.length === 1));
  assert.deepEqual(rows.flat().map(b => b.text), ["Белорусская литература", "Металлорежущие станки",
    "Станки (курсовой)", "Технология машиностроения"]);
  assert.notEqual(subjectKey("МРСТАНКИ"), subjectKey("МРСТАНКИ кп"));
  assert.equal(subjectKey("Металлорежущие станки к"), subjectKey("МРСТАНКИ кп"));
  assert.equal(subjectKey("БЕЛ. ЛИТ-РА Иванова Т О"), subjectKey("БЕЛ.ЛИТ-РА"));
  assert.deepEqual(plannedDay(plan, date).lessons[1].variants[0], {
    subject: "БЕЛ. ЛИТ-РА", teacher: "Иванова Т. О.", room: "210",
  });
  const old = createHash("sha256").update("основытехнологиимашиностроения").digest("hex").slice(0, 16);
  const oldTeacher = createHash("sha256").update("беллитраивановато").digest("hex").slice(0, 16);
  for (const key of [old, oldTeacher]) {
    const statements = [];
    assert.match((await homeworkScreen(store, user, { action: "hw:subject:" + key }, now, false, statements)).text, /Запиши ДЗ/u);
    assert.equal(statements.length, 1);
  }
});

test("every personal keyboard callback crosses the Main collector and Personal validator", async () => {
  const now = new Date("2026-12-01T07:00:00+03:00");
  const date = "2026-12-01", group = "8СА";
  const pdf = await sampleSchedule(group, date);
  const subject = pdf.lessons[0].variants[0].subject;
  const item = { id: 1, date, subject, group, done: false, text: "Sample" };
  const draft = { id: 44, group, subject, text: "Sample", until: +now + 60000, promptUpdate: 23 };
  const store = {
    weekSchedules: async () => ({ schedules: [pdf], plan: null, publishedDates: [date] }),
    first: async () => ({ present: 1 }),
  };
  const id = 100;
  const seen = new Set();
  const verify = keyboard => {
    for (const { callback_data: data } of keyboard?.inline_keyboard?.flat() ?? []) {
      if (!data) continue;
      const update = collectPersonalUpdate({ update_id: 50, callback_query: {
        id: "cb", data, from: { id }, message: { message_id: 77, chat: { id, type: "private" } },
      } });
      assert.ok(update, data);
      if (data === "personal:menu:card") {
        assert.equal(update.action, "menu");
        assert.equal(update.fromCard, true);
      } else assert.equal(update.action, data.slice("personal:".length));
      assert.ok(validHomeworkUpdate(update), data);
      seen.add(update.action);
    }
  };
  for (const language of ["ru", "en"]) {
    const user = { user_id: id, group_id: group, language };
    const catalog = Array.from({ length: 11 }, (_, i) => ({ id: (i + 1) + "СА", displayName: "Group " + (i + 1) }));
    const range = weekRange(now), week = { schedules: [pdf] };
    const card = renderPersonal(pdf, user, { now, branded: true });
    const plainScreens = [menu(user, true, true), supportKeyboard(user, true), informationKeyboard(user, true),
      card.keyboard, renderPersonal(pdf, user, { mode: "full", now, branded: true }).keyboard,
      homeworkOnCard(card, pdf, user, { items: [item] }, true).keyboard,
      weekPage(week, user, range, true).keyboard, weekPage(week, user, range, true, date).keyboard,
      ...["0", "history", "v1.7"].map(page => releasePage(user, page, true).keyboard)];
    for (const keyboard of plainScreens) {
      assert.ok(keyboard.inline_keyboard.flat().every(button => !Object.hasOwn(button, "style")));
      verify(keyboard);
    }
    [groupsKeyboard(catalog, user, 0, true), groupsKeyboard(catalog, user, 1, true),
      ...["keep", "done", "delete"].map(mode => settingsKeyboard(user, true, mode)),
      settingsKeyboard(user, true, "keep", true), settingsKeyboard(user, true, "keep", false)].forEach(verify);
    const many = Array.from({ length: 8 }, (_, i) => ({ ...item, id: i + 1, text: "x".repeat(900) }));
    for (const [action, items, currentDraft] of [
      ["hw", [], null], ["hw:list:1", many, draft], ["hw:after:list", [item], draft],
      ["hw:pick:0", [], null], ["hw:subject:" + subjectKey(subject), [], null],
      ["hw:show:1", [item], null], ["hw:show:1", [{ ...item, done: true }], null],
      ["hw:edit:1", [item], null], ["hw:remove:1", [item], null], ["hw:move:1", [item], null],
      ["hw:day:" + date, many, null], ["hw:day:" + date + ":1", many, null],
      ["hw:date:44:" + date, [], draft], ["hw:plain", [], { ...draft, text: undefined }],
      ["hw:plain", [item], { ...draft, text: undefined, edit: 1 }],
    ]) {
      const result = await homeworkScreen(store, user, { action, update_id: 51, homeworkText: "Sample" },
        now, true, [], { items, draft: currentDraft });
      verify(result.keyboard);
      const buttons = result.keyboard?.inline_keyboard.flat() ?? [];
      for (const button of buttons) {
        const deletion = /^personal:hw:(remove|delete):/u.test(button.callback_data);
        assert.equal(button.style, deletion ? "danger" : undefined, button.callback_data);
      }
    }
    const withMedia = { ...item, media: [{ t: "p", id: "p_1", u: "u_1" }] };
    for (const action of ["hw:show:1", "hw:change:1", "hw:addmedia:1", "hw:removemedia:1"]) {
      const result = await homeworkScreen(store, user, { action, update_id: 52 }, now, true, [],
        { items: [withMedia], draft: null }, undefined, true);
      verify(result.keyboard);
    }
  }
  for (const action of ["hw:after:settings", "hw:pick:0", "hw:show:1", "hw:save:44:" + date, "hw:day:" + date, "hw:reopen:1", "hw:delete:1",
    "hw:showmedia:1", "hw:change:1", "hw:addmedia:1", "hw:removemedia:1", "hw:clearmedia:1"])
    assert.ok(seen.has(action), action);
});

test("legacy after-list opens page one and subject captions use the dictionary without changing saved names", async () => {
  const now = new Date("2026-12-01T07:00:00+03:00"), date = "2026-12-01";
  const user = { user_id: 100, group_id: "8СА" };
  const original = "Организация машиностроительного производства";
  const subject = "ОРГ-Я ПР-ВА";
  const item = { id: 1, group: user.group_id, subject: original, date, text: "Sample", done: false };
  const pdf = await sampleSchedule(user.group_id, date);
  pdf.lessons[0].variants[0].subject = subject;
  pdf.timeline.find(event => event.type === "lesson").variants[0].subject = subject;
  const store = { weekSchedules: async () => ({ schedules: [pdf], plan: null, publishedDates: [date] }) };
  const state = { items: [item], draft: null, afterLesson: "keep" };
  const statements = [];
  const screen = action => homeworkScreen(store, user, { action }, now, true, statements, state);
  for (const action of ["hw:after:list", "hw:list:wrong"]) {
    const list = await screen(action);
    assert.deepEqual(list.keyboard.inline_keyboard.map(row => row[0].text), [
      "1. Орг. производства · 01.12", "Записать ДЗ", "Главное меню",
    ]);
  }
  assert.deepEqual(statements, []);
  assert.match((await screen("hw:show:1")).text, /Организация производства:<\/b>/u);
  assert.match((await screen("hw:day:" + date)).text, /Организация производства:<\/b>/u);
  const detail = await screen("hw:show:1");
  const move = detail.keyboard.inline_keyboard.flat().find(b => b.callback_data === "personal:hw:move:1");
  const moveDate = (await screen("hw:move:1")).keyboard.inline_keyboard[0][0];
  assert.ok(move.icon_custom_emoji_id);
  assert.equal(move.icon_custom_emoji_id, moveDate.icon_custom_emoji_id);
  assert.equal(moveDate.text, "Вт, 01.12");
  assert.equal(item.subject, original);
  for (const [raw, label] of [["МАРКЕТИНГ", "Маркетинг"], ["ЛОГИСТИКА", "Логистика"], ["САПР", "САПР"],
    ["ПДД", "ПДД"], ["ЧС", "ЧС"], ["CAD", "CAD"], ["ДВС", "ДВС"]]) {
    assert.equal(subjectDisplay(raw).label, label);
  }
  assert.ok(aliases.every(({ short }) => short.length <= 18));
});

test("the after-lesson setting shows each mode with its matching color", () => {
  for (const [mode, label, style] of [[undefined, "оставлять", "success"], ["keep", "оставлять", "success"],
    ["done", "в выполненные", "primary"], ["delete", "удалять", "danger"]]) {
    const setting = settingsKeyboard({ language: "ru" }, true, mode).inline_keyboard.flat()
      .find(b => b.callback_data === "personal:hw:after:settings");
    assert.equal(setting.text, "ДЗ после урока: " + label);
    assert.equal(setting.style, style);
    assert.ok(setting.icon_custom_emoji_id);
  }
});
