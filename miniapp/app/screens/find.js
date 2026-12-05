import { state, words, webApp, fold, person, roomName } from "../model.js";
import { Banner, button, Chip, confirmAction, EmptyState, LargeTitle, locked, make, searchBox, SectionHeader, Segmented } from "../ui.js";
import { back, closeSheet, invalidateRoot, push, Sheet } from "../nav.js";
import { act, api } from "../app.js";
import { DayPager } from "./day.js";
import { specialtyCode, specialtyLabel } from "../specialties.js";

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
  const recent = saved("recent").filter(i => !match(i));
  remember("recent", [record,...recent.filter(i => i.kind === key).slice(0,4),...recent.filter(i => i.kind !== key)]);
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
    const own = key === "group" && item.id === state.data?.group.id;
    if (!own && (error || !result)) { painted.replaceChildren(EmptyState(words()[error || "loading"])); return; }
    painted.replaceChildren(DayPager(own ? state.data.week.days : result.days || [], cursor, {own,heading:display(key,item)}));
  }
  push(paint);
  if (key !== "group" || item.id !== state.data.group.id)
    api("directory",{kind:key,id:item.id,week:true}).then(value => { result = value; }, e => { error = e.status === 429 ? "busy" : "offline"; }).finally(show);
}
function GroupGrid(items, choose, {selected, collapsed = false} = {}) {
  const box = make("div"), groups = new Map();
  for (const item of items) {
    const code = specialtyCode(item.label);
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code).push(item);
  }
  for (const key of [...groups.keys()].sort((a,b) => Number(a === "С") - Number(b === "С") || a.localeCompare(b,"ru"))) {
    const grid = make("div",null,"chip-grid");
    for (const item of groups.get(key).sort((a,b) => a.label.localeCompare(b.label,"ru",{numeric:true})))
      grid.append(locked(Chip(item.label, item.id === selected, () => choose(item))));
    const title = specialtyLabel(key,state.lang) || words().other;
    if (collapsed) {
      const details = make("details");
      details.append(make("summary", title, "section-title"), grid); box.append(details);
    } else box.append(SectionHeader(title),grid);
  }
  return box;
}
function freeRooms(free) {
  const box = make("div"), w = words();
  box.append(SectionHeader(free.state === "lessons" ? w.freeNow : ["before","break"].includes(free.state) ? w.freeAt(free.at) : free.state === "after" ? w.classesOver : w.noClasses));
  const row = make("div",null,"free-list");
  for (const room of free.rooms) {
    if (!isRoomNumber(room.label) && !/^СЗ/iu.test(room.label)) continue;
    const chip = button(roomName(room.label), "chip", () => openDetail("room",room));
    chip.append(make("small", room.until ? w.freeUntil(room.until) : w.freeAll)); row.append(chip);
  }
  if (free.preliminary) box.append(make("small",w.plan));
  box.append(row); return row.childElementCount ? box : null;
}
const isRoomNumber = label => /^\d{1,3}[а-яa-z]?$/iu.test(label.trim());
export const floorOf = label => isRoomNumber(label) ? /^([1-9])\d{2}[а-яa-z]?$/iu.exec(label.trim())?.[1] ?? "" : "";
function section(result, key, items, searching) {
  if (key === "group") return GroupGrid(items,i => openDetail(key,i));
  const section = make("div");
  if (key === "room" && result.free && !searching && !["after","empty"].includes(result.free.state)) {
    const free = freeRooms(result.free);
    if (free) section.append(free);
  }
  const buckets = new Map();
  for (const item of items) {
    const group = key === "teacher" ? item.label[0] : floorOf(item.label);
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
function history(box, key, segment) {
  const items = saved(key).filter(item => item.kind === segment);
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
    const turn = ++version, term = fold(query), segment = kind;
    const select = k => { kind = k; void fill(); };
    filters.replaceChildren(Segmented(kinds.map(k => [k,labels()[k]]),segment,select));
    const list = make("div");
    if (!term) { history(list,"favorites",segment); history(list,"recent",segment); }
    results.replaceChildren(list);
    const message = EmptyState(words().loading); list.append(message);
    const matches = (result,k) => (result.items ?? []).filter(item => !term || fold(display(k,item)).includes(term) || fold(item.id).includes(term));
    try {
      const result = await directory(segment);
      if (turn !== version) return;
      message.remove();
      const items = matches(result,segment);
      if (items.length) { list.append(section(result,segment,items,Boolean(term))); return; }
      list.append(EmptyState(words().nothingFound));
      if (!term) return;
      const alternatives = kinds.filter(k => k !== segment);
      const values = await Promise.allSettled(alternatives.map(directory));
      if (turn !== version) return;
      for (const [index,value] of values.entries()) if (value.status === "fulfilled") {
        const k = alternatives[index], count = matches(value.value,k).length;
        if (count) list.append(button(words().inSegment(labels()[k],count), "list-row", () => select(k)));
      }
    } catch (error) {
      if (turn !== version) return;
      message.remove(); list.append(Banner(words()[error.status === 429 ? "busy" : "offline"]));
    }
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
        if (!box.isConnected && !parent.contains(box)) return;
        const current = state.data.group;
        const items = list.items.filter(i => i.id !== current.id && fold(i.label).includes(fold(q)));
        const choose = async item => {
          if (state.pending || !await confirmAction(words().changeGroup(item.label),words().go) || !box.isConnected) return;
          await act({action:"group:" + item.id}, () => closeSheet(true));
        };
        box.replaceChildren(SectionHeader(words().myGroup), make("p",current.label),
          items.length ? GroupGrid(items, choose, {collapsed:!q}) : EmptyState(words().nothingFound));
      } catch (e) { box.replaceChildren(Banner(words()[e.status === 429 ? "busy" : "offline"])); }
    }
    parent.append(input,box);
    if (state.flash) parent.append(Banner(state.flash));
    void fill();
  });
}
