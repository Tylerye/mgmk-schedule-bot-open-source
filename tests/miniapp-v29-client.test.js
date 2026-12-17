import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import bells from "../config/bells.json" with { type: "json" };

class Element {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.dataset = {};
    this.style = { setProperty() {} };
    this.classList = { contains: name => this.className?.split(" ").includes(name), add: value => { this.className = ((this.className ?? "") + " " + value).trim(); }, remove: value => { this.className = (this.className ?? "").split(" ").filter(name => name && name !== value).join(" "); }, toggle() {} };
  }
  append(...children) { this.attach(children); this.children.push(...children); }
  prepend(...children) { this.attach(children); this.children.unshift(...children); }
  replaceChildren(...children) { this.attach(children); this.children = children; }
  attach(children) { for (const child of children) if (child instanceof Element) child.parent = this; }
  replaceWith(child) {
    child.parent = this.parent;
    this.parent.children[this.parent.children.indexOf(this)] = child;
  }
  focus() {}
  setAttribute(name, value) { this[name === "class" ? "className" : name] = value; }
  addEventListener(name, callback) { this[name] = callback; }
  querySelector(selector) {
    const [, number] = selector.match(/^\[data-lesson="(\d+)"\]$/);
    return this.findAll(child => String(child.dataset.lesson) === number)[0];
  }
  get firstChild() { return this.children[0]; }
  get lastChild() { return this.children.at(-1); }
  get text() { return (this.textContent ?? "") + this.children.map(child => child.text ?? child).join(""); }
  findAll(predicate) {
    return this.children.flatMap(child => child instanceof Element
      ? [...(predicate(child) ? [child] : []), ...child.findAll(predicate)] : []);
  }
}

globalThis.window = {};
globalThis.document = { body: new Element("body"), createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag) };
const values = new Map([["mgmk.hint.swipe", "1"]]);
globalThis.localStorage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };

// Keep the real Schedule, DayPager and renderers. Only stub navigation and
// opening the independent homework screen.
const bundle = await build({
  stdin: { contents: `
    export {loadPreview} from "./miniapp/app/preview.js";
    export {scenePref, snowPref} from "./miniapp/app/winter.js";
    export {assignmentDate} from "./miniapp/app/assignment-date.js";
    export {assignSheet, TeacherWelcome, TeacherEntry, teacherWeek, teacherGroups} from "./miniapp/app/screens/teacher.js";
    export {today} from "./miniapp/app/model.js";
    export {schedule} from "./miniapp/app/screens/schedule.js";
    export {DayPager} from "./miniapp/app/screens/day.js";
    export {ideasScreen} from "./miniapp/app/screens/ideas.js";
    export {profile, renderLegal} from "./miniapp/app/screens/profile.js";
    export {AUTHOR_CONTACT} from "./miniapp/app/legal.js";
    export {state} from "./miniapp/app/model.js";
  `, resolveDir: process.cwd() },
  bundle: true, write: false, format: "esm",
  plugins: [{ name: "day-renderer", setup(builder) {
    builder.onResolve({ filter: /^(\.\.\/(nav|app)|\.\/(study|find))\.js$/ }, args => ({ path: args.path, namespace: "stub" }));
    builder.onLoad({ filter: /.*/, namespace: "stub" }, args => ({ contents: args.path === "./study.js"
      ? "export function openTask() {} export function openTeacherTask() {} export function teacherTasks() { return []; }"
      : args.path === "./find.js" ? "export function groupPicker() {} export function chooseFirstGroup(groups) { globalThis.testGroups = groups; }"
      : args.path === "../app.js" ? "export function act() {} export function eraseAccount() {} export async function api(route, body) { return globalThis.wallApi?.(body) ?? { ok: true, ideas: [] }; } export function say(text) { globalThis.testNotice = text; } export function accept() {} export function acceptBootstrap() {} export function render() {} export function tabSet() { return []; } export function requestId() { return \"r\"; }"
      : "export const lowMotion=()=>true; export function closeSheet() {} export function hasOverlay() { return false; } export function currentTab() { return globalThis.testTab ?? 'schedule'; } export function redrawSheet() { redraw({ sheet: true }); } export function invalidateRoot() {} export function Sheet(_, draw) { globalThis.testSheet.paint = draw; draw(globalThis.testSheet); } export function dirty() {} export function back() {} export function push() {} export function switchTab() {} export function redraw(opts) { const sheet = globalThis.testSheet; if (opts?.sheet && sheet?.paint) { sheet.replaceChildren(); sheet.paint(sheet); } }",
    }));
  } }],
});
const { loadPreview, scenePref, snowPref, assignmentDate, assignSheet, TeacherWelcome, TeacherEntry, teacherWeek, teacherGroups, today, schedule, DayPager, state, profile, ideasScreen, renderLegal, AUTHOR_CONTACT } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));
const byClass = (node, name) => node.findAll(element => element.className?.split(" ").includes(name));
const lesson = (number, start, end, subject = "Физика") => ({ type: "lesson", number, start, end, subject, variants: [] });
const day = (date, events = [], extra = {}) => ({ date, source: "pdf", events, ...extra });

test("days with only notes use a lesson-style card and degraded notes keep the warning", () => {
  const date = "2026-12-07";
  const practice = day(date, [], { notes: ["Производственное обучение", "По подгруппам"] });
  const render = item => DayPager([item], { date }, {});
  const card = render(practice);
  const rows = byClass(card, "lesson");
  assert.equal(rows.length, 1);
  assert.equal(byClass(rows[0], "subject")[0].text, "Производственное обучение");
  assert.deepEqual(byClass(rows[0], "meta").map(note => note.text), ["По подгруппам"]);
  assert.equal(byClass(rows[0], "when").length, 0);
  assert.doesNotMatch(card.text, /Весь день|Пар нет/u);
  assert.equal(byClass(card, "banner").length + byClass(card, "empty").length, 0);
  const degraded = render({ ...practice, degraded: true, pdfUrl: "https://example.invalid/day.pdf" });
  assert.equal(byClass(degraded, "lesson").length, 0);
  assert.equal(byClass(degraded, "banner").length, 1);
});

test("published practice uses the same current lesson card and metadata as other pairs", t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-07T06:25:00Z") });
  const date = "2026-12-07";
  const event = { ...lesson(2, "09:10", "09:55", "Производственное обучение"), room: "305", teacher: "Иванов ИИ" };
  state.data = { group: { id: "8СА" }, homework: [] };
  state.lang = "ru";
  const view = DayPager([day(date, [event])], { date }, { own: true });
  assert.deepEqual(view.children, ["day-title", "week-strip", "day-pager"].map(name => byClass(view, name)[0]));
  // Today's card is the top of today's page, so a swipe carries it away.
  assert.equal(byClass(view, "day-list")[0].children[0], byClass(view, "now")[0]);
  const active = byClass(view, "active")[0];
  assert.equal(String(active.dataset.lesson), "2");
  assert.match(active.text, /209:1009:55Производственное обучениекаб\. 305 · Иванов И\.И\./u);
  assert.match(byClass(view, "now")[0].text, /Производственное обучение/u);
});

test("the day swipe previews the new week and restores selection on cancel", t => {
  t.mock.method(globalThis, "setTimeout", () => {});
  const saturday = "2026-12-12", monday = "2026-12-14";
  const cursor = { date: saturday };
  state.lang = "ru";
  const view = DayPager([day(saturday), day(monday)], cursor);
  const selected = () => byClass(view, "day-cell").find(cell => cell["aria-pressed"] === "true").dataset.date;
  const pointer = x => ({ isPrimary: true, clientX: x, clientY: 100, target: { closest: () => null } });
  globalThis.innerWidth = 390;
  try {
    view.onpointerdown(pointer(200));
    view.onpointermove(pointer(170));
    assert.equal(selected(), saturday);
    view.onpointermove(pointer(100));
    assert.equal(selected(), monday);
    assert.match(byClass(view, "day-title")[0].text, /понедельник/iu);
    assert.equal(cursor.date, saturday);
    view.onpointercancel();
    assert.equal(selected(), saturday);
    view.onpointerdown(pointer(200));
    view.onpointermove(pointer(100));
    view.onpointerup();
    assert.equal(cursor.date, monday);
    assert.equal(selected(), monday);
  } finally { delete globalThis.innerWidth; }
});

test("legal cards split policy lines only and keep the author's Telegram button", () => {
  state.lang = "ru";
  const policy = new Element("fragment"), terms = new Element("fragment");
  renderLegal(policy, "privacy");
  renderLegal(terms, "terms");
  const [first] = byClass(policy, "doc-line");
  assert.deepEqual(first.children.map(child => [child.tagName, child.text]), [
    ["b", "Telegram ID, группа, язык и настройки"], ["small", "для расписания и уведомлений"],
  ]);
  const contact = byClass(policy, "inline-link")[0];
  assert.equal(contact.tagName, "button");
  assert.equal(contact.text, "@" + AUTHOR_CONTACT);
  const line = byClass(terms, "doc-line").at(-1);
  assert.match(line.text, / — /u);
  assert.deepEqual(line.findAll(el => el.tagName === "b" || el.tagName === "small"), []);
});

test("lesson and combined slot display only positive pair numbers", () => {
  const date = "2026-12-07";
  const events = [lesson(1, "08:00", "08:45"), lesson(1, "08:00", "08:45"), lesson(0, "09:00", "09:45")];
  const view = DayPager([day(date, events)], { date }, { view: "room" });
  assert.deepEqual(byClass(view, "when").map(node => node.children.map(child => child.tagName)), [["b", "time", "time"], ["time", "time"]]);
  assert.equal(byClass(view, "slot-time").length, 0);
});

test("Now highlights the duration on either side of the localized words", t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-07T06:25:00Z") });
  const date = "2026-12-07";
  const current = day(date, [lesson(1, "09:00", "09:45"), lesson(2, "09:55", "10:40")]);
  state.data = { group: { id: "8СА" }, homework: [] };
  const render = () => byClass(DayPager([current], { date }, { own: true }), "now-time")[0];
  state.lang = "ru";
  assert.deepEqual(render().children.map(child => child.text ?? child), ["Осталось", " ", "20 мин"]);
  state.lang = "en";
  assert.deepEqual(render().children.map(child => child.text ?? child), ["20 min", " ", "left"]);
  t.mock.timers.setTime(Date.parse("2026-12-07T06:48:00Z"));
  state.lang = "ru";
  // During a break the countdown is the time left of the break, not "in 7 min".
  assert.deepEqual(render().children.map(child => child.text ?? child), ["Осталось", " ", "7 мин"]);
});

test("Now treats the information hour as its own event and names the break before it", t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-10T07:55:00Z") });
  const date = "2026-12-10";
  const hour = { type: "break", start: "11:00", end: "11:20", subject: "Информационный час" };
  const current = day(date, [lesson(3, "10:05", "10:50", "История Беларуси"), { type: "break", start: "10:50", end: "11:00" }, hour,
    { type: "lunch", start: "11:20", end: "11:40" }, lesson(4, "11:40", "12:25", "Биология")]);
  state.data = { group: { id: "8СА" }, homework: [] };
  state.lang = "ru";
  const card = () => byClass(DayPager([current], { date }, { own: true }), "now")[0];
  // 10:55: a break, and the information hour comes next.
  assert.equal(byClass(card(), "now-label")[0].text, "Сейчас перемена");
  assert.match(card().text, /Осталось 5 мин/u);
  assert.match(card().text, /Дальше · 11:00Информационный час/u);
  // 11:12: the information hour is running, biology is next.
  t.mock.timers.setTime(Date.parse("2026-12-10T08:12:00Z"));
  assert.equal(byClass(card(), "now-label")[0].text, "Сейчас");
  assert.match(card().text, /Осталось 8 мин/u);
  assert.match(card().text, /Информационный час/u);
  assert.match(byClass(card(), "now-next")[0].text, /Биология · 11:40/u);
  // 11:30: lunch before biology.
  t.mock.timers.setTime(Date.parse("2026-12-10T08:30:00Z"));
  assert.equal(byClass(card(), "now-label")[0].text, "Сейчас обед");
  assert.match(card().text, /Дальше · 11:40Биология/u);
});

test("past classes collapse only today at the precise end, and reopen with their homework", t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-07T06:44:59Z") });
  t.after(() => localStorage.removeItem("mgmk.hidePast"));
  const date = "2026-12-07", cursor = { date };
  const events = [lesson(1, "09:00", "09:45"), lesson(2, "09:55", "10:40", "Алгебра")];
  const draw = () => DayPager([day(cursor.date, events)], cursor, { own: true });
  state.data = { group: { id: "8СА" }, homework: [{ id: 1, subject: "Физика", date, text: "№1" }] };
  localStorage.setItem("mgmk.hidePast", "1");
  assert.equal(byClass(draw(), "past-toggle").length, 0);
  t.mock.timers.setTime(Date.parse("2026-12-07T06:45:00Z"));
  localStorage.removeItem("mgmk.hidePast");
  assert.equal(byClass(draw(), "past-toggle").length, 0);
  localStorage.setItem("mgmk.hidePast", "1");
  const list = draw(), [toggle] = byClass(list, "past-toggle");
  assert.equal(toggle.text, "Прошла 1 пара");
  assert.equal(byClass(list, "lesson")[0].hidden, true);
  assert.ok(!byClass(list, "lesson")[1].hidden);
  assert.equal(byClass(list, "pause")[0].hidden, true);
  toggle.click();
  assert.equal(byClass(list, "pause")[0].hidden, false);
  assert.equal(byClass(list, "lesson")[0].hidden, false);
  assert.equal(byClass(list, "hw-link").length, 1);
  assert.equal(byClass(draw(), "past-toggle")[0]["aria-expanded"], "true");
  toggle.click();
  t.mock.timers.setTime(Date.parse("2026-12-07T06:55:00Z"));
  assert.equal(byClass(draw(), "pause")[0].hidden, true);
  for (const d of ["2026-12-06", "2026-12-08"]) {
    cursor.date = d;
    assert.equal(byClass(draw(), "past-toggle").length, 0);
  }
});

test("a lesson mark from the PDF shows next to the subject", () => {
  const date = "2026-12-10";
  const view = DayPager([day(date, [{ ...lesson(1, "08:15", "09:00"), notes: ["ЛР"] }])], { date }, {});
  assert.deepEqual(byClass(view, "lesson-mark").map(node => node.text), ["ЛР"]);
});

test("the schedule has no owner test mode and the guide renders like the policy", t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-05T06:20:00Z") });
  localStorage.setItem("mgmk.demo.now", "1");
  const date = "2026-12-05";
  state.data = { group: { id: "8СА" }, homework: [], week: { days: [day(date, [lesson(1, "09:00", "10:00")])] } };
  state.lang = "ru";
  const parent = new Element("main");
  schedule(parent);
  assert.match(byClass(parent, "now")[0].text, /Физика/u);
  assert.doesNotMatch(parent.text, /Технология машиностроения|проверка/u);
  const guide = new Element("main");
  renderLegal(guide, "guide");
  assert.match(guide.text, /Как пользоваться/u);
  assert.equal(byClass(guide, "legal-card").length, 4);
  assert.ok(byClass(guide, "doc-line").every(line => line.children[0]?.tagName === "b"));
});

test("feedback and app documents have separate, ordered cards in both languages", () => {
  for (const lang of ["ru", "en"]) {
    state.lang = lang;
    state.data = { group: { label: "A" }, settings: {}, ideas: true };
    const screen = new Element("article");
    profile(screen);
    const cards = byClass(screen, "card");
    assert.deepEqual(cards.map(card => byClass(card, "row-label").length), [2, 3, 4]);
    assert.deepEqual(byClass(screen, "section-title").map(el => el.text), lang === "ru"
      ? ["Обратная связь", "О приложении"] : ["Feedback", "About the app"]);
    assert.deepEqual(byClass(cards[1], "row-value").map(el => el.text), lang === "ru"
      ? ["предложить или поддержать", "вопрос или ошибка"] : ["suggest or vote", "question or bug"]);
    if (lang === "ru") assert.deepEqual(byClass(screen, "row-label").map(el => el.text),
      ["Группа", "Настройки", "Идеи для бота", "Отзывы", "Написать автору", "Что нового", "Как пользоваться", "Политика", "Условия использования"]);
  }
  state.lang = "ru";
});

test("idea filters count zeroes, remember selection locally and follow new and moved ideas", async t => {
  const realNow = Date.now;
  let clock = realNow(), calls = 0, items = [];
  Date.now = () => clock;
  t.after(() => { Date.now = realNow; state.lang = "ru"; delete globalThis.wallApi; delete globalThis.testSheet; });
  globalThis.wallApi = body => {
    calls++;
    if (body.op === "add") items.push({ id: 8, text: body.text, status: "open", votes: 0 });
    if (body.op === "status") items.find(item => item.id === body.id).status = body.status;
    return { ok: true, owner: true, ideas: structuredClone(items) };
  };
  let screen;
  const nodes = name => byClass(screen, name);
  const tabs = () => nodes("seg-item");
  const counts = () => nodes("seg-count").map(el => el.text);
  const selected = () => tabs().findIndex(el => el["aria-pressed"] === "true");
  async function render(lang) {
    state.lang = lang;
    clock += 31000;
    screen = new Element("article");
    ideasScreen(screen);
    await new Promise(resolve => setImmediate(resolve));
  }
  await render("ru");
  assert.equal(selected(), 0);
  assert.deepEqual(tabs().map(el => el.children[0].text), ["Новые", "В работе", "Готово"]);
  assert.deepEqual(counts(), ["0", "0", "0"]);
  assert.equal(nodes("idea-summary").length, 0);
  for (const [lang, labels] of [
    ["ru", ["Новых идей пока нет — предложи свою", "Сейчас ничего не в разработке", "Пока ничего не выполнено"]],
    ["en", ["No new ideas yet — suggest yours", "Nothing in development right now", "Nothing completed yet"]],
  ]) {
    if (lang === "en") await render(lang);
    const before = calls;
    for (const [i, label] of labels.entries()) {
      tabs()[i].click();
      assert.equal(nodes("empty")[0].text, label);
    }
    assert.equal(calls, before);
  }
  items = ["done", "done", "planned"].map((status, id) => ({ status, id, votes: id + 2, voted: id === 0, text: "Idea " + id }));
  await render("ru");
  assert.equal(selected(), 2);
  assert.deepEqual(counts(), ["0", "1", "2"]);
  assert.deepEqual(nodes("idea-vote").map(el => el.disabled), [true, true]);
  assert.equal(nodes("idea-more").length, 2);
  assert.equal(nodes("idea-compose").length, 0);
  nodes("idea-start")[0].click();
  const [field] = screen.findAll(el => el.tagName === "textarea");
  assert.equal(nodes("idea-compose").length, 1);
  assert.equal(nodes("idea-wall")[0].hidden, true);
  field.value = "New idea";
  field.oninput();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await nodes("idea-send")[0].click();
  assert.equal(nodes("idea-wall")[0].hidden, false);
  assert.equal(selected(), 0);
  assert.deepEqual(counts(), ["1", "1", "2"]);
  assert.equal(nodes("idea-text")[0].text, "New idea");
  nodes("idea-start")[0].click();
  assert.equal(field.disabled, false);
  assert.equal(field.value, "");
  globalThis.testSheet = new Element("div");
  nodes("idea-more")[0].click();
  await byClass(globalThis.testSheet, "option").find(el => el.text === "В работе").click();
  assert.equal(selected(), 1);
  assert.deepEqual(counts(), ["0", "2", "2"]);
  assert.deepEqual(nodes("idea-text").map(el => el.text), ["Idea 2", "New idea"]);
  assert.deepEqual(nodes("idea-vote").map(el => el.disabled), [false, false]);
});

test("assignment dates: seven chips, Monday grid, month boundary, inclusive day 30 and markers", () => {
  state.lang = "ru";
  let selected = null;
  const picker = assignmentDate("2026-12-14", "2026-12-14", ["2026-12-16", "2027-01-13"], value => { selected = value; });
  const week = () => byClass(picker, "due-week")[0].children;
  assert.equal(week().length, 8);
  assert.deepEqual(week().slice(0, 3).map(el => el.text), ["Сегодня", "Завтра", "ср, 16 дек"]);
  assert.match(week()[2].className, /has-class/u);
  week()[1].click();
  assert.equal(selected, "2026-12-15");
  week()[7].click();
  const grid = () => byClass(picker, "due-grid")[0];
  assert.deepEqual(grid().children.slice(0, 7).map(el => el.text), ["Пн","Вт","Ср","Чт","Пт","Сб","Вс"]);
  assert.equal(grid().children[8].dataset.date, "2026-12-01");
  const find = value => grid().findAll(el => el.dataset.date === value)[0];
  assert.equal(find("2026-12-13").disabled, true);
  assert.equal(find("2026-12-14").disabled, false);
  assert.equal(byClass(picker, "due-prev")[0].disabled, true);
  byClass(picker, "due-next")[0].click();
  assert.equal(byClass(picker, "due-next")[0].disabled, true);
  assert.equal(find("2027-01-14").disabled, true);
  assert.match(find("2027-01-13").className, /has-class/u);
  find("2027-01-13").click();
  assert.equal(selected, "2027-01-13");
  assert.equal(grid(), undefined);
  assert.equal(week()[7]["aria-pressed"], "true");
});

test("curator assignment keeps its textarea and last primary button and explains HTTP errors", async t => {
  const prior = state.data;
  state.lang = "ru";
  state.data = { preview: true, teacher: { status: "approved", key: "test|aa", curator: "8Са" } };
  globalThis.testSheet = new Element("div");
  let failure = { status: 400, reason: "lesson" };
  globalThis.wallApi = body => {
    if (body.op === "options") return { lessons: [{ group: "8Са", subject: "ПРОИЗВ.ОБУЧ", date: today(), start: "09:00" }] };
    if (body.op === "add") {
      assert.equal(body.group, "8Са");
      assert.equal(body.subject, "ПРОИЗВ.ОБУЧ");
      assert.equal(body.date, today());
      throw failure;
    }
    return { days: [] };
  };
  t.after(() => { state.data = prior; delete globalThis.wallApi; delete globalThis.testSheet; });
  teacherWeek();
  await new Promise(resolve => setImmediate(resolve));
  const opening = assignSheet();
  const sheet = globalThis.testSheet;
  assert.equal(sheet.text, "");
  await opening;
  assert.match(sheet.text, /Производственное обучение/u);
  assert.doesNotMatch(sheet.text, /Студенты группы увидят/u);
  const field = sheet.findAll(el => el.tagName === "textarea")[0];
  const send = byClass(sheet, "primary")[0];
  field.value = "№ 1";
  field.input();
  byClass(sheet, "due-other")[0].click();
  byClass(sheet, "due-week")[0].children[0].click();
  assert.equal(field.value, "№ 1");
  assert.equal(sheet.lastChild, send);
  assert.equal(send.text, "Выдать группе");
  await send.click();
  assert.match(byClass(sheet, "assign-error")[0].text, /предмет/u);
  failure = { status: 400, reason: "date" };
  await send.click();
  assert.match(byClass(sheet, "assign-error")[0].text, /срок/u);
  failure = { status: 504 };
  await send.click();
  assert.equal(byClass(sheet, "assign-error")[0].text, "Не получилось (код 504)");
  failure = { name: "TimeoutError" };
  await send.click();
  assert.match(byClass(sheet, "assign-error")[0].text, /30 секунд/u);
});

test("each assignment opens with fresh options, no week or curator fallback on HTTP failure or empty options", async t => {
  const prior = state.data;
  state.lang = "ru";
  state.data = { preview: true, teacher: { status: "approved", key: "fresh|aa", curator: "8Са" } };
  t.after(() => { state.data = prior; delete globalThis.wallApi; delete globalThis.testSheet; });
  let calls = 0;
  const tick = () => new Promise(resolve => setImmediate(resolve));
  globalThis.wallApi = body => {
    if (body.op !== "options") return { days: [{ date: today(), events: [
      { type: "lesson", start: "08:15", groups: ["8Са"], subject: "ПРОИЗВ.ОБУЧ" }] }] };
    calls++;
    if (calls === 1) throw { status: 503 };
    if (calls === 2) return { lessons: [] };
    return { lessons: [{ group: "9Са", subject: "Физика", date: today(), start: "10:00" }] };
  };
  teacherWeek();
  await tick();
  assert.equal(calls, 0);
  assert.equal(teacherWeek().days[0].events[0].subject, "ПРОИЗВ.ОБУЧ");
  const open = async () => {
    const sheet = globalThis.testSheet = new Element("div");
    const opening = assignSheet({ group: "8Са" });
    assert.equal(sheet.text, "");
    await opening;
    return sheet;
  };
  const failed = await open();
  assert.equal(failed.text, "");
  assert.match(globalThis.testNotice, /загрузить расписание/u);
  delete globalThis.testNotice;
  assert.doesNotMatch(failed.text, /ПРОИЗВ|Выдать группе/u);
  const empty = await open();
  assert.match(empty.text, /нет доступных занятий/u);
  assert.doesNotMatch(empty.text, /ПРОИЗВ|Выдать группе/u);
  const sheet = await open();
  assert.match(sheet.text, /8Са.*9Са.*нет доступных занятий/u);
  assert.equal(byClass(sheet, "primary").length, 0);
  byClass(sheet, "assign-chips")[0].children[1].click();
  assert.match(sheet.text, /Физика/u);
  assert.equal(byClass(sheet, "primary").length, 1);
  await open();
  assert.equal(calls, 4);
});

test("teachers start with medium snow and a changing scene and keep earlier choices", async t => {
  const before = state.data;
  t.after(() => {
    state.data = before;
    localStorage.removeItem("mgmk.snow");
    localStorage.removeItem("mgmk.sceneChoice");
  });
  await loadPreview();
  state.data = { teacher: { status: "approved" } };
  assert.equal(snowPref(), 2);
  assert.equal(scenePref(), "auto");
  state.data.teacher.status = "pending";
  localStorage.setItem("mgmk.snow", "0");
  localStorage.setItem("mgmk.sceneChoice", "house");
  state.data.teacher.status = "approved";
  assert.equal(snowPref(), 0);
  assert.equal(scenePref(), "house");
});

test("winter profile counts taps in lite mode without animation and leaves teachers alone", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.UTC(2026, 11, 15) });
  await loadPreview();
  document.body.classList.add("lite");
  t.after(() => document.body.classList.remove("lite"));
  state.data = { preview: true, group: { label: "A" }, settings: {}, ideas: true };
  for (const lang of ["ru", "en"]) {
    state.lang = lang;
    const screen = new Element("article");
    profile(screen);
    assert.equal(byClass(screen, "row-icon").length, 9);
    const [owl] = byClass(screen, "owl-tap"), [reply] = byClass(screen, "owl-reply");
    owl.click();
    assert.match(reply.lastChild.text, /2|Two/);
    owl.click();
    assert.match(reply.lastChild.text, /Еще один|One more/);
    owl.click();
    assert.equal(reply.textContent, lang === "ru" ? "Загадай желание!" : "Make a wish!");
    t.mock.timers.tick(2500);
    assert.equal(reply.textContent, "");
  }
  state.data.teacher = { status: "approved", label: "Teacher" };
  const teacher = new Element("article");
  profile(teacher);
  assert.equal(byClass(teacher, "owl-tap").length, 0);
  assert.equal(byClass(teacher, "row-icon").length, 8);
});

test("teacher rejection expires one minute after first display across screens and launches", async t => {
  t.mock.timers.enable({ apis: ["Date","setTimeout"], now: 1000000 });
  const original = state.data;
  t.after(() => { state.data = original; values.delete("mgmk.teacher.notice."); });
  const teacher = { status:"rejected", retryVersion:"first", label:"Test", retryAfter:1600000 };
  state.data = { preview:true, teacher };
  const profileBox = new Element("article"), welcome = new Element("section");
  profileBox.append(TeacherEntry());
  assert.equal(byClass(profileBox, "teacher-rejected").length, 1);
  t.mock.timers.tick(45000);
  const reopened = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64") + "#reopen");
  reopened.TeacherWelcome(welcome, teacher, []);
  t.mock.timers.tick(14999);
  assert.equal(byClass(welcome, "teacher-rejected").length, 1);
  t.mock.timers.tick(1);
  assert.equal(byClass(welcome, "role-card").length, 2);
  assert.equal(byClass(profileBox, "teacher-rejected").length, 0);
  assert.equal(profileBox.firstChild.tagName, "button");
  assert.equal(TeacherEntry().tagName, "button");
  state.data.teacher = { ...teacher, retryVersion:"second" };
  assert.match(TeacherEntry().className, /teacher-rejected/);
});

test("the student role opens the enrollment catalog supplied by the signed bootstrap", () => {
  const parent = new Element("section"), groups = [{ id: "8СА", label: "8Са" }];
  TeacherWelcome(parent, null, groups);
  const roles = byClass(parent, "role-card");
  assert.equal(roles.length, 2);
  roles[0].click();
  assert.equal(globalThis.testGroups, groups);
  delete globalThis.testGroups;
});

test("a teacher without a curator group has no preselected class or curator badge", async t => {
  const prior = state.data;
  state.data = { preview: true, teacher: { status: "approved", key: "no-curator", curator: null } };
  t.after(() => { state.data = prior; delete globalThis.wallApi; });
  globalThis.wallApi = body => body.op === "list"
    ? { items: [{ group: "8Са", subject: "Физика", text: "№ 1", date: today() }] }
    : { days: [{ date: today(), events: [{ type: "lesson", groups: ["8Са"] }] }] };
  teacherGroups(new Element("div"));
  await new Promise(resolve => setImmediate(resolve));
  const root = new Element("div");
  teacherGroups(root);
  assert.match(root.text, /№ 1/u);
  assert.equal(byClass(root, "group-switch")[0].firstChild["aria-pressed"], "false");
  assert.equal(byClass(root, "mine").length + byClass(root, "curator-hours").length, 0);
  const chip = page => byClass(page, "group-switch")[0].firstChild;
  chip(root).click();
  const selected = new Element("div");
  teacherGroups(selected);
  assert.equal(chip(selected)["aria-pressed"], "true");
  chip(selected).click();
  const all = new Element("div");
  teacherGroups(all);
  assert.equal(chip(all)["aria-pressed"], "false");
});

test("curator date picker limits hours, keeps room and sends only the selected class details", async t => {
  const prior = state.data;
  t.after(() => { state.data = prior; delete globalThis.wallApi; delete globalThis.testSheet; });
  state.lang = "ru";
  state.data = { preview: true, teacher: { status: "approved", key: "tutor|aa", curator: "8Са" } };
  const date = new Date(Date.parse(today()) + 86400000).toISOString().slice(0, 10);
  let payload;
  globalThis.wallApi = body => {
    if (body.op === "options") return { lessons: [
      { group: "8Са", subject: "Кураторский час", hour: "curator_hour", date, start: "14:35" },
      { group: "9Са", subject: "Физика", date, start: "10:00" },
    ] };
    payload = body;
    throw { status: 503 };
  };
  const sheet = globalThis.testSheet = new Element("div");
  await assignSheet({ group: "8Са" });
  assert.equal(byClass(sheet, "due-legend")[0].text, "— Есть занятие");
  const week = byClass(sheet, "due-week")[0];
  assert.equal(week.children[1].disabled, false);
  assert.equal(week.children[0].disabled, true);
  const room = byClass(sheet, "assign-room")[0];
  const text = sheet.findAll(el => el.tagName === "textarea")[0];
  room.value = "205"; room.input();
  text.value = "Сбор группы"; text.input();
  byClass(sheet, "due-other")[0].click();
  assert.equal(byClass(sheet, "assign-room")[0].value, "205");
  await byClass(sheet, "primary")[0].click();
  assert.deepEqual(payload, { op: "add", group: "8Са", subject: "Кураторский час", date, text: text.value, room: room.value });
  byClass(sheet, "assign-chips")[0].children[1].click();
  assert.equal(byClass(sheet, "assign-room").length, 0);
  assert.doesNotMatch(sheet.text, /Кураторский час/u);
  await byClass(sheet, "primary")[0].click();
  assert.equal(payload.room, undefined);
});

test("late assignment options cannot reopen the previous group", async t => {
  const prior = state.data;
  t.after(() => {
    state.data = prior; state.teacherGroup = null;
    delete globalThis.wallApi; delete globalThis.testTab; delete globalThis.testSheet;
  });
  state.data = { preview: true, teacher: { status: "approved", key: "tutor|aa", curator: "8Са" } };
  globalThis.testTab = "groups";
  const sheet = globalThis.testSheet = new Element("div");
  globalThis.wallApi = () => ({ lessons: [{ group: "8Са", subject: "Физика", date: today(), start: "09:00" }] });
  for (const later of ["9Са", null]) {
    state.teacherGroup = "8Са";
    const opening = assignSheet({ group: state.teacherGroup });
    state.teacherGroup = later;
    await opening;
    assert.equal(sheet.text, "");
  }
});

test("teacher week revalidates saved data, coalesces, retries and crosses Saturday 16:30", async t => {
  const prior = state.data, key = "refresh|aa", tick = () => new Promise(resolve => setImmediate(resolve));
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-12T16:20:00+03:00") });
  t.after(() => { state.data = prior; delete globalThis.wallApi; values.delete("mgmk.teacher.week"); });
  state.data = { preview: true, teacher: { key, status: "approved" } };
  values.set("mgmk.teacher.week", JSON.stringify({ key, value: { fetched: today(), days: [day(today(), [], { source: "plan" })] } }));
  let calls = 0;
  globalThis.wallApi = () => {
    if (++calls === 2) throw Error("offline");
    return { days: [day(today(), [lesson(calls, "08:15", "09:00")])] };
  };
  assert.equal(teacherWeek().days[0].source, "plan");
  teacherWeek(); await tick();
  assert.equal(teacherWeek().days[0].source, "pdf");
  assert.equal(calls, 1);
  t.mock.timers.tick(301000);
  teacherWeek(); await tick();
  assert.equal(teacherWeek().days[0].events[0].number, 1);
  t.mock.timers.tick(31000);
  teacherWeek(); await tick();
  assert.equal(teacherWeek().days[0].events[0].number, 3);
  t.mock.timers.setTime(Date.parse("2026-12-12T16:30:00+03:00"));
  teacherWeek(); await tick();
  assert.equal(teacherWeek().days[0].events[0].number, 4);
});
