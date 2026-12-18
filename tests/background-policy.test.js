import test from 'node:test';
import assert from 'node:assert/strict';
import { backgroundPolicy } from '../src/background-policy.js';
import worker from '../personal/worker.js';
import { personalFixture } from './helpers/personal-fixture.js';
import { deliveryHealth, diagnosticText } from '../src/personal/delivery.js';
import { build } from 'esbuild';

const at = t => new Date(`2026-11-13T${t}:00+03:00`);
test('Minsk quiet hours start at 20:00 and end at 06:30', () => {
  for (const time of ['19:59', '06:30', '06:31', '16:00', '16:30']) {
    const policy = backgroundPolicy(at(time));
    assert.equal(policy.night, false, time);
    assert.equal(policy.intervalMinutes, 1, time);
    assert.equal(policy.run, true, time);
  }
  for (const time of ['20:00', '00:00', '03:00', '06:15']) {
    const policy = backgroundPolicy(at(time));
    assert.equal(policy.night, true, time);
    assert.equal(policy.intervalMinutes, 15, time);
    assert.equal(policy.run, true, time);
  }
  for (const time of ['20:01', '23:59', '00:01', '03:01', '06:29']) {
    assert.equal(backgroundPolicy(at(time)).run, false, time);
  }
  assert.equal(backgroundPolicy(at('06:34')).staleAfterMs, 1200000);
  assert.equal(backgroundPolicy(at('06:35')).staleAfterMs, 300000);
  const minutes = Array.from({ length: 630 }, (_, index) => new Date(at('20:00').getTime() + index * 60000));
  assert.equal(minutes.filter(date => backgroundPolicy(date).run).length, 42);
});

test('a quiet minute dispatches only the lightweight student source probe', async () => {
  const code=(await build({entryPoints:['cloudflare/worker.js'],bundle:true,write:false,format:'esm',platform:'node',external:['node:crypto']})).outputFiles[0].text;
  const main=(await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
  const env={DB:{prepare(){assert.fail('no database access');}},SELF:{fetch(){assert.fail('no HTTP lane');}}};
  const privacy=[], tasks=[], probes=[];
  const ctx={waitUntil(p){tasks.push(p);}};
  const controller={cron:'* * * * *',scheduledTime:at('20:01').getTime()};
  await worker.scheduled(controller,{...env, DB:{prepare(sql){probes.push(sql);return {bind(){return this;},all(){return {results:[]};}};}},SELF:{fetch(url){privacy.push(new URL(url).pathname);return Response.json({});}}},ctx);
  await Promise.all(tasks);
  assert.deepEqual(privacy,['/tick/privacy']);
  assert.deepEqual(probes,['SELECT value FROM settings WHERE key=?']);
  const original = globalThis.fetch, calls = [], pending = [];
  try {
    globalThis.fetch = async url => {
      calls.push(String(url));
      return new Response('{}');
    };
    await main.scheduled(controller,{...env, WORKER_PUBLIC_ORIGIN:'https://worker.audit-fixture.net', MAINTENANCE_SIGNING_SECRET:'x'.repeat(32)},
      {waitUntil(p){pending.push(p);}});
    await Promise.all(pending);
    assert.deepEqual(calls,['https://worker.audit-fixture.net/internal/maintenance/source-probe']);
  } finally { globalThis.fetch = original; }
});

test('due users are visible even with an empty jobs queue; saving health is degraded', async t => {
  const f=await personalFixture();t.after(()=>f.close());
  const now=new Date();
  await f.store.run('INSERT INTO users(user_id,next_due) VALUES(100,?)',now.getTime()-25*60000);
  const health=await deliveryHealth(f.store,now);
  assert.equal(health.dueUsers,1);assert.equal(health.dueLagSeconds,1500);
  assert.equal(health.pendingJobs,0);assert.equal(health.late,true);
  assert.match(await diagnosticText(f.store,now),/Ждут обновления карточки: 1 · дольше всех 25 мин/u);
  await f.store.run('INSERT INTO budgets(day,rows_written) VALUES(?,43000)',now.toISOString().slice(0,10));
  const response=await worker.fetch(new Request('https://personal.internal/health',{method:'POST',headers:{authorization:'Bearer test'}}),
    {DB:f.db,PERSONAL_SHARED_SECRET:'test',PERSONAL_DAILY_WRITES:'50000',PERSONAL_BACKGROUND_WRITES:'42000',PERSONAL_SOURCE_WRITES:'48000'},{});
  const body=await response.json();
  assert.equal(body.backgroundPaused,true);assert.equal(body.degraded,true);
  assert.equal(body.deliveryStopped,false);assert.equal(body.dueUsers,1);
});

test('main readiness exposes saving instead of reporting a fully healthy personal service', async () => {
  const code=(await build({entryPoints:['cloudflare/worker.js'],bundle:true,write:false,format:'esm',platform:'node',external:['node:crypto']})).outputFiles[0].text;
  const main=(await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
  const env={HEALTH_READ_SECRET:'test',PERSONAL_ENABLED:'true',PERSONAL_SHARED_SECRET:'local',
    DB:{prepare(){return{async first(){return{json:JSON.stringify({health:{}})}}}}},
    PERSONAL:{async fetch(){return Response.json({ok:true,backgroundPaused:true,degraded:true,dueUsers:4,dueLagSeconds:400,jobLagSeconds:0});}}};
  const r=await main.fetch(new Request('https://example.test/internal/health',{headers:{authorization:'Bearer test'}}),env,{});
  assert.equal(r.status,503);const body=await r.json();assert.equal(body.ok,false);
  assert.equal(body.degraded,true);assert.equal(body.personal.dueUsers,4);
});

test('status warns only about failures and unconfirmed sends from the last 24 hours', async t => {
  const f=await personalFixture();t.after(()=>f.close());
  const now=new Date(), old=now.getTime()-3*86400000;
  await f.store.run("INSERT INTO jobs(id,user_id,epoch,kind,date,priority,due,status) VALUES('1:unpin:5',1,0,'unpin','5',1,?,'failed')",old);
  await f.store.run("INSERT INTO operations(id,user_id,method,status,started_at) VALUES('1:reply:old',1,'sendMessage','uncertain',?)",old);
  const quiet=await diagnosticText(f.store,now);
  assert.doesNotMatch(quiet,/Внимание|Неясные|Ошибки задач/u);
  assert.match(quiet,/В очереди сейчас: 0\nЖдут обновления карточки: никто/u);
  assert.doesNotMatch(quiet,/За последние 24 часа/u);
  await f.store.run("INSERT INTO jobs(id,user_id,epoch,kind,date,priority,due,status) VALUES('1:pin:',1,0,'pin','',1,?,'failed')",now.getTime()-60000);
  await f.store.run("INSERT INTO operations(id,user_id,method,status,started_at) VALUES('1:reply:new',1,'sendMessage','uncertain',?)",now.getTime()-60000);
  assert.match(await diagnosticText(f.store,now),/За последние 24 часа\nНе выполнено заданий: 1 · пользователей: 1\nДругие задания: 1\nБез подтверждения доставки: 1/u);
});
