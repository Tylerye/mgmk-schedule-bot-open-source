import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {readFile,readdir} from 'node:fs/promises';
// Local D1 with project migrations and synthetic Telegram receipts only.
import {teacherMaintenance, storeTeacherResult, writeTeacherStatus} from '../cloudflare/teachers.js';
import {withStateLock} from '../cloudflare/d1-store.js';
import {TEACHERS} from '../src/teachers.js';
import { PersonalStore } from '../src/personal/store.js';
import { teacherFixture, events, at } from '../tests/helpers/teacher-delivery.js';
const mf=new Miniflare(convertV4MiniflareOptions({name:'measure',compatibilityFlags:['nodejs_compat'],modules:true,script:'export default{fetch(){return new Response()}}',compatibilityDate:'2026-09-14',d1Databases:{DB:'bench',Personal:'personal'}}));
try{
const db=await mf.getD1Database('DB');
const personal=await mf.getD1Database('Personal');
for(const [raw,dir] of [[db,"migrations"],[personal,"personal/migrations"]])
for(const file of(await readdir(dir)).filter(f=>f.endsWith('.sql')).sort())
 for(const sql of(await readFile(dir+'/'+file,'utf8')).replace(/--[^\n]*/gu,'').replace(/;\s*END;/gi,'__TRIGGER_END__;').split(';').map(s=>s.replaceAll('__TRIGGER_END__','; END;')).filter(s=>s.trim()))await raw.prepare(sql).run();
let counts;
function dbProxy(db){const record=(sql,r)=>{const written=r.meta?.rows_written??0;counts.rowsWritten+=written;counts.rowsRead+=r.meta?.rows_read??0;
 const table=sql.match(/^\s*(?:INSERT(?: OR \w+)? INTO|UPDATE|DELETE FROM) (\w+)/iu)?.[1];
 if(written&&table)counts.writesByTable[table]=(counts.writesByTable[table]??0)+written;return r;};
 const statement=(sql,args=[])=>{const raw=db.prepare(sql).bind(...args);return{raw,sql,bind(...a){return statement(sql,a)},async all(){return record(sql,await raw.all())},async run(){return record(sql,await raw.run())},async first(col){const r=record(sql,await raw.all()),row=r.results[0]??null;return col?row?.[col]??null:row;}};};
 return{prepare:statement,async batch(ss){return(await db.batch(ss.map(s=>s.raw))).map((r,i)=>record(ss[i].sql,r));}};
}
let mid=10;
const client=new Proxy({},{get:(_,key)=>async()=>{counts.calls[key]=(counts.calls[key]??0)+1;return {message_id:++mid}}});
const teacherId=TEACHERS[0].id, date='2026-12-15', env={DB:dbProxy(db),TEACHER_BRANDED_MENU:'true'};
const lessons=['08:15','09:10','10:10','11:05','12:10','13:05'].map((start,i)=>({number:i+1,start,end:['09:00','09:55','10:55','11:50','12:55','13:50'][i],group:'1А'}));
await db.prepare('INSERT INTO teacher_users(teacher_id,user_id,enrolled_at,pinned_message_id) VALUES(?,?,?,?)').bind(teacherId,101,date,5).run();
const source=async c=>db.prepare("INSERT OR REPLACE INTO teacher_schedules(teacher_id,date,hash,payload,source_created_at) VALUES(?,?,?,?,?)").bind(teacherId,date,c.repeat(64),JSON.stringify({teacherId,date,lessons,status:''}),date).run();
await source('a');
async function run(times){counts={rowsWritten:0,rowsRead:0,writesByTable:{},calls:{}}; for(const t of times){const now=new Date(date+'T'+t+':00+03:00');await teacherMaintenance(env,{timezone:'Europe/Minsk',pinSwitchTime:'16:00'},null,teacherId,now,client,now.getTime()/60000)}console.log(times[0],counts)}
console.log('Pilot');await run(['06:30']);await run(['06:31']);const times=lessons.flatMap(l=>[l.start,l.end]);await run(times.slice(0,4));lessons[4].group='2А';await source('b');await run(['09:58']);await run(times.slice(4).concat('16:00'));
console.log('Personal');
const reset=()=>{counts={rowsRead:0,rowsWritten:0,writesByTable:{}}};
reset();
const store=new PersonalStore(dbProxy(personal), { PERSONAL_USER_LEASE:'true' });
const f=await teacherFixture(store);
const sample=async(label, action)=>{
  reset();
  const i=f.calls.length;
  await action();
  console.log(label,counts,f.calls.slice(i).map(c=>c.method));
};
const processDay=async time=>{await f.publish(at(time));await f.drain(at(time))};
await sample('06:30',()=>processDay('06:30'));
await sample('06:31',()=>processDay('06:31'));
const boundaries=async times=>{
  for(const time of times) {
    const now=new Date(Math.ceil(at(time).getTime()/180000)*180000);
    await f.publish(now);
    await f.deliver(now,true);
    await f.drain(now);
  }
};
await sample('08:15',()=>boundaries(times.slice(0,4)));
await f.source('b',events.map((e,i)=>i===4?{...e,groups:['2А']}:e));
await sample('09:58',()=>processDay('09:58'));
await sample('10:10',async()=>{await boundaries(times.slice(4));await processDay('16:00')});
// Warm a stable source lease and status before measuring file changes.
const main = dbProxy(db);
const lease = task => withStateLock(main, task, { name: "teacher-source" });
await lease(async () => {});
await writeTeacherStatus(main, "health:teacher-source", { error:false, files:1, dispatched:0 });
for (const [index, hash] of ["a","b"].entries()) {
  const job = { id:hash, source_id:"synthetic", fingerprint:hash, schedule_date:date, created_at:at(index ? "09:58" : "06:30").toISOString() };
  await sample("Teacher PDF " + hash, async () => {
    await lease(async () => {
      await main.prepare("INSERT OR IGNORE INTO parse_jobs(id,source_id,schedule_date,fingerprint,source_json,status,attempts,created_at,updated_at) VALUES(?,?,?,?,?,'pending',0,?,?)")
        .bind(hash,job.source_id,date,hash,"{}",job.created_at,job.created_at).run();
      await main.prepare("UPDATE parse_jobs SET status='dispatched',attempts=attempts+1,dispatched_at=?,updated_at=? WHERE id=?")
        .bind(job.created_at,job.created_at,hash).run();
    });
    const teacherSchedules = TEACHERS.map(t => ({ teacherId:t.id, date, hash:hash.repeat(64), lessons, status:"" }));
    if (!await storeTeacherResult(main,job,{document:{id:job.source_id},teacherSchedules})) throw Error("Rejected PDF");
    for (const dispatched of [1,0]) await writeTeacherStatus(main,"health:teacher-source",{error:false,files:1,dispatched});
  });
}
await store.run("INSERT OR IGNORE INTO budgets(day) VALUES(?)",date);
await sample("Warm reservation + settlement", async () => {
  await store.budget(at("10:10"),1,{lane:"background"});
  await store.flushBudget(at("10:10"));
});
}finally{await mf.dispose()}
