import { showLaunchSummary } from "../start.js";
import { hidePast, saveHidePast, state, words, motionLevel, saveMotion, haptic, webApp, allowChat } from "../model.js";
import { Card, LargeTitle, ListRow, make, SectionHeader, Segmented, button, icon, locked, confirmAction, showToast } from "../ui.js";
import { back, push, redraw, invalidateRoot } from "../nav.js";
import { acceptBootstrap, act, api, eraseAccount, render, requestId, say, tabSet } from "../app.js";
import { loadReleaseData, applyScheme, FIXED_TABS, profileOwl, resetTabOrder, saveScene, saveTabOrder, saveTheme, scenePref, snow, snowPref, tabOrder, themePref, winterSeason } from "../preview.js";
import { groupPicker } from "./find.js";
import { AUTHOR_CONTACT, legal, legalWords } from "../legal.js";
import { reviewsScreen } from "./reviews.js";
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
    const teacherCard = TeacherEntry(), home = HomeScreenCard();
    if (teacherCard) parent.append(teacherCard);
    if (home) parent.append(home);
    if (!teacherMode()) { main.classList.add("perch"); main.prepend(profileOwl(title, state.lang)); }
    const mark = (row, name) => row?.prepend(icon(name, "icon row-icon"));
    if (!teacherMode()) mark(group, "people");
    mark(own[0], "gear");
  }
  function detail(name, ...args) {
    const row = ListRow(...args);
    if (state.data.preview) {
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
  feedback.push(detail("star", state.lang === "en" ? "Reviews" : "Отзывы", () => push(reviewsScreen)));
  feedback.push(detail("send", w.contact, writeAuthor, w.contactHint));
  parent.append(SectionHeader(w.feedback), Card(...feedback), SectionHeader(w.about),
    Card(detail("clock", state.lang === "en" ? "What’s new" : "Что нового", () => push(releaseHistory)),
      ...[["guide","book"], ["privacy","shield"], ["terms","doc"]].map(([kind, name]) => detail(name, legal(state.lang, kind).title,
      () => push(view => legalScreen(view, kind))))), Footnote());
  const summary = make("p", null, "footnote");
  showLaunchSummary(summary);
  parent.append(summary);
}

export async function releaseHistory(parent) {
  const en = state.lang === "en", w = words();
  parent.append(BackButton(), LargeTitle(en ? "What’s new" : "Что нового"));
  const body = make("div", null, "releases");
  parent.append(body);
  const names = en ? { added: "Added", changed: "Changed", fixed: "Fixed" }
    : { added: "Добавлено", changed: "Изменено", fixed: "Исправлено" };
  try {
    const { default: history } = await loadReleaseData();
    for (const [index, item] of history.entries()) {
      const [title, notes] = item[en ? "en" : "ru"];
      const sections = (en && item.enSections) || item.sections;
      const card = make("details", null, "card release");
      card.open = index === 0;
      const summary = make("summary");
      summary.append(make("strong", item.version), make("span", title), make("time", item.date), icon("chevron"));
      card.append(summary);
      if (!index) card.append(make("small", en ? "Current version" : "Текущая версия", "release-current"));
      for (const [key, label] of Object.entries(names)) {
        const points = notes.filter((_, n) => sections[n] === key);
        const heading = make("h3", label);
        heading.append(make("span", String(points.length)));
        card.append(heading);
        if (points.length) {
          const list = make("ul");
          list.append(...points.map(note => make("li", note)));
          card.append(list);
        }
      }
      body.append(card);
    }
  } catch {
    body.replaceChildren(make("p", w.unavailable, "footnote"),
      button(w.retryUpdate, "secondary", () => { parent.replaceChildren(); void releaseHistory(parent); }));
  }
}

function settingRow(mark, label, open, value, title = () => label) {
  const row = ListRow(label, () => push(view => {
    view.append(BackButton(), LargeTitle(title()));
    open(view);
  }), value);
  row.prepend(icon(mark, "icon row-icon"));
  return row;
}
function settingLabel(mark, label) {
  const title = make("p", null, "card-label setting-label");
  title.append(icon(mark), make("span", label));
  return title;
}
function toggle(mark, label, checked, change) {
  const row = button(null, "toggle setting-toggle", () => {
    const next = row.getAttribute("aria-checked") !== "true";
    row.setAttribute("aria-checked", String(next));
    haptic("select");
    change(next);
  });
  row.setAttribute("role", "switch");
  row.setAttribute("aria-checked", String(checked));
  row.append(icon(mark), make("span", label, "row-label"), make("i", null, "switch"));
  return row;
}
export function settingsScreen(parent) {
  const w = words(), settings = state.data.settings, en = state.lang === "en";
  parent.append(BackButton(), LargeTitle(w.settings));
  if (!settings && !state.data.preview) return;
  const schedule = Card(toggle("clock", en ? "Hide past classes" : "Скрывать прошедшие пары", hidePast(), value => {
    if (!saveHidePast(value)) { redraw(); say(w.failed); return; }
    invalidateRoot("schedule");
  }));
  if (settings || state.data.teacherSettings) schedule.append(settingRow("bell", w.notifications, notificationSettings));
  if (settings) schedule.append(settingRow("task", w.afterLesson, homeworkSettings));
  parent.append(SectionHeader(w.schedule), schedule);
  const app = Card(settingRow("sun", en ? "Appearance" : "Оформление", view => {
    view.append(...(state.data.preview ? lookCards() : [MotionCard()]));
  }));
  if (state.data.preview) app.append(settingRow("tabs", en ? "Bottom tabs" : "Вкладки снизу", view => view.append(TabsCard())));
  app.append(settingRow("globe", w.language, view => {
    const current = state.data.settings;
    view.append(LanguageCard(current?.language ?? state.lang, v => current ? act({ action: "lang:" + v }) : teacherLanguage(v)));
  }, state.lang === "en" ? "English" : "Русский", () => words().language));
  parent.append(SectionHeader(w.app), app);
  const erase = EraseCard();
  if (erase) parent.append(erase);
}
function notificationSettings(parent) {
  const w = words(), settings = state.data.settings;
  const switches = Card();
  if (!settings && teacherMode() && state.data.teacherSettings) {
    const { sound, paused } = state.data.teacherSettings;
    switches.append(
      locked(toggle("sound", w.sound, sound, () => void act({ action: "toggle:sound" }, null, { background: true }))),
      locked(toggle("send", state.lang === "en" ? "Auto-updates" : "Автообновления", !paused,
        () => void act({ action: "toggle:paused" }, null, { background: true }))),
    );
    parent.append(switches);
    return;
  }
  const options = [["paused","paused","send"],["sound","sound","sound"],["changes","changes","bell"],["autoPin","auto_pin","tack"]];
  if (typeof settings.remind === "boolean") options.push(["remind","remind","clock"]);
  for (const [name, key, mark] of options) {
    const control = toggle(mark, w[name], key === "paused" ? !settings.paused : settings[name], async next => {
      if (key === "paused" && next) {
        control.disabled = true;
        const allowed = await allowChat(webApp, () => confirmAction(state.lang === "en"
          ? "Have you sent /start in the bot chat? Enable updates?" : "Уже отправил боту /start? Включить рассылку?"));
        control.disabled = false;
        if (!control.isConnected || state.data?.settings !== settings) return;
        if (!allowed) {
          control.setAttribute("aria-checked", "false");
          showToast(state.lang === "en" ? "Start the bot with /start and reopen the app" : "Отправь боту /start и открой приложение заново");
          return;
        }
      }
      const action = key === "remind" ? (next ? "remind:on" : "remind:off") : "toggle:" + key;
      void act({ action }, null, { background: true });
    });
    switches.append(locked(control));
  }
  if (typeof settings.remind === "boolean") switches.append(make("p", w.remindHint, "card-note"));
  parent.append(switches);
}
function homeworkSettings(parent) {
  const w = words(), settings = state.data.settings;
  const modes = [["keep",w.keep],["done",w.markDoneMode],["delete",w.deleteMode]];
  const choices = Card();
  for (const [mode, label] of modes) {
    const row = locked(button(null, "list-row", () => {
      if (mode !== settings.afterLesson) void act({ action: "hw:after:" + mode });
    }));
    row.setAttribute("aria-pressed", String(mode === settings.afterLesson));
    row.append(icon({ keep: "task", done: "check", delete: "trash" }[mode], "icon row-icon"), make("span", label, "row-label"));
    if (mode === settings.afterLesson) row.append(icon("check", "icon row-icon"));
    choices.append(row);
  }
  parent.append(choices);
}
function LanguageCard(current, choose) {
  return Card(Segmented([["ru","Русский"],["en","English"]], current, choose));
}
function MotionCard() {
  const w = words();
  return Card(settingLabel("star", w.motion),
    Segmented([["off",w.motionOff],["on",w.motionOn],["rich",w.motionRich]], motionLevel(), value => { saveMotion(value); if (state.data.preview) snow(winterSeason()); haptic("select"); }),
    make("p", w.motionHint, "card-note"));
}
function EraseCard() {
  if (!state.data.privacy) return null;
  const copy = legalWords(state.lang);
  const erase = locked(ListRow(copy.remove, async () => {
    if (await confirmAction(copy.confirm, copy.remove)) await eraseAccount();
  }));
  erase.prepend(icon("trash", "icon row-icon"));
  erase.classList.add("delete-data-row");
  return Card(erase);
}
// The teacher has no student settings, so the answer is a fresh bootstrap.
async function teacherLanguage(value) {
  if (value === state.lang) return;
  try { acceptBootstrap(await api("action", { action: "lang:" + value, requestId: requestId() })); haptic("select"); }
  catch { redraw(); say(words().failed); }
}

// Preview: the bottom bar of this device. Drag a row by its handle to change
// the order; the switch shows or hides a tab. Timetable and Profile always stay.
function TabsCard() {
  const en = state.lang === "en", teacher = teacherMode(), kind = teacher ? "teacher" : "student", all = tabSet(teacher);
  const label = name => ({ schedule: teacher ? (en ? "Classes" : "Пары") : words().schedule, groups: en ? "Groups" : "Группы",
    study: words().study, find: words().find, ideas: en ? "Ideas" : "Идеи", profile: words().profile })[name];
  const card = Card();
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
      row.append(handle, icon("tab-" + name), make("span", label(name), "tab-name"), fixed ? make("small", en ? "always" : "всегда") : toggle);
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
let cancelShortcutHint;
function HomeScreenCard() {
  if (!webApp?.isVersionAtLeast?.("8.0") || typeof webApp.addToHomeScreen !== "function") return null;
  const en = state.lang === "en";
  let added = false;
  const hint = () => showToast(en
    ? "In this app, tap ⋮ at the top right → Add to Home screen. The shortcut opens the timetable app"
    : "В приложении нажми ⋮ справа вверху → «Добавить на главный экран». Ярлык откроет приложение с расписанием");
  const row = ListRow(en ? "Add to home screen" : "Добавить на главный экран", () => {
    cancelShortcutHint?.();
    if (added) {
      hint();
      try { webApp.addToHomeScreen(); } catch { /* The menu hint is already visible. */ }
      return;
    }
    const cancel = () => {
      clearTimeout(timer);
      webApp.offEvent?.("homeScreenAdded", cancel);
      cancelShortcutHint = null;
    };
    const timer = setTimeout(() => {
      cancel();
      if (row.isConnected) hint();
    }, 3000);
    cancelShortcutHint = cancel;
    webApp.onEvent?.("homeScreenAdded", cancel);
    try { webApp.addToHomeScreen(); } catch { /* The menu hint still applies. */ }
  }, en ? "an icon like an app" : "значок как у приложения");
  row.classList.add("profile-detail");
  row.prepend(icon("plus", "icon row-icon"));
  const card = Card(row);
  let supported = true;
  try {
    webApp.checkHomeScreenStatus?.(status => {
      if (status === "unsupported") { supported = false; card.remove(); }
      else if (status === "added") {
        added = true;
        // Android can report a shortcut that has already been removed.
        row.querySelector(".row-label").textContent = en ? "Add again" : "Добавить еще раз";
      }
    });
  } catch { /* Keep the row. */ }
  return supported ? card : null;
}
// Preview: theme and snow live on this device only, no server request.
function lookCards() {
  const en = state.lang === "en";
  const theme = Card(settingLabel("sun", en ? "Theme" : "Тема"),
    Segmented([["tg", en ? "Like Telegram" : "Из Telegram"],["light", en ? "Light" : "Светлая"],["dark", en ? "Dark" : "Темная"]], themePref(),
      value => { saveTheme(value); applyScheme(); snow(winterSeason()); haptic("select"); }),
    make("p", en ? "Only on this device" : "Только на этом устройстве", "card-note"));
  const cards = [theme, MotionCard()];
  if (!winterSeason()) return cards;
  const flakes = Card(settingLabel("snow", en ? "Snow" : "Снег"),
    Segmented([["0", en ? "Off" : "Выкл"],["1", en ? "A little" : "Мало"],["2", en ? "Medium" : "Средне"],["3", en ? "A lot" : "Много"]], String(snowPref()),
      value => { try { localStorage.setItem("mgmk.snow", value); } catch { /* Optional. */ } snow(true); haptic("select"); }),
    make("p", en ? "Winter look until mid-February" : "До середины февраля", "card-note"));
  const scene = Card(settingLabel("picture", en ? "Now illustration" : "Рисунок в «Сейчас»"),
    Segmented([["auto", en ? "Changes" : "Меняется"],["owl", en ? "Owl" : "Сова"],["house", en ? "College" : "Колледж"],["tree", en ? "Tree" : "Елка"]], scenePref(),
      value => { saveScene(value); haptic("select"); redraw({ all: true }); }),
    make("p", en ? "“Changes” shows the next one on every launch" : "«Меняется» — новый при каждом входе", "card-note"));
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

const legalIcons = { privacy: ["data", "globe", "trash"], terms: ["book", "bulb"], guide: ["clock", "task", "search", "gear"] };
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
