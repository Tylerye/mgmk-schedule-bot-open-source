import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import main from "../cloudflare/worker.js";
import personal from "../personal/worker.js";
import { personalFixture, sampleSchedule, installSchedules } from "./helpers/personal-fixture.js";
import { clearDirectoryCache } from "../src/personal/miniapp-directory.js";
import { applicationView, pendingTeachers, applicationVersion, applyTeacher, changeCurator, decideTeacher, teacherApplication } from "../cloudflare/teacher-apply.js";
import { clearLessonCache, eraseTeacherData, teacherHomework, studentAssignments } from "../cloudflare/teacher-homework.js";
import { TelegramClient } from "../src/telegram.js";
import { addDays, dateInTimezone } from "../src/dates.js";

const token = "999:fixture", now = new Date("2026-12-13T21:15:00Z");
const teacher = { status: "approved", key: "иванов|аа", label: "Иванов А. А.", curator: null };
const task = { op: "add", group: "8Са", subject: "Математика", text: "№ 10", date: "2026-12-14" };
const today = () => dateInTimezone(new Date(), "Europe/Minsk");
const definition = await readFile("migrations/0008_teachers.sql", "utf8");
const accounting = (await readFile("migrations/0010_security_accounting.sql", "utf8"))
  .split("\n").filter(line => line.includes("teacher_settings") || line.startsWith("CREATE TABLE IF NOT EXISTS security_storage_counts")).join("\n");
function auth(id) {
  const fields = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, username: "test_" + id }) });
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  fields.set("hash", createHmac("sha256", secret).update(Array.from(fields, p => p.join("=")).join("\n")).digest("hex"));
  return "tma " + fields;
}

function directory(group) {
  return Response.json({ ok: true, status: "ready", days: [{ date: task.date, events: [
    { type: "curator_hour", groups: ["2К"] }, { type: "lesson", assignmentKey: teacher.key, start: "08:15", subject: task.subject, groups: ["9Са", group] },
  ] }] });
}

function setup(t) {
  clearLessonCache();
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(definition + "\n" + accounting);
  const seen = [], weeks = [];
  const db = {
    prepare(query) {
      return { bind(...args) {
        seen.push([query, args]);
        // Check the actual statements, including the daily limit, before execution.
        if (query.includes("key>=?")) {
          const plan = sql.prepare("EXPLAIN QUERY PLAN " + query).all(...args).map(row => row.detail).join("\n");
          assert.match(plan, /SEARCH teacher_settings USING (?:COVERING )?INDEX .*key>\? AND key<\?/u);
          assert.doesNotMatch(plan, /SCAN teacher_settings|TEMP B-TREE/u);
        }
        const stmt = sql.prepare(query);
        return { first: () => stmt.get(...args), all: () => ({ results: stmt.all(...args) }),
          run: () => ({ meta: stmt.run(...args) }), query };
      } };
    },
    batch(statements) {
      sql.exec("BEGIN");
      try {
        const results = statements.map(s => s.query.startsWith("SELECT") ? s.all() : s.run());
        sql.exec("COMMIT");
        return results;
      } catch (error) { sql.exec("ROLLBACK"); throw error; }
    },
  };
  for (const id of [1, 2, 5]) sql.prepare("INSERT INTO teacher_settings VALUES(?,?)").run("apply:" + id,
    JSON.stringify({ ...teacher, userId: id, status: id === 5 ? "pending" : "approved" }));
  const env = {
    DB: db, MINIAPP_PREVIEW: "owner,test_2,3,4,5", ADMIN_USER_ID: "1", MINIAPP_USER: { limit: () => ({ success: true }) },
    PERSONAL_ENABLED: "true", PERSONAL_MINIAPP: "all", PERSONAL_SHARED_SECRET: "fixture", BOT_TOKEN: token,
    PERSONAL: { fetch: async (target, options) => {
      const body = JSON.parse(options.body);
      if (target.endsWith("/privacy/entry")) return Response.json({ allowed: true });
      if (target.endsWith("/miniapp/bootstrap")) return Response.json({ ok: true, status: "ready",
        group: { id: body.userId === 4 ? "9СА" : "8СБА", label: "8Са" } }, { headers: { "x-app-entry": body.checkEntry ? "1" : "0" } });
      assert.ok(target.endsWith("/miniapp/directory"));
      weeks.push(body);
      return directory("8Са");
    } },
  };
  const post = async (id, body, route = "teacher-hw") => {
    const response = await main.fetch(new Request("https://example.invalid/app/api/" + route, {
      method: "POST", headers: { authorization: auth(id) }, body: JSON.stringify(body),
    }), env, {});
    return { status: response.status, data: await response.json() };
  };
  return { post, env, sql, seen, weeks };
}

test("teacher-hw requires preview, approved identity and limiter; a different teacher cannot remove an item", async t => {
  const { post, env, weeks } = setup(t);
  for (const [id, status] of [[6, 404], [3, 403], [5, 403]]) {
    for (const op of ["list", "add", "remove"]) assert.equal((await post(id, { ...task, op, userId: 1 })).status, status);
  }
  assert.equal(weeks.length, 0);
  const added = await post(1, { ...task, date: today(), group: "8-Cба", teacher: "Fake" });
  assert.equal(added.status, 200);
  const { item } = added.data;
  assert.equal(item.group, "8Са");
  assert.equal(item.teacher, teacher.label);
  assert.deepEqual(added.data, { ok: true, item, items: [item] });
  assert.equal(weeks[0].id, teacher.key);
  assert.equal(weeks[0].week, true);
  assert.equal(weeks[0].kind, "teacher");
  assert.deepEqual((await post(2, { op: "list" })).data.items, []);
  assert.equal((await post(2, { op: "remove", id: item.id, userId: 1 })).status, 404);
  assert.deepEqual((await post(1, { op: "list" })).data.items, [item]);
  env.MINIAPP_USER.limit = () => ({ success: false });
  assert.equal((await post(1, { op: "list" })).status, 429);
});

test("one indexed group feed on preview only, includes day -7, respects aliases, hides removals", async t => {
  const { post, seen, sql } = setup(t);
  const added = await post(1, { ...task, date: today() });
  const { item } = added.data;
  assert.equal(added.status, 200);
  const copies = sql.prepare("SELECT value FROM teacher_settings WHERE key IN (?,?)")
    .all("thw:8СА:" + item.date + ":" + item.id, "thwt:1:" + item.id);
  assert.deepEqual(copies.map(r => JSON.parse(r.value)), [item, item]);
  for (const n of [-8, -7]) sql.prepare("INSERT INTO teacher_settings VALUES(?,?)")
    .run("thw:8СА:" + addDays(today(), n) + ":old", JSON.stringify({ id: String(n) }));
  const bootstrap = async id => { seen.length = 0; return (await post(id, {}, "bootstrap")).data; };
  assert.deepEqual((await bootstrap(3)).teacherHomework, [{ id: "-7" }, item]);
  assert.equal(seen.filter(([q]) => q.includes("key>=?")).length, 1);
  assert.deepEqual((await bootstrap(4)).teacherHomework, []);
  assert.equal((await bootstrap(1)).teacherHomework, undefined);
  assert.equal((await bootstrap(6)).teacherHomework, undefined);
  assert.equal(seen.length, 0);
  const removed = await post(1, { op: "remove", id: item.id });
  assert.deepEqual(removed.data, { ok: true, items: [] });
  assert.deepEqual((await bootstrap(3)).teacherHomework, [{ id: "-7" }]);
  assert.equal((await post(1, { op: "remove", id: item.id })).status, 404);
});

test("only own lessons in the previous, current or next calendar week; validation uses Minsk days and Unicode characters", async t => {
  const { env } = setup(t);
  const calls = [];
  const run = body => teacherHomework(env.DB, 1, { ...task, ...body }, async (_, args) => {
    calls.push(args.botDay);
    return directory(args.botDay === "2026-12-21" ? "8Са" : "7Са");
  }, null, now);
  for (const bad of [{ text: "" }, { text: "   " }, { text: "abc\u0000" }, { text: "x\u0085" }, { text: "x".repeat(1001) },
    { subject: "x".repeat(81) }, { date: "2026-12-13" }, { date: "2026-12-32" }, { date: "2027-01-14" },
    { group: "8Са:" }, { op: "remove", id: "fake" }]) await assert.rejects(run(bad), { status: 400 });
  assert.deepEqual(calls, []);
  await assert.rejects(run({ group: "2К" }), { status: 400 });
  assert.deepEqual(calls, ["2026-12-07", "2026-12-14", "2026-12-21"]);
  const added = await run({ date: "2027-01-13", text: "𐐀".repeat(1000) });
  assert.equal(added.item.group, "8Са");
  assert.equal(added.item.at, now.toISOString());
});

test("options, subject+group rights and atomic edits including a deadline change", async t => {
  const { post, env, weeks } = setup(t);
  const opts = await post(1, { op: "options" });
  assert.equal(weeks.length, 3);
  assert.deepEqual(opts.data.lessons[1], { date: task.date, start: "08:15", group: "8Са", subject: task.subject });
  assert.equal((await post(1, { ...task, date: today(), subject: "Физика" })).status, 400);
  const added = await post(1, { ...task, date: today() });
  const { id } = added.data.item;
  assert.equal(weeks.length, 9, "each write checks all three source versions");
  assert.equal(env.DB.prepare("SELECT COUNT(*) n FROM teacher_settings WHERE key>=? AND key<?").bind("thwj:", "thwj;").first().n, 1);
  const edit = { op: "edit", id, date: addDays(today(), 2), text: "Упр. 9" };
  assert.equal((await post(2, edit)).status, 404);
  assert.equal((await post(1, { ...edit, group: "9Са" })).status, 400);
  assert.equal((await post(1, { ...edit, date: addDays(today(), 31) })).status, 400);
  assert.equal((await post(1, { ...edit, subject: "Физика" })).status, 400);
  const result = await post(1, edit);
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.item, { ...added.data.item, date: edit.date, text: edit.text });
  assert.deepEqual(result.data.items, [result.data.item]);
  const student = 3, otherTeacher = 2;
  const feed = { userId: student, group: "8СА" };
  assert.deepEqual(await studentAssignments(env.DB, feed), result.data.items);
  assert.deepEqual(await studentAssignments(env.DB, { ...feed, group: "9Са" }), []);
  assert.deepEqual(await studentAssignments(env.DB, { ...feed, userId: otherTeacher }), []);
  const gone = async () => directory("7Са");
  await assert.rejects(teacherHomework(env.DB, 1, edit, gone), { status: 400 });
  assert.equal(env.DB.prepare("SELECT COUNT(*) n FROM teacher_settings WHERE key>=? AND key<?").bind("thwj:", "thwj;").first().n, 1);
  assert.equal((await post(1, { op: "remove", id })).status, 200);
  assert.deepEqual(await studentAssignments(env.DB, { ...feed }), []);
  assert.equal(env.DB.prepare("SELECT COUNT(*) n FROM teacher_settings WHERE key>=? AND key<?").bind("thwj:", "thwj;").first().n, 1);
});

test("first add from an empty directory cache uses the real Personal teacher PDF view", async t => {
  const { env } = setup(t);
  const f = await personalFixture(["0008_account_privacy.sql"]);
  clearDirectoryCache();
  t.after(() => { f.close(); clearDirectoryCache(); });
  await installSchedules(f.store, [await sampleSchedule("8Са", task.date)]);
  f.sqlite.exec("INSERT INTO privacy_accounts(user_id,consent_version,last_active_at) VALUES(1,2,1)");
  const changes = () => f.sqlite.prepare("SELECT total_changes() n").get().n;
  const before = changes();
  const read = async (path, data) => personal.fetch(new Request("https://personal.internal/" + path, {
    method: "POST", headers: { authorization: "Bearer fixture" }, body: JSON.stringify({ ...data, userId: 1 }),
  }), { ...env, DB: f.db }, {});
  const result = await teacherHomework(env.DB, 1, { ...task, subject: "МАТЕМАТИКА" }, read, null, now);
  assert.equal(result.items.length, 1);
  assert.equal(result.item.group, "8Са");
  assert.equal(changes(), before);
});

test("approved homework can use the bounded browse reserve after re-registration, without borrowing application slots", async t => {
  const { env, post, sql } = setup(t), applicant = 2;
  const f = await personalFixture(["0008_account_privacy.sql"]);
  clearDirectoryCache();
  t.after(() => { f.close(); clearDirectoryCache(); });
  const date = today();
  await installSchedules(f.store, [await sampleSchedule("8Са", date)]);
  const day = new Date().toISOString().slice(0, 10);
  f.sqlite.prepare("INSERT INTO budgets(day,rows_read) VALUES(?,750000)").run(day);
  f.sqlite.exec("INSERT INTO privacy_accounts(user_id,consent_version,last_active_at) VALUES(2,2,1)");
  const original = env.PERSONAL.fetch;
  env.PERSONAL.fetch = (url, opts) => url.endsWith("/directory")
    ? personal.fetch(new Request(url, opts), { ...env, DB: f.db }, {}) : original(url, opts);
  const open = () => post(2, { op: "options" });
  const used = () => f.sqlite.prepare("SELECT json_extract(value,'$.used') n FROM settings WHERE key='directory:reserve'").get()?.n;
  await eraseTeacherData(env.DB, 2);
  assert.equal((await open()).status, 403);
  assert.equal((await post(3, { op: "options", homework: true, userId: applicant })).status, 403);
  assert.equal(used(), undefined);
  sql.prepare("INSERT INTO teacher_settings VALUES('apply:2',?)").run(JSON.stringify({ ...teacher, userId: applicant }));
  const first = await open();
  assert.equal(first.status, 200);
  const [lesson] = first.data.lessons;
  assert.equal(lesson.group, task.group);
  assert.deepEqual(await open(), first);
  const add = { ...task, date, subject: lesson.subject };
  assert.equal((await post(2, { ...add, group: "9Са" })).status, 400);
  const saved = await post(2, add);
  assert.equal(saved.status, 200);
  assert.deepEqual(await post(2, add), saved);
  assert.equal(saved.data.items.length, 1);
  assert.equal(used(), 3);
  clearLessonCache(); clearDirectoryCache();
  f.sqlite.exec("UPDATE settings SET value=json_set(value,'$.used',200) WHERE key='directory:reserve'");
  assert.equal((await open()).status, 503);
  assert.equal(used(), 200);
});

test("empty partial results cannot conceal a directory failure", async t => {
  const { env } = setup(t);
  const empty = async () => Response.json({ ok: true, status: "ready", days: [] });
  const open = read => teacherHomework(env.DB, 1, { op: "options" }, read, null, now);
  assert.deepEqual((await open(empty)).lessons, []);
  await assert.rejects(open(async (_, { botDay }) => {
    if (botDay === task.date) throw new Error("offline");
    return empty();
  }), { status: 503 });
});

test("cold directory read can retry within a single add, never retries a write or a budget denial", async t => {
  const { env } = setup(t);
  let reads = 0;
  const cold = async () => { if (!reads++) throw new Error("read failed"); return directory("8Са"); };
  const result = await teacherHomework(env.DB, 1, task, cold, null, now);
  assert.equal(reads, 4);
  assert.equal(result.items.length, 1);
  const busy = async () => { throw Object.assign(new Error("budget"), { status: 429 }); };
  await assert.rejects(teacherHomework(env.DB, 1, task, busy, null, now), { status: 503 });
});

test("one week survives a timeout, previous week grants only its own subjects, total outage is 503", async t => {
  const { env } = setup(t);
  const run = (input, service) => teacherHomework(env.DB, 1, input, service, null, new Date("2026-12-14T00:29:00Z"));
  const partial = async (_, { botDay }) => {
    if (botDay === "2026-12-07") return directory("8Са");
    throw new DOMException("timeout", "TimeoutError");
  };
  const { item } = await run(task, partial);
  const edit = { op: "edit", id: item.id, date: item.date, text: "№ 22" };
  assert.equal((await run(edit, partial)).item.text, edit.text);
  await assert.rejects(run({ ...task, subject: "Физика" }, partial), { status: 503 });
  for (const input of [task, edit, { op: "options" }])
    await assert.rejects(run(input, async () => { throw Error("offline"); }), { status: 503 });
});

test("only structured lessons of the teacher on a shortened date count without a start", async t => {
  const { env } = setup(t);
  const event = { type: "lesson", assignmentKey: teacher.key, number: 9, subject: "Химия", groups: ["2К"] };
  const lookup = async () => Response.json({ ok: true, status: "ready", days: [
    { date: "2026-12-24", events: [], untimedLessons: [event, { ...event, type: "curator_hour", subject: "Физика" }] },
    { date: "2026-12-25", events: [], untimedLessons: [event] },
  ] });
  const result = await teacherHomework(env.DB, 1, { op: "options" }, lookup, null, now, "fixture");
  assert.deepEqual(result.lessons, [{ date: "2026-12-24", start: null, group: "2К", subject: "Химия" }]);
});

test("curator navigation gives no assignment rights without personal lessons", async t => {
  const { env, sql } = setup(t);
  sql.prepare("UPDATE teacher_settings SET value=? WHERE key='apply:1'").run(JSON.stringify({ ...teacher, curator: "8Са" }));
  const calls = [];
  const run = body => teacherHomework(env.DB, 1, body, async (_, { kind }) => {
    calls.push(kind);
    return directory("7Са");
  }, null, now, "fixture");
  let at = now.getTime();
  t.mock.method(Date, "now", () => at);
  assert.ok((await run({ op: "options" })).lessons.every(l => l.group !== "8Са"));
  await assert.rejects(run(task), { status: 400, message: "lesson" });
  assert.deepEqual(calls, Array(6).fill("teacher"));
  at += 600001;
  await run({ op: "options" });
  assert.deepEqual(calls, Array(9).fill("teacher"));
});

test("one six-second deadline covers concurrent weeks even when a binding ignores cancellation", async t => {
  const { env } = setup(t);
  const controller = new AbortController();
  const timeouts = [];
  t.mock.method(AbortSignal, "timeout", ms => { timeouts.push(ms); return controller.signal; });
  const calls = [];
  const task = teacherHomework(env.DB, 1, { op: "options" }, async (_, data, { signal }) => {
    calls.push(signal);
    if (data.botDay === "2026-12-14") return directory("8Са");
    return new Promise(() => {});
  }, null, now);
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  assert.ok((await task).lessons.length);
  assert.deepEqual(timeouts, [6000]);
  assert.deepEqual(calls, Array(3).fill(controller.signal));
});

test("indexed deletion clears all batches and only paired group copies", async t => {
  const { env, sql } = setup(t);
  const insert = sql.prepare("INSERT INTO teacher_settings VALUES(?,?)");
  for (let i = 0; i < 104; i++) {
    const value = JSON.stringify({ ...task, id: String(i) });
    insert.run("thwt:1:" + i, value);
    insert.run("thw:8СА:" + task.date + ":" + i, value);
  }
  insert.run("thwj:1:8СА:job", "{}");
  insert.run("thwj:10:8СА:job", "{}");
  insert.run("thwt:1:empty", "{}");
  insert.run("thwt:10:empty", "{}");
  await eraseTeacherData(env.DB, 1);
  assert.equal(await teacherApplication(env.DB, 1), null);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM teacher_settings WHERE key>=? AND key<?").get("thw:", "thw;").n, 0);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM teacher_settings WHERE key>=? AND key<?").get("thwt:1:", "thwt:1;").n, 0);
  assert.ok(sql.prepare("SELECT 1 FROM teacher_settings WHERE key=?").get("thwt:10:empty"));
  assert.deepEqual(sql.prepare("SELECT key FROM teacher_settings WHERE key>=? AND key<?").all("thwj:", "thwj;").map(r => r.key), ["thwj:10:8СА:job"]);
});

test("duplicate pending application sends one applicant receipt, escapes markup and leaves approval alone", async t => {
  const { env } = setup(t);
  const messages = [];
  t.mock.method(TelegramClient.prototype, "call", async (method, body) => {
    messages.push({ method, ...body });
  });
  const directory = async kind => kind === "teacher"
    ? [{ id: teacher.key, label: "Иванов <А. А.>" }, { id: "петров|пп", label: "Петров П. П." }]
    : [{ id: "2", label: "2К" }];
  // The client label is ignored: the owner sees the directory name and key.
  const input = { ...teacher, curator: "2к", label: "Кто угодно" };
  await Promise.all([1, 2].map(() => applyTeacher(env, 3, {}, input, directory)));
  assert.equal(messages.length, 2);
  assert.equal(messages[0].chat_id, 1);
  assert.match(messages[0].text, /Иванов &lt;А\. А\.&gt; · куратор 2К\nКлюч в расписании: иванов\|аа/u);
  assert.doesNotMatch(messages[0].text, /Кто угодно/u);
  assert.equal(messages[1].chat_id, 3);
  assert.match(messages[1].text, /Заявка отправлена.*Иванов &lt;А\. А\.&gt;.*Куратор группы 2К.*Статус заявки можно посмотреть в приложении/su);
  await applyTeacher(env, 3, {}, { ...input, curator: null }, directory);
  assert.equal(messages.length, 3);
  assert.match(messages.at(-1).text, /Без кураторской группы/u);
  assert.equal((await applyTeacher(env, 1, {}, input, directory)).item.status, "approved");
  assert.equal(messages.length, 3);
  for (const bad of [{ key: "чужой|xx" }, { curator: "99ZZ" }])
    assert.deepEqual(await applyTeacher(env, 4, {}, { ...input, ...bad }, directory), { ok: false, status: 400 });
  assert.deepEqual(await applyTeacher(env, 4, {}, input), { ok: false, status: 400 });
  assert.deepEqual(await applyTeacher(env, 4, {}, input, async () => { throw new Error("down"); }), { ok: false, status: 503 });
  assert.equal(messages.length, 3);
});

test("the owner approves only the request shown and one account per teacher", async t => {
  const { env } = setup(t);
  const messages = [];
  t.mock.method(TelegramClient.prototype, "call", async (method, body) => { messages.push({ method, ...body }); });
  const directory = async kind => kind === "teacher"
    ? [{ id: "петров|пп", label: "Петров П. П." }, { id: "сидоров|сс", label: "Сидоров С. С." }] : [];
  const owner = Number(env.ADMIN_USER_ID);
  const tap = data => ({ id: "q", data, from: { id: owner }, message: { chat: { id: owner }, message_id: 9 } });
  await applyTeacher(env, 5, {}, { key: "петров|пп" }, directory);
  const shown = messages.find(m => m.chat_id === owner).reply_markup.inline_keyboard[0][0].callback_data;
  // The applicant switches teacher before the owner taps the first message.
  await applyTeacher(env, 5, {}, { key: "сидоров|сс" }, directory);
  assert.match((await decideTeacher(env, tap(shown))).text, /Заявка изменилась/u);
  assert.equal((await teacherApplication(env.DB, 5)).status, "pending");
  assert.match((await decideTeacher(env, tap("tapply:ok:5"))).text, /Заявка изменилась/u);
  assert.equal(messages.filter(m => m.chat_id === owner && m.method === "sendMessage").length, 1);
  const fresh = messages.find(m => m.method === "editMessageText").reply_markup.inline_keyboard[0][0].callback_data;
  assert.equal((await decideTeacher(env, tap(fresh))).text, "Подтверждено");
  assert.equal((await teacherApplication(env.DB, 5)).key, "сидоров|сс");
  assert.equal(applicationView(await teacherApplication(env.DB, 5)).curator, null);
  await applyTeacher(env, 6, {}, { key: "сидоров|сс" }, directory);
  const second = messages.filter(m => m.chat_id === owner).at(-1).reply_markup.inline_keyboard[0][0].callback_data;
  assert.match((await decideTeacher(env, tap(second))).text, /уже есть подтвержденный аккаунт/u);
  assert.equal((await teacherApplication(env.DB, 6)).status, "pending");
});

test("curator requests preserve teacher access, require the owner and can be removed", async t => {
  const { env } = setup(t);
  const sent = [];
  t.mock.method(TelegramClient.prototype, "call", async (method, body) => { if (method === "sendMessage") sent.push(body); });
  const directory = async () => [{ label: "8Са" }, { label: "2К" }];
  const request = (id, curator) => changeCurator(env, id, { op: "curator-request", curator }, directory, null);
  const tap = (data, id = 1) => ({ id: "q", data, from: { id }, message: { chat: { id, type: "private" }, message_id: 9 } });
  const remove = id => changeCurator(env, id, { op: "curator-remove" }, directory, null);
  assert.equal((await request(5, "8Са")).status, 403);
  assert.equal((await request(2, "3К")).status, 400);
  const results = await Promise.all([request(2, "8Са"), request(2, "8Са")]);
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.equal(sent.length, 1);
  assert.deepEqual(applicationView(await teacherApplication(env.DB, 2)), {
    status: "approved", key: teacher.key, label: teacher.label, curator: null,
    curatorRequest: { group: "8Са", status: "pending" },
  });
  const list = await pendingTeachers(env, { from: { id: 1 }, chat: { id: 1, type: "private" }, text: "/applications" });
  assert.match(list.reply_markup.inline_keyboard[0][0].text, /кураторство/u);
  const [yes] = sent[0].reply_markup.inline_keyboard[0];
  assert.equal(await decideTeacher(env, tap(yes.callback_data, 2)), null);
  await decideTeacher(env, tap(yes.callback_data));
  assert.equal((await teacherApplication(env.DB, 2)).curator, "8Са");
  assert.equal((await request(2, "2К")).ok, true);
  const [, no] = sent[1].reply_markup.inline_keyboard[0];
  await decideTeacher(env, tap(no.callback_data));
  assert.equal((await teacherApplication(env.DB, 2)).curator, "8Са");
  assert.equal((await teacherApplication(env.DB, 2)).curatorRequest.status, "rejected");
  // Wait out the retry window, then remove the role while a change is pending.
  const retryAt = Date.now() + 3600000;
  t.mock.method(Date, "now", () => retryAt);
  assert.equal((await request(2, "2К")).ok, true);
  const pending = sent.at(-1).reply_markup.inline_keyboard[0][0].callback_data;
  assert.equal((await teacherApplication(env.DB, 2)).curator, "8Са");
  assert.equal((await remove(2)).ok, true);
  assert.match((await decideTeacher(env, tap(pending))).text, /изменилась/u);
  assert.equal((await teacherApplication(env.DB, 2)).curator, null);
  assert.equal((await teacherApplication(env.DB, 2)).curatorRequest, undefined);
});

test("local D1 with actual storage triggers: 20 per Minsk day, no race, no refund on removal", async t => {
  const mf = new Miniflare(convertV4MiniflareOptions({ name: "teacher-tasks", modules: true,
    script: "export default { fetch() { return new Response('fixture'); } }",
    compatibilityDate: "2026-09-14", d1Databases: { DB: "fixture" } }));
  t.after(() => mf.dispose());
  const d1 = await mf.getD1Database("DB");
  const schema = definition.split("\n").find(line => line.includes("CREATE TABLE IF NOT EXISTS teacher_settings"));
  for (const statement of [schema, ...accounting.split("\n")]) await d1.prepare(statement).run();
  await d1.prepare("INSERT INTO teacher_settings VALUES(?,?)").bind("apply:1", JSON.stringify(teacher)).run();
  const costs = [];
  const db = { prepare: query => d1.prepare(query), batch: async statements => {
    const result = await d1.batch(statements);
    costs.push(result.map(({ meta }) => meta.rows_written));
    return result;
  } };
  const run = (input, clock = now) => teacherHomework(db, 1, input, async () => directory("8Са"), null, clock);
  const first = await run(task);
  assert.equal(first.items.length, 1);
  await run({ op: "edit", id: first.item.id, date: "2026-12-15", text: "Другое" });
  await run({ op: "remove", id: first.item.id });
  for (let i = 0; i < 18; i++) await run({ ...task, text: String(i) });
  const race = await Promise.allSettled([run(task), run({ ...task, text: "different" })]);
  assert.equal(race.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(race.find(r => r.status === "rejected").reason.status, 429);
  assert.equal((await run({ op: "list" })).items.length, 19);
  const tomorrow = new Date("2026-12-14T21:00:00Z");
  const next = await run({ ...task, date: "2026-12-15" }, tomorrow);
  assert.equal(next.items.length, 20);
  await run({ op: "remove", id: next.items.at(-1).id }, tomorrow);
  assert.equal((await run({ op: "list" })).items.length, 19);
  t.diagnostic(JSON.stringify({ add: costs[0], edit: costs[1], removeToday: costs[2], removeOlder: costs.at(-1) }));
});

test("curator with personal lessons can assign tomorrow by abbreviation and store the teacher option", async t => {
  const { env, sql } = setup(t);
  sql.prepare("UPDATE teacher_settings SET value=? WHERE key='apply:1'").run(JSON.stringify({ ...teacher, curator: "8Са" }));
  const full = "Производственное обучение", short = "ПРОИЗВ.ОБУЧ";
  const read = async (_, { kind }) => Response.json({ ok: true, status: "ready", days: [{ date: task.date,
    events: kind === "teacher" ? [
      { type: "lesson", assignmentKey: teacher.key, groups: ["8Са"], start: "08:15", subject: full },
      { type: "lesson", assignmentKey: teacher.key, groups: ["9Са"], start: "10:00", subject: "Физика" },
    ] : [{ type: "lesson", assignmentKey: teacher.key, start: "08:15", subject: "История" }] }] });
  const run = body => teacherHomework(env.DB, 1, body, read, null, now, "fixture");
  const { lessons } = await run({ op: "options" });
  assert.deepEqual(lessons.map(l => [l.group, l.subject]), [["8Са", full], ["9Са", "Физика"]]);
  const input = { ...task, subject: short, date: "2026-12-15" };
  const { item } = await run({ ...input, text: "А\r\nБ\r\r\rВ" });
  assert.equal(item.subject, full);
  assert.equal(item.text, "А\nБ\n\nВ");
  const edit = { op: "edit", id: item.id, date: input.date, text: "Раз\nДва" };
  assert.equal((await run(edit)).item.text, edit.text);
  for (const body of [input, edit]) for (const text of ["x\n".repeat(20) + "x", "x\u0000"])
    await assert.rejects(run({ ...body, text }), { status: 400, message: "text" });
  await assert.rejects(run({ ...input, subject: "История" }), { status: 400, message: "lesson" });
  await assert.rejects(run({ ...input, group: "9Са" }), { status: 400, message: "lesson" });
});

test("a slow directory cannot resurrect a deleted application or notify either party", async t => {
  const { env, post } = setup(t);
  const calls = [];
  t.mock.method(TelegramClient.prototype, "call", async method => calls.push(method));
  const original = env.PERSONAL.fetch;
  env.PERSONAL.fetch = async (target, options) => {
    if (!target.endsWith("/miniapp/directory")) return original(target, options);
    await eraseTeacherData(env.DB, 5);
    return Response.json({ items: [{ id: teacher.key, label: teacher.label }] });
  };
  assert.equal((await post(5, { key: teacher.key }, "teacher")).status, 409);
  assert.equal(await teacherApplication(env.DB, 5), null);
  assert.deepEqual(calls, []);
});

const directoryItems = Array.from({ length: 5 }, (_, i) => ({ id: "test" + i, label: "Учитель " + i }));
const apply = (env, id, index = 0) => applyTeacher(env, id, {}, { key: "test" + index }, async () => directoryItems);
const decision = data => ({ id: "q", data, from: { id: 1 }, message: { chat: { id: 1 }, message_id: 7 } });

test("one owner notice per ten minutes, versioned rejection and atomic competing approvals", async t => {
  const { env } = setup(t);
  const messages = [];
  t.mock.method(TelegramClient.prototype, "call", async (method, body) => { messages.push({ method, ...body }); });
  const start = Date.now();
  t.mock.method(Date, "now", () => start);
  for (let i = 0; i < 5; i++) await apply(env, 3, i);
  const owners = () => messages.filter(m => m.chat_id === 1);
  assert.equal(owners().length, 1);
  const ignore = owners()[0].reply_markup.inline_keyboard[0][1].callback_data;
  for (const data of [ignore, "tapply:no:3"])
    assert.match((await decideTeacher(env, decision(data))).text, /изменилась/u);
  assert.equal(owners().length, 1);
  Date.now.mock.mockImplementation(() => start + 600000);
  await apply(env, 3, 4);
  await apply(env, 4, 4);
  assert.equal(owners().length, 3);
  const [a,b] = owners().slice(1).map(m => m.reply_markup.inline_keyboard[0]);
  const answers = await Promise.all([a,b].map(row => decideTeacher(env, decision(row[0].callback_data))));
  assert.equal(answers.filter(x => x.text === "Подтверждено").length, 1);
  const statuses = await Promise.all([3,4].map(async id => (await teacherApplication(env.DB, id)).status));
  assert.deepEqual(statuses.sort(), ["approved", "pending"]);
  const approved = answers[0].text === "Подтверждено" ? a : b;
  assert.match((await decideTeacher(env, decision(approved[1].callback_data))).text, /изменилась/u);
});

for (const rejected of [true, false]) test("application receipts distinguish rejection from timeout: " + rejected, async t => {
  const { env } = setup(t);
  const calls = [];
  t.mock.method(TelegramClient.prototype, "call", async (method, body) => {
    calls.push(body.chat_id);
    if (calls.length <= 2 || method === "editMessageText" || body.text.includes("Готово"))
      throw Object.assign(Error("test"), { apiRejected: rejected });
  });
  const first = (await apply(env, 3)).item;
  const code = rejected ? "rejected" : "unknown";
  assert.equal(first.owner.result, code);
  assert.equal(first.applicantResult, code);
  await apply(env, 3);
  assert.deepEqual(calls, rejected ? [1,3,1,3] : [1,3]);
  const ok = decision("tapply:ok:3:" + applicationVersion(first));
  await decideTeacher(env, ok);
  await decideTeacher(env, ok);
  assert.equal(calls.filter(id => id === 3).length, rejected ? 3 : 2);
  const saved = await teacherApplication(env.DB, 3);
  assert.equal(saved.approvalResult, code);
  assert.equal(saved.decisionResult, code);
});

test("owner can reopen hidden requests and reject only the displayed version, notifying the applicant once", async t => {
  const { env, sql, post } = setup(t);
  const calls = [];
  t.mock.method(TelegramClient.prototype, "call", async (method, body) => calls.push({ method, ...body }));
  const command = { text: "/applications", from: { id: 1 }, chat: { type: "private", id: 1 } };
  assert.equal(await pendingTeachers(env, { ...command, from: { id: 2 }, chat: { id: 2, type: "private" } }), null);
  assert.equal(await pendingTeachers(env, { ...command, chat: { type: "group", id: 1 } }), null);
  sql.exec("CREATE TABLE runtime_locks(name TEXT PRIMARY KEY,owner TEXT,locked_until INTEGER)");
  env.TELEGRAM_WEBHOOK_SECRET = "fixture";
  const batch = env.DB.batch;
  env.DB.batch = queries => queries[0].query.includes("runtime_locks")
    ? [{ meta: { changes: 1 } }, { meta: { changes: 1 }, results: [{ accepted: 1 }] }] : batch(queries);
  const response = await main.fetch(new Request("https://example.invalid/telegram/webhook", {
    method: "POST", headers: { "x-telegram-bot-api-secret-token": "fixture" },
    body: JSON.stringify({ update_id: 1, message: command })
  }), env, {});
  const page = await response.json();
  assert.equal(page.method, "sendMessage");
  const view = page.reply_markup.inline_keyboard[0][0].callback_data;
  assert.equal(view, "tapply:view:5");
  await decideTeacher(env, decision(view));
  const buttons = calls.at(-1).reply_markup.inline_keyboard[0];
  assert.equal(buttons[1].text, "Отказать");
  const reject = buttons[1].callback_data;
  await decideTeacher(env, decision(reject.replace(":reject:", ":no:")));
  assert.equal((await teacherApplication(env.DB, 5)).status, "pending");
  const results = await Promise.all([reject, reject].map(code => decideTeacher(env, decision(code))));
  assert.equal(results.filter(r => r.text === "В заявке отказано").length, 1);
  assert.match((await decideTeacher(env, decision(buttons[0].callback_data))).text, /изменилась/u);
  const sent = calls.filter(c => c.method === "sendMessage");
  assert.deepEqual(sent.map(c => c.chat_id), [5]);
  assert.match(sent[0].text, /Заявку не подтвердили.*\n.*href="https:\/\/t\.me\//u);
  assert.equal((await teacherApplication(env.DB, 5)).rejectionResult, "sent");
  const item = await teacherApplication(env.DB, 5);
  assert.equal(item.status, "rejected");
  assert.ok(Date.parse(item.rejectedAt));
  assert.equal((await pendingTeachers(env, command)).reply_markup, undefined);
  assert.equal((await post(5, {}, "bootstrap")).data.teacher.status, "rejected");
  assert.equal((await post(5, task)).status, 403);
  await eraseTeacherData(env.DB, 5);
  assert.equal(await teacherApplication(env.DB, 5), null);
  assert.equal((await applyTeacher(env, 5, {}, { key: "test0", retryVersion: applicationVersion(item) },
    async () => directoryItems)).status, 409);
});

test("a lost rejection receipt never triggers a second notification", async t => {
  const { env } = setup(t);
  const calls = [];
  t.mock.method(TelegramClient.prototype, "call", async (method, body) => {
    if (method === "sendMessage") { calls.push(body.chat_id); throw Error("timeout"); }
  });
  const tap = decision("tapply:reject:5:" + applicationVersion(await teacherApplication(env.DB, 5)));
  await decideTeacher(env, tap);
  await decideTeacher(env, tap);
  assert.equal((await teacherApplication(env.DB, 5)).rejectionResult, "unknown");
  assert.deepEqual(calls, [5]);
});

test("resubmission requires the rejection version and respects the owner notification window", async t => {
  const { env } = setup(t);
  const calls = [];
  t.mock.method(TelegramClient.prototype, "call", async (method, body) => calls.push({ method, ...body }));
  const first = (await apply(env, 3)).item;
  const reject = calls[0].reply_markup.inline_keyboard[0][1].callback_data;
  await decideTeacher(env, decision(reject));
  const view = applicationView(await teacherApplication(env.DB, 3));
  assert.equal((await apply(env, 3)).status, 409);
  const retry = () => applyTeacher(env, 3, {}, { key: first.key, retryVersion: view.retryVersion }, async () => directoryItems);
  assert.equal((await retry()).status, 429);
  t.mock.method(Date, "now", () => view.retryAfter);
  const next = (await retry()).item;
  assert.equal(next.status, "pending");
  assert.notEqual(applicationVersion(next), view.retryVersion);
  assert.equal(next.rejectedAt, undefined);
  assert.equal((await retry()).status, 409);
  assert.match((await decideTeacher(env, decision(reject))).text, /изменилась/u);
  assert.equal(calls.filter(c => c.method === "sendMessage" && c.chat_id === 1).length, 2);
});

test("owner can page through pending requests and approve a previously hidden one", async t => {
  const { env, sql } = setup(t);
  const calls = [];
  t.mock.method(TelegramClient.prototype, "call", async (method, body) => calls.push({ method, ...body }));
  for (let id = 10; id < 20; id++) sql.prepare("INSERT INTO teacher_settings VALUES(?,?)").run("apply:" + id,
    JSON.stringify({ userId: id, status: "pending", key: "key" + id, label: "Name", decisionResult: "sent" }));
  const page = await pendingTeachers(env, { from: { id: 1 }, chat: { type: "private", id: 1 }, text: "/applications" });
  const next = page.reply_markup.inline_keyboard.at(-1)[0].callback_data;
  assert.match(next, /^tapply:list:/);
  await decideTeacher(env, decision(next));
  const rows = calls.at(-1).reply_markup.inline_keyboard;
  assert.equal(rows.length, 3);
  await decideTeacher(env, decision(rows[0][0].callback_data));
  const ok = calls.at(-1).reply_markup.inline_keyboard[0][0].callback_data;
  assert.equal((await decideTeacher(env, decision(ok))).text, "Подтверждено");
  assert.equal((await teacherApplication(env.DB, 18)).status, "approved");
});

test("assignment identity resolves unique shorthand only and checks corrected publications on add and edit", async t => {
  const { env, sql } = setup(t);
  const f = await personalFixture(["0008_account_privacy.sql"]);
  clearDirectoryCache();
  t.after(() => { f.close(); clearDirectoryCache(); });
  f.sqlite.exec("INSERT INTO privacy_accounts(user_id,consent_version,last_active_at) VALUES(1,2,1)");
  const read = (path, body) => personal.fetch(new Request("https://personal.internal/" + path, {
    method: "POST", headers: { authorization: "Bearer fixture" }, body: JSON.stringify({ ...body, userId: 1 }),
  }), { ...env, DB: f.db }, {});
  const run = (input, service = read) => teacherHomework(env.DB, 1, input, service, null, now, "corrections");
  const lesson = await sampleSchedule("8Са", task.date);
  const publish = async (group, date, name, generation) => {
    const sample = await sampleSchedule(group, date);
    const payload = JSON.stringify(sample).replaceAll("Иванов А.А.", name);
    assert.ok(payload.includes(name));
    await installSchedules(f.store, [JSON.parse(payload)], { id: String(generation).repeat(64), generation });
  };
  await publish("8Са", lesson.date, "Иванов А", 1);
  const open = { op: "options" };
  assert.equal((await run(open)).lessons[0].group, "8Са");
  const saved = await run(task);
  const edit = { op: "edit", id: saved.item.id, date: task.date, text: "New" };
  const other = sql.prepare("UPDATE teacher_settings SET value=? WHERE key='apply:2'");
  other.run(JSON.stringify({ ...teacher, key: "иванов|аб" }));
  assert.deepEqual((await run(open)).lessons, []);
  assert.equal((await run({ ...open, group: task.group })).ambiguous, true);
  assert.equal((await run({ ...open, group: "9Са" })).ambiguous, undefined);
  assert.equal((await run({ ...open, group: task.group, subject: "Физика" })).ambiguous, undefined);
  await assert.rejects(run(edit), { status: 400, message: "ambiguous" });
  other.run(JSON.stringify({ ...teacher, status: "pending", key: "иванов|аб" }));
  assert.equal((await run(open)).lessons.length, 1);
  const failed = async () => { throw new Error("offline"); };
  for (const action of [edit, task]) await assert.rejects(run(action, failed), { status: 503 });
  await publish("9Са", "2026-12-07", "Иванов А Б", 2);
  for (const action of [edit, task]) await assert.rejects(run(action), { status: 400, message: "ambiguous" });
  await publish("8Са", task.date, "Иванов А А", 3);
  assert.equal((await run(edit)).item.text, edit.text);
  other.run(JSON.stringify({ ...teacher, key: "иванов|а" }));
  const shortOwner = input => teacherHomework(env.DB, 2, input, read, null, now, "corrections");
  assert.deepEqual((await shortOwner(open)).lessons, []);
  await assert.rejects(shortOwner(task), { status: 400, message: "ambiguous" });
  assert.equal((await run(edit)).item.subject, saved.item.subject);
  await publish("8Са", task.date, "Петров В В", 4);
  for (const action of [edit, task]) await assert.rejects(run(action), { status: 400, message: "lesson" });
  await publish("8Са", task.date, "Иванов А А", 5);
  sql.prepare("UPDATE teacher_settings SET value=? WHERE key='apply:1'").run(JSON.stringify({ ...teacher, key: "иванов|а" }));
  await assert.rejects(run(task), { status: 400, message: "ambiguous" });
  sql.prepare("UPDATE teacher_settings SET value=? WHERE key='apply:1'").run(JSON.stringify(teacher));
  await assert.rejects(run({ ...task, text: "Late" }, async (...args) => {
    sql.exec("DELETE FROM teacher_settings WHERE key='apply:1'");
    return read(...args);
  }), { status: 403 });
  await assert.rejects(run(task), { status: 403 });
});

test("a cached curator hour expires at the Minsk start minute", async t => {
  const { env, sql } = setup(t);
  sql.prepare("UPDATE teacher_settings SET value=? WHERE key='apply:1'").run(JSON.stringify({ ...teacher, curator: "8Са" }));
  let calls = 0;
  const open = clock => teacherHomework(env.DB, 1, { op: "options" }, async (_, args) => {
    calls++;
    return Response.json({ ok: true, status: "ready", days: [], periods: args.homeworkGroup
      ? [{ date: task.date, hour: "curator_hour", start: "14:35" }] : [] });
  }, null, new Date(task.date + "T" + clock + ":00+03:00"), "period-cache");
  assert.equal((await open("14:34")).lessons.length, 1);
  assert.equal((await open("14:35")).lessons.length, 0);
  assert.equal(calls, 3);
});
