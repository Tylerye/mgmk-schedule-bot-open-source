import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import personal from "../personal/worker.js";
import { assignmentMessage, authorCopy, dispatchTeacherBatch } from "../cloudflare/teacher-batch.js";
import { teacherHomework } from "../cloudflare/teacher-homework.js";
import { TelegramClient } from "../src/telegram.js";
import { audience, noticeRecipients, rememberPreview } from "../src/personal/teacher-notices.js";
import { homeworkScreen } from "../src/personal/homework.js";
import { collectPersonalUpdate } from "../src/personal/update.js";
import { pruneTeacherIndexes } from "../src/personal/retention.js";
import { previewAllowed } from "../src/personal/miniapp-access.js";
import { personalFixture } from "./helpers/personal-fixture.js";

const item = { id: "2026-12-14:1797285555555:12345678-1234-1234-1234-123456789abc", teacher: "Тест А. А.",
  group: "8Са", subject: "МАТЕМАТИКА", date: "2026-12-15", text: "№ 13 < 16\nА & Б" };
const config = { PERSONAL_SHARED_SECRET: "fixture", PERSONAL_MINIAPP: "all", MINIAPP_URL: "https://example.invalid/app/",
  PERSONAL_BRANDED_MENU: "true", PERSONAL_USER_LEASE: "true", ADMIN_USER_ID: "7", MINIAPP_PREVIEW: "owner,test_student,9,10,11,12" };

test("only eligible accounts in this group receive an alert, mapping follows the verified username", async t => {
  const f = await personalFixture(["0008_account_privacy.sql"]);
  t.after(() => f.close());
  f.sqlite.exec("INSERT INTO users(user_id, group_id) VALUES(7,'8СА'),(8,'8СБА'),(9,'9СА'),(10,'8СА'),(11,'8СА'),(12,'8СА'),(13,'8СА');"
    + "INSERT INTO privacy_accounts(user_id,last_active_at,deleting) VALUES(8,0,0),(12,0,1),(13,0,0)");
  f.sqlite.prepare("UPDATE users SET paused=1 WHERE user_id=?").run(10);
  f.sqlite.prepare("UPDATE users SET blocked=1 WHERE user_id=?").run(11);
  await rememberPreview(f.store, config, 8, "Test_Student");
  assert.deepEqual(await noticeRecipients(f.store, config, 14, item.group), []);
  const plans = [];
  const checked = { all(query, ...args) {
    plans.push(...f.sqlite.prepare("EXPLAIN QUERY PLAN " + query).all(...args).map(row => row.detail));
    return f.store.all(query, ...args);
  } };
  assert.deepEqual((await noticeRecipients(checked, config, 7, item.group)).map(r => r.user_id), [8]);
  assert.match(plans.join("\n"), /SEARCH users USING INTEGER PRIMARY KEY/u);
  assert.match(plans.join("\n"), /SEARCH privacy_accounts USING INTEGER PRIMARY KEY/u);
  assert.doesNotMatch(plans.join("\n"), /users_due|SCAN (users|operations|jobs)\b/u);
  await rememberPreview(f.store, config, 13, "Test_Student");
  assert.deepEqual((await noticeRecipients(f.store, config, 7, item.group)).map(r => r.user_id), [13]);
  assert.deepEqual(await audience(f.store, { ...config, MINIAPP_PREVIEW: "off" }), []);
  const everyone = { ...config, MINIAPP_PREVIEW: "all" };
  assert.equal(previewAllowed("all", 14), true);
  for (const id of [0, -1, 1.5, "14", NaN]) assert.equal(previewAllowed("all", id), false);
  await rememberPreview({ run: () => assert.fail("unexpected slot") }, everyone, 8, "Test_Student");
  f.sqlite.exec("INSERT INTO users(user_id, group_id) VALUES(14,'8-Сба'),(15,'8Са')");
  f.sqlite.prepare("INSERT INTO catalog(id,payload) VALUES(?,?)").run("8СБА", JSON.stringify({sourceLabels:["8-Сба","9СА"]}));
  plans.length = 0;
  const recipients = await noticeRecipients(checked, everyone, 7, item.group);
  assert.deepEqual(recipients.map(r => r.user_id).sort((a,b) => a-b), [8,13,14,15]);
  assert.match(plans.join(" "), /SEARCH users USING INDEX users_group_active/u);
  assert.doesNotMatch(plans.join(" "), /SCAN users/u);
  assert.deepEqual((await noticeRecipients(f.store, config, 7, item.group)).map(r => r.user_id), [13]);
});

test("teacher indexes expire by indexed range after 14 days, preserving the weekly plan", async t => {
  const f = await personalFixture();
  t.after(() => f.close());
  for (const suffix of ["2026-11-29","2026-11-30","plan"])
    f.sqlite.prepare("INSERT INTO settings(key,value) VALUES(?, '{}')").run("teacher-index:" + suffix);
  const [sql, ...args] = pruneTeacherIndexes(Date.parse("2026-12-13T21:05:00Z"));
  assert.match(f.sqlite.prepare("EXPLAIN QUERY PLAN " + sql).all(...args)[0].detail, /SEARCH settings USING (?:COVERING )?INDEX/u);
  assert.equal(f.sqlite.prepare(sql).run(...args).changes, 1);
  assert.equal(f.sqlite.prepare("SELECT value FROM settings WHERE key='teacher-index:2026-11-29'").get(), undefined);
});

test("teacher homework button is conditional and its paginated callback is accepted", async t => {
  const f = await personalFixture();
  t.after(() => f.close());
  const user = { user_id: 42, group_id: "8СА", language: "ru" };
  const page = (action, items) => homeworkScreen(f.store, user, { action }, new Date(), true, [], null, new Set(),
    items && (async () => items));
  for (const items of [[], null]) assert.doesNotMatch(JSON.stringify(await page("hw", items)), /От преподавателей/u);
  const picker = await page("hw", [item]);
  const button = picker.keyboard.inline_keyboard.flat().find(b => b.text === "От преподавателей");
  assert.ok(button.icon_custom_emoji_id);
  const update = collectPersonalUpdate({ update_id: 20, callback_query: { id: "tap", from: { id: 8 },
    data: button.callback_data, message: { chat: { id: 8, type: "private" }, message_id: 7 } } }, 1);
  assert.equal(update.action, "hw:teachers:0");
  const list = await page(update.action, [item, ...Array(5).fill({ ...item, text: "a".repeat(1000) })]);
  assert.match(list.text, /<b>Новое ДЗ: Математика<\/b>\nСрок: вт, 15 декабря\nПреподаватель: Тест А\.А\.\n<blockquote>№ 13 &lt; 16\nА &amp; Б<\/blockquote>/u);
  assert.ok(list.keyboard.inline_keyboard.flat().some(b => b.callback_data === "personal:hw:teachers:1"));
  assert.doesNotMatch((await page(update.action, null)).text, /Тест А/u);
});

test("D1 teacher batch delivery to 30 students with open access", async t => {
  const mf = new Miniflare(convertV4MiniflareOptions({ name: "teacher-notices", modules: true,
    script: "export default { fetch() { return new Response('fixture'); } }",
    compatibilityDate: "2026-09-14", d1Databases: { DB: "fixture", MAIN: "main" } }));
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  for (const file of (await readdir("personal/migrations")).filter(name => name.endsWith(".sql")).sort()) {
    const sql = (await readFile("personal/migrations/" + file, "utf8")).replace(/--[^\n]*/gu, "").replace(/;\s*END;/giu, "__END__;");
    for (const part of sql.split(";")) if (part.trim()) await db.prepare(part.replaceAll("__END__", "; END;")).run();
  }
  const main = await mf.getD1Database("MAIN");
  const schema = (await readFile("migrations/0008_teachers.sql", "utf8")).split("\n").find(l => l.includes("CREATE TABLE IF NOT EXISTS teacher_settings"));
  const accounting = (await readFile("migrations/0010_security_accounting.sql", "utf8"))
    .split("\n").filter(l => l.includes("teacher_settings") || l.startsWith("CREATE TABLE IF NOT EXISTS security_storage_counts"));
  for (const statement of [schema, ...accounting]) await main.prepare(statement).run();
  await main.prepare("INSERT INTO teacher_settings VALUES('apply:7',?)").bind(JSON.stringify({
    status: "approved", key: "test", label: item.teacher })).run();
  const ids = Array.from({ length: 30 }, (_, i) => 100 + i);
  await db.batch(ids.map(id => db.prepare("INSERT INTO users(user_id, group_id) VALUES(?,'8СА')").bind(id)));
  let totals, failAt;
  const reset = () => { totals = { read: 0, written: 0, personalRead: 0 }; };
  const meter = database => {
    const measure = r => {
      totals.read += r.meta.rows_read;
      totals.written += r.meta.rows_written;
      if (database === db) {
        totals.personalRead += r.meta.rows_read;
        assert.equal(r.meta.rows_written, 0);
      }
      return r;
    };
    return { prepare(query) { return { bind(...args) {
      const stmt = database.prepare(query).bind(...args);
      const all = async () => measure(await stmt.all());
      return { stmt, all, first: async () => (await all()).results[0], run: async () => {
        if (failAt && query.startsWith("UPDATE teacher_settings") && --failAt === 0) throw Error("crash");
        return measure(await stmt.run());
      } };
    } }; }, batch: async statements => (await database.batch(statements.map(s => s.stmt))).map(measure) };
  };
  const sent = [], copies = [];
  let ambiguous = false;
  let reject;
  t.mock.method(TelegramClient.prototype, "call", async (method, body) => {
    assert.ok(["sendMessage", "editMessageText"].includes(method));
    if (body.chat_id === 7) {
      copies.push(body);
      if (ambiguous) throw Error("timeout");
      return { message_id: 1 };
    }
    if (reject === body.chat_id) {
      reject = null;
      throw Object.assign(Error("limit"), { errorCode: 429, parameters: { retry_after: 90 } });
    }
    sent.push(body);
    return { message_id: 41 };
  });
  const env = { ...config, MINIAPP_PREVIEW: "all", DB: meter(main), BOT_TOKEN: "999:fixture",
    PERSONAL: { fetch: (url, opts) => personal.fetch(new Request(url, opts), { ...env, DB: meter(db) }, {}) } };
  let now = Date.parse("2026-12-14T06:00:00Z");
  const run = () => dispatchTeacherBatch(env, { clock: () => now, wait: ms => { now += ms; } });
  const call = async input => {
    let receipt;
    const result = await teacherHomework(env.DB, 7, input, async () => Response.json({
    ok: true, status: "ready", days: [{ date: item.date, events: [
      { type: "lesson", assignmentKey: "test", start: "08:15", groups: [item.group], subject: item.subject }] }],
  }), null, new Date(now), undefined, (task, key) => { receipt = authorCopy(env, 7, task, key); });
    await receipt;
    return result;
  };
  const add = text => call({ group: item.group, subject: item.subject, date: item.date, op: "add", text });
  const report = name => t.diagnostic(name + " " + JSON.stringify({ ...totals, sends: sent.length }));
  reset();
  const first = await add(item.text);
  const create = { ...totals };
  report("create only");
  reset();
  assert.equal((await add(item.text)).item.id, first.item.id);
  assert.equal(sent.length, 0);
  assert.equal(totals.written, 0);
  report("duplicate add");
  totals = create;
  const specific = id => dispatchTeacherBatch(env, { clock: () => now, wait: ms => { now += ms; },
    target: { author: 7, groupKey: "8СА", id } });
  await Promise.all([specific(first.item.id), run(), specific(first.item.id)]);
  await run();
  report("single");
  assert.equal(totals.written, 14);
  assert.deepEqual(sent.map(s => s.chat_id), ids);
  assert.match(sent[0].text, /<b>Новое ДЗ: Математика<\/b>\nСрок: вт, 15 декабря\nПреподаватель: Тест А\.А\.\n<blockquote>№ 13 &lt; 16\nА &amp; Б<\/blockquote>/u);
  assert.equal(copies.length, 1);
  assert.equal(copies[0].text, sent[0].text + "\nОтправлено группе 8Са");
  assert.equal(sent[0].reply_markup.inline_keyboard[0][0].web_app.url, config.MINIAPP_URL);
  sent.length = 0;
  reset();
  await run();
  report("repeat tick");
  assert.equal(sent.length + totals.written, 0);
  reset();
  assert.deepEqual((await call({ op: "add", id: first.item.id })).item, first.item);
  assert.equal(totals.written, 0);
  reset();
  // Reset only the virtual fixture, so both comparisons start cold.
  await main.prepare("DELETE FROM teacher_settings WHERE key>=? AND key<?").bind("thw:", "thwu").run();
  const one = await add("alpha");
  const two = await add("beta");
  await specific(two.item.id);
  assert.equal(sent.length, 30);
  assert.ok(sent.every(s => s.text.includes("beta") && !s.text.includes("alpha")));
  await specific(one.item.id);
  await run();
  assert.equal(sent.length, 60);
  assert.ok(sent.slice(30).every(s => s.text.includes("alpha")));
  sent.length = 0;
  reset();
  await add("crash");
  now += 180000;
  failAt = 3;
  await assert.rejects(run(), /crash/u);
  assert.equal(sent.length, 20);
  await run();
  assert.equal(sent.length, 20);
  now += 61000;
  await run();
  report("crash before second checkpoint + busy tick + recovery");
  assert.deepEqual(sent.map(s => s.chat_id), ids);
  sent.length = 0;
  reset();
  await add("second crash");
  now += 180000;
  for (const fail of [3, 2]) {
    failAt = fail;
    await assert.rejects(run(), /crash/u);
    now += 61000;
  }
  await run();
  report("two crashes + recovery");
  assert.deepEqual(sent.map(s => s.chat_id), ids);
  sent.length = 0;
  reset();
  await add("warm");
  now += 180000;
  await run();
  report("single reused");
  assert.equal(totals.written, 14);
  sent.length = 0;
  reset();
  const [changed, duplicate] = await Promise.all([add("old"), add("old")]);
  assert.equal(changed.item.id, duplicate.item.id);
  const removed = await add("deleted");
  await call({ op: "edit", id: changed.item.id, date: item.date, text: "latest" });
  await call({ op: "remove", id: removed.item.id });
  now += 180000;
  await specific(removed.item.id);
  reject = 105;
  await run();
  assert.equal(sent.length, 5);
  now += 89000;
  await run();
  assert.equal(sent.length, 5);
  await db.prepare("UPDATE users SET sound=0 WHERE user_id=?").bind(110).run();
  await db.prepare("UPDATE users SET paused=1 WHERE user_id=?").bind(111).run();
  now += 1000;
  await Promise.all([run(), run()]);
  assert.deepEqual(sent.map(s => s.chat_id), ids.filter(id => id !== 111));
  assert.equal(sent.find(s => s.chat_id === 110).disable_notification, true);
  assert.ok(sent.filter(s => s.chat_id !== 110).every(s => s.disable_notification === false));
  assert.ok(sent.every(s => s.text.includes("latest") && !/deleted|old/u.test(s.text)));
  const job = JSON.parse((await main.prepare("SELECT value FROM teacher_settings WHERE key>=? AND key<? AND json_extract(value,'$.ids[0]')=?").bind("thwj:", "thwj;", changed.item.id).first()).value);
  assert.equal(job.recipients.filter(r => r.status === "skip").length, 1);
  assert.equal(job.done, true);
  assert.equal(job.copies[changed.item.id], "sent");
  // An edit after delivery changes the same cards to the latest text.
  sent.length = 0;
  const copiesBefore = copies.length;
  await call({ op: "edit", id: changed.item.id, date: item.date, text: "fixed" });
  await call({ op: "edit", id: changed.item.id, date: item.date, text: "fixed twice" });
  for (let tick = 0; tick < 4; tick++) { now += 61000; await run(); }
  assert.deepEqual(sent.map(s => s.chat_id), ids.filter(id => id !== 111));
  assert.ok(sent.every(s => s.message_id === 41 && /<b>ДЗ изменено: Математика<\/b>/u.test(s.text) && s.text.includes("fixed twice")));
  assert.equal(sent[0].reply_markup.inline_keyboard[0][0].web_app.url, config.MINIAPP_URL);
  assert.equal(copies.length, copiesBefore);
  sent.length = 0;
  await call({ op: "edit", id: changed.item.id, date: item.date, text: "fixed twice" });
  now += 61000; await run();
  assert.equal(sent.length, 0, "an unchanged save sends nothing");
  env.TEACHER_HOMEWORK_CHANGE_NOTICES = "true";
  await call({ op: "remove", id: changed.item.id });
  for (let tick = 0; tick < 4; tick++) { now += 61000; await run(); }
  assert.equal(sent.filter(s => s.message_id === 41).length, 29);
  assert.equal(sent.filter(s => !s.message_id).length, 29);
  assert.ok(sent.every(s => s.text.includes("удалено") && !s.text.includes("fixed twice")));
  ambiguous = true;
  const before = copies.length;
  await add("uncertain");
  await add("uncertain");
  assert.equal(copies.length, before + 1);
});

for (const editing of [false, true]) test("latest correction during " + (editing ? "edit" : "initial") + " broadcast", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const { sqliteAdapter } = await import("./helpers/sqlite-adapter.js");
  const { editStatement, batchStatement } = await import("../cloudflare/teacher-batch.js");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE teacher_settings(key TEXT PRIMARY KEY,value TEXT);");
  db.prepare("INSERT INTO teacher_settings VALUES('apply:7',?)").run(JSON.stringify({ status: "approved" }));
  let now = 100000;
  const users = Array.from({ length: 14 }, (_, i) => ({ user_id: 100 + i }));
  const env = { ...config, DB: sqliteAdapter(db), BOT_TOKEN: "99:fixture",
    PERSONAL: { fetch: async () => Response.json({ users, nextAt: 0 }) } };
  const save = text => {
    const task = { ...item, text };
    db.prepare("INSERT OR REPLACE INTO teacher_settings VALUES(?,?)").run("thwt:7:" + item.id, JSON.stringify(task));
    (text === "initial" ? batchStatement : editStatement)(env.DB, 7, "8СА", task, now).run();
  };
  const run = () => dispatchTeacherBatch(env, { clock: () => now, wait: ms => { now += ms; } });
  const calls = [];
  let change = !editing;
  t.mock.method(TelegramClient.prototype, "call", async (_, body) => {
    calls.push(body);
    if (change && body.chat_id === 101) {
      change = false;
      save("latest");
      await run();
    }
    if (body.chat_id === 100 && !body.text.includes("latest")) throw Error("timeout");
    return { message_id: body.chat_id };
  });
  save("initial");
  if (editing) {
    await run();
    calls.length = 0;
    save("intermediate");
    change = true;
  }
  for (let i = 0; i < 4; i++) { await run(); now += 61000; }
  for (const { user_id } of users) {
    const messages = calls.filter(b => b.chat_id === user_id);
    if (editing && user_id === 100) {
      assert.equal(messages.length, 0, "a timed-out initial send has no editable message ID");
      continue;
    }
    assert.equal(messages.length, user_id === 101 ? 2 : 1);
    if (user_id !== 100) assert.match(messages.at(-1).text, /latest/u);
    assert.match(messages[0].text, editing ? /ДЗ изменено/u : /Новое ДЗ/u);
    if (messages.length === 2) assert.match(messages[1].text, /ДЗ изменено/u);
  }
});

test("period notices retain date, room and teacher across languages and mixed batches", () => {
  const hour = { ...item, hour: "information_hour", room: "205" };
  const tutor = { ...hour, hour: "curator_hour" };
  for (const en of [false, true]) for (const edited of [false, true]) {
    const user = { language: en ? "en" : "ru" };
    for (const tasks of [[hour], [tutor, hour], [item, hour], [hour, item]]) {
      const msg = assignmentMessage(config, user, tasks, edited);
      assert.equal(msg.reply_markup.inline_keyboard[0][0].web_app.url, config.MINIAPP_URL);
      const blocks = msg.text.split("\n\n");
      for (const [i, task] of tasks.entries()) {
        const block = blocks[i];
        if (task.hour) {
          assert.match(block, en ? /Date: / : /Дата: /);
          assert.match(block, en ? /Room 205/ : /Кабинет 205/);
          assert.doesNotMatch(block, /ДЗ|homework|Срок:|Due:/iu);
          if (edited) assert.match(block, /обновление|updated/u);
        } else assert.match(block, en ? /Due: / : /Срок: /);
      }
    }
  }
});
