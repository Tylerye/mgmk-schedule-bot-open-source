import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { personalFixture, sampleSchedule, installSchedules } from "./helpers/personal-fixture.js";
import { enqueuePersonalUpdate, processPersonalInbox } from "../src/personal/inbox.js";
import { deliverUser, telegramOperation } from "../src/personal/delivery.js";
import { miniAppView } from "../src/personal/miniapp.js";

test("chat access follows Telegram consent and handles older clients", async () => {
  const code = await readFile(new URL("../miniapp/app/model.js",import.meta.url),"utf8");
  const allow = runInNewContext(code.slice(code.indexOf("export function allowChat"),code.indexOf("export const lowAndroid")).replace("export ","")+"\nallowChat",{setTimeout,clearTimeout});
  assert.equal(await allow({initDataUnsafe:{user:{allows_write_to_pm:true}}}),true);
  assert.equal(await allow({}),false);
  assert.equal(await allow({},()=>true),true);
  for(const answer of [true,false]) assert.equal(await allow({isVersionAtLeast:()=>true,requestWriteAccess:fn=>fn(answer)}),answer);
  assert.equal(await allow({isVersionAtLeast:()=>true,requestWriteAccess(){throw Error()}}),false);
});

const day = "2026-12-14";
const now = new Date(day+"T06:00:00Z");
async function setup(t) {
  const {store,close}=await personalFixture(["0008_account_privacy.sql","0012_user_lease.sql"]);
  t.after(close);
  await installSchedules(store,[await sampleSchedule("8Са",day)]);
  await store.run("INSERT INTO privacy_accounts(user_id,consent_version,last_active_at) VALUES(7,2,?)",+now);
  const input=async (seq,action,fields={})=>{
    const time=new Date(+now+Math.abs(seq)*60000);
    await enqueuePersonalUpdate(store,{userId:7,update_id:seq,action,requirePrivacy:true,...fields},+time);
    const row=await store.first("SELECT * FROM inbox WHERE update_id=?",seq);
    await processPersonalInbox(store,row,time,{miniAppUrl:"https://example.invalid/app/"});
  };
  return {store,input};
}
test("app-only first selection saves group paused without messages",async t=>{
  const {store,input}=await setup(t);
  await input(-1,"group:8СА",{source:"miniapp",onboarding:true,appOnly:true});
  const user=await store.user(7);
  assert.equal(user.group_id,"8СА");
  assert.equal(user.paused,1);
  await installSchedules(store,[await sampleSchedule("9Са",day)],{id:"b".repeat(64),generation:2});
  await input(-2,"group:9СА",{source:"miniapp"});
  assert.equal((await store.user(7)).group_id,"9СА");
  assert.equal((await store.all("SELECT id FROM jobs")).length,0);
});
test("chat start repairs a refused card once, leaving welcome replies alone",async t=>{
  const {store,input}=await setup(t);
  for (const [i,date] of ["2026-12-15","2026-12-16"].entries())
    await installSchedules(store,[await sampleSchedule("8Са",date)],{id:(i?"c":"b").repeat(64),generation:2+i});
  await input(-1,"group:8СА",{source:"miniapp",onboarding:true});
  const denied={call:async()=>{throw Object.assign(Error(),{apiRejected:true,errorCode:400,description:"Bad Request: chat not found"})}};
  const pump=async(client,start)=>{
    for(let i=0;i<12;i++)await deliverUser(store,client,7,{now:new Date(+now+start+i*3000),clock:()=>+now+start+i*3000});
  };
  await pump(denied,65000);
  const view=async()=>JSON.parse(await miniAppView(store,7,now,true));
  assert.equal((await view()).chatStartNeeded,true);
  assert.equal(JSON.parse((await store.first("SELECT result FROM operations WHERE id=?","7:send-card:8СА:"+day+":0")).result).class,"chat_not_found");
  await store.run("UPDATE operations SET result=? WHERE id=?",JSON.stringify({code:400,class:"not_found"}),"7:send-card:8СА:2026-12-16:0");
  const calls=[];
  const ok={call:async(m,b)=>{calls.push([m,b.text]);return {message_id:calls.length+100}}};
  await input(2,"start");
  await pump(ok,125000);
  assert.equal((await view()).chatStartNeeded,undefined);
  await input(3,"start");
  await pump(ok,185000);
  assert.equal(calls.filter(([m,s])=>m==="sendMessage"&&s.includes("Расписание · 8Са")).length,3);
  assert.equal((await store.all("SELECT date FROM cards WHERE user_id=7")).length,3);
  assert.ok((await store.first("SELECT parts FROM cards WHERE user_id=7 AND group_id='8СА' AND date=?",day)).parts);
  assert.equal(calls.filter(([,s])=>s?.includes("Сейчас пришлю")).length,0);
});
test("no start can replay an uncertain or successful send or unrelated rejection",async t=>{
  const {store}=await setup(t);
  const key="send-card:8СА:"+day+":0";
  for(const [status,code,start,reason="not_found"] of [["uncertain",400,12],["started",400,12],["succeeded",400,12],["failed",400,8],["failed",400,undefined],["failed",403,12],["failed",400,12,"bad_request"]]) {
    await store.run("INSERT OR REPLACE INTO operations(id,user_id,method,status,result,started_at) VALUES(?,7,'sendMessage',?,?,10)","7:"+key,status,JSON.stringify({code,class:reason}));
    let count=0;
    await telegramOperation(store,{call:async()=>{count++}},{user_id:7},key,"sendMessage",{},+now,{chatStartAt:start});
    assert.equal(count,0);
  }
});
