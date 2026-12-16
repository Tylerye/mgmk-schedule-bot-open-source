import test from "node:test";
import assert from "node:assert/strict";
import main from "../cloudflare/worker.js";
import personal from "../personal/worker.js";
import { inlineReply } from "../cloudflare/inline-query.js";
import { dateInTimezone, addDays } from "../src/dates.js";
import {
  ACTIVE_SQL, CATALOG_SQL, MANIFEST_SQL, SNAPSHOT_SQL, USER_SQL, INLINE_RESULTS_LIMIT,
  answerInline, groupFromToken, groupToken, matchGroups, parseInlineQuery, startParameter,
} from "../src/personal/inline.js";
import { personalFixture, sampleSchedule, installSchedules } from "./helpers/personal-fixture.js";

// 10:00 in Minsk on Tuesday 15.12.2026.
const now = new Date("2026-12-15T07:00:00Z");
const today = "2026-12-15", tomorrow = "2026-12-16";
const ids = ["22МД", "22МО", "122МД", "8СА", "21МД"];

function clone(schedule, group, changes = {}) {
  return { ...structuredClone(schedule), group, canonicalGroup: group, displayGroup: group === "8СА" ? "8Са" : group, ...changes };
}

async function fixture(t, { groups = ["22МД", "22МО", "8СА"], dates = [today, tomorrow], extra = {} } = {}) {
  const f = await personalFixture(["0008_account_privacy.sql", "0012_user_lease.sql"]);
  t.after(() => f.close());
  for (const [index, date] of dates.entries()) {
    const base = await sampleSchedule("22МД", date);
    const schedules = groups.map(group => extra[group + ":" + date] ?? clone(base, group));
    await installSchedules(f.store, schedules, { id: String(index + 1).repeat(64), generation: index + 1 });
  }
  const statements = [];
  const all = f.store.all.bind(f.store), batch = f.store.batch.bind(f.store);
  f.store.all = (sql, ...args) => { statements.push(sql); return all(sql, ...args); };
  f.store.batch = list => { statements.push(...list.map(([sql]) => sql)); return batch(list); };
  return { ...f, statements, changes: () => f.sqlite.prepare("SELECT total_changes() n").get().n };
}
const ask = (f, query, options = {}) => answerInline(f.store, { userId: 7, query, now, ...options });
const bytes = value => new TextEncoder().encode(value).length;

test("query parsing tolerates case, spaces, Latin letters, ё and day words", () => {
  assert.deepEqual(parseInlineQuery("  22MD  Завтра ", today), { group: "22md", date: tomorrow });
  assert.deepEqual(parseInlineQuery("22 мд", today), { group: "22мд", date: undefined });
  assert.deepEqual(parseInlineQuery("22мд сегодня", today), { group: "22мд", date: today });
  assert.deepEqual(parseInlineQuery("22мд послезавтра", today), { group: "22мд", date: "2026-12-17" });
  assert.deepEqual(parseInlineQuery("пн 22мд", today), { group: "22мд", date: "2026-12-21" });
  assert.deepEqual(parseInlineQuery("22мд вт", today), { group: "22мд", date: today });
  assert.deepEqual(parseInlineQuery("22мд Fri", today), { group: "22мд", date: "2026-12-18" });
  assert.deepEqual(parseInlineQuery("22мд 16.12", today), { group: "22мд", date: tomorrow });
  assert.deepEqual(parseInlineQuery("22мд 3/1", today), { group: "22мд", date: "2027-01-03" });
  assert.deepEqual(parseInlineQuery("22мд 16.12.26", today), { group: "22мд", date: tomorrow });
  assert.equal(parseInlineQuery("22мд 31.02", today).date, null);
  assert.equal(parseInlineQuery("22мд 99.99", today).date, null);
  assert.deepEqual(parseInlineQuery("@MGMK_app Ёлка", today), { group: "елка", date: undefined });
  assert.deepEqual(parseInlineQuery("", today), { group: "", date: undefined });
  assert.equal(parseInlineQuery("x".repeat(1000), today).group.length, 256);
});

test("group matching uses the catalog keys, Latin input and the 8-Сба alias", () => {
  assert.deepEqual([...matchGroups(ids, "22md")], ["22МД"]);
  assert.deepEqual([...matchGroups(ids, "22МД")], ["22МД"]);
  assert.deepEqual([...matchGroups(ids, "8ca")], ["8СА"]);
  assert.deepEqual([...matchGroups(ids, "8-Сба")], ["8СА"]);
  assert.deepEqual([...matchGroups(ids, "22")], ["22МД", "22МО", "122МД"]);
  assert.deepEqual([...matchGroups(ids, "привет")], []);
  assert.deepEqual([...matchGroups(ids, "!!!")], []);
});

test("group tokens are deep-link safe and round-trip", () => {
  for (const id of ["22МД", "8СА", "123АБВГДЕ"]) {
    assert.match(startParameter(id), /^[A-Za-z0-9_-]{1,64}$/u);
    assert.equal(groupFromToken(groupToken(id)), id);
  }
  assert.equal(groupFromToken("../etc"), null);
  assert.equal(groupFromToken(groupToken("hello")), null);
});

test("a group shows the nearest school day and the next published one, read-only", async t => {
  const f = await fixture(t);
  const before = f.changes();
  const answer = await ask(f, "22мд");
  assert.equal(answer.is_personal, false);
  assert.equal(answer.cache_time, 300);
  assert.deepEqual(answer.results.map(r => r.title), ["22МД · сегодня, вт 15.12", "22МД · завтра, ср 16.12"]);
  assert.equal(answer.results[0].description, "2 пары, 08:15–16:15");
  const message = answer.results[0].input_message_content;
  assert.equal(message.parse_mode, "HTML");
  // The bot card layout: heading, lesson lines, one line per subgroup with room and teacher.
  assert.match(message.message_text, /^📅 <b>Расписание · 22МД<\/b>\nСегодня · /u);
  assert.match(answer.results[1].input_message_content.message_text, /^🗓 <b>Расписание · 22МД<\/b>\nЗавтра · /u);
  assert.match(message.message_text, /<b>1-й урок<\/b> · 08:15–09:00\n<b>МАТЕМАТИКА<\/b>\n<i>Кабинет 245 · Иванов А\.А\.<\/i>/u);
  assert.match(message.message_text, /Актуально на 10:00 · @MGMK_app<\/i>$/u);
  assert.doesNotMatch(message.message_text, /tg-emoji|tg-time|До конца/u);
  const [open, other] = answer.results[0].reply_markup.inline_keyboard.flat();
  assert.equal(open.url, "https://t.me/MGMK_app?start=" + startParameter("22МД"));
  assert.equal(other.switch_inline_query_current_chat, "");
  assert.deepEqual(answer.button, { text: "Открыть расписание", start_parameter: startParameter("22МД") });
  assert.equal(f.changes(), before);
});

test("after 16:00 the next published day goes first", async t => {
  const f = await fixture(t);
  const answer = await ask(f, "22мд", { now: new Date("2026-12-15T14:00:00Z") });
  assert.deepEqual(answer.results.map(r => r.title), ["22МД · завтра, ср 16.12"]);
  assert.equal(answer.cache_time, 60);
});

test("a requested day: published, not out yet, already passed, bad date", async t => {
  const f = await fixture(t);
  assert.deepEqual((await ask(f, "22md завтра")).results.map(r => r.title), ["22МД · завтра, ср 16.12"]);
  // Hints are never sendable cards: only the button above the results changes.
  const later = await ask(f, "22мд 18.12");
  assert.deepEqual(later.results, []);
  assert.equal(later.cache_time, 60);
  assert.deepEqual(later.button, { text: "Расписание 22МД на пт 18.12 еще не вышло", start_parameter: startParameter("22МД") });
  assert.equal((await ask(f, "22мд 10.12")).button.text, "Расписание 22МД на чт 10.12 уже прошло");
  assert.deepEqual((await ask(f, "22 18.12")).button, { text: "Расписание на пт 18.12 еще не вышло", start_parameter: "inline" });
  const bad = await ask(f, "22мд 31.02");
  assert.deepEqual([bad.results, bad.button.text], [[], "Не понял день"]);
});

test("several groups are listed with their nearest day each", async t => {
  const f = await fixture(t);
  const answer = await ask(f, "22");
  assert.deepEqual(answer.results.map(r => r.title), ["22МД · сегодня, вт 15.12", "22МО · сегодня, вт 15.12"]);
  assert.deepEqual((await ask(f, "22 завтра")).results.map(r => r.title), ["22МД · завтра, ср 16.12", "22МО · завтра, ср 16.12"]);
});

test("an unknown group or garbage gets a hint button and nothing to send, never an error", async t => {
  const f = await fixture(t);
  for (const query of ["привет", "999ЯЯ", "!!!", "<b>"]) {
    const answer = await ask(f, query);
    assert.deepEqual(answer.results, []);
    assert.deepEqual(answer.button, { text: "Такой группы не нашлось", start_parameter: "inline" });
    assert.equal(answer.cache_time, 60);
  }
});

test("an empty query shows a subscriber's own group personally, otherwise a hint", async t => {
  const f = await fixture(t);
  f.sqlite.prepare("INSERT INTO users(user_id,group_id) VALUES(7,'8СА')").run();
  const own = await ask(f, "");
  assert.equal(own.is_personal, true);
  assert.deepEqual(own.results.map(r => r.title), ["8Са · сегодня, вт 15.12", "8Са · завтра, ср 16.12"]);
  assert.deepEqual((await ask(f, "завтра")).results.map(r => r.title), ["8Са · завтра, ср 16.12"]);
  const stranger = await answerInline(f.store, { userId: 45, query: "", now });
  assert.equal(stranger.is_personal, true);
  assert.deepEqual(stranger.results, []);
  assert.equal(stranger.button.text, "Напиши группу, например 22МД");
});

test("a status day and a day without classes render like the card", async t => {
  const base = await sampleSchedule("22МД", tomorrow);
  const f = await fixture(t, { extra: {
    ["22МД:" + tomorrow]: clone(base, "22МД", { lessons: [], timeline: [], statuses: [{ text: "Учебная практика" }], notes: [] }),
    ["22МО:" + tomorrow]: clone(base, "22МО", { lessons: [], timeline: [], statuses: [], notes: [] }),
  } });
  const status = (await ask(f, "22мд завтра")).results[0];
  assert.equal(status.description, "Учебная практика");
  assert.match(status.input_message_content.message_text, /Учебная практика/u);
  const empty = (await ask(f, "22мо завтра")).results[0];
  assert.equal(empty.description, "Пар нет");
  assert.match(empty.input_message_content.message_text, /Пар нет/u);
});

test("results stay within 50 and every id within 64 bytes", async t => {
  const groups = Array.from({ length: 60 }, (_, i) => (100 + i) + "АБВГДЕ");
  const f = await fixture(t, { dates: [today] });
  // Ingestion accepts at most ten observations per call, so write the rows directly.
  const base = await sampleSchedule("22МД", tomorrow);
  const id = "f".repeat(64);
  f.sqlite.prepare("INSERT INTO datasets(id,date,generation,manifest,expected_count,status) VALUES(?,?,?,?,?,'active')")
    .run(id, tomorrow, 9, JSON.stringify(Object.fromEntries(groups.map(g => [g, base.hash]))), groups.length);
  for (const group of groups) f.sqlite.prepare("INSERT INTO snapshots(dataset_id,group_id,hash,payload) VALUES(?,?,?,?)")
    .run(id, group, base.hash, JSON.stringify(clone(base, group)));
  f.sqlite.prepare("INSERT INTO active_versions(date,dataset_id,generation) VALUES(?,?,9)").run(tomorrow, id);
  const answer = await ask(f, "1");
  assert.ok(answer.results.length > 0 && answer.results.length <= INLINE_RESULTS_LIMIT);
  const resultIds = answer.results.map(r => r.id);
  assert.equal(new Set(resultIds).size, resultIds.length);
  for (const id of resultIds) assert.ok(bytes(id) <= 64 && /^[A-Za-z0-9._-]+$/u.test(id), id);
});

test("reads are primary-key lookups, cached per isolate", async t => {
  const f = await fixture(t);
  f.sqlite.prepare("INSERT INTO users(user_id,group_id) VALUES(7,'22МД')").run();
  for (const sql of [ACTIVE_SQL, MANIFEST_SQL, SNAPSHOT_SQL, USER_SQL]) {
    const plan = f.sqlite.prepare("EXPLAIN QUERY PLAN " + sql).all(...sql.split("?").slice(1).map(() => "x"));
    const scans = plan.map(row => row.detail).filter(detail => /^SCAN /u.test(detail) && !/json_each/u.test(detail));
    assert.deepEqual(scans, [], sql);
  }
  await ask(f, "22мд");
  // active_versions, manifests, then one batch of two snapshots.
  // An exact hit cannot have a partial-match hint. Leave the catalog cold.
  assert.deepEqual(f.statements, [ACTIVE_SQL, MANIFEST_SQL, SNAPSHOT_SQL, SNAPSHOT_SQL]);
  f.statements.length = 0;
  await ask(f, "22md");
  await ask(f, "22мд завтра");
  assert.deepEqual(f.statements, []);
  await ask(f, "22мо");
  assert.deepEqual(f.statements, [SNAPSHOT_SQL, SNAPSHOT_SQL]);
  f.statements.length = 0;
  await ask(f, "");
  assert.deepEqual(f.statements, [USER_SQL]);
});

function mainEnv(f, overrides = {}) {
  const env = {
    INLINE_ENABLED: "true", PERSONAL_ENABLED: "true", PERSONAL_SHARED_SECRET: "fixture",
    BOT_TOKEN: "999:fixture", TELEGRAM_WEBHOOK_SECRET: "fixture",
    // Any Main D1 access, admission included, fails the test.
    DB: new Proxy({}, { get(_, key) { throw new Error("Main D1 touched: " + String(key)); } }),
    PERSONAL: { calls: 0, fetch(target, options) {
      this.calls++;
      return personal.fetch(new Request(target, options), { PERSONAL_SHARED_SECRET: "fixture", DB: f.db }, {});
    } },
    ...overrides,
  };
  return env;
}
const webhook = (env, update) => main.fetch(new Request("https://example.invalid/telegram/webhook", {
  method: "POST", headers: { "x-telegram-bot-api-secret-token": "fixture" }, body: JSON.stringify(update),
}), env, { waitUntil() {} }).then(response => response.json());
const inlineUpdate = query => ({ update_id: 5, inline_query: { id: "q1", from: { id: 7, is_bot: false, language_code: "ru" }, query, offset: "" } });

test("the webhook answers inline queries directly, with no Main D1 and no admission", async t => {
  const date = dateInTimezone(new Date(), "Europe/Minsk");
  const f = await fixture(t, { dates: [date, addDays(date, 1)] });
  const before = f.changes();
  let limited = 0;
  const env = mainEnv(f, { WORKER_PUBLIC_ORIGIN: "https://example.invalid", INTERACTIVE_BURST: { limit: async ({ key }) => { limited++; assert.equal(key, "inline:7"); return { success: true }; } },
    INTERACTIVE_USER: { limit: async () => assert.fail("admitInteractive must not run") } });
  const answer = await webhook(env, inlineUpdate("22мд"));
  assert.equal(answer.method, "answerInlineQuery");
  assert.equal(answer.inline_query_id, "q1");
  assert.ok(answer.results.length >= 1);
  assert.match(answer.results[0].title, /^22МД · /u);
  assert.ok(answer.results.every(r => r.thumbnail_url === "https://example.invalid/app/inline-thumb.jpg" && r.thumbnail_width === 256));
  assert.equal(limited, 1);
  assert.equal(f.changes(), before);
});

test("the inline flag is off by default; a limited or failed answer still explains itself", async t => {
  // Only the second fixture day is still available to the live-clock webhook.
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(tomorrow + "T10:00:00+03:00") });
  const f = await fixture(t);
  const off = mainEnv(f, { INLINE_ENABLED: undefined });
  assert.deepEqual(await webhook(off, inlineUpdate("22мд")), { ok: true, ignored: true });
  assert.equal(off.PERSONAL.calls, 0);
  const limited = mainEnv(f, { INTERACTIVE_BURST: { limit: async () => ({ success: false }) } });
  const answer = await inlineReply(limited, inlineUpdate("22мд").inline_query);
  assert.deepEqual([answer.results, answer.button], [[], { text: "Не получилось ответить — набери еще раз", start_parameter: "inline" }]);
  assert.equal(limited.PERSONAL.calls, 0);
  const softer = mainEnv(f, { INLINE_USER: { limit: async () => ({ success: true }) },
    INTERACTIVE_BURST: { limit: async () => ({ success: false }) } });
  assert.equal((await inlineReply(softer, inlineUpdate("22мд").inline_query)).results.length, 1);
  const broken = mainEnv(f, { PERSONAL: { fetch: async () => new Response(null, { status: 503 }) } });
  const failed = await inlineReply(broken, inlineUpdate("22мд").inline_query);
  assert.deepEqual([failed.results, failed.button.start_parameter], [[], "inline"]);
  for (const query of [{ ...inlineUpdate("x").inline_query, from: { id: 7, is_bot: true } },
    { ...inlineUpdate("x".repeat(300)).inline_query }, { id: "q", query: "x" }])
    assert.deepEqual(await inlineReply(mainEnv(f), query), { ok: true, ignored: true });
});

test("an inline card link selects the group for a newcomer and offers it to a subscriber of another group", async t => {
  const { collectPersonalUpdate } = await import("../src/personal/update.js");
  const { enqueuePersonalUpdate, processPersonalInbox } = await import("../src/personal/inbox.js");
  const message = (text, id = 7) => ({ update_id: 1, message: { message_id: 3, text, from: { id }, chat: { id, type: "private" } } });
  assert.equal(collectPersonalUpdate(message("/start " + startParameter("22МД")), 999).action, "start:22МД");
  assert.equal(collectPersonalUpdate(message("/start g_broken!"), 999).action, "start");
  assert.equal(collectPersonalUpdate(message("/start " + startParameter("22МД") + " extra"), 999).action, "start");
  const f = await fixture(t);
  for (const [id, group] of [[22, null], [42, "8СА"], [43, "22МД"], [25]]) {
    f.sqlite.prepare("INSERT OR IGNORE INTO catalog(id,payload) VALUES(?,?)").run("22МД", JSON.stringify({ id: "22МД", label: "22МД", displayName: "22МД", sourceLabels: ["22МД"] }));
    f.sqlite.prepare("INSERT OR IGNORE INTO catalog(id,payload) VALUES(?,?)").run("8СА", JSON.stringify({ id: "8СА", label: "8Са", displayName: "8Са", sourceLabels: ["8Са"] }));
    if (group !== undefined) f.sqlite.prepare("INSERT INTO users(user_id,group_id,language) VALUES(?,?,'ru')").run(id, group);
    const update = collectPersonalUpdate({ ...message("/start " + startParameter("22МД"), id), update_id: id }, 999);
    await enqueuePersonalUpdate(f.store, update, now.getTime());
    await processPersonalInbox(f.store, await f.store.first("SELECT * FROM inbox WHERE update_id=?", id), now);
  }
  const groups = Object.fromEntries(f.sqlite.prepare("SELECT user_id,group_id FROM users WHERE user_id IN (22,42,43,25)").all().map(r => [r.user_id, r.group_id]));
  assert.deepEqual(groups, { 22: "22МД", 25: "22МД", 42: "8СА", 43: "22МД" });
  const replies = f.sqlite.prepare("SELECT payload FROM jobs WHERE user_id=42 AND kind='reply'").all().map(r => r.payload).join("\n");
  assert.match(replies, /personal:group:22МД/u);
});

test("the consent prompt keeps the inline card link and replays it after agreement", async () => {
  const { telegramPrivacy } = await import("../cloudflare/account-privacy.js");
  const link = startParameter("22МД");
  let status = { prompt: true, allowed: false, lang: "ru" };
  const env = { PERSONAL_SHARED_SECRET: "fixture", BOT_TOKEN: "999:fixture", WORKER_PUBLIC_ORIGIN: "https://example.invalid",
    PERSONAL: { fetch: async () => Response.json(status) } };
  const from = { id: 7 }, chat = { id: 7, type: "private" };
  const prompt = await (await telegramPrivacy(env, { update_id: 1, message: { message_id: 2, text: "/start " + link, from, chat } })).stop.json();
  const agree = prompt.reply_markup.inline_keyboard.flat().find(b => b.callback_data?.startsWith("privacy:agree:")).callback_data;
  assert.ok(agree.endsWith(":start:" + link) && agree.length <= 64, agree);
  status = { allowed: true, accepted: true, lang: "ru" };
  const result = await telegramPrivacy(env, { update_id: 3, callback_query: { id: "c", data: agree, from, message: { message_id: 4, chat } } });
  assert.equal(result.update.message.text, "/start " + link);
});

test("a known group missing from the latest PDFs is named, and the catalog is read once per hour", async t => {
  const f = await fixture(t);
  f.sqlite.prepare("INSERT OR IGNORE INTO catalog(id,payload) VALUES('21МД','{}')").run();
  f.statements.length = 0;
  const absent = await ask(f, "21мд");
  assert.deepEqual(absent.results, []);
  assert.equal(absent.cache_time, 60);
  assert.deepEqual(absent.button, { text: "21МД нет в расписании на ближайшие дни", start_parameter: startParameter("21МД") });
  assert.equal((await ask(f, "21мд завтра")).button.text, "В расписании на завтра, ср 16.12 нет группы 21МД");
  const unknown = await ask(f, "999ЯЯ");
  assert.equal(unknown.cache_time, 60);
  assert.equal(f.statements.filter(sql => sql === CATALOG_SQL).length, 1);
  await ask(f, "999ЯЯ", { now: new Date(now.getTime() + 3_600_001) });
  assert.equal(f.statements.filter(sql => sql === CATALOG_SQL).length, 2);
});


test("inline cards use plain emoji: no premium icons in a message the user sends", async t => {
  const f = await fixture(t);
  const [card] = (await ask(f, "22мд завтра")).results;
  assert.doesNotMatch(card.input_message_content.message_text, /tg-emoji/u);
  const buttons = card.reply_markup.inline_keyboard.flat();
  assert.deepEqual(buttons.map(b => b.text), ["📱 Открыть в МГМК", "🔍 Другая группа"]);
  assert.ok(buttons.every(b => !b.icon_custom_emoji_id));
});

test("a partial query lists published groups and names known groups missing from the PDFs", async t => {
  const f = await fixture(t);
  f.sqlite.prepare("INSERT OR IGNORE INTO catalog(id,payload) VALUES('21МД','{}'),('122МД','{}'),('23ТС','{}')").run();
  const two = await ask(f, "2");
  assert.deepEqual(two.results.map(r => r.title.split(" · ")[0]), ["22МД", "22МО"]);
  assert.deepEqual(two.button, { text: "21МД, 23ТС, 122МД — нет в расписании на ближайшие дни", start_parameter: "inline" });
  assert.equal(two.cache_time, 60);
  const only = await ask(f, "21");
  assert.deepEqual([only.results, only.button.text], [[], "21МД нет в расписании на ближайшие дни"]);
  const exact = await ask(f, "22мд");
  assert.deepEqual(exact.button, { text: "Открыть расписание", start_parameter: startParameter("22МД") });
});

test("an answer without cards always explains itself, even when a snapshot is gone", async t => {
  const f = await fixture(t);
  f.sqlite.prepare("INSERT OR IGNORE INTO catalog(id,payload) VALUES('21МД','{}')").run();
  f.sqlite.prepare("DELETE FROM snapshots").run();
  for (const query of ["22", "22м", "21", "2", "22мд", "8са завтра"]) {
    const reply = await ask(f, query);
    assert.deepEqual(reply.results, [], query);
    assert.notEqual(reply.button.text, "Открыть расписание", query);
  }
});
