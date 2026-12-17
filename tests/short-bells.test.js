import test from "node:test";
import assert from "node:assert/strict";
import bells from "../config/bells.json" with { type: "json" };
import { validGroupResult } from "../cloudflare/result-schema.js";
import { dayKey } from "../src/dates.js";
import { bellEvents } from "../src/schedule/timeline.js";
import { applyBellSchedule } from "../src/schedule/parse.js";
import { formatScheduleMessage } from "../src/schedule/format.js";
import { formatDaySummary } from "../src/schedule/day.js";
import { selectNextEvent } from "../src/schedule/next.js";
import { compactSchedule, validSchedule } from "../src/personal/ingest.js";
import { previewTeacherCard } from "../src/personal/teacher-card.js";
import { parseAllGroupSchedules } from "../src/personal/parse.js";
import { buildScheduleWidget } from "../src/personal/widget.js";
import { renderPersonal, nextRenderAt, subjectChanges } from "../src/personal/view.js";
import { plannedDay } from "../src/personal/week.js";
import { renderInlineSchedule } from "../src/personal/inline.js";
import { homeworkCalendar, homeworkDates, projectHomework, lessonOver, orderedHomework } from "../src/personal/homework.js";
import { subjectKey } from "../src/personal/subjects.js";
import { miniAppView } from "../src/personal/miniapp.js";
import { directoryView, weeklyTeacherIndex, clearDirectoryCache } from "../src/personal/miniapp-directory.js";

const periods = ["08:15–08:55", "09:00–09:40", "09:50–10:30", "10:35–11:15",
  "11:35–12:15", "12:45–13:25", "13:35–14:15", "14:20–15:00"];
const times = events => events.filter(e => e.type === "lesson").map(e => e.start + "–" + e.end);
const lessons = periods.map((_, i) => [i + 1, "Физика / Тестов А.Б.", "101"]);
const plan = { effectiveFrom: "2026-10-27", label: "2К", days: Object.fromEntries(["wednesday", "thursday"]
  .map(day => [day, { hours: ["information_hour"], lessons }])) };

for (const date of ["2026-12-24", "2026-12-31", "2027-01-06"]) test("short bells across views " + date, async () => {
  const local = time => new Date(date + "T" + time + ":00+03:00");
  const main = applyBellSchedule({ date, lessons: lessons.map(([number]) => ({ number, subject: "Физика" })) }, { bells });
  assert.deepEqual(times(main.timeline), periods);
  assert.doesNotMatch(formatScheduleMessage(main), /Организационный момент|08:10/u);
  assert.match(formatDaySummary(main), /Начало: с 1 урока в 08:15/u);
  assert.match(formatDaySummary(main), /Всего 8 уроков/u);
  assert.equal(main.timeline[0].start, "08:15");
  assert.equal(selectNextEvent(main, local("08:15")).event.number, 1);
  assert.equal(selectNextEvent(main, local("08:55")).minutes, 5);
  assert.equal(selectNextEvent(main, local("11:15")).minutes, 20);
  assert.equal(selectNextEvent(main, local("12:15")).minutes, 30);
  assert.equal(selectNextEvent(main, local("12:45")).event.number, 6);
  assert.equal(selectNextEvent(main, local("15:00")).status, "finished");

  const stamp = date.split("-").reverse().join(".");
  const rows = ["¦гр.¦ур¦Предмет¦Ауд¦Преподаватель¦",
    ...lessons.map(([i]) => "¦" + (i === 1 ? "2К" : "") + "¦" + i + "¦Физика¦101¦Тестов А Б¦"), "Зам. директора по УР"];
  const parsed = parseAllGroupSchedules({ source: { name: stamp + ".pdf" }, text: "РАСПИСАНИЕ " + stamp,
    pageCount: 1, pages: [{ pageNumber: 1, rows: rows.map(line => ({ line })) }] }, { bells });
  assert.equal(parsed.publishable, true);
  const pdf = parsed.schedules[0];
  const now = local("11:20");
  assert.doesNotMatch(buildScheduleWidget(pdf, { language: "ru" }).caption, /08:10|Организационный момент/u);
  // A chat refresh keeps its existing three-minute window. Times in the
  // actual lesson, live timer and next-event response stay exact.
  assert.equal(nextRenderAt(pdf, now), +local("11:36"));
  assert.equal(nextRenderAt(pdf, local("12:20")), +local("12:45"));
  for (const schedule of [pdf, plannedDay(plan, date)]) {
    assert.deepEqual(times(schedule.timeline), periods);
    const text = renderInlineSchedule({ ...schedule, displayGroup: "2К" }, { today: date, now }).text;
    assert.doesNotMatch(text, /Организационный момент|08:10/u);
    assert.deepEqual(text.match(/Обед · [\d:–]+/gu), ["Обед · 11:15–11:35", "Обед · 12:15–12:45"]);
    assert.doesNotMatch(text, /Информационный час/u);
  }
  for (const data of [{ publishedDates: [date], schedules: [pdf] }, { publishedDates: [], schedules: [] },
    { publishedDates: [date], schedules: [] }]) {
    const store = { first: async () => ({ group_id: "2К" }), setting: async (_, fallback) => fallback,
      weekSchedules: async () => ({ plan, ...data }) };
    const screen = JSON.parse(await miniAppView(store, 1, now)).week.days.find(day => day.date === date);
    const group = await directoryView(store, 1, { kind: "group", id: "2К" }, now);
    for (const day of [screen, group.days[0]]) {
      if (data.publishedDates.length && !data.schedules.length) assert.deepEqual(day.events, []);
      else {
        assert.deepEqual(times(day.events), periods);
        assert.equal(day.events[0].type, "lesson");
        assert.equal(day.events.filter(e => e.type === "lunch").length, 2);
      }
    }
  }

  clearDirectoryCache();
  const manifest = JSON.stringify({ effectiveFrom: plan.effectiveFrom, groups: ["2К"] });
  const longPlan = { ...plan, days: { [dayKey(date)]: { hours: [], lessons: [...lessons, [9, "Физика / Тестов А.Б.", "101"]] } } };
  const teacherPlan = weeklyTeacherIndex(JSON.parse(manifest), [["2К", longPlan]]);
  const late = plannedDay(longPlan, date);
  assert.deepEqual(times(late.timeline), periods);
  assert.match(late.notes[0].text, /9-й урок.*Физика/u);
  const extended = applyBellSchedule({ date, lessons: [...main.lessons, { number: 9, subject: "Тест <9>" }] }, { bells });
  assert.equal(validGroupResult(extended), true);
  assert.equal(applyBellSchedule(extended, { bells }).hash, extended.hash);
  assert.match(formatScheduleMessage(extended), /9 урок · время уточните.*\nТест &lt;9&gt;/u);
  const normal = applyBellSchedule({ date, lessons: [...main.lessons, { number: 9, subject: "Тест <9>" }] },
    { bells: { ...bells, shortDates: [] } });
  const reapplied = applyBellSchedule(normal, { bells });
  assert.equal(validGroupResult(reapplied), true);
  assert.equal(reapplied.hash, extended.hash);
  assert.match(formatDaySummary(extended), /Всего 9 уроков/u);
  assert.doesNotMatch(formatDaySummary(extended), /Окончание: в 15/u);
  assert.equal(selectNextEvent(extended, local("15:01")).status, "unknown");
  assert.doesNotMatch(formatScheduleMessage(extended, { mode: "compact", now: local("15:01") }), /заверш/u);

  rows.splice(-1, 0, "¦¦9¦Физика¦101¦Тестов А Б¦", "¦¦10¦Химия¦102¦Тестов А Б¦");
  const extra = compactSchedule(parseAllGroupSchedules({ source: { name: stamp + ".pdf" }, text: "РАСПИСАНИЕ " + stamp,
    pageCount: 1, pages: [{ pageNumber: 1, rows: rows.map(line => ({ line })) }] }, { bells }).schedules[0]);
  assert.equal(validSchedule(extra, { date }, { [extra.canonicalGroup]: extra.hash }), true);
  assert.equal(lessonOver({ date, subject: "Физика" }, extra, local("15:01")), false);
  const calendar = homeworkCalendar({ schedules: [extra], publishedDates: [date] }, date, date);
  const state = { items: [{ group: "2К", date, subject: "Химия" }] };
  assert.equal(projectHomework(state, { group_id: "2К" }, calendar).items[0].date, date);

  assert.equal(orderedHomework(state.items, extra, "2К", date)[0].number, 10);
  assert.match(subjectChanges(pdf, extra).join(" "), /Химия/u);
  assert.deepEqual(homeworkDates(calendar, subjectKey("Химия"), local("23:59")), []);
  const store = { first: async () => ({ plans: manifest }), all: async sql => sql.includes("FROM active_versions") ? []
    : sql.includes("teacherPlan") ? [{ manifest, teacherPlan }] : [{ manifest, key: "weekly:2К", value: JSON.stringify(longPlan) }] };
  for (const [kind, id] of [["teacher", "Тестов А.Б."], ["room", "101"]]) {
    const result = await directoryView(store, 1, { kind, id }, now);
    assert.deepEqual(times(result.days[0].events), periods);
    assert.equal(result.days[0].untimedLessons[0].number, 9);
    assert.match(result.days[0].notes[0], /9-й урок.*Физика/u);
    if (kind === "teacher") assert.match(previewTeacherCard({ label: id }, result.days,
      { action: "full", date }, now, false).text, /9-й урок/u);
  }
});

test("first lesson starts at 08:15 even with an older saved timeline", async () => {
  for (const date of ["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-30", "2026-12-31",
    "2027-01-01", "2027-01-05", "2027-01-06", "2027-01-07"]) {
    const at = time => new Date(date + "T" + time + ":00+03:00");
    const day = plannedDay({ ...plan, days: { [dayKey(date)]: { hours: [], lessons: lessons.slice(0, 3) } } }, date);
    assert.equal(day.timeline[0].start, "08:15");
    const saved = { ...day, canonicalGroup: "8СА", displayGroup: "8Са",
      timeline: [{ type: "assembly", start: "08:10", end: "08:15" }, ...day.timeline] };
    for (const [time, minutes] of [["08:09", 6], ["08:10", 5], ["08:12", 3], ["08:14", 1]]) {
      const next = selectNextEvent(saved, at(time));
      assert.deepEqual([next.status, next.event.number, next.pause, next.minutes], ["next", 1, undefined, minutes]);
    }
    const end = bells.shortDates.includes(date) ? "08:55" : "09:00";
    for (const time of ["08:15", "08:16"]) {
      const current = selectNextEvent(saved, at(time));
      assert.deepEqual([current.status, current.event.number, current.event.end], ["current", 1, end]);
    }
    assert.equal(nextRenderAt(saved, at("08:12")), +at("08:15"));
    const card = time => renderPersonal(saved, { language: "ru" }, { now: at(time) }).parts.join("");
    assert.match(card("08:12"), /Дальше · 08:15/u);
    assert.match(card("08:15"), /Сейчас · до 0[89]:/u);
    assert.doesNotMatch(card("08:12") + formatScheduleMessage(saved), /Организационный момент|08:10/u);
    const store = { first: async () => ({ group_id: "8СА" }), setting: async (_, fallback) => fallback,
      weekSchedules: async () => ({ plan: null, publishedDates: [date], schedules: [saved] }) };
    const screen = JSON.parse(await miniAppView(store, 1, at("08:12"))).week.days.find(d => d.date === date);
    const group = await directoryView(store, 1, { kind: "group", id: "8СА" }, at("08:12"));
    for (const d of [screen, group.days[0]]) assert.equal(d.events[0].start, "08:15");
  }
});

test("weekly homework keys do not leak across PDF, time or plan boundaries", () => {
  const calendar = homeworkCalendar({ schedules: [], publishedDates: ["2026-12-30", "2026-12-31"],
    plan: { ...plan, effectiveFrom: "2026-12-24", days: { thursday: { hours: [], lessons: [lessons[0]] } } } },
  "2026-12-17", "2027-01-14");
  const dates = homeworkDates(calendar, subjectKey("Физика"), new Date("2026-12-17T09:00:00+03:00"));
  assert.deepEqual(dates.map(item => item.date), ["2026-12-24", "2027-01-07", "2027-01-14"]);
  assert.ok(dates.every(item => item.preliminary));
});

test("no recurring exception, no phantom lesson or assembly", () => {
  for (const date of ["2026-12-21", "2026-12-23", "2026-12-25", "2026-12-30", "2027-01-01",
    "2027-01-05", "2027-01-07", "2027-12-24"]) assert.deepEqual(bellEvents(bells, date), bells[dayKey(date)]);
  assert.deepEqual(bellEvents(bells, "2026-09-10"), bells.previous.thursday);
  assert.equal(plannedDay(null, "2026-12-24"), null);
  for (const numbers of [[], [2, 3]]) {
    const day = applyBellSchedule({ date: "2026-12-31", lessons: numbers.map(number => ({ number })) }, { bells });
    assert.equal(day.timeline.some(e => e.type === "assembly"), false);
    assert.equal(day.lessons.length, numbers.length);
  }
});

test("group and bootstrap keep every untimed subgroup and mark, widgets show the only late class", async () => {
  const date = "2026-12-24", now = new Date(date + "T06:00:00Z");
  const build = numbers => compactSchedule(parseAllGroupSchedules({ source: { name: "24.12.2026.pdf" },
    text: "РАСПИСАНИЕ 24.12.2026", pageCount: 1, pages: [{ pageNumber: 1, rows: [
      "¦гр.¦ур¦Предмет¦Ауд¦Преподаватель¦",
      ...numbers.map((n,i) => "¦" + (i ? "" : "2К") + "¦" + n + "¦ТЕСТ" + n + "¦" + (n === 1 ? "СЗ-" : "245") + "¦Тестов А Б¦"),
      "Зам. директора по УР",
    ].map(line => ({ line })) }] }, { bells }).schedules[0]);
  const single = build([9]);
  const widget = buildScheduleWidget(single, { language: "ru" });
  for (const body of [widget.html, widget.caption]) assert.match(body, /ТЕСТ9.*245/u);
  const s = build([1,9,10,11,12,13]);
  s.timeline[0].notes = [{ text: "вся группа" }, { text: "ЛР" }];
  const store = { first: async () => ({ language: "ru", group_id: "2К" }), setting: async (_, fallback) => fallback,
    weekSchedules: async () => ({ schedules: [s], publishedDates: [date] }) };
  const group = (await directoryView(store, 1, { kind: "group", id: "2К" }, now)).days[0];
  const own = JSON.parse(await miniAppView(store, 1, now)).week.days.find(d => d.date === date);
  for (const view of [group, own]) {
    assert.equal(view.notes.length, 10);
    assert.match(view.notes.at(-1), /ТЕСТ13/u);
    assert.deepEqual(view.events[0].notes, ["вся группа", "ЛР"]);
    assert.equal(view.events[0].room, "СЗ");
  }
  assert.equal(s.timeline[0].variants[0].room, "СЗ-");
  assert.match(buildScheduleWidget(s, { language: "ru" }).html, /ТЕСТ13/u);
});
