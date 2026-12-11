import test from "node:test";
import assert from "node:assert/strict";
import catalog from "../config/personal-catalog.json" with { type: "json" };
import { fullTeacherGroup } from "../src/schedule/teacher-groups.js";

test("teacher group labels use an exact match or a single catalog prefix", () => {
  const groups = [
    { id: "1ТМ", displayName: "1Тм" },
    { id: "1ТО" },
    { id: "2СБ", label: "2Сб" },
    { id: "7М" },
    { id: "7МД" },
  ];

  assert.equal(fullTeacherGroup("1ТМ", groups), "1Тм");
  assert.equal(fullTeacherGroup("2C", groups), "2Сб");
  assert.equal(fullTeacherGroup("7М", groups), "7М");
  assert.equal(fullTeacherGroup("1Т", groups), "1Т");
  assert.equal(fullTeacherGroup("99Т", groups), "99Т");
  assert.equal(fullTeacherGroup("Ауд", groups), "Ауд");
  assert.deepEqual(catalog, []);
  assert.equal(fullTeacherGroup("2С"), "2С");
});
