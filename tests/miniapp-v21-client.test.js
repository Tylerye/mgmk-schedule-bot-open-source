import assert from "node:assert/strict";
import test from "node:test";

globalThis.window = {Telegram:{WebApp:{initDataUnsafe:{user:{id:123}}}}};
globalThis.localStorage = {
  values:new Map(),
  getItem(key) { return this.values.get(key) ?? null; },
  setItem(key, value) { this.values.set(key,value); },
  removeItem(key) { this.values.delete(key); },
};
const { today, nowTime, untilNextMinute, state, words } = await import("../miniapp/app/model.js");
const { lessonView, splitOf, saveSplit, resolveSplit } = await import("../miniapp/app/subgroups.js");
const { recentSubjects } = await import("../miniapp/app/recent-classes.js");
const { specialtyCode } = await import("../miniapp/app/specialties.js");

test("long countdowns and breaks use hours and minutes in both languages", () => {
  const previous = state.lang;
  try {
    state.lang = "ru";
    assert.equal(words().inMinutes(368), "Через 6 ч 8 мин");
    assert.equal(words().left(68), "Осталось 1 ч 8 мин");
    assert.equal(words().duration(60), "1 ч");
    assert.equal(words().left(59), "Осталось 59 мин");
    state.lang = "en";
    assert.equal(words().inMinutes(368), "In 6 h 8 min");
    assert.equal(words().left(68), "1 h 8 min left");
    assert.equal(words().duration(60), "1 h");
    assert.equal(words().inMinutes(59), "In 59 min");
  } finally { state.lang = previous; }
});

const english = {type:"lesson",number:1,start:"08:15",end:"09:00",subject:"ИН.ЯЗЫК",room:"219",teacher:"Иванова А.А.",
  variants:[{subject:"ИН.ЯЗЫК",room:"220",teacher:"Петрова Б.Б."},{subject:"ИН.ЯЗЫК",room:"244",teacher:"Сидорова В.В."}]};

test("Minsk midnight is the next minute even with UTC host time", () => {
  const before = new Date("2026-12-05T20:59:58.500Z"), after = new Date(+before + untilNextMinute(+before));
  assert.equal(today(before), "2026-12-05");
  assert.equal(nowTime(before), "23:59");
  assert.equal(today(after), "2026-12-06");
  assert.equal(nowTime(after), "00:00");
});

test("subgroups keep the teacher choice through room and ordering changes and isolate groups", () => {
  const group = "8СА", split = splitOf(english);
  saveSplit(group,split.family,english.variants[1]);
  assert.deepEqual(JSON.parse(localStorage.getItem("mgmk.split.123.8СА." + split.family)),
    {subject:"ИН.ЯЗЫК",teacher:"Сидорова В.В.",subgroup:null});
  const reordered = {...english,teacher:"Сидорова В В",room:"225",variants:[english,english.variants[0]]};
  assert.equal(lessonView(reordered,group).own.room,"225");
  const changed = {...english,variants:[english.variants[0],{...english.variants[1],teacher:"Николаева А.А."}]};
  assert.equal(lessonView(changed,group).own,null);
  assert.equal(lessonView(changed,group).variants.length,3);
  assert.equal(lessonView(english,"9СА").choice,null);
  assert.equal(lessonView(english,group).own.room,"244");
  saveSplit(group,split.family,"all");
  assert.equal(lessonView(english,group).choice.all,true);
  saveSplit(group,split.family,null);
  assert.equal(lessonView(english,group).choice,null);
  assert.equal(splitOf({...english,variants:[{...english,room:"220"}]}),null);
});

test("number and unique subject are subgroup fallbacks when the teacher is replaced", () => {
  const lesson = {...english,variants:[{...english.variants[0],subgroup:"2"},{...english.variants[1],subject:"Немецкий"}]};
  const split = splitOf(lesson);
  assert.equal(resolveSplit(split,{teacher:"Другой А.А.",subject:"ИН.ЯЗЫК",subgroup:"2"}).room,"220");
  assert.equal(resolveSplit(split,{teacher:"Другой А.А.",subject:"Немецкий"}).room,"244");
});

test("homework suggests only started classes and the previous study day, using the chosen subgroup", () => {
  const group = "21МД";
  const chemistry = {...english,number:2,subject:"Химия",start:"10:00",variants:[{subject:"Физика",teacher:"Петрова Б.Б."}]};
  saveSplit(group,splitOf(chemistry).family,chemistry.variants[0]);
  const lesson = (subject,start) => ({...english,subject,start,variants:[]});
  const subjects = ["ИН.ЯЗЫК","Физика","Химия","История","Информатика"].map((label,key)=>({label,key}));
  const data = {group:{id:group},subjects,week:{days:[
    {date:"2026-12-03",events:[lesson("Химия","08:15")]},
    {date:"2026-12-04",events:[lesson("История","08:15")]},
    {date:"2026-12-05",events:[english,chemistry,lesson("Информатика","11:30")]},
  ]}};
  assert.deepEqual([...recentSubjects(data,"2026-12-05","10:00").keys()],[1,0,3]);
  assert.deepEqual([...recentSubjects(data,"2026-12-05","08:00").keys()],[3]);
});

test("vocational groups share one heading and the K suffix stays with its specialty", () => {
  assert.deepEqual(["8-Сба","9Са","3Ст","12МДК","23ТМ"].map(specialtyCode),["С","С","С","МД","ТМ"]);
});

test("a blank first room stays unknown in both Thursday sources even when the next room is known", async () => {
  const { lessonRoom } = await import("../miniapp/app/model.js");
  const { plannedDay } = await import("../src/personal/week.js");
  const plan = { effectiveFrom: "2026-09-01", days: { thursday: { hours: [],
    lessons: [[1, "ФИЗИКА", ""], [2, "Физическая культура и здоровье", "СЗ"]] } } };
  const [first, second] = plannedDay(plan, "2026-12-17").lessons;
  const previous = state.lang;
  try {
    state.lang = "ru";
    assert.equal(lessonRoom(first.variants[0]), "Кабинет не указан");
    assert.equal(lessonRoom(second.variants[0]), words().gym);
    assert.equal(lessonRoom({ subject: "ФИЗКУЛЬТУРА", room: "" }), "Спортзал не указан");
    assert.equal(lessonRoom({ subject: "ФИЗИКА", room: "123" }), "каб. 123");
    state.lang = "en";
    assert.equal(lessonRoom(first.variants[0]), "Room not specified");
  } finally { state.lang = previous; }
});
