import { collectClock, saveClocks, clockCollector, applyClocks } from '../cloudflare/maintenance-clock.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile,readdir} from 'node:fs/promises';
import {sqliteAdapter} from './helpers/sqlite-adapter.js';
import {patchHealth,withStateLock} from '../cloudflare/d1-store.js';
import {teacherMaintenance,writeTeacherStatus} from '../cloudflare/teachers.js';
import {TEACHERS} from '../src/teachers.js';
import {EMPTY_STATE} from '../src/state-shape.js';
import {personalFixture} from './helpers/personal-fixture.js';
import {enqueuePersonalUpdate,processPersonalInbox} from '../src/personal/inbox.js';
import {deliverUser} from '../src/personal/delivery.js';
import {miniAppMenuUrl} from '../src/personal/miniapp-access.js';

async function mainFixture(t){const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());for(const f of(await readdir('migrations')).filter(f=>f.endsWith('.sql')).sort())sqlite.exec(await readFile('migrations/'+f,'utf8'));const DB=sqliteAdapter(sqlite);await DB.prepare('INSERT INTO app_state VALUES(1,?,?)').bind(JSON.stringify(EMPTY_STATE),'2026-11-12T04:00:00Z').run();return{sqlite,DB};}
const at=time=>new Date(`2026-11-12T${time}:00+03:00`);
test('heartbeats coalesce per lane, preserve immediate failures/recovery and become stale without new checks',async t=>{
 const {DB}=await mainFixture(t);
 const save=async(time,error=null)=>patchHealth(DB,{lastSourcePollSuccessAt:at(time).toISOString(),lastCronCompletedAt:at(time).toISOString(),sourceError:error},{heartbeatKey:'lastSourcePollSuccessAt',now:at(time)});
 await save('07:00');await save('07:01');
 let state=JSON.parse((await DB.prepare('SELECT json FROM app_state').first()).json);assert.equal(state.health.lastSourcePollSuccessAt,at('07:00').toISOString());
 await patchHealth(DB,{lastQueuesSuccessAt:at('07:01').toISOString(),queuesError:null},{heartbeatKey:'lastQueuesSuccessAt',now:at('07:01')});
 const error={event:'source',at:at('07:01').toISOString()};await save('07:01',error);
 state=JSON.parse((await DB.prepare('SELECT json FROM app_state').first()).json);assert.deepEqual(state.health.sourceError,error);assert.equal(state.health.lastQueuesSuccessAt,at('07:01').toISOString());
 await save('07:02');state=JSON.parse((await DB.prepare('SELECT json FROM app_state').first()).json);assert.equal(state.health.sourceError,undefined);assert.equal(state.health.lastSourcePollSuccessAt,at('07:02').toISOString());
 await save('07:05');state=JSON.parse((await DB.prepare('SELECT json FROM app_state').first()).json);assert.equal(state.health.lastSourcePollSuccessAt,at('07:05').toISOString());
 assert.ok(at('07:11').getTime()-Date.parse(state.health.lastSourcePollSuccessAt)>300000);
 await writeTeacherStatus(DB,'health:teacher-test',{error:false},at('07:00'));await writeTeacherStatus(DB,'health:teacher-test',{error:false},at('07:01'));
 assert.equal(JSON.parse((await DB.prepare("SELECT value FROM teacher_settings WHERE key='health:teacher-test'").first()).value).at,at('07:00').toISOString());
 await writeTeacherStatus(DB,'health:teacher-test',{error:true},at('07:01'));assert.equal(JSON.parse((await DB.prepare("SELECT value FROM teacher_settings WHERE key='health:teacher-test'").first()).value).error,true);
});
test('persistent fixed-name leases exclude overlap and old owners cannot release a new owner',async t=>{
 const {DB}=await mainFixture(t);let ran=false;
 await withStateLock(DB,async()=>{assert.equal((await withStateLock(DB,async()=>{ran=true},{name:'teacher:test'})).acquired,false);},{name:'teacher:test'});
 assert.equal(ran,false);assert.equal((await DB.prepare("SELECT locked_until FROM runtime_locks WHERE name='teacher:test'").first()).locked_until,0);
 await withStateLock(DB,async()=>{await DB.prepare("UPDATE runtime_locks SET owner='new-owner',locked_until=? WHERE name='teacher:test'").bind(Date.now()+60000).run();},{name:'teacher:test'});
 assert.equal((await DB.prepare("SELECT owner FROM runtime_locks WHERE name='teacher:test'").first()).owner,'new-owner');
});
test('teacher deadlines skip idle writes but wake on commands, source corrections, lesson starts/ends and pin boundary',async t=>{
 const {DB,sqlite}=await mainFixture(t);const env={DB,ADMIN_USER_ID:'100',OWNER_PREVIEW_ENABLED:'true',PERSONAL_ENABLED:'true'};
 const teacherId=TEACHERS[0].id;
 const config={timezone:'Europe/Minsk',pinSwitchTime:'16:00'},calls=[],logger={info(){},warn(){}};
 let sequence=88;
 const client={async sendMessage(){calls.push('send');return{message_id:sequence++}},async editMessage(){calls.push('edit')},async pinMessage(){calls.push('pin')},async unpinOwnMessage(){calls.push('unpin')},async answerCallbackQuery(){calls.push('ack')}};
 await DB.prepare("INSERT INTO teacher_users(teacher_id,user_id,enrolled_at) VALUES(?,101,'local')").bind(teacherId).run();
 const schedule={teacherId,date:'2026-11-12',hash:'a'.repeat(64),status:'',lessons:[{number:1,start:'08:15',end:'09:00',group:'1А'}]};
 const seed=async s=>DB.prepare('INSERT OR REPLACE INTO teacher_schedules VALUES(?,?,?,?,?)').bind(s.teacherId,s.date,s.hash,JSON.stringify(s),'local').run();await seed(schedule);
 const tick=(time, signedTime=time)=>teacherMaintenance(env,config,logger,teacherId,at(time),client,at(signedTime).getTime()/60000);
 await tick('07:00');calls.length=0;
 sqlite.exec('CREATE TABLE lease_writes(n INTEGER); CREATE TRIGGER watch_lease AFTER UPDATE ON runtime_locks BEGIN INSERT INTO lease_writes VALUES(1); END;');
 assert.equal((await tick('07:01')).idle,true);assert.equal((await DB.prepare('SELECT COUNT(*) n FROM lease_writes').first()).n,0);
 assert.equal((await tick('08:15','07:00')).duplicate,true);assert.equal(calls.length,0,'rejected admission cannot execute live edits');
 await tick('08:15');assert.ok(calls.includes('edit'));calls.length=0;await tick('09:00');assert.ok(calls.includes('edit'));
 await seed({...schedule,hash:'b'.repeat(64),lessons:[{...schedule.lessons[0],group:'2Б'}]});calls.length=0;await tick('09:01');assert.ok(calls.includes('edit'));
 await DB.prepare("INSERT INTO teacher_inbox(update_id,teacher_id,payload) VALUES(1,?,?)").bind(teacherId,JSON.stringify({teacherId,userId:101,action:'today',callbackId:'cb',messageId:88})).run();calls.length=0;await tick('09:02');assert.ok(calls.includes('ack'));
 await seed({...schedule,date:'2026-11-13',hash:'c'.repeat(64)});await tick('09:03');calls.length=0;await tick('16:00');assert.ok(calls.includes('pin'));
});
test('repeated language choice preserves epoch and only completed command scopes are deduplicated',async t=>{
 const f=await personalFixture();t.after(()=>f.close());await f.store.run("INSERT INTO users(user_id,language,epoch) VALUES(100,'ru',4)");
 for(const code of ['','ru','en'])await f.store.setSetting(`commands-v2:100:${code}`,`${code || 'ru'}:0:d`);
 await enqueuePersonalUpdate(f.store,{update_id:1,userId:100,action:'lang:ru',messageId:77,acknowledged:true});await processPersonalInbox(f.store,await f.store.first('SELECT * FROM inbox WHERE update_id=1'),at('07:00'),{syncCommands:true});
 assert.equal((await f.store.user(100)).epoch,4);assert.equal((await f.store.first("SELECT COUNT(*) n FROM jobs WHERE kind='commands' AND status='pending'")).n,0);
 await enqueuePersonalUpdate(f.store,{update_id:2,userId:100,action:'lang:en',messageId:77,acknowledged:true});await processPersonalInbox(f.store,await f.store.first('SELECT * FROM inbox WHERE update_id=2'),at('07:01'),{syncCommands:true});
 assert.equal((await f.store.user(100)).epoch,5);assert.equal((await f.store.first("SELECT COUNT(*) n FROM jobs WHERE kind='commands' AND status='pending'")).n,1);
});
test('old private menus upgrade on activity and /app follows the configured audience', async t => {
  const { store, close } = await personalFixture();
  t.after(close);
  const url = "https://example.invalid/app/";
  const env = { ADMIN_USER_ID: "100", MINIAPP_URL: url, PERSONAL_MINIAPP: "all" };
  await store.run("INSERT INTO users(user_id,group_id) VALUES(100,'8СА'),(200,'8СА')");
  await store.setSetting("commands-v1:200:", "ru");
  let updateId = 0;
  const calls = [];
  const client = { async call(method, body) { calls.push({ method, body }); return { message_id: calls.length }; } };
  const run = async (id, when) => {
    const now = at(when);
    const miniAppUrl = miniAppMenuUrl(env, id);
    await enqueuePersonalUpdate(store, { update_id: ++updateId, userId: id, action: "app" }, now.getTime());
    await processPersonalInbox(store, await store.first("SELECT * FROM inbox WHERE update_id=?", updateId), now,
      { syncCommands: true, ownerId: env.ADMIN_USER_ID, miniAppUrl });
    for (let step = 0; step < 4; step++)
      await deliverUser(store, client, id, { now: new Date(now.getTime() + step * 2000), miniAppUrl });
    return calls.splice(0);
  };
  for (const [id, hasApp, first, second] of [[100, true, "07:00", "07:01"], [200, false, "07:02", "07:03"]]) {
    env.PERSONAL_MINIAPP = hasApp ? "all" : "off";
    const [reply, ...menus] = await run(id, first);
    assert.equal(reply.body.reply_markup.inline_keyboard.flat().some(button => button.web_app?.url === url), hasApp);
    assert.deepEqual(menus.map(call => call.body.language_code), ["", "en", "ru"]);
    assert.ok(menus.every(call => call.method === "setMyCommands" && call.body.scope.chat_id === id));
    assert.deepEqual(menus[0].body.commands.map(command => command.command), hasApp ? ["start", "app", "delete"] : ["start", "delete"]);
    assert.equal((await run(id, second)).length, 1, "already applied scopes need no job");
  }
  env.PERSONAL_MINIAPP = "all";
  const [reply, ...menus] = await run(200, "07:04");
  assert.equal(reply.body.reply_markup.inline_keyboard[0][0].web_app.url, url);
  assert.equal(menus.length, 3);
  assert.equal((await store.first("SELECT COUNT(*) n FROM operations WHERE method='setMyCommands'")).n, 0);
});
test('standalone repeated screens skip edits while cards remain outside the screen cache',async t=>{
 const f=await personalFixture();t.after(()=>f.close());await f.store.run('INSERT INTO users(user_id) VALUES(100)');const user=await f.store.user(100),calls=[],client={async call(method){calls.push(method);return true}};
 for(let i=0;i<2;i++){await f.store.enqueue(user,'reply','screen',{due:at('07:00').getTime(),payload:{text:'same',editId:77,manual:true}});await deliverUser(f.store,client,100,{now:new Date(at('07:00').getTime()+i*2000)});}
 assert.deepEqual(calls,['editMessageText']);
 await f.store.run("INSERT INTO cards(user_id,group_id,date,parts) VALUES(100,'1А','2026-11-12',?)",JSON.stringify([{id:77,hash:'other'}]));
 await f.store.enqueue(user,'reply','screen',{due:at('07:00').getTime(),payload:{text:'same',editId:77,manual:true}});await deliverUser(f.store,client,100,{now:at('07:01')});assert.equal(calls.length,2);
});
test('a callback acknowledgement survives superseding older jobs and follows the immediate screen reply',async t=>{
 const f=await personalFixture();t.after(()=>f.close());await f.store.run('INSERT INTO users(user_id) VALUES(100)');
 await enqueuePersonalUpdate(f.store,{update_id:1,userId:100,action:'settings',messageId:77,callbackId:'cb'});
 await processPersonalInbox(f.store,await f.store.first('SELECT * FROM inbox WHERE update_id=1'),at('07:00'));
 assert.equal((await f.store.first("SELECT status FROM jobs WHERE kind='callback'")).status,'pending');
 const calls=[],client={async call(method){calls.push(method);return true}};
 await deliverUser(f.store,client,100,{now:at('07:01')});await deliverUser(f.store,client,100,{now:at('07:02')});
 assert.deepEqual(calls,['editMessageText','answerCallbackQuery']);
});

test("aggregate accepts only matching successes and cannot erase a newer error or replace a new clock", async t => {
  const {DB,sqlite} = await mainFixture(t);
  const env = { DB, CF_VERSION_METADATA: {id:"v1"} };
  const time = Date.now(), old = time-181000;
  const anchor = {version:"v1",tick:old};
  const key = "health:teacher-test";
  await writeTeacherStatus(DB,key,{error:false,...anchor},new Date(old));
  await patchHealth(DB,{queuesStamp:anchor,lastQueuesSuccessAt:new Date(old).toISOString()});
  const context = {waitUntil(){ assert.fail("not close to expiry"); }};
  const from = lane => collectClock(env,lane,time,context);
  const queues = await from("queues"), teacher = await from("teacher-test");
  const collector = clockCollector(env,time);
  collector.add("teacher-test",{ok:true,lane:"teacher-test",...teacher});
  collector.add("queues",{ok:true,lane:"queues",...queues});
  collector.add("source",{ok:true,lane:"source",duplicate:true,...queues});
  collector.add("live",{ok:true,lane:"live",stamp:{...queues.stamp,tick:old}});
  collector.add("attention",{ok:true,lane:"attention",stamp:{...queues.stamp,version:"other"}});
  await collector.finish();
  const read = () => JSON.parse(sqlite.prepare("SELECT owner FROM runtime_locks WHERE name='maintenance:success'").get().owner);
  assert.deepEqual(Object.keys(read()).sort(),["queues","teacher-test"]);
  await saveClocks(DB,{queues:{...queues.stamp,tick:old}});
  assert.equal(read().queues.tick,time);
  const prior = sqlite.prepare("SELECT total_changes() n").get().n;
  await saveClocks(DB,{queues:queues.stamp});
  assert.equal(sqlite.prepare("SELECT total_changes() n").get().n,prior);
  const state = {queuesStamp:anchor};
  const teachers = {"teacher-test":{...anchor,at:new Date(old).toISOString()}};
  applyClocks(state,read(),teachers);
  assert.equal(state.lastQueuesSuccessAt,queues.stamp.at);
  assert.equal(teachers["teacher-test"].at,teacher.stamp.at);
  assert.equal(await collectClock({...env,CF_VERSION_METADATA:{id:"v2"}},"queues",time+1,context),null);
  const failure = {event:"queues",at:new Date().toISOString()};
  await patchHealth(DB,{queuesError:failure,queuesStamp:{...anchor,tick:time+10}},{lane:"queues",tick:time+10});
  await patchHealth(DB,{queuesError:null,queuesStamp:anchor},{lane:"queues",tick:time});
  assert.equal(await from("queues"),null);
  const h = JSON.parse(sqlite.prepare("SELECT json FROM app_state").get().json).health;
  applyClocks(h,read());
  assert.deepEqual(h.queuesError,failure);
  assert.equal(h.lastQueuesSuccessAt,new Date(old).toISOString());
  await writeTeacherStatus(DB,key,{error:true,...anchor,tick:time+1});
  await writeTeacherStatus(DB,key,{error:false,...anchor});
  assert.equal(await from("teacher-test"),null);
});

test("last chance lane saves its clock even when the response is lost", async t => {
  const {DB,sqlite} = await mainFixture(t);
  const now = Date.now(), old = now-900000;
  await writeTeacherStatus(DB,"health:teacher-test",{error:false,version:"local",tick:old},new Date(old));
  const pending = [];
  const {stamp} = await collectClock({DB},"teacher-test",now,{waitUntil(p){pending.push(p);}});
  await Promise.all(pending);
  assert.equal(JSON.parse(sqlite.prepare("SELECT owner FROM runtime_locks WHERE name='maintenance:success'").get().owner)["teacher-test"].tick,stamp.tick);
});
