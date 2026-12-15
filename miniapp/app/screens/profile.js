import { launchSummary } from "../start.js";
import { state, words, motionLevel, saveMotion, haptic, webApp } from "../model.js";
import { Card, LargeTitle, ListRow, make, SectionHeader, Segmented, button, icon, locked, confirmAction } from "../ui.js";
import { back, push, redraw } from "../nav.js";
import { acceptBootstrap, act, api, eraseAccount, render, requestId, say, tabSet } from "../app.js";
import { applyScheme, FIXED_TABS, profileOwl, resetTabOrder, saveScene, saveTabOrder, saveTheme, scenePref, snow, snowPref, tabOrder, themePref, winterSeason } from "../preview.js";
import { groupPicker } from "./find.js";
import { AUTHOR_CONTACT, legal, legalWords } from "../legal.js";
import { ideasScreen } from "./ideas.js";
import { TeacherEntry, teacherMode } from "../preview.js";

// The author is written to in Telegram itself, as with the bot's "Написать автору".
const writeAuthor = () => {
  const url = "https://t.me/" + AUTHOR_CONTACT;
  if (webApp?.openTelegramLink) webApp.openTelegramLink(url);
  else if (webApp?.openLink) webApp.openLink(url);
  else location.assign(url);
};

function BackButton() {
  const el = button(null, "back", back);
  el.append(icon("back"), make("span", words().back));
  return el;
}

// Profile keeps who you are (the group) and the documents; everything that
// changes how the bot and the app behave lives in Settings.
export function profile(parent) {
  const w = words(), settings = state.data.settings;
  const group = locked(ListRow(w.group, groupPicker, state.data.group.label));
  if (!settings) group.disabled = true;
  // A confirmed teacher has no student group to pick here.
  const own = settings || state.data.preview ? [ListRow(w.settings, () => push(settingsScreen))] : [];
  const main = Card(...(teacherMode() ? own : [group, ...own]));
  const title = LargeTitle(w.profile);
  parent.append(title, main);
  if (state.data.preview) {
    // Design A: an owl sits on the first card, the main rows get icons.
    const teacherCard = TeacherEntry(), home = HomeScreenRow();
    if (teacherCard) parent.append(teacherCard);
    if (home) parent.append(Card(home));
    if (!teacherMode()) { main.classList.add("perch"); main.prepend(profileOwl(title, state.lang)); }
    const mark = (row, name) => row?.prepend(icon(name, "icon row-icon"));
    if (!teacherMode()) mark(group, "people");
    mark(own[0], "gear");
    mark(home, "plus");
  }
  function detail(name, ...args) {
    const row = ListRow(...args);
    if (state.data.preview && !teacherMode()) {
      row.prepend(icon(name, "icon row-icon"));
      if (row.classList.contains("has-value")) row.classList.add("profile-detail");
    }
    return row;
  }
  const feedback = [];
  if (state.data.ideas) {
    const row = detail("bulb", w.ideas, () => push(ideasScreen), w.ideasHint);
    row.classList.add("idea-entry");
    feedback.push(row);
  }
  feedback.push(detail("send", w.contact, writeAuthor, w.contactHint));
  parent.append(SectionHeader(w.feedback), Card(...feedback), SectionHeader(w.about),
    Card(...[["guide","book"], ["privacy","shield"], ["terms","doc"]].map(([kind, name]) => detail(name, legal(state.lang, kind).title,
      () => push(view => legalScreen(view, kind))))), Footnote());
  const summary = launchSummary();
  if (summary) parent.append(make("p", summary, "footnote"));
}

export function settingsScreen(parent) {
  const w = words(), settings = state.data.settings;
  parent.append(BackButton(), LargeTitle(w.settings));
  // A teacher without a student account: the look, language, animations and
  // data removal, the same as a student has.
  if (!settings) {
    if (!state.data.preview) return;
    parent.append(SectionHeader(w.app), ...lookCards(), LanguageCard(state.lang, v => teacherLanguage(v)), MotionCard());
    const erase = EraseCard();
    if (erase) parent.append(erase);
    return;
  }
  const switches = Card();
  const options = [["sound","sound"],["changes","changes"],["autoPin","auto_pin"],["paused","paused"]];
  if (typeof settings.remind === "boolean") options.push(["remind","remind"]);
  for (const [name, key] of options) {
    const row = locked(button(null, "toggle", () => {
      // The switch moves at once; a failed save redraws it from the server state.
      row.setAttribute("aria-checked", String(row.getAttribute("aria-checked") !== "true"));
      haptic("select");
      const action = key === "remind" ? (settings.remind ? "remind:off" : "remind:on") : "toggle:" + key;
      void act({ action }, null, { background: true });
    }));
    row.setAttribute("role", "switch"); row.setAttribute("aria-checked", String(settings[name]));
    row.append(make("span", w[name]), make("i", null, "switch")); switches.append(row);
  }
  if (typeof settings.remind === "boolean") switches.append(make("p", w.remindHint, "card-note"));
  const modes = [["keep",w.keep],["done",w.markDoneMode],["delete",w.deleteMode]];
  const after = Card(make("p", w.afterLesson, "card-label"),
    Segmented(modes, settings.afterLesson, mode => act({ action: "hw:after:" + mode }, null, { background: true })));
  parent.append(SectionHeader(w.notifications), switches, SectionHeader(w.homework), after, SectionHeader(w.app));
  if (state.data.preview) parent.append(...lookCards());
  parent.append(LanguageCard(settings.language, v => act({ action: "lang:" + v })), MotionCard());
  const erase = EraseCard();
  if (erase) parent.append(erase);
}
function LanguageCard(current, choose) {
  return Card(make("p", words().language, "card-label"), Segmented([["ru","Русский"],["en","English"]], current, choose));
}
function MotionCard() {
  const w = words();
  return Card(make("p", w.motion, "card-label"),
    Segmented([["off",w.motionOff],["on",w.motionOn],["rich",w.motionRich]], motionLevel(), value => { saveMotion(value); if (state.data.preview) snow(winterSeason()); haptic("select"); }),
    make("p", w.motionHint, "card-note"));
}
function EraseCard() {
  if (!state.data.privacy) return null;
  const copy = legalWords(state.lang);
  const erase = locked(ListRow(copy.remove, async () => {
    if (await confirmAction(copy.confirm, copy.remove)) await eraseAccount();
  }));
  erase.classList.add("delete-data-row");
  return Card(erase);
}
// The teacher has no student settings, so the answer is a fresh bootstrap.
async function teacherLanguage(value) {
  if (value === state.lang) return;
  try { acceptBootstrap(await api("action", { action: "lang:" + value, requestId: requestId() })); haptic("select"); }
  catch { say(words().failed); }
}

// Preview: the bottom bar of this device. Drag a row by its handle to change
// the order; the switch shows or hides a tab. Timetable and Profile always stay.
function TabsCard() {
  const en = state.lang === "en", teacher = teacherMode(), kind = teacher ? "teacher" : "student", all = tabSet(teacher);
  const label = name => ({ schedule: teacher ? (en ? "Classes" : "Пары") : words().schedule, groups: en ? "Groups" : "Группы",
    study: words().study, find: words().find, ideas: en ? "Ideas" : "Идеи", profile: words().profile })[name];
  const card = Card(make("p", en ? "Bottom tabs" : "Вкладки снизу", "card-label"));
  const bar = make("div", null, "tab-preview"), list = make("div", null, "tab-editor");
  let { order, hidden } = tabOrder(kind, all);
  const save = () => { saveTabOrder(kind, order, hidden); render(); draw(); };
  const isDefault = () => { const base = tabOrder("none", all); return order.join() === base.order.join() && [...hidden].sort().join() === [...base.hidden].sort().join(); };
  const reset = button(null, "tab-reset", () => {
    resetTabOrder(kind);
    ({ order, hidden } = tabOrder(kind, all));
    haptic("success"); render(); draw();
  });
  reset.append(icon("reset"), make("span", en ? "Reset to default" : "Вернуть как было"));
  function draw() {
    bar.replaceChildren(...order.filter(name => !hidden.has(name)).map(name => {
      const item = make("span", null, "tab-preview-item");
      item.append(icon("tab-" + name), make("small", label(name)));
      return item;
    }));
    list.replaceChildren(...order.map((name, i) => {
      const row = make("div", null, "tab-edit" + (hidden.has(name) ? " off" : ""));
      const handle = make("span", null, "tab-grip");
      handle.append(icon("grip"));
      handle.setAttribute("aria-hidden", "true");
      const fixed = FIXED_TABS.includes(name);
      const toggle = button(null, "tab-switch", () => {
        if (fixed) return;
        if (hidden.has(name)) hidden.delete(name); else hidden.add(name);
        haptic("select"); save();
      });
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-checked", String(!hidden.has(name)));
      toggle.setAttribute("aria-label", label(name));
      toggle.disabled = fixed;
      toggle.append(make("i", null, "switch"));
      row.append(handle, icon("tab-" + name), make("span", label(name), "tab-name"), fixed ? make("small", en ? "always" : "всегда") : "", toggle);
      dragRow(row, handle, i);
      return row;
    }));
    reset.disabled = isDefault();
  }
  // Rows follow the finger; the others make room. Order changes on release.
  function dragRow(row, handle, from) {
    handle.addEventListener("pointerdown", e => {
      if (!e.isPrimary || (e.pointerType === "mouse" && e.button !== 0)) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      const rows = [...list.children], step = row.offsetHeight + 6, startY = e.clientY;
      let to = from;
      row.classList.add("dragging");
      haptic("select");
      const move = ev => {
        const dy = ev.clientY - startY;
        row.style.transform = "translateY(" + dy + "px)";
        const next = Math.max(0, Math.min(rows.length - 1, from + Math.round(dy / step)));
        if (next !== to) { to = next; haptic("select"); }
        rows.forEach((other, j) => {
          if (j === from) return;
          const shift = from < to && j > from && j <= to ? -step : from > to && j >= to && j < from ? step : 0;
          other.style.transform = shift ? "translateY(" + shift + "px)" : "";
        });
      };
      const up = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", up);
        if (to !== from) { const [name] = order.splice(from, 1); order.splice(to, 0, name); save(); }
        else { row.classList.remove("dragging"); row.style.transform = ""; }
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
      handle.addEventListener("pointercancel", up);
    });
  }
  draw();
  card.append(bar, list, reset, make("p", en ? "Drag ⠿ to change the order. The switch shows or hides a tab. Only on this device"
    : "Потяни за ⠿, чтобы поменять порядок. Переключатель показывает или прячет вкладку. Только на этом устройстве", "card-note"));
  return card;
}
// "Add to home screen", where Telegram supports it (Bot API 8.0).
function HomeScreenRow() {
  if (!webApp?.isVersionAtLeast?.("8.0") || typeof webApp.addToHomeScreen !== "function") return null;
  const en = state.lang === "en";
  const row = ListRow(en ? "Add to home screen" : "Добавить на главный экран", () => {
    try { webApp.addToHomeScreen(); } catch { /* The client may refuse. */ }
  }, en ? "an icon like an app" : "значок как у приложения");
  try {
    webApp.checkHomeScreenStatus?.(status => {
      if (status === "unsupported") row.remove();
      else if (status === "added") {
        const value = row.querySelector(".row-value");
        value.replaceChildren(icon("check"), make("span", en ? "added" : "добавлено"));
        value.classList.add("added-badge");
        row.classList.add("is-added");
      }
    });
  } catch { /* Keep the row. */ }
  return row;
}
// Preview: theme and snow live on this device only, no server request.
function lookCards() {
  const en = state.lang === "en";
  const theme = Card(make("p", en ? "Theme" : "Тема", "card-label"),
    Segmented([["tg", en ? "Like Telegram" : "Как в Telegram"],["light", en ? "Light" : "Светлая"],["dark", en ? "Dark" : "Темная"]], themePref(),
      value => { saveTheme(value); applyScheme(); snow(winterSeason()); haptic("select"); }),
    make("p", en ? "Only on this device" : "Только на этом устройстве. На компьютере можно выбрать другую", "card-note"));
  const cards = [theme];
  cards.push(TabsCard());
  if (!winterSeason()) return cards;
  const flakes = Card(make("p", en ? "Snow" : "Снег", "card-label"),
    Segmented([["0", en ? "Off" : "Выкл"],["1", en ? "A little" : "Мало"],["2", en ? "Medium" : "Средне"],["3", en ? "A lot" : "Много"]], String(snowPref()),
      value => { try { localStorage.setItem("mgmk.snow", value); } catch { /* Optional. */ } snow(true); haptic("select"); }),
    make("p", en ? "Winter look until mid-February" : "Зимнее оформление — до середины февраля", "card-note"));
  const scene = Card(make("p", en ? "Picture in the Now card" : "Картинка в карточке «Сейчас»", "card-label"),
    Segmented([["auto", en ? "Changes" : "Меняется"],["owl", en ? "Owl" : "Сова"],["house", en ? "College" : "Колледж"],["tree", en ? "Tree" : "Ёлка"]], scenePref(),
      value => { saveScene(value); haptic("select"); redraw({ all: true }); }),
    make("p", en ? "“Changes” shows the next one on every launch" : "«Меняется» — новая при каждом входе", "card-note"));
  return [...cards, flakes, scene];
}
function withMention(parent, text) {
  const mention = "@" + AUTHOR_CONTACT, at = text.indexOf(mention);
  if (at < 0) parent.append(text);
  else parent.append(text.slice(0, at), button(mention, "inline-link", writeAuthor), text.slice(at + mention.length));
  return parent;
}
// "What — why": the what reads first, the why is a quiet second line.
function DocLine(line, split = false) {
  const p = make("p", null, "doc-line"), dash = split ? line.indexOf(" — ") : -1;
  if (dash < 0) return withMention(p, line);
  p.append(withMention(make("b"), line.slice(0, dash)), withMention(make("small"), line.slice(dash + 3)));
  return p;
}

function legalScreen(parent, kind) {
  parent.append(BackButton());
  renderLegal(parent, kind);
}

const legalIcons = { privacy: ["data", "globe", "trash"], terms: ["doc"], guide: ["clock", "task", "search", "gear"] };
export function renderLegal(parent, kind) {
  const text = legal(state.lang, kind), mark = make("div", null, "legal-mark");
  mark.append(icon(kind === "privacy" ? "shield" : kind === "guide" ? "star" : "doc"));
  parent.append(mark, LargeTitle(text.title, null, text.updated));
  text.sections.forEach(([heading, lines], index) => {
    if (heading) {
      const title = SectionHeader(heading);
      title.classList.add("legal-title");
      title.prepend(icon(legalIcons[kind]?.[index] ?? "doc", "icon section-icon"));
      parent.append(title);
    }
    const card = Card(...lines.map(line => DocLine(line, kind !== "terms")));
    card.classList.add("legal-card");
    parent.append(card);
  });
}

function Footnote() {
  return make("p", state.lang === "en" ? "МГМК · Timetable" : "МГМК · Расписание", "footnote");
}
