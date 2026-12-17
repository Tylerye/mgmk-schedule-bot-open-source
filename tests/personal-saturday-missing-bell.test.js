import test from "node:test";
import assert from "node:assert/strict";
import bells from "../config/bells.json" with { type: "json" };
import { parseAllGroupSchedules } from "../src/personal/parse.js";
import { compactSchedule, validSchedule } from "../src/personal/ingest.js";
import { renderPersonal } from "../src/personal/view.js";

function pdf(date = "05.12.26", group = "12ТМ") {
  return {
    source: { name: `${date} по учащимся.pdf` },
    text: `РАСПИСАНИЕ ${date}`,
    pageCount: 1,
    pages: [{ pageNumber: 1, rows: [
      "¦гр.¦ур¦Предмет¦Ауд¦Преподаватель¦",
      `¦${group}¦1¦ХИМИЯ¦311¦Смирнова О В¦`,
      "¦¦2¦ХИМИЯ¦311¦Смирнова О В¦",
      "¦¦9¦ИН.ЯЗЫК¦220¦Алексеева П Ю¦",
      "¦¦¦ИН.ЯЗЫК¦244¦Белова А А¦",
      "¦¦¦ИН.ЯЗЫК¦219¦Волкова Ж Г¦",
      "¦13ТМ¦1¦ФИЗИКА¦211¦Сидоров М В¦",
      "Зам. директора по УР",
    ].map(line => ({ line })) }],
  };
}

test("5 Dec can publish, keeping 12ТМ period 9 and its three subgroups without guessing a time", () => {
  const result = parseAllGroupSchedules(pdf(), { bells });
  assert.equal(result.publishable, true);
  assert.deepEqual(result.errors, []);
  assert.equal(result.coverage.parsed, 2);
  const schedule = compactSchedule(result.schedules.find(s => s.canonicalGroup === "12ТМ"));
  assert.deepEqual(schedule.lessons.map(l => l.number), [1, 2]);
  assert.ok(!schedule.timeline.some(e => e.number === 9));
  assert.deepEqual(schedule.notes.map(n => n.text), [
    "9-й урок: время не указано, уточните в колледже",
    "ИН.ЯЗЫК · ауд. 220 · Алексеева П.Ю.",
    "ИН.ЯЗЫК · ауд. 244 · Белова А.А.",
    "ИН.ЯЗЫК · ауд. 219 · Волкова Ж.Г.",
  ]);
  assert.equal(validSchedule(schedule, { date: result.date }, { "12ТМ": schedule.hash }), true);
  const rendered = renderPersonal(schedule, { language: "ru" }, { now: new Date("2026-12-04T10:00:00+03:00") }).parts.join("\n");
  assert.match(rendered, /9-й урок: время не указано/u);
  for (const room of [220, 244, 219]) assert.match(rendered, new RegExp(`ауд\\. ${room}`, "u"));
});

test("missing bell times become notes for any date or group", () => {
  for (const source of [pdf("12.12.26"), pdf("05.12.26", "33ТМ")]) {
    const result = parseAllGroupSchedules(source, { bells });
    assert.equal(result.publishable, true);
    assert.deepEqual(result.errors, []);
    assert.match(result.schedules[0].notes[0].text, /^9-й урок: время не указано/u);
  }
});

test("a confirmed bell in config takes precedence over the note", () => {
  const result = parseAllGroupSchedules(pdf(), {
    bells: { ...bells, saturday: [...bells.saturday, { type: "lesson", number: 9, start: "16:00", end: "16:45" }] },
  });
  const schedule = result.schedules.find(s => s.canonicalGroup === "12ТМ");
  assert.equal(result.publishable, true);
  assert.equal(schedule.timeline.find(e => e.number === 9).start, "16:00");
  assert.equal(schedule.notes.length, 0);
});

test("Saturday without a ninth bell remains searchable by all three teachers and rooms", async () => {
  const { dailyTeacherIndex } = await import("../src/personal/miniapp-directory.js");
  const { summarizeSchedule } = await import("../src/personal/inline.js");
  const { parseGroupSchedule } = await import("../src/schedule/parse.js");
  const { validGroupResult } = await import("../cloudflare/result-schema.js");
  const s = compactSchedule(parseAllGroupSchedules(pdf(), { bells }).schedules[0]);
  assert.equal(s.untimedLessons[0].variants.length, 3);
  assert.match(summarizeSchedule(s), /^3 /u);
  const index = JSON.parse(dailyTeacherIndex("weekend", [{ payload: JSON.stringify(s) }]));
  const late = Object.values(index.teachers).flat().filter(e => e.number === 9);
  assert.deepEqual(late.map(e => [e.teacher, e.room]).sort(), [
    ["Алексеева П.Ю.", "220"], ["Белова А.А.", "244"], ["Волкова Ж.Г.", "219"],
  ]);
  assert.ok(late.every(e => !e.start && !e.end));
  const main = parseGroupSchedule(pdf(), { targetGroup: "12ТМ", bells });
  assert.equal(main.untimedLessons[0].number, 9);
  assert.equal(validGroupResult(main), true);
});
