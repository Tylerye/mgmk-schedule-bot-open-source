import test from "node:test";
import assert from "node:assert/strict";
import { pageRows, renderMonospaceRow } from "../src/pdf/extract-inprocess.js";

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

// 17.12.2026 student PDF: two table columns on one A4 sheet, the right one
// 4pt lower. Interleaving them by Y broke lesson order in 17 of 35 groups.
test("a two-column sheet is read left column first, then right", () => {
  const column = (x, y0, label) => Array.from({ length: 6 }, (_, i) => [
    { text: "¦" + (i ? "    " : label) + "¦ " + (i + 1) + "¦ПРЕДМЕТ", x, y: y0 - i * 10, width: 80 },
    { text: "¦101¦Иванов И И ¦", x: x + 124, y: y0 - i * 10, width: 100 },
  ]).flat();
  const rows = pageRows([...column(57.6, 800, "45Д"), ...column(318.48, 796, "37ТО")], 595.2);
  const numbers = rows.map(row => row.line.match(/¦\s*(\d)¦/u)?.[1]);
  assert.deepEqual(numbers, ["1", "2", "3", "4", "5", "6", "1", "2", "3", "4", "5", "6"]);
  assert.match(rows[0].line, /45Д/u);
  assert.match(rows[6].line, /37ТО/u);
});

test("a single wide table stays one column", () => {
  const items = Array.from({ length: 6 }, (_, i) => [
    { text: "¦45Д ¦ " + (i + 1) + "¦ПРЕДМЕТ", x: 57.6, y: 800 - i * 10, width: 80 },
    { text: "¦101¦Иванов И И     ¦", x: 220, y: 800 - i * 10, width: 100 },
  ]).flat();
  const rows = pageRows(items, 595.2);
  assert.equal(rows.length, 6);
  assert.match(rows[0].line, /Иванов/u);
});

test("a signed left column closes the continuation sheet after the right column", () => {
  const column = (x, group) => Array.from({ length: 5 }, (_, i) =>
    ({ x, y: 800 - i * 10, text: "¦" + group + "¦" + (i + 1) + "¦", width: 70 }));
  const items = [...column(50, "9Са"), ...column(315, "29ТО"),
    { x: 50, y: 745, text: "L----+--", width: 70 },
    { x: 50, y: 720, text: "Зам. директора", width: 100 }];
  const rows = pageRows(items, 595);
  assert.match(rows[0].line, /29ТО/u);
  assert.match(rows[5].line, /9Са/u);
  assert.match(rows.at(-1).line, /^Зам/u);
  items.push({ x: 50, y: 700, text: "¦8Са¦1¦", width: 70 });
  assert.match(pageRows(items, 595)[0].line, /9Са/u);
});

test("a closing signature on the left of the folded last page follows both columns", () => {
  const column = (x, group) => Array.from({ length: 5 }, (_, i) => ({
    text: "¦" + (i ? "" : group) + "¦" + (i + 1) + "¦Предмет¦101¦Тестов И И¦", x, y: 800 - i * 10, width: 200,
  }));
  const signature = { text: "Зам. директора по УР", x: 58, width: 150, y: 700 };
  const left = [...column(58, "9Са"), { text: "L----+--", x: 58, width: 70, y: 740 }], right = column(316, "29ТО");
  const folded = pageRows([...left, signature, ...right], 595);
  assert.match(folded[0].line, /29ТО/u);
  assert.match(folded[5].line, /9Са/u);
  assert.match(folded.at(-1).line, /директора/u);
  assert.match(pageRows([...left, ...right, { ...signature, x: 316 }], 595)[0].line, /9Са/u);
  assert.match(pageRows([...left, { ...signature, y: 785 }, ...right], 595)[0].line, /9Са/u);
});
