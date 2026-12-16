import assert from "node:assert/strict";
import test from "node:test";
import { readFile, readdir } from "node:fs/promises";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { relative } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { addDays, dateInTimezone } from "../src/dates.js";
import { sampleSchedule } from "./helpers/personal-fixture.js";
import { collectPersonalUpdate, validHomeworkUpdate } from "../src/personal/update.js";
import { mediaLabel, mediaRequests } from "../src/personal/homework-media.js";
import { homeworkMediaRequests, normalizeHomework } from "../src/personal/homework.js";

const owner = 100;
const group = "8СА";
const makeFile = (type, index) => ({ file_id: type + "_" + index, file_unique_id: "unique_" + type + "_" + index,
  ...(type === "d" ? { file_name: "Homework " + index + ".pdf", mime_type: "application/pdf" } : {}) });
const incoming = (type, index, mediaGroup, caption = "") => ({
  ...(type === "p" ? { photo: [makeFile(type, index + 1000), makeFile(type, index)] } : { document: makeFile(type, index) }),
  ...(mediaGroup ? { media_group_id: mediaGroup } : {}), caption,
});

const captions = requests => requests.flatMap(([, body]) => (body.media ?? [body]).map(attachment => attachment.caption));

test("homework attachments caption only the first item in the user's date format", () => {
  const media = [...Array.from({ length: 15 }, (_, i) => ({ t: "p", id: "p_" + i })),
    ...Array.from({ length: 5 }, (_, i) => ({ t: "d", id: "d_" + i }))];
  const item = { subject: "Математика", date: "2026-12-05", media };
  assert.deepEqual(captions(homeworkMediaRequests(item, { language: "ru" })),
    ["Математика · сб, 05.12", ...Array(19).fill(undefined)]);
  assert.deepEqual(captions(homeworkMediaRequests(item, { language: "en" })),
    ["Математика · Sat, 05.12", ...Array(19).fill(undefined)]);
  assert.deepEqual(captions(homeworkMediaRequests({ ...item, date: null, media: [media[15]] }, { language: "ru" })),
    ["Математика"]);
});

test("photo and document collection honors owner, size, captions and the video exclusion", () => {
  const update = fields => collectPersonalUpdate({ update_id: 1, message: { from: { id: owner },
    chat: { id: owner, type: "private" }, ...fields } });
  assert.equal(update({ video: {}, caption: "caption" }), null);
  assert.equal(update({ document: { ...makeFile("d", 0), mime_type: "video/webm" } }), null);
  assert.equal(update({ voice: {}, reply_to_message: {} }), null);
  const album = update(incoming("p", 8, "987", "x".repeat(1100)));
  assert.equal(album.action, "hw:media");
  assert.equal(album.media.id, "p_8");
  assert.equal(album.caption.length, 1000);
  assert.equal(validHomeworkUpdate(album), true);
  assert.equal(Boolean(validHomeworkUpdate({ ...album, media: { ...album.media, id: "x".repeat(513) } })), false);
  assert.equal(validHomeworkUpdate({ ...album, action: "hw:show:1" }), false);
  const doc = update(incoming("d", 1));
  assert.equal(doc.media.n, "Homework 1.pdf");
  assert.deepEqual(mediaRequests([doc.media], "Caption"), [["sendDocument", { document: "d_1", caption: "Caption" }]]);
  const now = new Date("2026-12-01T10:00:00+03:00");
  assert.deepEqual(normalizeHomework({ items: [{ done: true, doneAt: "2026-11-17", media: [doc.media] }] },
    { group_id: group }, null, now).items, []);
});

async function bundled(entry, name, baseline) {
  const contents = `
    import worker from './${entry}';
    let writes = 0, reads = 0, active = 0; const byTable = {};
    const wrapped = new WeakMap();
    const bound = new WeakMap();
    const measure = (r,sql) => {
      const n = r.meta?.rows_written ?? 0;
      writes += n;
      reads += r.meta?.rows_read ?? 0;
      const table = /(?:INSERT(?: OR IGNORE)? INTO|UPDATE) ([a-z_]+)/iu.exec(sql)?.[1];
      if(n) byTable[table ?? 'other'] = (byTable[table ?? 'other'] ?? 0) + n;
      return r;
    };
    const wrap = db => {
      if (!wrapped.has(db)) wrapped.set(db, {
        prepare(sql) { const wrapStatement = stmt => {
          const object = { bind(...args) {return wrapStatement(stmt.bind(...args));},
            async all() { return measure(await stmt.all(),sql); },
            async run() { return measure(await stmt.run(),sql); },
            async first(column) {const r = measure(await stmt.all(),sql);return column ? r.results[0]?.[column] ?? null : r.results[0] ?? null;},
          };
          bound.set(object, {stmt,sql});
          return object;
        }; return wrapStatement(db.prepare(sql)); },
        async batch(stmts) { const calls=stmts.map(s=>bound.get(s));return (await db.batch(calls.map(s=>s.stmt))).map((r,i)=>measure(r,calls[i].sql)); },
      });
      return wrapped.get(db);
    };
    export default { async fetch(request, env, ctx) {
      const url = new URL(request.url);
      if (url.pathname === '/test-meta') return Response.json({ writes, reads, byTable });
      if (url.pathname === '/test-active') return Response.json(active);
      return worker.fetch(request, { ...env, DB: wrap(env.DB) }, {
        waitUntil(task) {
          active++;
          ctx.waitUntil(Promise.resolve(task).finally(() => { active--; }));
        },
      });
    }};`;
  return { name, modules: true, script: (await build({ stdin: { contents, resolveDir: process.cwd() }, bundle: true,
    write: false, format: "esm", platform: "neutral", external: ["node:crypto"],
    plugins: baseline ? [{ name: "before-homework-media", setup(bundle) {
      bundle.onLoad({filter: /[\\/](?:cloudflare[\\/](?:worker|ingress-admission|personal-relay)|src[\\/]personal[\\/]update)\.js$/}, args => {
        const path = relative(process.cwd(),args.path).replaceAll("\\","/");
        return {contents: execFileSync("git", ["show", baseline + ":" + path], {encoding:"utf8"}), loader:"js"};
      });
    } }] : [],
    })).outputFiles[0].text,
  compatibilityDate: "2026-09-14", compatibilityFlags: ["nodejs_compat"], d1Databases: { DB: name } };
}

async function migrate(db, directory) {
  for (const file of (await readdir(directory)).filter(name => name.endsWith(".sql")).sort()) {
    const source = await readFile(directory + "/" + file, "utf8");
    for (const part of source.replace(/--[^\n]*/gu, "").replace(/;\s*END;/giu, "__END__;").split(";"))
      if (part.trim()) await db.prepare(part.replaceAll("__END__", "; END;")).run();
  }
}

test("Main and Personal preserve attachments, account D1 usage and deliver albums once", async () => {
  const calls = [];
  // The real album timer can expire while a slow runner is still posting
  // files. Hold only the consumer until the fixture has submitted the burst.
  let collecting;
  const burst = async send => {
    collecting = Promise.withResolvers();
    try { await send(); }
    finally { collecting.resolve(); collecting = null; }
  };
  let rejectMedia = false, transientSend = false, ambiguousSend = false;
  const [mainOptions, personalOptions] = await Promise.all([bundled("cloudflare/worker.js", "main"), bundled("personal/worker.js", "personal")]);
  const mf = new Miniflare(convertV4MiniflareOptions({ workers: [
    { ...mainOptions, bindings: { BOT_TOKEN: "42:fake", ADMIN_USER_ID: String(owner), PERSONAL_ENABLED: "true",
      PERSONAL_SHARED_SECRET: "test-personal", TELEGRAM_WEBHOOK_SECRET: "test-hook", LOG_LEVEL: "error" },
    serviceBindings: { PERSONAL: "personal" } },
    { ...personalOptions, bindings: { ADMIN_USER_ID: String(owner), PERSONAL_SHARED_SECRET: "test-personal",
      BOT_TOKEN: "fake", PERSONAL_DELIVERY_ENABLED: "true", PERSONAL_BRANDED_MENU: "true" }, serviceBindings: {
      SELF: async (request, runtime) => {
        if (new URL(request.url).pathname.startsWith("/inbox/")) await collecting?.promise;
        return (await runtime.getWorker("personal")).fetch(request);
      },
    },
    outboundService: async request => {
      const method = new URL(request.url).pathname.split("/").at(-1), body = await request.json();
      calls.push({ method, body });
      if (ambiguousSend && method === "sendMediaGroup") return Response.json({ ok: true, result: [] });
      if (transientSend && method === "sendMediaGroup" && body.media.length === 5 && body.media[0].type === "photo") {
        transientSend = false;
        return Response.json({ ok: false, error_code: 429, parameters: { retry_after: 1 } }, { status: 429 });
      }
      if (rejectMedia && method === "sendMediaGroup")
        return Response.json({ ok: false, error_code: 400, description: "Bad Request: wrong file identifier" }, { status: 400 });
      return Response.json({ ok: true, result: method === "sendMediaGroup"
        ? body.media.map((_, i) => ({ message_id: 1000 * calls.length + i })) : { message_id: 1000 * calls.length } });
    } },
  ] }));
  try {
    const main = await mf.getWorker("main"), personal = await mf.getWorker("personal");
    const db = await mf.getD1Database("DB", "personal"), mainDb = await mf.getD1Database("DB", "main");
    await Promise.all([migrate(mainDb, "migrations"), migrate(db, "personal/migrations")]);
    const date = addDays(dateInTimezone(new Date(), "Europe/Minsk"), 1), schedule = await sampleSchedule(group, date);
    const subject = schedule.lessons[0].variants[0].subject;
    await db.prepare("INSERT INTO users(user_id,group_id) VALUES(?,?),(200,?)").bind(owner, group, group).run();
    await db.prepare("INSERT INTO privacy_accounts(user_id,consent_version,last_active_at) SELECT user_id,2,? FROM users").bind(Date.now()).run();
    for (const id of [owner, 200]) for (const code of ["", "ru", "en"])
      await db.prepare("INSERT INTO settings VALUES(?,?)").bind(`commands-v2:${id}:${code}`, JSON.stringify(`${code || "ru"}:0:d`)).run();
    await db.prepare("INSERT INTO datasets(id,date,generation,manifest,expected_count,status) VALUES('sample',?,1,'{}',1,'ready')").bind(date).run();
    await db.prepare("INSERT INTO active_versions(date,dataset_id,generation) VALUES(?,'sample',1)").bind(date).run();
    await db.prepare("INSERT INTO snapshots(dataset_id,group_id,hash,payload) VALUES('sample',?,?,?)").bind(group, schedule.hash, JSON.stringify(schedule)).run();
    let id = 1000;
    const state = async () => JSON.parse(await db.prepare("SELECT value FROM settings WHERE key='homework:100'").first("value"));
    const setState = value => db.prepare("INSERT INTO settings(key,value) VALUES('homework:100',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .bind(JSON.stringify(value)).run();
    const readCosts = async () => Promise.all([main, personal].map(async worker => (await worker.fetch("http://local/test-meta")).json()));
    const costs = (before, after) => Object.fromEntries(["main", "personal"].map((key, i) => [key, after[i].writes - before[i].writes]));
    const breakdown = (before,after) => Object.fromEntries(["main","personal"].map((key,i) => [key,Object.fromEntries(
      Object.entries(after[i].byTable).map(([table,count])=>[table,count-(before[i].byTable[table]??0)]).filter(([,n])=>n))]));
    const statementCosts = {};
    const pending = () => db.prepare("SELECT (SELECT count(*) FROM inbox WHERE status='pending')+(SELECT count(*) FROM jobs WHERE status='pending') AS n").first("n");
    const settled = async (count, label) => {
      for (let i = 0; i < 160; i++) {
        if (calls.length >= count && await pending() === 0
          && await (await personal.fetch("http://local/test-active")).json() === 0) return;
        await new Promise(resolve => setTimeout(resolve, 45));
      }
      const inbox = await db.prepare("SELECT count(*) AS n FROM inbox WHERE status='pending'").first("n");
      const jobs = await db.prepare("SELECT kind,due-? AS delay FROM jobs WHERE status='pending' LIMIT 5").bind(Date.now()).all();
      assert.fail(`${label}: calls ${calls.length}/${count}, inbox ${inbox}, jobs ${JSON.stringify(jobs.results)}`);
    };
    const request = async body => {
      const response = await main.fetch("http://local/telegram/webhook", { method: "POST",
        headers: { "x-telegram-bot-api-secret-token": "test-hook", "content-type": "application/json" }, body: JSON.stringify(body) });
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal((await response.json()).limited, undefined);
    };
    const hide = async changes => {
      const data = "hide:homework";
      const response = await main.fetch("http://local/telegram/webhook", { method: "POST",
        headers: { "x-telegram-bot-api-secret-token": "test-hook", "content-type": "application/json" },
        body: JSON.stringify({ update_id: ++id, callback_query: { id: "tap", from: { id: owner }, data,
          message: { message_id: 44, from: { id: 42, is_bot: true }, chat: { id: owner, type: "private" },
            photo: [{}], reply_markup: { inline_keyboard: [[{ callback_data: data }]] }, ...changes } } }) });
      return response.json();
    };
    const beforeHide = await readCosts();
    assert.deepEqual(await hide({}), { method: "deleteMessage", chat_id: owner, message_id: 44 });
    for (const changes of [{ from: { id: 43, is_bot: true } }, { reply_markup: null }, { photo: [] },
      { chat: { id: 200, type: "private" } }, { chat: { id: owner, type: "group" } }])
      assert.deepEqual(await hide(changes), { ok: true });
    assert.deepEqual(await readCosts(), beforeHide);
    const message = (fields, userId = owner) => request({ update_id: ++id, message: { message_id: id,
      chat: { id: userId, type: "private" }, from: { id: userId }, ...fields } });
    const tap = (action, editId = 99) => request({ update_id: ++id, callback_query: {
      id: "tap" + id, from: { id: owner }, message: { message_id: editId, chat: { id: owner, type: "private" } }, data: "personal:" + action,
    } });
    const simulateFreshAdmission = () => mainDb.prepare("DELETE FROM runtime_locks WHERE name LIKE 'ingress:%'").run();
    const gate = async () => {
      await db.prepare("UPDATE users SET last_api_at=0 WHERE user_id=?").bind(owner).run();
      await db.prepare("UPDATE rate_gate SET next_at=0 WHERE key='telegram'").run();
    };
    async function draft(items = []) {
      const promptUpdate = ++id, until = Date.now() + 600000;
      await setState({ items, draft: { group, subject, promptUpdate, until, plainUntil: until } });
      await db.prepare("INSERT INTO operations(id,user_id,method,status,result,started_at) VALUES(?,100,'sendMessage','succeeded','{\"message_id\":88}',0)")
        .bind(`100:reply:${promptUpdate}:0:test`).run();
      await simulateFreshAdmission();
      await gate();
    }
    const inputAlbum = (type, amount, prefix, caption = "") => burst(async () => {
      for (let i = 0; i < amount; i++) await message(incoming(type, i, prefix, i === amount - 1 ? caption : ""));
    });
    const matrix = {};
    for (const name of ["text", "one-photo", "15-photos", "five-files", "15-photos-five-files"]) {
      await draft();
      const before = await readCosts(), opening = calls.length;
      const isText = name === "text";
      const photos = isText || name === "five-files" ? 0 : name === "one-photo" ? 1 : 15;
      const files = name.includes("files") ? 5 : 0;
      if (isText) await message({ text: "Sample task" });
      else if (photos === 1) await message(incoming("p", 0));
      else if (photos) await inputAlbum("p", photos, "photoSet", "Album caption");
      if (photos || isText) await settled(opening + 1, name + " first confirmation");
      if (files) {
        // Start the second album with the same simulated chat cooldown as
        // the first. The fixture has no minute Cron to resume deferred jobs.
        if (photos) await gate();
        await inputAlbum("d", files, "docSet");
        await settled(opening + (photos ? 2 : 1), name + " file confirmation");
      }
      assert.equal(calls.length - opening, photos && files ? 2 : 1);
      const confirmation = calls.at(-1);
      if (photos > 1) assert.match(confirmation.body.text, /Album caption/u);
      if (!isText) assert.ok(confirmation.body.text.includes("(" + mediaLabel({ photos, files }, false) + ")"));
      const button = confirmation.body.reply_markup.inline_keyboard.flat().find(key => key.callback_data.startsWith("personal:hw:save:"));
      assert.ok(button);
      await gate();
      await tap(button.callback_data.slice(9), 1000 * calls.length);
      await settled(calls.length + (calls.at(-1) === confirmation ? 1 : 0), name + " save");
      const saved = await state();
      assert.equal(saved.draft, null);
      assert.equal(saved.items[0].media?.length ?? 0, photos + files);
      matrix[name] = costs(before, await readCosts());
      statementCosts[name] = breakdown(before, await readCosts());
    }

    await gate();
    const big = (await state()).items[0];
    const beforeSettings = await readCosts();
    for (const [mode, style] of [["done", "primary"], ["delete", "danger"], ["keep", "success"]]) {
      await gate();
      const start = calls.length;
      await tap("hw:after:settings");
      await settled(start + 1, "switch after-lesson mode");
      const setting = calls[start].body.reply_markup.inline_keyboard.flat()
        .find(button => button.callback_data === "personal:hw:after:settings");
      assert.equal(setting.style, style);
      assert.equal((await state()).afterLesson, mode);
    }
    matrix.settings = costs(beforeSettings, await readCosts());
    // One new user index entry per incoming update makes erasure an index lookup.
    assert.ok(matrix.settings.personal <= 78, JSON.stringify(matrix.settings));
    await gate();
    const measure = async (action, label) => {
      await gate();
      const before = await readCosts(), count = calls.length;
      await tap(action);
      await settled(count + 1, label);
      const after = await readCosts();
      console.log(label, after.map((v,i) => [v.reads-before[i].reads,v.writes-before[i].writes]));
    };
    await measure("hw:edit:" + big.id, "edit");
    await measure("hw:cancel:" + (await state()).draft.promptUpdate, "cancel");
    await gate();
    const beforeMove = await readCosts(), moveCalls = calls.length;
    await tap("hw:move:" + big.id);
    await settled(moveCalls + 1, "open homework move dates");
    const moveDate = calls[moveCalls].body.reply_markup.inline_keyboard.flat()
      .find(button => button.callback_data === "personal:hw:move:" + big.id + ":" + date);
    assert.ok(moveDate.icon_custom_emoji_id);
    matrix.move = costs(beforeMove, await readCosts());
    await gate();
    await simulateFreshAdmission();
    const normalStart = await readCosts(), ordinaryCalls = calls.length;
    await tap("hw:show:" + big.id);
    await settled(ordinaryCalls + 1, "ordinary detail tap");
    matrix.ordinaryTap = costs(normalStart, await readCosts());
    await gate();
    const beforeView = await readCosts(), beforeCalls = calls.length;
    await tap("hw:showmedia:" + big.id);
    await settled(beforeCalls + 3, "view 15 photos and 5 files");
    assert.deepEqual(calls.slice(beforeCalls).map(call => [call.method, call.body.media?.length]),
      [["sendMediaGroup", 10], ["sendMediaGroup", 5], ["sendMediaGroup", 5]]);
    const sentCaptions = captions(calls.slice(beforeCalls).map(call => [call.method, call.body]));
    assert.match(sentCaptions[0], / · [а-я]{2}, \d{2}\.\d{2}$/u);
    assert.deepEqual(sentCaptions.slice(1), Array(19).fill(undefined));
    const afterView = await readCosts();
    console.log("view", afterView.map((v,i) => [v.reads-beforeView[i].reads,v.writes-beforeView[i].writes]));
    matrix.view = costs(beforeView, afterView);
    statementCosts.view = breakdown(beforeView, await readCosts());
    assert.ok(matrix.view.main <= 3 && matrix.view.personal <= 33, JSON.stringify(matrix.view));
    await gate();
    transientSend = true;
    const retryStart = calls.length;
    await tap("hw:showmedia:" + big.id);
    await settled(retryStart + 4, "retry only rejected group");
    assert.deepEqual(calls.slice(retryStart).map(call => call.body.media?.length), [10, 5, 5, 5]);
    assert.equal(calls.slice(retryStart).filter(call => call.body.media?.length === 10).length, 1);
    await gate();
    ambiguousSend = true;
    const ambiguousStart = calls.length;
    await tap("hw:showmedia:" + big.id);
    await settled(ambiguousStart + 1, "ambiguous receipt");
    assert.equal(await db.prepare("SELECT status FROM jobs WHERE id=?").bind("100:hwmedia:" + big.id).first("status"), "uncertain");
    assert.equal(calls.length, ambiguousStart + 1);
    ambiguousSend = false;
    await gate();
    rejectMedia = true;
    const bad = calls.length;
    await tap("hw:showmedia:" + big.id);
    await settled(bad + 2, "unavailable attachment reply");
    assert.equal(calls.at(-1).body.text, "Вложения недоступны");
    rejectMedia = false;

    const beforeClear = calls.length;
    await gate();
    await tap("hw:removemedia:" + big.id);
    await settled(beforeClear + 1, "remove confirmation");
    assert.match(calls.at(-1).body.text, /Удалить все вложения/u);
    await gate();
    await tap("hw:clearmedia:" + big.id);
    await settled(beforeClear + 2, "remove attachments");
    assert.equal((await state()).items[0].media, undefined);

    await simulateFreshAdmission();
    const noDraft = await readCosts(), noDraftReplies = calls.length;
    await inputAlbum("p", 15, "noDraft");
    assert.equal(calls.length, noDraftReplies);
    matrix.noDraft = costs(noDraft, await readCosts());
    statementCosts.noDraft = breakdown(noDraft, await readCosts());
    assert.equal(matrix.noDraft.personal, 0);
    assert.ok(matrix.noDraft.main <= 3);
    const outsider = await readCosts();
    await message(incoming("p", 0, "outsider"), 200);
    assert.deepEqual(costs(outsider, await readCosts()), { main: 3, personal: 0 }); // normal album admission, no draft
    assert.equal(calls.length, noDraftReplies);

    await draft();
    const admission = await readCosts(), admissionsStart = id, rowCount = calls.length;
    await burst(async () => {
      await message(incoming("p", 0, "oneAlbum"));
      const firstItem = await readCosts();
      for (let i=1;i<15;i++) await message(incoming("p", i, "oneAlbum", i===14 ? "Tail caption" : ""));
      const continuation = breakdown(firstItem, await readCosts());
      assert.deepEqual(continuation, { main: {}, personal: { settings: 14 } });
      await message(incoming("p", 2, "oneAlbum"));
      await message(incoming("p", 18, "oneAlbum"));
    });
    await settled(rowCount + 1, "one album and duplicate");
    const album = (await state()).draft;
    assert.equal(album.media.length, 15);
    assert.equal(album.mediaTrimmed, 1);
    assert.equal(album.caption, "Tail caption");
    assert.equal(await db.prepare("SELECT count(*) n FROM inbox WHERE update_id>?").bind(admissionsStart).first("n"), 1);
    assert.equal(calls.length, rowCount + 1);
    matrix.albumOnly = costs(admission, await readCosts());
    assert.ok(matrix["15-photos"].personal - matrix.text.personal <= 60, JSON.stringify(matrix));
    const tick = async () => {
      const result = await personal.fetch("http://local/tick", { method: "POST",
        headers: { authorization: "Bearer test-personal" }, body: "{}" });
      assert.equal(result.status, 200);
      const { inbox, fanout, due, delivery } = await result.json();
      assert.deepEqual([inbox, fanout, due, delivery], [0, 0, 0, 0]);
    };
    await tick();
    const idle = await readCosts();
    for (let i = 0; i < 10; i++) await tick();
    matrix.idle = costs(idle, await readCosts());
    assert.deepEqual(matrix.idle, { main: 0, personal: 0 });
    await simulateFreshAdmission();
    await db.prepare("INSERT INTO jobs(id,user_id,epoch,kind,date,priority,due,payload) "
      + "SELECT user_id||':alert:notice-20261202-v18',user_id,epoch,'alert','notice-20261202-v18',0,0,? FROM users WHERE user_id=200")
      .bind(JSON.stringify({ manual: true, text: "V1.8 fixture announcement" })).run();
    const campaignStart = calls.length;
    await message({ text: "/status" }, 200);
    assert.equal(await db.prepare("SELECT status FROM jobs WHERE date='notice-20261202-v18'").first("status"), "pending");
    await gate();
    await message({ text: "/status" });
    const drain = await personal.fetch("http://local/delivery/200?background=1", { method: "POST",
      headers: { authorization: "Bearer test-personal" }, body: "{}" });
    assert.equal(drain.status, 200);
    await settled(campaignStart + 1, "owner status");
    assert.equal(await db.prepare("SELECT status FROM jobs WHERE date='notice-20261202-v18'").first("status"), "cancelled");
    assert.ok(!calls.some(call => call.body.text === "V1.8 fixture announcement"));
    console.log("Homework media D1 (physical writes):", JSON.stringify(matrix));
    console.log("Homework media D1 by statement target:", JSON.stringify(statementCosts));
  } finally { await mf.dispose(); }
});

test("measure Main before photo support using the same no-draft input", { skip: !process.env.HOMEWORK_STAGE_A_REF }, async () => {
  const ref = process.env.HOMEWORK_STAGE_A_REF;
  assert.match(ref, /^[a-f0-9]{7,40}$/u);
  const options = await bundled("cloudflare/worker.js", "main", ref);
  const mf = new Miniflare(convertV4MiniflareOptions({ ...options, bindings: {
    ADMIN_USER_ID: String(owner), PERSONAL_ENABLED: "true",
    PERSONAL_SHARED_SECRET: "test-personal", TELEGRAM_WEBHOOK_SECRET: "test-hook",
  }, serviceBindings: { PERSONAL: async () => assert.fail("Stage A relayed an attachment") } }));
  try {
    await migrate(await mf.getD1Database("DB", "main"), "migrations");
    const main = await mf.getWorker("main");
    let ignored = 0, limited = 0;
    for (let update_id=1;update_id<=15;update_id++) {
      const response = await main.fetch("http://local/telegram/webhook", { method:"POST",
        headers:{"x-telegram-bot-api-secret-token":"test-hook"}, body:JSON.stringify({update_id,message:{
          from:{id:owner},chat:{id:owner,type:"private"}, ...incoming("p",update_id,"baselineAlbum"),
        }}) });
      const result = await response.json();
      ignored += Number(Boolean(result.ignored)); limited += Number(Boolean(result.limited));
    }
    const meta = await (await main.fetch("http://local/test-meta")).json();
    assert.equal(ignored+limited,15);
    console.log("Main before media, 15 photos without draft:", JSON.stringify({ ignored, limited, ...meta }));
  } finally { await mf.dispose(); }
});
