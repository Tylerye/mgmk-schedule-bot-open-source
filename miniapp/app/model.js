export const webApp = window.Telegram?.WebApp;
export const initData = webApp?.initData ?? "";
export const atLeast = version => Boolean(webApp?.isVersionAtLeast?.(version));
export const lowAndroid = /\bTelegram-Android\/[^\s]+\s+\([^)]*;\s*LOW\)/i.test(navigator.userAgent);
// Motion: "off", "on" (default) or "rich". Slow phones start with "off".
const motionKey = "mgmk.motion";
export function motionLevel() {
  try { const value = localStorage.getItem(motionKey); if (["off","on","rich"].includes(value)) return value; } catch { /* Optional. */ }
  return lowAndroid || navigator.deviceMemory <= 2 ? "off" : "on";
}
export function applyMotion(value = motionLevel()) {
  if (typeof document === "undefined") return;
  document.body.classList.toggle("lite", value === "off");
  document.body.classList.toggle("rich", value === "rich");
}
export function saveMotion(value) {
  try { localStorage.setItem(motionKey, value); } catch { /* Applies to this session. */ }
  applyMotion(value);
}
applyMotion();
// Owner test mode: an endless class so the "Now" card can be checked any time.
const demoKey = "mgmk.demo.now";
export const demoMode = () => { try { return localStorage.getItem(demoKey) === "1"; } catch { return false; } };
export function toggleDemo() {
  const on = !demoMode();
  try { if (on) localStorage.setItem(demoKey, "1"); else localStorage.removeItem(demoKey); } catch { /* Optional. */ }
  return on;
}
const zone = "Europe/Minsk";
const dateKey = new Intl.DateTimeFormat("sv-SE", { timeZone: zone });
const clock = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const ruCount = (n, one, few, many) => n % 100 >= 11 && n % 100 <= 14 ? many
  : n % 10 === 1 ? one : n % 10 >= 2 && n % 10 <= 4 ? few : many;
const languages = {
  ru: {
    schedule: "Расписание",
    homework: "ДЗ",
    find: "Поиск",
    profile: "Профиль",
    loading: "Загружаем расписание…",
    offline: "Обновим, когда появится связь",
    busy: "Слишком много запросов. Попробуй чуть позже",
    reopen: "Закрой приложение и открой снова из меню бота",
    test: "Приложение пока в тесте",
    "no-group": "Выбери группу в боте",
    "no-user": "Открой главное меню в чате бота",
    blocked: "Открой чат с ботом и разблокируй его",
    close: "Закрыть",
    plan: "по плану",
    none: "Расписание еще не вышло",
    nonePast: "Расписания за этот день нет",
    dayOff: "Выходной",
    emptyDay: "Пар нет",
    yesterday: "Вчера",
    doneToast: "Задание выполнено",
    splitTitle: "Твоя подгруппа",
    splitPick: "Выбрать свою подгруппу",
    splitMine: "Твоя подгруппа · сменить",
    splitAll: "Показаны все подгруппы · выбрать",
    splitHint: "выбери свою в паре",
    subgroupNo: n => "подгруппа " + n,
    now: "Сейчас",
    lunch: "Обед",
    break: "Перемена",
    until: "до",
    today: "Сегодня",
    tomorrow: "Завтра",
    min: "мин",
    emptyHomework: "Пока нет заданий",
    attachments: "Вложения",
    files: n => n + " " + ruCount(n, "файл", "файла", "файлов"),
    newTask: "Новое задание",
    subject: "Предмет",
    date: "Срок",
    text: "Что задали",
    save: "Сохранить",
    markDone: "Выполнено",
    reopenTask: "Вернуть в активные",
    remove: "Удалить",
    sure: "Точно удалить?",
    addPhoto: "Фото",
    addFile: "Файл",
    uploading: (i, n) => "Отправляем " + i + " из " + n + "…",
    tooBig: "Файл слишком большой",
    limit: "Больше вложений добавить нельзя",
    failed: "Не получилось. Попробуй еще раз",
    retry: "Подожди секунду и повтори",
    textFirst: "Сначала напиши текст задания",
    fileInChat: "Этот файл можно открыть в чате с ботом",
    dropSoon: "Удаление по одному появится после обновления бота",
    uploadBusy: "Проверь фото в чате с ботом и обнови ДЗ. Новую попытку можно через пару минут",
    cut: n => "Лишние не добавлены: осталось место для " + n,
    sureOne: "Точно удалить это фото?",
    groups: "Группы",
    teachers: "Преподаватели",
    rooms: "Кабинеты",
    search: "Поиск",
    back: "Назад",
    freeNow: "Свободны сейчас",
    freeAt: time => "Свободны на паре в " + time,
    freeUntil: time => "до " + time,
    freeAll: "весь день",
    noClasses: "Сегодня пар нет",
    classesOver: "Пары закончились",
    nothingFound: "Ничего не нашли",
    group: "Группа",
    language: "Язык",
    notifications: "Уведомления",
    sound: "Со звуком",
    changes: "Сообщать об изменениях",
    autoPin: "Закреплять расписание",
    paused: "Пауза рассылки",
    afterLesson: "ДЗ после урока",
    keep: "Оставлять",
    markDoneMode: "Отмечать",
    deleteMode: "Удалять",
    choose: "Выбери группу",
    gym: "Спортзал",
    floor: n => n + " этаж",
    other: "Другие",
    study: "Учёба",
    activeTasks: "Активные",
    late: "Просрочено",
    completed: "Выполнено",
    record: "Записать ДЗ",
    soonClasses: "Недавние пары",
    confirm: "Подтвердить",
    changeGroup: name => "Перейти в " + name + "?",
    go: "Перейти",
    myGroup: "Моя группа",
    undo: "Вернуть",
    download: "Скачать",
    splitQuestion: n => "Пару делят на " + n + ". Выбери своего преподавателя, я запомню",
    splitCount: n => n + " " + ruCount(n, "подгруппа", "подгруппы", "подгрупп"),
    allSplits: "Показывать все",
    missingSplit: "Твоего преподавателя нет в паре · выбрать",
    inMinutes: n => "Через " + languages.ru.duration(n),
    noDeadline: "Без срока",
    edit: "Изменить",
    app: "Приложение",
    recent: "Недавние",
    favorites: "Избранное",
    star: "В избранное",
    unstar: "Убрать из избранного",
    lessonNo: n=>n+"-я пара",
    pdfOpen: "Открыть PDF",
    degraded: "Часть расписания не разобралась",
    discard: "Закрыть без сохранения?",
    hwOpen: "Домашка",
    swipeHint: "Листай дни свайпом",
    hwCount: n => "Домашка · " + n + " " + ruCount(n, "задание", "задания", "заданий"),
    groupCount: n => n + " " + ruCount(n, "группа", "группы", "групп"),
    showMore: n => "Показать еще " + n,
    duration: n => n < 60 ? n + " мин" : Math.floor(n / 60) + " ч" + (n % 60 ? " " + n % 60 + " мин" : ""),
    reopenToast: "Задание снова активно",
    window: "Окно",
    roomFree: "Свободен",
    left: n => "Осталось " + languages.ru.duration(n),
    next: "Дальше",
    breakNow: "Перемена",
    motion: "Анимации",
    motionOff: "Выкл",
    motionOn: "Обычные",
    motionRich: "Плавные",
    motionHint: "На слабом телефоне лучше выключить",
    demoOn: "Режим проверки: идет пара",
    demoOff: "Режим проверки выключен",
    demoSubject: "Производственное обучение",
    demoMeta: "мастерская · проверка",
    removeAttachment: "Удалить вложение",
    sending: "Отправляем…",
    photoOf: (i, n) => i + " из " + n,
    prev: "Предыдущее фото",
    nextPhoto: "Следующее фото",
    settings: "Настройки",
    about: "О приложении",
    contact: "Написать автору",
    contactHint: "идея или ошибка",
  },
  en: {
    schedule: "Timetable",
    homework: "Homework",
    find: "Search",
    profile: "Profile",
    loading: "Loading the timetable…",
    offline: "We’ll refresh when you’re back online",
    busy: "Too many requests. Try again later",
    reopen: "Close the app and reopen it from the bot menu",
    test: "The app is still in testing",
    "no-group": "Choose your group in the bot",
    "no-user": "Open the main menu in the bot chat",
    blocked: "Open the bot chat and unblock the bot",
    close: "Close",
    plan: "weekly plan",
    none: "The timetable isn’t out yet",
    nonePast: "No timetable for this day",
    dayOff: "Day off",
    emptyDay: "No classes",
    yesterday: "Yesterday",
    doneToast: "Homework done",
    splitTitle: "Your subgroup",
    splitPick: "Choose your subgroup",
    splitMine: "Your subgroup · change",
    splitAll: "Showing all subgroups · choose",
    splitHint: "pick yours in the class",
    subgroupNo: n => "subgroup " + n,
    now: "Now",
    lunch: "Lunch",
    break: "Break",
    until: "until",
    today: "Today",
    tomorrow: "Tomorrow",
    min: "min",
    emptyHomework: "No homework yet",
    attachments: "Attachments",
    files: n => n + (n === 1 ? " file" : " files"),
    newTask: "New task",
    subject: "Subject",
    date: "Due",
    text: "Task",
    save: "Save",
    markDone: "Done",
    reopenTask: "Mark as active",
    remove: "Delete",
    sure: "Delete for sure?",
    addPhoto: "Photo",
    addFile: "File",
    uploading: (i, n) => "Uploading " + i + " of " + n + "…",
    tooBig: "The file is too large",
    limit: "No more attachments allowed",
    failed: "That didn’t work. Try again",
    retry: "Wait a second and try again",
    textFirst: "Write the task text first",
    fileInChat: "You can open this file in the bot chat",
    dropSoon: "Removing one attachment arrives with the next bot update",
    uploadBusy: "Check the bot chat and refresh homework. You can retry in a couple of minutes",
    cut: n => "Extra files skipped: room left for " + n,
    sureOne: "Delete this photo?",
    groups: "Groups",
    teachers: "Teachers",
    rooms: "Rooms",
    search: "Search",
    back: "Back",
    freeNow: "Free now",
    freeAt: time => "Free for the class at " + time,
    freeUntil: time => "until " + time,
    freeAll: "all day",
    noClasses: "No classes today",
    classesOver: "Classes are over",
    nothingFound: "Nothing found",
    group: "Group",
    language: "Language",
    notifications: "Notifications",
    sound: "With sound",
    changes: "Notify about changes",
    autoPin: "Pin the timetable",
    paused: "Pause delivery",
    afterLesson: "Homework after class",
    keep: "Keep",
    markDoneMode: "Mark done",
    deleteMode: "Delete",
    choose: "Choose a group",
    gym: "Gym",
    floor: n => "Floor " + n,
    other: "Other",
    study: "Study",
    activeTasks: "Active",
    late: "Overdue",
    completed: "Completed",
    record: "Add homework",
    soonClasses: "Recent classes",
    confirm: "Confirm",
    changeGroup: name => "Switch to " + name + "?",
    go: "Switch",
    myGroup: "My group",
    undo: "Undo",
    download: "Download",
    splitQuestion: n => "This class is split in " + n + ". Pick your teacher and I’ll remember",
    splitCount: n => n + (n === 1 ? " subgroup" : " subgroups"),
    allSplits: "Show all",
    missingSplit: "Your teacher isn’t listed · choose",
    inMinutes: n => "In " + languages.en.duration(n),
    noDeadline: "No deadline",
    edit: "Edit",
    app: "App",
    recent: "Recent",
    favorites: "Favorites",
    star: "Add to favorites",
    unstar: "Remove from favorites",
    lessonNo: n=>"Class "+n,
    pdfOpen: "Open PDF",
    degraded: "Part of the timetable could not be read",
    discard: "Discard unsaved changes?",
    hwOpen: "Homework",
    swipeHint: "Swipe to change the day",
    hwCount: n => "Homework · " + n + " tasks",
    groupCount: n => n + (n === 1 ? " group" : " groups"),
    showMore: n => "Show " + n + " more",
    duration: n => n < 60 ? n + " min" : Math.floor(n / 60) + " h" + (n % 60 ? " " + n % 60 + " min" : ""),
    reopenToast: "Task is active again",
    window: "Free period",
    roomFree: "Free",
    left: n => languages.en.duration(n) + " left",
    next: "Next",
    breakNow: "Break",
    motion: "Animations",
    motionOff: "Off",
    motionOn: "Standard",
    motionRich: "Smooth",
    motionHint: "Turn them off on a slow phone",
    demoOn: "Test mode: a class is running",
    demoOff: "Test mode is off",
    demoSubject: "Workshop training",
    demoMeta: "workshop · test",
    removeAttachment: "Remove attachment",
    sending: "Uploading…",
    photoOf: (i, n) => i + " of " + n,
    prev: "Previous photo",
    nextPhoto: "Next photo",
    settings: "Settings",
    about: "About",
    contact: "Message the author",
    contactHint: "idea or bug",
  },
};

export const state = { data: null, pending: null, flash: "", lang: webApp?.initDataUnsafe?.user?.language_code?.startsWith("en") ? "en" : "ru" };
export const words = () => languages[state.lang];
export const nowTime = (at = new Date()) => clock.format(at);
const formats = new Map();
export function format(options) {
  const key = state.lang + JSON.stringify(options);
  if (!formats.has(key)) formats.set(key, new Intl.DateTimeFormat(state.lang === "en" ? "en-GB" : "ru", { ...options, timeZone: "UTC" }));
  return formats.get(key);
}
export const noon = date => new Date(date + "T12:00:00Z");
export const dayDiff = (from, to) => Math.round((noon(to) - noon(from)) / 86400000);
export const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
export const capital = text => text.charAt(0).toUpperCase() + text.slice(1);
export const longDate = date => format({ weekday: "long", day: "numeric", month: "long" }).format(noon(date));
export const shortDate = date => format({ weekday: "short", day: "numeric", month: "short" }).format(noon(date)).replaceAll(".", "");
export const today = (at = new Date()) => dateKey.format(at);
export const untilNextMinute = now => 60000 - now % 60000;
export const lessonsOf = item => item?.events.filter(event => event.type === "lesson") ?? [];
export const haptic = kind => { try { if (atLeast("6.1")) kind === "select" ? webApp.HapticFeedback.selectionChanged()
  : webApp.HapticFeedback.notificationOccurred(kind); } catch { /* Desktop has no haptics. */ } };
export const fold = value => String(value ?? "").normalize("NFKC").toLowerCase().replaceAll("ё", "е").replace(/[\s.]+/gu, " ").trim();
export const person = raw => {
  const match = /^(\p{Lu}[\p{L}'’-]+)\s*(\p{Lu})\.?\s*(\p{Lu})?\.?$/u.exec(String(raw ?? "").trim());
  return match ? match[1] + " " + match[2] + "." + (match[3] ? match[3] + "." : "") : String(raw ?? "");
};
export const roomName = raw => /^СЗ\b|^СЗ-?$/iu.test(String(raw ?? "").trim())
  ? words().gym + String(raw).replace(/^СЗ-?/iu, " ").trimEnd() : String(raw ?? "");

export function dateLabel(date) {
  const shift = dayDiff(today(), date);
  return shift === 0 ? words().today : shift === 1 ? words().tomorrow : capital(shortDate(date));
}

export const findTask = id => state.data?.homework.find(item => item.id === id);
export const photosOf = item => (item?.media ?? []).filter(file => file.type === "photo");
