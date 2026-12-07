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
  append(...children) { this.children.push(...children); }
  prepend(...children) { this.children.unshift(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, callback) { this[name] = callback; }
  querySelector(selector) {
    const [, number] = selector.match(/^\[data-lesson="(\d+)"\]$/);
    return this.findAll(child => String(child.dataset.lesson) === number)[0];
  }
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
    export {renderLegal} from "./miniapp/app/screens/profile.js";
    export {AUTHOR_CONTACT} from "./miniapp/app/legal.js";
    export {state,toggleDemo} from "./miniapp/app/model.js";
  `, resolveDir: process.cwd() },
  bundle: true, write: false, format: "esm",
  plugins: [{ name: "day-renderer", setup(builder) {
    builder.onResolve({ filter: /^(\.\.\/(nav|app)|\.\/(study|find))\.js$/ }, args => ({ path: args.path, namespace: "stub" }));
    builder.onLoad({ filter: /.*/, namespace: "stub" }, args => ({ contents: args.path === "./study.js"
      ? "export function openTask() {}"
      : args.path === "./find.js" ? "export function groupPicker() {}"
      : args.path === "../app.js" ? "export function act() {} export function eraseAccount() {}"
      : "export const lowMotion=()=>true; export function closeSheet() {} export function invalidateRoot() {} export function Sheet() {} export function back() {} export function push() {}",
    }));
  } }],
});
const { schedule, DayPager, state, toggleDemo, renderLegal, AUTHOR_CONTACT } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));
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
  assert.deepEqual(view.children, ["day-title", "week-strip", "now", "day-pager"].map(name => byClass(view, name)[0]));
  const active = byClass(view, "active")[0];
  assert.equal(String(active.dataset.lesson), "2");
  assert.match(active.text, /209:1009:55Производственное обучениекаб\. 305 · Иванов И\.И\./u);
  assert.match(byClass(view, "now")[0].text, /Производственное обучение/u);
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
  assert.deepEqual(render().children.map(child => child.text ?? child), ["Через", " ", "7 мин"]);
});

test("demo lessons and practice are local, roll over and restore the original timetable", t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-05T06:20:00Z") });
  const fetch = t.mock.method(globalThis, "fetch", () => { throw Error("The demo must never request the server"); });
  const date = "2026-12-05", monday = "2026-12-07";
  const days = [day(date, [lesson(1, "09:00", "10:00")]), day(monday, [lesson(2, "10:00", "10:45")])];
  const original = JSON.stringify(days);
  state.data = { group: { id: "8СА" }, homework: [], week: { days } };
  state.lang = "ru";
  const render = () => { const parent = new Element("main"); schedule(parent); return parent; };
  assert.equal(toggleDemo(), true);
  let view = render();
  const now = byClass(view, "now")[0], active = byClass(view, "active")[0];
  assert.match(now.text, /Технология машиностроения/u);
  assert.match(active.text, /каб\. 301 · проверка/u);
  assert.equal(byClass(active, "num")[0].text, "2");
  assert.equal(String(active.dataset.lesson), "2");
  let scrollOptions;
  active.scrollIntoView = options => { scrollOptions = options; };
  now.click();
  assert.deepEqual(scrollOptions, { block: "center", behavior: "instant" });
  assert.match(byClass(view, "lunch")[0].text, /30 мин/u);
  assert.match(byClass(view, "now-next")[0].text, /История Беларуси/u);
  t.mock.timers.setTime(Date.parse("2026-12-05T06:45:00Z"));
  assert.equal(byClass(byClass(render(), "active")[0], "when")[0].children[1].text, "09:45");
  for (const [today, tomorrow, weekday] of [
    ["2026-12-05", monday, "monday"], ["2026-12-09", "2026-12-10", "thursday"], ["2026-12-11", "2026-12-12", "saturday"],
  ]) {
    t.mock.timers.setTime(Date.parse(today + "T06:45:00Z"));
    const practice = DayPager(days, { date: tomorrow }, { own: true, demo: true });
    const rows = byClass(practice, "lesson");
    const expected = bells[weekday].filter(event => event.type === "lesson").slice(0, 4);
    assert.deepEqual(rows.map(row => byClass(row, "when")[0].children.map(child => child.text)),
      expected.map(({ number, start, end }) => [String(number), start, end]));
    assert.ok(rows.every(row => byClass(row, "subject")[0].text === "Производственное обучение"
      && byClass(row, "meta")[0].text === "каб. мастерская · проверка"));
  }
  t.mock.timers.setTime(Date.parse("2026-12-05T06:45:00Z"));
  assert.doesNotMatch(DayPager(days, { date }, { own: true, heading: "8Са" }).text, /Технология машиностроения/u);
  assert.equal(toggleDemo(), false);
  view = render();
  assert.match(byClass(view, "now")[0].text, /Физика/u);
  assert.equal(JSON.stringify(days), original);
  assert.equal(fetch.mock.callCount(), 0);
});
