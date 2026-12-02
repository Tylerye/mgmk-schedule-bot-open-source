const webApp = window.Telegram?.WebApp;
const initData = webApp?.initData ?? "";
const tabs = document.querySelector("#tabs"), content = document.querySelector("#content");
const status = document.querySelector("#status"), progress = document.querySelector("#progress");
const title = document.querySelector("#title"), subtitle = document.querySelector("#subtitle");
const zone = "Europe/Minsk";
const dateKey = new Intl.DateTimeFormat("sv-SE", { timeZone: zone });
const clock = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const languages = {
  ru: { today: "Сегодня", week: "Неделя", homework: "ДЗ", loading: "Загружаем расписание…",
    offline: "Обновим, когда появится связь", busy: "Слишком много запросов. Попробуем позже",
    reopen: "Закрой приложение и открой снова из меню бота", test: "Приложение пока в тесте",
    "no-group": "Выбери группу в боте", "no-user": "Открой главное меню в чате бота",
    blocked: "Открой чат с ботом и разблокируй его", close: "Закрыть", menu: "Разделы",
    pdf: "По PDF", plan: "Предварительно (план)", none: "Пока нет расписания",
    emptyDay: "Пар нет", current: "Сейчас", next: "Дальше", lunch: "Обед", break: "Перемена",
    nearest: "Ближайший день с парами", done: "Выполненные", emptyHomework: "Пока нет заданий",
    datePending: "Без даты", attachments: "Вложения в чате", photos: "фото",
    files: n => n % 100 >= 11 && n % 100 <= 14 ? "файлов" : ({ 1: "файл", 2: "файла", 3: "файла", 4: "файла" })[n % 10] ?? "файлов" },
  en: { today: "Today", week: "Week", homework: "Homework", loading: "Loading the timetable…",
    offline: "We’ll refresh when you’re back online", busy: "Too many requests. Try again later",
    reopen: "Close the app and reopen it from the bot menu", test: "The app is still in testing",
    "no-group": "Choose your group in the bot", "no-user": "Open the main menu in the bot chat",
    blocked: "Open the bot chat and unblock the bot", close: "Close", menu: "Sections",
    pdf: "Daily PDF", plan: "Tentative (weekly plan)", none: "No timetable yet",
    emptyDay: "No classes", current: "Now", next: "Next", lunch: "Lunch", break: "Break",
    nearest: "Next day with classes", done: "Completed", emptyHomework: "No homework yet",
    datePending: "Date pending", attachments: "Attachments in the bot chat", photos: "photos",
    files: n => n === 1 ? "file" : "files" },
};
let lang = webApp?.initDataUnsafe?.user?.language_code?.startsWith("en") ? "en" : "ru";
let data, tab = "today", expandedDay = null, doneOpen = false, inFlight = false;
let notice = "loading";
const words = () => languages[lang];
const make = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
};
const dayLabel = date => date ? new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "ru", {
  weekday: "long", day: "numeric", month: "long", timeZone: zone,
}).format(new Date(date + "T12:00:00Z")) : words().datePending;

function dayEvents(day, parent, time) {
  if (!day?.events.length) parent.append(make("p", words()[day?.source === "none" || !day ? "none" : "emptyDay"], "muted"));
  for (const note of day?.notes ?? []) parent.append(make("p", note, "card"));
  const next = time && day?.events.find(event => event.type === "lesson" && event.start && event.start > time);
  for (const event of day?.events ?? []) {
    const active = time && event.start && event.end && event.start <= time && time < event.end;
    const row = make("article", null, "event" + (active ? " current" : "") + (event.type === "lesson" ? "" : " compact"));
    const timing = [event.start, event.end].filter(Boolean).join("–");
    const label = event === next ? words().next : active ? words().current : "";
    const left = make("div");
    left.append(make("time", timing), make("p", label, "muted"));
    row.append(left);
    const right = make("div");
    if (event.type === "lesson") {
      for (const variant of [event, ...event.variants]) {
        right.append(make("strong", [variant.subject, variant.subgroup].filter(Boolean).join(" · ")),
          make("p", [variant.room, variant.teacher].filter(Boolean).join(" · "), "muted"));
      }
    } else right.append(make("strong", event.subject || words()[event.type]));
    row.append(right);
    parent.append(row);
  }
}

function renderToday() {
  const now = new Date(), today = dateKey.format(now);
  const day = data.week.days.find(item => item.date === today);
  const nearest = !day?.events.some(event => event.type === "lesson")
    && data.week.days.find(item => item.date > today && item.events.some(event => event.type === "lesson"));
  if (nearest) {
    for (const note of day?.notes ?? []) content.append(make("p", note, "card"));
    content.append(make("h2", words().nearest + " · " + dayLabel(nearest.date)), make("p", words()[nearest.source], "muted"));
    dayEvents(nearest, content);
  } else dayEvents(day, content, clock.format(now));
}

function renderWeek() {
  for (const day of data.week.days.filter(item => item.date >= data.week.from && item.date <= data.week.to)) {
    const details = make("details");
    details.open = day.date === expandedDay;
    details.append(make("summary", dayLabel(day.date) + " · " + words()[day.source]));
    dayEvents(day, details);
    details.addEventListener("toggle", () => {
      if (details.open) {
        expandedDay = day.date;
        for (const other of content.querySelectorAll("details")) if (other !== details) other.open = false;
      } else if (expandedDay === day.date) expandedDay = null;
      updateBack();
    });
    content.append(details);
  }
}

function homeworkItems(items, parent) {
  let date;
  for (const item of items) {
    if (date !== item.date) {
      date = item.date;
      parent.append(make("h2", dayLabel(date)));
    }
    const card = make("article", null, "card");
    card.append(make("strong", item.subject));
    if (item.preliminary) card.append(make("p", words().plan, "muted"));
    if (item.text) card.append(make("p", item.text));
    const { photos, files } = item.media;
    if (photos || files) {
      const counts = [photos && photos + " " + (lang === "en" && photos === 1 ? "photo" : words().photos),
        files && files + " " + words().files(files)].filter(Boolean);
      card.append(make("p", words().attachments + " · " + counts.join(", "), "muted"));
    }
    parent.append(card);
  }
}

function renderHomework() {
  homeworkItems(data.homework.filter(item => !item.done), content);
  const done = data.homework.filter(item => item.done);
  if (done.length) {
    const details = make("details");
    details.open = doneOpen;
    details.append(make("summary", words().done + " · " + done.length));
    homeworkItems(done, details);
    details.addEventListener("toggle", () => { doneOpen = details.open; updateBack(); });
    content.append(details);
  }
  if (!data.homework.length) content.append(make("p", words().emptyHomework, "muted"));
}

function updateBack() {
  if (tab !== "today" || expandedDay || doneOpen) webApp?.BackButton?.show();
  else webApp?.BackButton?.hide();
}

function render() {
  document.documentElement.lang = lang;
  title.textContent = words()[tab];
  subtitle.textContent = data ? data.group.label + (tab === "today" ? " · " + dayLabel(dateKey.format(new Date())) : "") : "";
  status.hidden = !notice;
  status.textContent = words()[notice] ?? "";
  progress.hidden = !inFlight;
  content.replaceChildren();
  tabs.hidden = !data;
  tabs.setAttribute("aria-label", words().menu);
  for (const button of tabs.querySelectorAll("button")) {
    button.textContent = words()[button.dataset.tab];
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

tabs.addEventListener("click", event => {
  const target = event.target.closest("button[data-tab]");
  if (!target) return;
  tab = target.dataset.tab;
  expandedDay = null;
  doneOpen = false;
  render();
});
webApp?.BackButton?.onClick(() => {
  if (expandedDay) expandedDay = null;
  else if (doneOpen) doneOpen = false;
  else tab = "today";
  render();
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
