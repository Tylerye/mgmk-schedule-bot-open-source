import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { miniAppIdentity } from "../cloudflare/miniapp-auth.js";
import { miniAppMenuUrl } from "../src/personal/miniapp-access.js";
import { menu } from "../src/personal/view.js";
import { sendWithThemeFallback } from "../src/chat-theme.js";
import { sampleSchedule } from "./helpers/personal-fixture.js";

const now = Date.parse("2026-12-05T16:30:00+03:00");
const token = "123:miniapp-fixture", shared = "miniapp-fixture-shared";
const appUrl = "https://example.invalid/app/";
const owner = 100;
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

test("owner gets a web_app button and the ordinary menu serializes exactly as before", async () => {
  const config = { PERSONAL_MINIAPP: "owner", ADMIN_USER_ID: String(owner), MINIAPP_URL: appUrl };
  for (const language of ["ru", "en"]) {
    for (const branded of [false, true]) {
      const user = { user_id: 200, language, group_id: "FIXTURE" };
      assert.equal(JSON.stringify(menu(user, false, branded, miniAppMenuUrl(config, user.user_id))),
        JSON.stringify(menu(user, false, branded)));
    }
  }
  const user = { user_id: owner };
  assert.equal(miniAppMenuUrl({ ...config, PERSONAL_MINIAPP: undefined }, owner), null);
  const old = menu(user, false, true), updated = menu(user, false, true, miniAppMenuUrl(config, owner));
  const launch = { text: "Приложение", web_app: { url: appUrl } };
  assert.deepEqual(updated.inline_keyboard.filter(row => !row[0].web_app), old.inline_keyboard);
  assert.deepEqual(updated.inline_keyboard.find(row => row[0].web_app), [launch]);
  let attempts = 0;
  const fallback = await sendWithThemeFallback((text, keyboard) => {
    if (++attempts === 1) throw Object.assign(new Error("emoji"), { apiRejected: true, errorCode: 400, description: "invalid emoji" });
    return keyboard;
  }, "Menu", updated);
  assert.deepEqual(fallback.inline_keyboard.find(row => row[0].web_app), [launch]);
});

async function instrumented(entry) {
  const contents = `
    import worker from './${entry}';
    const RealDate = Date;
    globalThis.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [${now}])); }
      static now() { return ${now}; }
    };
    const count = { sql: 0, reads: 0, writes: 0 };
    let mode = "owner", limited = false;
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
    export default { fetch(request, env, ctx) {
      const path = new URL(request.url).pathname;
      if (path === "/test/meters") return Response.json(count);
      if (path === "/test/mode") { mode = new URL(request.url).searchParams.get("mode"); return new Response(); }
      if (path === "/test/limit") { limited = true; return new Response(); }
      return worker.fetch(request, { ...env, DB: wrap(env.DB), PERSONAL_MINIAPP: mode,
        MINIAPP_USER: { limit: async ({key}) => ({ success: !limited && Boolean(key) }) } }, ctx);
    } };
  `;
  const result = await build({ stdin: { contents, resolveDir: process.cwd() }, bundle: true, write: false,
    format: "esm", platform: "neutral", external: ["node:crypto"] });
  return result.outputFiles[0].text;
}

test("workerd Mini App serves only the signed account and writes zero D1 rows across both Workers", async () => {
  const [mainScript, personalScript] = await Promise.all([instrumented("cloudflare/worker.js"), instrumented("personal/worker.js")]);
  const base = { modules: true, compatibilityDate: "2026-09-14", compatibilityFlags: ["nodejs_compat"] };
  const bindings = { ADMIN_USER_ID: String(owner), PERSONAL_ENABLED: "true", PERSONAL_PUBLIC: "true",
    PERSONAL_SHARED_SECRET: shared, BOT_TOKEN: token, MINIAPP_URL: appUrl };
  const mf = new Miniflare(convertV4MiniflareOptions({ workers: [
    { ...base, name: "main", script: mainScript, bindings, d1Databases: { DB: "legacy" }, serviceBindings: { PERSONAL: "personal" } },
    { ...base, name: "personal", script: personalScript, bindings, d1Databases: { DB: "personal" } },
  ] }));
  try {
    const [main, personal] = await Promise.all([mf.getWorker("main"), mf.getWorker("personal")]);
    const db = await mf.getD1Database("DB", "personal");
    for (const name of (await readdir("personal/migrations")).filter(name => name.endsWith(".sql")).sort()) {
      const sql = (await readFile("personal/migrations/" + name, "utf8")).replace(/--[^\n]*/gu, "").replace(/;\s*END;/giu, "__END__;");
      for (const part of sql.split(";")) if (part.trim()) await db.prepare(part.replaceAll("__END__", "; END;")).run();
    }
    const group = "8СА", date = "2026-12-07";
    await db.prepare("INSERT INTO users(user_id,group_id,blocked,language) VALUES (100,?,0,'ru'),(200,'EMPTY',0,'en'),(300,?,1,'ru'),(400,NULL,0,'ru')").bind(group, group).run();
    const schedule = await sampleSchedule(group, date);
    const saturday = await sampleSchedule(group, "2026-12-05");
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
        },
      })).run();
    const state = { afterLesson: "done", items: [item, { ...item, date: saturday.date }, { ...item, group: "OTHER" },
      { ...item, done: true, doneAt: "2026-11-18" }], draft: { text: "private draft" } };
    const storeHomework = state => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('homework:100',?)").bind(JSON.stringify(state)).run();
    await storeHomework(state);
    const meters = worker => worker.fetch("http://local/test/meters").then(response => response.json());
    const call = (id = owner) => main.fetch("http://local/app/api/bootstrap?user_id=200", {
      method: "POST", headers: { authorization: signed(id) }, body: JSON.stringify({ user_id: 200 }),
    });
    const personalCall = (id, secret = shared) => personal.fetch("http://local/miniapp/bootstrap", {
      method: "POST", headers: { authorization: "Bearer " + secret }, body: JSON.stringify({ userId: id }),
    });
    for (let i = 0; i !== 10; i++) {
      const response = await call();
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const body = await response.text(), data = JSON.parse(body);
      assert.equal(data.group.id, group);
      assert.equal(data.week.from, date);
      assert.equal(data.week.days.find(day => day.date === saturday.date).source, "pdf");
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
    assert.equal(personalCost.sql, 30);
    assert.ok(personalCost.reads <= 2000, JSON.stringify(personalCost));
    console.log("Mini App D1, ten opens:", JSON.stringify({ main: mainCost, personal: personalCost }));
    assert.equal(await db.prepare("SELECT value FROM settings WHERE key='homework:100'").first("value"), JSON.stringify(state));
    assert.equal((await personalCall(owner, "wrong")).status, 403);
    assert.equal((await personalCall(200)).status, 403);
    assert.equal((await call(200)).status, 403);
    await main.fetch("http://local/test/mode?mode=all");
    assert.equal((await call(200)).status, 403);
    await personal.fetch("http://local/test/mode?mode=all");
    const empty = await (await call(200)).json();
    assert.equal(empty.lang, "en");
    assert.ok(empty.week.days.every(day => day.source === "none" && !day.events.length));
    for (const [id, status] of [[300, "blocked"], [400, "no-group"], [500, "no-user"]]) {
      assert.equal((await (await call(id)).json()).status, status);
    }
    await storeHomework({ items: Array.from({ length: 100 }, () => ({ ...item, text: "я".repeat(1000) })) });
    const large = await (await call()).text();
    assert.ok(Buffer.byteLength(large) <= 65536 && JSON.parse(large).homework.length < 100);
    await personal.fetch("http://local/test/mode?mode=off");
    assert.equal((await call()).status, 404);
    await main.fetch("http://local/test/limit");
    assert.equal((await call()).status, 429);
    await main.fetch("http://local/test/mode?mode=off");
    assert.equal((await call()).status, 404);
    assert.equal((await meters(main)).writes + (await meters(personal)).writes, 0);
  } finally { await mf.dispose(); }
});
