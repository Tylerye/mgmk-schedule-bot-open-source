import test from "node:test";
import assert from "node:assert/strict";
import bells from "../config/bells.json" with { type: "json" };
import { parseAllGroupSchedules } from "../src/personal/parse.js";
import { beginDataset, compactSchedule, fanoutBatch, finishDataset, stageSchedules, validSchedule } from "../src/personal/ingest.js";
import { renderPersonal, subjectChanges } from "../src/personal/view.js";
import { miniAppView } from "../src/personal/miniapp.js";
import { parseTeacherSchedules } from "../src/schedule/teachers-parse.js";
import { storeTeacherResult } from "../cloudflare/teachers.js";
import { TEACHERS } from "../src/teachers.js";
import { personalFixture } from "./helpers/personal-fixture.js";

const date = "2026-11-12";
const header = "¦гр.¦ур¦Предмет¦Ауд¦Преподаватель¦";
const footer = "Зам. директора по УР";
const source = { name: "12.11.26.pdf", id: "synthetic", downloadUrl: "https://example.invalid/schedule.pdf" };
const lesson = (group, number, subject = "Физика") => `¦${group}¦${number}¦${subject}¦301¦Учитель А А¦`;
const pdf = lines => ({ source, text: "Расписание 12.11.26", pageCount: 1,
  pages: [{ pageNumber: 1, rows: lines.map(line => ({ line })) }] });
const parse = lines => parseAllGroupSchedules(pdf([header, ...lines, footer]), { bells });

test("one broken group retains its safe prefix, escaped raw rows and the PDF; every other hash is unchanged", () => {
  const rows = [lesson("1А", 1), lesson("", 4), lesson("", 5), lesson("2Б", 1)];
  const baseline = parse(rows);
  for (const [invalid, reason] of [
    ["¦¦4¦Физика¦", "columns"],
    [lesson("", "4."), "lesson_number"],
    [lesson("", "4а"), "lesson_number"],
    ["¦¦4¦¦301¦Учитель А А¦", "subject"],
    [lesson("", 4) + "extra¦", "columns"],
  ]) {
    const outcome = parse(rows.with(1, invalid));
    const [modified, other] = outcome.schedules;
    assert.equal(outcome.publishable, true);
    assert.equal(outcome.coverage.accountedRows, outcome.coverage.dataRows);
    assert.deepEqual(outcome.structuralErrors, []);
    assert.equal(other.hash, baseline.schedules[1].hash);
    assert.notEqual(modified.hash, baseline.schedules[0].hash);
    assert.deepEqual(modified.degraded, { reason, rows: [rows[0], invalid, rows[2]] });
    assert.deepEqual(modified.lessons.map(l => l.number), [1]);
    assert.deepEqual(compactSchedule(modified).degraded, modified.degraded);
    assert.ok(validSchedule(compactSchedule(modified), { date }, { "1А": modified.hash }));
  }
  const ordered = parse([lesson("1А", 3), lesson("", 2), lesson("2Б", 1)]).schedules[0];
  assert.equal(ordered.degraded.reason, "order");
  assert.deepEqual(ordered.lessons.map(l => l.number), [3]);
  assert.equal(parse(["¦1А¦¦¦¦¦", lesson("2Б", 1)]).schedules[0].degraded.reason, "empty");

  const modified = parse(rows.with(1, lesson("", "4а", "<сырой текст>"))).schedules[0];
  const rendered = renderPersonal(modified, { language: "ru" }, { now: new Date("2026-11-11T12:00Z") });
  assert.match(rendered.parts[0], /Часть расписания группы не разобралась.*Физика.*&lt;сырой текст&gt;/su);
  assert.equal(rendered.keyboard.inline_keyboard[0][0].url, source.downloadUrl);
  assert.match(subjectChanges(modified, baseline.schedules[0]).join("\n"), /Полное расписание восстановлено/u);
});

test("a missing bell anywhere in the group is a note, and the 10% limit blocks a document-wide collapse", () => {
  const customBells = { ...bells, thursday: bells.thursday.filter(event => !(event.type === "lesson" && [4, 10].includes(event.number))) };
  const result = parseAllGroupSchedules(pdf([header, lesson("1А", 1), lesson("", 4), lesson("", 5), lesson("", 10), footer]), { bells: customBells });
  assert.equal(result.publishable, true);
  assert.deepEqual(result.schedules[0].lessons.map(l => l.number), [1, 5]);
  assert.deepEqual(result.warnings.map(x => x.number), [4, 10]);
  assert.match(result.schedules[0].notes.map(n => n.text).join("\n"), /4-й урок: время не указано.*10-й урок: время не указано/su);
  for (const bad of [4, 5]) {
    const rows = Array.from({ length: 40 }, (_, i) => lesson(`${i + 1}А`, i < bad ? "4а" : 1));
    const outcome = parse(rows);
    assert.equal(outcome.errors.length, bad);
    assert.equal(outcome.coverage.discovered, 40);
    assert.equal(outcome.publishable, bad === 4);
  }
});

test("a punctuated degraded group stays in the manifest and bootstrap, without a missing-group notice", async t => {
  const { store, close } = await personalFixture();
  t.after(close);
  const [schedule, other] = parse([lesson("34ТМ.", 1), lesson("", "4а"), lesson("2Б", 1)]).schedules.map(compactSchedule);
  const id = "a".repeat(64), now = new Date("2026-11-11T12:00Z");
  await store.run("INSERT INTO users(user_id,group_id) VALUES(100,'34ТМ')");
  await store.setSetting("weekly:manifest", { effectiveFrom: "2026-11-01", groups: ["34ТМ"] });
  await store.setSetting("weekly:34ТМ", { days: { thursday: { lessons: [[1, "Физика", "301"]], hours: [] } } });
  await beginDataset(store, { id, date, generation: 1, sourceId: "test-source", observations: [],
    manifest: { "34ТМ": schedule.hash, "2Б": other.hash } });
  for (const degraded of [null, { reason: "unknown", rows: [] }, { reason: "order", rows: ["x".repeat(201)] },
    { reason: "subject", rows: Array(41).fill("a") }])
    assert.equal(validSchedule({ ...schedule, degraded }, { date }, { "34ТМ": schedule.hash }), false);
  await stageSchedules(store, id, [schedule, other]);
  assert.equal(await finishDataset(store, id, now.getTime()), true);
  for (let i = 0; i < 3; i++) await fanoutBatch(store, now.getTime());
  const jobs = await store.all("SELECT kind,json_extract(payload,'$.missingNotice') AS missing FROM jobs WHERE user_id=100");
  assert.deepEqual(jobs.map(job => [job.kind, job.missing]), [["card", null]]);
  const miniApp = JSON.parse(await miniAppView(store, 100, now));
  assert.deepEqual(miniApp.week.days.find(day => day.date === date).degraded, schedule.degraded);
});

test("teacher schedules omit only an ambiguous or missing teacher and keep untimed lessons in status", async () => {
  const teacherLine = (name, ...groups) =>
    `¦${name.padEnd(27)}¦${groups.map(group => group.padEnd(5)).join("¦")}¦`;
  const toRow = line => ({ line, items: [{ text: line, x: 0, width: line.length }] });
  const head = teacherLine("Преподаватель", "1", "2", "3");
  const rows = TEACHERS.map((teacher, i) => teacherLine(teacher.name, "1А", i === 0 ? "2А" : "-", "3А"));
  const teacherPdf = lines => ({ ...pdf([]), pages: [{ pageNumber: 1, rows: lines.map(toRow) }] });
  const options = { bells: { thursday: bells.thursday.filter(event => event.number !== 2) } };
  const seen = [];
  const onIssue = issue => seen.push(issue);
  const base = parseTeacherSchedules(teacherPdf([head, ...rows]), options);
  const schedules = parseTeacherSchedules(teacherPdf([head, rows[0], ...rows.slice(2)]), { ...options, onIssue });
  assert.deepEqual(schedules, base.filter(schedule => schedule.teacherId !== TEACHERS[1].id));
  assert.deepEqual(schedules[0].lessons.map(l => l.number), [1, 3]);
  assert.match(schedules[0].status, /2-й урок: время не указано · группа 2А/u);
  assert.deepEqual(seen, [{ teacherId: TEACHERS[0].id, code: "teacher_bell", number: 2 },
    { teacherId: TEACHERS[1].id, code: "teacher_missing" }]);
  const duplicate = parseTeacherSchedules(teacherPdf([head, ...rows, rows[1]]), options);
  assert.deepEqual(duplicate, schedules);
  assert.throws(() => parseTeacherSchedules(teacherPdf(rows), options), /header/u);
  assert.throws(() => parseTeacherSchedules(teacherPdf([head]), options), /No recognized teacher rows/u);
  const db = { prepare() { return { bind() {} }; }, async batch() {} };
  const job = { source_id: source.id, schedule_date: date };
  const payload = { teacherSchedules: schedules, document: { id: source.id } };
  assert.equal(await storeTeacherResult(db, job, payload), false);
  assert.equal(await storeTeacherResult(db, job, { ...payload, skippedTeachers: seen.slice(1) }), true);
});

test("a closed table without the signature line is complete; an unclosed one is not", () => {
  const rows = [lesson("1А", 1), "+----+--+", lesson("2Б", 1)];
  const run = lines => parseAllGroupSchedules(pdf([header, ...lines]), { bells });
  const closed = run([...rows, "L----+--+--------------+---+----------------"]);
  assert.deepEqual(closed.structuralErrors, []);
  assert.equal(closed.schedules.length, 2);
  assert.deepEqual(run(rows).structuralErrors.map(e => e.message), ["Incomplete student table envelope"]);
  // A bottom border followed by more rows is a page break, not the end.
  const reopened = run([lesson("1А", 1), "L----+--+", lesson("2Б", 1)]);
  assert.deepEqual(reopened.structuralErrors.map(e => e.message), ["Incomplete student table envelope"]);
});
