import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pageRows } from "../src/pdf/extract-inprocess.js";
import { extractPdf } from "../src/pdf/extract.js";
import { parseGroupSchedule } from "../src/schedule/parse.js";
import { verifyStudentPdf } from "../src/schedule/student-layout.js";
import { parseAllGroupSchedules } from "../src/personal/parse.js";
import { compactSchedule, validSchedule } from "../src/personal/ingest.js";
import { dailyTeacherIndex } from "../src/personal/miniapp-directory.js";
import { renderPersonal } from "../src/personal/view.js";
import { publishPersonalSource } from "../scripts/personal-upload.js";
import { publishParserAlerts } from "../scripts/parser-alert.js";
import { syncPersonalSource } from "../scripts/sync-personal-source.js";
import { monospacePdf } from "./helpers/monospace-pdf.js";
import bells from "../config/bells.json" with { type: "json" };

const date = "2026-12-17";
const source = { name: "17.12.26.pdf", scheduleDate: date, downloadUrl: "https://example.invalid/day.pdf" };
const header = "¦гр. ¦ур¦Предмет       ¦Ауд¦Преподаватель  ¦";
const rule = "+----+--+--------------+---+---------------+";
const lesson = (group, n, subject = "Физика", room = "101", teacher = "Пример А А") =>
  "¦" + group.padEnd(4) + "¦" + String(n).padStart(2) + "¦" + subject.padEnd(14) + "¦" + room.padEnd(3) + "¦" + teacher.padEnd(15) + "¦";
const first = lesson("8Са", 3);
const middle = lesson("", 4, "Биология", "303", "Тестова Б Б");
const last = lesson("", 5, "Химия");
const other = lesson("9Са", 1);
const lines = rows => ["Расписание 17.12.26", header, ...rows, "Зам. директора"];
const fixture = (...rows) => ({ source, text: "17.12.26", pageCount: 1, pages: [{ pageNumber: 1,
  rows: lines(rows).map((line, i) => ({ line, y: 700-i*10,
    items: [{ x: 10, y: 700-i*10, width: line.length*5, text: line }] })) }] });
const main = pdf => parseGroupSchedule(pdf, { targetGroup: "8Са", bells, expectedDate: date });
const all = pdf => parseAllGroupSchedules(pdf, { bells, expectedDate: date });
const numbers = s => s.lessons.map(l => l.number);

test("one extraction recovers a projected digit or rule and keeps all hashes and fields", async () => {
  const pdf = await extractPdf({ source, bytes: monospacePdf(lines([first, middle, last, other])) });
  const a = main(pdf), b = all(pdf).schedules.map(compactSchedule);
  for (const at of [7, 8, 23, 27]) for (const replacement of ["", " "]) {
    const damaged = structuredClone(pdf);
    const row = damaged.pages[0].rows[3];
    row.line = row.line.slice(0, at) + replacement + row.line.slice(at+1);
    const checked = verifyStudentPdf(damaged);
    assert.deepEqual(main(checked), a);
    assert.deepEqual(all(checked).schedules.map(compactSchedule), b);
  }
});

test("no original glyph means no guessed subgroup, teacher or room, with a safe suffix and PDF", () => {
  const ambiguous = middle.replace("4", " ");
  const pdf = fixture(first, ambiguous, last, lesson("", "", "Химия", "402", "Образец В В"), other);
  const result = all(pdf);
  assert.throws(() => main(pdf), /Invalid lesson number/);
  const [s, neighbor] = result.schedules.map(compactSchedule);
  assert.equal(result.publishable, true);
  assert.equal(result.errors.length, 1);
  assert.equal(s.degraded.reason, "lesson_number");
  assert.ok(s.degraded.rows.includes(ambiguous));
  assert.deepEqual(numbers(s), [3, 5]);
  assert.equal(s.lessons[1].variants.length, 2);
  assert.equal(neighbor.hash, all(fixture(other)).schedules[0].hash);
  assert.equal(validSchedule(s, { date }, { "8СА": s.hash }), true);
  const teachers = dailyTeacherIndex("fixture", [{ payload: JSON.stringify(s) }]);
  assert.match(teachers, /Пример/iu);
  assert.doesNotMatch(teachers + JSON.stringify([s.lessons, s.timeline]), /Тестова|Биология|303/iu);
  const card = renderPersonal(s, { language: "ru" }, { now: new Date("2026-12-16T12:00Z") });
  assert.equal(card.keyboard.inline_keyboard[0][0].url, source.downloadUrl);
  assert.match(card.parts.join(""), /Сверь с PDF.*Биология/su);
});

test("lost first and last numbers never create a status or a parallel teacher assignment", () => {
  const start = lesson("8Са", "", "Язык", "219", "Тестова Б Б");
  const end = lesson("", "", "Литература", "328", "Тестова Б Б");
  for (const [rows, raw, expected, index] of [
    [[start, middle, last, other], start, [4, 5], 3],
    [[first, middle, last, end, other], end, [3, 4, 5], 6],
    [[first, middle, last, end], end, [3, 4, 5], 6],
  ]) {
    const pdf = verifyStudentPdf(fixture(...rows));
    const result = all(pdf);
    assert.equal(result.publishable, true);
    assert.equal(result.errors.length, 1);
    const error = result.errors[0].errors[0];
    assert.deepEqual([error.code, error.page, error.row], ["lesson_number", 1, index]);
    assert.throws(() => main(pdf), e => e.location?.row === index && e.location.code === "lesson_number");
    const s = compactSchedule(result.schedules[0]);
    assert.deepEqual(numbers(s), expected);
    assert.deepEqual(s.statuses, []);
    assert.ok(s.degraded.rows.includes(raw));
    assert.ok(validSchedule(s, { date }, { "8СА": s.hash }));
    const teachers = dailyTeacherIndex("fixture", [{ payload: JSON.stringify(s) }]);
    assert.doesNotMatch(teachers + JSON.stringify(s.timeline), /Язык|Литература|219|328/iu);
    if (rows.includes(other)) assert.equal(result.schedules[1].hash, all(fixture(other)).schedules[0].hash);
  }
});

test("a full status day survives, but a leading lesson with no number is isolated across pages", () => {
  for (const subject of ["ЭКЗАМЕН", "КОНСУЛЬТАЦИЯ", "ПРАКТИКА"]) {
    const result = all(fixture(lesson("8Са", "", subject), other));
    assert.deepEqual(result.errors, []);
    assert.ok(result.schedules[0].statuses[0].text.includes(subject));
  }
  const pdf = fixture(lesson("8Са", "", "Язык", "", "Пример А А"), "подгруппа в 220", middle, last);
  pdf.pages.push({ pageNumber: 2, rows: pdf.pages[0].rows.splice(4) });
  const s = all(pdf).schedules[0];
  assert.equal(s.degraded.reason, "lesson_number");
  assert.deepEqual(numbers(s), [4, 5]);
  assert.deepEqual(s.statuses, []);
  const boundary = fixture(first, rule, lesson("", ""), lesson("9Са", 2));
  assert.equal(all(boundary).publishable, false);
  assert.throws(() => main(boundary), /boundary/);
});

test("the final subgroup must have compatible subjects and distinct teachers", () => {
  for (const [a, b] of [["Язык", "ЯЗЫК"], ["ДПЮ", "МЕДПОДГОТОВКА"], ["Физкультура", "Физкультура"]]) {
    const pdf = fixture(lesson("8Са", 6, a), lesson("", "", b, "", "Образец В В"), other);
    assert.deepEqual(all(pdf).errors, []);
    assert.equal(all(pdf).schedules[0].lessons[0].variants.length, 2);
    assert.equal(main(pdf).lessons[0].teachers.length, 2);
  }
  for (const room of ["101", "402"]) {
    const pdf = fixture(first, lesson("", "", "Физика", room, "Пример А.А."));
    assert.equal(all(pdf).schedules[0].degraded.reason, "lesson_number");
    assert.throws(() => main(pdf), /Invalid lesson number/);
  }
  const third = fixture(first, lesson("", "", "Физика", "102", "Образец В В"), lesson("", "", "Физика"));
  assert.equal(all(third).schedules[0].lessons[0].variants.length, 2);
  assert.equal(all(third).errors[0].errors[0].row, 5);
});

test("only a fully erased projected number is restored from the original edge glyphs", () => {
  const original = fixture(lesson("8Са", 1), lesson("", 9), lesson("", 10));
  for (const [index, n] of [[2, "1"], [4, "10"]]) for (const blank of ["", " ".repeat(n.length)]) {
    const pdf = structuredClone(original);
    const row = pdf.pages[0].rows[index];
    row.line = row.line.replace("¦" + n.padStart(2) + "¦", "¦" + (n.length === 1 ? " " : "") + blank + "¦");
    assert.deepEqual(main(pdf), main(original));
    assert.equal(all(pdf).schedules[0].hash, all(original).schedules[0].hash);
  }
  original.pages[0].rows[4].line = original.pages[0].rows[4].line.replace("¦10¦", "¦ 1¦");
  assert.throws(() => main(original), /Invalid lesson number/);
  assert.equal(all(original).schedules[0].degraded.reason, "lesson_number");
});

test("a gap, a real subgroup and a wrapped teacher remain distinct", () => {
  const pdf = fixture(lesson("8Са", 6), lesson("", "", "", "", "Текст"), lesson("", 8), other);
  assert.deepEqual(numbers(main(pdf)), [6, 8]);
  assert.equal(all(pdf).errors.length, 0);
  const normal = fixture(first, lesson("", "", "Язык", "222"), middle);
  assert.equal(all(normal).schedules[0].lessons[0].variants.length, 2);
  assert.deepEqual(main(normal).lessons[0].rooms, ["101", "222"]);
  const repeated = fixture(first, middle.replace("4", " "), lesson("", 4), middle.replace("4", "5"), lesson("", 5));
  assert.equal(all(repeated).errors[0].errors[0].row, 4);
  assert.throws(() => main(repeated));
  assert.equal(all(fixture(first, lesson("", 3), last)).errors[0].errors[0].code, "lesson_number");
});

test("only aligned physical rows prove a missing separator or second-line group label", () => {
  const good = fixture(first, middle, last, other);
  for (const damaged of [middle.replace("4¦", "4 "), middle.replace("¦ 4", " ¦4"),
    middle.replace("¦303", " 303"), middle.replace("303¦", "303 "), middle.trimEnd().slice(0, -1).trimEnd()]) {
    const fixed = fixture(first, damaged, last, other);
    assert.deepEqual(main(fixed), main(good));
    assert.deepEqual(all(fixed).schedules.map(compactSchedule), all(good).schedules.map(compactSchedule));
  }
  const orphan = fixture(first, rule, lesson("", 1), lesson("", 2));
  assert.equal(all(orphan).publishable, false);
  assert.throws(() => main(orphan));
  const delayed = fixture(lesson("7А", 7), rule, lesson("", 1), lesson("8Са", 2), other);
  assert.deepEqual(all(delayed).schedules.map(numbers), [[7], [1, 2], [1]]);
  assert.deepEqual(numbers(main(delayed)), [1, 2]);
  const mixed = fixture(first, last, middle, lesson("", 6));
  assert.deepEqual(numbers(main(mixed)), [3, 4, 5, 6]);
  assert.equal(all(mixed).schedules[0].lessons[1].variants[0].row, 5);
  assert.equal(all(fixture(first, last, middle)).errors[0].errors[0].code, "order");
});

test("merged manual notes and known lab and subgroup marks stay attached", () => {
  for (const note of ["¦    ¦  ¦вся группа    ¦                   ¦", "¦       ¦подгруппа в 208                   ¦"]) {
    const result = all(fixture(first, note, lesson("ЛБ", 4), lesson("2п/г", 5)));
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.schedules[0].lessons.map(l => l.notes[0].text), [note.includes("208") ? "подгруппа в 208" : "вся группа", "ЛБ", "2п/г"]);
  }
});

test("a displaced gutter is proved by complete tables, without splitting a single wide one", () => {
  const side = (x, y, label) => Array.from({ length: 6 }, (_, i) =>
    ({ x, y: y-i*10, text: lesson(i ? "" : label, i+1), width: 220 }));
  const items = [...side(12, 700, "8Са"), ...side(250, 698, "9Са")];
  const rows = pageRows(items, 595);
  assert.deepEqual(rows.map(r => +r.line.split("¦")[2]), [1,2,3,4,5,6,1,2,3,4,5,6]);
  assert.match(rows[6].line, /9Са/);
  assert.equal(pageRows(items.slice(0, 6), 595).length, 6);
});

test("verification errors stop staging, conflicting dates and missing coordinates stop both paths", async () => {
  const pdf = fixture(first, middle, last);
  pdf.pages[0].rows[3].items[0].y += 4;
  assert.throws(() => main(pdf), /coordinates/);
  const reports = [], paths = [];
  await assert.rejects(publishPersonalSource({ pdf, source, bells, generation: 1, reports,
    request: async path => { paths.push(path); } }), /coordinates/);
  assert.deepEqual(paths, ["/internal/personal/source-error"]);
  assert.equal(reports[0].events[0].code, "personal_parse");
  delete pdf.pages[0].rows[3].items;
  assert.throws(() => verifyStudentPdf(pdf), /Missing student coordinates/);
  const wrong = { ...fixture(first), source: { ...source, name: "16.12.26.pdf" } };
  assert.throws(() => main(wrong), /mismatch/);
  assert.throws(() => all(wrong), /mismatch/);
});

test("automatic sync downloads once, stages once, reports location once without raw content", async t => {
  const temp = await mkdtemp(join(tmpdir(), "student-layout-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const summary = join(temp, "summary.md");
  const calls = [], id = "target-AAAAAAAAAAAAAAAAAA";
  let downloads = 0;
  t.mock.method(globalThis, "fetch", async (input, options) => {
    if (new URL(input).hostname === "drive.google.com") return new Response('data-id="' + id + '" data-tooltip="17.12.26 учащихся.pdf PDF"');
    if (options.method === "HEAD") return new Response(null);
    downloads++;
    return new Response(monospacePdf(lines([first, middle.replace("4", " "), last, other])));
  });
  const request = async (path, { body }) => {
    calls.push({ path, data: JSON.parse(body) });
    return { active: true, catalogSeedKnown: true };
  };
  const logs = [];
  t.mock.method(console, "warn", s => logs.push(s));
  await syncPersonalSource({ config: { driveFolderId: "test", bells }, request, now: new Date("2026-12-17T10:00Z") });
  assert.equal(downloads, 1);
  for (const name of ["begin", "stage", "finish", "alert"]) assert.equal(calls.filter(c => c.path.endsWith("/"+name)).length, 1);
  const alert = calls.at(-1).data.reports[0];
  assert.deepEqual(alert.events, [{ id: "8СА", code: "lesson_number" }]);
  assert.doesNotMatch(JSON.stringify([logs, alert]), /Биология|Тестова/);
  const location = { id: "8СА", code: "lesson_number", page: 1, row: 4 };
  await publishParserAlerts(request, [{ ...alert, locations: [location, location] }], { summary });
  assert.equal((await readFile(summary, "utf8")).match(/2026-12-17 · 8СА · стр. 1, строка 4 · lesson_number/gu).length, 1);
});
