import test from "node:test";
import assert from "node:assert/strict";
import bells from "../config/bells.json" with { type: "json" };
import { parseAllGroupSchedules } from "../src/personal/parse.js";
import { compactSchedule } from "../src/personal/ingest.js";
import { miniAppView } from "../src/personal/miniapp.js";
import { personalFixture } from "./helpers/personal-fixture.js";

const header = "¦гр.¦ур¦Предмет¦Ауд¦Преподаватель¦";
const pdf = { source: { name: "12.11.26.pdf", id: "synthetic" }, text: "Расписание 12.11.26", pageCount: 1,
  pages: [{ pageNumber: 1, rows: [header, "¦34ТМ¦1¦Физика¦301¦Учитель А А¦", "Зам. директора по УР"].map(line => ({ line })) }] };
const [sample] = parseAllGroupSchedules(pdf, { bells }).schedules.map(compactSchedule);

async function publish(store, date) {
  const schedule = { ...sample, date };
  await store.run("INSERT INTO datasets(id,date,generation,manifest,expected_count,status) VALUES(?,?,1,'{}',1,'ready')", date, date);
  await store.run("INSERT INTO active_versions(date,dataset_id,generation) VALUES(?,?,1)", date, date);
  await store.run("INSERT INTO snapshots(dataset_id,group_id,hash,payload) VALUES(?,?,?,?)", date, "34ТМ", schedule.hash, JSON.stringify(schedule));
}

test("the Mini App gets the next and the previous week as soon as one of their days is published", async t => {
  const { store, close } = await personalFixture();
  t.after(close);
  await store.run("INSERT INTO users(user_id,group_id) VALUES(100,'34ТМ')");
  // Friday 11.12, 15:00 in Minsk: the default week is still 07–12.12.
  const now = new Date("2026-12-11T12:00Z");
  const dates = async (v1 = true) => JSON.parse(await miniAppView(store, 100, now, v1)).week.days.map(day => day.date);
  const [sql, ...args] = store.weekStatement("34ТМ", "2026-11-30", "2027-01-08");
  const plan = (await store.all("EXPLAIN QUERY PLAN " + sql, ...args)).map(row => row.detail);
  assert.ok(plan.some(detail => /SEARCH a USING INDEX .+\(date>\? AND date<\?\)/u.test(detail)));
  assert.ok(plan.some(detail => /SEARCH s USING INDEX .+\(dataset_id=\? AND group_id=\?\)/u.test(detail)));
  assert.ok(plan.some(detail => /SEARCH m USING INDEX .+\(key=\?\)/u.test(detail)));
  assert.ok(plan.some(detail => /SEARCH p USING INDEX .+\(key=\?\)/u.test(detail)));
  assert.ok(plan.every(detail => !/^SCAN (a|s|m|p)\b/u.test(detail)));

  assert.deepEqual(await dates(), ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12"]);

  await publish(store, "2026-12-14");
  const next = await dates();
  assert.deepEqual(next.filter(date => date > "2026-12-12"), ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19"]);
  assert.equal(next.some(date => date < "2026-12-07"), false);
  const monday = JSON.parse(await miniAppView(store, 100, now, true)).week.days.find(day => day.date === "2026-12-14");
  assert.equal(monday.source, "pdf");

  await publish(store, "2026-12-03");
  const both = await dates();
  assert.deepEqual(both.filter(date => date < "2026-12-07"), ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"]);
  assert.equal(new Set(both).size, both.length);
  assert.equal(both.length, 18);

  // The chat week view and older clients keep their days.
  assert.equal((await dates(false)).some(date => date < "2026-12-07" || date > "2026-12-14"), false);
});
