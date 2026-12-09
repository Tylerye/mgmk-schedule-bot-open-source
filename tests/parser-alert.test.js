import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bells from "../config/bells.json" with { type: "json" };
import { personalFixture } from "./helpers/personal-fixture.js";
import { enqueueParserAlert, parserAlertText, validParserAlert } from "../src/personal/parser-alert.js";
import { deliverUser } from "../src/personal/delivery.js";
import { publishParserAlerts } from "../scripts/parser-alert.js";
import { publishPersonalSource } from "../scripts/personal-upload.js";

const now = Date.parse("2026-11-12T12:00Z");
const issue = (id = "1А", overrides = {}) => ({ date: "2026-11-13", scope: "personal", generation: now,
  published: false, groups: 40, events: [{ code: "columns", id }], ...overrides });

test("one owner job bundles incidents, dedupes retries and sends recovery only for a matching incident", async t => {
  const { store, close } = await personalFixture();
  t.after(close);
  await store.run("INSERT INTO users(user_id,paused) VALUES(100,1),(200,0)");
  const send = (reports, at = now) => enqueueParserAlert(store, 100, { reports }, at);
  const clean = overrides => issue("1А", { published: true, events: [], ...overrides });
  assert.equal((await send([clean()])).queued, false);
  const failed = [issue(), issue("1А", { scope: "main", events: [{ code: "extract" }], groups: 0 })];
  assert.equal(validParserAlert({ reports: failed }), true);
  assert.equal(validParserAlert({ reports: [issue("not a group")] }), false);
  const admitted = await Promise.all([send(failed), send(failed.toReversed())]);
  assert.equal(admitted.filter(r => r.queued).length, 1);
  assert.equal((await send([clean({ date: "2026-11-14" })])).queued, false);
  const calls = [];
  const client = { async call(method, body) { calls.push({ method, body }); return { message_id: calls.length }; } };
  await store.run("UPDATE users SET epoch=2 WHERE user_id=100");
  await deliverUser(store, client, 100, { now: new Date(now), ownerId: "100" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "sendMessage");
  assert.equal(calls[0].body.chat_id, 100);
  assert.match(calls[0].body.text, /ошибка извлечения текста/u);
  assert.match(calls[0].body.text, /1А — столбцы/u);
  assert.equal((await store.first("SELECT status FROM operations")).status, "succeeded");
  const fixed = await send([clean({ generation: now + 2000 })], now + 2000);
  assert.equal(fixed.queued, true);
  await deliverUser(store, client, 100, { now: new Date(now + 2100), ownerId: "100" });
  assert.equal(calls.length, 2);
  assert.match(calls[1].body.text, /разбор восстановился.*40\/40/u);
  assert.equal((await send([clean({ generation: now + 3000 })], now + 3000)).queued, false);
  assert.equal(await store.first("SELECT 1 FROM jobs WHERE user_id=200"), null);
});

test("20 per UTC day includes the overflow notice, even under concurrent admission", async t => {
  const { store, close } = await personalFixture();
  t.after(close);
  await store.run("INSERT INTO users(user_id) VALUES(100)");
  const reports = Array.from({ length: 28 }, (_, i) => issue(`${i + 1}А`));
  const send = (report, at) => enqueueParserAlert(store, 100, { reports: [report] }, at);
  await Promise.all(reports.map((report, i) => send(report, now + i)));
  const rows = await store.all("SELECT id,payload FROM jobs WHERE kind='owner_alert'");
  assert.equal(rows.length, 20);
  assert.equal(rows.filter(row => row.id.includes(":overflow:")).length, 1);
  assert.match(rows.find(row => row.id.includes(":overflow:")).payload, /смотри в Actions/u);
  assert.equal((await send(issue("99А", { generation: now + 86400000 }), now + 86400000)).queued, true);
});

test("owner delivery respects the UTC cap and never repeats an uncertain send", async t => {
  const { store, close } = await personalFixture();
  t.after(close);
  await store.run("INSERT INTO users(user_id) VALUES(100)");
  const { queued } = await enqueueParserAlert(store, 100, { reports: [issue()] }, now);
  assert.equal(queued, true);
  for (let i = 0; i < 20; i++) await store.run(
    "INSERT INTO operations(id,user_id,method,status,started_at) VALUES(?,100,'sendMessage','succeeded',?)", `100:owner:alert:old:${i}`, now);
  let sent = 0;
  const client = { async call() { sent++; throw new Error("Network timeout"); } };
  const run = at => deliverUser(store, client, 100, { now: new Date(at), ownerId: "100" });
  await run(now);
  assert.equal(sent, 0);
  const tomorrow = Date.parse("2026-11-13T00:00Z");
  assert.equal((await store.first("SELECT due FROM jobs")).due, tomorrow);
  await run(tomorrow);
  await run(tomorrow + 2500);
  assert.equal(sent, 1);
  assert.equal((await store.first("SELECT status FROM jobs")).status, "uncertain");
});

test("an unavailable alert endpoint leaves publication successful and still writes the Actions summary", async t => {
  const temp = await mkdtemp(join(tmpdir(), "mgmk-parser-alert-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const summary = join(temp, "summary.md");
  const reports = [];
  const paths = [];
  const request = async path => {
    paths.push(path);
    if (path.endsWith("/alert")) throw new Error("alert unavailable");
    return { active: true, catalogSeedKnown: true };
  };
  const date = "2026-11-13", source = { name: "13.11.26.pdf", scheduleDate: date };
  const rows = ["¦гр.¦ур¦Предмет¦Ауд¦Преподаватель¦", "¦1А¦4а¦Физика¦301¦Учитель А А¦", "Зам. директора"];
  const pdf = { source, text: "Расписание 13.11.26", pageCount: 1, pages: [{ pageNumber: 1, rows: rows.map(line => ({ line })) }] };
  const result = await publishPersonalSource({ pdf, bells: {}, source, contentHash: "fixture", generation: now, request, reports });
  await publishParserAlerts(request, reports, { summary });
  assert.equal(result.active, true);
  assert.ok(paths.indexOf("/internal/personal/finish") < paths.indexOf("/internal/personal/alert"));
  assert.ok(!paths.includes("/internal/personal/source-error"));
  assert.match(await readFile(summary, "utf8"), /1А — номер урока/u);
});

test("an unknown lesson mark activates the source and emits a group label alert", async () => {
  const reports = [];
  const calls = new Map();
  const request = async (path, { body }) => {
    calls.set(path, JSON.parse(body));
    return { active: true, catalogSeedKnown: true };
  };
  const source = { name: "13.11.26.pdf", scheduleDate: "2026-11-13" };
  const lines = ["¦гр.¦ур¦Предмет¦Ауд¦Преподаватель¦", "¦101ТМ¦1¦Физика¦301¦Учитель А А¦",
    "¦ЛПЗ¦2¦Химия¦302¦Учитель Б Б¦", "¦102ТМ¦1¦Геометрия¦303¦Учитель В В¦", "Зам. директора"];
  const pdf = { source, text: "Расписание 13.11.26", pageCount: 1,
    pages: [{ pageNumber: 1, rows: lines.map(line => ({ line })) }] };
  const result = await publishPersonalSource({ pdf, bells, source, contentHash: "fixture", generation: now, request, reports });
  await publishParserAlerts(request, reports, { summary: null });
  const alert = calls.get("/internal/personal/alert");
  assert.equal(result.active, true);
  assert.equal(calls.has("/internal/personal/source-error"), false);
  assert.equal(validParserAlert(alert), true);
  assert.equal(alert.reports[0].published, true);
  assert.deepEqual(alert.reports[0].events, [{ id: "101ТМ", code: "label" }]);
  assert.match(parserAlertText(alert.reports[0]), /\(1 из 2 групп\): опубликовано с замечаниями\.\n101ТМ — название группы/u);
});

test("an unknown group label stops activation and emits only a document alert", async () => {
  const reports = [];
  const calls = [];
  const request = async (path, { body }) => { calls.push({ path, payload: JSON.parse(body) }); return {}; };
  const source = { name: "13.11.26.pdf", scheduleDate: "2026-11-13" };
  const lines = ["¦гр.¦ур¦Предмет¦Ауд¦Преподаватель¦", "¦13ТМ¦1¦Физика¦301¦Учитель А А¦",
    "¦З4ТМ¦1¦Химия¦301¦Учитель Б Б¦", "Зам. директора"];
  const pdf = { source, text: "Расписание 13.11.26", pageCount: 1,
    pages: [{ pageNumber: 1, rows: lines.map(line => ({ line })) }] };
  await assert.rejects(publishPersonalSource({ pdf, bells: {}, source, contentHash: "fixture", generation: now, request, reports }),
    /Personal parser coverage failed/u);
  await publishParserAlerts(request, reports, { summary: null });
  assert.ok(calls.every(call => !/\/(begin|stage|finish)$/u.test(call.path)));
  assert.equal(calls.find(call => call.path.endsWith("/source-error")).payload.structuralErrors, 1);
  const alerts = calls.filter(call => call.path.endsWith("/alert"));
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].payload.reports[0].published, false);
  assert.deepEqual(alerts[0].payload.reports[0].events, [{ code: "document" }]);
});
