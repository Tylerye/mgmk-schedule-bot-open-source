import test from "node:test";
import assert from "node:assert/strict";
import { personalFixture, sampleSchedule } from "./helpers/personal-fixture.js";
import { clearDirectoryCache, directoryView } from "../src/personal/miniapp-directory.js";
import { activateWeeklyPlan, weeklySourceCurrent, weeklySourceStatus } from "../src/personal/weekly-plan.js";
import { beginDataset, stageSchedules, finishDataset } from "../src/personal/ingest.js";
import { addDays } from "../src/dates.js";

test("teacher index equals the legacy reader for 40 groups, three weeks and mixed plan days", async () => {
  const { store, sqlite, close } = await personalFixture();
  try {
    const start = "2026-12-07";
    const groups = Array.from({ length: 40 }, (_, i) => (i + 1) + "ТМ");
    for (let d = 0; d < 21; d++) {
      if (d % 7 === 6) continue;
      const date = addDays(start, d);
      const schedule = await sampleSchedule("8Са", date);
      const entries = groups.map((group, i) => {
        const sample = JSON.parse(JSON.stringify(schedule).replaceAll("Иванов А А", ["Иванов А А", "Иванов А", "Иванов Б Б", "Сидоров В В"][i % 4]));
        return { ...sample, group, canonicalGroup: group, displayGroup: group };
      });
      const id = (d + 1).toString(16).padStart(64, "0");
      await beginDataset(store, { id, date, generation: 1, manifest: Object.fromEntries(entries.map(s => [s.canonicalGroup, s.hash])), observations: [] });
      for (let i = 0; i < entries.length; i += 5) await stageSchedules(store, id, entries.slice(i, i + 5));
      await finishDataset(store, id);
    }
    const compare = async count => {
      async function read() {
        clearDirectoryCache();
        const results = [];
        for (const offset of [0, 7, 14]) for (const id of ["иванов|аа", "иванов|бб", "петров|бб", "сидоров|вв", "новиков|"]) {
          const now = new Date(addDays(start, offset) + "T08:00:00Z");
          results.push(await directoryView(store, 1, { kind: "teacher", id, week: true }, now));
        }
        return results;
      }
      const indexed = await read();
      assert.equal(indexed[2].days[0].events[0].groups.length, 40);
      assert.equal(sqlite.prepare("UPDATE settings SET key='old:'||key WHERE key GLOB 'teacher-index:*'").run().changes, count);
      assert.deepEqual(indexed, await read());
      sqlite.exec("UPDATE settings SET key=substr(key,5) WHERE key GLOB 'old:teacher-index:*'");
    };
    await compare(18);
    await activateWeeklyPlan(store, { effectiveFrom: start, previous: null, fingerprint: "a".repeat(64),
      groups: Object.fromEntries(groups.map(label => [label, { label, days: {
        tuesday: { lessons: [[1, "Физика/Иванов А.А.", "321"]], hours: [] },
        wednesday: { lessons: [[2, "Химия/Петров Б.Б.", "320"]], hours: [] },
      } }])) });
    sqlite.exec("DELETE FROM active_versions WHERE date IN ('2026-12-08','2026-12-16','2026-12-22')");
    await compare(19);
  } finally { clearDirectoryCache(); close(); }
});

test("unchanged weekly sync rebuilds a missing or stale plan index once", async t => {
  const { store, sqlite, close } = await personalFixture();
  t.after(close);
  const fingerprint = "a".repeat(64);
  const sync = async () => {
    const status = await weeklySourceStatus(store);
    if (weeklySourceCurrent(status, fingerprint)) return false;
    await activateWeeklyPlan(store, { effectiveFrom: "2026-12-07", fingerprint, previous: status.fingerprint,
      groups: { "8СА": { label: "8СА", days: {} } } });
    return true;
  };
  assert.equal(await sync(), true);
  for (const sql of ["DELETE FROM settings WHERE key='teacher-index:plan'",
    "UPDATE settings SET value='{}' WHERE key='teacher-index:plan'"]) {
    sqlite.exec(sql);
    assert.equal(await sync(), true);
    assert.equal(await sync(), false);
  }
});
