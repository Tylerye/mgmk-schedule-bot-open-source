import { themeIcon, themedButton } from "../chat-theme.js";
import { addDays, dateInTimezone, timeInTimezone } from "../dates.js";
import { escapeHtml } from "../schedule/format.js";
import { scheduleViewTimeline } from "../schedule/view-timeline.js";
import { displayGroup, findGroups, groupKey } from "./catalog.js";
import { degradedNotice } from "./degraded.js";
import { subjectDisplay } from "./subjects.js";

// Inline mode serves only public group timetables. It never writes to D1:
// no admission rows, no budget counters, no query statistics. Every read is a
// primary-key lookup or a primary-key range, and immutable rows stay cached in
// the isolate, so repeated queries for the same group usually read nothing.

const zone = "Europe/Minsk";
export const INLINE_RESULTS_LIMIT = 50;
export const INLINE_GROUPS_LIMIT = 12;
export const INLINE_QUERY_LIMIT = 256;
const ACTIVE_TTL_MS = 60_000;
const USER_TTL_MS = 60_000;
const SWITCH_TIME = "16:00";
const DEFAULT_BOT = "MGMK_app";

const words = {
  ru: {
    today: "сегодня", tomorrow: "завтра", weekdays: ["вс", "пн", "вт", "ср", "чт", "пт", "сб"],
    lessons: n => n % 10 === 1 && n % 100 !== 11 ? "пара" : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? "пары" : "пар",
    none: "Пар нет", fresh: "Актуально на", open: "Открыть в МГМК", other: "Другая группа", app: "Открыть расписание",
    hintTitle: "Напиши группу, например 22МД",
    hintDescription: "Можно добавить день: 22МД завтра, 22МД пн, 22МД 16.12",
    hintText: bot => "<b>Расписание МГМК в любом чате</b>\nНапиши <code>@" + bot + " 22МД</code>, а для другого дня — <code>@" + bot + " 22МД завтра</code>",
    unknownTitle: "Такой группы не нашлось",
    unknownDescription: "Проверь название, например 22МД или 8Са",
    badDateTitle: "Не понял день",
    badDateDescription: "Попробуй «завтра», «пн» или дату 16.12",
    notYet: (group, day) => "Расписание " + (group ? group + " " : "") + "на " + day + " еще не вышло",
    notYetDescription: "Бот пришлет его подписчикам, как только колледж выложит PDF",
    past: (group, day) => "Расписание " + (group ? group + " " : "") + "на " + day + " уже прошло",
    pastDescription: "Здесь видно сегодня и дни вперед",
    absent: (group, day) => "В расписании на " + day + " нет группы " + group,
    absentDescription: "Колледж не выложил эту группу. Сверь с PDF",
    noUpcoming: group => "Расписание " + group + " пока не вышло",
    notListed: group => group + " нет в расписании на ближайшие дни",
  },
  en: {
    today: "today", tomorrow: "tomorrow", weekdays: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
    lessons: n => n === 1 ? "class" : "classes",
    none: "No classes", fresh: "Updated at", open: "Open in МГМК", other: "Another group", app: "Open timetable",
    hintTitle: "Type a group, for example 22МД",
    hintDescription: "Add a day if you like: 22МД tomorrow, 22МД mon, 22МД 16.12",
    hintText: bot => "<b>МГМК timetable in any chat</b>\nType <code>@" + bot + " 22МД</code>, or <code>@" + bot + " 22МД tomorrow</code> for another day",
    unknownTitle: "No such group",
    unknownDescription: "Check the name, for example 22МД or 8Са",
    badDateTitle: "Couldn’t read the day",
    badDateDescription: "Try “tomorrow”, “mon” or a date like 16.12",
    notYet: (group, day) => "The " + (group ? group + " " : "") + "timetable for " + day + " isn’t out yet",
    notYetDescription: "Subscribers get it as soon as the college shares the PDF",
    past: (group, day) => "The " + (group ? group + " " : "") + "timetable for " + day + " has passed",
    pastDescription: "You can see today and the days ahead",
    absent: (group, day) => group + " isn’t in the timetable for " + day,
    absentDescription: "The college didn’t list this group. Check the PDF",
    noUpcoming: group => "The " + group + " timetable isn’t out yet",
    notListed: group => group + " isn’t in the timetable for the next days",
  },
};
const lang = value => value === "en" ? "en" : "ru";

// --- Query parsing ---------------------------------------------------------

const RELATIVE = new Map([["сегодня", 0], ["today", 0], ["сейчас", 0], ["завтра", 1], ["tomorrow", 1], ["послезавтра", 2]]);
const WEEKDAY = new Map(Object.entries({
  вс: 0, воскресенье: 0, пн: 1, понедельник: 1, вт: 2, вторник: 2, ср: 3, среда: 3, среду: 3,
  чт: 4, четверг: 4, пт: 5, пятница: 5, пятницу: 5, сб: 6, суббота: 6, субботу: 6,
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tuesday: 2, wed: 3, wednesday: 3,
  thu: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6,
}));
const DATE = /^(\d{1,2})[./-](\d{1,2})(?:[./-](\d{4}|\d{2}))?$/u;

function exactDate(day, month, year) {
  const iso = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return month >= 1 && month <= 12 && day >= 1 && addDays(iso, 0) === iso ? iso : null;
}

function dayFrom(token, today) {
  if (RELATIVE.has(token)) return addDays(today, RELATIVE.get(token));
  if (WEEKDAY.has(token)) {
    const current = new Date(today + "T12:00:00Z").getUTCDay();
    return addDays(today, (WEEKDAY.get(token) - current + 7) % 7);
  }
  const match = DATE.exec(token);
  if (!match) return undefined;
  const [day, month] = [Number(match[1]), Number(match[2])];
  if (match[3]) return exactDate(day, month, Number(match[3].length === 2 ? "20" + match[3] : match[3])) ?? null;
  // Without a year pick the nearest occurrence: 03.01 typed in December is next January.
  const year = Number(today.slice(0, 4));
  const candidates = [year - 1, year, year + 1].map(y => exactDate(day, month, y)).filter(Boolean);
  if (!candidates.length) return null;
  const distance = date => Math.abs(Date.parse(date) - Date.parse(today));
  return candidates.sort((a, b) => distance(a) - distance(b))[0];
}

// Returns { group, date } where date is undefined (no day given), an ISO
// date, or null (a day-like token that is not a real date).
export function parseInlineQuery(text, today) {
  const normalized = String(text ?? "").slice(0, INLINE_QUERY_LIMIT).normalize("NFKC").toLowerCase()
    .replaceAll("ё", "е").replace(/^@\w+\s*/u, "").trim();
  const tokens = normalized.split(/[\s,;]+/u).filter(Boolean);
  let date;
  const rest = [];
  for (const token of tokens) {
    const day = date === undefined ? dayFrom(token, today) : undefined;
    if (day !== undefined) date = day;
    else rest.push(token);
  }
  return { group: rest.join(""), date };
}

// People type 22md as well as the look-alike 8Ca. groupKey already maps
// visual look-alikes; this adds a phonetic reading of the remaining letters.
const PHONETIC = [["shch", "щ"], ["sch", "щ"], ["sh", "ш"], ["ch", "ч"], ["zh", "ж"], ["kh", "х"], ["ts", "ц"],
  ["ya", "я"], ["yu", "ю"], ["yo", "е"], ["a", "а"], ["b", "б"], ["v", "в"], ["g", "г"], ["d", "д"], ["e", "е"],
  ["z", "з"], ["i", "и"], ["j", "й"], ["k", "к"], ["l", "л"], ["m", "м"], ["n", "н"], ["o", "о"], ["p", "п"],
  ["r", "р"], ["s", "с"], ["t", "т"], ["u", "у"], ["f", "ф"], ["h", "х"], ["c", "с"], ["y", "ы"], ["w", "в"],
  ["x", "кс"], ["q", "к"]];
const phoneticPattern = new RegExp(PHONETIC.map(([latin]) => latin).join("|"), "gu");
const phoneticMap = new Map(PHONETIC);
const phonetic = value => value.toLowerCase().replace(phoneticPattern, latin => phoneticMap.get(latin));
const keyOf = value => groupKey(value).replaceAll("Ё", "Е");

export function matchGroups(ids, query) {
  const keys = [...new Set([keyOf(query), keyOf(phonetic(query))])].filter(key => /[\p{L}\p{N}]/u.test(key));
  if (!keys.length) return [];
  const catalog = [...ids].map(id => ({ id, label: id, displayName: displayGroup(id), sourceLabels: [] }));
  const exact = catalog.filter(group => keys.includes(keyOf(group.id))
    || (keys.includes("8СБА") && keyOf(group.id) === "8СА"));
  if (exact.length) return exact.map(group => group.id);
  const found = new Map();
  for (const key of keys) for (const group of findGroups(catalog, key)) found.set(group.id, group);
  const prefix = id => keys.some(key => keyOf(id).startsWith(key)) ? 0 : 1;
  return [...found.keys()].sort((a, b) => prefix(a) - prefix(b) || Number.parseInt(a, 10) - Number.parseInt(b, 10)
    || (a < b ? -1 : a > b ? 1 : 0)).slice(0, INLINE_GROUPS_LIMIT);
}

// --- Identifiers -----------------------------------------------------------

// Deep links and result IDs accept only [A-Za-z0-9_-]. Group keys are
// Cyrillic, so they travel as unpadded base64url of their UTF-8 bytes.
export function groupToken(id) {
  let binary = "";
  for (const byte of new TextEncoder().encode(id)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

export function groupFromToken(token) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{1,40}$/u.test(token)) return null;
  try {
    const binary = atob(token.replaceAll("-", "+").replaceAll("_", "/"));
    const id = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, ch => ch.charCodeAt(0)));
    return /^\d{1,3}[\p{L}]{1,6}$/u.test(id) && groupToken(id) === token ? id : null;
  } catch { return null; }
}

export const startParameter = id => "g_" + groupToken(id);
const resultId = (kind, id = "", date = "") => [kind, id && groupToken(id), date.replaceAll("-", "")].filter(Boolean).join(".");

// --- Rendering -------------------------------------------------------------

function dayLabel(date, today, language) {
  const w = words[language];
  const day = new Date(date + "T12:00:00Z");
  const short = w.weekdays[day.getUTCDay()] + " " + date.slice(8) + "." + date.slice(5, 7);
  const relative = date === today ? w.today : date === addDays(today, 1) ? w.tomorrow : "";
  return relative ? relative + ", " + short : short;
}

function lessonLine(event) {
  const variants = event.variants.map(variant => {
    const subject = variant.subject ? subjectDisplay(variant.subject).label : "";
    return escapeHtml([subject, variant.room].filter(Boolean).join(" · "));
  }).filter(Boolean);
  const time = event.start && event.end ? event.start + "–" + event.end : "";
  const head = "<b>" + escapeHtml(String(event.number)) + "</b>" + (time ? "  " + time : "");
  const lines = [head + (variants.length ? "  " + variants.join(" / ") : "")];
  for (const note of event.notes ?? []) if (note?.text) lines.push("<i>" + escapeHtml(note.text) + "</i>");
  return lines;
}

export function summarizeSchedule(schedule, language = "ru") {
  const w = words[lang(language)];
  const lessons = scheduleViewTimeline(schedule).filter(event => event.type === "lesson");
  if (!lessons.length) {
    const status = schedule.statuses?.[0]?.text;
    return status ? Array.from(status).slice(0, 80).join("") : w.none;
  }
  const starts = lessons.map(e => e.start).filter(Boolean), ends = lessons.map(e => e.end).filter(Boolean);
  const span = starts.length && ends.length ? ", " + starts[0] + "–" + ends.at(-1) : "";
  return lessons.length + " " + w.lessons(lessons.length) + span;
}

export function renderInlineSchedule(schedule, { today, now = new Date(), language = "ru", branded = false, bot = DEFAULT_BOT } = {}) {
  const w = words[lang(language)];
  const group = displayGroup(schedule.displayGroup ?? schedule.canonicalGroup);
  const title = group + " · " + dayLabel(schedule.date, today, lang(language));
  const lines = [themeIcon("schedule", branded) + " <b>" + escapeHtml(title) + "</b>", ""];
  if (schedule.degraded) lines.push("<b>" + escapeHtml(degradedNotice) + "</b>");
  const lessons = scheduleViewTimeline(schedule).filter(event => event.type === "lesson");
  for (const event of lessons) lines.push(...lessonLine(event));
  const notes = (schedule.notes ?? []).filter(note => note?.text && note.text !== degradedNotice);
  const extra = [...(schedule.statuses ?? []), ...notes].map(item => escapeHtml(item.text)).filter(Boolean);
  if (extra.length) lines.push(...(lessons.length ? [""] : []), ...extra);
  if (!lessons.length && !extra.length) lines.push(w.none);
  const footer = "<i>" + w.fresh + " " + timeInTimezone(now, zone) + " · @" + bot + "</i>";
  // Telegram's message limit is 4096 characters after entity parsing.
  let body = "";
  for (const line of lines) {
    if (body.length + line.length + footer.length > 3800) { body += "\n…"; break; }
    body += (body ? "\n" : "") + line;
  }
  return { title, text: body + "\n\n" + footer };
}

function keyboard(id, { language, branded, bot }) {
  const w = words[lang(language)];
  const rows = [];
  if (id) rows.push([themedButton(w.open, { url: "https://t.me/" + bot + "?start=" + startParameter(id) }, "app", { branded })]);
  rows.push([themedButton(w.other, { switch_inline_query_current_chat: "" }, "group", { branded })]);
  return { inline_keyboard: rows };
}

function article(id, title, description, text, markup) {
  return { type: "article", id, title: Array.from(title).slice(0, 120).join(""),
    ...(description && { description: Array.from(description).slice(0, 200).join("") }),
    input_message_content: { message_text: text, parse_mode: "HTML", link_preview_options: { is_disabled: true } },
    ...(markup && { reply_markup: markup }) };
}

// --- Data access (read-only, cached per isolate) ---------------------------

const caches = new WeakMap();
function cacheFor(db) {
  let cache = caches.get(db);
  if (!cache) caches.set(db, cache = { active: null, manifests: new Map(), snapshots: new Map(), users: new Map() });
  return cache;
}
function remember(map, key, value, limit) {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value);
}
export function resetInlineCache(db) { caches.delete(db); }

export const ACTIVE_SQL = "SELECT date,dataset_id FROM active_versions WHERE date>=? ORDER BY date LIMIT 8";
export const MANIFEST_SQL = "SELECT id,manifest FROM datasets WHERE id IN (SELECT value FROM json_each(?))";
export const SNAPSHOT_SQL = "SELECT payload FROM snapshots WHERE dataset_id=? AND group_id=?";
export const USER_SQL = "SELECT group_id FROM users WHERE user_id=?";
// The small catalog (one row per known group) is read only after a miss in the
// published days, at most once an hour per isolate. It tells "absent from the
// latest PDFs" apart from a typo.
export const CATALOG_SQL = "SELECT id FROM catalog";
const CATALOG_TTL_MS = 3_600_000;

async function knownGroups(store, cache, nowMs) {
  if (!(cache.catalog && nowMs - cache.catalog.at < CATALOG_TTL_MS))
    cache.catalog = { at: nowMs, ids: new Set((await store.all(CATALOG_SQL)).map(row => row.id)) };
  return cache.catalog.ids;
}

async function publishedDays(store, cache, today, nowMs) {
  if (!(cache.active?.today === today && nowMs - cache.active.at < ACTIVE_TTL_MS))
    cache.active = { today, at: nowMs, rows: await store.all(ACTIVE_SQL, today) };
  // A dataset's manifest is immutable, so it never needs to be read again.
  const missing = [...new Set(cache.active.rows.map(row => row.dataset_id))].filter(id => !cache.manifests.has(id));
  if (missing.length) for (const row of await store.all(MANIFEST_SQL, JSON.stringify(missing)))
    remember(cache.manifests, row.id, new Set(Object.keys(JSON.parse(row.manifest))), 16);
  return cache.active.rows.filter(row => cache.manifests.has(row.dataset_id))
    .map(row => ({ date: row.date, dataset: row.dataset_id, groups: cache.manifests.get(row.dataset_id) }));
}

async function loadSnapshots(store, cache, wanted) {
  const key = item => item.dataset + "\u0000" + item.group;
  const missing = [...new Map(wanted.filter(item => !cache.snapshots.has(key(item))).map(item => [key(item), item])).values()];
  if (missing.length) {
    const results = await store.batch(missing.map(item => [SNAPSHOT_SQL, item.dataset, item.group]));
    missing.forEach((item, index) => {
      const row = results[index]?.results?.[0];
      if (row) remember(cache.snapshots, key(item), JSON.parse(row.payload), 256);
    });
  }
  return wanted.map(item => cache.snapshots.get(key(item)) ?? null);
}

async function subscribedGroup(store, cache, userId, nowMs) {
  const known = cache.users.get(userId);
  if (known && known.until > nowMs) return known.group;
  const group = (await store.first(USER_SQL, userId))?.group_id ?? null;
  remember(cache.users, userId, { group, until: nowMs + USER_TTL_MS }, 500);
  return group;
}

// --- Answer ----------------------------------------------------------------

// Before 16:00 the nearest school day can be today. After the switch time the
// next published day goes first, like the pinned card.
function defaultDays(days, group, today, time) {
  const own = days.filter(day => day.groups.has(group));
  const later = own.filter(day => day.date > today);
  return (time >= SWITCH_TIME && later.length ? later : own).slice(0, 2);
}

export async function answerInline(store, { userId, query = "", language = "ru", now = new Date(), branded = false, bot = DEFAULT_BOT, appUrl = null } = {}) {
  const w = words[lang(language)];
  const cache = cacheFor(store.db);
  const today = dateInTimezone(now, zone), time = timeInTimezone(now, zone);
  const options = { today, now, language, branded, bot };
  const parsed = parseInlineQuery(query, today);
  const button = appUrl ? { text: w.app, web_app: { url: appUrl } } : { text: w.app, start_parameter: "inline" };
  const answer = (results, { personal = false, short = false } = {}) => ({
    results: results.slice(0, INLINE_RESULTS_LIMIT), cache_time: personal || short ? 60 : 300,
    is_personal: personal, button,
  });
  const hint = (title = w.hintTitle, description = w.hintDescription, id = "hint") =>
    article(id, title, description, w.hintText(bot), keyboard(null, options));

  let personal = false, group = parsed.group;
  if (!group) {
    // "@MGMK_app" or "@MGMK_app завтра" from a subscriber shows their own group.
    if (!Number.isSafeInteger(userId)) return answer([hint()]);
    group = await subscribedGroup(store, cache, userId, now.getTime());
    if (!group) return answer([hint()], { personal: true });
    personal = true;
  }
  if (parsed.date === null) return answer([hint(w.badDateTitle, w.badDateDescription, "date")], { personal });

  const days = await publishedDays(store, cache, today, now.getTime());
  const catalog = new Set(days.flatMap(day => [...day.groups]));
  let groups = personal ? [group] : matchGroups(catalog, group);
  // A known group can be missing from the latest PDFs: say so instead of "no such group".
  if (!groups.length) groups = matchGroups(await knownGroups(store, cache, now.getTime()), group);
  const unknown = () => answer([hint(w.unknownTitle, w.unknownDescription, "unknown")], { short: true });
  if (!groups.length) return unknown();
  // With cards present, a list of absent groups would only add noise.
  const absentLimit = shown => shown ? (groups.length === 1 ? 1 : 0) : 5;
  const notice = (id, kind, title, description) => article(resultId(kind, id ?? "", parsed.date ?? ""), title, description,
    "<b>" + escapeHtml(title) + "</b>\n" + escapeHtml(description), keyboard(id, options));

  if (parsed.date) {
    const day = days.find(item => item.date === parsed.date);
    const label = dayLabel(parsed.date, today, lang(language));
    // One notice for the whole day, not one per matching group.
    if (!day) {
      const id = groups.length === 1 ? groups[0] : null, name = id ? displayGroup(id) : "";
      return answer([parsed.date < today
        ? notice(id, "past", w.past(name, label), w.pastDescription)
        : notice(id, "later", w.notYet(name, label), w.notYetDescription)], { personal, short: true });
    }
    const present = groups.filter(id => day.groups.has(id));
    const results = await cards(present.map(id => ({ id, day })));
    for (const id of groups.filter(id => !day.groups.has(id)).slice(0, absentLimit(results.length)))
      results.push(notice(id, "absent", w.absent(displayGroup(id), label), w.absentDescription));
    return results.length ? answer(results, { personal, short: !present.length }) : unknown();
  }

  const picks = [], missing = [];
  for (const id of groups) {
    const chosen = defaultDays(days, id, today, time).slice(0, groups.length > 1 ? 1 : 2);
    if (chosen.length) for (const day of chosen) picks.push({ id, day });
    else missing.push(id);
  }
  const results = await cards(picks);
  for (const id of missing.slice(0, absentLimit(results.length)))
    results.push(days.length ? notice(id, "absent", w.notListed(displayGroup(id)), w.absentDescription)
      : notice(id, "later", w.noUpcoming(displayGroup(id)), w.notYetDescription));
  // The next day may be published soon: keep Telegram's cache short meanwhile.
  return results.length ? answer(results, { personal, short: results.length < 2 }) : unknown();

  // Read only the snapshots of the chosen (group, day) pairs.
  async function cards(picks) {
    const schedules = await loadSnapshots(store, cache, picks.map(pick => ({ dataset: pick.day.dataset, group: pick.id })));
    return picks.flatMap((pick, index) => {
      const schedule = schedules[index];
      if (!schedule) return [];
      const { title, text } = renderInlineSchedule(schedule, options);
      return [article(resultId("s", pick.id, pick.day.date), title, summarizeSchedule(schedule, language), text, keyboard(pick.id, options))];
    });
  }
}
