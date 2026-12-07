import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { clearDirectoryCache, directoryView } from "../src/personal/miniapp-directory.js";

test("one room spelled in two cases is one list entry whose card keeps every class", async () => {
  clearDirectoryCache();
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE active_versions(date TEXT, dataset_id TEXT, generation INTEGER DEFAULT 1);"
      + "CREATE TABLE snapshots(dataset_id TEXT, payload TEXT);"
      + "CREATE TABLE settings(key TEXT, value TEXT)");
    const date = "2026-11-11";
    db.prepare("INSERT INTO active_versions(date,dataset_id) VALUES (?, ?)").run(date, "sample");
    const insert = db.prepare("INSERT INTO snapshots VALUES (?, ?)");
    for (const [group, room, number, start, end] of [
      ["11А", "120А", 1, "08:15", "09:00"],
      ["12А", "120а", 2, "09:10", "09:55"],
    ]) {
      const timeline = [{ type: "lesson", number, start, end,
        variants: [{ subject: "Математика", room, teacher: "Иванов И.И." }] }];
      insert.run("sample", JSON.stringify({ date, group, timeline }));
    }
    const store = {
      all: (sql, ...args) => db.prepare(sql).all(...args),
      first: (sql, ...args) => db.prepare(sql).get(...args),
    };
    const now = new Date(date + "T08:30:00+03:00");
    const list = await directoryView(store, 100, { kind: "room" }, now);
    assert.deepEqual(list.items, [{ id: "120А", label: "120А" }]);
    const card = await directoryView(store, 100, { kind: "room", id: list.items[0].id, week: true }, now);
    const groups = card.days.find(day => day.date === date).events.flatMap(event => event.groups);
    assert.deepEqual(groups, ["11А", "12А"]);
  } finally {
    db.close();
  }
});
