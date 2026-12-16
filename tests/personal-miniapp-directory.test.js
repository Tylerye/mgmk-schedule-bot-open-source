import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { clearDirectoryCache, directoryView } from "../src/personal/miniapp-directory.js";

const date = "2026-11-11";
function sample() {
  clearDirectoryCache();
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE active_versions(date TEXT, dataset_id TEXT, generation INTEGER DEFAULT 1);"
    + "CREATE TABLE snapshots(dataset_id TEXT, payload TEXT);"
    + "CREATE TABLE settings(key TEXT, value TEXT)");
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
  return { db, store, now: new Date(date + "T08:30:00+03:00") };
}

test("one room spelled in two cases is one list entry whose card keeps every class", async () => {
  const { db, store, now } = sample();
  try {
    let queries = 0;
    const counted = Object.fromEntries(Object.entries(store).map(([name, read]) =>
      [name, (...args) => { queries++; return read(...args); }]));
    const list = await directoryView(counted, 100, { kind: "room" }, now);
    assert.equal(queries, 3);
    await directoryView(counted, 100, { kind: "teacher" }, now);
    assert.equal(queries, 4);
    assert.deepEqual(list.items, [{ id: "120А", label: "120А" }]);
    const card = await directoryView(store, 100, { kind: "room", id: list.items[0].id, week: true }, now);
    const groups = card.days.find(day => day.date === date).events.flatMap(event => event.groups);
    assert.deepEqual(groups, ["11А", "12А"]);
  } finally {
    db.close();
  }
});

test("concurrent cold requests share one charged read, and a refusal answers busy", async () => {
  const { db, store, now } = sample();
  try {
    const query = { kind: "teacher", id: "Иванов И.И.", week: true };
    let charged = 0;
    const charge = async () => { charged++; await new Promise(resolve => setTimeout(resolve, 20)); return true; };
    const results = await Promise.all(Array.from({ length: 30 }, () => directoryView(store, 100, query, now, { charge })));
    assert.equal(charged, 1);
    for (const result of results) assert.deepEqual(result, results[0]);
    await directoryView(store, 100, query, now, { charge });
    assert.equal(charged, 1, "a cached answer is not charged again");
    clearDirectoryCache();
    assert.deepEqual(await directoryView(store, 100, query, now, { charge: async () => false }), { ok: false, status: "busy" });
  } finally {
    db.close();
  }
});
