import test from "node:test";
import assert from "node:assert/strict";
import { personalFixture } from "./helpers/personal-fixture.js";
import { maintainPersonalRecords, retentionTargets } from "../src/personal/retention.js";
import { accountPrivacy, deleteAccount } from "../src/personal/privacy.js";
import { maintenanceKey, maintenanceHealth, planHomework, maintainQueues, allowance, growthWarning } from "../src/personal/queue-retention.js";
import { collectPersonalUpdate, enqueuePersonalUpdate, processPersonalInbox } from "../src/personal/inbox.js";
import { deliverUser } from "../src/personal/delivery.js";
import { teacherFixture, at } from "./helpers/teacher-delivery.js";
import { PersonalStore } from "../src/personal/store.js";

const DAY = 86400000, base = Date.parse("2026-12-17T00:00Z");
const budget = { rows_written: 100, rows_read: 100 };
const queue = (store, now = base) => maintainQueues(store, retentionTargets(now), now, budget);
async function setup(t) {
  const f = await personalFixture(["0005_partial_queue_indexes.sql","0006_partial_diagnostics_indexes.sql",
    "0007_inbox_uploading_index.sql","0008_account_privacy.sql","0009_ideas.sql","0010_idea_replies.sql",
    "0011_retention_indexes.sql","0012_user_lease.sql","0013_reviews.sql","0014_review_photos.sql"]);
  t.after(() => f.close());
  f.store.leaseSchema = true;
  return f;
}

test("pause expiry honors a coalesced day-13 visit, a late return, Main roles and blocked-only accounts", async t => {
  const {store,sqlite} = await setup(t);
  sqlite.exec("INSERT INTO users(user_id,paused,blocked) VALUES(1,1,0),(2,0,1),(3,1,0); INSERT INTO privacy_accounts(user_id,last_active_at) VALUES(1,0),(2,0),(3,0)");
  await accountPrivacy(store,1,{now:13*DAY,entry:true,channel:"app"});
  const pass = (days, linked = async id => id===3) => maintainPersonalRecords(store,{now:days*DAY,enabled:true,dryRun:false,linked});
  for (const day of [180,193,194]) assert.equal((await pass(day)).profiles,0);
  await pass(195, async id => { if (id===1) await accountPrivacy(store,1,{now:195*DAY,entry:true,channel:"app"}); return id===3; });
  assert.ok(await store.user(1));
  for (let i=0;i<5;i++) await pass(390);
  assert.equal(await store.user(1),null);
  assert.ok(await store.user(2)); assert.ok(await store.user(3));
});

test("homework expires on the Minsk day boundary without login, never overwrites a concurrent reopen",async t=>{
  const {store}=await setup(t);
  const old = {id:1,done:true,doneAt:"2026-12-03",media:[{id:"old"}]};
  const data = {items:[old,{...old,id:2,doneAt:"2026-12-04"},{...old,id:3,done:false}],remind:false};
  await store.setSetting("homework:7",data);
  const plan=now=>planHomework(store,0,now,3);
  assert.equal((await plan(base-10800001)).changes.length,0);
  const batch=await plan(base-10800000);
  assert.equal(batch.changes.length,1);
  await store.setSetting("homework:7",{items:[{...old,done:false}]});
  await store.batch(batch.changes);
  assert.equal((await store.setting("homework:7")).items.length,1);
  await store.setSetting("homework:7",data);
  await queue(store);
  assert.deepEqual(await store.setting("homework:7"),{...data,items:data.items.slice(1)});
});

test("bounded queue sweep survives restart, delays for delivery and preserves unresolved and undated records",async t=>{
  const {store,sqlite,db}=await setup(t);
  sqlite.exec("INSERT INTO users(user_id,next_due) VALUES(1,1); WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<3000) "
    +"INSERT INTO operations(id,user_id,method,status,started_at) SELECT 'q'||i,1,'sendMessage','succeeded',1 FROM n;"
    +"INSERT INTO operations(id,user_id,method,status,started_at) VALUES('u',1,'sendMessage','uncertain',1),('p',1,'sendMessage','started',1),('a:alert:x',1,'sendMessage','succeeded',1);"
    +"INSERT INTO inbox(update_id,user_id,payload,status,received_at,completed_at) VALUES(-1,1,'{}','done',0,1),(1,1,'{}','done',0,NULL)");
  assert.equal((await queue(store)).deferred,"delivery");
  sqlite.exec("UPDATE users SET next_due=NULL");
  assert.ok((await queue(store)).duplicate);
  for(let i=1;i<96;i++){
    const result=await queue(new PersonalStore(db),base+i*900000);
    assert.ok(result.used<=5000);
  }
  const state=await store.setting(maintenanceKey);
  assert.ok(state.removed.operations>2000);
  assert.equal(state.removed.inbox,1);
  assert.equal(state.used,5000);
  assert.ok(maintenanceHealth(state,base+DAY).warnings.length);
  for(let i=0;i<50;i++) await queue(store,base+DAY+i*900000);
  assert.equal((await store.first("SELECT COUNT(*) AS n FROM operations")).n,3);
  assert.equal((await store.first("SELECT update_id FROM inbox")).update_id,1);
});

test("growth and projection warn before a ceiling and reserve delivery",()=>{
  const samples=[0,1,2,3].map(i=>({at:base+i*DAY,counts:{jobs:10000+i,operations:55000+i*600}}));
  assert.equal(growthWarning(samples,100000000).length,4);
  const quota={background:65000,written:71000};
  assert.equal(allowance(base+DAY/2,{...budget,rows_written:33000},quota,[],0).rows,0);
  assert.equal(allowance(base,budget,quota,[{...budget,rows_read:900000}],0).rows,0);
  assert.equal(allowance(base,budget,quota,[],0).rows,32);
});

test("late operation sweep catches up on recent rows without changing deletion or delivery limits", async t=>{
  const {store,sqlite}=await setup(t);
  sqlite.prepare("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<750) "
    +"INSERT INTO operations(id,user_id,method,status,started_at) SELECT 'fresh'||i,1,'sendMessage','succeeded',? FROM n").run(base);
  await queue(store);
  assert.equal((await store.setting(maintenanceKey)).pages.operations.visited,192);
  const late=base+4*DAY;
  await maintainQueues(store,retentionTargets(late),late,{...budget,rows_read:160000});
  assert.equal((await store.setting(maintenanceKey)).scannedAt,late);
  assert.equal((await store.setting(maintenanceKey)).pages.operations.visited,192);
  await queue(store,late+900000);
  const done=await store.setting(maintenanceKey);
  assert.equal(done.pages.operations.visited,366);
  assert.equal(done.pages.operations.cycleAt,late+900000);
  assert.equal(done.removed.operations,0);
  assert.equal((await store.first("SELECT COUNT(*) n FROM operations")).n,750);
  assert.ok(!maintenanceHealth(done,late+900000).warnings.some(x=>x.startsWith("operations")));
});

test("young rowid windows skip repeated reads, then reopen after the retention deadline", async t=>{
  const {store,sqlite}=await setup(t);
  sqlite.prepare("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<400) "
    +"INSERT INTO inbox(update_id,user_id,payload,status,received_at,completed_at) SELECT i-201,1,'{}','done',0,? FROM n").run(base-13*DAY);
  await queue(store);
  const a=store.read;
  await queue(store,base+900000);
  const first=store.read-a;
  await queue(store,base+1800000);
  const b=store.read;
  await queue(store,base+2700000);
  assert.ok(store.read-b<first);
  assert.equal((await store.first("SELECT COUNT(*) n FROM inbox")).n,400);
  await queue(store,base+DAY+900000);
  assert.equal((await store.first("SELECT COUNT(*) n FROM inbox")).n,368);
});

test("explicit removal retires one own pin before a Main failure, no duplicate after restart or new account",async t=>{
  const {store,sqlite}=await setup(t);
  sqlite.exec("INSERT INTO users(user_id,group_id,pin_message_id,pin_date) VALUES(1,'A',17,'2026-12-16');"
    +"INSERT INTO cards(user_id,group_id,date,parts) VALUES(1,'A','2026-12-16','[{\"id\":17}]')");
  const calls=[],bot={call:async(method,body)=>{calls.push([method,body.message_id]);throw Error("timeout")}};
  await assert.rejects(deleteAccount(store,1,base,async()=>{throw Error("offline")},9,{bot}));
  assert.equal((await deleteAccount(store,1,base+DAY,async()=>{},9,{bot})).deleted,true);
  assert.deepEqual(calls.filter(c=>c[0]==="unpinChatMessage"),[["unpinChatMessage",17]]);
  await accountPrivacy(store,1,{now:base+2*DAY,accept:2});
  assert.equal((await deleteAccount(store,1,base+3*DAY,async()=>assert.fail(),9,{orphan:true})).deleted,false);
  assert.equal((await deleteAccount(store,2,base+3*DAY,async id=>assert.equal(id,2),9,{orphan:true})).deleted,true);
});

for (const direct of [true,false]) test("untracked timetable menu preserves the original message, direct="+direct,async t=>{
  const {store}=await setup(t);
  await store.run("INSERT INTO users(user_id,group_id) VALUES(1,'A')");
  const methods=[],client={call:async method=>{methods.push(method);return {message_id:90}}};
  for(const [i,marker] of ["menu","menu:card"].entries()){
    const tap=collectPersonalUpdate({update_id:i+1,callback_query:{data:"personal:"+marker,id:"test",from:{id:1},
      message:{chat:{id:1,type:"private"},message_id:55,reply_markup:i?undefined:{inline_keyboard:[[{callback_data:"personal:view:2026-12-17:full"}]]}}}});
    await enqueuePersonalUpdate(store,{...tap,acknowledged:true});
    const now=new Date(base+i*5000);
    await processPersonalInbox(store,await store.first("SELECT * FROM inbox WHERE update_id=?",i+1),now,{inlineClient:direct?client:null});
    await deliverUser(store,client,1,{now});
  }
  assert.deepEqual(methods,["sendMessage","sendMessage"]);
});

test("teacher pin waits over a missing PDF and expires only after a confirmed empty day",async t=>{
  const {store}=await setup(t);
  const {publish,drain,calls,source}=await teacherFixture(store);
  await publish(at("07:00")); await drain(at("07:00")); calls.length=0;
  const tomorrow=new Date(+at("07:00")+DAY);
  await publish(tomorrow); await drain(tomorrow);
  assert.equal(calls.length,0);
  await source("b",[],"2026-12-16");
  await publish(tomorrow); await drain(tomorrow);
  assert.deepEqual(calls.map(c=>c.method),["unpinChatMessage"]);
  assert.equal((await store.user(101)).pin_message_id,null);
});

test("a confirmed teacher change retires only the former card when no new PDF is available", async t => {
  const {store}=await setup(t);
  const {publish,drain,calls}=await teacherFixture(store);
  await publish(at("07:00")); await drain(at("07:00")); calls.length=0;
  const tomorrow=new Date(+at("07:00")+DAY);
  await publish(tomorrow,{key:"петров|бб",label:"Петров Б.Б.",start:true});
  await drain(tomorrow);
  assert.deepEqual(calls.map(c=>[c.method,c.body.message_id]),[["unpinChatMessage",11]]);
  assert.equal((await store.user(101)).pin_message_id,null);
});

test("corrected empty PDF with a saved card retires yesterday, not the current day", async t => {
  const {store}=await setup(t);
  const {publish,drain,calls,source}=await teacherFixture(store);
  await publish(at("07:00")); await drain(at("07:00"));
  const tomorrow=new Date(+at("07:00")+DAY);
  await source("b",undefined,"2026-12-16");
  await publish(tomorrow); await drain(tomorrow);
  await store.run("UPDATE users SET pin_message_id=11,pin_date='2026-12-15',changes=0 WHERE user_id=101");
  calls.length=0;
  await source("c",[],"2026-12-16");
  const next=new Date(+tomorrow+60000);
  await publish(next); await drain(next);
  assert.deepEqual(calls.filter(c=>c.method==="unpinChatMessage").map(c=>c.body.message_id),[11]);
});

test("deletion resumes one rejected pin, waits for another and never repeats an uncertain call", async t=>{
  const {store,sqlite}=await setup(t);
  sqlite.exec("INSERT INTO users(user_id,group_id,pin_message_id,pin_date) VALUES(1,'A',17,'2026-12-16');"
    +"INSERT INTO cards(user_id,group_id,date,parts) VALUES(1,'A','2026-12-16','[{\"id\":17}]')");
  for(const mid of [18,19]) await store.enqueue(await store.user(1),"unpin",String(mid),{due:base+(mid===19?60000:0),payload:{messageId:mid}});
  const calls=[],bot={call:async(method,body)=>{
    if(method!=="unpinChatMessage") return;
    calls.push(body.message_id);
    if(calls.length===1) throw {apiRejected:true,errorCode:429,parameters:{retry_after:30}};
    if(body.message_id===18) throw Error("timeout");
  }};
  const pass=at=>deleteAccount(store,1,base+at,async()=>{},9,{bot,notice:{messageId:2}});
  assert.equal((await pass(0)).deleted,false);
  assert.equal((await store.first("SELECT next_at FROM rate_gate WHERE key='telegram'")).next_at,base+30000);
  for(const at of [5000,30000,55000]) assert.equal((await pass(at)).deleted,false);
  assert.deepEqual(calls,[17,17,18]);
  assert.equal((await pass(60000)).deleted,true);
  assert.deepEqual(calls,[17,17,18,19]);
});

test("deletion respects a previous uncertain unpin revision and another chat's cooldown", async t=>{
  const {store,sqlite}=await setup(t);
  sqlite.exec("INSERT INTO users(user_id) VALUES(1); INSERT INTO operations(id,user_id,method,status,started_at) "
    +"VALUES('1:unpin:1:100:18',1,'unpinChatMessage','uncertain',0)");
  await store.run("INSERT INTO rate_gate VALUES('telegram',?)",base+120000);
  for(const mid of [18,19]) await store.enqueue(await store.user(1),"unpin",String(mid),{due:base,payload:{messageId:mid}});
  const calls=[],bot={call:async(method,body)=>calls.push(body.message_id)};
  const run=now=>deleteAccount(store,1,now,async()=>{},9,{bot});
  assert.equal((await run(base)).deleted,false);
  assert.deepEqual(calls,[]);
  assert.equal((await run(base+120000)).deleted,true);
  assert.deepEqual(calls,[19]);
});

test("delivery defers queue maintenance but keeps regular expired upload removal", async t=>{
  const {store,sqlite}=await setup(t);
  sqlite.exec("INSERT INTO users(user_id,next_due) VALUES(1,1); INSERT INTO inbox(update_id,user_id,payload,status,received_at) VALUES(1,1,'{}','uploading',0)");
  const outcome=await maintainPersonalRecords(store,{enabled:true,dryRun:false,now:base,budget});
  assert.equal(outcome.deferred,"delivery");
  assert.equal(outcome.uploading,1);
});
