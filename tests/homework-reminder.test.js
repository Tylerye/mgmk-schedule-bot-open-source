import test from "node:test";
import worker from "../personal/worker.js";
import assert from "node:assert/strict";
import { personalFixture } from "./helpers/personal-fixture.js";
import * as reminders from "../src/personal/homework-reminder.js";
import { settingsKeyboard } from "../src/personal/view.js";

const now = new Date("2026-12-14T16:00:09Z");
const env = { PERSONAL_BRANDED_MENU: "true", PERSONAL_HOMEWORK_REMINDERS: "owner", ADMIN_USER_ID: "100", PERSONAL_MINIAPP: "all",
  MINIAPP_URL: "https://example.invalid/app/" };
const task = { id: 1, date: "2026-12-15", group: "1A", subject: "Физика", text: "§ 2" };

test("the chat setting appears for a non-owner when reminders are open to everyone", () => {
  const user = { user_id: 200, group_id: "1A", language: "ru" };
  const render = config => settingsKeyboard(user, true, "keep",
    reminders.reminderAllowed(config, user.user_id) ? true : undefined).inline_keyboard.flat();
  assert.ok(!render(env).some(b => b.callback_data.startsWith("personal:remind:")));
  const button = render({ ...env, PERSONAL_HOMEWORK_REMINDERS: "all" }).find(b => b.callback_data === "personal:remind:off");
  assert.match(button.text, /Напоминать о ДЗ/u);
  assert.ok(button.icon_custom_emoji_id);
});

test("each Cron from 19:00 through 19:29 Minsk starts a homework pass", async () => {
  for (const [minute, expected] of [[-1,0],[0,1],[1,1],[5,1],[29,1],[30,0],[59,0],[60,0]]) {
    const pending = [], paths = [];
    const SELF = { async fetch(url) { paths.push(new URL(url).pathname); return Response.json({}); } };
    await worker.scheduled({ scheduledTime: now.getTime() + minute * 60000 }, { ...env, SELF },
      { waitUntil: promise => pending.push(promise) });
    await Promise.all(pending);
    assert.equal(paths.filter(path => path === "/tick/homework").length, expected);
  }
});

async function setup(t, items = [task], extra = {}) {
  const { store, sqlite, close } = await personalFixture(["0005_partial_queue_indexes.sql","0008_account_privacy.sql"]);
  t.after(close);
  sqlite.exec("INSERT INTO users(user_id, group_id, sound) VALUES(100, '1A', 0), (200, '1A', 1)");
  for (const id of [100,200]) await store.setSetting("homework:" + id, { items, ...extra });
  const calls = [];
  const client = { async call(method, body) { calls.push({ method, body }); return { message_id: 7 }; } };
  const send = () => reminders.sendReminder(store, client, env, 100, now);
  const candidates = (config = env, at = now) => reminders.reminderCandidates(store, config, at);
  return { store, sqlite, calls, client, send, candidates, changes: () => sqlite.prepare("SELECT total_changes() n").get().n };
}

for (const [name, items, extra, sql] of [
  ["off", [task], { remind: false }],
  ["no homework", []],
  ["done", [{ ...task, done: true }]],
  ["paused", [task], {}, "UPDATE users SET paused=1"],
  ["blocked", [task], {}, "UPDATE users SET blocked=1"],
  ["group changed", [task], {}, "UPDATE users SET group_id='2B'"],
  ["deleted after selection", [task], {}, "DELETE FROM settings WHERE key='homework:100'"],
  ["moved after selection", [task], {}, "UPDATE settings SET value=json_set(value,'$.items[0].date','2026-12-16') WHERE key='homework:100'"],
]) test("reminder skips " + name + " without a write", async t => {
  const { sqlite, send, candidates, calls, changes } = await setup(t, items, extra);
  if (sql) sqlite.exec(sql);
  const before = changes();
  assert.deepEqual(await candidates(), []);
  await send();
  assert.equal(changes(), before);
  assert.equal(calls.length, 0);
  // Restore a due task before the next attempt. A skipped run must not consume the date.
  sqlite.exec("UPDATE users SET group_id='1A',paused=0,blocked=0 WHERE user_id=100");
  sqlite.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('homework:100',?)").run(JSON.stringify({ items: [task] }));
  await send();
  assert.equal(calls.length, 1);
});

test("default on, owner pilot, Minsk time, no PDF, silent setting and repeated Cron", async t => {
  const { candidates, send, calls, changes } = await setup(t);
  assert.deepEqual(await candidates(), [100]);
  assert.deepEqual(await candidates({ ...env, PERSONAL_HOMEWORK_REMINDERS: "all" }), [100,200]);
  for (const hour of [15,17,18]) assert.deepEqual(await candidates(env, new Date(now.getTime() + (hour-16)*3600000)), []);
  await send();
  const after = changes();
  await send();
  assert.equal(changes(), after);
  assert.deepEqual(await candidates(), []);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.disable_notification, true);
  assert.match(calls[0].body.text, /ко вторнику[\s\S]*Физика[\s\S]*§ 2/u);
});

test("reminder follows the published lesson order, resolves aliases, escapes homework and labels attachments", async t => {
  const { store, send, calls } = await setup(t, [
    { ...task, subject: "Математика", media: Array(5).fill({ t: "d" }) },
    { ...task, id: 2, subject: "Производственное обучение", text: "A < B & C\nстрока 2", media: Array(3).fill({ t: "p" }) },
  ]);
  const lessons = [[3, "Математика"], [2, "ПРОИЗВ.ОБУЧ"], [1, "ПРОИЗВ.ОБУЧ"]]
    .map(([number, subject]) => ({ number, variants: [{ subject }] }));
  store.weekSchedules = async group => {
    assert.equal(group, task.group);
    return { schedules: [{ date: task.date, lessons }], publishedDates: [task.date] };
  };
  await send();
  const { text, parse_mode } = calls[0].body;
  assert.equal(parse_mode, "HTML");
  assert.match(text, /^<tg-emoji emoji-id="\d+">[^<]+<\/tg-emoji> <b>ДЗ ко вторнику · 15\.12<\/b>\n\n/u);
  assert.match(text, /\n\n<b>1-й урок · Производственное обучение:<\/b>\nA &lt; B &amp; C\nстрока 2\n<tg-emoji emoji-id="\d+">[^<]+<\/tg-emoji> \(3 фото\)\n\n<b>3-й урок · Математика:<\/b>\n§ 2\n<tg-emoji emoji-id="\d+">[^<]+<\/tg-emoji> \(5 файлов\)$/u);
});

test("reminder appends unnumbered work after the weekly plan and links to the due date", async t => {
  const { store, send, calls } = await setup(t, [task, { ...task, id: 2, subject: "Математика" }]);
  store.weekSchedules = async () => ({ schedules: [], publishedDates: [], plan: {
    effectiveFrom: "2026-12-01", days: { tuesday: { lessons: [[3, "Математика", ""]], hours: [] } },
  } });
  await send();
  const body = calls[0].body;
  assert.match(body.text, /<b>3-й урок · Математика:<\/b>\n§ 2\n\n<b>Физика:<\/b>\n§ 2$/u);
  const [[button]] = body.reply_markup.inline_keyboard;
  assert.equal(button.text, "Открыть ДЗ");
  assert.equal(button.style, "primary");
  assert.match(button.icon_custom_emoji_id, /^\d+$/u);
  assert.equal(button.web_app.url, env.MINIAPP_URL + "?homework=" + task.date);
});

test("definitive emoji rejection keeps readable homework and the blue web app button", async t => {
  const { client, send, calls } = await setup(t, [{ ...task, text: "", media: Array(3).fill({ t: "p" }) }]);
  client.call = async (method, body) => {
    if (body.text.includes("<tg-emoji") || body.reply_markup.inline_keyboard[0][0].icon_custom_emoji_id)
      throw Object.assign(new Error("format"), { apiRejected: true, errorCode: 400, description: "invalid custom emoji" });
    calls.push(body);
    return { message_id: 8 };
  };
  await send();
  await send();
  assert.equal(calls.length, 1);
  assert.match(calls[0].text, /<b>ДЗ ко вторнику · 15\.12<\/b>\n\n<b>Физика:<\/b>\n(?:📎 )?\(3 фото\)$/u);
  const [[button]] = calls[0].reply_markup.inline_keyboard;
  assert.match(button.text, /Открыть ДЗ$/u);
  assert.equal(button.style, "primary");
  assert.equal(button.web_app.url, env.MINIAPP_URL + "?homework=" + task.date);
});

test("unbranded reminder uses standard emoji with a readable file count", async t => {
  const { store, client, calls } = await setup(t, [{ ...task, media: [{ t: "d" }] }]);
  await reminders.sendReminder(store, client, { ...env, PERSONAL_BRANDED_MENU: "false" }, 100, now);
  const { text, reply_markup } = calls[0].body;
  assert.equal(text, "📝 <b>ДЗ ко вторнику · 15.12</b>\n\n<b>Физика:</b>\n§ 2\n📎 (1 файл)");
  assert.equal(reply_markup.inline_keyboard[0][0].icon_custom_emoji_id, undefined);
});

test("background budget, deletion and occupied user lease prevent delivery", async t => {
  const { sqlite, send, calls, store, client, changes } = await setup(t);
  sqlite.exec("INSERT INTO privacy_accounts(user_id,last_active_at,deleting) VALUES(100,0,1)");
  const before = changes();
  await reminders.sendReminder(store, client, env, 100, now);
  assert.equal(changes(), before);
  sqlite.exec("UPDATE privacy_accounts SET deleting=0 WHERE user_id=100");
  sqlite.exec("INSERT INTO locks(user_id,token,expires_at) VALUES(100,'busy',9999999999999)");
  assert.equal(await send(), true);
  sqlite.exec("UPDATE locks SET expires_at=0; UPDATE budgets SET rows_written=99999");
  await send();
  assert.equal(calls.length, 0);
});

test("concurrent passes serialize, even when two readers saw an empty receipt", async t => {
  const { send, calls } = await setup(t);
  await Promise.all([send(), send()]);
  assert.equal(calls.length, 1);
});

const at = minute => new Date(now.getTime() + minute * 60000);

test("a missed reminder is sent at 19:05 and later passes do not redeliver it", async t => {
  const { candidates, store, client, calls, changes } = await setup(t);
  await reminders.sendReminder(store, client, env, 100, at(5));
  assert.equal(calls.length, 1);
  const after = changes();
  for (const minute of [6, 29]) {
    assert.deepEqual(await candidates(env, at(minute)), []);
    await reminders.sendReminder(store, client, env, 100, at(minute));
  }
  assert.equal(calls.length, 1);
  assert.equal(changes(), after);
});

test("19:29 is eligible but a pass crossing 19:30 cannot send, even without a receipt", async t => {
  const { store, client, calls, candidates, changes } = await setup(t);
  const last = new Date("2026-12-14T16:29:59.999Z");
  const end = new Date(last.getTime() + 1);
  assert.deepEqual(await candidates(env, last), [100]);
  await reminders.sendReminder(store, client, env, 100, last, () => end.getTime());
  const before = changes();
  for (const time of [end, at(31), at(59), at(60)]) {
    assert.deepEqual(await candidates(env, time), []);
    await reminders.sendReminder(store, client, env, 100, time);
  }
  assert.equal(calls.length, 0);
  assert.equal(changes(), before);
});

test("an existing operation always excludes the recipient on later ticks", async t => {
  const { candidates, sqlite } = await setup(t);
  for (const status of ["started","uncertain","succeeded","failed","retry"]) {
    sqlite.prepare("INSERT OR REPLACE INTO operations(id,user_id,method,status,started_at) VALUES(?,100,'sendMessage',?,?)")
      .run("100:homework-reminder:2026-12-15", status, now.getTime());
    assert.deepEqual(await candidates(), [], status);
    assert.deepEqual(await candidates(env, at(5)), [], status);
  }
});

test("an ambiguous reminder is never sent twice", async t => {
  const { client, send, calls } = await setup(t);
  client.call = async () => { calls.push(1); throw new Error("timeout"); };
  await send();
  await send();
  assert.equal(calls.length, 1);
});

test("60 candidates: 55 without work tomorrow cannot starve the final five", async t => {
  const { store, sqlite, calls, client, candidates } = await setup(t);
  const config = { ...env, PERSONAL_HOMEWORK_REMINDERS: "all" };
  for(let i=0;i<60;i++){
    const id=100+i;
    sqlite.prepare("INSERT OR IGNORE INTO users(user_id,group_id) VALUES(?,'1A')").run(id);
    await store.setSetting("homework:"+id,{items:[i<55 ? {...task,date:"2026-12-13"} : task]});
  }
  await store.setSetting("homework:200",{items:[]});
  const visited = new Set();
  for(let i=0;i<10;i++){
    const at = new Date(now.getTime()+60000*i);
    const ids = await candidates(config,at);
    assert.ok(ids.length<=10);
    for(const id of ids){
      assert.ok(!visited.has(id)); visited.add(id);
      await reminders.sendReminder(store, client, config, id, new Date(at.getTime() + (id%10)*1500));
    }
  }
  assert.equal(visited.size,60);
  assert.deepEqual(calls.map(c=>c.body.chat_id),[155,156,157,158,159]);
});

test("a rejected reminder does not request another pass once Telegram was contacted", async t => {
  const { client, calls, send, candidates } = await setup(t);
  client.call = async () => {
    calls.push(1);
    throw Object.assign(Error("limit"), { apiRejected: true, errorCode: 429, parameters: { retry_after: 1 } });
  };
  assert.equal(await send(), false);
  assert.deepEqual(await candidates(env, at(1)), []);
  assert.deepEqual(await candidates(env, at(29)), []);
  await send();
  assert.equal(calls.length, 1);
});
