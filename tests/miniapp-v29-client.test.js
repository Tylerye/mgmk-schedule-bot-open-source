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
    this.classList = { add: value => { this.className = ((this.className ?? "") + " " + value).trim(); }, toggle() {} };
  }
  append(...children) { this.attach(children); this.children.push(...children); }
  prepend(...children) { this.attach(children); this.children.unshift(...children); }
  replaceChildren(...children) { this.attach(children); this.children = children; }
  attach(children) { for (const child of children) if (child instanceof Element) child.parent = this; }
  replaceWith(child) {
    child.parent = this.parent;
    this.parent.children[this.parent.children.indexOf(this)] = child;
  }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, callback) { this[name] = callback; }
  querySelector(selector) {
    const [, number] = selector.match(/^\[data-lesson="(\d+)"\]$/);
    return this.findAll(child => String(child.dataset.lesson) === number)[0];
  }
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
      ? "export function openTask() {}"
      : args.path === "./find.js" ? "export function groupPicker() {}"
      : args.path === "../app.js" ? "export function act() {} export function eraseAccount() {} export async function api(route, body) { return globalThis.wallApi?.(body) ?? { ok: true, ideas: [] }; } export function say() {}"
      : "export const lowMotion=()=>true; export function closeSheet() {} export function invalidateRoot() {} export function Sheet(_, draw) { draw(globalThis.testSheet); } export function back() {} export function push() {} export function switchTab() {}",
    }));
  } }],
});
const { schedule, DayPager, state, profile, ideasScreen, renderLegal, AUTHOR_CONTACT } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));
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
    assert.deepEqual(cards.map(card => byClass(card, "row-label").length), [2, 2, 3]);
    assert.deepEqual(byClass(screen, "section-title").map(el => el.text), lang === "ru"
      ? ["Обратная связь", "О приложении"] : ["Feedback", "About the app"]);
    assert.deepEqual(byClass(cards[1], "row-value").map(el => el.text), lang === "ru"
      ? ["предложить или проголосовать", "вопрос или ошибка"] : ["suggest or vote", "question or bug"]);
    if (lang === "ru") assert.deepEqual(byClass(screen, "row-label").map(el => el.text),
      ["Группа", "Настройки", "Идеи для бота", "Написать автору", "Как пользоваться", "Политика", "Условия использования"]);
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
  assert.deepEqual(tabs().map(el => el.children[0].text), ["Предложенные", "В разработке", "Выполнено"]);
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
  const [field] = screen.findAll(el => el.tagName === "textarea");
  field.value = "New idea";
  field.oninput();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await nodes("idea-send")[0].click();
  assert.equal(selected(), 0);
  assert.deepEqual(counts(), ["1", "1", "2"]);
  assert.equal(nodes("idea-text")[0].text, "New idea");
  globalThis.testSheet = new Element("div");
  nodes("idea-more")[0].click();
  await byClass(globalThis.testSheet, "option").find(el => el.text === "В разработке").click();
  assert.equal(selected(), 1);
  assert.deepEqual(counts(), ["0", "2", "2"]);
  assert.deepEqual(nodes("idea-text").map(el => el.text), ["Idea 2", "New idea"]);
  assert.deepEqual(nodes("idea-vote").map(el => el.disabled), [false, false]);
});
