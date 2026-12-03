const webApp = window.Telegram?.WebApp;
const initData = webApp?.initData ?? "";
const tabs = document.querySelector("#tabs"), content = document.querySelector("#content");
const status = document.querySelector("#status"), progress = document.querySelector("#progress");
const title = document.querySelector("#title"), subtitle = document.querySelector("#subtitle");
const zone = "Europe/Minsk";
const dateKey = new Intl.DateTimeFormat("sv-SE", { timeZone: zone });
const clock = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const ruCount = (n, one, few, many) => n % 100 >= 11 && n % 100 <= 14 ? many
  : n % 10 === 1 ? one : n % 10 >= 2 && n % 10 <= 4 ? few : many;
const languages = {
  ru: { today: "Сегодня", week: "Неделя", homework: "ДЗ", loading: "Загружаем расписание…",
    offline: "Обновим, когда появится связь", busy: "Слишком много запросов. Попробуем позже",
    reopen: "Закрой приложение и открой снова из меню бота", test: "Приложение пока в тесте",
    "no-group": "Выбери группу в боте", "no-user": "Открой главное меню в чате бота",
    blocked: "Открой чат с ботом и разблокируй его", close: "Закрыть", menu: "Разделы",
    pdf: "по PDF", plan: "по плану", none: "Пока нет расписания",
    emptyDay: "Пар нет", now: "Сейчас", next: "Дальше", lunch: "Обед", break: "Перемена",
    until: "до", left: "осталось", starts: "Начало в", soon: "До начала",
    over: "Пары на сегодня закончились", firstNext: "Первая пара",
    noToday: "Сегодня пар нет", nearest: "Ближайший день с парами",
    yesterday: "Вчера", tomorrow: "Завтра", min: "мин",
    lessons: n => n + " " + ruCount(n, "пара", "пары", "пар"),
    active: n => n + " " + ruCount(n, "задание", "задания", "заданий"),
    dueToday: "ДЗ на этот день", allHomework: "Все задания",
    upcomingEmpty: "Ближайших заданий нет", emptyHomework: "Пока нет заданий",
    past: "Прошедшие", pastHint: "Срок прошел, но в боте они не отмечены выполненными",
    done: "Выполненные", datePending: "Без даты", tentative: "дата по плану",
    attachments: "Вложения в чате", photos: n => n + " фото",
    files: n => n + " " + ruCount(n, "файл", "файла", "файлов") },
  en: { today: "Today", week: "Week", homework: "Homework", loading: "Loading the timetable…",
    offline: "We’ll refresh when you’re back online", busy: "Too many requests. Try again later",
    reopen: "Close the app and reopen it from the bot menu", test: "The app is still in testing",
    "no-group": "Choose your group in the bot", "no-user": "Open the main menu in the bot chat",
    blocked: "Open the bot chat and unblock the bot", close: "Close", menu: "Sections",
    pdf: "daily PDF", plan: "weekly plan", none: "No timetable yet",
    emptyDay: "No classes", now: "Now", next: "Next", lunch: "Lunch", break: "Break",
    until: "until", left: "left", starts: "Starts at", soon: "Starts in",
    over: "Classes are over for today", firstNext: "First class",
    noToday: "No classes today", nearest: "Next day with classes",
    yesterday: "Yesterday", tomorrow: "Tomorrow", min: "min",
    lessons: n => n + (n === 1 ? " class" : " classes"),
    active: n => n + (n === 1 ? " task" : " tasks"),
    dueToday: "Homework for this day", allHomework: "All homework",
    upcomingEmpty: "Nothing due soon", emptyHomework: "No homework yet",
    past: "Overdue", pastHint: "The date has passed, but they aren’t marked done in the bot",
    done: "Completed", datePending: "Date pending", tentative: "tentative date",
    attachments: "Attachments in the bot chat", photos: n => n + (n === 1 ? " photo" : " photos"),
    files: n => n + (n === 1 ? " file" : " files") },
};
let lang = webApp?.initDataUnsafe?.user?.language_code?.startsWith("en") ? "en" : "ru";
let data, tab = "today", expandedDay = null, open = { past: false, done: false }, inFlight = false;
let notice = "loading";
const words = () => languages[lang];
const make = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
};
const format = options => new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "ru", { ...options, timeZone: "UTC" });
const noon = date => new Date(date + "T12:00:00Z");
const dayDiff = (from, to) => Math.round((noon(to) - noon(from)) / 86400000);
const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const capital = text => text.charAt(0).toUpperCase() + text.slice(1);
const longDate = date => format({ weekday: "long", day: "numeric", month: "long" }).format(noon(date));
const today = () => dateKey.format(new Date());
const lessonsOf = day => day?.events.filter(event => event.type === "lesson") ?? [];
const findDay = date => data.week.days.find(day => day.date === date);

function relativeDate(date) {
  if (!date) return words().datePending;
  const shift = dayDiff(today(), date);
  const label = { [-1]: words().yesterday, 0: words().today, 1: words().tomorrow }[shift];
  return label ? label + " · " + longDate(date) : capital(longDate(date));
}

function chip(text, kind) {
  return make("span", text, "chip" + (kind ? " " + kind : ""));
}

function notes(day, parent) {
  for (const note of day?.notes ?? []) parent.append(make("p", note, "note"));
}

function lessonBody(event, parent) {
  for (const variant of [event, ...event.variants]) {
    parent.append(make("strong", [variant.subject, variant.subgroup].filter(Boolean).join(" · ")));
    const meta = [variant.room, variant.teacher].filter(Boolean).join(" · ");
    if (meta) parent.append(make("p", meta, "meta"));
  }
}

function timeline(day, parent, time) {
  const list = make("div", null, "timeline");
  for (const event of day.events) {
    const span = event.start && event.end ? minutes(event.end) - minutes(event.start) : 0;
    if (event.type !== "lesson") {
      const label = event.subject || words()[event.type];
      list.append(make("p", label + (span > 0 ? " · " + span + " " + words().min : ""), "gap " + event.type));
      continue;
    }
    const past = time && event.end && event.end <= time;
    const active = time && event.start && event.end && event.start <= time && time < event.end;
    const row = make("article", null, "lesson" + (past ? " past" : "") + (active ? " active" : ""));
    row.append(make("span", event.number == null ? "" : String(event.number), "number"));
    const when = make("div", null, "when");
    when.append(make("time", event.start), make("time", event.end));
    const body = make("div", null, "body");
    lessonBody(event, body);
    row.append(when, body);
    list.append(row);
  }
  parent.append(list);
}

function hero(day, time) {
  const lessons = lessonsOf(day);
  const current = day.events.find(event => event.start && event.end && event.start <= time && time < event.end);
  const upcoming = lessons.find(event => event.start && event.start > time);
  const card = make("section", null, "hero");
  if (current?.type === "lesson") {
    card.classList.add("live");
    card.append(make("p", words().now + " · " + words().until + " " + current.end, "eyebrow"));
    lessonBody(current, card);
    const total = minutes(current.end) - minutes(current.start), passed = minutes(time) - minutes(current.start);
    const bar = make("div", null, "bar"), fill = make("span");
    fill.style.width = Math.min(100, Math.max(0, passed / total * 100)).toFixed(1) + "%";
    bar.append(fill);
    card.append(bar, make("p", words().left + " " + (total - passed) + " " + words().min, "meta"));
    if (upcoming) card.append(make("p", words().next + ": " + upcoming.start + " · " + upcoming.subject, "after"));
  } else if (upcoming) {
    const wait = minutes(upcoming.start) - minutes(time);
    const label = current ? (current.subject || words()[current.type]) + " · " + words().until + " " + current.end
      : wait <= 90 ? words().soon + " " + wait + " " + words().min : words().starts + " " + upcoming.start;
    card.append(make("p", label, "eyebrow"));
    lessonBody(upcoming, card);
    card.append(make("p", upcoming.start + "–" + upcoming.end, "meta"));
  } else {
    card.append(make("p", words().over, "eyebrow"));
    const next = data.week.days.find(item => item.date > day.date && lessonsOf(item).length);
    if (next) {
      const first = lessonsOf(next)[0];
      card.append(make("strong", relativeDate(next.date)),
        make("p", words().firstNext + " " + first.start + " · " + first.subject, "meta"));
    }
  }
  return card;
}

function homeworkTeaser(date, parent) {
  const due = data.homework.filter(item => !item.done && item.date === date);
  if (!due.length) return;
  const card = make("button", null, "teaser");
  card.type = "button";
  card.append(make("span", words().dueToday + " · " + due.length, "eyebrow"));
  for (const item of due.slice(0, 4)) card.append(make("strong", item.subject));
  card.addEventListener("click", () => openTab("homework"));
  parent.append(card);
}

function renderToday() {
  const time = clock.format(new Date()), date = today();
  const day = findDay(date);
  const nearest = data.week.days.find(item => item.date > date && lessonsOf(item).length);
  const lessons = lessonsOf(day);
  if (lessons.length) {
    notes(day, content);
    content.append(hero(day, time));
    if (lessons.at(-1).end > time || !nearest) {
      homeworkTeaser(date, content);
      timeline(day, content, time);
    } else {
      homeworkTeaser(nearest.date, content);
      content.append(make("h2", relativeDate(nearest.date) + " · " + words()[nearest.source]));
      notes(nearest, content);
      timeline(nearest, content);
    }
    return;
  }
  notes(day, content);
  const card = make("section", null, "hero");
  card.append(make("p", words().noToday, "eyebrow"));
  if (nearest) card.append(make("strong", relativeDate(nearest.date)),
    make("p", words().nearest + " · " + words()[nearest.source], "meta"));
  else card.append(make("strong", words()[day?.source === "none" || !day ? "none" : "emptyDay"]));
  content.append(card);
  if (nearest) {
    homeworkTeaser(nearest.date, content);
    timeline(nearest, content);
  }
}

function renderWeek() {
  const date = today(), time = clock.format(new Date());
  for (const day of data.week.days.filter(item => item.date >= data.week.from && item.date <= data.week.to)) {
    const lessons = lessonsOf(day), expanded = day.date === expandedDay;
    const card = make("section", null, "day" + (day.date === date ? " today" : "") + (day.date < date ? " past" : ""));
    const head = make("button", null, "day-head");
    head.type = "button";
    head.setAttribute("aria-expanded", String(expanded));
    const tile = make("span", null, "tile");
    tile.append(make("small", format({ weekday: "short" }).format(noon(day.date)).replace(".", "")),
      make("b", format({ day: "numeric" }).format(noon(day.date))));
    const info = make("span", null, "info");
    const summary = lessons.length ? words().lessons(lessons.length) + " · " + lessons[0].start + "–" + lessons.at(-1).end
      : words()[day.source === "none" ? "none" : "emptyDay"];
    info.append(make("b", day.date === date ? words().today : capital(format({ weekday: "long" }).format(noon(day.date)))),
      make("span", summary));
    head.append(tile, info);
    if (day.source !== "none") head.append(chip(words()[day.source], day.source));
    head.addEventListener("click", () => {
      expandedDay = expanded ? null : day.date;
      render();
    });
    card.append(head);
    if (expanded) {
      const body = make("div", null, "day-body");
      notes(day, body);
      if (day.events.length) timeline(day, body, day.date === date ? time : null);
      else body.append(make("p", summary, "meta"));
      card.append(body);
    }
    content.append(card);
  }
}

function homeworkCard(item) {
  const card = make("article", null, "task");
  const head = make("div", null, "task-head");
  head.append(make("strong", item.subject));
  if (item.preliminary) head.append(chip(words().tentative, "plan"));
  card.append(head);
  if (item.text) card.append(make("p", item.text, "text"));
  const { photos, files } = item.media;
  if (photos || files) {
    const counts = [photos && words().photos(photos), files && words().files(files)].filter(Boolean);
    card.append(make("p", words().attachments + " · " + counts.join(", "), "meta clip"));
  }
  return card;
}

function homeworkGroups(items, parent) {
  let date;
  for (const item of items) {
    if (date !== item.date) {
      date = item.date;
      parent.append(make("h2", relativeDate(date), item.date === today() ? "due" : null));
    }
    parent.append(homeworkCard(item));
  }
}

function fold(key, label, items, hint, parent) {
  if (!items.length) return;
  const section = make("section", null, "fold " + key);
  const head = make("button", null, "fold-head");
  head.type = "button";
  head.setAttribute("aria-expanded", String(open[key]));
  head.append(make("span", label), chip(String(items.length), key));
  head.addEventListener("click", () => { open[key] = !open[key]; render(); });
  section.append(head);
  if (open[key]) {
    if (hint) section.append(make("p", hint, "meta"));
    homeworkGroups(items, section);
  }
  parent.append(section);
}

function renderHomework() {
  if (!data.homework.length) {
    content.append(make("p", words().emptyHomework, "empty"));
    return;
  }
  const date = today(), active = data.homework.filter(item => !item.done);
  const upcoming = active.filter(item => !item.date || item.date >= date);
  const past = active.filter(item => item.date && item.date < date).sort((a, b) => b.date.localeCompare(a.date));
  if (upcoming.length) homeworkGroups(upcoming, content);
  else content.append(make("p", words().upcomingEmpty, "empty"));
  fold("past", words().past, past, words().pastHint, content);
  fold("done", words().done, data.homework.filter(item => item.done), null, content);
}

function updateBack() {
  if (tab !== "today" || expandedDay) webApp?.BackButton?.show();
  else webApp?.BackButton?.hide();
}

function heading() {
  if (!data) return "";
  const group = data.group.label;
  if (tab === "today") return capital(longDate(today())) + " · " + group;
  if (tab === "week") return format({ day: "numeric", month: "long" }).formatRange(noon(data.week.from), noon(data.week.to)) + " · " + group;
  return group + " · " + words().active(data.homework.filter(item => !item.done).length);
}

function render() {
  document.documentElement.lang = lang;
  title.textContent = words()[tab];
  subtitle.textContent = heading();
  status.hidden = !notice;
  status.textContent = words()[notice] ?? "";
  progress.hidden = !inFlight;
  content.replaceChildren();
  tabs.hidden = !data;
  tabs.setAttribute("aria-label", words().menu);
  for (const button of tabs.querySelectorAll("button")) {
    button.querySelector("span").textContent = words()[button.dataset.tab];
    if (button.dataset.tab === tab) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  if (data) ({ today: renderToday, week: renderWeek, homework: renderHomework })[tab]();
  else if (["no-group", "no-user", "blocked", "reopen", "test"].includes(notice) && webApp) {
    const close = make("button", words().close, "close");
    close.addEventListener("click", () => webApp.close());
    content.append(close);
  }
  updateBack();
}

const cacheName = "mgmk.app.v0";
const bytes = new TextEncoder();
const base64 = value => btoa(Array.from(new Uint8Array(value), byte => String.fromCharCode(byte)).join(""));
const decode64 = value => Uint8Array.from(atob(value), letter => letter.charCodeAt(0));
const authDate = Number(new URLSearchParams(initData).get("auth_date")) * 1000;
const validAge = () => Number.isFinite(authDate) && Date.now() >= authDate - 300000 && Date.now() <= authDate + 86400000;
const cacheKey = initData && validAge() && crypto.subtle.digest("SHA-256", bytes.encode("mgmk-v0:" + initData))
  .then(hash => crypto.subtle.importKey("raw", hash, "AES-GCM", false, ["encrypt", "decrypt"]));

async function loadCache() {
  if (!cacheKey) return null;
  try {
    const item = JSON.parse(localStorage.getItem(cacheName));
    if (!item || item.payload.length > 90000) return null;
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decode64(item.iv) }, await cacheKey, decode64(item.payload));
    const value = JSON.parse(new TextDecoder().decode(plain));
    return value.status === "ready" ? value : null;
  } catch { return null; }
}

async function saveCache(value) {
  if (!cacheKey) return;
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const payload = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await cacheKey, bytes.encode(JSON.stringify(value)));
    localStorage.setItem(cacheName, JSON.stringify({ iv: base64(iv), payload: base64(payload) }));
  } catch { /* Storage is optional, including in Telegram Web. */ }
}

function discardCache() {
  try { localStorage.removeItem(cacheName); } catch { /* Storage is optional. */ }
}

async function refresh() {
  if (inFlight) return;
  if (!initData || !validAge()) {
    data = null;
    notice = initData ? "reopen" : "test";
    render();
    return;
  }
  inFlight = true;
  notice = data ? null : "loading";
  render();
  try {
    const response = await fetch("./api/bootstrap", { method: "POST", cache: "no-store",
      headers: { authorization: "tma " + initData }, signal: AbortSignal.timeout(10000) });
    if (response.status === 403 || response.status === 404) {
      data = null;
      discardCache();
      notice = validAge() ? "test" : "reopen";
    } else if (response.status === 429) notice = "busy";
    else if (!response.ok) throw new Error("Bootstrap unavailable");
    else {
      const result = await response.json();
      lang = result.lang === "en" ? "en" : "ru";
      if (result.status === "ready") {
        data = result;
        notice = null;
        void saveCache(result);
      } else {
        data = null;
        discardCache();
        notice = result.status;
      }
    }
  } catch { notice = "offline"; }
  finally { inFlight = false; render(); }
}

function openTab(name) {
  tab = name;
  expandedDay = name === "week" && data && today() >= data.week.from && today() <= data.week.to ? today() : null;
  open = { past: false, done: false };
  render();
  window.scrollTo(0, 0);
}

tabs.addEventListener("click", event => {
  const target = event.target.closest("button[data-tab]");
  if (target) openTab(target.dataset.tab);
});
webApp?.BackButton?.onClick(() => {
  if (tab === "week" && expandedDay) {
    expandedDay = null;
    render();
  } else openTab("today");
});
webApp?.ready();
webApp?.expand();
data = await loadCache();
if (data) lang = data.lang;
void refresh();
window.addEventListener("online", refresh);
window.setInterval(() => {
  if (data && !validAge()) {
    data = null;
    discardCache();
    notice = "reopen";
    render();
  } else if (data && tab === "today") render();
}, 30000);
