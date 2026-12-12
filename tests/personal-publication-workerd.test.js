import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { build } from 'esbuild';
import { readFile, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { relative } from 'node:path';
import { PersonalStore } from '../src/personal/store.js';
import { beginDataset, stageSchedules, finishDataset, fanoutBatch } from '../src/personal/ingest.js';
import { sampleSchedule } from './helpers/personal-fixture.js';

test('workerd delivers a new publication without duplicate finish sends', async () => {
  const baseline = process.env.PERSONAL_MEASURE_REF;
  const schemaRef = process.env.PERSONAL_MEASURE_SCHEMA_REF || baseline;
  const recipients = Number(process.env.PERSONAL_MEASURE_USERS ?? 60);
  const realistic = process.env.PERSONAL_MEASURE_REALTIME_CRON === '1';
  const d1Delay = realistic ? Number(process.env.PERSONAL_MEASURE_D1_MS ?? 30) : 0;
  const groups = realistic ? 40 : 22;
  const cronPhaseMs = Number(process.env.PERSONAL_MEASURE_CRON_PHASE_MS ?? 9000);
  const manual = realistic && process.env.PERSONAL_MEASURE_MANUAL === '1';
  assert.ok([60,114,120,130].includes(recipients));
  if (baseline) assert.match(baseline, /^[a-f0-9]{7,40}$/u);
  if (schemaRef) assert.match(schemaRef, /^[a-f0-9]{7,40}$/u);
  const script = (await build({ stdin: { contents: `import worker from './personal/worker.js';
    import {PersonalStore} from './src/personal/store.js';
    const delay = Number(${d1Delay});
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    let offset = 0;
    const RealDate = Date;
    if (${realistic}) globalThis.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [RealDate.now() + offset])); }
      static now() { return RealDate.now() + offset; }
    };
    const wrappers = new WeakMap();
    let calls = 0;
    let retries = 0;
    const pause = () => sleep(Math.max(1, delay + (calls++ % 5 - 2) * 5));
    const wrap = db => {
        if (!wrappers.has(db)) wrappers.set(db, {
          prepare(sql) {
            return {bind(...args) {
              const bound = db.prepare(sql).bind(...args);
              return {
                bound,
                async all() { await pause(); return bound.all(); },
                async run() {
                  await pause();
                  const result = await bound.run();
                  if (sql.startsWith('UPDATE jobs SET due=? WHERE id=? AND revision=?')) retries += result.meta.changes;
                  return result;
                },
              };
            }};
          },
          async batch(statements) { await pause(); return db.batch(statements.map(s => s.bound)); },
        });
        return wrappers.get(db);
    };
    const measure = PersonalStore.prototype.measure;
    let writes = 0;
    let reads = 0;
    let statements = 0;
    PersonalStore.prototype.measure = function(result) {
      writes += result?.meta?.rows_written ?? 0;
      reads += result?.meta?.rows_read ?? 0;
      statements++;
      return measure.call(this,result);
    };
    export default {async fetch(request,env,ctx){
      if(new URL(request.url).pathname==='/test-cost') return Response.json(writes);
      if(new URL(request.url).pathname==='/test-d1-meta') return Response.json({ reads, writes, statements, ...(delay ? {retries} : {}) });
      if(new URL(request.url).pathname==='/test-clock') {
        offset = RealDate.parse('2026-11-30T13:59:51+03:00') - RealDate.now();
        return new Response('ok');
      }
      if (delay) env = {...env,DB:wrap(env.DB)};
      if(new URL(request.url).pathname==='/test-inbox') {
        const pending=[];
        const response=await worker.fetch(new Request('http://localhost/inbox',request),env,{waitUntil(p){pending.push(p)}});
        // waitUntil callbacks may register another foreground delivery while
        // the first promise is running. Keep the invocation alive for those too.
        while (pending.length) await Promise.all(pending.splice(0));
        return response;
      }
      if(new URL(request.url).pathname==='/test-finish') {
        const pending=[];
        const response=await worker.fetch(new Request('http://localhost/finish',request),env,{waitUntil(p){pending.push(p)}});
        await Promise.all(pending);return response;
      }
      if(new URL(request.url).pathname==='/test-cron') {
        const pending=[];await worker.scheduled({scheduledTime:${realistic} ? Date.now() : Date.parse('2026-11-16T09:00:00+03:00')},env,{waitUntil(p){pending.push(p)}});
        await Promise.all(pending);return new Response('ok');
      }
      return worker.fetch(request,env,ctx);
    }};`, resolveDir: process.cwd() }, bundle: true, write: false, format: 'esm', platform: 'neutral', external: ['node:crypto'],
    plugins: baseline ? [{ name: 'baseline-publication', setup(b) {
      b.onLoad({ filter: /[\\/](?:personal[\\/]worker|src[\\/]personal[\\/](?:ingest|store|delivery|inbox))\.js$/ }, args => {
        const path = relative(realpathSync(process.cwd()), realpathSync(args.path)).replaceAll('\\', '/');
        return { contents: execFileSync('git', ['-c', `safe.directory=${process.cwd()}`, 'show', `${baseline}:${path}`], { encoding: 'utf8' }), loader: 'js' };
      });
    } }] : [] })).outputFiles[0].text;
  const lanes = [], sends = [], sendTimes = [], edits = [], editTimes = [];
  const telegramCalls = {};
  let sendsBeforeFirstPin;
  let failFirstDelivery = !baseline && !realistic && !process.env.PERSONAL_MEASURE_TELEGRAM_MS;
  const telegramDelay = Number(process.env.PERSONAL_MEASURE_TELEGRAM_MS ?? (realistic ? 325 : 0));
  const mf = new Miniflare(convertV4MiniflareOptions({ name: 'personal', modules: true, script,
    compatibilityDate: '2026-09-14', compatibilityFlags: ['nodejs_compat'], d1Databases: { DB: 'publication-db' },
    bindings: { PERSONAL_SHARED_SECRET: 'local-test', ADMIN_USER_ID: '100', BOT_TOKEN: 'fake', PERSONAL_DELIVERY_ENABLED: 'true', },
    serviceBindings: { SELF: async (request, runtime) => {
      const path = new URL(request.url).pathname;
      lanes.push(path);
      if (failFirstDelivery && path.startsWith('/delivery/')) {
        failFirstDelivery = false;
        return new Response(null, { status: 503 });
      }
      return (await runtime.getWorker('personal')).fetch(request);
    } },
    outboundService: async request => {
      assert.equal(new URL(request.url).hostname, 'api.telegram.org');
      const method = new URL(request.url).pathname.split('/').at(-1);
      telegramCalls[method] = (telegramCalls[method] ?? 0) + 1;
      const body = await request.json();
      if (telegramDelay > 0) await new Promise(resolve => setTimeout(resolve, telegramDelay));
      if (new URL(request.url).pathname.endsWith('/sendMessage')) { sends.push(body.chat_id); sendTimes.push(Date.now()); }
      if (new URL(request.url).pathname.endsWith('/pinChatMessage')) sendsBeforeFirstPin ??= sends.length;
      if (new URL(request.url).pathname.endsWith('/editMessageText')) { edits.push(body.chat_id); editTimes.push(Date.now()); }
      return new Response(JSON.stringify({ ok: true, result: { message_id: sends.length } }), { headers: { 'content-type': 'application/json' } });
    } }));
  try {
    const db = await mf.getD1Database('DB');
    const git = (...args) => execFileSync('git', ['-c', 'safe.directory='+process.cwd(), ...args], { encoding: 'utf8' });
    const files = schemaRef ? git('ls-tree','--name-only',schemaRef+':personal/migrations').trim().split(/\r?\n/u) : await readdir('personal/migrations');
    for (const file of files.filter(f => f.endsWith('.sql')).sort()) {
      const path = 'personal/migrations/'+file;
      const source = schemaRef ? git('show',schemaRef+':'+path) : await readFile(path,'utf8');
      for (const sql of source.replace(/--[^\n]*/gu, '').replace(/;\s*END;/gi, '__TRIGGER_END__;').split(';').map(s => s.replaceAll('__TRIGGER_END__', '; END;')).filter(s => s.trim())) await db.prepare(sql).run();
    }
    const store = new PersonalStore(db);
    const date = realistic ? '2026-12-01' : new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const schedules = await Promise.all(Array.from({ length: groups }, (_, i) => sampleSchedule(i === 7 ? '8Са' : `${i + 1}ТМ`, date)));
    for (let i = 0; i < recipients; i++) await db.prepare('INSERT INTO users(user_id,group_id) VALUES(?,?)').bind(1000 + i, schedules[i % groups].canonicalGroup).run();
    if (manual) await db.prepare('INSERT INTO users(user_id) VALUES(8888)').run();
    const input = { id: 'a'.repeat(64), date, generation: 1, observations: [], ...(realistic ? { sourceId: 'fixture' } : {}),
      manifest: Object.fromEntries(schedules.map(s => [s.canonicalGroup, s.hash])) };
    await beginDataset(store, input);
    for (let i = 0; i < schedules.length; i += 3) await stageSchedules(store, input.id, schedules.slice(i, i + 3));
    const post = () => mf.dispatchFetch('http://localhost/test-finish', { method: 'POST', headers: { authorization: 'Bearer local-test' }, body: JSON.stringify({ id: input.id }) });
    if (realistic) assert.equal((await mf.dispatchFetch('http://localhost/test-clock')).status, 200);
    const started = Date.now();
    const pendingWork = () => db.prepare("SELECT (SELECT COUNT(*) FROM jobs WHERE status='pending')+(SELECT COUNT(*) FROM fanout WHERE status='pending') n").first('n');
    const scheduled = async () => assert.equal((await mf.dispatchFetch('http://localhost/test-cron')).status, 200);
    const activation = post();
    let cronPasses = 0;
    const manualTap = manual ? (async () => {
      await new Promise(resolve => setTimeout(resolve, 5000));
      assert.ok(sends.length > 0 && sends.length < recipients, 'Tap must occur during publication');
      const tapStarted = Date.now();
      const response = await mf.dispatchFetch('http://localhost/test-inbox', {method:'POST', headers:{authorization:'Bearer local-test'},
        body: JSON.stringify({update_id:1,userId:8888,action:'settings',messageId:77,acknowledged:true}) });
      assert.equal(response.status, 200);
      const editIndex = edits.indexOf(8888);
      assert.ok(editIndex >= 0, 'Manual settings edit must reach Telegram');
      return editTimes[editIndex] - tapStarted;
    })() : null;
    const firstTick = realistic ? (async () => {
      await new Promise(resolve => setTimeout(resolve, cronPhaseMs));
      if (!await pendingWork()) return;
      cronPasses++;
      await scheduled();
    })() : null;
    assert.equal((await activation).status, 200);
    const activationMs = Date.now() - started;
    const activationRecipients = new Set(sends).size;
    const pendingAfterActivation = await pendingWork();
    if (!baseline && !realistic && recipients === 60) assert.equal(activationRecipients, 60, 'Every card must arrive in the activation pump, without Cron');
    // Include follow-up pin operations in both cost measurements. On a slow
    // runner those can use normal Cron recovery after all cards have arrived.
    await firstTick;
    for (let i = 0; i < 8 && await pendingWork(); i++) {
      if (realistic) {
        const nextTick = started + cronPhaseMs + (i + 1) * 60000;
        await new Promise(resolve => setTimeout(resolve, Math.max(0, nextTick - Date.now())));
      }
      cronPasses++;
      await scheduled();
    }
    assert.equal(new Set(sends).size, recipients);
    assert.equal(sends.length, recipients);
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM jobs WHERE status='pending'").first()).n, 0);
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM fanout WHERE status='pending'").first()).n, 0);
    if (!baseline) {
      const batches = Math.ceil(recipients / 24);
      assert.deepEqual(lanes.slice(0, batches), Array(batches).fill('/fanout'), 'Fanout precedes the first delivery wave');
      if (!realistic) assert.equal(lanes.filter(p => p === '/fanout').length, batches);
      assert.ok(!lanes.includes('/tick/fanout'), 'activation must call the fanout lane directly');
    }
    const invocations = lanes.length;
    assert.equal((await post()).status, 200);
    assert.equal(sends.length, recipients);
    assert.equal(lanes.length, invocations);
    const physical = async () => (await mf.dispatchFetch('http://localhost/test-cost')).json();
    const d1 = async () => (await mf.dispatchFetch('http://localhost/test-d1-meta')).json();
    const difference = (after, before) => Object.fromEntries(Object.entries(after).map(([key, n]) => [key, n - before[key]]));
    const pilotTimes = sendTimes.filter((_, i) => schedules[(Number(sends[i]) - 1000) % groups].canonicalGroup === '8СА');
    assert.ok(pilotTimes.length);
    const groupTimes = Object.groupBy(sendTimes.map((ms, i) => ({ ms: ms - started, group: schedules[(Number(sends[i]) - 1000) % groups].canonicalGroup })), card => card.group);
    const orderedGroups = Object.keys(groupTimes).sort();
    const averageFirst = keys => Math.round(keys.reduce((total, group) => total + groupTimes[group][0].ms, 0) / keys.length);
    const largestGapMs = Math.max(...sendTimes.slice(1).map((ms, i) => ms - sendTimes[i]));
    console.log(JSON.stringify({ scenario: 'new-publication', recipients, groups, rowsWritten: await physical(), baseline: Boolean(baseline), telegramDelay, d1Delay, activationMs, activationRecipients, pendingAfterActivation, elapsedMs: Date.now() - started,
      cronRecipients: recipients - activationRecipients, cronPasses, pilotFirstMs: pilotTimes[0] - started,
      pilotLastMs: pilotTimes.at(-1) - started, httpInvocations: invocations, sends: sends.length,
      firstCardMs: sendTimes[0] - started, p95CardMs: sendTimes[Math.ceil(recipients * 0.95) - 1] - started,
      p50CardMs: sendTimes[Math.ceil(recipients * 0.5) - 1] - started,
      lastCardMs: sendTimes.at(-1) - started, sendsBeforeFirstPin, telegramCalls, largestGapMs, manualTapMs: await manualTap,
      firstAlphabetQuartileMs: averageFirst(orderedGroups.slice(0, groups / 4)), lastAlphabetQuartileMs: averageFirst(orderedGroups.slice(-Math.floor(groups / 4))),
      d1: await d1(), budget: await db.prepare('SELECT requests,rows_read,rows_written FROM budgets').first() }));
    if (realistic) {
      await scheduled();
      const before = await d1();
      for (let i=0;i<5;i++) await scheduled();
      assert.equal(await pendingWork(), 0);
      console.log(JSON.stringify({scenario: 'five-idle-ticks', d1: difference(await d1(), before)}));
    }
    if (process.env.PERSONAL_MEASURE_STAGE) {
      const staged = await Promise.all(Array.from({ length: 42 }, (_, i) => sampleSchedule(`${i + 1}ТМ`, date)));
      const manifest = Object.fromEntries(staged.map(s => [s.canonicalGroup, s.hash]));
      const id = 'd'.repeat(64);
      const route = (path, body) => mf.dispatchFetch('http://localhost/'+path,{ method:'POST',
        headers:{authorization:'Bearer local-test'}, body:JSON.stringify(body) });
      const begin = await route('begin', { id, date, generation: 3, manifest, observations: [] });
      assert.equal(begin.status, 200);
      const { maxStageSchedules } = await begin.json();
      const beforeStage = await d1();
      for (let i=0; i<staged.length; i+=maxStageSchedules) {
        const response = await route('stage', { id, schedules: staged.slice(i, i+maxStageSchedules) });
        assert.equal(response.status, 200);
      }
      assert.equal(await db.prepare("SELECT count(*) n FROM snapshots WHERE dataset_id=?").bind(id).first('n'), 42);
      console.log(JSON.stringify({ scenario:'42-group-staging', stageCalls: Math.ceil(staged.length/maxStageSchedules),
        ...difference(await d1(), beforeStage) }));
    }
    if (process.env.PERSONAL_MEASURE_DUE) {
      // Force one visible edit per user without depending on the host's lesson times.
      await db.prepare("UPDATE cards SET parts=json_set(parts,'$[0].hash','outdated')").run();
      await db.prepare("UPDATE users SET next_due=0,last_api_at=0").run();
      const budget = () => db.prepare('SELECT requests,rows_read,rows_written FROM budgets').first();
      const before = await budget(), beforeD1 = await d1(), writesBefore = await physical(), offset = lanes.length, dueStarted = Date.now();
      await mf.dispatchFetch('http://localhost/test-cron');
      const firstPass = new Set(edits).size;
      for (let i = 0; i < 6 && new Set(edits).size < recipients; i++) await mf.dispatchFetch('http://localhost/test-cron');
      assert.equal(new Set(edits).size, recipients);
      assert.equal(edits.length, recipients);
      assert.equal(sends.length, recipients);
      assert.equal((await db.prepare("SELECT count(*) n FROM jobs WHERE status='pending'").first()).n, 0);
      assert.equal((await db.prepare("SELECT count(*) n FROM users WHERE next_due=0").first()).n, 0);
      const after = await budget();
      console.log(JSON.stringify({ scenario: 'due-card-edits', recipients, rowsWritten: await physical()-writesBefore, baseline: Boolean(baseline), firstPass, elapsedMs: Date.now() - dueStarted,
        firstMs: editTimes[0]-dueStarted, p95Ms: editTimes[Math.ceil(recipients*0.95)-1]-dueStarted, lastMs: editTimes.at(-1)-dueStarted,
        httpInvocations: lanes.length - offset, d1: difference(await d1(), beforeD1), budget: difference(after, before) }));
      const route = (path, body={}) => mf.dispatchFetch('http://localhost/'+path,{ method:'POST',
        headers:{authorization:'Bearer local-test'}, body:JSON.stringify(body) });
      const idle = async () => {
        const tick = await (await route('tick')).json();
        assert.deepEqual([tick.inbox,tick.fanout,tick.due,tick.delivery,tick.recover],[0,0,0,0,false]);
      };
      await idle();
      const idleBefore = await physical();
      for (let i=0;i<10;i++) await idle();
      console.log(JSON.stringify({scenario:'ten-idle-ticks', rowsWritten:await physical()-idleBefore}));
      for (const size of [16, 17, 100]) {
        const future = Date.now() + 3600000;
        const jobs = Array.from({ length: size }, (_, i) => db.prepare(
          "INSERT INTO jobs(id,user_id,epoch,kind,priority,due) VALUES(?,8888,1,'card',2,?)"
        ).bind('idle-probe-' + i, future));
        await db.batch(jobs);
        await idle();
        const startWrites = await physical(), startBudget = await budget();
        for (let i = 0; i < 5; i++) await idle();
        console.log(JSON.stringify({ scenario: 'five-idle-ticks', size, rowsWritten: await physical() - startWrites,
          budgetReads: (await budget()).rows_read - startBudget.rows_read }));
        await db.prepare("DELETE FROM jobs WHERE id GLOB 'idle-probe-*'").run();
      }
      const tap = i => route('test-inbox',{update_id:i,userId:8888,action:'settings',messageId:77,acknowledged:true});
      assert.equal((await tap(1)).status,200);
      const tapBefore = await d1(), tapTimes = [];
      for (let i=2;i<=7;i++) {
        const start = performance.now();
        assert.equal((await tap(i)).status,200);
        tapTimes.push(performance.now() - start);
      }
      assert.equal(await db.prepare("SELECT COUNT(*) n FROM inbox WHERE user_id=8888 AND status='done'").first('n'),7);
      const sorted = [...tapTimes].sort((a, b) => a - b);
      console.log(JSON.stringify({scenario:'six-repeat-taps', d1: difference(await d1(), tapBefore),
        p50Ms: sorted[2], p95Ms: sorted.at(-1), elapsedMs: tapTimes.reduce((sum, ms) => sum + ms, 0)}));

      const menuSamples = [];
      for (let id=20; id<26; id++) {
        await route('test-inbox',{update_id:id*2,userId:8888,action:'settings',messageId:77,acknowledged:true});
        await db.prepare("UPDATE users SET last_api_at=0 WHERE user_id=8888").run();
        await db.prepare("UPDATE rate_gate SET next_at=0 WHERE key='telegram'").run();
        const beforeMenu = await d1(), startMenu = performance.now(), editsBefore = edits.length;
        const menu = await route('test-inbox',{update_id:id*2+1,userId:8888,action:'menu',messageId:77,acknowledged:true});
        assert.equal(menu.status,200);
        assert.equal(edits.length,editsBefore+1);
        menuSamples.push({ ...difference(await d1(),beforeMenu), ms: performance.now()-startMenu });
      }
      console.log(JSON.stringify({scenario:'six-menu-edits',
        rowsWritten:menuSamples.reduce((sum,x)=>sum+x.writes,0),
        medianMs:menuSamples.map(x=>x.ms).sort((a,b)=>a-b)[2]}));

      const far = Date.now() + 3600000;
      await db.batch(Array.from({ length: 350 }, (_, i) => db.prepare(
        "INSERT INTO jobs(id,user_id,epoch,kind,priority,due) VALUES(?,8888,1,'card',?,?)"
      ).bind('router-probe-' + i, i === 349 ? 99 : 2, far)));
      const routerBefore = await d1();
      const router = await route('tick/delivery');
      assert.equal(router.status, 200);
      assert.equal((await router.json()).pending, false);
      console.log(JSON.stringify({ scenario: 'delivery-router-with-future-work', d1: difference(await d1(), routerBefore) }));
      await db.prepare("DELETE FROM jobs WHERE id GLOB 'router-probe-*'").run();

      await db.prepare("UPDATE users SET blocked=1 WHERE user_id=8888").run();
      await db.prepare("INSERT INTO jobs(id,user_id,epoch,kind,priority,due) VALUES('blocked-probe',8888,1,'card',3,0)").run();
      const blockedBefore = await d1(), blockedOffset = lanes.length;
      await mf.dispatchFetch('http://localhost/test-cron');
      assert.equal(await db.prepare("SELECT status FROM jobs WHERE id='blocked-probe'").first('status'), 'pending');
      console.log(JSON.stringify({ scenario: 'blocked-only-cron', d1: difference(await d1(), blockedBefore),
        httpInvocations: lanes.length - blockedOffset }));
      await db.prepare("DELETE FROM jobs WHERE id='blocked-probe'").run();

      for (let i=0; i<8; i++) {
        await db.prepare("INSERT INTO users(user_id) VALUES(?)").bind(9000+i).run();
        await db.prepare("INSERT INTO jobs(id,user_id,epoch,kind,priority,due,payload) VALUES(?,?,1,'reply',0,0,?)")
          .bind("cooldown-"+i,9000+i,JSON.stringify({text:"queued", manual:true})).run();
      }
      await db.prepare("UPDATE rate_gate SET next_at=? WHERE key='telegram'").bind(Date.now()+30000).run();
      const cooldownBefore = await d1(), cooldownLanes = lanes.length, cooldownSends = sends.length;
      assert.equal((await route('tick/delivery')).status,200);
      assert.equal(sends.length,cooldownSends);
      console.log(JSON.stringify({ scenario:'eight-recipients-during-telegram-cooldown',
        d1:difference(await d1(),cooldownBefore), userLanes:lanes.length-cooldownLanes }));
      await db.prepare("DELETE FROM jobs WHERE id GLOB 'cooldown-*'").run();
    }
    // Concurrent fanout pumps are serialized in D1, including revision allocation.
    await db.prepare("UPDATE fanout SET status='pending',cursor=0").run();
    const before = new PersonalStore(db), after = new PersonalStore(db);
    await Promise.all([fanoutBatch(before), fanoutBatch(after)]);
    for (let i=2;i<Math.ceil(recipients/24);i++) await fanoutBatch(after);
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM jobs WHERE kind='card'").first()).n, recipients);
    assert.equal((await db.prepare("SELECT COUNT(DISTINCT revision) n FROM jobs WHERE kind='card'").first()).n, recipients);
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM fanout WHERE status='pending'").first()).n, 0);
    console.log(JSON.stringify({ scenario: 'concurrent-publication-enqueue', rowsWritten: before.written + after.written, rowsRead: before.read + after.read }));
    // Worst cursor overhead: a new recipient in each of 24 different groups.
    // This must stay within the existing admission reservation, even without
    // the savings that several subscribers in one group normally provide.
    await db.prepare('UPDATE users SET paused=1').run();
    const nextDate = realistic ? '2026-12-02' : new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    const sparse = await Promise.all(Array.from({ length: 24 }, (_, i) => sampleSchedule(`${i + 1}ТМ`, nextDate)));
    for (let i = 0; i < sparse.length; i++) await db.prepare('INSERT INTO users(user_id,group_id) VALUES(?,?)').bind(4000 + i, sparse[i].canonicalGroup).run();
    const sparseInput = { id: 'b'.repeat(64), date: nextDate, generation: 2, observations: [], manifest: Object.fromEntries(sparse.map(s => [s.canonicalGroup, s.hash])) };
    await beginDataset(store, sparseInput);
    for (let i = 0; i < sparse.length; i += 3) await stageSchedules(store, sparseInput.id, sparse.slice(i, i + 3));
    await finishDataset(store, sparseInput.id);
    const measured = new PersonalStore(db);
    await fanoutBatch(measured);
    assert.equal((await db.prepare('SELECT COUNT(*) n FROM jobs WHERE date=?').bind(nextDate).first()).n, 24);
    assert.ok(measured.written + 3 <= 200, `Publication batch exceeded admission reserve: ${measured.written}`);
    console.log(JSON.stringify({ scenario: '24-groups-reservation-boundary', rowsWritten: measured.written, reservation: 200 }));
    if (process.env.PERSONAL_MEASURE_MISSING !== undefined) {
      const missing = process.env.PERSONAL_MEASURE_MISSING === '1';
      const next = new Date(nextDate + 'T12:00:00Z');
      next.setUTCDate(next.getUTCDate() + 1);
      if (next.getUTCDay() === 0) next.setUTCDate(next.getUTCDate() + 1);
      const date = next.toISOString().slice(0, 10);
      const schedule = await sampleSchedule('50ТМ', date);
      await db.prepare('UPDATE users SET paused=1').run();
      for (let i = 0; i < 6; i++) await db.prepare('INSERT INTO users(user_id,group_id,paused) VALUES(?,?,?)')
        .bind(5000+i, sparse[i % 2].canonicalGroup, missing ? 0 : 1).run();
      const id = 'c'.repeat(64);
      await beginDataset(store, {id,date,generation:3,sourceId:'fixture',observations:[],manifest:{[schedule.canonicalGroup]:schedule.hash}});
      await stageSchedules(store, id, [schedule]);
      const before = await d1(), beforeSends = sends.length, beforePins = telegramCalls.pinChatMessage;
      const response = await mf.dispatchFetch('http://localhost/test-finish', {method:'POST', headers:{authorization:'Bearer local-test'},
        body:JSON.stringify({id})});
      assert.equal(response.status, 200);
      assert.equal(sends.length - beforeSends, missing ? 6 : 0);
      assert.equal(telegramCalls.pinChatMessage, beforePins);
      assert.equal(await pendingWork(), 0);
      console.log(JSON.stringify({scenario:'six-missing-group-notices', missing, d1:difference(await d1(), before)}));
    }
  } finally { await mf.dispose(); }
});
