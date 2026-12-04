import { state, words, webApp, fold, person, roomName } from "../model.js";
import { Banner, button, Chip, EmptyState, LargeTitle, ListRow, locked, make, searchBox, SectionHeader, Segmented } from "../ui.js";
import { back, closeSheet, invalidateRoot, push, Sheet } from "../nav.js";
import { act, api } from "../app.js";
import { DayPager } from "./day.js";

const kinds = ["group","teacher","room"];
const labels = () => ({ group:words().groups, teacher:words().teachers, room:words().rooms });
const display = (kind,item) => kind === "room" ? roomName(item.label) : kind === "teacher" ? person(item.label) : item.label;
let lists = new Map(), query = "", kind = "group";
export function clearDirectory() { lists = new Map(); }
function directory(key) {
  if (!lists.has(key)) {
    const cache = lists;
    cache.set(key, api("directory",{kind:key}).catch(error => { cache.delete(key); throw error; }));
  }
  return lists.get(key);
}
const savedKey = key => "mgmk.directory." + (webApp?.initDataUnsafe?.user?.id ?? "local") + "." + key;
function saved(key) {
  try {
    const items = JSON.parse(localStorage.getItem(savedKey(key)) || "[]");
    return items.filter(i => kinds.includes(i.kind) && typeof i.id === "string" && typeof i.label === "string");
  } catch { return []; }
}
function remember(key, items) {
  try { localStorage.setItem(savedKey(key), JSON.stringify(items)); } catch { /* Optional local history. */ }
  invalidateRoot("find");
}
function openDetail(key, item) {
  const match = other => other.kind === key && other.id === item.id;
  const record = {kind:key,id:item.id,label:item.label};
  remember("recent", [record,...saved("recent").filter(i => !match(i))].slice(0,5));
  const cursor = {};
  let result, error, painted;
  function paint(parent) {
    const tools = make("div",null,"detail-tools"), favorite = saved("favorites").some(match);
    const star = button(favorite ? "★" : "☆", "star", () => {
      const current = saved("favorites");
      remember("favorites", current.some(match) ? current.filter(i => !match(i)) : [record,...current]);
      const on = saved("favorites").some(match);
      star.textContent = on ? "★" : "☆"; star.setAttribute("aria-label", words()[on ? "unstar":"star"]);
      star.setAttribute("aria-pressed", String(on));
    });
    star.setAttribute("aria-label", words()[favorite ? "unstar":"star"]); star.setAttribute("aria-pressed", String(favorite));
    tools.append(button(words().back, "back", back),star);
    parent.append(tools);
    painted = make("div"); parent.append(painted); show();
  }
  function show() {
    if (!painted) return;
    if (error || !result) { painted.replaceChildren(EmptyState(words()[error || "loading"])); return; }
    const own = key === "group" && item.id === state.data?.group.id;
    painted.replaceChildren(DayPager(own ? state.data.week.days : result.days || [], cursor, {own,heading:display(key,item)}));
  }
  push(paint);
  api("directory",{kind:key,id:item.id,week:true}).then(value => { result = value; }, e => { error = e.status === 429 ? "busy" : "offline"; }).finally(show);
}
function GroupGrid(items, choose, selected) {
  const box = make("div"), groups = new Map();
  const visual = { A:"А", B:"В", C:"С", E:"Е", H:"Н", K:"К", M:"М", O:"О", P:"Р", T:"Т", X:"Х", Y:"У" };
  for (const item of items) {
    const label = item.label.normalize("NFKC").toUpperCase().replace(/[\s._-]+/gu,"").replace(/[ABCEHKMOPTXY]/gu,ch => visual[ch]);
    const suffix = /^\d+(\p{L}+)$/u.exec(label)?.[1] ?? "";
    const code = suffix.startsWith("С") ? "С" : suffix;
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code).push(item);
  }
  for (const key of [...groups.keys()].sort((a,b) => Number(a === "С") - Number(b === "С") || a.localeCompare(b,"ru"))) {
    const grid = make("div",null,"chip-grid");
    for (const item of groups.get(key).sort((a,b) => a.label.localeCompare(b.label,"ru",{numeric:true})))
      grid.append(locked(Chip(item.label, item.id === selected, () => choose(item))));
    const title = key === "С" ? words().trades : key === "МД" ? words().marketing : key || words().other;
    box.append(SectionHeader(title),grid);
  }
  return box;
}
function freeRooms(free) {
  const box = make("div"), w = words();
  box.append(SectionHeader(free.state === "lessons" ? w.freeNow : ["before","break"].includes(free.state) ? w.freeAt(free.at) : free.state === "after" ? w.classesOver : w.noClasses));
  const row = make("div",null,"free-list");
  for (const room of free.rooms) {
    const chip = button(roomName(room.label), "chip", () => openDetail("room",room));
    chip.append(make("small", room.until ? w.freeUntil(room.until) : w.freeAll)); row.append(chip);
  }
  if (free.preliminary) box.append(make("small",w.plan));
  box.append(row); return box;
}
function section(result, key, items, searching) {
  if (key === "group") return GroupGrid(items,i => openDetail(key,i));
  const section = make("div");
  if (key === "room" && result.free && !searching) section.append(freeRooms(result.free));
  const buckets = new Map();
  for (const item of items) {
    const group = key === "teacher" ? item.label[0] : /^([1-9])\d{2}/u.exec(item.id)?.[1] || "";
    if (!buckets.has(group)) buckets.set(group, []);
    buckets.get(group).push(item);
  }
  for (const [group, entries] of buckets) {
    section.append(SectionHeader(key === "teacher" ? group : group ? words().floor(group) : words().other));
    const list = make("div",null,key === "teacher" ? "results" : "chip-grid");
    for (const i of entries) list.append(button(display(key,i), key === "teacher" ? "list-row" : "chip", () => openDetail(key,i)));
    section.append(list);
  }
  return section;
}
function history(box, key) {
  const items = saved(key);
  if (!items.length) return;
  box.append(SectionHeader(words()[key]));
  const row = make("div",null,"free-list");
  for (const item of items) row.append(button(display(item.kind,item), "chip", () => openDetail(item.kind,item)));
  box.append(row);
}
export function find(parent) {
  const results = make("div"), filters = make("div");
  const input = searchBox(query, value => { query = value; void fill(); });
  let version = 0;
  async function fill() {
    const turn = ++version, term = fold(query), keys = term ? kinds : [kind];
    filters.replaceChildren(Segmented(kinds.map(k => [k,labels()[k]]),kind,k => { kind = k; void fill(); }));
    filters.hidden = Boolean(term);
    const list = make("div");
    if (!term) { history(list,"favorites"); history(list,"recent"); }
    results.replaceChildren(list);
    const message = EmptyState(words().loading); list.append(message);
    const values = await Promise.allSettled(keys.map(directory));
    if (turn !== version) return;
    message.remove();
    let count = 0;
    for (const [i,value] of values.entries()) {
      if (value.status === "rejected") { list.append(Banner(words()[value.reason.status === 429 ? "busy" : "offline"])); continue; }
      const key = keys[i], items = (value.value.items || []).filter(it => !term || fold(display(key,it)).includes(term) || fold(it.id).includes(term));
      if (term && !items.length) continue;
      if (term) list.append(SectionHeader(labels()[key]));
      list.append(section(value.value,key,items,Boolean(term))); count += items.length;
    }
    if (!count && values.every(v => v.status === "fulfilled")) list.append(EmptyState(words().nothingFound));
  }
  parent.append(LargeTitle(words().find),input,filters,results); void fill();
}
export function groupPicker() {
  let q = "";
  Sheet(words().choose,parent => {
    const box = make("div"), input = searchBox(q,value => { q = value; void fill(); });
    async function fill() {
      try {
        const list = await directory("group");
        box.replaceChildren(GroupGrid(list.items.filter(i => fold(i.label).includes(fold(q))), item => {
          void act({action:"group:" + item.id}, () => closeSheet(true));
        }, state.data.group.id));
      } catch (e) { box.replaceChildren(Banner(words()[e.status === 429 ? "busy" : "offline"])); }
    }
    parent.append(input,box);
    if (state.flash) parent.append(Banner(state.flash));
    void fill();
  });
}
