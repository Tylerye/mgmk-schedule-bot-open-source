import test from "node:test";
import assert from "node:assert/strict";
import { verifyDailyPdf } from "../scripts/teacher-crosscheck.js";
import { parseAllGroupSchedules } from "../src/personal/parse.js";
import { parseGroupSchedule } from "../src/schedule/parse.js";
import bells from "../config/bells.json" with { type:"json" };

const date = "2026-12-19";
const source = { name:"19.12.26.pdf", scheduleDate:date, lastModified:"Fri, 18 Dec 2026 08:37:20 GMT" };
const rule = "+----+--+--------------+---+---------------+";
const rows = ["Расписание 19.12.26", "¦гр. ¦ур¦Предмет       ¦Ауд¦Преподаватель  ¦", rule,
  "¦91Тп¦ 1¦Физика        ¦109¦Первый Е В     ¦",
  "¦    ¦ 2¦Физика        ¦109¦Первый Е В     ¦",
  "¦    ¦  ¦Математика    ¦215¦Второй И В     ¦", rule,
  "¦92Тп¦ 1¦Химия         ¦105¦Третий А В     ¦","Зам. директора"];
const matrix = ["СУББОТА 19.12","¦  ¦ 1 ¦ 2 ¦ 3 ¦ 4 ¦","¦Первый Е В¦91Т¦91Т¦   ¦   ¦","¦Второй И В¦   ¦   ¦91Т¦91Т¦"];
const pdf = lines => ({ source, text:lines.join(" "), pageCount:1, pages:[{ pageNumber:1, rows:lines.map((line,i) =>
  ({ line,y:700-i*10,items:[{x:10,y:700-i*10,width:line.length*5,text:line}] })) }] });
const parse = doc => parseAllGroupSchedules(doc,{bells});
test("use the matching teacher columns for a single missing final pair in both schedules",async () => {
  const input = pdf(rows), original = parse(input);
  const doc = await verifyDailyPdf(input,"root",async()=>pdf(matrix));
  const result = parse(doc);
  assert.equal(result.errors.length,0);
  assert.deepEqual(result.schedules[0].lessons.map(l=>l.number),[1,2,3,4]);
  assert.equal(result.schedules[0].lessons[3].variants[0].room,"215");
  assert.deepEqual(parseGroupSchedule(doc,{targetGroup:"91Тп",bells}).lessons.map(l=>l.number),[1,2,3,4]);
  assert.equal(result.schedules[1].hash,original.schedules[1].hash);
  assert.equal(parse(input).errors.length,1);
});
test("keep the warning on date, identity, abbreviation or room conflicts and missing sources",async () => {
  for(const [s,t] of [[rows,["СУББОТА 12.12",...matrix.slice(1)]],[rows,[...matrix,matrix[3]]],
    [rows, matrix.slice(1)], [rows, [...matrix,"¦Другой И В¦   ¦   ¦91Т¦91Т¦"]],
    [rows.map(r=>r.replace("92Тп","91Та")),matrix],[rows.map(r=>r.replace(" 1¦Химия"," 3¦Химия").replace("105","215")),matrix],
    [rows, null]]) {
    const doc = await verifyDailyPdf(pdf(s),"root",async()=>t && pdf(t));
    assert.equal(parse(doc).schedules[0].degraded.reason,"lesson_number");
  }
});
test("do not fetch a stale companion PDF or look up intact blocks",async t=>{
  let calls=0;
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    const label=["АРХИВ Shared folder","2026-2027 Shared folder","декабрь 26 Shared folder","19.12.26 по преподавателям.pdf PDF"][calls++];
    if(label)return new Response('data-id="abcdefghijklmnopqrstuv" data-tooltip="'+label+'"');
    assert.equal(options.method,"HEAD");
    return new Response(null,{headers:{"last-modified":"Fri, 18 Dec 2026 06:37:20 GMT"}});
  });
  await verifyDailyPdf(pdf(rows.filter(r=>!r.includes("Математика"))),"root");
  assert.equal(calls,0);
  assert.equal(parse(await verifyDailyPdf(pdf(rows),"root")).errors.length,1);
  assert.equal(calls,5);
});
