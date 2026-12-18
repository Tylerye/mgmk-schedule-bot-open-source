import { state, words, webApp, fold, person, roomName, today, allowChat } from "../model.js";
import { Banner, button, Card, Chip, confirmAction, EmptyState, icon, LargeTitle, ListRow, locked, make, searchBox, SectionHeader, Segmented } from "../ui.js";
import { back, closeSheet, invalidateRoot, push, Sheet } from "../nav.js";
import { acceptBootstrap, act, api, requestId } from "../app.js";
import { DayPager } from "./day.js";
import { specialtyCode, specialtyLabel } from "../specialties.js";

const failure = e => e?.status === 429 ? "busy" : e?.status === 503 ? "unavailable" : "offline";
const cooldowns = new Map();
async function lookup(body) {
  const key = JSON.stringify(body), now = Date.now();
  for (const [k, until] of cooldowns) if (until <= now) cooldowns.delete(k);
  if (cooldowns.has(key)) throw Object.assign(Error("busy"), { status: 429 });
  try { return await api("directory", body); }
  catch (error) {
    if (error.status === 429) cooldowns.set(key, Date.now() + 60000);
    throw error;
  }
}
const kinds = ["group","teacher","room"];
const labels = () => ({ group:words().groups, teacher:words().teachers, room:words().rooms });
const display = (kind,item) => kind === "room" ? roomName(item.label) : kind === "teacher" ? person(item.label) : item.label;
let lists = new Map(), listsAt = new Map(), query = "", kind = "group";
export function clearDirectory() { lists = new Map(); listsAt = new Map(); }
// The in-memory lists last five minutes: free rooms change with the lessons,
// and an app left open overnight must not keep yesterday's lists.
const LIST_FRESH_MS = 5 * 60000;
// Group and teacher lists show at once from today's saved copy; a copy older
// than five minutes is refreshed in the background for the next open. Rooms
// carry "free now" and always come from the server.
const storedKey = key => "mgmk.directory.v2." + key;
try { for (const key of ["group", "teacher"]) localStorage.removeItem("mgmk.directory.v1." + key); } catch { /* Optional cache. */ }
function stored(key) {
  try {
    const item = JSON.parse(localStorage.getItem(storedKey(key)));
    return item?.date === today() && item.lang === state.lang && Array.isArray(item.value?.items)
      ? { value: item.value, at: Number(item.at) || 0 } : null;
  } catch { return null; }
}
function store(key, value) {
  try { localStorage.setItem(storedKey(key), JSON.stringify({ date: today(), lang: state.lang, at: Date.now(), value })); } catch { /* Optional cache. */ }
}
function directory(key) {
  if (lists.has(key) && Date.now() - listsAt.get(key) >= LIST_FRESH_MS) lists.delete(key);
  if (!lists.has(key)) {
    listsAt.set(key, Date.now());
    const cache = lists, copy = key !== "room" && stored(key);
    const load = () => lookup({kind:key}).then(value => { if (key !== "room") store(key, value); return value; });
    const request = copy ? Promise.resolve(copy.value) : load();
    cache.set(key, request.catch(error => { cache.delete(key); throw error; }));
    if (copy && Date.now() - copy.at >= LIST_FRESH_MS)
      load().then(value => { if (cache.get(key)) cache.set(key, Promise.resolve(value)); }, () => {});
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
// Favorites and recents keep the name they were saved with. When a fresh list
// names the same item differently (8-Сба became 8Са), the saved copy follows,
// so a rename on the server never needs a special case here.
function syncSaved(kind, items) {
  const names = new Map(items.map(item => [item.id, item.label]));
  let changed = false;
  for (const key of ["favorites", "recent"]) {
    const list = saved(key), next = list.map(item => item.kind === kind && names.has(item.id) && names.get(item.id) !== item.label
      ? { ...item, label: names.get(item.id) } : item);
    if (next.some((item, index) => item !== list[index])) {
      changed = true;
      try { localStorage.setItem(savedKey(key), JSON.stringify(next)); } catch { /* Optional local history. */ }
    }
  }
  return changed;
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
    const star = button(null, "icon-button star", () => {
      const current = saved("favorites");
      remember("favorites", current.some(match) ? current.filter(i => !match(i)) : [record,...current]);
      const on = saved("favorites").some(match);
      star.setAttribute("aria-label", words()[on ? "unstar":"star"]);
      star.setAttribute("aria-pressed", String(on));
    });
    star.append(icon("star"));
    star.setAttribute("aria-label", words()[favorite ? "unstar":"star"]); star.setAttribute("aria-pressed", String(favorite));
    const backButton = button(null, "back", back);
    backButton.append(icon("back"), make("span", words().back));
    tools.append(backButton, star);
    parent.append(tools);
    painted = make("div", null, "day-host"); parent.append(painted); show();
  }
  function show() {
    if (!painted) return;
    const own = key === "group" && item.id === state.data?.group.id;
    if (!own && (error || !result)) { painted.replaceChildren(EmptyState(words()[error || "loading"])); return; }
    // The heading comes from the server answer, not from the saved record.
    const label = own ? state.data.group.label : result.label || item.label;
    const pager = DayPager(own ? state.data.week.days : result.days || [], cursor, {own,heading:display(key,{...item,label}),view:key});
    // A copy that could not be refreshed says how old it is.
    painted.replaceChildren(...(!own && failed ? [Banner(words().staleCopy + " " + copyTime(shownAt, shownDate))] : []), pager);
  }
  let shownAt = 0, shownDate = "", failed = false, loading = null;
  push(paint);
  if (key === "group" && item.id === state.data.group.id) return;
  // A schedule opened today shows at once from the saved copy. A copy older
  // than five minutes is refreshed in the background; a new PDF appears then.
  const copy = detailCopy(key, item.id);
  if (copy) { result = copy.value; shownAt = copy.at; shownDate = copy.date; show(); }
  // A copy is fresh for five minutes and only on the day it was loaded.
  function refresh() {
    if (loading || (result && shownDate === today() && Date.now() - shownAt < DETAIL_FRESH_MS)) return;
    loading = lookup({kind:key,id:item.id,week:true}).then(value => {
      result = value; shownAt = Date.now(); shownDate = today(); failed = false; error = null;
      keepDetail(key, item.id, value);
      if (key === "group" && value.label) syncSaved("group", [{ id: item.id, label: value.label }]);
    }, e => { if (result) failed = true; else error = failure(e); })
      .finally(() => { loading = null; show(); });
  }
  refresh();
  openCard = { painted: () => painted, refresh };
}
// Only the card on screen is refreshed when the app comes back to the
// foreground; one shared listener holds at most the last card opened.
let openCard = null;
document.addEventListener("visibilitychange", () => {
  const el = openCard?.painted();
  if (el && !el.isConnected) { openCard = null; return; }
  if (document.visibilityState === "visible" && el && !el.closest("[inert]")) openCard.refresh();
});
const copyTime = (at, date) => new Date(at).toLocaleString(state.lang === "en" ? "en-GB" : "ru-RU",
  date === today() ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
const DETAIL_FRESH_MS = 5 * 60000, DETAIL_LIMIT = 30, detailIndex = "mgmk.detail.v1.index";
const detailKey = (key, id) => "mgmk.detail.v1." + key + "." + id;
function detailCopy(key, id) {
  try {
    const item = JSON.parse(localStorage.getItem(detailKey(key, id)));
    return item?.date === today() && item.lang === state.lang && Number.isFinite(item.at) && Array.isArray(item.value?.days) ? item : null;
  } catch { return null; }
}
function keepDetail(key, id, value) {
  if (!Array.isArray(value?.days)) return;
  try {
    const name = detailKey(key, id);
    const index = (JSON.parse(localStorage.getItem(detailIndex)) || []).filter(entry => entry !== name && typeof entry === "string");
    index.unshift(name);
    for (const old of index.splice(DETAIL_LIMIT)) localStorage.removeItem(old);
    localStorage.setItem(name, JSON.stringify({ date: today(), lang: state.lang, at: Date.now(), value }));
    localStorage.setItem(detailIndex, JSON.stringify(index));
  } catch { /* Optional cache. */ }
}
const isFavorite = (key, id) => saved("favorites").some(other => other.kind === key && other.id === id);
function starred(el, on) {
  if (on) { el.classList.add("fav"); el.append(icon("star", "icon fav-star")); }
  return el;
}
// The group picker uses short specialty names as plain headers: long
// official titles in a narrow sheet were hard to read and folded on tap.
function GroupGrid(items, choose, {selected, compact = false, marks = false} = {}) {
  const box = make("div"), groups = new Map();
  for (const item of items) {
    const code = specialtyCode(item.label);
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code).push(item);
  }
  for (const key of [...groups.keys()].sort((a,b) => Number(a === "С") - Number(b === "С") || a.localeCompare(b,"ru"))) {
    const grid = make("div",null,"chip-grid");
    for (const item of groups.get(key).sort((a,b) => a.label.localeCompare(b.label,"ru",{numeric:true})))
      grid.append(locked(starred(Chip(item.label, item.id === selected, () => choose(item)), marks && isFavorite("group", item.id))));
    const title = specialtyLabel(key, state.lang, compact) || words().other;
    box.append(make("h2", title, compact ? "section-title" : "spec-title"), grid);
  }
  return box;
}
function freeRooms(free) {
  const box = make("div"), w = words();
  if (free.state === "unknown") {
    box.append(SectionHeader(state.lang === "en" ? "Some class times are unknown" : "Время некоторых уроков уточняется"));
    return box;
  }
  box.append(SectionHeader(free.state === "lessons" ? w.freeNow : ["before","break"].includes(free.state) ? w.freeAt(free.at) : free.state === "after" ? w.classesOver : w.noClasses));
  const row = make("div",null,"free-list");
  for (const room of free.rooms) {
    if (!isRoomNumber(room.label) && !/^СЗ/iu.test(room.label)) continue;
    const chip = button(null, "chip room-chip", () => openDetail("room",room));
    chip.append(make("b", roomName(room.label)), make("small", room.until ? w.freeUntil(room.until) : w.freeAll)); row.append(chip);
  }
  if (free.preliminary) box.append(make("small",w.plan));
  box.append(row); return row.childElementCount ? box : null;
}
const isRoomNumber = label => /^\d{1,3}[а-яa-z]?$/iu.test(label.trim());
export const floorOf = label => isRoomNumber(label) ? /^([1-9])\d{2}[а-яa-z]?$/iu.exec(label.trim())?.[1] ?? "" : "";
function section(result, key, items, searching) {
  if (key === "group") return GroupGrid(items,i => openDetail(key,i),{marks:true});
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
    const list = key === "teacher" ? Card() : make("div",null,"chip-grid");
    for (const i of entries) {
      const fav = isFavorite(key, i.id);
      if (key !== "teacher") { list.append(starred(button(display(key,i), "chip", () => openDetail(key,i)), fav)); continue; }
      const row = ListRow(display(key,i), () => openDetail(key,i));
      if (fav) row.querySelector(".row-label").after(icon("star", "icon fav-star"));
      list.append(row);
    }
    section.append(list);
  }
  return section;
}
// Search results: one flat block per kind, favorites marked.
function flatResults(key, items) {
  if (key === "teacher") {
    const card = Card();
    for (const item of items) {
      const row = ListRow(display(key, item), () => openDetail(key, item));
      if (isFavorite(key, item.id)) row.querySelector(".row-label").after(icon("star", "icon fav-star"));
      card.append(row);
    }
    return card;
  }
  const grid = make("div", null, "chip-grid");
  for (const item of items) grid.append(starred(button(display(key, item), "chip", () => openDetail(key, item)), isFavorite(key, item.id)));
  return grid;
}
function history(box, key, segment, skip = new Set()) {
  const items = saved(key).filter(item => item.kind === segment && !skip.has(item.id)).slice(0, key === "recent" ? 3 : 8);
  if (!items.length) return;
  box.append(SectionHeader(words()[key]));
  const card = Card();
  for (const item of items) {
    const row = button(null, "list-row history-row", () => openDetail(item.kind,item));
    row.append(icon(key === "favorites" ? "star" : "clock", "icon history-mark" + (key === "favorites" ? " fav-star" : "")),
      make("span", display(item.kind,item), "row-label"), icon("chevron", "icon row-chevron"));
    card.append(row);
  }
  box.append(card);
}
export function find(parent) {
  const results = make("div"), filters = make("div", null, "find-filters");
  const input = searchBox(query, value => { query = value; void fill(); });
  let version = 0;
  async function fill() {
    const turn = ++version, term = fold(query), segment = kind;
    const select = k => { kind = k; void fill(); };
    filters.replaceChildren(Segmented(kinds.map(k => [k,labels()[k]]),segment,select));
    // A query searches groups, teachers and rooms at once; the segments are
    // for browsing, so they step aside while there is text.
    filters.hidden = Boolean(term);
    const list = make("div");
    if (!term) {
      const favorites = new Set(saved("favorites").filter(item => item.kind === segment).map(item => item.id));
      history(list,"favorites",segment); history(list,"recent",segment,favorites);
    }
    results.replaceChildren(list);
    const message = EmptyState(words().loading); list.append(message);
    const matches = (result,k) => (result.items ?? []).filter(item => !term || fold(display(k,item)).includes(term) || fold(item.id).includes(term));
    try {
      if (term) {
        const order = [segment, ...kinds.filter(k => k !== segment)];
        const values = await Promise.allSettled(order.map(directory));
        if (turn !== version) return;
        message.remove();
        let found = 0;
        for (const [index, k] of order.entries()) {
          if (values[index].status !== "fulfilled") continue;
          if (syncSaved(k, values[index].value.items ?? [])) { void fill(); return; }
          const items = matches(values[index].value, k);
          if (!items.length) continue;
          found += items.length;
          list.append(SectionHeader(labels()[k] + " · " + items.length), flatResults(k, items.slice(0, 40)));
        }
        if (!found) {
          const failed = values.find(value => value.status === "rejected");
          list.append(failed ? Banner(words()[failure(failed.reason)]) : EmptyState(words().nothingFound));
        }
        return;
      }
      const result = await directory(segment);
      if (turn !== version) return;
      // Saved names were refreshed: draw once more so history shows them.
      if (syncSaved(segment, result.items ?? [])) { void fill(); return; }
      message.remove();
      const items = matches(result,segment);
      list.append(items.length ? section(result,segment,items,false) : EmptyState(words().nothingFound));
    } catch (error) {
      if (turn !== version) return;
      message.remove(); list.append(Banner(words()[failure(error)]));
    }
  }
  parent.append(LargeTitle(words().find),input,filters,results); void fill();
}
// The signed bootstrap includes the enrollment catalog even when browsing
// the timetable directory is unavailable. Searching here stays on the device.
export function chooseFirstGroup(groups) {
  const w = words(), en = state.lang === "en";
  const key = text => fold(text).replace(/[\s._-]/gu, "").replace(/c/gu, "с").replace(/a/gu, "а").replace(/^8сба$/u, "8са");
  Sheet(w.choose, parent => {
    const form = make("div", null, "enroll"), list = make("div", null, "enroll-list");
    const hint = en ? "Your timetable will also appear in the bot chat" : "Расписание придет и в чат с ботом";
    const note = make("p", hint, "enroll-note");
    note.setAttribute("role", "status");
    let selected, query = "", id;
    const search = searchBox("", value => {
      query = key(value);
      if (selected && !matches(selected)) selected = null;
      list.scrollTop = 0;
      paint();
    });
    const field = search.querySelector("input");
    field.placeholder = en ? "Group name or number" : "Название или номер группы";
    const matches = item => key(item.label).includes(query) || key(item.id).includes(query);
    const save = button(null, "primary", () => submit(false));
    const appOnly = button(en ? "Use the app without chat updates" : "Только приложение, без рассылки", "secondary", () => submit(true));
    appOnly.hidden = true;
    async function submit(quiet) {
      if (!selected || state.pending) return;
      state.pending = { action: true };
      field.disabled = true;
      paint();
      try {
        const allowed = quiet || await allowChat(webApp, () => confirmAction(en
          ? "Have you sent /start in the bot chat? Enable updates?" : "Уже отправил боту /start? Включить рассылку?"));
        if (!form.isConnected) { state.pending = null; return; }
        if (!allowed) {
          state.pending = null;
          field.disabled = false;
          note.textContent = en ? "Allow messages or start the bot with /start. You can also keep updates paused."
            : "Разреши сообщения или отправь боту /start. Можно выбрать группу и оставить рассылку на паузе";
          appOnly.hidden = false;
          paint();
          return;
        }
        const result = await api("action", { action: "group:" + selected.id, onboarding: true, requestId: id,
          ...(quiet && { appOnly: true }) });
        if (result.status !== "ready") throw new Error("group");
        state.pending = null;
        await closeSheet(true);
        acceptBootstrap(result);
      } catch (error) {
        state.pending = null;
        field.disabled = false;
        note.textContent = error?.status === 429 ? w.busy : error?.status === 409 ? w.retry : w.failed;
        paint();
      }
    }
    function paint() {
      const shown = groups.filter(matches);
      const choose = item => {
        if (state.pending) return;
        field.blur();
        if (selected !== item) id = requestId();
        note.textContent = hint;
        selected = item;
        paint();
      };
      list.replaceChildren(shown.length ? GroupGrid(shown, choose, { selected: selected?.id, compact: true }) : EmptyState(w.nothingFound));
      save.disabled = !selected || Boolean(state.pending);
      appOnly.disabled = save.disabled;
      save.textContent = state.pending ? (en ? "Saving…" : "Сохраняем…")
        : selected ? (en ? "Choose " : "Выбрать ") + selected.label : w.choose;
    }
    form.append(search, list, note, save, appOnly);
    parent.append(form);
    paint();
  });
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
        box.replaceChildren(SectionHeader(words().myGroup), Card(make("p",current.label,"card-value")),
          items.length ? GroupGrid(items, choose, {compact:true}) : EmptyState(words().nothingFound));
      } catch (e) { box.replaceChildren(Banner(words()[failure(e)])); }
    }
    parent.append(input,box);
    if (state.flash) parent.append(Banner(state.flash));
    void fill();
  });
}
