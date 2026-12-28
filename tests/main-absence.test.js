import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { mainSchedule } from "../scripts/main-schedule.js";

const bells = JSON.parse(await readFile(new URL("../config/bells.json", import.meta.url)));
const options = { targetGroup: "8Са", expectedDate: "2026-11-12", bells };
function pdf(line) {
  return { source: { name: "12.11.26.pdf" }, text: "РАСПИСАНИЕ 12.11.26", pageCount: 1,
    pages: [{ pageNumber: 1, rows: ["РАСПИСАНИЕ НА", "ЧЕТВЕРГ 12.11.26", "¦гр.¦ур¦Предмет¦Ауд¦Преподаватель¦",
      line, "Зам. директора по УР________"].map(line => ({ line })) }] };
}

test("only a clean table without the target can skip Main", () => {
  const other = pdf("¦8ТС¦1¦Физика¦210¦Иванов А А¦");
  assert.equal(mainSchedule(other, options), null);
  assert.equal(mainSchedule(pdf("¦8Са¦1¦Физика¦210¦Иванов А А¦"), options).lessons.length, 1);
  assert.throws(() => mainSchedule(pdf("¦8Сба¦1¦Физика¦210¦Иванов А А¦"), options));
  assert.throws(() => mainSchedule(pdf("¦8ТС¦1¦¦210¦Иванов А А¦"), options));
  assert.throws(() => mainSchedule(pdf("¦8Са¦1¦¦210¦Иванов А А¦"), options));
  assert.throws(() => mainSchedule(other, { ...options, expectedDate: "2026-11-13" }));
});
