import test from "node:test";
import assert from "node:assert/strict";
import { parseAllGroupSchedules } from "../src/personal/parse.js";
import { parseGroupSchedule } from "../src/schedule/parse.js";
import { mergedStudentRoom } from "../src/schedule/student-table.js";
import bells from "../config/bells.json" with { type: "json" };

const pdf = lines => ({ source: { name: "16.12.2026.pdf" }, text: "16.12.2026", pageCount: 1,
  pages: [{ pageNumber: 1, rows: ["РАСПИСАНИЕ НА", "СРЕДА 16.12.2026", "¦гр.¦ур¦Предмет¦Ауд¦Преподаватель¦", ...lines,
    "Зам. директора по УР________"].map(line => ({ line })) }] });
const block = (group, seventh) => [`¦${group}¦ 1¦МАТЕМАТИКА ¦245 ¦Иванов А А ¦`,
  ...[2, 3, 4, 5, 6].map(n => `¦ ¦ ${n}¦ФИЗИКА ¦210 ¦Петров Б Б ¦`),
  seventh, "¦ ¦ 8¦БЕЛ.ЛИТ-РА ¦310 Станиславчик Т.Т ¦"];
const glued = "¦ ¦ 7¦БЕЛ.ЛИТ-РА ¦310 Станиславчик Т ¦";

test("room glued to a teacher with one initial keeps all 8 lessons without degrading", () => {
  const result = parseAllGroupSchedules(pdf(block("35ТМ", glued)), { bells });
  assert.equal(result.publishable, true);
  const schedule = result.schedules[0];
  assert.equal(schedule.degraded, undefined);
  assert.equal(schedule.lessons.length, 8);
  const v = schedule.lessons[6].variants[0];
  assert.deepEqual([v.subject, v.room, v.teacher], ["БЕЛ.ЛИТ-РА", "310", "Станиславчик Т"]);
  assert.equal(schedule.lessons[7].variants[0].teacher, "Станиславчик Т.Т");
});

test("8Са main parser accepts the same glued row", () => {
  const schedule = parseGroupSchedule(pdf(block("8Са", glued)), { targetGroup: "8Са", bells });
  assert.equal(schedule.lessons.length, 8);
  const l = schedule.lessons.find(x => x.number === 7);
  assert.ok(JSON.stringify(l).includes("310") && JSON.stringify(l).includes("Станиславчик Т"), JSON.stringify(l));
});

test("existing glued layouts and strict teacher-only branch are unchanged", () => {
  assert.deepEqual(mergedStudentRoom(["", "", "7", "Физика", "310 Иванов А А", ""]), { room: "310", teacher: "Иванов А А" });
  assert.deepEqual(mergedStudentRoom(["", "", "7", "Физика", "Иванов А А", ""]), { room: "", teacher: "Иванов А А" });
  // teacher-only with a single initial is NOT accepted, subjects must not pass as surnames
  assert.equal(mergedStudentRoom(["", "", "7", "Физика", "Станиславчик Т", ""]), null);
  assert.equal(mergedStudentRoom(["", "", "7", "Физика", "ИНФ-Е ТЕХН-ИИ 126", ""]), null);
});

test("text without a room number stays an error", () => {
  assert.equal(mergedStudentRoom(["", "", "7", "Физика", "Станиславчик", ""]), null);
  assert.equal(mergedStudentRoom(["", "", "7", "Физика", "310 Станиславчик", ""]), null);
  const result = parseAllGroupSchedules(pdf(block("35ТМ", "¦ ¦ 7¦БЕЛ.ЛИТ-РА ¦Станиславчик Т ¦")), { bells });
  const schedule = result.schedules[0];
  assert.equal(schedule.degraded?.reason, "columns");
  assert.ok(schedule.lessons.length < 8);
});
