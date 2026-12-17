import test from "node:test";
import assert from "node:assert/strict";
import { planEntryVariants, planSubject } from "../src/personal/subjects.js";
import { plannedDay } from "../src/personal/week.js";
import { teacherIndex } from "../src/personal/miniapp-directory.js";

// Cells as the weekly spreadsheet reader joins them (lines with " / ").
test("a weekly cell with several teachers becomes one subgroup per teacher", () => {
  assert.deepEqual(planEntryVariants("ИНОСТР. ЯЗЫК / Ётка В Н/ Хазанова М С", "308 / 312"), [
    { subject: "ИНОСТР. ЯЗЫК", teacher: "Ётка В Н", room: "308" },
    { subject: "ИНОСТР. ЯЗЫК", teacher: "Хазанова М С", room: "312" },
  ]);
  assert.deepEqual(planEntryVariants("ИНОСТР. ЯЗЫК / Ётка В Н /Хазанова М С/ Масловская П Ю", "308").map(v => [v.teacher, v.room]),
    [["Ётка В Н", "308"], ["Хазанова М С", "308"], ["Масловская П Ю", "308"]]);
  assert.deepEqual(planEntryVariants("Физика/Иванов", "210"), [{ subject: "Физика", teacher: "Иванов", room: "210" }]);
  assert.deepEqual(planEntryVariants("БЕЛ. ЛИТ-РА Иванова Т. О.", "210"), [{ subject: "БЕЛ. ЛИТ-РА", teacher: "Иванова Т. О.", room: "210" }]);
  assert.deepEqual(planEntryVariants("РУССКАЯ ЛИТЕРАТУРА/Линда М И)", ""), [{ subject: "РУССКАЯ ЛИТЕРАТУРА", teacher: "Линда М И", room: "" }]);
});

test("a Belarusian і typed in a Russian subject is corrected, real Belarusian text is kept", () => {
  assert.equal(planSubject("РУССКІЙ ЯЗЫК"), "РУССКИЙ ЯЗЫК");
  assert.equal(planEntryVariants("РУССКІЙ ЯЗЫК / Линда М И")[0].subject, "РУССКИЙ ЯЗЫК");
  assert.equal(planSubject("Беларуская літаратура"), "Беларуская літаратура");
  assert.equal(planSubject("ФІЗІКА ЎЗРОВЕНЬ"), "ФІЗІКА ЎЗРОВЕНЬ");
});

test("planned days and the teacher list no longer glue the next teacher's initial on", () => {
  const plan = { effectiveFrom: "2026-12-07", days: { tuesday: { lessons: [
    [1, "РУССКІЙ ЯЗЫК / Линда М И", "210"],
    [2, "ИНОСТР. ЯЗЫК / Ётка В Н/ Хазанова М С", "308 / 312"],
    [3, "ИНОСТР. ЯЗЫК / Ётка В Н/ Масловская П Ю", "308"],
  ], hours: [] } } };
  const day = plannedDay(plan, "2026-12-08");
  assert.equal(day.lessons[0].variants[0].subject, "РУССКИЙ ЯЗЫК");
  assert.equal(day.lessons[1].variants.length, 2);
  const teachers = day.lessons.flatMap(lesson => lesson.variants.map(v => v.teacher));
  assert.deepEqual(teacherIndex(teachers).items.map(item => item.label),
    ["Ётка В.Н.", "Линда М.И.", "Масловская П.Ю.", "Хазанова М.С."]);
});

test("rooms listed with spaces split, cell noise and case do not duplicate a room", async () => {
  const { splitRooms, fold } = await import("../src/personal/miniapp-directory.js");
  assert.deepEqual(splitRooms("329 309"), ["329", "309"]);
  assert.deepEqual(splitRooms("СЗ-"), ["СЗ"]);
  assert.deepEqual(splitRooms("Мастерская 2"), ["Мастерская 2"]);
  assert.equal(fold("сз"), fold("СЗ"));
});

test("8Са is named like other trade groups, stored 8-Сба names show the new one", async () => {
  const { displayGroup } = await import("../src/personal/catalog.js");
  assert.equal(displayGroup("8-Сба"), "8Са");
  assert.equal(displayGroup("8Са"), "8Са");
  assert.equal(displayGroup("9Са"), "9Са");
  assert.equal(displayGroup("22МД"), "22МД");
  const { visibleScheduleKey } = await import("../src/schedule/changes.js");
  const schedule = { date: "2026-12-07", lessons: [], timeline: [{ type: "lesson", number: 1, start: "08:15", end: "09:00", subject: "Физика" }] };
  assert.equal(visibleScheduleKey({ ...schedule, displayGroup: "8-Сба" }), visibleScheduleKey({ ...schedule, displayGroup: "8Са" }),
    "a rename is not a visible schedule change");
});

test("two full XLS names without a separator retain their subgroup order", () => {
  const joined = "ЯЗЫК/ / Иванов В Н/Петрова М С Сидорова П Ю";
  const rooms = "208/ / 312/ / 220";
  const result = planEntryVariants(joined, rooms);
  assert.deepEqual(result, planEntryVariants(joined.replace("С Сидорова", "С/Сидорова"), rooms));
  assert.deepEqual(result.map(x => [x.teacher, x.room]), [["Иванов В Н","208"],["Петрова М С","312"],["Сидорова П Ю","220"]]);
  assert.ok(planEntryVariants(joined, "208/312").every(v => v.room === "208 / 312"));
});
