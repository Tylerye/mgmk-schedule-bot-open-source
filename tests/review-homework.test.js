import test from "node:test";
import assert from "node:assert/strict";
import { homeworkCalendar, homeworkScreen, orderedHomework, listSubjects, normalizeHomework, projectHomework, homeworkDates } from "../src/personal/homework.js";
import { miniAppView } from "../src/personal/miniapp.js";
import { subjectDisplay, subjectChoice, subjectKey } from "../src/personal/subjects.js";
import { subjectLabel } from "../miniapp/app/subjects.js";
import { personalFixture } from "./helpers/personal-fixture.js";
import { diagnosticText } from "../src/personal/delivery.js";

const date = "2026-12-14", today = "2026-12-13", now = new Date(today + "T12:00Z");
const user = { user_id: 100, group_id: "1А", language: "ru" };
const task = { id: 1, date, group: user.group_id, subject: "Химия", text: "§1" };
const calendar = (schedules, plan) => homeworkCalendar({ schedules, plan, publishedDates: [] }, today, "2026-12-20");
const day = subject => ({ date, lessons: [{ number: 1, variants: [{ subject }] }] });
test("bootstrap indexes a plan once for all subjects, with one date per day and published gaps", async () => {
  let reads = 0;
  const entries = Array.from({length: 6}, (_, i) => [i+1, "Предмет " + i, "201"]);
  const plan = { effectiveFrom: today, days: {
    monday: { hours: [], get lessons() { reads++; return entries; } },
  } };
  const past = { number: 1, type: "lesson", start: "08:00", end: "08:45", variants: [{ subject: "Предмет 1" }] };
  const next = { ...past, number: 2, start: "09:00", end: "09:45", variants: [{ subject: "Предмет 2" }, { subject: "Предмет 2" }] };
  const lessons = [past, next, { ...next, number: 3, start: "10:00", end: "10:45" }];
  const store = { user: () => user, setting: () => ({items: [{ ...task, subject: "Предмет 2" }]}),
    weekSchedules: () => ({plan, schedules: [{ date, lessons, timeline: lessons }], publishedDates: [date, "2026-12-21"]}) };
  const view = JSON.parse(await miniAppView(store, 100, new Date(date + "T05:10Z"), true));
  const dates = label => view.subjects.find(item => item.label === label).dates;
  assert.deepEqual(dates("Предмет 1").map(d => d.date), ["2026-12-28","2027-01-04","2027-01-11"]);
  assert.deepEqual(dates("Предмет 2"), [{date, preliminary: false}, ...dates("Предмет 1")]);
  assert.deepEqual(view.homework[0].dates, dates("Предмет 2"));
  assert.ok(reads <= 7, "each additional subject must not rebuild the four weeks");
});

test("unknown composition preserves explicit and relative dates until the PDF recovers", () => {
  const unknown = calendar([{date, lessons: [], degraded: {reason:"columns"}}, {...day("Химия"),date:"2026-12-15"}]);
  for (const relative of [undefined, { from: today, number: 1 }]) {
    const data = { items: [{ ...task, relative }], afterLesson: "delete" };
    const normalized = normalizeHomework(data, user, unknown, new Date("2026-12-16T12:00Z"));
    const [item] = projectHomework(normalized, user, unknown).items;
    assert.equal(item.date, date);
    assert.ok(orderedHomework([task],unknown.published.get(date),user.group_id,date)[0].item.uncertainDate);
    assert.equal(item.uncertainDate, true);
    assert.equal(projectHomework(data,user,calendar([day("Химия")])).items[0].uncertainDate, undefined);
    assert.equal(projectHomework(data,user,calendar([day("Физика"),{...day("Химия"),date:"2026-12-15"}])).items[0].date, "2026-12-15");
  }
});

test("oversized bootstrap warns and all 40 long assignments remain accessible through chat pages", async () => {
  const items = Array.from({length:40}, (_, i) => ({...task,id:i+1,text:"я".repeat(1000)}));
  const store = { user:()=>user, setting:()=>({items}), weekSchedules:()=>({schedules:[],publishedDates:[]}) };
  const raw = await miniAppView(store,100,now,true), result = JSON.parse(raw);
  assert.ok(Buffer.byteLength(raw)<=65536 && result.homework.length < 40);
  assert.equal(result.homeworkTotal,40);
  assert.equal(result.truncated,true);
  const seen = new Set();
  for(let i=0;i<7;i++){
    const page = await homeworkScreen(store,user,{action:"hw:list:"+i},now,false,[]);
    for (const b of page.keyboard.inline_keyboard.flat()) if (b.callback_data?.includes("hw:show:")) seen.add(b.callback_data);
  }
  assert.equal(seen.size,40);
});

test("single practice only, legacy keys and server/client labels", () => {
  for (const name of ["УЧЕБ.ПРАКТИКА","УП по марк-гу","УСТРиОбсл Э/М","УПР ОСНтр/сред","ТО И РЕМОНТ ДВС"]) {
    assert.equal(subjectDisplay(name).label,subjectLabel(name));
    assert.ok(subjectChoice(name).legacy.size);
  }
  const plan = { effectiveFrom: today, days:{monday:{lessons:[[1,"УП по ремонту"]],hours:[]}} };
  const single = calendar([day("УЧЕБ.ПРАКТИКА")],plan);
  const choices = listSubjects(single);
  assert.equal(choices.length,1);
  assert.ok(choices[0].legacy.has(subjectKey("Учебная практика")));
  assert.equal(homeworkDates(single,choices[0].key,now)[0].date,date);
  plan.days.monday.lessons.push([2,"УП по сборке"]);
  assert.equal(listSubjects(calendar([day("УЧЕБ.ПРАКТИКА")],plan)).length,3);
});

test("owner sees today's PDF separately from the next degraded date", async t => {
  const {store,sqlite,close} = await personalFixture(["0005_partial_queue_indexes.sql","0008_account_privacy.sql"]);
  t.after(close);
  for(const d of [today,date]){
    sqlite.prepare("INSERT INTO datasets(id,date,generation,manifest,expected_count) VALUES(?,?,1,'{}',1)").run(d,d);
    sqlite.prepare("INSERT INTO active_versions VALUES(?,?,1)").run(d,d);
    sqlite.prepare("INSERT INTO snapshots VALUES(?,'1А','hash',?)").run(d,d===date?'{"degraded":{}}':'{}');
  }
  const text = await diagnosticText(store,now,null,{showUpdateRating:true});
  assert.match(text,/Сегодня 2026-12-13 · ок/);
  assert.match(text,/Следующая дата 2026-12-14 · сверить с PDF: 1А/);
});
