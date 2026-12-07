import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "esbuild";
import { readFile, readdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { setTimeout as wait } from "node:timers/promises";

const workerSource = entry => `
import worker from "./${entry}";
const stats = { calls: 0, read: 0, written: 0, invocations: {}, active: 0 };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function hop(env) {
  stats.calls++;
  if (env.BENCH_D1_MS) await wait(Number(env.BENCH_D1_MS));
}
function measure(result) {
  stats.read += result.meta.rows_read ?? 0;
  stats.written += result.meta.rows_written ?? 0;
  return result;
}
class Statement {
  constructor(inner, env) { this.inner = inner; this.env = env; }
  bind(...args) { return new Statement(this.inner.bind(...args), this.env); }
  async all() { await hop(this.env); return measure(await this.inner.all()); }
  async run() { await hop(this.env); return measure(await this.inner.run()); }
  async first(column) {
    const { results: [row] } = await this.all();
    return row == null ? null : column ? row[column] : row;
  }
}
export default { async fetch(request, env, ctx) {
  const url = new URL(request.url);
  if (url.pathname === "/__bench") {
    const response = Response.json(stats);
    if (url.searchParams.has("reset")) {
      stats.calls = stats.read = stats.written = 0;
      stats.invocations = {};
    }
    return response;
  }
  const route = url.pathname.replace(/\\/\\d+$/u, "/:id");
  stats.invocations[route] = (stats.invocations[route] ?? 0) + 1;
  stats.active++;
  try {
    const limiter = { limit: async () => ({ success: true }) };
    return await worker.fetch(request, { ...env, INTERACTIVE_BURST: limiter, INTERACTIVE_USER: limiter,
      INTERACTIVE_TOTAL: limiter, DB: {
      prepare: sql => new Statement(env.DB.prepare(sql), env),
      async batch(list) {
        await hop(env);
        return (await env.DB.batch(list.map(statement => statement.inner))).map(measure);
      },
    } }, { waitUntil(task) {
      stats.active++;
      ctx.waitUntil(Promise.resolve(task).finally(() => { stats.active--; }));
    } });
  } finally { stats.active--; }
} };
`;

async function migrate(db, directory) {
  for (const file of (await readdir(directory)).filter(file => file.endsWith(".sql")).sort()) {
    const sql = await readFile(join(directory, file), "utf8");
    // Cloudflare CLI understands trigger blocks. Split only between statements here.
    const fragments = sql.replace(/--[^\n]*/gu, "").replace(/;\s*END;/giu, "__TRIGGER_END__;")
      .split(";").map(fragment => fragment.replaceAll("__TRIGGER_END__", "; END;")).filter(fragment => fragment.trim());
    for (const fragment of fragments) await db.prepare(fragment).run();
  }
}

export async function makeTapBench({ root = fileURLToPath(new URL("..", import.meta.url)), d1Ms = 60, telegramMs = 80 } = {}) {
  const resolveDir = resolve(root);
  const bundle = async entry => (await build({ stdin: { contents: workerSource(entry), resolveDir }, bundle: true,
    write: false, format: "esm", platform: "neutral", external: ["node:crypto"] })).outputFiles[0].text;
  const [mainScript, personalScript] = await Promise.all([bundle("cloudflare/worker.js"), bundle("personal/worker.js")]);
  const { sampleSchedule } = await import(pathToFileURL(join(resolveDir, "tests/helpers/personal-fixture.js")));
  const { addDays, dateInTimezone } = await import(pathToFileURL(join(resolveDir, "src/dates.js")));
  const { dateTitle } = await import(pathToFileURL(join(resolveDir, "src/schedule/format.js")));
  const { PersonalStore } = await import(pathToFileURL(join(resolveDir, "src/personal/store.js")));
  const { privacyVersion } = await import(pathToFileURL(join(resolveDir, "src/personal/privacy.js")));
  const telegram = [];
  let origin = performance.now(), holdBackground, nextEditError;
  const today = dateInTimezone(new Date(), "Europe/Minsk"), tomorrow = addDays(today, 1);
  const elapsed = () => Math.round(performance.now() - origin);
  const outboundService = async request => {
    const url = new URL(request.url);
    if (url.hostname !== "api.telegram.org") return new Response(null, { status: 501 });
    const method = url.pathname.split("/").at(-1);
    const body = await request.json();
    const background = Boolean(holdBackground) && body.message_id !== 77;
    const date = [today, tomorrow].find(value => body.text?.includes(dateTitle(value)));
    const call = { method, at: elapsed(), messageId: body.message_id ?? null, background, date };
    telegram.push(call);
    if (background && (method === "editMessageText" || method === "sendMessage")) {
      holdBackground();
      holdBackground = null;
      await wait(850);
    }
    await wait(telegramMs);
    call.doneAt = elapsed();
    call.completedAt = Date.now();
    if (method === "editMessageText" && body.message_id === 77 && nextEditError) {
      const fault = nextEditError;
      nextEditError = null;
      if (fault === "network") return new Response("broken upstream", { status: 502 });
      return Response.json({ ok: false, error_code: 429, parameters: { retry_after: 15 } }, { status: 429 });
    }
    return Response.json({ ok: true, result: method === "sendMessage" ? { message_id: 700 } : true });
  };
  const shared = { PERSONAL_SHARED_SECRET: "bench-personal", ADMIN_USER_ID: "999", BOT_TOKEN: "123456:benchmark",
    PERSONAL_PUBLIC: "true", PERSONAL_PRIVACY_V28: "true", PERSONAL_MINIAPP: "owner", LOG_LEVEL: "error", BENCH_D1_MS: d1Ms };
  const base = { modules: true, compatibilityDate: "2026-09-14", compatibilityFlags: ["nodejs_compat"], outboundService };
  const mf = new Miniflare(convertV4MiniflareOptions({ workers: [
    { ...base, name: "main", script: mainScript, d1Databases: { DB: "bench-main" }, serviceBindings: { PERSONAL: "personal" },
      bindings: { ...shared, PERSONAL_ENABLED: "true", TEACHERS_ENABLED: "true", TELEGRAM_WEBHOOK_SECRET: "bench-hook" } },
    { ...base, name: "personal", script: personalScript, d1Databases: { DB: "bench-personal" }, serviceBindings: { SELF: "personal", LEGACY: "main" },
      bindings: { ...shared, PERSONAL_DELIVERY_ENABLED: "true", PERSONAL_DAILY_WRITES: "45000",
        PERSONAL_BACKGROUND_WRITES: "30000", PERSONAL_SOURCE_WRITES: "35000" } },
  ] }));
  try {
    const db = await mf.getD1Database("DB", "personal");
    const mainDb = await mf.getD1Database("DB", "main");
    const main = await mf.getWorker("main"), personal = await mf.getWorker("personal");
    await Promise.all([migrate(mainDb, join(resolveDir, "migrations")), migrate(db, join(resolveDir, "personal/migrations"))]);
    await db.prepare("INSERT INTO users(user_id,group_id,sound,screen) VALUES(100,'8СА',0,'menu')").run();
    await db.prepare("INSERT INTO privacy_accounts(user_id,last_active_at) VALUES(100,?)").bind(Date.now()).run();
    for (const locale of ["", "ru", "en"]) {
      await db.prepare("INSERT INTO settings VALUES(?,?)").bind(`commands-v2:100:${locale}`, JSON.stringify(`${locale || "ru"}:0`)).run();
    }
    for (const [index, date] of [today, tomorrow, addDays(today, 2)].entries()) {
      const schedule = await sampleSchedule("8Са", date);
      const dataset = "fixture-" + index;
      await db.batch([
        db.prepare("INSERT INTO datasets(id,date,generation,manifest,expected_count,status) VALUES(?,?,1,'{}',1,'ready')").bind(dataset, date),
        db.prepare("INSERT INTO active_versions(date,dataset_id,generation) VALUES(?,?,1)").bind(date, dataset),
        db.prepare("INSERT INTO snapshots(dataset_id,group_id,hash,payload) VALUES(?,?,?,?)").bind(dataset, "8СА", schedule.hash, JSON.stringify(schedule)),
      ]);
    }
    const stats = async reset => Object.fromEntries(await Promise.all([["main", main], ["personal", personal]].map(async ([name, worker]) =>
      [name, await (await worker.fetch("http://bench/__bench" + (reset ? "?reset" : ""))).json()])));
    const drain = async () => {
      for (let attempt = 0; attempt < 400; attempt++) {
        const { main, personal } = await stats(false);
        if (!main.active && !personal.active) return { main, personal };
        await wait(30);
      }
      throw new Error("The local Worker invocations did not settle");
    };
    const webhook = update => main.fetch("http://bench/telegram/webhook", { method: "POST",
        headers: { "x-telegram-bot-api-secret-token": "bench-hook" },
        body: JSON.stringify(update) });
    const tap = async (id, action, delay = 0, userId = 100) => {
      if (delay) await wait(delay);
      const start = elapsed();
      const response = await webhook({ update_id: id, callback_query: { id: String(id), from: { id: userId }, data: "personal:" + action,
        message: { message_id: 77, chat: { id: userId, type: "private" }, from: { id: 123456 } } } });
      return { id, action, start, webhookMs: elapsed() - start, status: response.status, response: await response.json() };
    };
    const personalPost = path => personal.fetch("http://bench" + path, { method: "POST",
      headers: { authorization: "Bearer bench-personal" }, body: "{}" });
    return { db, mainDb, stats, drain, tap, webhook, personalPost, today, tomorrow, telegram,
      failNextEdit(reason) { nextEditError = reason; }, dispose: () => mf.dispose(),
      async measure(scenario) {
        await tap(1, scenario === "settings" ? "menu" : "settings");
        await drain();
        await db.prepare("UPDATE users SET last_api_at=0 WHERE user_id=100").run();
        await db.prepare("UPDATE rate_gate SET next_at=0").run();
        if (scenario === "first") await db.prepare("DELETE FROM settings WHERE key IN ('commands-v2:100:','commands-v2:100:ru','commands-v2:100:en')").run();
        await stats(true);
        telegram.length = 0;
        origin = performance.now();
        let background;
        if (scenario === "background") {
          const store = new PersonalStore(db);
          await store.enqueue(await store.user(100), "card", today, { priority: 1 });
          const started = new Promise(resolve => { holdBackground = resolve; });
          background = personalPost("/delivery/100?background=1");
          await Promise.race([started, background, wait(7000, undefined, { ref: false })]);
        }
        if (scenario === "locked") {
          await db.prepare("INSERT OR REPLACE INTO locks(user_id,token,expires_at) VALUES(100,'fixture',?)")
            .bind(Date.now() + 1050).run();
        }
        if (scenario === "start-tail") {
          await db.prepare("UPDATE privacy_accounts SET consent_version=? WHERE user_id=100").bind(privacyVersion).run();
          await webhook({ update_id: 8, message: { message_id: 6, chat: { id: 100, type: "private" },
            from: { id: 100 }, text: "/start" } });
          for (let attempt = 0; !telegram.length && attempt < 160; attempt++) await wait(20);
          if (telegram[0]?.method !== "sendMessage") throw new Error("The start menu was not sent");
        }
        const screens = ["menu", "settings", "week", "hw", "feedback", "privacy", "support", "updates:0"];
        const action = screens.includes(scenario) ? scenario : "tomorrow";
        const marks = await Promise.all(scenario === "rapid" ? [tap(10, "tomorrow"), tap(11, "today", 300)] : [tap(10, action)]);
        await background;
        const d1 = await drain();
        const edits = telegram.filter(call => call.method === "editMessageText" && call.messageId === 77);
        for (const mark of marks) {
          const edit = screens.includes(mark.action) ? edits[0]
            : edits.find(call => call.date === (mark.action === "today" ? today : tomorrow));
          mark.editMs = edit ? edit.at - mark.start : null;
        }
        const { results: inbox } = await db.prepare("SELECT update_id,status,received_at,completed_at FROM inbox WHERE update_id IN (10,11) ORDER BY update_id").all();
        const reply = await db.prepare("SELECT status,completed_at FROM jobs WHERE id='100:reply:screen'").first();
        return { scenario, marks, telegram, d1, inbox, reply };
      },
    };
  } catch (error) {
    await mf.dispose();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [scenario = "steady", root = ".", d1 = "60", telegram = "80"] = process.argv.slice(2);
  if (!["steady", "first", "rapid", "background", "locked", "start-tail", "menu", "settings", "week", "hw", "feedback", "privacy", "support", "updates:0"].includes(scenario)) throw new Error("Unknown tap scenario: " + scenario);
  const bench = await makeTapBench({ root, d1Ms: Number(d1), telegramMs: Number(telegram) });
  try { console.log(JSON.stringify(await bench.measure(scenario), null, 2)); }
  finally { await bench.dispose(); }
}
