const webApp = window.Telegram?.WebApp;
const initData = webApp?.initData ?? "";
const atLeast = version => Boolean(webApp?.isVersionAtLeast?.(version));
const lowAndroid = /\bTelegram-Android\/[^\s]+\s+\([^)]*;\s*LOW\)/i.test(navigator.userAgent);
if (lowAndroid || navigator.deviceMemory <= 2)
  document.body.classList.add("lite");
const island = document.querySelector("#island"), glider = island.querySelector(".glider");
const content = document.querySelector("#content"), status = document.querySelector("#status");
const progress = document.querySelector("#progress");
const title = document.querySelector("#title"), subtitle = document.querySelector("#subtitle");
const zone = "Europe/Minsk";
const dateKey = new Intl.DateTimeFormat("sv-SE", { timeZone: zone });
const clock = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const ruCount = (n, one, few, many) => n % 100 >= 11 && n % 100 <= 14 ? many
  : n % 10 === 1 ? one : n % 10 >= 2 && n % 10 <= 4 ? few : many;
const languages = {
  ru: { schedule: "Расписание", homework: "ДЗ", find: "Найти", profile: "Профиль", loading: "Загружаем расписание…",
    offline: "Обновим, когда появится связь", busy: "Слишком много запросов. Попробуй чуть позже",
    reopen: "Закрой приложение и открой снова из меню бота", test: "Приложение пока в тесте",
    "no-group": "Выбери группу в боте", "no-user": "Открой главное меню в чате бота",
    blocked: "Открой чат с ботом и разблокируй его", close: "Закрыть", menu: "Разделы",
    pdf: "по PDF", plan: "по плану", none: "Пока нет расписания",
    emptyDay: "Пар нет", now: "Сейчас", next: "Дальше", lunch: "Обед", break: "Перемена",
    until: "до", left: "осталось", starts: "Начало в", soon: "До начала",
    over: "Пары на сегодня закончились", firstNext: "Первая пара",
    noToday: "Сегодня пар нет", nearest: "Ближайший день с парами", today: "Сегодня",
    yesterday: "Вчера", tomorrow: "Завтра", min: "мин",
    active: n => n + " " + ruCount(n, "задание", "задания", "заданий"),
    dueToday: "ДЗ на этот день", upcomingEmpty: "Ближайших заданий нет", emptyHomework: "Пока нет заданий",
    past: "Прошедшие", pastHint: "Срок прошел, но они не отмечены выполненными",
    done: "Выполненные", datePending: "Без даты", tentative: "по плану",
    attachments: "Вложения", photos: n => n + " фото", files: n => n + " " + ruCount(n, "файл", "файла", "файлов"),
    add: "Добавить", newTask: "Новое задание", task: "Задание", subject: "Предмет", date: "Срок", noDate: "Без даты",
    text: "Что задали", save: "Сохранить", saved: "Сохранено", markDone: "Выполнено", reopenTask: "Вернуть в активные",
    remove: "Удалить", sure: "Точно удалить?", addPhoto: "Фото", addFile: "Файл",
    clearMedia: "Удалить все вложения", sureMedia: "Точно удалить все?", uploading: (i, n) => "Отправляем " + i + " из " + n + "…",
    tooBig: "Файл слишком большой", badType: "Такой файл не подойдет", limit: "Больше вложений добавить нельзя",
    failed: "Не получилось. Попробуй еще раз", retry: "Подожди секунду и повтори", textFirst: "Сначала напиши текст задания", needSubject: "Выбери предмет",
    fileInChat: "Этот файл можно открыть в чате с ботом", dropSoon: "Удаление по одному появится после обновления бота",
    uploadBusy: "Проверь фото в чате с ботом и обнови ДЗ. Новую попытку можно через пару минут",
    cut: n => "Лишние не добавлены: осталось место для " + n,
    removePhoto: "Удалить фото", sureOne: "Точно удалить это фото?",
    groups: "Группы", teachers: "Преподаватели", rooms: "Кабинеты", search: "Поиск", back: "‹ Назад",
    freeNow: "Свободны сейчас", freeAt: time => "Свободны на паре в " + time, freeUntil: time => "до " + time,
    freeAll: "весь день", noClasses: "Сегодня пар нет", classesOver: "Пары закончились",
    nothingFound: "Ничего не нашли", findSoon: "Поиск появится после обновления бота",
    settingsSoon: "Настройки появятся после обновления бота", nothing: "Пар нет",
    group: "Группа", language: "Язык", notifications: "Уведомления", sound: "Со звуком",
    changes: "Сообщать об изменениях", autoPin: "Закреплять расписание", paused: "Пауза рассылки",
    afterLesson: "ДЗ после урока", keep: "Оставлять", markDoneMode: "Отмечать", deleteMode: "Удалять",
    change: "Сменить", choose: "Выбери группу", gym: "Спортзал", floor: n => n + " этаж", other: "Другие" },
  en: { schedule: "Timetable", homework: "Homework", find: "Find", profile: "Profile", loading: "Loading the timetable…",
    offline: "We’ll refresh when you’re back online", busy: "Too many requests. Try again later",
    reopen: "Close the app and reopen it from the bot menu", test: "The app is still in testing",
    "no-group": "Choose your group in the bot", "no-user": "Open the main menu in the bot chat",
    blocked: "Open the bot chat and unblock the bot", close: "Close", menu: "Sections",
    pdf: "daily PDF", plan: "weekly plan", none: "No timetable yet",
    emptyDay: "No classes", now: "Now", next: "Next", lunch: "Lunch", break: "Break",
    until: "until", left: "left", starts: "Starts at", soon: "Starts in",
    over: "Classes are over for today", firstNext: "First class",
    noToday: "No classes today", nearest: "Next day with classes", today: "Today",
    yesterday: "Yesterday", tomorrow: "Tomorrow", min: "min",
    active: n => n + (n === 1 ? " task" : " tasks"),
    dueToday: "Homework for this day", upcomingEmpty: "Nothing due soon", emptyHomework: "No homework yet",
    past: "Overdue", pastHint: "The date has passed, but they aren’t marked done",
    done: "Completed", datePending: "Date pending", tentative: "planned",
    attachments: "Attachments", photos: n => n + (n === 1 ? " photo" : " photos"), files: n => n + (n === 1 ? " file" : " files"),
    add: "Add", newTask: "New task", task: "Task", subject: "Subject", date: "Due", noDate: "No date",
    text: "Task", save: "Save", saved: "Saved", markDone: "Done", reopenTask: "Mark as active",
    remove: "Delete", sure: "Delete for sure?", addPhoto: "Photo", addFile: "File",
    clearMedia: "Remove all attachments", sureMedia: "Remove them all?", uploading: (i, n) => "Uploading " + i + " of " + n + "…",
    tooBig: "The file is too large", badType: "This file type isn’t supported", limit: "No more attachments allowed",
    failed: "That didn’t work. Try again", retry: "Wait a second and try again", textFirst: "Write the task text first", needSubject: "Choose a subject",
    fileInChat: "You can open this file in the bot chat", dropSoon: "Removing one attachment arrives with the next bot update",
    uploadBusy: "Check the bot chat and refresh homework. You can retry in a couple of minutes",
    cut: n => "Extra files skipped: room left for " + n,
    removePhoto: "Delete photo", sureOne: "Delete this photo?",
    groups: "Groups", teachers: "Teachers", rooms: "Rooms", search: "Search", back: "‹ Back",
    freeNow: "Free now", freeAt: time => "Free for the class at " + time, freeUntil: time => "until " + time,
    freeAll: "all day", noClasses: "No classes today", classesOver: "Classes are over",
    nothingFound: "Nothing found", findSoon: "Search arrives with the next bot update",
    settingsSoon: "Settings arrive with the next bot update", nothing: "No classes",
    group: "Group", language: "Language", notifications: "Notifications", sound: "With sound",
    changes: "Notify about changes", autoPin: "Pin the timetable", paused: "Pause delivery",
    afterLesson: "Homework after class", keep: "Keep", markDoneMode: "Mark done", deleteMode: "Delete",
    change: "Change", choose: "Choose a group", gym: "Gym", floor: n => "Floor " + n, other: "Other" },
};
let lang = webApp?.initDataUnsafe?.user?.language_code?.startsWith("en") ? "en" : "ru";
let data, tab = "schedule", day = null, open = { past: false, done: false }, refreshing = false, foregroundRefresh = false, notice = "loading";
let sheet = null, flash = null, pending = null, confirm = null, picker = false, viewer = null;
const find = { kind: "group", query: "", lists: {}, detail: null, day: null, loading: false, error: null };
const words = () => languages[lang];
const tabNames = ["schedule", "homework", "find", "profile"];
const v1 = () => Boolean(data?.settings);
const make = (tag, text, className) => {
  const element = document.createElement(tag);
  if (tag === "img") element.draggable = false;
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
};
const button = (text, className, action) => {
  const element = make("button", text, className);
  element.type = "button";
  if (action) element.addEventListener("click", action);
  return element;
};
const format = options => new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "ru", { ...options, timeZone: "UTC" });
const noon = date => new Date(date + "T12:00:00Z");
const dayDiff = (from, to) => Math.round((noon(to) - noon(from)) / 86400000);
const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const capital = text => text.charAt(0).toUpperCase() + text.slice(1);
const longDate = date => format({ weekday: "long", day: "numeric", month: "long" }).format(noon(date));
const shortDate = date => format({ weekday: "short", day: "numeric", month: "short" }).format(noon(date)).replaceAll(".", "");
const today = () => dateKey.format(new Date());
const lessonsOf = item => item?.events.filter(event => event.type === "lesson") ?? [];
const haptic = kind => { try { if (atLeast("6.1")) kind === "select" ? webApp.HapticFeedback.selectionChanged()
  : webApp.HapticFeedback.notificationOccurred(kind); } catch { /* Desktop has no haptics. */ } };
const fold = value => String(value ?? "").normalize("NFKC").toLowerCase().replaceAll("ё", "е").replace(/[\s.]+/gu, " ").trim();
// PDF cells print "Захарчук ДД", "Захарчук Д Д" or "Захарчук Д.Д."; show one form.
// Display only: snapshots keep the source text so hashes never change.
const person = raw => {
  const match = /^(\p{Lu}[\p{L}'’-]+)\s*(\p{Lu})\.?\s*(\p{Lu})?\.?$/u.exec(String(raw ?? "").trim());
  return match ? match[1] + " " + match[2] + "." + (match[3] ? match[3] + "." : "") : String(raw ?? "");
};
const roomName = raw => /^СЗ\b|^СЗ-?$/iu.test(String(raw ?? "").trim())
  ? words().gym + String(raw).replace(/^СЗ-?/iu, " ").trimEnd() : String(raw ?? "");

function relativeDate(date) {
  if (!date) return words().datePending;
  const label = { [-1]: words().yesterday, 0: words().today, 1: words().tomorrow }[dayDiff(today(), date)];
  return label ? label + " · " + longDate(date) : capital(longDate(date));
}

const chip = (text, kind) => make("span", text, "chip" + (kind ? " " + kind : ""));
function notes(item, parent) {
  for (const note of item?.notes ?? []) parent.append(make("p", note, "note"));
}

function lessonBody(event, parent) {
  for (const variant of [event, ...(event.variants ?? [])]) {
    parent.append(make("strong", [variant.subject, variant.subgroup].filter(Boolean).join(" · ")));
    const meta = [roomName(variant.room), person(variant.teacher)].filter(Boolean).join(" · ");
    if (meta) parent.append(make("p", meta, "meta"));
  }
  if (event.groups?.length) parent.append(make("p", event.groups.join(", "), "meta groups"));
}

function timeline(item, parent, time) {
  const list = make("div", null, "timeline");
  for (const event of item.events) {
    if (event.type !== "lesson") {
      const label = event.subject || words()[event.type] || words().break;
      const span = event.start && event.end ? minutes(event.end) - minutes(event.start) : 0;
      list.append(make("p", label + (span > 0 ? " · " + span + " " + words().min : ""), "gap" + (event.type === "lunch" ? " lunch" : "")));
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

function hero(item, days, time) {
  const lessons = lessonsOf(item);
  const current = item.events.find(event => event.start && event.end && event.start <= time && time < event.end);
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
    const label = current ? (current.subject || words()[current.type] || words().break) + " · " + words().until + " " + current.end
      : wait <= 90 ? words().soon + " " + wait + " " + words().min : words().starts + " " + upcoming.start;
    card.append(make("p", label, "eyebrow"));
    lessonBody(upcoming, card);
    card.append(make("p", upcoming.start + "–" + upcoming.end, "meta"));
  } else {
    card.append(make("p", words().over, "eyebrow"));
    const next = days.find(other => other.date > item.date && lessonsOf(other).length);
    if (next) {
      const first = lessonsOf(next)[0];
      const jump = button(null, "jump", () => selectDay(next.date));
      jump.append(make("strong", relativeDate(next.date)), make("p", words().firstNext + " " + first.start + " · " + first.subject, "meta"));
      card.append(jump);
    }
  }
  return card;
}

// Day strip shared by the timetable and the Find details.
function defaultDay(days) {
  const date = today();
  if (days.some(item => item.date === date)) return date;
  return days.find(item => item.date > date && lessonsOf(item).length)?.date ?? days[0]?.date ?? date;
}

function strip(days, selected, choose) {
  const row = make("div", null, "strip");
  for (const item of days) {
    const chipButton = button(null, "strip-day" + (item.date === selected ? " selected" : "") + (item.date === today() ? " today" : "")
      + (item.date < today() ? " gone" : ""), () => choose(item.date));
    chipButton.append(make("small", format({ weekday: "short" }).format(noon(item.date)).replace(".", "")),
      make("b", format({ day: "numeric" }).format(noon(item.date))));
    if (item.date === selected) chipButton.setAttribute("aria-current", "date");
    row.append(chipButton);
  }
  queueMicrotask(() => row.querySelector(".selected")?.scrollIntoView({ block: "nearest", inline: "center" }));
  return row;
}

function dayView(item, days, parent, { teaser = false } = {}) {
  const date = today(), time = clock.format(new Date());
  if (!item) { parent.append(make("p", words().none, "empty")); return; }
  const lessons = lessonsOf(item);
  const head = make("div", null, "day-title");
  head.append(make("h2", relativeDate(item.date)));
  if (item.source !== "none") head.append(chip(words()[item.source], item.source));
  parent.append(head);
  notes(item, parent);
  if (item.date === date && lessons.length) parent.append(hero(item, days, time));
  if (teaser) homeworkTeaser(item.date, parent);
  if (item.events.length) timeline(item, parent, item.date === date ? time : null);
  else parent.append(make("p", item.source === "none" ? words().none : words().nothing, "empty"));
}

function homeworkTeaser(date, parent) {
  const due = data.homework.filter(item => !item.done && item.date === date);
  if (!due.length) return;
  const card = make("section", null, "teaser");
  card.append(button(words().dueToday + " · " + due.length, "eyebrow", () => openTab("homework")));
  for (const item of due.slice(0, 4)) card.append(button(item.subject, "teaser-subject", () => openSheet(item.id)));
  parent.append(card);
}

const scheduleDays = () => [...data.week.days].sort((a, b) => a.date.localeCompare(b.date));
function selectDay(date) {
  day = date;
  haptic("select");
  render();
}

function renderSchedule() {
  const days = scheduleDays(), selected = day ?? defaultDay(days);
  content.append(strip(days, selected, selectDay));
  dayView(days.find(item => item.date === selected), days, content, { teaser: true });
}

// Homework ------------------------------------------------------------------
const findTask = id => id == null ? null : data?.homework.find(item => item.id === id);
const photosOf = item => (item?.media ?? []).filter(file => file.type === "photo");
function homeworkCard(item) {
  const card = v1() && item.id ? button(null, "task", () => openSheet(item.id)) : make("article", null, "task");
  const head = make("div", null, "task-head");
  head.append(make("strong", item.subject));
  if (item.preliminary) head.append(chip(words().tentative, "plan"));
  card.append(head);
  if (item.text) card.append(make("p", item.text, "text"));
  const media = Array.isArray(item.media) ? { photos: photosOf(item).length, files: item.media.length - photosOf(item).length } : item.media ?? {};
  if (media.photos || media.files) {
    const counts = [media.photos && words().photos(media.photos), media.files && words().files(media.files)].filter(Boolean);
    card.append(make("p", words().attachments + " · " + counts.join(", "), "meta clip"));
  }
  return card;
}

function homeworkGroups(items, parent) {
  let date;
  for (const item of items) {
    if (date !== item.date) {
      date = item.date;
      parent.append(make("h2", relativeDate(date)));
    }
    parent.append(homeworkCard(item));
  }
}

function folded(key, label, items, hint, parent) {
  if (!items.length) return;
  const section = make("section", null, "fold " + key);
  const head = button(null, "fold-head", () => { open[key] = !open[key]; render(); });
  head.setAttribute("aria-expanded", String(open[key]));
  head.append(make("span", label), chip(String(items.length), key));
  section.append(head);
  if (open[key]) {
    if (hint) section.append(make("p", hint, "meta"));
    homeworkGroups(items, section);
  }
  parent.append(section);
}

function renderHomework() {
  if (v1()) content.append(button("+ " + words().add, "primary wide", () => openSheet("new")));
  if (!data.homework.length) { content.append(make("p", words().emptyHomework, "empty")); return; }
  const date = today(), active = data.homework.filter(item => !item.done);
  const upcoming = active.filter(item => !item.date || item.date >= date);
  const past = active.filter(item => item.date && item.date < date).sort((a, b) => b.date.localeCompare(a.date));
  if (upcoming.length) homeworkGroups(upcoming, content);
  else content.append(make("p", words().upcomingEmpty, "empty"));
  folded("past", words().past, past, words().pastHint, content);
  folded("done", words().done, data.homework.filter(item => item.done), null, content);
}

function openSheet(id) {
  sheet = { id, draft: null, files: [] };
  confirm = null;
  flash = null;
  render();
  window.scrollTo(0, 0);
}

function field(label, control) {
  const wrap = make("div", null, "field");
  wrap.append(make("span", label, "meta"), control);
  return wrap;
}

// Own date chips instead of the system picker; only dates the bot accepts.
function dateChips(options, current, choose, disabled) {
  const row = make("div", null, "date-chips");
  for (const option of options) {
    const item = button(null, "date-chip" + (option.value === current ? " on" : ""), () => choose(option.value));
    item.append(make("b", option.label));
    if (option.hint) item.append(make("small", option.hint));
    item.setAttribute("aria-pressed", String(option.value === current));
    item.disabled = disabled;
    row.append(item);
  }
  return row;
}

function dateLabel(date) {
  const shift = dayDiff(today(), date);
  return shift === 0 ? words().today : shift === 1 ? words().tomorrow : capital(shortDate(date));
}

function pickFiles(kind, multiple, onPick) {
  const input = make("input");
  input.type = "file";
  input.multiple = multiple;
  input.accept = kind === "p" ? "image/jpeg,image/png,image/webp,image/heic" : ".pdf,.docx,.xlsx,.pptx,.txt";
  input.addEventListener("change", () => onPick([...input.files]));
  input.click();
}

function localFiles(files, parent, busy) {
  if (!files.length) return;
  const grid = make("div", null, "thumbs");
  files.forEach((entry, index) => {
    const tile = button(null, entry.kind === "p" ? "thumb" : "file", () => { files.splice(index, 1); render(); });
    tile.disabled = busy;
    if (entry.kind === "p") {
      const image = make("img");
      image.alt = entry.file.name;
      entry.url ??= URL.createObjectURL(entry.file);
      image.src = entry.url;
      tile.append(image, make("span", "✕", "thumb-x"));
    } else tile.append(make("span", "📄", "file-icon"), make("span", entry.file.name, "file-name"), make("span", "✕", "file-x"));
    grid.append(tile);
  });
  parent.append(grid);
}

function renderSheet() {
  const isNew = sheet.id === "new", item = isNew ? null : findTask(sheet.id);
  if (!isNew && !item) { sheet = null; renderHomework(); return; }
  const busy = Boolean(pending);
  const form = make("section", null, "sheet");
  if (isNew) {
    const subjects = make("div", null, "subject-chips");
    for (const entry of data.subjects ?? []) {
      const option = button(entry.label, "date-chip" + (entry.key === sheet.subject ? " on" : ""), () => {
        sheet.subject = entry.key;
        sheet.date = undefined;
        haptic("select");
        render();
      });
      option.disabled = busy;
      subjects.append(option);
    }
    form.append(field(words().subject, subjects));
  } else {
    const head = make("div", null, "task-head");
    head.append(make("strong", item.subject));
    if (item.done) head.append(chip(words().done, "done"));
    form.append(head, make("p", relativeDate(item.date) + (item.preliminary ? " · " + words().tentative : ""), "meta"));
  }
  const text = make("textarea");
  text.enterKeyHint = "done";
  text.maxLength = 1000;
  text.rows = 4;
  text.value = sheet.draft ?? item?.text ?? "";
  text.disabled = busy;
  text.addEventListener("input", () => { sheet.draft = text.value; });
  text.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      text.blur();
    }
  });
  form.append(field(words().text, text));

  const allowed = isNew ? (data.subjects ?? []).find(entry => entry.key === sheet.subject)?.dates ?? [] : item.dates ?? [];
  const options = allowed.map(entry => ({ value: entry.date, label: dateLabel(entry.date), hint: entry.preliminary ? words().tentative : null }));
  if (isNew) options.unshift({ value: "", label: words().noDate });
  else if (item.date && !allowed.some(entry => entry.date === item.date))
    options.unshift({ value: item.date, label: dateLabel(item.date), hint: item.preliminary ? words().tentative : null });
  const current = sheet.date ?? item?.date ?? "";
  if ((isNew && sheet.subject) || (!isNew && !item.done && options.length > 1))
    form.append(field(words().date, dateChips(options, current, value => { sheet.date = value; haptic("select"); render(); }, busy)));

  if (isNew) {
    const box = make("div", null, "media");
    box.append(make("span", words().attachments, "meta"));
    localFiles(sheet.files, box, busy);
    const row = make("div", null, "actions");
    const add = kind => pickFiles(kind, true, files => { sheet.files.push(...files.map(file => ({ file, kind }))); render(); });
    row.append(button("+ " + words().addPhoto, "secondary", () => add("p")), button("+ " + words().addFile, "secondary", () => add("d")));
    for (const control of row.querySelectorAll("button")) control.disabled = busy;
    box.append(row);
    form.append(box);
  }

  const actions = make("div", null, "actions");
  actions.append(button(words().save, "primary", () => save(isNew, item, text.value.trim())));
  if (!isNew) {
    actions.append(button(item.done ? words().reopenTask : words().markDone, "secondary",
      () => act({ action: (item.done ? "hw:reopen:" : "hw:done:") + item.id })));
    actions.append(button(confirm === "remove" ? words().sure : words().remove, "danger", () => {
      if (confirm !== "remove") { confirm = "remove"; return render(); }
      act({ action: "hw:remove:" + item.id }, () => { sheet = null; });
    }));
  }
  for (const control of actions.querySelectorAll("button")) control.disabled = busy;
  form.append(actions);
  if (pending?.total) form.append(make("p", words().uploading(pending.index, pending.total), "meta"));
  if (flash) form.append(make("p", flash, "flash"));
  if (!isNew) form.append(attachments(item, busy));
  content.append(form);
}

async function save(isNew, item, value) {
  if (!value) return say(words().textFirst);
  if (isNew) {
    if (!sheet.subject) return say(words().needSubject);
    const before = new Set(data.homework.map(entry => entry.id));
    const files = sheet.files;
    return act({ action: "hw:add", subject: sheet.subject, date: sheet.date || null, text: value }, async () => {
      const created = data.homework.find(entry => !before.has(entry.id));
      sheet = created ? { id: created.id, draft: null, files: [] } : null;
      if (created && files.length) await uploadAll(created, files);
    });
  }
  const steps = [];
  if (value !== item.text) steps.push({ action: "hw:set", id: item.id, text: value });
  if (sheet.date && sheet.date !== item.date) steps.push({ action: "hw:move:" + item.id + ":" + sheet.date });
  if (!steps.length) { sheet = null; return render(); }
  return actSeries(steps, () => { sheet = { id: item.id, draft: null, files: [] }; flash = words().saved; });
}

// Attachments: never file_id on the client; bytes come through our Worker.
const photoUrls = new Map();
async function photoUrl(item, index) {
  const key = item.id + ":" + index;
  if (!photoUrls.has(key)) photoUrls.set(key, (async () => {
    const response = await api("file", { itemId: String(item.id), index }, { raw: true });
    return URL.createObjectURL(await response.blob());
  })().catch(error => { photoUrls.delete(key); throw error; }));
  return photoUrls.get(key);
}

function attachments(item, busy) {
  const box = make("section", null, "media");
  box.append(make("h2", words().attachments));
  const grid = make("div", null, "thumbs");
  // Every preview is a request against the 20/min Mini App limit: load four,
  // the rest on tap (cached for the session once opened).
  let previews = 0;
  for (const [position, file] of photosOf(item).entries()) {
    const tile = button(null, "thumb", () => openViewer(item.id, position));
    const image = make("img");
    image.alt = "";
    tile.setAttribute("aria-label", words().addPhoto + " " + (position + 1));
    image.decoding = "async";
    tile.append(image);
    if (previews++ < 4 || photoUrls.has(item.id + ":" + file.index))
      photoUrl(item, file.index).then(url => { image.src = url; }).catch(() => tile.classList.add("broken"));
    else tile.append(make("span", String(position + 1), "thumb-number"));
    grid.append(tile);
  }
  for (const file of (item.media ?? []).filter(entry => entry.type !== "photo")) {
    const row = make("div", null, "file");
    const openButton = button(null, "file-open", () => openFile(item, file));
    openButton.append(make("span", "📄", "file-icon"), make("span", file.name ?? words().files(1), "file-name"));
    const drop = button(confirm === "file:" + file.index ? words().sure : "✕", "file-x", () => {
      if (confirm !== "file:" + file.index) { confirm = "file:" + file.index; return render(); }
      dropMedia(item, file.index);
    });
    drop.disabled = busy;
    row.append(openButton, drop);
    grid.append(row);
  }
  if (grid.childElementCount) box.append(grid);
  const limits = data.mediaLimits ?? { p: 15, d: 5 };
  const photos = photosOf(item).length, files = (item.media ?? []).length - photos;
  const row = make("div", null, "actions");
  const add = (label, kind, room) => {
    const control = button("+ " + label, "secondary", () => pickFiles(kind, true, list => uploadAll(item, list.map(file => ({ file, kind })))));
    control.disabled = busy || room <= 0;
    row.append(control);
  };
  add(words().addPhoto, "p", limits.p - photos);
  add(words().addFile, "d", limits.d - files);
  if ((item.media ?? []).length && item.text) {
    const clear = button(confirm === "media" ? words().sureMedia : words().clearMedia, "danger", () => {
      if (confirm !== "media") { confirm = "media"; return render(); }
      act({ action: "hw:clearmedia:" + item.id });
    });
    clear.disabled = busy;
    row.append(clear);
  }
  box.append(row);
  return box;
}

function dropMedia(item, index) {
  return act({ action: "hw:dropmedia:" + item.id + ":" + index }, () => {
    for (const key of [...photoUrls.keys()].filter(key => key.startsWith(item.id + ":"))) photoUrls.delete(key);
  }, { badRequest: words().dropSoon });
}

// Documents open through a short-lived link that Telegram downloads itself.
async function openFile(item, file) {
  try {
    const { url } = await api("file-link", { itemId: String(item.id), index: file.index });
    if (atLeast("8.0") && webApp.downloadFile) webApp.downloadFile({ url, file_name: file.name ?? "file" });
    else webApp?.openLink?.(url);
  } catch { say(words().fileInChat); }
}

// Long side ~2000 px, JPEG 0.85: phone photos shrink 5-10x before upload.
async function compress(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    const canvas = make("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob) return file;
    return new File([blob], (file.name.replace(/\.[^.]+$/u, "") || "photo") + ".jpg", { type: "image/jpeg" });
  } catch { return file; }
}

// Files go one by one: the server admits a single upload per user at a time.
async function uploadAll(item, entries) {
  if (pending && !pending.chain) return;
  const limits = data.mediaLimits ?? { p: 15, d: 5 };
  const used = { p: photosOf(item).length, d: (item.media ?? []).length - photosOf(item).length };
  const room = { p: limits.p - used.p, d: limits.d - used.d };
  const queue = entries.filter(entry => room[entry.kind]-- > 0);
  const skipped = entries.length - queue.length;
  flash = null;
  try {
    for (const [index, entry] of queue.entries()) {
      pending = { index: index + 1, total: queue.length };
      render();
      const file = entry.kind === "p" ? await compress(entry.file) : entry.file;
      if (file.size > (entry.kind === "p" ? 10 : 20) * 1024 * 1024) throw Object.assign(new Error("size"), { status: 413 });
      const form = new FormData();
      form.set("itemId", String(item.id));
      form.set("requestId", requestId());
      form.set("file", file, file.name);
      accept(await api("media", null, { form }));
    }
    haptic("success");
    if (skipped) flash = queue.length ? words().cut(queue.length) : words().limit;
  } catch (error) {
    fail(error, { conflict: words().uploadBusy });
    if (error?.status === 502) flash = words().uploadBusy;
  } finally {
    for (const entry of entries) if (entry.url) URL.revokeObjectURL(entry.url);
    pending = null;
    render();
  }
}

// Photo viewer: full screen, swipe sideways, swipe down or ✕ / Back to close.
const layer = make("div", null, "viewer");
layer.hidden = true;
document.body.append(layer);
let viewerSwipes = false;

function openViewer(itemId, position) {
  viewer = { itemId, position };
  viewerSwipes = atLeast("7.7") && webApp.isVerticalSwipesEnabled;
  if (viewerSwipes) webApp.disableVerticalSwipes();
  confirm = null;
  render();
}

function closeViewer() {
  if (!viewer) return;
  viewer = null;
  if (viewerSwipes && atLeast("7.7")) webApp.enableVerticalSwipes();
  viewerSwipes = false;
  render();
}

function stepViewer(delta) {
  const photos = photosOf(findTask(viewer?.itemId));
  const next = viewer.position + delta;
  if (next < 0 || next >= photos.length) return;
  viewer.position = next;
  confirm = null;
  haptic("select");
  render();
}

function renderViewer() {
  const item = findTask(viewer?.itemId), photos = photosOf(item);
  layer.hidden = !viewer || !photos.length;
  if (layer.hidden) { layer.replaceChildren(); if (viewer) closeViewer(); return; }
  viewer.position = Math.min(viewer.position, photos.length - 1);
  const file = photos[viewer.position];
  const top = make("div", null, "viewer-top");
  top.append(make("span", viewer.position + 1 + " / " + photos.length), button("✕", "viewer-close", closeViewer));
  const image = make("img");
  image.alt = "";
  photoUrl(item, file.index).then(url => { if (viewer?.itemId === item.id) image.src = url; }).catch(() => say(words().failed));
  const bottom = make("div", null, "viewer-bottom");
  if (photos.length > 1) bottom.append(button("‹", "viewer-step", () => stepViewer(-1)), button("›", "viewer-step", () => stepViewer(1)));
  const drop = button(confirm === "photo" ? words().sureOne : words().removePhoto, "danger", () => {
    if (confirm !== "photo") { confirm = "photo"; return render(); }
    closeViewer();
    dropMedia(item, file.index);
  });
  drop.disabled = Boolean(pending);
  bottom.append(drop);
  layer.replaceChildren(top, image, bottom);
}

let viewerTouch = null;
layer.addEventListener("touchstart", event => {
  viewerTouch = event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null;
}, { passive: true });
layer.addEventListener("touchend", event => {
  if (!viewerTouch) return;
  const dx = event.changedTouches[0].clientX - viewerTouch.x, dy = event.changedTouches[0].clientY - viewerTouch.y;
  viewerTouch = null;
  if (dy > 80 && Math.abs(dy) > Math.abs(dx)) closeViewer();
  else if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) stepViewer(dx < 0 ? 1 : -1);
}, { passive: true });

// Profile -------------------------------------------------------------------
function toggleRow(label, value, action) {
  const row = button(null, "toggle", () => act({ action }));
  row.setAttribute("role", "switch");
  row.setAttribute("aria-checked", String(value));
  row.disabled = Boolean(pending);
  row.append(make("span", label), make("span", null, "switch"));
  return row;
}

function segmented(options, current, choose) {
  const row = make("div", null, "segmented");
  for (const [value, label] of options) {
    const option = button(label, value === current ? "on" : "", () => value !== current && choose(value));
    option.setAttribute("aria-pressed", String(value === current));
    option.disabled = Boolean(pending);
    row.append(option);
  }
  return row;
}

function renderPicker() {
  const list = find.lists.group;
  if (find.error) { content.append(make("p", words()[find.error], "empty")); return; }
  if (!list) { content.append(make("p", words().loading, "empty")); void loadList("group"); return; }
  const grid = make("div", null, "chip-grid");
  for (const item of list.items) {
    const option = button(item.label, "grid-chip" + (item.id === data.group.id ? " on" : ""),
      () => act({ action: "group:" + item.id }, () => { picker = false; }));
    option.disabled = Boolean(pending);
    grid.append(option);
  }
  content.append(grid);
}

function renderProfile() {
  if (picker) return renderPicker();
  const card = make("section", null, "card");
  const group = make("div", null, "row");
  group.append(make("span", words().group), make("b", data.group.label));
  if (v1()) group.append(button(words().change, "link", () => { picker = true; render(); window.scrollTo(0, 0); }));
  card.append(group);
  content.append(card);
  if (!v1()) { content.append(make("p", words().settingsSoon, "empty")); return; }
  const settings = data.settings;
  content.append(make("h2", words().language),
    segmented([["ru", "Русский"], ["en", "English"]], settings.language, value => act({ action: "lang:" + value })));
  const alerts = make("section", null, "card");
  alerts.append(toggleRow(words().sound, settings.sound, "toggle:sound"),
    toggleRow(words().changes, settings.changes, "toggle:changes"),
    toggleRow(words().autoPin, settings.autoPin, "toggle:auto_pin"),
    toggleRow(words().paused, settings.paused, "toggle:paused"));
  content.append(make("h2", words().notifications), alerts);
  content.append(make("h2", words().afterLesson), segmented([["keep", words().keep], ["done", words().markDoneMode],
    ["delete", words().deleteMode]], settings.afterLesson, value => act({ action: "hw:after:" + value })));
  if (flash) content.append(make("p", flash, "flash"));
}

// Find ----------------------------------------------------------------------
async function loadList(kind) {
  if (find.lists[kind] || find.loading) return;
  find.loading = true;
  find.error = null;
  render();
  try { find.lists[kind] = await api("directory", { kind }); }
  catch (error) { find.error = error.status === 429 ? "busy" : [400, 403, 404, 405].includes(error.status) ? "findSoon" : "offline"; }
  finally { find.loading = false; render(); }
}

async function openDetail(kind, item) {
  find.detail = { kind, id: item.id, label: kind === "teacher" ? person(item.label) : kind === "room" ? roomName(item.label) : item.label, result: null };
  find.day = null;
  haptic("select");
  render();
  window.scrollTo(0, 0);
  try {
    const result = await api("directory", { kind, id: item.id, week: true });
    if (find.detail?.id === item.id) find.detail.result = result;
  } catch (error) { if (find.detail?.id === item.id) find.detail.error = error.status === 429 ? "busy" : "offline"; }
  render();
}

function freeRooms(free, parent) {
  if (!free) return;
  const box = make("section", null, "card free");
  const heading = free.state === "lessons" ? words().freeNow : free.state === "break" || free.state === "before"
    ? words().freeAt(free.at) : free.state === "after" ? words().classesOver : words().noClasses;
  box.append(make("p", heading, "eyebrow"));
  const list = make("div", null, "free-list");
  for (const room of free.rooms) {
    const tile = button(null, "free-room", () => openDetail("room", room));
    tile.append(make("b", roomName(room.label)), make("small", room.until ? words().freeUntil(room.until) : words().freeAll));
    list.append(tile);
  }
  if (free.rooms.length) box.append(list);
  parent.append(box);
}

const floorOf = id => /^[1-9]\d{2}/u.test(id) ? id[0] : null;
function chipGrid(items, kind, parent) {
  const grid = make("div", null, "chip-grid");
  for (const item of items) grid.append(button(kind === "room" ? roomName(item.label) : item.label, "grid-chip", () => openDetail(kind, item)));
  parent.append(grid);
}

function renderResults(parent) {
  parent.replaceChildren();
  const list = find.lists[find.kind];
  if (!list) return;
  const query = fold(find.query);
  const label = item => find.kind === "teacher" ? person(item.label) : find.kind === "room" ? roomName(item.label) : item.label;
  const items = list.items.filter(item => !query || fold(label(item)).includes(query) || fold(item.id).includes(query));
  if (find.kind === "room" && !query) freeRooms(list.free, parent);
  if (!items.length) { parent.append(make("p", words().nothingFound, "empty")); return; }
  if (find.kind === "group") return chipGrid(items, "group", parent);
  if (find.kind === "room") {
    const floors = new Map();
    for (const item of items) {
      const key = floorOf(item.id) ?? "";
      floors.set(key, [...floors.get(key) ?? [], item]);
    }
    for (const [key, rooms] of [...floors].sort(([a], [b]) => (a || "9").localeCompare(b || "9"))) {
      parent.append(make("h2", key ? words().floor(key) : words().other));
      chipGrid(rooms, "room", parent);
    }
    return;
  }
  const box = make("div", null, "results");
  let letter = null;
  for (const item of items.slice(0, 300)) {
    const name = person(item.label);
    if (!query && name[0] !== letter) { letter = name[0]; box.append(make("p", letter, "letter")); }
    box.append(button(name, "result", () => openDetail("teacher", item)));
  }
  parent.append(box);
}

function renderFind() {
  if (find.detail) return renderDetail();
  content.append(segmented([["group", words().groups], ["teacher", words().teachers], ["room", words().rooms]], find.kind, kind => {
    find.kind = kind;
    find.query = "";
    haptic("select");
    render();
  }));
  const search = make("input", null, "search");
  search.type = "search";
  search.placeholder = words().search;
  search.value = find.query;
  search.enterKeyHint = "search";
  search.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      search.blur();
    }
  });
  const results = make("div");
  search.addEventListener("input", () => { find.query = search.value; renderResults(results); });
  content.append(search, results);
  if (find.error) results.append(make("p", words()[find.error], "empty"));
  else if (!find.lists[find.kind]) { results.append(make("p", words().loading, "empty")); void loadList(find.kind); }
  else renderResults(results);
}

function renderDetail() {
  const { result, error } = find.detail;
  content.append(button(words().back, "link detail-back", back));
  if (error) { content.append(make("p", words()[error], "empty")); return; }
  if (!result) { content.append(make("p", words().loading, "empty")); return; }
  const days = result.days ?? [];
  if (!days.length) { content.append(make("p", words().nothing, "empty")); return; }
  const selected = find.day ?? defaultDay(days);
  content.append(strip(days, selected, date => { find.day = date; haptic("select"); render(); }));
  dayView(days.find(item => item.date === selected), days, content);
}

// Actions -------------------------------------------------------------------
const requestId = () => crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
const authorization = () => "tma " + initData;

async function api(route, body, { form, raw } = {}) {
  const response = await fetch("./api/" + route + (route === "bootstrap" ? "?v=1" : ""), { method: "POST", cache: "no-store",
    headers: form ? { authorization: authorization() } : { authorization: authorization(), "content-type": "application/json" },
    body: form ?? JSON.stringify(body ?? {}), signal: AbortSignal.timeout(form ? 90000 : 12000) });
  if (!response.ok) throw Object.assign(new Error("api"), { status: response.status });
  return raw ? response : response.json();
}

function accept(result) {
  if (result?.status !== "ready") throw Object.assign(new Error("status"), { status: 409 });
  data = result;
  lang = result.lang === "en" ? "en" : "ru";
  void saveCache(result);
}

function say(text) {
  flash = text;
  haptic("error");
  render();
}

function fail(error, { badRequest = words().failed, conflict = words().retry } = {}) {
  const status = error?.status;
  flash = status === 413 ? words().tooBig : status === 400 ? badRequest : status === 409 ? conflict
    : status === 429 ? words().busy : words().failed;
  haptic("error");
}

// One request at a time, a stable requestId per attempt; the reply is the
// fresh bootstrap, so the screen always shows the server state.
const act = (body, done, options) => actSeries([body], done, options);

async function actSeries(steps, done, options) {
  if (pending) return;
  pending = { action: true };
  flash = null;
  confirm = null;
  render();
  let ok = false;
  try {
    for (const step of steps) accept(await api("action", { ...step, requestId: requestId() }));
    haptic("success");
    ok = true;
  } catch (error) { fail(error, options); }
  finally { pending = null; }
  if (ok) await done?.();
  render();
}

// Shell ---------------------------------------------------------------------
// Back closes only what opened on top of a tab; tabs themselves stay put.
const canGoBack = () => Boolean(viewer || sheet || find.detail || picker);
function back() {
  confirm = null;
  flash = null;
  if (viewer) return closeViewer();
  if (sheet) sheet = null;
  else if (find.detail) find.detail = null;
  else if (picker) picker = false;
  render();
}

function heading() {
  if (!data) return "";
  const group = data.group.label;
  if (tab === "schedule") return capital(longDate(today())) + " · " + group;
  if (tab === "homework") return group + " · " + words().active(data.homework.filter(item => !item.done).length);
  if (tab === "find" && find.detail) return { group: words().group, teacher: words().teachers, room: words().rooms }[find.detail.kind];
  return group;
}

function render() {
  document.documentElement.lang = lang;
  title.textContent = tab === "find" && find.detail ? find.detail.result?.label && find.detail.kind === "group" ? find.detail.result.label : find.detail.label
    : tab === "profile" && picker ? words().choose
    : sheet ? (sheet.id === "new" ? words().newTask : words().task) : words()[tab];
  subtitle.textContent = heading();
  status.hidden = !notice;
  status.textContent = words()[notice] ?? "";
  progress.hidden = !(foregroundRefresh || pending || find.loading || (find.detail && !find.detail.result && !find.detail.error));
  const scroll = window.scrollY;
  content.replaceChildren();
  island.hidden = !data || Boolean(viewer);
  island.setAttribute("aria-label", words().menu);
  for (const item of island.querySelectorAll("button")) {
    item.querySelector("span").textContent = words()[item.dataset.tab];
    if (item.dataset.tab === tab) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
  if (!gesture) placeGlider(tab);
  if (data) {
    if (sheet) renderSheet();
    else ({ schedule: renderSchedule, homework: renderHomework, find: renderFind, profile: renderProfile })[tab]();
  } else if (["no-group", "no-user", "blocked", "reopen", "test"].includes(notice) && webApp) {
    content.append(button(words().close, "primary", () => webApp.close()));
  }
  renderViewer();
  window.scrollTo(0, scroll);
  if (canGoBack()) webApp?.BackButton?.show();
  else webApp?.BackButton?.hide();
}

function openTab(name, quiet = false) {
  if (!tabNames.includes(name)) return;
  if (name !== tab && !quiet) haptic("select");
  if (name === tab && !sheet && !find.detail && !picker) return;
  tab = name;
  day = null;
  sheet = null;
  picker = false;
  confirm = null;
  flash = null;
  find.detail = null;
  open = { past: false, done: false };
  render();
  window.scrollTo(0, 0);
}

// Island: tap, or press and slide; the highlight follows the finger and
// every new section clicks. Vertical swipes are off while the finger is down.
// Geometry is read once per gesture and the glider moves on animation frames.
let gesture = null, frame = 0;
const items = () => [...island.querySelectorAll("button[data-tab]")];
function geometry() {
  const box = island.getBoundingClientRect();
  return { box, slots: items().map(item => {
    const rect = item.getBoundingClientRect();
    return { tab: item.dataset.tab, left: rect.left - box.left, width: rect.width, center: rect.left + rect.width / 2 };
  }) };
}
function moveGlider(left, width) {
  glider.style.width = width + "px";
  glider.style.transform = "translate3d(" + left + "px,0,0)";
}
function placeGlider(name) {
  const slot = geometry().slots.find(item => item.tab === name);
  if (slot) moveGlider(slot.left, slot.width);
}
function slotAt(x) {
  return gesture.geo.slots.reduce((best, slot) => Math.abs(slot.center - x) < Math.abs(best.center - x) ? slot : best);
}
function follow() {
  frame = 0;
  if (!gesture) return;
  const { geo, x } = gesture, width = geo.slots[0].width;
  moveGlider(Math.min(geo.box.width - width - 4, Math.max(4, x - geo.box.left - width / 2)), width);
}
function endGesture(commit) {
  if (!gesture) return;
  const { target, swipes } = gesture;
  gesture = null;
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
  island.classList.remove("dragging");
  if (swipes && atLeast("7.7") && !viewer) webApp.enableVerticalSwipes();
  // Each section already clicked while sliding; the release stays silent.
  if (commit) openTab(target, true);
  placeGlider(tab);
}
island.addEventListener("pointerdown", event => {
  if (event.button > 0) return;
  endGesture(false);
  try { island.setPointerCapture(event.pointerId); } catch { /* Old WebViews. */ }
  const swipes = atLeast("7.7") && webApp.isVerticalSwipesEnabled;
  if (swipes) webApp.disableVerticalSwipes();
  gesture = { id: event.pointerId, geo: geometry(), x: event.clientX, swipes };
  gesture.target = slotAt(event.clientX).tab;
  if (gesture.target !== tab) haptic("select");
  island.classList.add("dragging");
  follow();
});
island.addEventListener("pointermove", event => {
  if (gesture?.id !== event.pointerId) return;
  gesture.x = event.clientX;
  const target = slotAt(event.clientX).tab;
  if (target !== gesture.target) { gesture.target = target; haptic("select"); }
  if (!frame) frame = requestAnimationFrame(follow);
});
island.addEventListener("pointerup", event => { if (gesture?.id === event.pointerId) endGesture(true); });
island.addEventListener("pointercancel", () => endGesture(false));
island.addEventListener("lostpointercapture", () => endGesture(false));
window.addEventListener("pointerup", () => endGesture(false));
window.addEventListener("blur", () => endGesture(false));
island.addEventListener("click", event => {
  // Keyboard activation has no pointer; pointer taps were handled above.
  const target = event.target.closest("button[data-tab]");
  if (target && event.detail === 0) openTab(target.dataset.tab);
});
island.addEventListener("contextmenu", event => event.preventDefault());
document.addEventListener("contextmenu", event => {
  if (event.target.matches?.("img")) event.preventDefault();
});

// The keyboard pushes the island up and lags on close: hide it while typing.
document.addEventListener("focusin", event => {
  if (event.target.matches?.("input, textarea")) document.body.classList.add("typing");
});
document.addEventListener("focusout", () => setTimeout(() => {
  if (!document.activeElement?.matches?.("input, textarea")) document.body.classList.remove("typing");
}, 250));

// Horizontal swipe over the content flips days in the timetable and details.
let touch = null;
content.addEventListener("touchstart", event => {
  touch = event.touches.length === 1 && !sheet && !event.target.closest(".strip, input, textarea, .date-chips, .subject-chips")
    ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null;
}, { passive: true });
content.addEventListener("touchend", event => {
  if (!touch || !data) return;
  const dx = event.changedTouches[0].clientX - touch.x, dy = event.changedTouches[0].clientY - touch.y;
  touch = null;
  if (Math.abs(dx) < 60 || Math.abs(dy) > Math.abs(dx) * 0.6) return;
  const inDetail = tab === "find" && find.detail?.result;
  if (tab !== "schedule" && !inDetail) return;
  const days = inDetail ? find.detail.result.days : scheduleDays();
  const current = inDetail ? find.day ?? defaultDay(days) : day ?? defaultDay(days);
  const next = days[days.findIndex(item => item.date === current) + (dx < 0 ? 1 : -1)];
  if (!next) return;
  if (inDetail) find.day = next.date;
  else day = next.date;
  haptic("select");
  render();
}, { passive: true });

// Encrypted cache keyed by this launch's initData -----------------------------
const cacheName = "mgmk.app.v1";
const bytes = new TextEncoder();
const base64 = value => btoa(Array.from(new Uint8Array(value), byte => String.fromCharCode(byte)).join(""));
const decode64 = value => Uint8Array.from(atob(value), letter => letter.charCodeAt(0));
const authDate = Number(new URLSearchParams(initData).get("auth_date")) * 1000;
const validAge = () => Number.isFinite(authDate) && Date.now() >= authDate - 300000 && Date.now() <= authDate + 86400000;
const cacheKey = initData && validAge() && crypto.subtle.digest("SHA-256", bytes.encode("mgmk-v1:" + initData))
  .then(hash => crypto.subtle.importKey("raw", hash, "AES-GCM", false, ["encrypt", "decrypt"]));

async function loadCache() {
  if (!cacheKey) return null;
  try {
    try { localStorage.removeItem("mgmk.app.v0"); } catch { /* Old cache only. */ }
    const item = JSON.parse(localStorage.getItem(cacheName));
    if (!item || item.payload.length > 120000) return null;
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

async function refresh({ quiet = false } = {}) {
  if (refreshing || pending) return;
  if (!initData || !validAge()) {
    data = null;
    notice = initData ? "reopen" : "test";
    render();
    return;
  }
  refreshing = true;
  const before = data;
  let paint = !quiet;
  if (!quiet) {
    foregroundRefresh = true;
    notice = data ? null : "loading";
    render();
  }
  try {
    const result = await api("bootstrap");
    if (quiet && (data !== before || pending || sheet || viewer || document.activeElement?.matches("input, textarea"))) return;
    accept(result);
    if (!quiet) notice = null;
    paint = true;
  } catch (error) {
    if (error.status === 403 || error.status === 404) {
      if (quiet && (data !== before || pending)) return;
      data = null;
      discardCache();
      notice = validAge() ? "test" : "reopen";
      paint = true;
    } else if (!quiet) {
      if (error.status === 429) notice = "busy";
      else if (error.message === "status") notice = "loading";
      else notice = "offline";
    }
  } finally {
    refreshing = false;
    foregroundRefresh = false;
    if (paint) render();
  }
}

webApp?.BackButton?.onClick(back);
webApp?.ready();
webApp?.expand();
for (const name of ["safeAreaChanged", "contentSafeAreaChanged", "viewportChanged"]) webApp?.onEvent?.(name, () => { if (!gesture) placeGlider(tab); });
window.addEventListener("resize", () => { if (!gesture) placeGlider(tab); });
data = await loadCache();
if (data) lang = data.lang;
void refresh();
window.addEventListener("online", () => { void refresh(); });
document.addEventListener("visibilitychange", () => {
  endGesture(false);
  if (document.visibilityState === "visible" && data && !sheet && !viewer) void refresh({ quiet: true });
});
window.setInterval(() => {
  if (data && !validAge()) {
    data = null;
    discardCache();
    notice = "reopen";
    render();
  } else if (data && tab === "schedule" && !sheet && !pending && !viewer && !document.activeElement?.matches("input, textarea")) render();
}, 30000);
