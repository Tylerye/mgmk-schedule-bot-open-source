import test from "node:test";
import assert from "node:assert/strict";
import { renderMonospaceRow } from "../src/pdf/extract-inprocess.js";
import { teacherRowText } from "../src/schedule/teachers-parse.js";

// Coordinates of a real 04.12.2026 teacher PDF row: one cell typed in a 6pt
// font inside an 8.5pt table. The extractor used to reject the whole PDF.
const smallFontRow = [
  { text: "¦Морозова Е А", x: 57.6, width: 66.41 },
  { text: "¦", x: 134.14, width: 5.11 },
  { text: "к", x: 139.34, width: 3.6 },
  { text: "-", x: 142.94, width: 3.6 },
  { text: "я в 21МД", x: 146.54, width: 28.8 },
  { text: "¦33М¦", x: 175.34, width: 25.54 },
  { text: "¦", x: 216.17, width: 5.11 },
  { text: "¦", x: 236.57, width: 5.11 },
  { text: "¦32М¦32М¦", x: 256.96, width: 45.92 },
];

test("a smaller-font cell keeps every character and every cell border", () => {
  const line = renderMonospaceRow(smallFontRow);
  assert.equal(line, "¦Морозова Е А  ¦к-я в 21МД¦33М¦   ¦   ¦   ¦32М¦32М¦");
  const chars = smallFontRow.map(item => item.text).join("").replace(/\s/gu, "");
  assert.equal(line.replace(/\s/gu, "").length, chars.length);
});

test("rows without collisions keep the plain grid projection", () => {
  const pitch = 5;
  const row = [
    { text: "¦8Са", x: 10, width: 4 * pitch },
    { text: "¦1", x: 10 + 6 * pitch, width: 2 * pitch },
    { text: "¦", x: 10 + 9 * pitch, width: pitch },
  ];
  assert.equal(renderMonospaceRow(row), "¦8Са  ¦1 ¦");
});

test("identical overlapping glyphs such as fake bold are merged, not shifted", () => {
  const row = [
    { text: "¦АБ", x: 0, width: 15 },
    { text: "АБ¦", x: 5.2, width: 15 },
  ];
  assert.equal(renderMonospaceRow(row), "¦АБ¦");
});

test("teacher rows treat a lone dash as an empty slot, not a status", async () => {
  const { parseTeacherSchedules } = await import("../src/schedule/teachers-parse.js");
  const { TEACHERS } = await import("../src/teachers.js");
  const nameCell = teacher => teacher.name.replace(/\./gu, "").padEnd(22);
  const [dashed, ...others] = TEACHERS;
  const lines = [
    `¦${"".padEnd(22)}¦ ПЯТНИЦА 04.12.26`,
    `¦${"".padEnd(22)}¦ 1 ¦ 2 ¦ 3 ¦`,
    `¦${nameCell(dashed)}¦38Т¦ - ¦ - ¦`,
    ...others.map(teacher => `¦${nameCell(teacher)}¦   ¦34Т¦   ¦`),
  ];
  const pitch = 5;
  const rows = lines.map(line => ({ line, items: [{ text: line, x: 0, width: line.length * pitch }] }));
  const pdf = { source: { name: "04.12.26 по преподавателям.pdf" }, text: lines.join(" "), pages: [{ pageNumber: 1, rows }] };
  const bells = { friday: [1, 2, 3].map(number => ({ type: "lesson", number, start: "08:00", end: "08:45" })) };
  const schedule = parseTeacherSchedules(pdf, { bells }).find(s => s.teacherId === dashed.id);
  assert.deepEqual(schedule.lessons.map(l => l.group), ["38Т"]);
  assert.equal(schedule.status, "");
  assert.equal(teacherRowText(rows[2]).includes("38Т"), true);
});
