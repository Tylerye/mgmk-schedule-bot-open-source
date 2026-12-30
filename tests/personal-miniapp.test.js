import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { miniAppIdentity } from "../cloudflare/miniapp-auth.js";
import { uploadMatchesType, uploadType } from "../cloudflare/miniapp-api.js";
import { appAction, appUpdateId, canAttach } from "../src/personal/miniapp-actions.js";
import { collectHomeworkMedia, validHomeworkMedia } from "../src/personal/homework-media.js";
import { openUpload } from "../cloudflare/miniapp-upload.js";
import { makeFileLink, verifyFileLink } from "../cloudflare/miniapp-file-link.js";
import { miniAppAllowed, miniAppMenuUrl } from "../src/personal/miniapp-access.js";
import { menu } from "../src/personal/view.js";
import { sendWithThemeFallback } from "../src/chat-theme.js";
import { sampleSchedule } from "./helpers/personal-fixture.js";
import { privacyVersion } from "../src/personal/privacy.js";
import { releasePage, releases } from "../src/personal/releases.js";

const now = Date.parse("2026-12-05T16:30:00+03:00");
const token = "123:miniapp-fixture", shared = "miniapp-fixture-shared";
const appUrl = "https://example.invalid/app/";
const owner = 100;
const fileKey = "fixture-file-key";
test("Telegram thumbnails select a small photo without changing the original", () => {
  const photo = width => ({ width, height: 100, file_id: "photo_" + width, file_unique_id: "unique_" + width });
  const pick = (...sizes) => collectHomeworkMedia({ photo: sizes.map(photo) });
  const result = pick(90, 215, 320, 800, 1280);
  assert.equal(result.media.id, "photo_1280");
  assert.equal(result.media.s, "photo_320");
  assert.equal(pick(90, 240, 800, 1200).media.s, "photo_240");
  assert.equal(pick(90, 1200).media.s, undefined);
  assert.ok(validHomeworkMedia(result));
  assert.ok(validHomeworkMedia(pick(1200)));
  for (const change of [{ s: "../file" }, { s: "a".repeat(513) }, { t: "d", s: "photo_320" }])
    assert.ok(!validHomeworkMedia({ ...result, media: { ...result.media, ...change } }));
});
test("each release groups every note once in both languages", () => {
  for (const entry of releases) for (const lang of ["ru", "en"]) {
    const [title, notes] = entry[lang];
    const sections = lang === "en" && entry.enSections || entry.sections;
    assert.equal(notes.length, sections.length, entry.version);
    assert.ok(sections.every(section => ["added", "changed", "fixed"].includes(section)));
    assert.ok([2, 3].includes(title.split(" ").length), title);
  }
});

test("V3.1 opens as the latest release in both languages", () => {
  for (const language of ["ru", "en"]) {
    const release = releasePage({ language }, "0", true);
    assert.match(release.text, / · V3\.1<\/b>/u);
    assert.equal(release.keyboard.inline_keyboard[0][0].callback_data, "personal:updates:v3.0");
    const history = releasePage({ language }, "history", true);
    assert.match(history.text, /V2\.1[\s\S]*◆ <b>V3\.1<\/b>/u);
    assert.ok(history.keyboard.inline_keyboard.flat().some(button => button.callback_data === "personal:updates:v3.1"));
  }
});
function signed(id = owner, time = now, user = true) {
  const fields = new URLSearchParams({ query_id: "fixture", auth_date: String(time / 1000), signature: "test-signature" });
  if (user) fields.set("user", JSON.stringify({ id, first_name: "Test & Test" }));
  fields.sort();
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  const check = Array.from(fields, ([name, value]) => name + "=" + value).join("\n");
  fields.set("hash", createHmac("sha256", secret).update(check).digest("hex"));
  return "tma " + fields.toString();
}

test("Telegram initData authenticates the signed identity and enforces length and time", async () => {
  assert.equal(await miniAppIdentity(signed(), token, now), owner);
  assert.equal(await miniAppIdentity(signed(owner, now - 86400000), token, now), owner);
  assert.equal(await miniAppIdentity(signed(owner, now + 300000), token, now), owner);
  for (const header of [signed().replace("fixture", "forged"), signed(owner, now - 86401000), signed(owner, now + 301000),
    signed(owner, now, false), signed() + "&" + "x".repeat(4096), signed() + "&user=%7B%22id%22%3A200%7D"]) {
    assert.equal(await miniAppIdentity(header, token, now), null);
  }
});

async function withAccountWorkers(check, preview = "owner") {
  const [mainScript, personalScript] = await Promise.all([instrumented("cloudflare/worker.js"), instrumented("personal/worker.js")]);
  const base = { modules: true, compatibilityDate: "2026-09-14", compatibilityFlags: ["nodejs_compat"] };
  const bindings = { ADMIN_USER_ID: String(owner), PERSONAL_ENABLED: "true", PERSONAL_SHARED_SECRET: shared, BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET: "privacy-test-hook", MINIAPP_URL: appUrl, MINIAPP_PREVIEW: preview, TEACHER_BRANDED_MENU: "true",
    WORKER_PUBLIC_ORIGIN: "https://example.invalid", DRIVE_FOLDER_ID: "fixture_schedule_folder" };
  const telegram = [];
  const outboundService = async request => {
    const url = new URL(request.url);
    assert.equal(url.hostname, "api.telegram.org");
    const method = url.pathname.split("/").at(-1);
    if (url.pathname.startsWith("/file/bot"))
      return new Response(new Uint8Array([255, 216, 255, 217]), { headers: { "content-type": "image/jpeg", "content-length": "4" } });
    if (method === "sendPhoto") {
      const form = await request.formData();
      telegram.push({ method, chat_id: form.get("chat_id") });
      return Response.json({ ok: true, result: { message_id: 100 + telegram.length, photo: [
        { file_id: "review_small", file_unique_id: "review_unique_small", width: 200, height: 200 },
        { file_id: "review_big", file_unique_id: "review_unique_big", width: 800, height: 800 },
      ] } });
    }
    if (method === "getFile") {
      const form = await request.formData();
      const id = form.get("file_id");
      telegram.push({ method, file_id: id });
      if (id !== "review_small" && id !== "review_big")
        return Response.json({ ok: false, error_code: 400 }, { status: 400 });
      return Response.json({ ok: true, result: { file_id: id, file_path: "photos/" + id + ".jpg", file_size: 4 } });
    }
    telegram.push({ method, ...await request.json() });
    return Response.json({ ok: true, result: true });
  };
  const mf = new Miniflare(convertV4MiniflareOptions({ workers: [
    { ...base, name: "main", script: mainScript, bindings, outboundService, d1Databases: { DB: "legacy" }, serviceBindings: { PERSONAL: "personal" } },
    { ...base, name: "personal", script: personalScript, bindings, outboundService, d1Databases: { DB: "personal" }, serviceBindings: { SELF: "personal", LEGACY: "main" } },
  ] }));
  try {
    const [main, personal, db, mainDb] = await Promise.all([mf.getWorker("main"), mf.getWorker("personal"), mf.getD1Database("DB", "personal"), mf.getD1Database("DB", "main")]);
    await Promise.all([main, personal].map(worker => worker.fetch("http://local/test/mode?mode=all")));
    for (const [database, dir] of [[db, "personal/migrations"], [mainDb, "migrations"]]) {
      for (const name of (await readdir(dir)).filter(name => name.endsWith(".sql")).sort()) {
        const sql = (await readFile(dir + "/" + name, "utf8")).replace(/--[^\n]*/gu, "").replace(/;\s*END;/giu, "__END__;");
        for (const part of sql.split(";")) if (part.trim()) await database.prepare(part.replaceAll("__END__", "; END;")).run();
      }
    }
    const app = (path, body = {}, id = owner) => main.fetch("http://local/app/api/" + path, { method: "POST",
      headers: { authorization: signed(id) }, body: JSON.stringify(body) });
    const webhook = body => main.fetch("http://local/telegram/webhook", { method: "POST",
      headers: { "x-telegram-bot-api-secret-token": "privacy-test-hook" }, body: JSON.stringify(body) });
    const chat = id => ({ id, type: "private" });
    const data = (id, text) => ({ message_id: 7, chat: chat(id), from: { id }, text });
    await check({ main, personal, db, mainDb, app, webhook, chat, data, telegram });
  } finally { await mf.dispose(); }
}

test("first student launch uses the catalog and consent, then saves through the shared group inbox", () =>
  withAccountWorkers(async ({ db, app, main, personal }) => {
    const id = 222;
    const call = (path, body) => app(path, body, id);
    const action = { action: "group:8СА", onboarding: true, requestId: "pick-group-1" };
    await db.prepare("INSERT INTO catalog(id,payload) VALUES(?,?)").bind("8СА",
      JSON.stringify({ id: "8СА", displayName: "8-Сба", dates: ["2026-12-01"] })).run();
    await main.fetch("http://local/test/read-limit");
    const denied = await (await call("bootstrap?v=1")).json();
    assert.equal(denied.status, "consent");
    assert.equal(denied.onboardGroups, undefined);
    assert.equal((await call("action", action)).status, 403);
    const start = await (await call("consent", { version: privacyVersion })).json();
    assert.deepEqual(start.onboardGroups, [{ id: "8СА", label: "8Са" }]);
    assert.deepEqual((await (await call("bootstrap?v=1")).json()).onboardGroups, start.onboardGroups);
    assert.equal((await call("action", { ...action, requestId: "fake-group", action: "group:99ТС" })).status, 422);
    assert.equal(await db.prepare("SELECT 1 FROM users WHERE user_id=?").bind(id).first(), null);
    const result = await (await call("action", action)).json();
    assert.equal(result.status, "ready");
    assert.equal(result.group.id, "8СА");
    assert.equal(result.onboardGroups, undefined);
    assert.equal((await call("action", action)).status, 200);
    assert.equal(await db.prepare("SELECT count(*) n FROM inbox WHERE user_id=? AND status='done'").bind(id).first("n"), 1);
    assert.equal((await main.fetch("http://local/test/meters").then(r => r.json())).browse, 2);

    const quiet = 225;
    await app("consent", { version: privacyVersion }, quiet);
    const only = await (await app("action", { ...action, requestId: "app-only-group", appOnly: true }, quiet)).json();
    assert.equal(only.group.id, "8СА");
    assert.equal(only.settings.paused, true);
    assert.equal(await db.prepare("SELECT count(*) n FROM jobs WHERE user_id=?").bind(quiet).first("n"), 0);

    const lesson = await sampleSchedule("8Са", "2026-12-05");
    await db.prepare("INSERT INTO datasets(id,date,generation,manifest,expected_count,status) VALUES(?,?,1,'{}',1,'ready')").bind(lesson.date, lesson.date).run();
    await db.prepare("INSERT INTO active_versions(date,dataset_id,generation) VALUES(?,?,1)").bind(lesson.date, lesson.date).run();
    await db.prepare("INSERT INTO snapshots(dataset_id,group_id,hash,payload) VALUES(?,?,?,?)")
      .bind(lesson.date, "8СА", lesson.hash, JSON.stringify(lesson)).run();
    const meter = () => personal.fetch("http://local/test/meters").then(r => r.json());
    const costs = [];
    for (const student of [223, 224]) {
      await db.prepare("INSERT INTO users(user_id,language,screen) VALUES(?,'en','groups:7')").bind(student).run();
      await db.prepare("INSERT INTO privacy_accounts(user_id,consent_version,last_active_at) VALUES(?,2,?)").bind(student, now).run();
      const before = await meter();
      if (student === 223) {
        const response = await personal.fetch("http://local/inbox", { method: "POST", headers: { authorization: "Bearer " + shared },
          body: JSON.stringify({ userId: student, update_id: 501, action: action.action, preview: true,
            messageId: 7, acknowledged: true, requirePrivacy: true }) });
        assert.equal(response.status, 200);
      } else {
        const open = await (await app("bootstrap?v=1", {}, student)).json();
        assert.equal(open.lang, "en");
        assert.ok(open.onboardGroups.length);
        const saved = await (await app("action", action, student)).json();
        assert.equal(saved.lang, "en");
        assert.equal(saved.status, "ready");
      }
      const after = await meter();
      costs.push({ reads: after.reads - before.reads, writes: after.writes - before.writes });
      assert.equal(await db.prepare("SELECT count(*) n FROM jobs WHERE user_id=? AND kind='card'").bind(student).first("n"), 1);
    }
    console.log("New student Personal D1 through enqueue, chat vs app including bootstrap:", JSON.stringify(costs));
    assert.ok(costs[1].writes <= costs[0].writes + 1);
  }, "all"));

test("reviews require consent, keep a daily marker, hide identities and cascade on account deletion", () =>
  withAccountWorkers(async ({ db, app, telegram, personal }) => {
    const post = { op: "add", text: "Удобно смотреть пары" };
    const call = (user, body) => app("reviews", body, user);
    const ok = async (user, body) => {
      const result = await call(user, body);
      assert.equal(result.status, 200);
      return result.json();
    };
    const first = 401, second = 402;
    assert.equal((await call(first, post)).status, 403);
    for (const id of [first, second, owner]) await app("consent", { version: privacyVersion }, id);
    const meter = () => personal.fetch("http://local/test/meters").then(r => r.json());
    const before = await meter();
    const [review] = (await ok(first, post)).reviews;
    const after = await meter();
    assert.ok(review.mine);
    const id = review.id, vote = { op: "vote", id, on: true }, remove = { op: "remove", id };
    const voted = await ok(second, vote);
    const end = await meter();
    console.log("Review post and vote (reads, writes)", [after.reads-before.reads, after.writes-before.writes], [end.reads-after.reads, end.writes-after.writes]);
    assert.deepEqual(Object.keys(voted.reviews[0]).sort(), ["day", "id", "mine", "text", "voted", "votes"]);
    assert.equal(voted.reviews[0].mine, false);
    assert.equal((await ok(second, vote)).reviews[0].votes, 1);
    assert.equal((await ok(second, { ...vote, on: false })).reviews[0].votes, 0);
    assert.equal((await call(first, vote)).status, 403);
    assert.equal((await call(second, remove)).status, 404);
    assert.equal((await ok(first, remove)).reviews.length, 0);
    assert.equal((await call(first, post)).status, 409);
    const another = (await ok(second, post)).reviews[0];
    await ok(first, { ...vote, id: another.id });
    await db.prepare("DELETE FROM privacy_accounts WHERE user_id=?").bind(first).run();
    const list = (await ok(owner, { op: "list" })).reviews;
    assert.equal(list[0].votes, 0);
    assert.equal((await ok(owner, { ...remove, id: another.id })).reviews.length, 0);
    assert.equal(telegram.length, 0);
  }, "all"));

test("reviews attach one uploaded photo and expose it only to signed accounts", () =>
  withAccountWorkers(async ({ db, main, app, telegram }) => {
    const first = 401, second = 402;
    for (const id of [first, second, owner]) await app("consent", { version: privacyVersion }, id);
    const upload = async (user, key, bytes = [255, 216, 255, 217]) => {
      const form = new FormData();
      form.set("requestId", key);
      form.set("file", new File([new Uint8Array(bytes)], "photo.jpg", { type: "image/jpeg" }));
      const encoded = new Response(form);
      return main.fetch("http://local/app/api/review-media", { method: "POST",
        headers: { authorization: signed(user), "content-type": encoded.headers.get("content-type") },
        body: await encoded.arrayBuffer() });
    };
    assert.equal((await upload(first, "review_bad_photo", [1, 2, 3, 4])).status, 400);
    assert.equal(telegram.length, 0);
    const uploaded = await upload(first, "review_photo_1");
    assert.equal(uploaded.status, 200);
    assert.deepEqual(await uploaded.json(), { ok: true, photo: "review_photo_1" });
    const sends = telegram.filter(call => call.method === "sendPhoto").length;
    assert.equal(sends, 1);
    // The same request id is idempotent while the upload is still pending.
    assert.equal((await upload(first, "review_photo_1")).status, 200);
    assert.equal(telegram.filter(call => call.method === "sendPhoto").length, sends);
    // A photo token must match the pending upload.
    assert.equal((await app("reviews", { op: "add", text: "Отзыв с фото", photo: "wrong_token_123" }, first)).status, 422);
    const added = await app("reviews", { op: "add", text: "Отзыв с фото", photo: "review_photo_1" }, first);
    assert.equal(added.status, 200);
    assert.equal(await db.prepare("SELECT 1 FROM settings WHERE key=?").bind(`review-photo:${first}`).first(), null);
    const list = await app("reviews", { op: "list" }, second).then(response => response.json());
    const review = list.reviews[0];
    assert.equal(review.mine, false);
    assert.match(review.photo.key, /^[a-f0-9]{24}$/u);
    assert.deepEqual(Object.keys(review.photo), ["key"]);
    assert.doesNotMatch(JSON.stringify(list), /review_small|review_big|unique|401/u);
    const preview = await app("review-file", { id: review.id, key: review.photo.key }, second);
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get("content-type"), "image/jpeg");
    assert.deepEqual([...new Uint8Array(await preview.arrayBuffer())], [255, 216, 255, 217]);
    const full = await app("review-file", { id: review.id, key: review.photo.key, full: true }, second);
    assert.equal(full.status, 200);
    assert.equal((await app("review-file", { id: review.id, key: "f".repeat(24) }, second)).status, 404);
    assert.equal((await main.fetch("http://local/app/api/review-file", { method: "POST" })).status, 403);
    // Another post on the same day is refused and keeps the daily marker.
    assert.equal((await app("reviews", { op: "add", text: "Повтор" }, first)).status, 409);
    // Hiding the review removes its photo from the public endpoint.
    assert.equal((await app("reviews", { op: "remove", id: review.id })).status, 200);
    assert.equal((await app("review-file", { id: review.id, key: review.photo.key }, second)).status, 404);
    // A pending upload is discarded with the account.
    assert.equal((await upload(second, "review_photo_2")).status, 200);
    assert.ok(await db.prepare("SELECT 1 FROM settings WHERE key=?").bind(`review-photo:${second}`).first());
    await app("delete", { confirm: true }, second);
    assert.equal(await db.prepare("SELECT 1 FROM settings WHERE key=?").bind(`review-photo:${second}`).first(), null);
  }, "all"));

test("cold search and a newcomer application still work after the shared directory read threshold", () =>
  withAccountWorkers(async ({ db, main, app, telegram }) => {
    const id = 222, lesson = await sampleSchedule("22МД", "2026-12-05");
    const api = (path, body) => app(path, body, id);
    const ok = async (path, body) => {
      const response = await api(path, body);
      assert.equal(response.status, 200, path);
      return response.json();
    };
    await db.prepare("INSERT INTO datasets(id,date,generation,manifest,expected_count,status) VALUES(?,?,1,'{}',1,'ready')").bind(lesson.date, lesson.date).run();
    await db.prepare("INSERT INTO active_versions(date,dataset_id,generation) VALUES(?,?,1)").bind(lesson.date, lesson.date).run();
    await db.prepare("INSERT INTO snapshots(dataset_id,group_id,hash,payload) VALUES(?,?,?,?)")
      .bind(lesson.date, "22МД", lesson.hash, JSON.stringify(lesson)).run();
    await db.prepare("INSERT INTO catalog(id,payload) VALUES('22МД','{}')").run();
    await db.prepare("INSERT INTO budgets(day,rows_read) VALUES(?,757116)").bind(lesson.date).run();
    assert.equal((await ok("consent", { version: privacyVersion })).status, "no-group");
    await main.fetch("http://local/test/read-limit");
    assert.equal((await ok("bootstrap?v=1")).status, "no-group");
    const list = async kind => (await ok("directory", { kind })).items;
    const [group] = await list("group"), teachers = await list("teacher");
    const week = (kind, item) => ok("directory", { kind, id: item.id, week: true });
    assert.equal(teachers.length, 2);
    for (const person of teachers) await week("teacher", person);
    await week("room", (await list("room"))[0]);
    await week("group", group);
    assert.equal((await main.fetch("http://local/test/meters").then(r => r.json())).browse, 8);
    await db.prepare("UPDATE active_versions SET generation=2 WHERE date=?").bind(lesson.date).run();
    const used = n => db.prepare("UPDATE settings SET value=json_set(value,'$.used',?) WHERE key='directory:reserve'").bind(n).run();
    await used(200);
    assert.equal((await api("directory", { kind: "room", application: true })).status, 503);
    const form = { key: teachers[0].id, label: "ignored", curator: group.label };
    const result = await ok("teacher", form);
    assert.equal(result.status, "no-group");
    assert.deepEqual(result.teacher, { status: "pending", key: form.key, label: teachers[0].label, curator: group.label });
    await ok("teacher", form);
    assert.deepEqual(telegram.map(call => call.chat_id).sort(), [owner, id]);
    await db.prepare("UPDATE active_versions SET generation=3 WHERE date=?").bind(lesson.date).run();
    await used(240);
    assert.equal((await api("teacher", form)).status, 503);
    assert.equal(telegram.length, 2);
  }, "all"));

test("curator can only assign personal lessons in the group and receives one immediate copy", () =>
  withAccountWorkers(async ({ main, personal, db, mainDb, app, telegram }) => {
    await app("consent", { version: privacyVersion });
    const instant = Date.parse("2026-12-14T03:29:00+03:00");
    await Promise.all([main, personal].map(w => w.fetch("http://local/test/time?at=" + instant)));
    const api = body => main.fetch("http://local/app/api/teacher-hw", { method: "POST",
      headers: { authorization: signed(owner, instant) }, body: JSON.stringify(body) });
    const seat = { status: "approved", key: "иванов|аа", label: "Иванов А. А.", curator: "8Са" };
    await mainDb.prepare("INSERT INTO teacher_settings VALUES('apply:100',?)").bind(JSON.stringify(seat)).run();
    const lesson = await sampleSchedule("8Са", "2026-12-14");
    for (const e of [...lesson.lessons, ...lesson.timeline]) for (const v of e.variants ?? []) if (v.subject === "МАТЕМАТИКА") v.subject = "Производственное обучение";
    await db.prepare("INSERT INTO datasets(id,date,generation,manifest,expected_count,status) VALUES(?,?,1,'{}',1,'ready')").bind(lesson.date, lesson.date).run();
    await db.prepare("INSERT INTO active_versions(date,dataset_id,generation) VALUES(?,?,1)").bind(lesson.date, lesson.date).run();
    await db.prepare("INSERT INTO snapshots(dataset_id,group_id,hash,payload) VALUES(?,?,?,?)")
      .bind(lesson.date, "8СА", lesson.hash, JSON.stringify(lesson)).run();
    const meters = () => Promise.all([main, personal].map(w => w.fetch("http://local/test/meters").then(r => r.json())));
    let prev = await meters();
    async function run(body) {
      const start = Date.now();
      const response = await api(body);
      const current = await meters();
      console.log("Curator", body.op, response.status, Date.now() - start, "ms",
        current.map((x, i) => [x.reads - prev[i].reads, x.writes - prev[i].writes]));
      assert.equal(current[1].writes, prev[1].writes);
      prev = current;
      return response;
    }
    const opts = await (await run({ op: "options" })).json();
    const task = { op: "add", group: seat.curator, subject: "ПРОИЗВ.ОБУЧ", text: "№\t1\nА < Б", date: "2026-12-15" };
    const added = await run(task);
    assert.equal(added.status, 200);
    assert.ok(opts.lessons.some(l => l.group === task.group && l.subject === "Производственное обучение"));
    const { item } = await added.json();
    assert.equal(item.subject, "Производственное обучение");
    assert.ok(opts.lessons.filter(l => !l.hour).every(l => l.subject === item.subject));
    assert.deepEqual(opts.lessons.filter(l => l.hour).map(l => [l.hour, l.group, l.date]),
      [["curator_hour", seat.curator, lesson.date]]);
    assert.equal((await run(task)).status, 200);
    for (let i = 0; i < 30 && !telegram.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(telegram.length, 1);
    assert.equal(telegram[0].chat_id, owner);
    assert.match(telegram[0].text, /<blockquote>№ 1\nА &lt; Б<\/blockquote>\nОтправлено группе 8Са$/u);
    const button = telegram[0].reply_markup.inline_keyboard[0][0];
    assert.equal(button.style, "primary");
    assert.ok(button.icon_custom_emoji_id);
    assert.equal(button.text, "Открыть в приложении");
    assert.equal(telegram[0].disable_notification, false);
    assert.equal(item.text, "№ 1\nА < Б");
    await db.prepare("INSERT INTO users(user_id,language,sound) VALUES(100,'en',0) ON CONFLICT(user_id) DO UPDATE SET language='en',sound=0").run();
    await db.prepare("INSERT INTO users(user_id,group_id) VALUES(801,'8СА'),(802,'8СА')").run();
    const other = await run({ ...task, text: "Second" });
    assert.equal(other.status, 200);
    assert.equal((await run({ ...task, text: "Second" })).status, 200);
    assert.deepEqual(telegram.slice(1).map(m => m.chat_id).sort(), [100, 801]);
    const receipt = telegram.slice(1).find(m => m.chat_id === owner);
    assert.equal(receipt.disable_notification, true);
    assert.match(receipt.text, /New homework[\s\S]*Sent to group 8Са$/u);
    assert.equal(receipt.reply_markup.inline_keyboard[0][0].text, "Open in the app");
    const student = telegram.find(m => m.chat_id === 801);
    assert.match(student.text, /<blockquote>Second<\/blockquote>$/u);
    assert.equal((await run({ op: "edit", id: item.id, text: "№ 2", date: task.date })).status, 200);
    for (const [invalid, reason] of [[{ subject: "Физика" }, "lesson"], [{ date: "2026-12-13" }, "date"]]) {
      const bad = await run({ ...task, ...invalid });
      assert.equal(bad.status, 400);
      assert.deepEqual(await bad.json(), { ok: false, reason });
    }
    assert.equal((await run({ ...task, group: "9Са", curator: "9Са" })).status, 400);
    await mainDb.prepare("UPDATE teacher_settings SET value=? WHERE key='apply:100'").bind(JSON.stringify({ ...seat, key: "тестов|аа" })).run();
    assert.equal((await run(task)).status, 400);
  }, "owner,801"));

test("teacher without group: cold add, cached options, edit, language and bot start", () =>
  withAccountWorkers(async ({ main, personal, db, mainDb, app, webhook, data }) => {
    await app("consent", { version: privacyVersion });
    const teacherNow = Date.parse("2026-12-14T03:29:00+03:00");
    const clock = time => Promise.all([main, personal].map(w => w.fetch("http://local/test/time?at=" + time)));
    await clock(teacherNow);
    const teacherApp = (path, body) => main.fetch("http://local/app/api/" + path, { method: "POST",
      headers: { authorization: signed(owner, teacherNow) }, body: JSON.stringify(body) });
    await db.prepare("INSERT INTO users(user_id,sound,paused) VALUES(?,0,1) "
      + "ON CONFLICT(user_id) DO UPDATE SET sound=0,paused=1").bind(owner).run();
    const beforeApproval = await teacherApp("bootstrap?v=1", {}).then(r => r.json());
    assert.equal(beforeApproval.teacherSettings, undefined);
    assert.equal(beforeApproval.subscription, undefined);
    await mainDb.prepare("INSERT INTO teacher_settings VALUES('apply:100',?)")
      .bind(JSON.stringify({ status: "approved", key: "иванов|аа", label: "Иванов А. А." })).run();
    const approved = await teacherApp("bootstrap?v=1", {}).then(r => r.json());
    assert.deepEqual(approved.teacherSettings, { sound: false, paused: true });
    const change = async key => teacherApp("action", { action: "toggle:" + key, requestId: "teacher_pref_" + key })
      .then(async r => { assert.equal(r.status, 200); return (await r.json()).teacherSettings; });
    assert.deepEqual(await change("sound"), { sound: true, paused: true });
    assert.deepEqual(await change("paused"), { sound: true, paused: false });
    const lesson = await sampleSchedule("8Са", "2026-12-14");
    await db.prepare("INSERT INTO datasets(id,date,generation,manifest,expected_count,status) VALUES(?,?,1,'{}',1,'ready')").bind(lesson.date, lesson.date).run();
    await db.prepare("INSERT INTO active_versions(date,dataset_id,generation) VALUES(?,?,1)").bind(lesson.date, lesson.date).run();
    await db.prepare("INSERT INTO snapshots(dataset_id,group_id,hash,payload) VALUES(?,?,?,?)")
      .bind(lesson.date, "8СА", lesson.hash, JSON.stringify(lesson)).run();
    const costs = async () => Promise.all([main, personal].map(w => w.fetch("http://local/test/meters").then(r => r.json())));
    let prev = await costs();
    async function meter(label) {
      const current = await costs();
      console.log(label, current.map((x, i) => [x.reads - prev[i].reads, x.writes - prev[i].writes]));
      if (label === "cached options") assert.equal(current[1].reads - prev[1].reads, 2);
      if (label === "cached edit" || label === "cached add") assert.ok(current[1].reads - prev[1].reads <= 18);
      if (label.includes("add") || label.includes("cached")) assert.equal(current[1].writes, prev[1].writes);
      prev = current;
    }
    const add = { op: "add", group: "8Са", subject: "МАТЕМАТИКА", text: "№ 42", date: lesson.date };
    const cold = await teacherApp("teacher-hw", add);
    await meter("cold add");
    assert.equal(cold.status, 200);
    const issued = (await cold.json()).item;
    const opts = await teacherApp("teacher-hw", { op: "options" });
    assert.ok((await opts.json()).lessons.some(l => l.group === add.group && l.subject === add.subject));
    await meter("cached options");
    assert.equal((await teacherApp("teacher-hw", { op: "edit", id: issued.id, text: "№ 43", date: lesson.date })).status, 200);
    await meter("cached edit");
    assert.equal((await teacherApp("teacher-hw", { ...add, text: "№ 44" })).status, 200);
    await meter("cached add");
    for (const lang of ["en", "ru"]) {
      const result = await teacherApp("action", { action: "lang:" + lang, requestId: "teacher_lang_" + lang });
      await meter("language " + lang);
      assert.equal(result.status, 200);
      const view = await result.json();
      assert.equal(view.status, "no-group");
      assert.equal(view.teacher.status, "approved");
      assert.equal(view.lang, lang);
      const card = await webhook({ update_id: lang === "en" ? 6001 : 6002, message: data(owner, "/start") });
      const botReply = await card.json();
      assert.match(botReply.text, lang === "en" ? /Schedule · /u : /Расписание · /u);
      assert.equal(botReply.reply_markup.inline_keyboard[1][0].text, lang === "en" ? "Today" : "Сегодня");
      await meter("bot " + lang);
    }
  }));

test("v2.8 gates a first entry and deletes the authenticated account across both Workers", () =>
  withAccountWorkers(async ({ main, personal, db, mainDb, app, webhook, chat, data, telegram }) => {
    for (const action of ["rating:5", "rating:update-20261123:1", "rating:later", "miniapp:no"]) {
      const answer = await webhook({ update_id: 987, callback_query: { id: "tap", from: { id: owner },
        data: "personal:" + action, message: { chat: chat(owner), message_id: 8 } } });
      assert.deepEqual(await answer.json(), { method: "answerCallbackQuery", callback_query_id: "tap", text: "Опрос завершен" });
    }
    const old = 200, other = 300;
    await db.prepare("INSERT INTO users(user_id,group_id) VALUES(?, 'OLD'),(?, 'OTHER')").bind(old, other).run();
    const result = await app("bootstrap?v=1");
    const choice = await result.json();
    assert.equal(choice.status, "consent");
    assert.equal(Object.hasOwn(choice, "collegeUrl"), false);
    assert.equal(await db.prepare("SELECT 1 FROM users WHERE user_id=?").bind(owner).first(), null);
    assert.equal(await db.prepare("SELECT 1 FROM privacy_accounts WHERE user_id=?").bind(owner).first(), null);
    const prompt = await webhook({ update_id: 1, message: data(owner, "/start") }).then(r => r.json());
    assert.equal(prompt.method, "sendMessage");
    assert.equal(prompt.parse_mode, "HTML");
    assert.match(prompt.text, /<tg-emoji.*<b>О боте и данных<\/b>/u);
    for (const word of ["Telegram ID", "Cloudflare", "GitHub", "PDF", "/delete"]) assert.ok(prompt.text.includes(word));
    const [[policyButton], [agreeButton]] = prompt.reply_markup.inline_keyboard;
    assert.match(policyButton.text, /Политика$/u);
    assert.equal(policyButton.url, "https://example.invalid/app/?policy=1&lang=ru");
    assert.match(agreeButton.text, /Согласен$/u);
    assert.equal(agreeButton.callback_data, `privacy:agree:${privacyVersion}:start`);
    assert.equal(agreeButton.style, "primary");
    assert.equal(prompt.reply_markup.inline_keyboard.length, 2);
    assert.equal(await db.prepare("SELECT 1 FROM users WHERE user_id=?").bind(owner).first(), null);
    assert.equal((await app("consent", { version: 5 })).status, 409);
    const firstLaunch = await app("consent", { version: choice.version }).then(r => r.json());
    assert.equal(firstLaunch.status, "no-group");
    assert.equal(firstLaunch.preview, true);
    const proof = await db.prepare("SELECT consent_version,consented_at FROM privacy_accounts WHERE user_id=?").bind(owner).first();
    assert.equal(proof.consent_version, privacyVersion);
    assert.ok(proof.consented_at > 0);
    const existing = await app("bootstrap?v=1", {}, old).then(r => r.json());
    assert.equal(existing.existing, true);
    assert.equal((await app("bootstrap?v=1", {}, old).then(r => r.json())).status, "ready");
    const opens = await Promise.all([app("bootstrap?v=1", {}, old), app("bootstrap?v=1", {}, old)]);
    assert.ok(opens.every(response => response.status === 200));
    assert.equal(await db.prepare("SELECT value FROM settings WHERE key='appusers:2026-12-05'").first("value"), "1");
    assert.equal(await db.prepare("SELECT 1 FROM settings WHERE key='appday:100'").first(), null);
    assert.equal((await db.prepare("SELECT group_id FROM users WHERE user_id=?").bind(old).first()).group_id, "OLD");
    const routes = ["bootstrap", "directory", "ideas", "reviews", "action", "consent", "delete", "media", "review-media", "file", "file-link", "review-file", "thumbs"];
    for (const route of routes) {
      assert.equal((await main.fetch("http://local/app/api/" + route, { method: "POST" })).status, 403, route);
    }
    await db.prepare("INSERT INTO users(user_id,group_id) VALUES(?,'OWNER')").bind(owner).run();
    await db.prepare("INSERT INTO settings(key,value) VALUES (?, '{}'),(?, '5'),(?, '{}')")
      .bind(`homework:${owner}`, `rating-20261120-v1:${owner}`, `homework:${other}`).run();
    await mainDb.prepare("INSERT INTO attention_members(chat_id,user_id,name,active,observed_at) VALUES('group',?,'Example',1,0),('group',?,'Other',1,0)")
      .bind(String(owner), String(other)).run();
    assert.equal((await app("delete", { confirm: false })).status, 400);
    const homework = { group: "8Са", id: "uuid", date: "2026-12-14", text: "example" };
    const seat = { status: "approved", key: "test|aa", label: "Test" };
    for (const [key, value] of [["apply:100", seat], ["apply:200", seat], ["thwt:100:uuid", homework],
      ["thw:8СА:2026-12-14:uuid", homework], ["thwt:100:marker", {}], ["thwt:1000:marker", {}],
      ["thw:8СА:2026-12-14:other", { ...homework, id: "other" }]]) {
      await mainDb.prepare("INSERT INTO teacher_settings VALUES(?,?)").bind(key, JSON.stringify(value)).run();
    }
    await db.prepare("INSERT INTO settings(key,value) VALUES('thw-preview:test','100'),('thw-preview:other','300')").run();
    const removed = await app("delete", { confirm: true, userId: other });
    assert.deepEqual(await removed.json(), { deleted: true });
    assert.equal(await db.prepare("SELECT value FROM settings WHERE key='thw-preview:test'").first(), null);
    assert.ok(await db.prepare("SELECT value FROM settings WHERE key='thw-preview:other'").first());
    assert.equal(await db.prepare("SELECT 1 FROM users WHERE user_id=?").bind(owner).first(), null);
    assert.equal(await db.prepare("SELECT 1 FROM settings WHERE key=?").bind(`homework:${owner}`).first(), null);
    assert.ok(await db.prepare("SELECT 1 FROM settings WHERE key=?").bind(`homework:${other}`).first());
    assert.equal(await mainDb.prepare("SELECT 1 FROM attention_members WHERE user_id=?").bind(String(owner)).first(), null);
    assert.ok(await mainDb.prepare("SELECT 1 FROM attention_members WHERE user_id=?").bind(String(other)).first());
    assert.equal((await app("bootstrap?v=1").then(r => r.json())).status, "consent");
    const settings = key => mainDb.prepare("SELECT value FROM teacher_settings WHERE key=?").bind(key).first();
    for (const key of ["apply:100", "thwt:100:uuid", "thwt:100:marker", "thw:8СА:2026-12-14:uuid"])
      assert.equal(await settings(key), null);
    assert.ok(await settings("thwt:1000:marker"));
    assert.ok(await settings("thw:8СА:2026-12-14:other"));
    assert.ok(await settings("apply:200"));
    // Main-only legacy profile. The signed account still needs an explicit
    // confirmation, even when both Personal profile rows are already absent.
    await mainDb.prepare("INSERT INTO teacher_settings VALUES('apply:100',?)").bind(JSON.stringify(seat)).run();
    const leftover = await webhook({ update_id: 20, message: data(owner, "/delete") }).then(r => r.json());
    assert.equal(leftover.reply_markup.inline_keyboard[0][0].callback_data, "privacy:delete");
    assert.ok(await settings("apply:100"));
    assert.equal((await app("delete", { confirm: true }).then(r => r.json())).deleted,true);
    assert.equal(await settings("apply:100"), null);
    assert.ok(await settings("apply:200"));
    const restarted = await webhook({ update_id: 21, message: data(owner, "/start") }).then(r => r.json());
    assert.match(restarted.text, /О боте и данных/u);
    const after = await app("consent", { version: choice.version }).then(r => r.json());
    assert.equal(after.status, "no-group");
    assert.equal(after.teacher, undefined);
    const confirm = await webhook({ update_id: 2, message: data(old, "/delete") }).then(r => r.json());
    assert.equal(confirm.reply_markup.inline_keyboard[0][0].callback_data, "privacy:delete");
    const done = await webhook({ update_id: 3, callback_query: { id: "delete-test", from: { id: old },
      message: { message_id: 7, chat: chat(old) }, data: "privacy:delete" } }).then(r => r.json());
    assert.equal(done.method, "answerCallbackQuery");
    assert.equal(await settings("apply:200"), null);
    assert.equal(telegram[0].method, "sendMessage");
    assert.equal(telegram.at(-1).method, "editMessageText");
    assert.equal(telegram.at(-1).message_id, 7);
    assert.match(telegram.at(-1).text, /Твои данные удалены/u);
    assert.equal(await db.prepare("SELECT 1 FROM users WHERE user_id=?").bind(old).first(), null);
    assert.equal(await db.prepare("SELECT 1 FROM settings WHERE key=?").bind(`appday:${old}`).first(), null);
    assert.equal(await db.prepare("SELECT value FROM settings WHERE key='appusers:2026-12-05'").first("value"), "1");
  }));

test("curator removal and chat deletion preserve the student Mini App and card feed", () =>
  withAccountWorkers(async ({ db, mainDb, app, main, webhook, data, chat, telegram }) => {
    const other = 300;
    assert.equal((await app("consent", { version: privacyVersion })).status, 200);
    const homework = { group: "8Са", id: "uuid", date: "2026-12-14", text: "example" };
    const seat = { status: "approved", key: "test|aa", label: "Test", curator: "8Са" };
    await db.prepare("INSERT INTO users(user_id,group_id) VALUES(?,'8СА')").bind(other).run();
    await db.prepare("INSERT INTO privacy_accounts(user_id,consent_version,last_active_at) VALUES(?,?,?)")
      .bind(other, privacyVersion, now).run();
    for (const [key, value] of [["apply:100", seat], ["thwt:100:uuid", homework], ["thw:8СА:2026-12-14:uuid", homework],
      ["thw:8СА:2026-12-14:other", { ...homework, id: "other" }]]) {
      await mainDb.prepare("INSERT INTO teacher_settings VALUES(?,?)").bind(key, JSON.stringify(value)).run();
    }
    const student = async () => {
      const response = await app("bootstrap?v=1&sync=media", {}, other);
      assert.equal(response.status, 200, response.headers.get("server-timing") + " " + await response.clone().text());
      return response.json();
    };
    const cardFeed = () => main.fetch("http://local/internal/personal/teacher-homework", {
      method: "POST", headers: { authorization: "Bearer " + shared }, body: JSON.stringify({ userId: other, group: "8СА" }),
    }).then(r => r.json());
    const checkStudent = async ids => {
      const view = await student(), feed = await cardFeed();
      assert.equal(view.status, "ready");
      assert.equal(view.teacher, undefined);
      assert.deepEqual(view.teacherHomework.map(item => item.id).sort(), ids);
      assert.deepEqual(feed.items, view.teacherHomework);
      assert.doesNotMatch(JSON.stringify(feed), /curator/u);
    };
    await checkStudent(["other", "uuid"]);
    assert.equal((await app("teacher", { op: "curator-remove" }).then(r => r.json())).teacher.curator, null);
    await checkStudent(["other", "uuid"]);
    const deletion = await webhook({ update_id: 24, message: data(owner, "/delete") }).then(r => r.json());
    assert.equal(deletion.reply_markup.inline_keyboard[0][0].callback_data, "privacy:delete");
    const removed = await webhook({ update_id: 25, callback_query: { id: "delete-curator", from: { id: owner },
      message: { message_id: 7, chat: chat(owner) }, data: "privacy:delete" } }).then(r => r.json());
    assert.equal(removed.method, "answerCallbackQuery");
    await checkStudent(["other"]);
    assert.equal(await mainDb.prepare("SELECT value FROM teacher_settings WHERE key=?").bind("apply:100").first(), null);
    assert.equal(telegram.at(-1).method, "editMessageText");
    assert.equal(telegram.at(-1).chat_id, owner);
  }, "owner,300"));

test("owner gets the first blue web_app button and the rest of the menu is plain", async () => {
  const config = { PERSONAL_MINIAPP: "all", ADMIN_USER_ID: String(owner), MINIAPP_URL: appUrl };
  for (const language of ["ru", "en"]) {
    for (const branded of [false, true]) {
      const user = { user_id: 200, language, group_id: "FIXTURE" };
      assert.equal(JSON.stringify(menu(user, false, branded, miniAppMenuUrl({ ...config, PERSONAL_MINIAPP: "off" }, user.user_id))),
        JSON.stringify(menu(user, false, branded)));
    }
  }
  const user = { user_id: owner };
  assert.equal(miniAppMenuUrl({ ...config, PERSONAL_MINIAPP: undefined }, owner), null);
  const old = menu(user, false, true), updated = menu(user, false, true, miniAppMenuUrl(config, owner));
  const launch = { text: "Приложение", web_app: { url: appUrl }, style: "primary" };
  assert.ok(old.inline_keyboard.flat().every(button => !Object.hasOwn(button, "style")));
  assert.deepEqual(updated.inline_keyboard.filter(row => !row[0].web_app), old.inline_keyboard);
  assert.deepEqual(updated.inline_keyboard[0], [{ ...launch, icon_custom_emoji_id: "5195345685674768707" }]);
  assert.equal(menu({ language: "en" }, false, true, appUrl).inline_keyboard[0][0].text, "App");
  let attempts = 0;
  const fallback = await sendWithThemeFallback((text, keyboard) => {
    if (++attempts === 1) throw Object.assign(new Error("emoji"), { apiRejected: true, errorCode: 400, description: "invalid emoji" });
    return keyboard;
  }, "Menu", updated, { customEmojiOnly: true });
  assert.deepEqual(fallback.inline_keyboard[0], [{ ...launch, text: "📱 Приложение" }]);
});


test("Mini App accepts bounded assignments and attachments", async () => {
  for (const [mime, ext, type, limit] of [
    ["image/jpeg","jpg","p",10], ["image/png","png","p",10], ["image/webp","webp","p",10], ["image/heic","heic","p",10],
    ["application/pdf","pdf","d",20], ["text/plain","txt","d",20],
    ["application/vnd.openxmlformats-officedocument.wordprocessingml.document","docx","d",20],
    ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","xlsx","d",20],
    ["application/vnd.openxmlformats-officedocument.presentationml.presentation","pptx","d",20],
  ]) {
    const file = { type: mime, name: "test." + ext, size: limit * 1024 ** 2 };
    assert.equal(uploadType(file), type);
    assert.throws(() => uploadType({ ...file, size: file.size + 1 }), { status: 413 });
  }
  assert.equal(uploadType({ size: 15, type: "video/mp4", name: "movie.mp4" }), null);
  const movie = new File(["....ftypmp42"], "fake.jpg", { type: "image/jpeg" });
  assert.equal(uploadMatchesType(movie, new Uint8Array(await movie.arrayBuffer())), false);
  for (const [type, count] of [["p",15],["d",5]]) {
    const item = { media: Array(count).fill({ t: type }) };
    assert.equal(canAttach({ items: [item] }, item, type), false);
  }
  assert.equal(appAction({ action: "hw:media", id: 1 }), null);
  assert.equal(appAction({ action: "hw:set", id: 1, text: "a".repeat(1001) }), null);
  assert.match(await readFile("miniapp/_headers","utf8"), /img-src 'self' data: blob:;/u);
});

test("streaming multipart preserves binary bytes at split headers and delimiters", async () => {
  const form = new FormData();
  form.set("itemId","11"); form.set("requestId","request_file");
  const content = Uint8Array.from({ length: 23017 }, (_,i) => i % 256);
  form.set("file", new File([content], "лекция.pdf", { type: "application/pdf" }));
  const encoded = new Response(form), raw = new Uint8Array(await encoded.arrayBuffer());
  for (const step of [3,719,8192,65536]) {
    let at = 0;
    const body = new ReadableStream({ pull(c) {
      if (at >= raw.length) return c.close();
      c.enqueue(raw.subarray(at,at+step)); at += step;
    } });
    const parsed = await openUpload(new Request("http://fixture", { method:"POST", headers:encoded.headers, body, duplex:"half" }));
    assert.equal(parsed.file.name,"лекция.pdf");
    assert.deepEqual(parsed.sample,content.subarray(0,512));
    const out = parsed.body("100","document","caption",content.length);
    const sent = await new Response(out.body,{headers:out.headers}).formData();
    assert.equal(sent.get("chat_id"),"100");
    assert.equal(sent.get("caption"),"caption");
    assert.deepEqual(new Uint8Array(await sent.get("document").arrayBuffer()),content);
  }
});

async function exerciseActions({ db, main, personal, group, date, item, storeHomework, meters, traffic, uploadMode }) {
  let seq = 400;
  const api = (path, body, who = owner) => main.fetch("http://local/app/api/" + path, { method: "POST",
    headers: { authorization: signed(who) }, body: JSON.stringify(body) });
  const action = (name, args = {}, key = "request_" + (++seq)) => api("action", { action: name, requestId: key, userId: 200, ...args });
  const chat = (name, extra = {}) => personal.fetch("http://local/inbox", { method: "POST",
    headers: { authorization: "Bearer " + shared }, body: JSON.stringify({ update_id: ++seq, userId: owner,
      action: name, acknowledged: true, messageId: 7, ...extra }) });
  const seed = { ...item, id: 11, media: [] }, draft = { group, subject: item.subject, text: "Sample", id: 30, until: now + 600000 };
  const reset = async (overrides = {}) => {
    await db.prepare("DELETE FROM jobs").run();
    await storeHomework({ items: [seed], draft: null, ...overrides });
  };
  const writes = async () => (await meters(personal)).writes;
  const ok = async response => { assert.equal(response.status, 200, await response.clone().text()); return response.json(); };
  await reset();
  await db.prepare("INSERT INTO cards(user_id,group_id,date,parts) VALUES(100,?,?,'[{\"id\":99}]')").bind(group,date).run();
  const before = await writes();
  const v1 = await ok(await api("bootstrap?v=1", {}));
  assert.equal(v1.homework[0].id, 11);
  assert.deepEqual(v1.homework[0].media, []);
  assert.equal(v1.settings.language, "ru");
  assert.ok(v1.subjects.some(s => s.label === item.subject));
  assert.equal((await ok(await api("directory", { kind: "teacher" }))).status, "ready");
  // A directory cache miss is charged to the daily budget (reservation and flush).
  const charged = await writes() - before;
  assert.ok(charged > 0 && charged <= 4, String(charged));
  assert.equal((await ok(await api("directory", { kind: "teacher" }))).status, "ready");
  assert.equal(await writes() - before, charged, "a cached directory answer writes nothing");
  // Every signed account reads only its own homework: the owner's item is not found for another user.
  assert.equal((await api("file", { itemId: 11, index: 0 }, 200)).status, 404);
  await db.prepare("INSERT INTO settings(key,value) VALUES('homework:200',?)").bind(JSON.stringify({
    items: [{ ...seed, id: 99, media: [{ t: "p", id: "another_user_file" }] }],
  })).run();
  assert.equal((await api("file", { userId: 200, itemId: 99, index: 0 })).status, 404);
  assert.equal((await action("diagnostics")).status, 400);
  assert.equal(await writes(), before + charged);

  const pairs = {};
  async function pair(name, chatFn, appFn, overrides) {
    await reset(overrides);
    const start = await writes();
    await ok(await chatFn());
    const chatWrites = await writes() - start;
    await reset();
    const appStart = await writes();
    const result = await ok(await appFn());
    pairs[name] = [chatWrites, await writes() - appStart];
    assert.ok(pairs[name][1] <= chatWrites, name + " " + pairs[name]);
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE kind='reply'").first("n"), 0);
    return result;
  }
  const toggle = await pair("toggle:sound", () => chat("toggle:sound"), () => action("toggle:sound", {}, "request_toggle"));
  assert.equal(toggle.settings.sound, true);
  const once = await writes();
  assert.equal((await ok(await action("toggle:sound", {}, "request_toggle"))).settings.sound, true);
  assert.equal(await writes(), once);
  const done = await pair("hw:done", () => chat("hw:done:11"), () => action("hw:done:11"));
  assert.equal(done.homework[0].done, true);
  assert.equal(await db.prepare("SELECT count(*) n FROM jobs WHERE kind='card' AND date=?").bind(date).first("n"), 1);
  seed.date = null;
  const move = await pair("hw:move", () => chat("hw:move:11:" + date), () => action("hw:move:11:" + date));
  assert.equal(move.homework[0].date, date);
  seed.date = date;
  const added = await pair("hw:add", () => chat("hw:save:30:" + date),
    () => action("hw:add", { text: "Sample", date, subject: item.subject }), { draft });
  assert.equal(added.homework.length, 2);
  assert.equal((await action("hw:set", { id: 456, text: "wrong" })).status, 422);
  const paragraphs = "Первая\n\nВторая\n\n" + "я".repeat(984);
  assert.equal(paragraphs.length, 1000);
  assert.equal((await ok(await action("hw:set", { id: 11, text: paragraphs }))).homework.find(task => task.id === 11).text, paragraphs);
  assert.equal((await action("hw:set", { id: 11, text: paragraphs + "я" })).status, 400);
  assert.equal((await action("hw:add", { subject: "unknown", date: null, text: "bad" })).status, 422);
  const form = (key, document) => {
    const data = new FormData();
    data.set("requestId", key);
    data.set("itemId", "11");
    data.set("file", document ? new File(["%PDF-1.4"], "test.pdf", { type: "application/pdf" })
      : new File([new Uint8Array([255,216,255,217])], "test.jpg", { type: "image/jpeg" }));
    return data;
  };
  const upload = async (key = "request_photo", document = false, compact = false) => {
    const encoded = new Response(form(key, document));
    return main.fetch("http://local/app/api/media" + (compact ? "?reply=media" : ""), { method: "POST",
      headers: { authorization: signed(), "content-type": encoded.headers.get("content-type") }, body: await encoded.arrayBuffer() });
  };
  await reset();
  const half = new Response(form("request_half_photo"));
  const bytes = await half.arrayBuffer();
  const beforeHalf = await writes();
  const cut = await main.fetch("http://local/app/api/media", { method: "POST",
    headers: { authorization: signed(), "content-type": half.headers.get("content-type") }, body: bytes.slice(0, bytes.byteLength / 2) });
  assert.equal(cut.status, 400);
  assert.deepEqual(await ok(await api("media?status=1", { itemId: "11", requestId: "request_half_photo" })), { missing: true });
  assert.equal(await writes(), beforeHalf);
  await ok(await upload("request_half_photo"));
  const afterHalf = await writes();
  assert.equal((await ok(await api("media?status=1", { itemId: "11", requestId: "request_half_photo" }))).item.media.length, 1);
  assert.equal(await writes(), afterHalf);
  assert.deepEqual(traffic.splice(0), ["sendPhoto"]);
  const attached = await pair("hw:media", async () => {
    await ok(await chat("hw:media", { media: { t: "p", id: "fixture_photo", u: "fixture_unique" }, caption: "" }));
    const current = JSON.parse(await db.prepare("SELECT value FROM settings WHERE key='homework:100'").first("value"));
    return chat("hw:save:" + current.draft.id);
  }, upload, { draft: { group, subject: item.subject, edit: 11, editMode: "media", until: now + 600000, promptUpdate: 1 } });
  assert.equal(attached.homework[0].media.length, 1);
  const [photo] = attached.homework[0].media;
  assert.deepEqual({ ...photo, key: undefined }, { type: "photo", index: 0, key: undefined });
  assert.match(photo.key, /^[0-9a-f]{24}$/u);
  assert.doesNotMatch(JSON.stringify(attached), /private_upload|unique_upload/);
  await ok(await upload());
  assert.deepEqual(traffic, ["sendPhoto"]);
  const prior = await meters(personal);
  const file = await api("file", { userId: 200, itemId: 11, index: 0 });
  assert.match(file.headers.get("server-timing"), /file;dur=[\d.]+, telegram;dur=[\d.]+, response;dur=[\d.]+$/u);
  assert.equal(file.headers.get("cache-control"), "private, max-age=3600");
  assert.equal(await file.text(), "mock bytes");
  assert.deepEqual(traffic, ["sendPhoto", "getFile", "test.jpg"]);
  const after = await meters(personal);
  assert.equal(after.sql - prior.sql, 3);
  assert.equal(after.writes - prior.writes, 0);

  const linkStart = await meters(personal);
  const { url } = await ok(await api("file-link", { itemId: 11, index: 0 }));
  assert.doesNotMatch(url, /private_upload|unique_upload|initData|miniapp-fixture/u);
  const tampered = new URL(url);
  const issuedAt = (Number(tampered.searchParams.get("expires")) - 300) * 1000;
  assert.ok(await verifyFileLink(tampered.searchParams, fileKey, issuedAt));
  assert.equal(await verifyFileLink(tampered.searchParams, shared, issuedAt), null);
  tampered.searchParams.set("index", "1");
  assert.equal((await main.fetch(tampered.href)).status, 403);
  const downloaded = await main.fetch(url);
  assert.equal(downloaded.status, 200);
  assert.match(downloaded.headers.get("content-disposition"), /^attachment; filename="photo.jpg"/u);
  assert.equal(downloaded.headers.get("access-control-allow-origin"), "https://web.telegram.org");
  assert.equal(downloaded.headers.get("cache-control"), "private, no-store");
  assert.equal(await downloaded.text(), "mock bytes");
  const linkEnd = await meters(personal);
  assert.equal(linkEnd.sql - linkStart.sql, 6);
  assert.equal(linkEnd.writes - linkStart.writes, 0);
  console.log("Mini App file-link and GET D1:", JSON.stringify({
    sql: linkEnd.sql - linkStart.sql, reads: linkEnd.reads - linkStart.reads, writes: linkEnd.writes - linkStart.writes,
  }));
  await storeHomework({ items: [{ ...seed, media: [{ t: "p", id: "another_file" }] }] });
  assert.equal((await main.fetch(url)).status, 404);
  const signedUrl = new URL(await makeFileLink("https://example.invalid", shared, owner, 11, 0, "another_file", now));
  assert.equal((await verifyFileLink(signedUrl.searchParams, shared, now + 299000)).user, String(owner));
  assert.equal(await verifyFileLink(signedUrl.searchParams, shared, now + 300000), null);
  const forged = new URLSearchParams(signedUrl.searchParams); forged.set("user", "200");
  assert.equal(await verifyFileLink(forged, shared, now), null);
  assert.equal(await verifyFileLink(signedUrl.searchParams, "other-secret", now), null);

  seed.media = [{ t: "p", id: "one", u: "1" }, { t: "d", id: "two", u: "2", n: "task.pdf" }];
  await reset();
  const [firstPhoto, document] = (await ok(await api("bootstrap?v=1", {}))).homework[0].media;
  assert.match(firstPhoto.key, /^[a-f0-9]{24}$/u);
  assert.match(document.key, /^[a-f0-9]{24}$/u);
  assert.notEqual(firstPhoto.key, document.key);
  const dropFirst = "hw:dropmedia:11:0:" + firstPhoto.key;
  const remaining = [{ ...document, index: 0 }];
  const dropped = await pair("hw:dropmedia", () => chat("hw:clearmedia:11"), () => action(dropFirst));
  assert.deepEqual(dropped.homework[0].media, remaining);
  assert.equal((await action("hw:dropmedia:11:0")).status, 400);
  assert.equal((await action("hw:dropmedia:11:0:bad-key")).status, 400);

  await reset();
  await ok(await chat("hw:dropmedia:11:0"));
  const homeworkAfterChat = await db.prepare("SELECT value FROM settings WHERE key='homework:100'").first("value");
  const conflict = async response => {
    assert.equal(response.status, 409);
    return response.json();
  };
  for (let attempt = 0; attempt < 2; attempt++)
    assert.deepEqual(await conflict(await action(dropFirst, {}, "request_stale_attachment")), { ok: false });
  assert.deepEqual(await conflict(await api("file-link", { itemId: 11, index: 0, key: firstPhoto.key })), { ok: false });
  assert.equal(await db.prepare("SELECT value FROM settings WHERE key='homework:100'").first("value"), homeworkAfterChat);
  assert.deepEqual((await ok(await api("bootstrap?v=1", {}))).homework[0].media, remaining);
  assert.deepEqual((await ok(await action("hw:dropmedia:11:0:" + document.key))).homework[0].media, []);
  await storeHomework({ items: [{ ...seed, text: "", media: seed.media.slice(0, 1) }] });
  assert.equal((await action(dropFirst)).status, 422);
  seed.media = [];
  await reset();
  const stopped = traffic.length;
  const startCompact = await meters(personal);
  uploadMode.value = "compact";
  const compact = await upload("request_compact", false, true);
  const patch = await ok(compact);
  const endCompact = await meters(personal);
  assert.equal(patch.status, "media");
  assert.match(compact.headers.get("server-timing"), /^auth;dur=[\d.]+, main;dur=[\d.]+, privacy;dur=[\d.]+, upload;dur=[\d.]+, telegram;dur=[\d.]+, inbox;dur=[\d.]+, response;dur=[\d.]+$/u);
  const full = await ok(await api("bootstrap?v=1", {}));
  assert.deepEqual(patch, { ok: true, status: "media", item: { id: 11, media: full.homework[0].media } });
  assert.deepEqual(await ok(await upload("request_compact", false, true)), patch);
  assert.deepEqual(traffic.slice(stopped), ["sendPhoto"]);
  assert.ok(endCompact.writes - startCompact.writes <= pairs["hw:media"][1]);
  const thumbs = (files, who = owner) => api("thumbs", { itemId: "11", files }, who);
  const first = { index: 0, key: patch.item.media[0].key };
  assert.equal((await thumbs([first], 200)).status, 404);
  assert.equal((await thumbs([{ ...first, key: "f".repeat(24) }])).status, 409);
  assert.equal((await thumbs(Array(11).fill(first))).status, 400);
  assert.equal((await thumbs([first, first])).status, 400);
  assert.equal((await thumbs([{ index: 0 }])).status, 400);
  assert.equal(traffic.length, stopped + 1);
  assert.equal(patch.item.media[0].thumb, true);
  assert.doesNotMatch(JSON.stringify(patch), /private_thumb|private_upload/u);
  const small = await thumbs([first]);
  assert.equal(small.status, 200);
  assert.equal(small.headers.get("cache-control"), "no-store");
  assert.deepEqual([...new Uint8Array(await small.arrayBuffer())], [0,0,0,4,255,216,255,217]);
  assert.deepEqual(traffic.slice(-2), ["getFile", "tiny.jpg"]);
  const issued = (await ok(await api("file-link", {itemId:11,index:0}))).url;
  const revoked = async () => {
    for (const route of ["file","file-link"]) assert.equal((await api(route,{itemId:11,index:0})).status,404);
    assert.equal((await main.fetch(issued)).status,404);
    assert.equal((await thumbs([first])).status,404);
  };
  for (const change of ["blocked=1","group_id='OTHER'"]) {
    await db.exec("UPDATE users SET " + change + " WHERE user_id=100");
    await revoked();
    await db.prepare("UPDATE users SET blocked=0,group_id=? WHERE user_id=100").bind(group).run();
  }
  await reset({items:[{...seed, media:[]}]});
  assert.equal((await api("file",{itemId:11,index:0})).status,404);
  assert.equal((await api("file-link",{itemId:11,index:0})).status,404);
  assert.equal((await main.fetch(issued)).status,404);
  assert.equal((await thumbs([first])).status,409);
  const entries = Array.from({ length: 10 }, (_, i) => ({ t: "p", id: "image_" + i, u: "key_" + i, s: "private_thumb" }));
  await reset({ items: [{ ...seed, media: entries }] });
  const keys = (await ok(await api("bootstrap?v=1", {}))).homework[0].media.map(({ index, key }) => ({ index, key }));
  const drop = keys.slice(0, 4).map(({index, key}) => [index, key]);
  const batch = "hw:dropmedia:11";
  assert.equal((await action(batch, {drop:[drop[0], drop[0]]})).status, 400);
  assert.equal((await action(batch, {drop:[...drop.slice(0, 3), [3, keys[4].key]]})).status, 409);
  assert.equal((await ok(await api("bootstrap?v=1", {}))).homework[0].media.length, 10);
  const reduced = await ok(await action(batch, {drop}, "request_drop_batch"));
  assert.deepEqual(reduced.homework[0].media.map(f => f.key), keys.slice(4).map(f => f.key));
  await ok(await action(batch, {drop}, "request_drop_batch"));
  assert.equal((await ok(await api("bootstrap?v=1", {}))).homework[0].media.length, 6);
  await reset({ items: [{ ...seed, media: entries }] });
  const beforeThumbs = await meters(personal);
  const album = await thumbs(keys);
  assert.equal((await album.arrayBuffer()).byteLength, 80);
  const afterThumbs = await meters(personal);
  assert.equal(afterThumbs.writes, beforeThumbs.writes);
  assert.equal(afterThumbs.reads - beforeThumbs.reads, 5); // entry and attachment access include privacy checks
  const beforeCached = traffic.length;
  assert.equal((await (await thumbs([keys[0]])).arrayBuffer()).byteLength, 8);
  assert.deepEqual(traffic.slice(beforeCached), ["tiny.jpg"]);
  uploadMode.value = "huge";
  assert.deepEqual([...new Uint8Array(await (await thumbs([keys[0]])).arrayBuffer())], [0,0,0,0]);
  uploadMode.value = "success";
  delete entries[0].s;
  await reset({ items: [{ ...seed, media: entries }] });
  for (const entry of entries.slice(4)) delete entry.s;
  await reset({ items: [{ ...seed, media: entries }] });
  const beforeMixed = await meters(personal);
  const mixed = await api("thumbs", { itemId: "11", files: keys, album: true });
  const header = new DataView(await mixed.arrayBuffer());
  for (let i = 0; i < 10; i++) assert.equal(header.getUint32(i * 4), i === 0 || i >= 4 ? 0x80000000 + 10 : 4);
  const afterMixed = await meters(personal);
  assert.equal(afterMixed.reads - beforeMixed.reads, 5);
  assert.equal(afterMixed.writes, beforeMixed.writes);
  // Fresh IDs exercise getFile retries independently of the isolate cache.
  entries[7].id = "retry_7";
  entries[9].id = "retry_9";
  await reset({ items: [{ ...seed, media: entries }] });
  const freshKeys = (await ok(await api("bootstrap?v=1", {}))).homework[0].media.map(({ index, key }) => ({ index, key }));
  uploadMode.failOnce = new Set(["retry_7", "retry_9"]);
  const beforeRecovery = await meters(personal);
  const recovered = await api("thumbs", { itemId: "11", files: freshKeys, album: true, large: true });
  const sizes = new DataView(await recovered.arrayBuffer());
  assert.equal(uploadMode.failOnce.size, 0);
  for (let i = 0; i < 10; i++) assert.equal(sizes.getUint32(i * 4),
    i === 9 ? 0x80000000 + 1048577 : i === 0 || i >= 4 ? 0x80000000 + 10 : 4);
  const afterRecovery = await meters(personal);
  assert.equal(afterRecovery.reads - beforeRecovery.reads, 5);
  assert.equal(afterRecovery.writes, beforeRecovery.writes);
  delete uploadMode.failOnce;
  const beforeLegacy = traffic.length;
  assert.deepEqual([...new Uint8Array(await (await thumbs([keys[0]])).arrayBuffer())], [0,0,0,0]);
  assert.equal(traffic.length, beforeLegacy);
  assert.equal(await (await api("file", { itemId: 11, ...keys[0] })).text(), "mock bytes");
  await reset();
  const beforeDenials = traffic.length;
  const media = (t, count) => Array.from({ length: count }, (_, i) => ({ t, id: "file_" + i }));
  await personal.fetch("http://local/test/delivery?enabled=false");
  const paused = await conflict(await upload("request_paused"));
  await db.prepare("UPDATE users SET blocked=1 WHERE user_id=100").run();
  const denied = await upload("request_denied");
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { ok: false });
  await db.prepare("UPDATE users SET blocked=0 WHERE user_id=100").run();
  await personal.fetch("http://local/test/delivery?enabled=true");
  await reset({ items: [{ ...seed, media: media("p", 15) }] });
  const photos = await conflict(await upload("request_photos"));
  await reset({ items: [{ ...seed, media: media("d", 5) }] });
  const files = await conflict(await upload("request_files", true));
  await reset({ items: [seed, ...Array.from({ length: 10 }, (_, id) => ({ ...seed, id: 20 + id, media: media("p", 10) }))] });
  const total = await conflict(await upload("request_total"));
  await reset();
  const counter = "UPDATE security_storage_counts SET rows=? WHERE name='inbox'";
  const count = await db.prepare("SELECT rows FROM security_storage_counts WHERE name='inbox'").first("rows");
  await db.prepare(counter).bind(100000).run();
  assert.deepEqual(await conflict(await upload("request_queue")), { ok: false });
  await db.prepare(counter).bind(count).run();
  // Simulate another request committing the same ID between SELECT and INSERT.
  const raced = await appUpdateId(owner, "request_already_done");
  await db.prepare("CREATE TRIGGER already_done AFTER UPDATE OF requests ON budgets BEGIN "
    + `INSERT OR IGNORE INTO inbox(update_id,user_id,status,payload,received_at) VALUES(${raced},100,'done','{}',${now}); END`).run();
  await ok(await upload("request_already_done"));
  await db.prepare("DROP TRIGGER already_done").run();
  const saved = await appUpdateId(owner, "request_conflict");
  await db.prepare("INSERT INTO inbox(update_id,user_id,status,payload,received_at) VALUES(?,100,'conflict','{}',?)").bind(saved, now).run();
  const savedConflict = await conflict(await upload("request_conflict"));
  const afterTelegram = await conflict(await chat("hw:media", { source: "miniapp", update_id: saved, id: 11,
    media: { t: "p", id: "fixture_conflict", u: "fixture_unique" } }));
  await db.prepare("UPDATE inbox SET status='pending' WHERE update_id=?").bind(saved).run();
  const pending = await conflict(await upload("request_conflict"));
  await db.prepare("DELETE FROM inbox WHERE update_id=?").bind(saved).run();
  assert.equal(traffic.length, beforeDenials);
  // The slot disappears after Telegram accepts the photo but before /inbox saves it.
  await db.prepare("CREATE TRIGGER lost_slot AFTER INSERT ON inbox WHEN NEW.status='uploading' BEGIN "
    + "DELETE FROM inbox WHERE update_id=NEW.update_id; END").run();
  assert.deepEqual(await conflict(await upload("request_lost_slot")), { ok: false, reason: "upload_uncertain" });
  await db.prepare("DROP TRIGGER lost_slot").run();
  assert.deepEqual(traffic.slice(beforeDenials), ["sendPhoto"]);
  // Telegram accepted the photo, but the user's lock defers the save to Cron.
  const lockedKey = "request_locked_photo";
  const lockedId = await appUpdateId(owner, lockedKey);
  const lockedStatus = () => db.prepare("SELECT status FROM inbox WHERE update_id=?").bind(lockedId).first("status");
  const sentBeforeLock = traffic.length;
  await db.prepare("INSERT OR REPLACE INTO locks(user_id,token,expires_at) VALUES(100,'held',?)").bind(now + 60000).run();
  const deferred = await conflict(await upload(lockedKey));
  assert.equal(await lockedStatus(), "pending");
  assert.deepEqual(deferred, { ok: false, reason: "upload_busy" });
  await db.prepare("UPDATE locks SET expires_at=0 WHERE user_id=100 AND token='held'").run();
  await ok(await personal.fetch("http://local/tick/inbox", { method: "POST", headers: { authorization: "Bearer " + shared } }));
  assert.equal(await lockedStatus(), "done");
  assert.equal((await ok(await upload(lockedKey))).homework[0].media.length, 1);
  assert.deepEqual(traffic.slice(sentBeforeLock), ["sendPhoto"]);
  await reset();
  uploadMode.value = "rejected";
  const rejectStart = await writes();
  assert.equal((await upload("request_rejected")).status, 502);
  const rejectWrites = await writes() - rejectStart;
  assert.equal(await db.prepare("SELECT count(*) n FROM inbox WHERE status='uploading'").first("n"), 0);
  uploadMode.value = "ambiguous";
  const ambiguousStart = await writes();
  assert.equal((await upload("request_rejected")).status, 502);
  const ambiguousWrites = await writes() - ambiguousStart;
  assert.equal(await db.prepare("SELECT count(*) n FROM inbox WHERE status='uploading'").first("n"), 0);
  const beforeRetry = traffic.length;
  const busy = await conflict(await upload("request_rejected"));
  const competing = await ok(await api("media?status=1", { itemId: "11", requestId: "request_competing" }));
  assert.equal(traffic.length, beforeRetry);
  const lateUpload = await appUpdateId(owner, "request_rejected");
  await db.prepare("UPDATE inbox SET received_at=? WHERE update_id=?").bind(now - 120000, lateUpload).run();
  const expired = await conflict(await upload("request_rejected"));
  const limit = { ok: false, reason: "attachment_limit" };
  const occupied = { ok: false, reason: "upload_busy" };
  const uncertain = { ok: false, reason: "upload_uncertain" };
  assert.deepEqual({ paused, photos, files, total, savedConflict, afterTelegram, pending, busy, competing, expired }, {
    paused: { ok: false, reason: "uploads_paused" }, photos: limit, files: limit, total: limit,
    savedConflict: uncertain, afterTelegram: uncertain, pending: occupied, busy: uncertain, competing: { missing: true }, expired: uncertain,
  });
  assert.equal((await personal.fetch("http://local/miniapp/upload", { method: "POST",
    headers: { authorization: "Bearer " + shared }, body: JSON.stringify({ userId: owner, itemId: 11, type: "p", update_id: 0 }) })).status, 400);
  // Simulate a still-live reservation whose callback arrives late.
  await db.prepare("UPDATE inbox SET status='uploading',payload=? WHERE update_id=?").bind('{"id":11}', lateUpload).run();
  await ok(await chat("hw:media", { source: "miniapp", update_id: lateUpload, id: 11,
    media: { t: "p", id: "fixture_late_photo", u: "fixture_late_unique" } }));
  assert.equal((await ok(await upload("request_rejected"))).homework[0].media.length, 1);
  assert.equal(traffic.length, beforeRetry);
  console.log("Mini App failed upload D1 writes:", JSON.stringify({ rejected: rejectWrites, ambiguous: ambiguousWrites }));

  await db.prepare("INSERT INTO catalog(id,payload) VALUES('8ТС','{\"id\":\"8ТС\"}')").run();
  const pin = () => db.prepare("UPDATE users SET group_id=?,pin_message_id=99,pin_date=? WHERE user_id=100").bind(group,date).run();
  await pin();
  await pair("group:8ТС", () => chat("group:8ТС"), async () => { await pin(); return action("group:8ТС"); });
  const pendingUnpin = await db.prepare("SELECT payload FROM jobs WHERE kind='unpin'").first("payload");
  assert.equal(JSON.parse(pendingUnpin).messageId, 99);
  assert.equal(await db.prepare("SELECT pin_message_id FROM users WHERE user_id=100").first("pin_message_id"), null);
  console.log("Mini App physical writes, chat/app through inbox and job creation:", JSON.stringify(pairs));
  // Competing requests may return busy; the same request ID resumes the existing row.
  const key = "request_race";
  const concurrent = await Promise.all([chat("toggle:changes"), action("toggle:changes", {}, key)]);
  assert.ok([200,409].includes(concurrent[1].status));
  await ok(await action("toggle:changes", {}, key));
  for (let i=0; i<10; i++) {
    await personal.fetch("http://local/tick/inbox", { method: "POST", headers: { authorization: "Bearer " + shared } });
    if (!await db.prepare("SELECT 1 FROM inbox WHERE status='pending'").first()) break;
  }
  assert.equal((await ok(await api("bootstrap?v=1", {}))).settings.changes, true);

  const preference = async on => ok(await action("remind:" + (on ? "on" : "off")));
  const tomorrow = "2026-12-07";
  const task = { ...seed, date: tomorrow, text: "A < B & C", done: false };
  const setTime = time => personal.fetch("http://local/test/time?at=" + Date.parse("2026-12-06T" + time + ":00+03:00"));
  const tick = async () => ok(await personal.fetch("http://local/tick/homework", {
    method: "POST", headers: { authorization: "Bearer " + shared },
  }));
  const idle = async () => {
    const start = await writes();
    await tick();
    assert.equal(await writes(), start);
    assert.ok(!traffic.includes("sendMessage"));
  };
  await reset({ items: [task] });
  assert.equal((await ok(await api("bootstrap?v=1", {}))).settings.remind, true);
  assert.equal((await ok(await api("bootstrap?v=1", {}, 200))).settings.remind, undefined);
  assert.equal((await api("action", { action: "remind:on", requestId: "hidden_reminder" }, 200)).status, 403);
  const initial = await writes();
  assert.equal((await preference(false)).settings.remind, false);
  const disabled = await writes();
  await setTime("19:00");
  await idle();
  await setTime("18:59");
  assert.equal((await preference(true)).settings.remind, true);
  const enabled = await writes();
  await idle();
  await setTime("19:00");
  for (const items of [[], [{ ...task, done: true }], [{ ...task, date: null }], [{ ...task, date: "2026-12-08" }]]) {
    await reset({ items });
    await idle();
  }
  // Monday's published lessons move this subject to Tuesday per the weekly plan.
  await reset({ items: [{ ...task, subject: "PLAN ONLY" }] });
  await idle();
  await reset({ items: [task] });
  for (const change of ["paused=1", "blocked=1", "group_id='OTHER'"]) {
    await db.exec("UPDATE users SET " + change + " WHERE user_id=100");
    await idle();
    await db.prepare("UPDATE users SET paused=0,blocked=0,group_id=? WHERE user_id=100").bind(group).run();
  }
  await personal.fetch("http://local/test/delivery?enabled=false");
  await idle();
  await personal.fetch("http://local/test/delivery?enabled=true");
  await db.exec("UPDATE users SET sound=1 WHERE user_id=100");
  await setTime("19:05");
  const start = await writes();
  await tick();
  const sent = await writes();
  assert.equal(traffic.filter(method => method === "sendMessage").length, 1);
  const repeat = await meters(personal);
  await setTime("19:29");
  await tick();
  const end = await meters(personal);
  console.log("Reminder window D1 repeat", { reads: end.reads - repeat.reads, writes: end.writes - repeat.writes });
  assert.equal(end.writes, sent);
  assert.equal(traffic.filter(method => method === "sendMessage").length, 1);
  assert.match(uploadMode.reminder.text, /ДЗ на понедельник.*07\.12[\s\S]*Математика[\s\S]*A &lt; B &amp; C/u);
  assert.equal(uploadMode.reminder.disable_notification, false);
  assert.equal(uploadMode.reminder.reply_markup.inline_keyboard[0][0].web_app.url, appUrl + "?homework=" + tomorrow);
  console.log("Reminder D1 writes", { enable: enabled - disabled, disable: disabled - initial, send: sent - start });
  assert.ok(sent - start > 0 && sent - start <= 11);
  for (const time of ["19:30", "20:00"]) {
    await setTime(time);
    await tick();
    assert.deepEqual(await meters(personal), end);
  }
}

async function instrumented(entry) {
  const contents = `
    import worker from './${entry}';
    const RealDate = Date;
    let instant = ${now};
    globalThis.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [instant])); }
      static now() { return instant; }
    };
    const count = { sql: 0, reads: 0, writes: 0 };
    let mode = "all", limited = false, ideasMode, delivery;
    function countResult(result) {
      count.sql++; count.reads += result.meta.rows_read ?? 0; count.writes += result.meta.rows_written ?? 0;
      return result;
    }
    const bound = new WeakMap();
    const wrap = db => ({
      prepare(sql) {
        const statement = db.prepare(sql);
        const wrapStatement = s => {
          const metered = { bind(...args) { return wrapStatement(s.bind(...args)); },
            async all() { return countResult(await s.all()); }, async run() { return countResult(await s.run()); },
            async first(col) { const result = countResult(await s.all()); return col ? result.results[0]?.[col] ?? null : result.results[0] ?? null; } };
          bound.set(metered, s);
          return metered;
        };
        return wrapStatement(statement);
      },
      async batch(statements) { return (await db.batch(statements.map(s => bound.get(s)))).map(countResult); },
    });
    export default { async fetch(request, env, ctx) {
      const path = new URL(request.url).pathname;
      if (path === "/test/time") { instant = Number(new URL(request.url).searchParams.get("at")); return new Response(); }
      if (path === "/test/meters") return Response.json(count);
      if (path === "/test/idea-tick" || path === "/miniapp/ideas" || path === "/app/api/teacher-hw") {
        const waits = [], calls = [];
        const context = { waitUntil(task) { waits.push(task); } };
        const target = { ...env, DB: wrap(env.DB), PERSONAL_MINIAPP: mode, PERSONAL_IDEAS: ideasMode ?? env.PERSONAL_IDEAS,
          MINIAPP_USER: { limit: async ({key}) => ({ success: !limited && Boolean(key) }) },
          SELF: { fetch(url) { calls.push(new URL(url).pathname); return Response.json({}); } } };
        let response;
        if (path === "/test/idea-tick") await worker.scheduled({ scheduledTime: instant }, target, context);
        else response = await worker.fetch(request, target, context);
        await Promise.all(waits);
        return response ?? Response.json(calls);
      }
      if (path === "/test/delivery") { delivery = new URL(request.url).searchParams.get("enabled"); return new Response(); }
      if (path === "/test/mode") { mode = new URL(request.url).searchParams.get("mode"); return new Response(); }
      if (path === "/test/ideas-mode") { ideasMode = new URL(request.url).searchParams.get("mode"); return new Response(); }
      if (path === "/test/read-limit") { count.browse = 0; count.actions = 0; return new Response(); }
      if (path === "/test/download-limit") { count.browse = 0; count.download = 0; return new Response(); }
      if (path === "/test/limit") { limited = true; return new Response(); }
      // Measure through durable job creation. Delivery has its own workerd suite.
      const self = { fetch: (url, options) => new URL(url).pathname.startsWith("/delivery/")
        ? Response.json({ pending: false }) : env.SELF.fetch(url, options) };
      return worker.fetch(request, { ...env, PERSONAL_DELIVERY_ENABLED: delivery, SELF: self, DB: wrap(env.DB), PERSONAL_MINIAPP: mode, PERSONAL_IDEAS: ideasMode ?? env.PERSONAL_IDEAS,
        MINIAPP_READ: count.browse == null ? undefined : { limit: async () => ({ success: !limited && ++count.browse <= 36 }) },
        MINIAPP_DOWNLOAD: count.download == null ? undefined : { limit: async () => ({ success: !limited && ++count.download <= 24 }) },
        MINIAPP_USER: { limit: async ({key}) => ({ success: !limited && Boolean(key) && (count.actions == null || ++count.actions <= 20) }) } }, ctx);
    } };
  `;
  const result = await build({ stdin: { contents, resolveDir: process.cwd() }, bundle: true, write: false,
    format: "esm", platform: "neutral", external: ["node:crypto"] });
  return result.outputFiles[0].text;
}

test("workerd Mini App isolates accounts and writes daily usage only on the first student open", async () => {
  const [mainScript, personalScript] = await Promise.all([instrumented("cloudflare/worker.js"), instrumented("personal/worker.js")]);
  const base = { modules: true, compatibilityDate: "2026-09-14", compatibilityFlags: ["nodejs_compat"] };
  const bindings = { ADMIN_USER_ID: String(owner), PERSONAL_ENABLED: "true", PERSONAL_SHARED_SECRET: shared, MINIAPP_FILE_SIGNING_SECRET: fileKey, BOT_TOKEN: token, MINIAPP_URL: appUrl, PERSONAL_HOMEWORK_REMINDERS: "owner" };
  const traffic = [], uploadMode = { value: "success" };
  async function telegram(request) {
    const method = new URL(request.url).pathname.split("/").at(-1);
    traffic.push(method);
    if (method === "sendMessage") {
      uploadMode.reminder = await request.json();
      return Response.json({ ok: true, result: { message_id: 731 } });
    }
    if (method === "getFile") {
      const id = new URLSearchParams(await request.text()).get("file_id");
      // Telegram also returns opaque filenames without an extension.
      if (id.startsWith("album_")) return Response.json({ ok: true, result: { file_path: "photos/" + id } });
      if (uploadMode.failOnce?.delete(id)) return Response.json({ ok: false }, { status: 503 });
      if (uploadMode.failOnce && id === "retry_9") return Response.json({ ok: true,
        result: { file_path: "photos/large.jpg", file_size: 1048577 } });
      return Response.json({ ok: true, result: { file_path: id === "private_thumb" ? "photos/tiny.jpg" : "photos/test.jpg" } });
    }
    if (method === "large.jpg") return new Response(new Uint8Array(1048577));
    if (uploadMode.value === "download-limited") return new Response("", { status: 429, headers: { "retry-after": "75" } });
    if (method === "tiny.jpg" || method === "album_thumb") return new Response(uploadMode.value === "huge"
      ? new Uint8Array(50000) : new Uint8Array([255,216,255,217]));
    if (method === "test.jpg" || /^album_\d+$/u.test(method)) return new Response("mock bytes");
    assert.equal(method, "sendPhoto");
    const form = await request.formData();
    assert.equal(form.get("chat_id"), String(owner));
    assert.equal(form.get("photo").type, "image/jpeg");
    if (uploadMode.value === "rejected") return Response.json({ ok: false, error_code: 400 }, { status: 400 });
    if (uploadMode.value === "ambiguous") return Response.json({ ok: false, error_code: 500 }, { status: 500 });
    const photo = [{ file_id: "private_upload", file_unique_id: "unique_upload" }];
    if (uploadMode.value === "compact") photo.unshift({ file_id: "private_thumb", width: 240, height: 320 });
    return Response.json({ ok: true, result: { photo } });
  }
  const mf = new Miniflare(convertV4MiniflareOptions({ workers: [
    { ...base, name: "main", script: mainScript, bindings, outboundService: telegram, d1Databases: { DB: "legacy" }, serviceBindings: { PERSONAL: "personal" } },
    { ...base, name: "personal", script: personalScript, bindings, outboundService: telegram, d1Databases: { DB: "personal" }, serviceBindings: { SELF: "personal" } },
  ] }));
  try {
    const [main, personal] = await Promise.all([mf.getWorker("main"), mf.getWorker("personal")]);
    const db = await mf.getD1Database("DB", "personal");
    const mainDb = await mf.getD1Database("DB", "main");
    for (const name of (await readdir("personal/migrations")).filter(name => name.endsWith(".sql")).sort()) {
      const sql = (await readFile("personal/migrations/" + name, "utf8")).replace(/--[^\n]*/gu, "").replace(/;\s*END;/giu, "__END__;");
      for (const part of sql.split(";")) if (part.trim()) await db.prepare(part.replaceAll("__END__", "; END;")).run();
    }
    const group = "8СА", date = "2026-12-07";
    await db.prepare("INSERT INTO users(user_id,group_id,blocked,language) VALUES (100,?,0,'ru'),(200,'EMPTY',0,'en'),(300,?,1,'ru'),(400,NULL,0,'ru')").bind(group, group).run();
    await db.prepare("INSERT INTO privacy_accounts(user_id,consent_version,last_active_at) SELECT user_id,2,? FROM users").bind(Date.now()).run();
    const schedule = await sampleSchedule(group, date);
    const saturday = await sampleSchedule(group, "2026-12-05");
    const pdfUrl = "https://example.invalid/schedule.pdf";
    saturday.degraded = { reason: "empty", rows: [] };
    for (const entry of [schedule, saturday]) entry.source = { ...entry.source, url: pdfUrl };
    for (const entry of [schedule, saturday]) {
      await db.prepare("INSERT INTO datasets(id,date,generation,manifest,expected_count,status) VALUES(?,?,1,'{}',1,'ready')").bind(entry.date, entry.date).run();
      await db.prepare("INSERT INTO active_versions(date,dataset_id,generation) VALUES(?,?,1)").bind(entry.date, entry.date).run();
      await db.prepare("INSERT INTO snapshots(dataset_id,group_id,hash,payload) VALUES(?,?,?,?)").bind(entry.date, group, entry.hash, JSON.stringify(entry)).run();
    }
    const item = { group, subject: "Математика", date, text: "<private text>", media: [{ t: "p", id: "private_file_id" }] };
    await db.prepare("INSERT INTO settings(key,value) VALUES ('weekly:manifest',?), (?,?)")
      .bind(JSON.stringify({ groups: [group], effectiveFrom: saturday.date }), "weekly:" + group, JSON.stringify({
        label: group, days: {
          monday: { lessons: [[1, "PLAN MUST NOT WIN", "000"]], hours: [] },
          tuesday: { lessons: [[1, "PLAN ONLY", "100"]], hours: [] },
          wednesday: { lessons: [[1, "Математика", "245"]], hours: [] },
        },
      })).run();
    const state = { afterLesson: "done", items: [item, { ...item, date: saturday.date }, { ...item, group: "OTHER" },
      { ...item, done: true, doneAt: "2026-11-18" }], draft: { text: "private draft" } };
    const storeHomework = state => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('homework:100',?)").bind(JSON.stringify(state)).run();
    await storeHomework(state);
    const meters = worker => worker.fetch("http://local/test/meters").then(response => response.json());
    const call = (id = owner, v1 = false) => main.fetch("http://local/app/api/bootstrap?user_id=200" + (v1 ? "&v=1" : ""), {
      method: "POST", headers: { authorization: signed(id) }, body: JSON.stringify({ user_id: 200 }),
    });
    const personalCall = (id, secret = shared) => personal.fetch("http://local/miniapp/bootstrap", {
      method: "POST", headers: { authorization: "Bearer " + secret }, body: JSON.stringify({ userId: id }),
    });
    for (let i = 0; i !== 10; i++) {
      const response = await call();
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.match(response.headers.get("server-timing"), /^auth;dur=[\d.]+, main;dur=[\d.]+, privacy;dur=[\d.]+, response;dur=[\d.]+$/u);
      const body = await response.text(), data = JSON.parse(body);
      assert.equal(data.group.id, group);
      assert.equal(data.week.from, date);
      assert.deepEqual(data.week.days.map(day => day.date).filter(day => day < date),
        ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"]);
      assert.equal(new Set(data.week.days.map(day => day.date)).size, data.week.days.length);
      assert.equal(data.week.days.find(day => day.date === saturday.date).source, "pdf");
      assert.equal(data.week.days.find(day => day.date === saturday.date).pdfUrl, pdfUrl);
      assert.equal(Object.hasOwn(data.week.days.find(day => day.date === date), "pdfUrl"), false);
      assert.equal(data.week.days.find(day => day.date === date).source, "pdf");
      assert.equal(data.week.days.find(day => day.date === "2026-12-08").source, "plan");
      assert.doesNotMatch(body, /PLAN MUST NOT WIN/u);
      assert.equal(data.homework.length, 2);
      assert.equal(data.homework[1].done, true);
      assert.deepEqual(data.homework[0].media, { photos: 1, files: 0 });
      assert.doesNotMatch(body, /private_file_id|private draft/u);
    }
    const mainCost = await meters(main), personalCost = await meters(personal);
    assert.deepEqual(mainCost, { sql: 0, reads: 0, writes: 0 });
    assert.equal(personalCost.writes, 0);
    assert.equal(personalCost.sql, 40);
    assert.ok(personalCost.reads <= 2000, JSON.stringify(personalCost));
    console.log("Mini App D1, ten opens:", JSON.stringify({ main: mainCost, personal: personalCost }));
    for (let i = 0; i !== 10; i++) {
      const response = await call(owner, true);
      assert.equal(response.status, 200);
      const data = await response.json();
      const dates = [{ date, preliminary: false }, ...["2026-12-09", "2026-12-16", "2026-12-23"].map(next => ({ date: next, preliminary: true }))];
      assert.deepEqual(data.subjects.find(subject => subject.label === item.subject).dates, dates);
      assert.deepEqual(data.homework[0].dates, dates);
    }
    const v1Cost = (after, before) => Object.fromEntries(Object.keys(before).map(key => [key, after[key] - before[key]]));
    const v1Main = v1Cost(await meters(main), mainCost), v1Personal = v1Cost(await meters(personal), personalCost);
    assert.deepEqual(v1Main, { sql: 0, reads: 0, writes: 0 });
    assert.equal(v1Personal.sql, 40);
    assert.equal(v1Personal.writes, 0);
    console.log("Mini App v1 D1, ten opens:", JSON.stringify({ main: v1Main, personal: v1Personal }));
    assert.equal(await db.prepare("SELECT value FROM settings WHERE key='homework:100'").first("value"), JSON.stringify(state));
    assert.equal((await personalCall(owner, "wrong")).status, 403);
    const syncStart = await meters(personal);
    const synced = await main.fetch("http://local/app/api/bootstrap?v=1&sync=media", {
      method: "POST", headers: { authorization: signed(200) },
    });
    assert.equal(synced.status, 200);
    assert.equal((await meters(personal)).writes, syncStart.writes, "error recovery is not a new student open");
    const studentMainBefore = await meters(main), studentPersonalBefore = await meters(personal);
    const student = await call(200, true);
    assert.equal(student.headers.get("x-owner-timing"), null);
    const empty = await student.json();
    const studentMain = v1Cost(await meters(main), studentMainBefore);
    const studentPersonal = v1Cost(await meters(personal), studentPersonalBefore);
    assert.equal(studentMain.sql, 0);
    // Two new settings rows, their primary-key entries and the storage counter.
    assert.deepEqual([studentMain.writes, studentPersonal.writes], [0, 6]);
    const repeatStart = await meters(personal);
    assert.equal((await call(200, true)).status, 200);
    const repeat = v1Cost(await meters(personal), repeatStart);
    assert.equal(repeat.writes, 0);
    console.log("Mini App student bootstrap D1:", JSON.stringify({ main: studentMain, personal: studentPersonal, repeat }));
    assert.equal(empty.lang, "en");
    assert.ok(empty.week.days.every(day => day.source === "none" && !day.events.length));
    for (const [id, status] of [[300, "blocked"], [400, "no-group"], [500, "consent"]]) {
      assert.equal((await (await call(id)).json()).status, status);
    }
    await storeHomework({ items: Array.from({ length: 100 }, () => ({ ...item, text: "я".repeat(1000) })) });
    const large = await (await call()).text();
    assert.ok(Buffer.byteLength(large) <= 65536 && JSON.parse(large).homework.length < 100);
    const displaced = { ...item, id: 33, subject: "PLAN ONLY", date, done: false };
    await storeHomework({ items: [displaced], afterLesson: "keep" });
    const projected = await (await call(owner, true)).json();
    assert.equal(projected.homework[0].date, "2026-12-08");
    assert.equal(projected.homework[0].preliminary, true);
    assert.equal(JSON.parse(await db.prepare("SELECT value FROM settings WHERE key='homework:100'").first("value")).items[0].date, date);
    await exerciseActions({ db, main, personal, group, date, item, storeHomework, meters, traffic, uploadMode });
    const api = (path, body) => main.fetch("http://local/app/api/" + path, { method: "POST",
      headers: { authorization: signed() }, body: JSON.stringify(body) });
    await storeHomework({ items: [{ ...item, id: 11, media: Array.from({ length: 10 }, (_, index) => ({
      t: "p", id: "album_" + index, u: "album_key_" + index, s: "album_thumb",
    })) }] });
    await main.fetch("http://local/test/download-limit");
    const task = (await (await call(owner, true)).json()).homework.find(task => task.id === 11);
    for (let i = 0; i < 35; i++) assert.equal((await api("directory", { kind: "invalid" })).status, 400);
    assert.equal((await call(owner, true)).status, 429);
    const files = task.media.map(({ index, key }) => ({ index, key }));
    const batch = () => api("thumbs", { itemId: 11, files, album: true, large: true });
    const photo = ref => api("file", { itemId: 11, ...ref });
    const beforeAlbum = await meters(personal);
    for (let visit = 0; visit < 2; visit++) {
      assert.equal((await (await batch()).arrayBuffer()).byteLength, 80);
      for (const ref of files) assert.equal(await (await photo(ref)).text(), "mock bytes");
    }
    const afterAlbum = await meters(personal);
    assert.equal(afterAlbum.writes, beforeAlbum.writes);
    assert.equal(afterAlbum.reads - beforeAlbum.reads, 110);
    assert.equal((await photo(files[0])).status, 200);
    assert.equal((await api("file-link", { itemId: 11, ...files[0] })).status, 200);
    const stopped = await batch();
    assert.equal(stopped.status, 429);
    assert.equal(stopped.headers.get("retry-after"), "60");

    await main.fetch("http://local/test/time?at=" + (now + 51 * 60000));
    await main.fetch("http://local/test/download-limit");
    traffic.length = 0;
    assert.equal((await (await batch()).arrayBuffer()).byteLength, 80);
    assert.equal(await (await photo(files[0])).text(), "mock bytes");
    assert.ok(traffic.includes("getFile"));
    uploadMode.value = "download-limited";
    for (const response of [await batch(), await photo(files[0])]) {
      assert.equal(response.status, 429);
      assert.equal(response.headers.get("retry-after"), "75");
    }
    await main.fetch("http://local/test/time?at=" + now);
    uploadMode.value = "success";
    const afterActions = await meters(personal);
    await personal.fetch("http://local/test/mode?mode=off");
    assert.equal((await call()).status, 404);
    await main.fetch("http://local/test/limit");
    assert.equal((await call()).status, 429);
    assert.equal((await main.fetch("http://local/app/api/thumbs", { method: "POST", headers: { authorization: signed() } })).status, 429);
    await main.fetch("http://local/test/mode?mode=off");
    assert.equal((await call()).status, 404);
    assert.equal((await meters(main)).writes + (await meters(personal)).writes, afterActions.writes);
  } finally { await mf.dispose(); }
});

test("Mini App access is owner-only or open to every signed account", async () => {
  assert.equal(miniAppAllowed("owner", 100, "100"), true);
  assert.equal(miniAppAllowed("owner", 200, "100"), false);
  assert.equal(miniAppAllowed("all", 200, "100"), true);
  for (const id of [0, -5, "200", null, 1.5]) assert.equal(miniAppAllowed("all", id, "100"), false);
  assert.equal(miniAppAllowed("off", 100, "100"), false);
  assert.equal(miniAppMenuUrl({ ADMIN_USER_ID: "100", PERSONAL_MINIAPP: "all", MINIAPP_URL: appUrl }, 200), appUrl);
  const link = new URL(await makeFileLink("https://example.invalid", shared, 200, 1, 0, "file"));
  assert.equal((await verifyFileLink(link.searchParams, shared)).user, "200");
  link.searchParams.set("user", "100");
  assert.equal(await verifyFileLink(link.searchParams, shared), null);
});

test("workerd idea wall is owner-only behind its flag and keeps one vote per account", async () => {
  const [mainScript, personalScript] = await Promise.all([instrumented("cloudflare/worker.js"), instrumented("personal/worker.js")]);
  const base = { modules: true, compatibilityDate: "2026-09-14", compatibilityFlags: ["nodejs_compat"] };
  const bindings = { ADMIN_USER_ID: String(owner), PERSONAL_ENABLED: "true", PERSONAL_SHARED_SECRET: shared, BOT_TOKEN: token, MINIAPP_URL: appUrl, PERSONAL_IDEAS: "owner" };
  const mf = new Miniflare(convertV4MiniflareOptions({ workers: [
    { ...base, name: "main", script: mainScript, bindings, d1Databases: { DB: "legacy" }, serviceBindings: { PERSONAL: "personal" } },
    { ...base, name: "personal", script: personalScript, bindings, d1Databases: { DB: "personal" }, serviceBindings: { SELF: "personal", LEGACY: "main" } },
  ] }));
  try {
    const [main, personal, db, mainDb] = await Promise.all([mf.getWorker("main"), mf.getWorker("personal"), mf.getD1Database("DB", "personal"), mf.getD1Database("DB", "main")]);
    await Promise.all([main, personal].map(worker => worker.fetch("http://local/test/mode?mode=all")));
    for (const [database, dir] of [[db, "personal/migrations"], [mainDb, "migrations"]]) {
      for (const name of (await readdir(dir)).filter(name => name.endsWith(".sql")).sort()) {
        const sql = (await readFile(dir + "/" + name, "utf8")).replace(/--[^\n]*/gu, "").replace(/;\s*END;/giu, "__END__;");
        for (const part of sql.split(";")) if (part.trim()) await database.prepare(part.replaceAll("__END__", "; END;")).run();
      }
    }
    const student = 200;
    await db.prepare("INSERT INTO users(user_id,group_id) VALUES(?,'OWNER'),(?,'OLD')").bind(owner, student).run();
    await db.prepare("INSERT INTO privacy_accounts(user_id,consent_version,last_active_at) SELECT user_id,2,? FROM users").bind(Date.now()).run();
    const app = (path, body = {}, id = owner) => main.fetch("http://local/app/api/" + path, { method: "POST",
      headers: { authorization: signed(id) }, body: JSON.stringify(body) });
    assert.equal((await app("bootstrap?v=1").then(r => r.json())).ideas, true);
    assert.equal(Object.hasOwn(await app("bootstrap?v=1", {}, student).then(r => r.json()), "ideas"), false);
    assert.equal((await app("ideas", { op: "list" }, student)).status, 404);
    assert.equal((await app("ideas", { op: "list", padding: "x".repeat(4096) }, student)).status, 404);
    assert.equal((await app("ideas", { op: "list", padding: "x".repeat(4096) })).status, 413);
    assert.equal((await app("ideas", { op: "add", text: "ab" })).status, 400);
    assert.equal((await app("ideas", { op: "status", id: 1, status: "gone" })).status, 400);
    const added = await app("ideas", { op: "add", text: "  Показывать\nкорпус <b>кабинета</b>  " }).then(r => r.json());
    assert.deepEqual(added.ideas.map(({ text, status, votes, mine, voted }) => ({ text, status, votes, mine, voted })),
      [{ text: "Показывать корпус <b>кабинета</b>", status: "open", votes: 0, mine: true, voted: false }]);
    const id = added.ideas[0].id;
    assert.deepEqual(Object.keys(added.ideas[0]).sort(), ["id", "mine", "status", "text", "voted", "votes"]);
    // A repeated send of the same text keeps one idea.
    assert.equal((await app("ideas", { op: "add", text: "Показывать корпус <b>кабинета</b>" }).then(r => r.json())).ideas.length, 1);
    for (let i = 0; i < 2; i++) assert.equal((await app("ideas", { op: "vote", id, on: true }).then(r => r.json())).ideas[0].votes, 1);
    assert.equal((await app("ideas", { op: "vote", id, on: false }).then(r => r.json())).ideas[0].votes, 0);
    assert.equal((await app("ideas", { op: "status", id, status: "done" }).then(r => r.json())).ideas[0].status, "done");
    // Done ideas no longer collect votes.
    for (const on of [true, false]) assert.equal((await app("ideas", { op: "vote", id, on })).status, 409);
    assert.equal((await app("ideas", { op: "vote", id: 999, on: true })).status, 404);
    // Two more ideas reach the daily limit of three.
    for (const text of ["Вторая идея для бота", "Третья идея для бота"]) assert.equal((await app("ideas", { op: "add", text })).status, 200);
    assert.equal((await app("ideas", { op: "add", text: "Четвертая идея для бота" })).status, 429);
    await main.fetch("http://local/test/ideas-mode?mode=all");
    assert.equal((await app("ideas", { op: "list" }, student)).status, 404);
    await personal.fetch("http://local/test/ideas-mode?mode=all");
    const studentView = await app("ideas", { op: "list", userId: owner }, student).then(r => r.json());
    assert.ok(studentView.ideas.length && studentView.ideas.every(idea => !idea.mine));
    assert.equal(studentView.owner, false);
    assert.equal((await app("ideas", { op: "remove", id, userId: owner }, student)).status, 404);
    assert.equal((await app("ideas", { op: "status", id, status: "hidden" }, student)).status, 403);
    for (const body of [{ op: "reply", id, text: "Ответ" }, { op: "delete", id }]) {
      assert.equal((await app("ideas", { ...body, userId: owner }, student)).status, 403);
      assert.equal((await personal.fetch("http://local/miniapp/ideas", { method: "POST",
        headers: { authorization: "Bearer " + shared }, body: JSON.stringify({ ...body, userId: student }) })).status, 403);
    }
    const text = "😀".repeat(500);
    const replied = await app("ideas", { op: "reply", id, text });
    assert.equal(replied.status, 200);
    assert.equal((await replied.json()).ideas.find(idea => idea.id === id).reply, text);
    const cleared = await app("ideas", { op: "reply", id, text: "" });
    assert.equal(cleared.status, 200);
    assert.equal(Object.hasOwn((await cleared.json()).ideas.find(idea => idea.id === id), "reply"), false);
    const votedId = studentView.ideas.find(idea => idea.status === "open").id;
    assert.equal((await app("ideas", { op: "vote", id: votedId, on: true }, student)).status, 200);
    const deleted = await app("ideas", { op: "delete", id: votedId });
    assert.equal(deleted.status, 200);
    assert.equal((await deleted.json()).ideas.some(idea => idea.id === votedId), false);
    assert.equal(await db.prepare("SELECT 1 FROM idea_votes WHERE idea_id=?").bind(votedId).first(), null);
    assert.equal((await app("ideas", { op: "list" }, 300)).status, 403);
    await main.fetch("http://local/test/limit");
    assert.equal((await app("ideas", { op: "list" }, student)).status, 429);
  } finally { await mf.dispose(); }
});


test("at 22:00 Minsk moderation sends immediately, a busy lease recovers on the next skipped night tick", async t => {
  const messages = [];
  let refuse = false;
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: await instrumented("personal/worker.js"), d1Databases: { DB: "notice" },
    compatibilityDate: "2026-09-14", compatibilityFlags: ["nodejs_compat"],
    bindings: { ADMIN_USER_ID: String(owner), PERSONAL_SHARED_SECRET: shared, BOT_TOKEN: token, MINIAPP_URL: appUrl,
      PERSONAL_IDEAS: "all", PERSONAL_BRANDED_MENU: "true", PERSONAL_USER_LEASE: "true" },
    outboundService: async request => {
      assert.match(request.url, /sendMessage$/u);
      if (refuse) {
        refuse = false;
        return Response.json({ ok: false, error_code: 429, description: "Too Many Requests", parameters: { retry_after: 2 } }, { status: 429 });
      }
      messages.push(await request.json());
      return Response.json({ ok: true, result: { message_id: messages.length } });
    },
  }));
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  for (const name of (await readdir("personal/migrations")).filter(name => name.endsWith(".sql")).sort()) {
    const sql = (await readFile("personal/migrations/" + name, "utf8")).replace(/--[^\n]*/gu, "").replace(/;\s*END;/giu, "__END__;");
    for (const part of sql.split(";")) if (part.trim()) await db.prepare(part.replaceAll("__END__", "; END;")).run();
  }
  const at = Date.parse("2026-12-13T22:00:00+03:00");
  const clock = offset => mf.dispatchFetch("http://local/test/time?at=" + (at + offset));
  const tick = async offset => {
    await clock(offset);
    assert.deepEqual(await (await mf.dispatchFetch("http://local/test/idea-tick")).json(), ["/tick/privacy"]);
  };
  const writes = async () => (await (await mf.dispatchFetch("http://local/test/meters")).json()).writes;
  const post = async body => {
    const response = await mf.dispatchFetch("http://local/miniapp/ideas", { method: "POST",
      headers: { authorization: "Bearer " + shared }, body: JSON.stringify({ userId: owner, ...body }) });
    return response.status;
  };
  await clock(0);
  await db.prepare("INSERT INTO users(user_id,group_id) VALUES(?, 'A'),(200,'A')").bind(owner).run();
  await db.prepare("INSERT INTO ideas(user_id,text,created_at) VALUES(?,'Owner',1),(200,'First',2),(200,'Second',3)").bind(owner).run();
  // Even an earlier job must not be sent by a moderation request.
  await db.prepare("INSERT INTO jobs(id,user_id,epoch,kind,priority,due) VALUES('200:other',200,1,'commands',1,1)").run();
  await post({ id: 1, op: "status", status: "planned" }); // Warm the day's budget.
  let start = await writes();
  assert.equal(await post({ id: 1, op: "status", status: "done" }), 200);
  const ownStatus = (await writes()) - start;
  start = await writes();
  assert.equal(await post({ id: 1, op: "reply", text: "Thanks!" }), 200);
  const ownReply = (await writes()) - start;
  assert.equal(messages.length, 0);
  start = await writes();
  assert.equal(await post({ id: 2, op: "status", status: "planned" }), 200);
  const firstStatus = (await writes()) - start;
  assert.equal(messages.length, 1);
  assert.equal(messages[0].chat_id, 200);
  assert.match(messages[0].text, /В разработке/u);
  await clock(2000);
  start = await writes();
  assert.equal(await post({ id: 3, op: "reply", text: "Спасибо" }), 200);
  const firstReply = (await writes()) - start;
  assert.equal(messages.length, 2);
  assert.match(messages[1].text, /Статус: Предложена\nОтвет: Спасибо/u);
  // The next reservation absorbs the unused budget without a separate write.
  assert.deepEqual([ownStatus, ownReply], [3, 2]);
  assert.ok(firstStatus <= 20 && firstReply <= 19);
  t.diagnostic(JSON.stringify({ ownStatus, ownReply, firstStatus, firstReply }));
  await clock(5000);
  await db.prepare("UPDATE users SET lease_token='busy',lease_until=? WHERE user_id=200").bind(at + 30000).run();
  assert.equal(await post({ id: 2, op: "status", status: "done" }), 200);
  assert.equal(messages.length, 2);
  await tick(60000);
  assert.equal(messages.length, 3);
  assert.match(messages[2].text, /Статус: Выполнена/u);
  await tick(120000);
  assert.equal(messages.length, 3);
  assert.equal(await db.prepare("SELECT status FROM jobs WHERE id='200:other'").first("status"), "pending");
  assert.equal(await db.prepare("SELECT COUNT(*) n FROM operations WHERE status='succeeded'").first("n"), 3);
  start = await writes();
  for (const on of [true, false]) assert.equal(await post({ op: "vote", id: 2, on }), 409);
  assert.equal(await writes(), start);
  await clock(125000);
  start = await writes();
  assert.equal(await post({ id: 2, op: "reply", text: "Готово" }), 200);
  assert.equal(messages.length, 4);
  t.diagnostic("follow-up reply W " + ((await writes()) - start));
  await clock(129000);
  refuse = true;
  assert.equal(await post({ id: 3, op: "status", status: "done" }), 200);
  assert.equal(refuse, false);
  assert.equal(messages.length, 4);
  await tick(180000);
  await tick(240000);
  assert.equal(messages.length, 5);
  assert.match(messages[4].text, /Статус: Выполнена/u);
});

test("approved curator periods follow bells and PDF, stay in the current group and reach its student only", () =>
  withAccountWorkers(async ({ db, mainDb, app, main, personal, telegram }) => {
    const instant = Date.parse("2026-12-17T12:00:00+03:00");
    const api = (body, id = owner, path = "teacher-hw") => main.fetch("http://local/app/api/" + path,
      { method: "POST", headers: { authorization: signed(id, instant) }, body: JSON.stringify(body) });
    await Promise.all([main, personal].map(w => w.fetch("http://local/test/time?at=" + instant)));
    for (const id of [owner, 200, 300]) assert.equal((await api({ version: privacyVersion }, id, "consent")).status, 200);
    for (const [id, group] of [[200, "8СА"], [300, "9СА"]])
      await db.prepare("INSERT INTO users(user_id,group_id) VALUES(?,?)").bind(id, group).run();
    const settings = { status: "approved", key: "иванов|аа", label: "Иванов А.А.", curator: "8Са" };
    const seat = patch => mainDb.prepare("INSERT OR REPLACE INTO teacher_settings VALUES('apply:100',?)")
      .bind(JSON.stringify({ ...settings, ...patch })).run();
    const plan = { label: "8Са", days: {
      monday: { lessons: [], hours: ["curator_hour"] }, thursday: { lessons: [], hours: ["information_hour"] },
    } };
    for (const [key, value] of [["weekly:manifest", { groups: ["8СА"], effectiveFrom: "2026-12-01" }], ["weekly:8СА", plan]])
      await db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").bind(key, JSON.stringify(value)).run();
    const tutor = { op: "add", group: "8Са", subject: "Кураторский час", date: "2026-12-21", room: "205", text: "Сбор группы" };
    const info = { ...tutor, subject: "Информационный час", date: "2027-01-07", room: "310" };
    await seat({ status: "pending" });
    assert.equal((await api(tutor)).status, 403);
    await seat({ curator: null, curatorRequest: { status: "pending", group: "8Са" } });
    assert.equal((await api(tutor)).status, 400);
    await seat({});
    const meters = () => Promise.all([main, personal].map(w => w.fetch("http://local/test/meters").then(r => r.json())));
    let prev = await meters();
    const measure = async (label, input) => {
      const response = await api(input), current = await meters();
      console.log(label, current.map((x, i) => [x.reads - prev[i].reads, x.writes - prev[i].writes]));
      assert.equal(current[1].writes, prev[1].writes);
      prev = current;
      assert.equal(response.status, 200);
      return response.json();
    };
    const { lessons } = await measure("period options", { op: "options" });
    assert.ok(lessons.some(l => l.date === tutor.date && l.hour === "curator_hour"));
    assert.deepEqual(lessons.filter(l => l.hour === "information_hour").map(l => l.date), ["2027-01-07", "2027-01-14"]);
    const first = await measure("period add", tutor);
    assert.equal((await measure("period duplicate", tutor)).item.id, first.item.id);
    await measure("period info", info);
    const change = { ...tutor, id: first.item.id, op: "edit", room: "212" };
    assert.equal((await measure("period room edit", change)).item.room, "212");
    const feed = async id => (await (await api({}, id, "bootstrap?v=1")).json()).teacherHomework;
    assert.deepEqual((await feed(200)).map(i => [i.subject, i.room, i.text]), [[tutor.subject, "212", tutor.text], [info.subject, "310", info.text]]);
    assert.deepEqual(await feed(300), []);
    assert.equal((await api(tutor, 200)).status, 403);
    for (const extra of [{ date: "2026-12-22" }, { group: "9Са" }, { subject: "Физика" }, { room: "" },
      { room: "a\nb" }, { room: "1".repeat(41) }, { date: "2026-12-24", subject: info.subject }])
      assert.equal((await api({ ...tutor, ...extra })).status, 400);
    await db.prepare("INSERT INTO active_versions(date,dataset_id,generation) VALUES(?,'replacement',2)").bind(tutor.date).run();
    assert.equal((await api(change)).status, 400);
    for (const curator of ["9Са", null]) {
      await seat({ curator });
      assert.equal((await api(info)).status, 400);
      assert.equal((await api({ ...change, date: "2026-12-28" })).status, 400);
      assert.deepEqual(await feed(300), []);
    }
    assert.ok(telegram.every(m => m.chat_id !== 300));
    assert.ok(telegram.some(m => m.chat_id === 200 && m.text.includes("Кабинет 310")));
  }, "all"));
