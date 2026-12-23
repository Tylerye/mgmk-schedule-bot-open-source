import test from "node:test";
import assert from "node:assert/strict";
import { accountPrivacy, deleteAccount, deletionState, privacyVersion, purgeAccountStatements } from "../src/personal/privacy.js";
import { TelegramApiError } from "../src/telegram.js";
import { dormantQuery, maintainPersonalRecords, retentionTargets } from "../src/personal/retention.js";
import { rowidCandidates, rowidDeletion } from "../src/rowid-retention.js";
import { diagnosticText } from "../src/personal/delivery.js";
import { miniAppOpenStatements, miniAppUsageStatement, pruneMiniAppUsage } from "../src/personal/miniapp-usage.js";
import { personalFixture } from "./helpers/personal-fixture.js";

const DAY = 86_400_000;
const fixture = () => personalFixture([
  "0005_partial_queue_indexes.sql", "0006_partial_diagnostics_indexes.sql",
  "0007_inbox_uploading_index.sql", "0008_account_privacy.sql", "0009_ideas.sql", "0010_idea_replies.sql", "0013_reviews.sql", "0014_review_photos.sql",
]);

test("reviews use indexed pages, roll over at Minsk midnight and are purged with the account", async t => {
  const { store, sqlite, close } = await fixture(); t.after(close);
  const { reviewsPage, reviewBoard, pruneReviews } = await import("../src/personal/reviews.js");
  const now = Date.parse("2026-12-15T20:59:59Z");
  const post = at => reviewBoard(store, 11, false, { op: "add", text: "Отличный бот" }, new Date(at), async () => true);
  await accountPrivacy(store, 11, { now, channel: "app", accept: privacyVersion });
  assert.equal((await post(now)).reviews.length, 1);
  assert.equal(await post(now), 409);
  assert.equal((await post(now + 1000)).reviews.length, 2);
  for (const [sql, ...args] of [[reviewsPage, 11, 11], pruneReviews(now)]) {
    const plan = sqlite.prepare("EXPLAIN QUERY PLAN " + sql).all(...args).map(row => row.detail).join(" ");
    assert.doesNotMatch(plan, /SCAN (?:reviews|r|review_votes)\b/u);
    assert.match(plan, /SEARCH/u);
  }
  await store.run(...pruneReviews(now + 91 * DAY));
  assert.equal((await store.first("SELECT rows FROM security_storage_counts WHERE name='reviews'")).rows, 1);
  await store.run("UPDATE privacy_accounts SET deleting=1 WHERE user_id=?", 11);
  assert.equal((await deleteAccount(store, 11, now + 2000, async () => {})).deleted, true);
  assert.equal((await store.first("SELECT rows FROM security_storage_counts WHERE name='reviews'")).rows, 0);
});

test("review photos stay pending until the matching post, expire and are removed with the review", async t => {
  const { store, sqlite, close } = await fixture(); t.after(close);
  const {
    beginReviewPhoto, pruneReviewPhotos, readReviewPhoto, reviewAttachmentKey, reviewBoard,
    reviewPhotoSettingKey, reviewRequest, saveReviewPhoto, validReviewPhoto,
  } = await import("../src/personal/reviews.js");
  const now = Date.parse("2026-12-15T12:00:00Z");
  const photo = { t: "p", id: "private_big", u: "unique_big", s: "private_small" };
  assert.equal(validReviewPhoto(photo), true);
  assert.equal(validReviewPhoto({ ...photo, t: "d" }), false);
  assert.equal(validReviewPhoto({ ...photo, s: photo.id }), false);
  assert.equal(validReviewPhoto({ ...photo, extra: 1 }), false);
  assert.deepEqual(reviewRequest({ op: "add", text: "Отзыв с фото", photo: "review_token_1" }),
    { op: "add", text: "Отзыв с фото", photo: "review_token_1" });
  assert.equal(reviewRequest({ op: "add", text: "Отзыв с фото", photo: "short" }), null);
  assert.equal(reviewRequest({ op: "add", text: "Отзыв с фото", photo: 7 }), null);
  for (const id of [11, 12]) await accountPrivacy(store, id, { now, channel: "app", accept: privacyVersion });
  assert.deepEqual(await beginReviewPhoto(store, 11, "review_token_1", now), { ok: true });
  assert.equal((await saveReviewPhoto(store, 11, "review_token_1", photo, now)).ok, true);
  assert.deepEqual(await beginReviewPhoto(store, 11, "review_token_1", now + 1000), { ok: true, existing: true });
  assert.equal((await reviewBoard(store, 11, false, { op: "add", text: "Отзыв с фото", photo: "other_token" },
    new Date(now), async () => true)), 422);
  const added = await reviewBoard(store, 11, false, reviewRequest({ op: "add", text: "Отзыв с фото", photo: "review_token_1" }),
    new Date(now), async () => true);
  const row = added.reviews[0];
  assert.match(row.photo.key, /^[a-f0-9]{24}$/u);
  assert.equal(row.photo.key, await reviewAttachmentKey(photo));
  assert.equal(await store.setting(reviewPhotoSettingKey(11)), null);
  assert.deepEqual(await readReviewPhoto(store, row.id, row.photo.key), { id: "private_small", type: "p" });
  assert.deepEqual(await readReviewPhoto(store, row.id, row.photo.key, true), { id: "private_big", type: "p" });
  assert.equal(await readReviewPhoto(store, row.id, "f".repeat(24), true), null);
  assert.doesNotMatch(JSON.stringify(added), /private_big|private_small|unique_big/u);

  // A stale upload cannot be attached later and is eventually pruned.
  assert.equal((await saveReviewPhoto(store, 12, "review_token_2", photo, now)).ok, true);
  assert.equal(await reviewBoard(store, 12, false, reviewRequest({ op: "add", text: "Поздний отзыв", photo: "review_token_2" }),
    new Date(now + 2 * 3600 * 1000), async () => true), 422);
  const pruneSql = pruneReviewPhotos(now + 2 * 3600 * 1000);
  const plan = sqlite.prepare("EXPLAIN QUERY PLAN " + pruneSql[0]).all(...pruneSql.slice(1)).map(step => step.detail).join(" ");
  assert.match(plan, /SEARCH settings USING (?:PRIMARY KEY|(?:COVERING )?INDEX)/u);
  await store.run(...pruneSql);
  assert.equal(await store.setting(reviewPhotoSettingKey(12)), null);

  // Hiding or deleting the review also drops access to its photo.
  assert.equal((await reviewBoard(store, 11, false, { op: "remove", id: row.id }, new Date(now), async () => true)).ok, true);
  assert.equal(await readReviewPhoto(store, row.id, row.photo.key, true), null);
  assert.equal(await store.first("SELECT photo FROM reviews WHERE id=?", row.id).then(value => value.photo), null);
});

test("Mini App opens use the Minsk day, bounded keys, and survive midnight request reordering", async () => {
  const { sqlite, store, close } = await fixture();
  const before = new Date("2026-12-07T20:59:59Z"), after = new Date("2026-12-07T21:00:00Z");
  try {
    await store.run("INSERT INTO users(user_id,group_id) VALUES(201,'FIXTURE')");
    const prev = miniAppOpenStatements(201, "2026-12-07");
    const next = miniAppOpenStatements(201, "2026-12-08");
    for (const [sql, ...args] of [...prev, miniAppUsageStatement(after), pruneMiniAppUsage(after)]) {
      const plan = sqlite.prepare("EXPLAIN QUERY PLAN " + sql).all(...args).map(row => row.detail);
      assert.ok(plan.every(detail => !/SCAN (?:settings|users|privacy_accounts)\b/u.test(detail)), String(plan));
      console.log("Mini App usage plan:", plan.join(" | ") || "UPSERT target uses the settings primary key");
    }
    for (const day of [prev, prev, next, prev, next]) await store.batch(day);
    assert.equal(await store.setting("appusers:2026-12-07"), 1);
    assert.equal(await store.setting("appusers:2026-12-08"), 1);
    assert.equal(await store.setting("appday:201"), "2026-12-08");
    assert.match(await diagnosticText(store, before, null, { showUpdateRating: true }), /Приложение: сегодня 1 · вчера 0/u);
    assert.match(await diagnosticText(store, after, null, { showUpdateRating: true }), /Приложение: сегодня 1 · вчера 1 · 7 дней в ср\. 0,3/u);
    await store.setSetting("appusers:2026-11-07", 99);
    await store.setSetting("appusers:2026-11-08", 98);
    await store.run(...pruneMiniAppUsage(after));
    assert.equal(await store.setting("appusers:2026-11-07"), null);
    assert.equal(await store.setting("appusers:2026-11-08"), 98);
    await store.run("INSERT INTO privacy_accounts(user_id,last_active_at,deleting) VALUES(201,0,1)");
    await store.batch(miniAppOpenStatements(201, "2026-12-09"));
    assert.equal(await store.setting("appusers:2026-12-09"), null);
    assert.equal(await store.setting("appday:201"), "2026-12-08");
  } finally { close(); }
});

test("consent is explicit and versioned, with one notice per entry surface for existing users", async () => {
  const { store, close } = await fixture();
  try {
    const now = Date.now(), chat = { now, channel: "bot", entry: true };
    assert.deepEqual(await accountPrivacy(store, 201, chat), { allowed: false, prompt: true });
    assert.equal(await store.first("SELECT 1 FROM privacy_accounts WHERE user_id=201"), null);
    assert.equal((await accountPrivacy(store, 201, { ...chat, accept: privacyVersion })).accepted, true);
    assert.equal((await accountPrivacy(store, 201, { ...chat, now: now + 5000, accept: privacyVersion })).accepted, undefined);
    assert.equal((await store.first("SELECT consented_at FROM privacy_accounts WHERE user_id=201")).consented_at, now);
    assert.deepEqual(await accountPrivacy(store, 202, { ...chat, legacy: true }), { allowed: true, prompt: true });
    assert.deepEqual(await accountPrivacy(store, 202, chat), { allowed: true });
    assert.deepEqual(await accountPrivacy(store, 202, { ...chat, channel: "app" }), { allowed: true, prompt: true });
    assert.deepEqual(await accountPrivacy(store, 202, { ...chat, channel: "app" }), { allowed: true });
  } finally { close(); }
});

test("retention and account deletion use bounded indexes and preserve unresolved sends", async () => {
  const { sqlite, store, close } = await fixture();
  try {
    const now = Date.now(), old = now - 195 * DAY;
    const statements = [
      ...Object.values(retentionTargets(now)).flatMap(target =>
        [rowidCandidates(target), rowidDeletion(target, [1])]),
      [dormantQuery, old, 0, 0, 24],
      ...purgeAccountStatements(201),
    ];
    for (const [sql, ...args] of statements) {
      const plan = sqlite.prepare("EXPLAIN QUERY PLAN " + sql).all(...args).map(row => row.detail).join("\n");
      assert.match(plan, /SEARCH/u, sql + "\n" + plan);
      assert.doesNotMatch(plan, /SCAN (?:TABLE )?(?:inbox|jobs|operations|cards|users|settings|privacy_accounts)\b/u, plan);
    }
    await store.run("INSERT INTO users(user_id,paused) VALUES(201,1),(202,1),(203,0)");
    await store.run("INSERT INTO privacy_accounts(user_id,last_active_at) VALUES(201,?),(202,?),(203,?)", old, old, old);
    await store.run("INSERT INTO operations(id,user_id,method,status,started_at) VALUES "
      + "('202:unfinished',202,'sendMessage','uncertain',?),('202:older',202,'sendMessage','succeeded',?),"
      + "('203:alert:campaign',203,'sendMessage','succeeded',?),('203:recent',203,'sendMessage','succeeded',?)", old, old, old, now);
    await store.run("INSERT INTO inbox(update_id,user_id,status,payload,received_at) VALUES (-1,203,'uploading','{}',?),(-2,203,'uploading','{}',?)",
      now - 2 * 3600000, now);
    const result = await maintainPersonalRecords(store, { now, enabled: true, dryRun: false, linked: async () => false });
    assert.equal(result.uploading, 1);
    assert.equal(result.operations, 1);
    assert.equal(result.profiles, 1);
    assert.deepEqual((await store.all("SELECT user_id FROM users ORDER BY user_id")).map(r => r.user_id), [202, 203]);
    assert.deepEqual((await store.all("SELECT id FROM operations ORDER BY id")).map(r => r.id),
      ["202:unfinished", "203:alert:campaign", "203:recent"]);
  } finally { close(); }
});

test("erasure progresses across signed inbox rowids without a user-wide index", async () => {
  const { store, close } = await fixture();
  try {
    const now = Date.now();
    await store.run("INSERT INTO users(user_id,group_id) VALUES(201,'FIXTURE')");
    await store.run("WITH RECURSIVE rows(n) AS (SELECT -300 UNION ALL SELECT n+1 FROM rows WHERE n<300) "
      + "INSERT INTO inbox(update_id,user_id,payload,status,received_at) "
      + "SELECT n,CASE WHEN n%3=0 THEN 201 ELSE 202 END,'{}','done',? FROM rows", now);
    let main = 0, deleted = false;
    for (let rounds = 0; rounds < 8 && !deleted; rounds++) {
      ({ deleted } = await deleteAccount(store, 201, now, async () => { main++; }));
      if (!deleted) assert.equal((await store.user(201)).blocked, 1);
    }
    assert.equal(deleted, true);
    assert.equal(main, 1);
    assert.equal(await store.first("SELECT 1 FROM inbox WHERE user_id=201 LIMIT 1"), null);
    assert.ok(await store.first("SELECT 1 FROM inbox WHERE user_id=202 LIMIT 1"));
  } finally { close(); }
});

test("a failed cross-database erase stops delivery and can be retried", async () => {
  const { store, close } = await fixture();
  try {
    const now = Date.now();
    await store.run("INSERT INTO users(user_id,group_id,next_due) VALUES(201,'FIXTURE',0)");
    await store.setSetting("homework:201", { items: [{ text: "example" }] });
    await store.setSetting("screen-v1:201:12", "receipt");
    await store.setSetting("screen-v1:202:12", "another account");
    await assert.rejects(deleteAccount(store, 201, now, async () => { throw Error("service unavailable"); }), /service unavailable/);
    assert.equal((await store.user(201)).blocked, 1);
    assert.deepEqual(await accountPrivacy(store, 201, { now, channel: "app", accept: privacyVersion }), { allowed: false, deleting: true });
    assert.deepEqual(await deleteAccount(store, 201, now + 5, async id => assert.equal(id, 201)), { deleted: true });
    assert.equal(await store.user(201), null);
    assert.equal(await store.setting("homework:201"), null);
    assert.equal(await store.setting("screen-v1:201:12"), null);
    assert.equal(await store.setting("screen-v1:202:12"), "another account");
    assert.equal(await store.first("SELECT 1 FROM locks WHERE user_id=201"), null);
  } finally { close(); }
});

test("final notice falls back once when the original Telegram message is gone", async () => {
  const { store, close } = await fixture();
  const now = Date.now(), id = 201, calls = [];
  const bot = { async call(method, body) {
    calls.push({ method, ...body });
    if (method === "editMessageText" && body.text.startsWith("Твои"))
      throw new TelegramApiError(method, "message to edit not found", 400);
    if (method === "sendMessage") throw new TelegramApiError(method, "network request failed");
  } };
  try {
    await store.run("INSERT INTO users(user_id) VALUES(?)", id);
    const erase = () => deleteAccount(store, id, now, async () => {}, null, { bot, notice: { messageId: 7 } });
    assert.deepEqual(await erase(), { deleted: true });
    assert.deepEqual(await deletionState(store, id), { missing: true, deleting: false });
    assert.equal((await erase()).missing, true);
    assert.equal(await store.setting(`delete-notice:${id}`), null);
    assert.deepEqual(calls.map(call => [call.method, call.message_id]), [["editMessageText", 7], ["sendMessage", undefined]]);
  } finally { close(); }
});
