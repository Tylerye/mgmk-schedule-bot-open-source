import test from "node:test";
import assert from "node:assert/strict";
import { changeIdea, cleanIdea, ideaAccountStatements, ideaListStatements, ideaRequest, ideasAllowed, ideasView } from "../src/personal/ideas.js";
import { purgeAccountStatements } from "../src/personal/privacy.js";
import { personalFixture } from "./helpers/personal-fixture.js";

const fixture = () => personalFixture(["0005_partial_queue_indexes.sql", "0006_partial_diagnostics_indexes.sql",
  "0007_inbox_uploading_index.sql", "0008_account_privacy.sql", "0009_ideas.sql", "0010_idea_replies.sql"]);
const now = Date.parse("2026-12-10T12:00:00Z");

test("idea requests accept only bounded plain text and known operations", () => {
  assert.equal(cleanIdea("  Темная‮ тема\u061c\u200e\u200f\n\tв боте  "), "Темная тема в боте");
  assert.equal(cleanIdea("abcd"), null);
  assert.equal(cleanIdea("я".repeat(301)), null);
  assert.equal(cleanIdea("я".repeat(300)).length, 300);
  assert.deepEqual(ideaRequest({ op: "vote", id: "7", on: true }), { op: "vote", id: 7, on: true });
  for (const bad of [{ op: "vote", id: 7 }, { op: "vote", id: -1, on: true }, { op: "status", id: 1, status: "deleted" },
    { op: "drop", id: 1 }, { op: "add", text: 5 }, null]) assert.equal(ideaRequest(bad), null);
  assert.equal(ideasAllowed("owner", 1, "1"), true);
  assert.equal(ideasAllowed("owner", 2, "1"), false);
  assert.equal(ideasAllowed(undefined, 1, "1"), false);
  assert.equal(ideasAllowed("all", 2, "1"), true);
});

test("the wall reads pages from partial indexes, never a full table scan", async () => {
  const { sqlite, close } = await fixture();
  try {
    const [active, done] = ideaListStatements(5).map(([sql, ...args]) =>
      sqlite.prepare("EXPLAIN QUERY PLAN " + sql).all(...args).map(row => row.detail).join("\n"));
    assert.match(active, /SCAN i USING INDEX ideas_active/u);
    assert.match(done, /SCAN i USING INDEX ideas_done/u);
    for (const plan of [active, done]) {
      assert.match(plan, /SEARCH v USING COVERING INDEX .*idea_votes.*\(idea_id=\? AND user_id=\?\)/u);
      assert.doesNotMatch(plan, /USE TEMP B-TREE/u);
    }
    for (const [sql, ...args] of [...ideaListStatements(5), ...ideaAccountStatements(5), ...purgeAccountStatements(5).slice(0, 4)]) {
      const plan = sqlite.prepare("EXPLAIN QUERY PLAN " + sql).all(...args).map(row => row.detail);
      assert.ok(plan.every(detail => !/^SCAN (?:i|ideas|idea_votes|v)\b(?!.*USING)/u.test(detail)), sql + "\n" + plan.join("\n"));
    }
  } finally { close(); }
});

test("hidden ideas do not accept votes and purged idea IDs are never reassigned", async () => {
  const { store, close } = await fixture();
  try {
    await store.run("INSERT INTO users(user_id,group_id) VALUES(1,'A'),(2,'A')");
    assert.equal(await changeIdea(store, 1, { op: "add", text: "Первая идея" }, now, false), "ok");
    const { id } = await store.first("SELECT id FROM ideas");
    assert.equal(await changeIdea(store, 2, { op: "vote", id, on: true }, now, false), "ok");
    assert.equal(await changeIdea(store, 1, { op: "remove", id }, now, false), "ok");
    for (const on of [true, false]) assert.equal(await changeIdea(store, 2, { op: "vote", id, on }, now, false), 404);
    assert.equal((await store.first("SELECT votes FROM ideas WHERE id=?", id)).votes, 1);
    await store.batch(ideaAccountStatements(1));
    assert.equal(await changeIdea(store, 2, { op: "add", text: "Другая идея" }, now, false), "ok");
    assert.ok((await store.first("SELECT id FROM ideas")).id > id);
    assert.equal(await changeIdea(store, 2, { op: "vote", id, on: true }, now, false), 404);
  } finally { close(); }
});

test("account deletion removes the person's votes from counters and their ideas from the wall", async () => {
  const { store, close } = await fixture();
  try {
    await store.run("INSERT INTO users(user_id,group_id) VALUES(1,'A'),(2,'A'),(3,'A')");
    assert.equal(await changeIdea(store, 1, { op: "add", text: "Идея первого человека" }, now, false), "ok");
    assert.equal(await changeIdea(store, 2, { op: "add", text: "Идея второго человека" }, now, false), "ok");
    const [first, second] = (await store.all("SELECT id FROM ideas ORDER BY id")).map(row => row.id);
    for (const [user, id] of [[1, second], [3, second], [2, first], [3, first]])
      assert.equal(await changeIdea(store, user, { op: "vote", id, on: true }, now, false), "ok");
    // Only the author or the owner hides an idea.
    assert.equal(await changeIdea(store, 3, { op: "remove", id: first }, now, false), 404);
    assert.equal(await changeIdea(store, 3, { op: "status", id: first, status: "done" }, now, false), 403);
    await store.batch(ideaAccountStatements(1));
    const view = await ideasView(store, 3, false);
    assert.deepEqual(view.ideas.map(({ id, votes, voted }) => ({ id, votes, voted })), [{ id: second, votes: 1, voted: true }]);
    assert.equal((await store.first("SELECT COUNT(*) n FROM idea_votes WHERE idea_id=? OR user_id=1", first)).n, 0);
  } finally { close(); }
});

test("the owner answers an idea once, can change or take back the answer, and deletes for good", async () => {
  const { store, close } = await fixture();
  try {
    await store.run("INSERT INTO users(user_id,group_id) VALUES(1,'A'),(2,'A'),(9,'A')");
    assert.equal(await changeIdea(store, 1, { op: "add", text: "Темная тема" }, now, false), "ok");
    const { id } = await store.first("SELECT id FROM ideas");
    assert.equal(await changeIdea(store, 2, { op: "vote", id, on: true }, now, false), "ok");

    assert.deepEqual(ideaRequest({ op: "reply", id, text: "  Сделаю\nв V2.2 " }), { op: "reply", id, text: "Сделаю в V2.2" });
    assert.deepEqual(ideaRequest({ op: "reply", id, text: "" }), { op: "reply", id, text: null });
    assert.equal(ideaRequest({ op: "reply", id, text: "я".repeat(501) }), null);
    assert.equal(ideaRequest({ op: "reply", id, text: "   " }), null);
    assert.deepEqual(ideaRequest({ op: "delete", id: String(id) }), { op: "delete", id });

    // Only the owner answers and deletes.
    assert.equal(await changeIdea(store, 1, { op: "reply", id, text: "Мой ответ" }, now, false), 403);
    assert.equal(await changeIdea(store, 1, { op: "delete", id }, now, false), 403);

    assert.equal(await changeIdea(store, 9, { op: "reply", id, text: "Сделаю в V2.2" }, now, true), "ok");
    assert.equal(await changeIdea(store, 9, { op: "reply", id, text: "Уже в работе" }, now, true), "ok");
    const seen = await ideasView(store, 2, false);
    assert.equal(seen.ideas[0].reply, "Уже в работе");
    assert.equal(Object.hasOwn(seen, "replyLimit"), false);
    assert.equal((await ideasView(store, 9, true)).replyLimit, 500);
    assert.equal(await changeIdea(store, 9, { op: "reply", id, text: null }, now, true), "ok");
    assert.equal(Object.hasOwn((await ideasView(store, 2, false)).ideas[0], "reply"), false);

    assert.equal(await changeIdea(store, 9, { op: "delete", id }, now, true), "ok");
    assert.equal(await store.first("SELECT 1 FROM ideas WHERE id=?", id), null);
    assert.equal(await store.first("SELECT 1 FROM idea_votes WHERE idea_id=?", id), null);
    assert.equal(await changeIdea(store, 9, { op: "delete", id }, now, true), 404);
    assert.equal(await changeIdea(store, 9, { op: "reply", id, text: "Поздно" }, now, true), 404);
  } finally { close(); }
});
