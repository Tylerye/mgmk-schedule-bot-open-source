import { assignmentDetails, hourName, subjectId, subjectLabel } from "../subjects.js";
import { assignmentDate } from "../assignment-date.js";
import { themeIcon } from "../chat-theme.js";
import { dateLabel, haptic, nowTime, state, today, webApp, words } from "../model.js";
import { Banner, button, Card, Chip, confirmAction, EmptyState, icon, LargeTitle, ListRow, make, SectionHeader, showToast } from "../ui.js";
import { closeSheet, currentTab, dirty, hasOverlay, redraw, redrawSheet, Sheet } from "../nav.js";
import { acceptBootstrap, api, say } from "../app.js";
import { chooseFirstGroup } from "./find.js";
import { DayPager } from "./day.js";
import { applyScheme, owl, saveTheme } from "../winter.js";
import { AUTHOR_CONTACT } from "../legal.js";

// Preview: "Я преподаватель". The teacher picks themself from the college PDF,
// optionally the curator group, and the owner confirms it in the bot. After
// that the teacher has own tabs: Classes, Groups, Search, Profile, and can
// give homework to the groups from their own classes.
const en = () => state.lang === "en";
const fold = value => String(value).toLowerCase().replace(/ё/gu, "е").replace(/[^a-zа-я0-9]/gu, "");
export const teacherOf = () => state.data?.preview ? state.data.teacher ?? null : null;
export const teacherMode = () => teacherOf()?.status === "approved";

const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Optional. */ } },
};

// Light or dark in one tap, next to the day title.
let revealingTheme = false;
export function ThemeButton() {
  const dark = () => (document.documentElement.dataset.scheme ?? webApp?.colorScheme) === "dark";
  const el = button(null, "theme-quick", () => {
    if (revealingTheme) return;
    const update = () => {
      saveTheme(dark() ? "light" : "dark");
      applyScheme();
      el.replaceChildren(icon(dark() ? "sun" : "moon"));
    };
    if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches
      || !CSS.supports("clip-path", "circle(0px at 0px 0px)")) { update(); return; }
    const root = document.documentElement, rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    const radius = Math.ceil(Math.hypot(Math.max(x, innerWidth-x), Math.max(y, innerHeight-y)));
    root.style.setProperty("--reveal-origin", x + "px " + y + "px");
    root.style.setProperty("--reveal-radius", radius + "px");
    root.classList.add("theme-reveal");
    revealingTheme = true;
    const finish = () => { root.classList.remove("theme-reveal"); revealingTheme = false; };
    try { document.startViewTransition(update).finished.then(finish, finish); }
    catch { finish(); update(); }
  });
  el.setAttribute("aria-label", en() ? "Light or dark" : "Светлая или темная");
  el.append(icon(dark() ? "sun" : "moon"));
  return el;
}

// The decision stays on the server for retries. Only the notice expires.
let lastNotice;
function noticeRemaining(item) {
  const key = "mgmk.teacher.notice." + (webApp?.initDataUnsafe?.user?.id ?? "");
  const now = Date.now();
  const saved = lastNotice?.key === key && lastNotice.version === item.retryVersion ? lastNotice : store.get(key);
  if (saved?.version === item.retryVersion && Number.isFinite(saved.until))
    return Math.max(0, Math.min(60000, saved.until - now));
  const notice = { version: item.retryVersion, until: now + 60000 };
  lastNotice = { key, ...notice };
  store.set(key, notice);
  return 60000;
}

function retryApplication(item) {
  if (Date.now() < item.retryAfter) {
    const minutes = Math.ceil((item.retryAfter - Date.now()) / 60000);
    showToast(en() ? "Try again in " + minutes + " min" : "Попробуйте через " + minutes + " мин");
    return;
  }
  openTeacherApply(item.retryVersion);
}

function rejection(item, compact = false) {
  const box = make("section", null, "teacher-rejected" + (compact ? " card" : ""));
  const contact = make("a", "@" + AUTHOR_CONTACT, "link");
  contact.href = "https://t.me/" + AUTHOR_CONTACT;
  contact.addEventListener("click", event => {
    if (webApp?.openTelegramLink) { event.preventDefault(); webApp.openTelegramLink(contact.href); }
  });
  const note = make("p", en() ? "Questions? Write to " : "Если есть вопросы, напишите ");
  note.append(contact);
  const retry = button(en() ? "Apply again" : "Подать заново", "secondary", () => retryApplication(item));
  if (!compact) box.append(owl(104));
  box.append(make(compact ? "b" : "h1", en() ? "Request not approved" : "Заявку не подтвердили"),
    make("p", item.label, "rejected-name"), note, retry);
  return box;
}

// A newcomer without a student group: pick the role. A teacher who already
// sent a request sees its status here.
export function TeacherWelcome(parent, teacher, groups) {
  parent.classList.add("welcome");
  const close = () => webApp?.close?.();
  const remaining = teacher?.status === "rejected" && noticeRemaining(teacher);
  if (remaining) {
    const box = rejection(teacher);
    parent.append(box, button(en() ? "Close" : "Закрыть", "link welcome-close", close));
    setTimeout(() => {
      if (parent.firstChild !== box) return;
      parent.replaceChildren();
      showRoles(parent, teacher, groups, close);
    }, remaining);
    return;
  }
  if (teacher?.status === "pending") {
    parent.append(owl(112, true), make("h1", en() ? "Request under review" : "Заявка на проверке"),
      make("p", en() ? "The owner will review your request. Check back here for the result"
        : "Владелец проверит заявку. Результат появится здесь", "welcome-lead"));
    const card = make("div", null, "welcome-card");
    card.append(icon("cap"), make("div"));
    card.lastChild.append(make("b", teacher.label), make("small", teacher.curator ? (en() ? "Curator of " : "Куратор ") + teacher.curator : (en() ? "Not a curator" : "Без кураторства")));
    parent.append(card, button(en() ? "Change the request" : "Изменить заявку", "secondary", openTeacherApply), button(en() ? "Close" : "Закрыть", "link welcome-close", close));
    return;
  }
  showRoles(parent, teacher, groups, close);
}

function showRoles(parent, teacher, groups, close) {
  parent.classList.add("roles");
  parent.append(owl(108), make("h1", en() ? "Who are you?" : "Кто ты?"),
    make("p", en() ? "Choose how to set up your timetable" : "Настроим твое расписание", "welcome-lead"));
  const role = (title, hint, iconName, action, main) => {
    const el = button(null, "role-card" + (main ? " main" : ""), action);
    const text = make("span");
    text.append(make("b", title), make("small", hint));
    el.append(make("span", null, "role-icon"), text, icon("chevron", "icon row-chevron"));
    el.firstChild.append(icon(iconName));
    return el;
  };
  parent.append(role(en() ? "Student" : "Студент", groups?.length
    ? (en() ? "Pick your group and see your classes" : "Выбери свою группу")
    : (en() ? "Choose a group in the bot chat" : "Выбери группу в чате с ботом"),
    "tab-study", groups?.length ? () => chooseFirstGroup(groups) : close, true),
    role(en() ? "Teacher" : "Преподаватель", en() ? "Request access to your classes" : "Подай заявку на доступ", "cap",
      teacher?.status === "rejected" ? () => retryApplication(teacher) : openTeacherApply, false));
}

export function TeacherEntry() {
  const item = teacherOf();
  if (item?.status === "rejected") {
    const remaining = noticeRemaining(item);
    const link = () => button(en() ? "Apply as a teacher" : "Подать заявку преподавателя", "link", () => retryApplication(item));
    if (!remaining) return link();
    const box = rejection(item, true);
    setTimeout(() => box.replaceWith(link()), remaining);
    return box;
  }
  if (item?.status === "pending") {
    const box = make("div", null, "teacher-pending");
    const text = make("div");
    text.append(make("b", en() ? "Request under review" : "Заявка на проверке"),
      make("p", item.label + (item.curator ? (en() ? " · curator " : " · куратор ") + item.curator : "")),
      make("p", en() ? "The bot will send the decision in Telegram" : "Бот сообщит о решении в Telegram"));
    box.append(owl(64, true), text);
    return box;
  }
  if (item?.status === "approved") {
    const card = make("div", null, "teacher-card");
    const text = make("div");
    text.append(make("small", en() ? "Teacher · MGMK" : "Преподаватель · МГМК"), make("b", item.label),
      make("span", item.curator ? (en() ? "Curator of " : "Куратор ") + item.curator : (en() ? "Not a curator" : "Без кураторства")));
    card.append(owl(56), text);
    const pending = item.curatorRequest?.status === "pending";
    if (pending) text.append(make("span", (en() ? "Under review · " : "На проверке · ") + item.curatorRequest.group));
    if (item.curatorRequest?.status === "rejected") text.append(make("span",
      en() ? "Curator request declined" : "Заявку на кураторство не подтвердили"));
    const change = item.curator ? (en() ? "Change" : "Сменить")
      : (en() ? "Add the group you curate" : "Добавить группу, где вы куратор");
    const actions = make("div", null, "curator-actions");
    text.append(actions);
    if (!pending) actions.append(button(change, "link curator-action", openCuratorChange));
    if (item.curator || pending) {
      const label = item.curator ? (en() ? "Stop curating" : "Снять кураторство")
        : (en() ? "Cancel request" : "Отменить заявку");
      actions.append(button(label, "link curator-action", async () => {
        if (await confirmAction(label + "?", label)) await sendCurator({ op: "curator-remove" });
      }));
    }
    return card;
  }
  // Students do not see "I am a teacher" in their profile. Teachers come from
  // the newcomer role choice or the bot's invitation button.
  return null;
}

let teachers = null, groups = null;
const listCache = { teacher: "mgmk.teacher.list", group: "mgmk.teacher.groups" };
async function list(kind) {
  const saved = store.get(listCache[kind]);
  if (saved?.items?.length && Date.now() - saved.at < 6 * 3600000) return saved.items;
  const items = (await api("directory", { kind })).items ?? [];
  store.set(listCache[kind], { at: Date.now(), items });
  return items;
}
const loadGroups = () => groups ? Promise.resolve(groups) : list("group").then(items => (groups = items));
const collator = new Intl.Collator("ru", { numeric: true });

let curatorSending = false;
async function sendCurator(input) {
  if (curatorSending) return;
  curatorSending = true;
  try {
    const result = await api("teacher", input);
    closeSheet(true);
    acceptBootstrap(result);
    haptic("success");
  } catch (error) {
    showToast(error.status === 409
      ? (en() ? "Open your profile again to check the request" : "Откройте профиль заново и проверьте заявку")
      : error.status === 429
      ? (en() ? "Try again in 10 minutes" : "Попробуйте через 10 минут")
      : error.status === 400
      ? (en() ? "Choose a group from the list" : "Выберите группу из списка")
      : words().unavailable);
  } finally { curatorSending = false; }
}

function openCuratorChange() {
  let group = null, query = "";
  const label = en() ? "Send request" : "Отправить заявку";
  Sheet(en() ? "Curator group" : "Кураторская группа", parent => {
    const send = button(label, "primary", () => sendCurator({ op: "curator-request", curator: group }));
    send.disabled = !group;
    parent.append(CuratorPicker(() => group, value => {
      group = value;
      send.disabled = !group;
    }, () => query, value => { query = value; }, true), send);
  });
}

// The whole list, by first letter. It grows with the page: no inner scroll in
// the sheet, so a drag up the list never turns into closing the sheet.
export function openTeacherApply(retryVersion) {
  if (teacherOf()?.status === "approved") return;
  let q = "", picked = null, curator = null, curatorQ = "", sending = false, failed = false;
  Sheet(en() ? "I am a teacher" : "Я преподаватель", parent => {
    if (!picked) {
      parent.append(make("p", en() ? "Find yourself in the college timetable" : "Найдите себя в расписании колледжа", "sheet-lead"));
      const input = make("input", null, "teacher-search");
      input.placeholder = en() ? "Surname" : "Фамилия";
      input.value = q;
      const box = make("div", null, "teacher-list");
      const fill = () => {
        if (failed) { box.replaceChildren(Banner(words().offline)); return; }
        if (!teachers) { box.replaceChildren(EmptyState(words().loading)); return; }
        const found = teachers.filter(t => fold(t.label).includes(fold(q))).sort((a, b) => collator.compare(a.label, b.label));
        if (!found.length) { box.replaceChildren(EmptyState(en() ? "Not found. Write to the author" : "Нет в списке — напишите автору")); return; }
        const parts = [];
        let letter = null, section = null;
        for (const t of found) {
          const first = t.label[0].toUpperCase();
          if (first !== letter) { letter = first; parts.push(make("h3", letter, "letter")); section = make("div", null, "teacher-group"); parts.push(section); }
          section.append(ListRow(t.label, () => { picked = t; redraw({ sheet: true }); }));
        }
        box.replaceChildren(...parts);
      };
      input.addEventListener("input", () => { q = input.value; fill(); });
      parent.append(input, box);
      fill();
      if (!teachers && !failed) list("teacher").then(items => { teachers = items; }, () => { failed = true; }).finally(fill);
      return;
    }
    const who = make("div", null, "teacher-who");
    who.append(icon("cap"), make("b", picked.label));
    who.append(button(en() ? "Change" : "Изменить", "link", () => { picked = null; redraw({ sheet: true }); }));
    parent.append(who);
    parent.append(CuratorPicker(() => curator, value => { curator = value; }, () => curatorQ, value => { curatorQ = value; }));
    parent.append(make("p", en() ? "Only the bot owner can review your request"
      : "Заявку увидит и проверит только владелец бота", "card-note"));
    const send = button(en() ? "Send request" : "Отправить заявку", "primary", async () => {
      if (sending) return;
      sending = true; send.disabled = true;
      try {
        const result = await api("teacher", { key: picked.id, label: picked.label, curator,
          ...(typeof retryVersion === "string" && { retryVersion }) });
        haptic("success");
        closeSheet(true);
        acceptBootstrap(result);
        redraw({ all: true });
      } catch (error) {
        sending = false; send.disabled = false;
        if (error.status === 409) showToast(en() ? "Reopen the app to check the request" : "Откройте приложение заново, чтобы проверить заявку");
        else if (error.status === 403) showToast(en() ? "Reopen the app and confirm consent" : "Откройте приложение заново и подтвердите согласие");
        else if (error.status === 400) {
          teachers = groups = null;
          for (const key of Object.values(listCache)) store.set(key, null);
          picked = curator = null;
          redraw({ sheet: true });
          showToast(en() ? "Choose your name and group again" : "Выберите себя и группу заново");
        } else say(error.status === 429 ? words().busy : error.status === 503 ? words().unavailable : words().failed);
      }
    });
    parent.append(send);
  });
}

// Curator group: "No" or "Yes", then every group in natural order (2Са
// before 10Са) in one grid, with a search on top to narrow it down.
function CuratorPicker(getValue, setValue, getQuery, setQuery, groupOnly = false) {
  const box = make("section", null, "curator");
  let asking = false;
  const draw = () => {
    const value = getValue();
    box.replaceChildren();
    if (!groupOnly) {
      box.append(make("h3", en() ? "Are you a curator?" : "Вы куратор группы?"));
      const pair = make("div", null, "curator-pair");
      const option = (label, hint, on, action) => {
        const el = button(null, "curator-option" + (on ? " on" : ""), action);
        el.setAttribute("aria-pressed", String(on));
        el.append(make("b", label), make("small", hint));
        return el;
      };
      pair.append(option(en() ? "No" : "Нет", en() ? "only my classes" : "только мои пары", !value && !asking, () => { asking = false; setValue(null); draw(); }),
        option(en() ? "Yes" : "Да", value || (en() ? "pick the group" : "выберу группу"), Boolean(value || asking), () => { asking = true; draw(); }));
      box.append(pair);
      if (!value && !asking) return;
    }
    if (value) {
      const chosen = make("div", null, "curator-chosen");
      chosen.append(icon("check"), make("b", (en() ? "Curator of " : "Куратор ") + value),
        button(en() ? "Change" : "Изменить", "link", () => { setValue(null); asking = true; draw(); }));
      box.append(chosen);
      return;
    }
    const input = make("input", null, "teacher-search");
    input.placeholder = en() ? "Find a group, e.g. 8S" : "Найти группу, например 8С";
    input.value = getQuery();
    const grid = make("div", null, "course-list");
    const fill = () => {
      if (!groups) { grid.replaceChildren(EmptyState(words().loading)); return; }
      const q = fold(getQuery());
      const found = groups.filter(g => (!groupOnly || g.label !== teacherOf()?.curator)
        && (!q || fold(g.label).includes(q))).sort((a, b) => collator.compare(a.label, b.label));
      if (!found.length) { grid.replaceChildren(make("p", en() ? "No such group" : "Такой группы нет", "teacher-more")); return; }
      const chips = make("div", null, "course-grid");
      chips.append(...found.map(g => Chip(g.label, false, () => { setValue(g.label); setQuery(""); asking = false; haptic("select"); draw(); })));
      grid.replaceChildren(chips);
    };
    input.addEventListener("input", () => { setQuery(input.value); fill(); });
    box.append(input, grid);
    fill();
    if (!groups) loadGroups().catch(() => { groups = []; }).finally(fill);
  };
  draw();
  return box;
}

// The teacher's own week from the student PDFs. The last copy shows at once,
// the fresh one replaces it quietly.
const cursor = {};
let week = null, weekKey = null, loading = null, loadFailed = false, failedAt = 0;
const weekStore = "mgmk.teacher.week";
const weekStamp = () => {
  const date = today();
  return date + (new Date(date + "T12:00:00Z").getUTCDay() === 6 && nowTime() >= "16:30" ? ":next" : "");
};
const weekFresh = copy => copy?.stamp === weekStamp() && Date.now() >= copy.at && Date.now() - copy.at < 300000;
const staleWeek = () => make("p", en() ? "Couldn’t refresh. Showing the saved timetable" : "Не удалось обновить. Показано сохраненное расписание", "teacher-more");
function retainSelection(cursor, days) {
  if (cursor.date && !days.some(day => day.date === cursor.date)) {
    delete cursor.date;
    delete cursor.expanded;
  }
}
// Called on boot too, so the week is on its way before the tab opens. A
// failure is retried after half a minute, not on every redraw.
export function teacherWeek() {
  const item = teacherOf();
  if (!item?.key) return null;
  if (weekKey !== item.key) {
    weekKey = item.key;
    const saved = store.get(weekStore);
    week = saved?.key === item.key ? { ...saved.value, at: 0 } : null;
    loading = null;
    failedAt = 0;
    loadFailed = false;
    groupWeeks.clear();
  }
  if (!loading && !weekFresh(week) && Date.now() - failedAt > 30000) {
    const stamp = weekStamp(), key = item.key;
    const task = api("directory", { kind: "teacher", id: key, week: true, personalWeek: true })
      .then(value => {
        if (loading !== task || teacherOf()?.key !== key || stamp !== weekStamp()) return;
        if (!Array.isArray(value.days)) throw Error("week");
        retainSelection(cursor, value.days);
        week = { ...value, stamp, at: Date.now() };
        loadFailed = false;
        store.set(weekStore, { key, value: week });
      }).catch(() => { if (loading === task) { loadFailed = true; failedAt = Date.now(); } })
      .finally(() => { if (loading === task) { loading = null; redraw({ all: true }); } });
    loading = task;
  }
  return week;
}
const lessonsOf = data => (data?.days ?? []).flatMap(day => day.events.concat(day.untimedLessons ?? []).filter(e => e.type === "lesson" && e.groups?.length).map(e => ({ ...e, date: day.date })));
// Group navigation can show a curator group even when it has no lessons.
function taughtGroups(data, curator, showCurator) {
  const groups = new Set(lessonsOf(data).flatMap(e => e.groups));
  if (curator) groups.add(curator);
  return [...groups].sort((a, b) => (showCurator ? Number(b === curator) - Number(a === curator) : 0) || collator.compare(a, b));
}
function TeacherTools() {
  const box = make("div", null, "head-tools");
  const give = button(null, "pill-button", () => assignSheet());
  give.append(icon("plus"), make("span", en() ? "Homework" : "ДЗ"));
  box.append(give, ThemeButton());
  return box;
}
export function teacherSchedule(parent) {
  const data = teacherWeek();
  if (!data) { parent.append(LargeTitle(en() ? "Classes" : "Пары"), EmptyState(words()[loadFailed ? "offline" : "loading"])); return; }
  prefetchAssignmentOptions();
  if (loadFailed) parent.append(staleWeek());
  parent.append(DayPager(data.days || [], cursor, { view: "teacher", now: true, action: TeacherTools }));
}

// Homework the teacher gave. The server keeps it per group; the list here is
// the teacher's own, newest first.
const hw = { items: null, loading: null, failed: false };
function loadHomework(force = false) {
  if (hw.loading || (hw.items && !force)) return;
  prefetchAssignmentOptions();
  hw.loading = api("teacher-hw", { op: "list" })
    .then(result => { hw.items = result.items ?? []; hw.failed = false; }, () => { hw.failed = true; hw.items ??= []; })
    .finally(() => { hw.loading = null; redraw(); });
}
function HomeworkCard(item) {
  const row = make("div", null, "given");
  const text = make("div");
  const head = make("small");
  head.append(make("b", item.group, "given-group"), " " + (hourName(item.hour, en()) ?? subjectLabel(item.subject)) + " · " + (item.date ? dateLabel(item.date) : ""));
  text.append(head, make("p", assignmentDetails(item, en())));
  const action = (label, key, run, variant = "") => {
    const control = button(null, "secondary " + variant, run);
    const mark = make("span", themeIcon(key, false));
    mark.setAttribute("aria-hidden", "true");
    control.append(mark, make("span", label));
    return control;
  };
  const actions = make("div", null, "given-actions");
  const removeLabel = en() ? "Delete" : "Удалить";
  actions.append(action(en() ? "Edit" : "Изменить", "edit", () => assignSheet({ edit: item })),
    action(removeLabel, "trash", async () => {
    if (!await confirmAction(en() ? "Delete this homework for the group?" : "Удалить задание у группы?", removeLabel)) return;
    try { const result = await api("teacher-hw", { op: "remove", id: item.id }); hw.items = result.items ?? hw.items.filter(i => i.id !== item.id); haptic("success"); redraw(); }
    catch (error) { say(assignError(error)); }
  }, "danger"));
  row.append(text, actions);
  return row;
}

let assignmentOptions;
const assignmentScope = () => JSON.stringify([teacherOf()?.key, teacherOf()?.curator, today()]);
function loadAssignmentOptions({ group, subject } = {}) {
  const key = JSON.stringify([assignmentScope(), group, subject]);
  if (assignmentOptions?.key === key && assignmentOptions.until > Date.now()) return assignmentOptions.promise;
  const entry = { key, until: Infinity };
  entry.promise = api("teacher-hw", { op: "options", group, subject }).then(result => {
    if (!Array.isArray(result.lessons)) throw new Error("options");
    entry.until = Date.now() + 60000;
    return result;
  }).catch(error => {
    if (assignmentOptions === entry) assignmentOptions = null;
    throw error;
  });
  assignmentOptions = entry;
  return entry.promise;
}

function prefetchAssignmentOptions() {
  if (!assignmentOptions) void loadAssignmentOptions().catch(() => {});
}

let openingAssignment = false;
export async function assignSheet(preset = {}) {
  if (openingAssignment || hasOverlay()) return;
  openingAssignment = true;
  const tab = currentTab(), scope = assignmentScope(), selection = state.teacherGroup, trigger = document.activeElement;
  trigger?.setAttribute("aria-busy", "true");
  let options;
  try { options = await loadAssignmentOptions(preset.edit ?? preset); }
  catch (error) { say(assignError(error)); return; }
  finally {
    assignmentOptions = null;
    openingAssignment = false;
    trigger?.removeAttribute("aria-busy");
  }
  if (!teacherMode() || scope !== assignmentScope() || hasOverlay() || currentTab() !== tab
    || (tab === "groups" && selection !== state.teacherGroup)) return;
  const editing = preset.edit ?? null, date = today();
  const currentTime = nowTime();
  const lessons = options.lessons.filter(l => !l.hour || (l.group === teacherOf()?.curator
    && (l.date > date || (l.date === date && l.start > currentTime))));
  const draft = editing ? { group: editing.group, subject: editing.subject, date: editing.date, text: editing.text }
    : { group: preset.group ?? null, subject: null, date: null, text: "" };
  let sending = false;
  draft.room = editing?.room ?? "";
  const period = subject => lessons.find(e => e.hour && e.group === draft.group && e.subject === subject)?.hour;
  const labelOf = subject => hourName(period(subject), en()) ?? subjectLabel(subject);
  const subjectsOf = group => [...new Set(lessons.filter(e => e.group === group).map(e => e.subject))];
  const datesOf = (group, subject) => [...new Set(lessons.filter(e =>
    e.group === group && subjectId(e.subject) === subjectId(subject) && e.date >= date).map(e => e.date))].sort();
  const fit = () => {
    if (editing) return;
    const subjects = subjectsOf(draft.group);
    if (!subjects.includes(draft.subject)) draft.subject = subjects[0];
    const dates = datesOf(draft.group, draft.subject);
    if (!draft.date || draft.auto) { draft.date = period(draft.subject) ? dates[0] : dates.find(d => d > date) ?? date; draft.auto = true; }
  };
  if (!editing && lessons.length) {
    const choices = lessons.filter(e => e.group === preset.group);
    const pool = preset.group ? choices : lessons;
    const time = nowTime();
    const past = pool.filter(e => e.date === date && e.start && e.start <= time);
    const base = past[past.length - 1] ?? pool.find(e => e.date >= date) ?? pool[0];
    if (base) { draft.group = base.group; draft.subject = base.subject; }
  }
  Sheet(editing ? (en() ? "Edit homework" : "Изменить ДЗ") : en() ? "Homework for a group" : "ДЗ группе", parent => {
    const unavailable = options.partial ? assignError({ status: 503 }) : options.ambiguous
      ? (en() ? "Some classes could not be assigned because the teacher’s initials are ambiguous" : "Часть занятий недоступна: в расписании неоднозначно указаны инициалы преподавателя")
      : (en() ? "No classes available for this group" : "Для этой группы нет доступных занятий");
    if (!lessons.length && !draft.group) {
      parent.append(EmptyState(options.partial || options.ambiguous ? unavailable : en() ? "No classes available for homework" : "В расписании нет занятий для выдачи ДЗ"));
      return;
    }
    const names = [...new Set(lessons.map(e => e.group))].sort((a, b) => collator.compare(a, b));
    if (draft.group && !names.includes(draft.group)) names.unshift(draft.group);
    const curator = names.indexOf(teacherOf()?.curator);
    if (curator > 0) names.unshift(names.splice(curator, 1)[0]);
    if (editing) {
      const match = subjectsOf(editing.group).find(s => subjectId(s) === subjectId(editing.subject));
      if (!match) {
        const reason = editing.hour ? "period" : options.ambiguous ? "ambiguous" : "lesson";
        parent.append(make("b", editing.group), EmptyState(assignError({ status: options.partial ? 503 : 400, reason })));
        return;
      }
      draft.subject = match;
    }
    fit();
    const pick = (title, items, current, choose, labelOf = v => v) => {
      const section = make("section", null, "assign-pick");
      const row = make("div", null, "assign-chips");
      row.append(...items.map(value => Chip(labelOf(value), value === current, () => { choose(value); fit(); haptic("select"); redrawSheet(); })));
      section.append(make("h3", title), row);
      return section;
    };
    // The group and the subject of a given task stay; the date and text change.
    if (editing) {
      const fixed = make("div", null, "assign-fixed");
      fixed.append(make("b", editing.group), make("span", labelOf(draft.subject)));
      parent.append(fixed);
    } else parent.append(pick(en() ? "Group" : "Группа", names, draft.group, value => { draft.group = value; draft.auto = true; }));
    const subjects = editing ? [] : subjectsOf(draft.group);
    if (!editing && !subjects.length) { parent.append(EmptyState(unavailable)); return; }
    if (subjects.length) parent.append(pick(en() ? "Subject" : "Предмет", subjects, draft.subject, value => { draft.subject = value; draft.auto = true; }, labelOf));
    const dates = datesOf(draft.group, draft.subject);
    const hour = period(draft.subject);
    parent.append(assignmentDate(date, draft.date, dates, value => { draft.date = value; draft.auto = false; }, Boolean(hour)));
    if (hour) {
      const room = make("input", null, "assign-room");
      room.placeholder = en() ? "Room" : "Кабинет";
      room.setAttribute("aria-label", room.placeholder);
      room.maxLength = 40;
      room.value = draft.room;
      room.addEventListener("input", () => { draft.room = room.value; dirty(Boolean(room.value.trim() || draft.text.trim())); });
      parent.append(room);
    }
    const text = make("textarea");
    text.placeholder = hour ? (en() ? "Details for the group" : "Подробности для группы")
      : en() ? "What to do: pages, exercises, a question" : "Что сделать: страницы, номера, вопрос";
    text.maxLength = 1000;
    text.value = draft.text;
    text.addEventListener("input", () => { draft.text = text.value; dirty(Boolean(text.value.trim() || (hour && draft.room.trim()))); });
    parent.append(text);
    const label = editing ? (en() ? "Save" : "Сохранить") : en() ? "Give to the group" : "Выдать группе";
    const feedback = make("p", null, "assign-error");
    feedback.setAttribute("role", "alert");
    feedback.hidden = true;
    const explain = message => {
      feedback.textContent = message;
      feedback.hidden = false;
      haptic("error");
      send.scrollIntoView?.({ block: "nearest" });
    };
    const send = button(label, "primary", async () => {
      if (sending) return;
      if (hour && !dates.includes(draft.date)) { explain(en() ? "Choose a scheduled date" : "Выберите дату с занятием"); return; }
      if (hour && (!draft.room.trim() || !draft.text.trim())) { explain(en() ? "Enter the room and details" : "Укажите кабинет и подробности"); return; }
      if (!draft.text.trim() || !draft.group || !draft.subject || !draft.date) { explain(en() ? "Fill in the task and the date" : "Заполните задание и срок"); return; }
      feedback.hidden = true;
      sending = true; send.disabled = true;
      try {
        const fields = { date: draft.date, text: draft.text.trim(), ...(hour && { room: draft.room.trim() }) };
        const result = editing
          ? await api("teacher-hw", { op: "edit", id: editing.id, ...fields })
          : await api("teacher-hw", { op: "add", group: draft.group, subject: draft.subject, ...fields });
        hw.items = result.items ?? (editing ? (hw.items ?? []).map(i => i.id === editing.id ? result.item ?? i : i) : [...(hw.items ?? []), result.item]);
        haptic("success");
        dirty(false);
        closeSheet(true);
        showToast(editing ? (en() ? "Saved" : "Сохранено") : en() ? "Given to " + draft.group : "Выдано группе " + draft.group);
        redraw({ all: true });
      } catch (error) { sending = false; send.disabled = false; explain(assignError(error)); }
    });
    parent.append(feedback, send);
  });
}

// Say what went wrong instead of a bare "failed".
function assignError(error) {
  const status = error?.status;
  if (status === 400 && error.reason === "ambiguous") return en() ? "The teacher’s initials are ambiguous for this class" : "В этом занятии неоднозначно указаны инициалы преподавателя";
  if (status === 400 && error.reason === "period") return en() ? "This period is unavailable on the selected date. Reopen the form" : "На выбранную дату этот час недоступен. Откройте форму заново";
  if (status === 400 && error.reason === "room") return en() ? "Check the room" : "Проверьте кабинет";
  if (status === 400 && error.reason === "date") return en() ? "Choose a date from today through the next 30 days" : "Выберите срок на сегодня или на один из следующих 30 дней";
  if (status === 400 && error.reason === "lesson") return en() ? "This group has no such subject now. Reopen the form" : "Этого предмета у группы сейчас нет. Откройте форму заново";
  if (status === 400 && error.reason === "text") return en() ? "Check the text: up to 1000 characters" : "Проверьте текст задания: до 1000 символов";
  if (status === 429) return en() ? "That is 20 tasks for today, the limit" : "На сегодня уже 20 заданий, это предел";
  if (status === 403) return en() ? "Your teacher access is not confirmed" : "Доступ преподавателя не подтвержден";
  if (status === 409) return en() ? "The task has changed. Open it again" : "Задание уже изменилось. Откройте его еще раз";
  if (status === 503) return en() ? "Could not load the timetable. Try again later" : "Не удалось загрузить расписание. Попробуйте позже";
  if (error?.name === "TimeoutError" || error?.name === "AbortError")
    return en() ? "No response within 30 seconds" : "Нет ответа за 30 секунд";
  return status ? (en() ? "Could not finish (code " : "Не получилось (код ") + status + ")"
    : (en() ? "No response from the server" : "Нет ответа от сервера");
}
// Groups from the teacher's own classes, plus the curator's group.
// A group shows the homework given to it and its own day, as students see it.
const groupCursor = {};
const groupWeeks = new Map();
export function teacherGroups(parent) {
  const item = teacherOf();
  if (!item) return;
  const data = teacherWeek();
  loadHomework();
  const hasHomework = Boolean(hw.items?.length);
  const emptyForAll = hw.items?.length === 0 && !hw.failed;
  const names = taughtGroups(data, item.curator, hasHomework);
  if (!names.includes(state.teacherGroup)) state.teacherGroup = null;
  const selected = state.teacherGroup;
  const give = button(null, "pill-button", () => assignSheet({ group: selected }));
  give.append(icon("plus"), make("span", en() ? "Homework" : "ДЗ"));
  const hint = selected ? (en() ? "Tap the selected group again to hide the timetable" : "Нажмите на выбранную группу еще раз, чтобы свернуть расписание")
    : (en() ? "Select a group to see its timetable" : "Выберите группу, чтобы увидеть расписание");
  parent.append(LargeTitle(en() ? "Groups" : "Группы", give, names.length ? hint : ""));
  if (!names.length) parent.append(EmptyState(data ? (en() ? "No groups in this week’s classes" : "На этой неделе групп в парах нет") : words()[loadFailed ? "offline" : "loading"]));
  const row = make("div", null, "group-switch");
  for (const name of names) {
    const chip = Chip(name, name === selected, () => {
      state.teacherGroup = name === selected ? null : name;
      groupCursor.date = undefined;
      redraw();
    });
    if (hasHomework && name === item.curator) chip.classList.add("mine");
    row.append(chip);
  }
  if (names.length) parent.append(row);
  if (item.curator && selected === item.curator) {
    const hours = make("div", null, "curator-hours");
    hours.append(owl(44), make("div"));
    hours.lastChild.append(make("b", en() ? "You are the curator" : "Вы куратор этой группы"),
      make("span", en() ? "Open Homework to set the room and details for a scheduled period" : "В ДЗ можно указать кабинет и подробности для кураторского или информационного часа"));
    parent.append(hours);
  }
  const given = (hw.items ?? []).filter(i => !selected || i.group === selected).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  parent.append(SectionHeader(en() ? "Homework given" : "Выданные задания"));
  if (given.length) parent.append(Card(...given.map(HomeworkCard)));
  else {
    const empty = make("div", null, "given-empty");
    const add = button(en() ? "Give homework" : "Выдать ДЗ", "link", () => assignSheet({ group: selected }));
    const message = hw.failed ? words().offline : emptyForAll
      ? (en() ? "No homework has been given yet" : "Группам пока ничего не задано")
      : hasHomework ? (en() ? "Nothing given to " + selected + " yet" : "Группе " + selected + " пока ничего не задано")
      : words().loading;
    empty.append(make("span", message), add);
    parent.append(empty);
  }
  if (!selected) return;
  const host = make("div", null, "group-day");
  parent.append(host);
  const shown = groupWeeks.get(selected);
  if (shown?.failed && shown.days) host.append(staleWeek());
  if (shown?.days) {
    retainSelection(groupCursor, shown.days);
    host.append(DayPager(shown.days, groupCursor, { heading: selected }));
  }
  else host.append(EmptyState(shown?.failed ? words().offline : words().loading));
  if (!shown?.loading && !weekFresh(shown) && !(shown?.retryAt > Date.now())) {
    const name = selected, stamp = weekStamp(), pending = { ...shown, loading: true };
    groupWeeks.set(name, pending);
    loadGroups().then(all => {
      const match = all.find(g => fold(g.label) === fold(name));
      if (!match) throw new Error("unknown group");
      return api("directory", { kind: "group", id: match.id, week: true });
    }).then(value => {
      if (!Array.isArray(value.days)) throw Error("week");
      if (groupWeeks.get(name) === pending) groupWeeks.set(name, { days: value.days, stamp, at: Date.now() });
    }).catch(() => {
      if (groupWeeks.get(name) === pending) groupWeeks.set(name, { ...shown, failed: true, retryAt: Date.now() + 30000 });
    })
      .finally(() => { if (state.teacherGroup === name && currentTab() === "groups") redraw(); });
  }
}
