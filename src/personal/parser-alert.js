import { createHash } from "node:crypto";
import { TEACHERS } from "../teachers.js";

const prefix = "owner:alert:";
export const ownerAlertDailyLimit = 20;
const scopes = ["personal", "main", "teachers"];
const labels = {
  document: "структура таблицы",
  columns: "столбцы",
  lesson_number: "номер урока",
  subject: "предмет",
  order: "порядок уроков",
  empty: "пустой блок",
  label: "название группы",
  bell: "урок без времени",
  teacher_missing: "строка не найдена",
  teacher_duplicate: "найдено несколько строк",
  teacher_bell: "урок без времени",
  extract: "ошибка извлечения текста",
  download: "PDF не скачался",
  main_parse: "ошибка разбора 8Са",
  teacher_parse: "ошибка разбора учительского PDF",
  personal_parse: "ошибка разбора расписаний групп",
  upload: "ошибка публикации",
};
const teacherCodes = ["teacher_missing", "teacher_duplicate", "teacher_bell"];
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const byKey = (a, b) => a.localeCompare(b);

function validEvent(event, scope) {
  if (!event || !Object.hasOwn(labels, event.code)) return false;
  if (teacherCodes.includes(event.code)) {
    if (scope !== "teachers" || !TEACHERS.some(teacher => teacher.id === event.id)) return false;
  } else if (event.id !== undefined && (scope !== "personal" || typeof event.id !== "string"
    || !/^\d{1,3}\p{L}{1,6}$/u.test(event.id))) return false;
  if (!["bell", "teacher_bell"].includes(event.code)) return event.number === undefined;
  return Number.isInteger(event.number) && event.number > 0 && event.number <= 99;
}

export function validParserAlert(body) {
  return body && Array.isArray(body.reports) && body.reports.length > 0 && body.reports.length <= 18
    && body.reports.every(report => report && typeof report.date === "string" && /^20\d\d-\d\d-\d\d$/u.test(report.date)
      && scopes.includes(report.scope) && Number.isSafeInteger(report.generation) && report.generation > 0
      && typeof report.published === "boolean" && Number.isInteger(report.groups) && report.groups >= 0 && report.groups <= 200
      && Array.isArray(report.events) && report.events.length <= 800 && report.events.every(event => validEvent(event, report.scope))
      && (report.published || report.events.length > 0));
}

function eventText({ code, id, number }) {
  const subject = teacherCodes.includes(code) ? TEACHERS.find(t => t.id === id)?.name : id;
  return [subject, number && `${number}-й урок без времени` || labels[code]].filter(Boolean).join(" — ");
}

export function parserAlertText(report) {
  const date = report.date.slice(8) + "." + report.date.slice(5, 7);
  if (report.recovered) return `${date}: разбор восстановился${report.groups ? `. Опубликовано ${report.groups}/${report.groups}` : ""}.`;
  const name = report.scope === "teachers" ? "Учительский PDF" : report.scope === "main" ? "PDF 8Са" : "Расписания групп";
  const broken = new Set(report.events.filter(event => event.id && !["bell", "teacher_bell"].includes(event.code)).map(event => event.id)).size;
  const count = report.scope === "personal" && broken && report.groups ? ` (${broken} из ${report.groups} групп)` : "";
  const status = report.published ? "опубликовано с замечаниями" : "публикация остановлена";
  const examples = report.events.slice(0, 10).map(eventText);
  if (report.events.length > examples.length) examples.push(`и еще ${report.events.length - examples.length}`);
  return `${date} · ${name}${count}: ${status}.\n${examples.join("; ")}.`;
}

export function parserAlertMessage(reports) {
  const text = reports.map(parserAlertText).join("\n\n");
  return text.length > 3450 ? text.slice(0, 3400) + "\nОстальные события есть в сводке Actions." : text;
}

export async function enqueueParserAlert(store, ownerId, { reports }, now = Date.now()) {
  if (!Number.isSafeInteger(Number(ownerId)) || Number(ownerId) < 1) return { queued: false, messages: [] };
  const day = new Date(now).toISOString().slice(0, 10);
  const states = [];
  for (const report of reports) {
    const events = [...new Set(report.events.map(({ code, id, number }) => JSON.stringify([code, id ?? null, number ?? null])))].sort(byKey);
    const fingerprint = digest([report.scope, events]);
    // Keep recovery scoped to the parser that failed. Job JSON already holds
    // the incident history, including reports bundled for several dates.
    const last = await store.first(
      "SELECT entry.value state FROM jobs j CROSS JOIN json_each(j.payload,'$.states') entry "
      + "WHERE j.id>=? AND j.id<? AND j.kind='owner_alert' AND j.user_id=? AND j.status IN ('pending','done','uncertain') "
      + "AND json_extract(entry.value,'$.date')=? AND json_extract(entry.value,'$.scope')=? "
      + "ORDER BY json_extract(entry.value,'$.generation') DESC, json_extract(j.payload,'$.at') DESC LIMIT 1",
      prefix, "owner:alert;", Number(ownerId), report.date, report.scope);
    const previous = last && JSON.parse(last.state);
    if (previous?.generation > report.generation) continue;
    if (events.length ? previous?.fingerprint === fingerprint : !previous || previous.recovered) continue;
    states.push({ date: report.date, scope: report.scope, generation: report.generation,
      fingerprint: events.length ? fingerprint : previous.fingerprint, recovered: !events.length, report });
  }
  if (!states.length) return { queued: false, messages: [] };
  states.sort((a, b) => byKey(a.date, b.date) || byKey(a.scope, b.scope));
  const id = prefix + states[0].date + ":" + digest(states.map(({ date, scope, fingerprint, recovered }) => [date, scope, fingerprint, recovered]));
  const messages = states.map(({ report, recovered }) => ({ ...report, recovered }));
  const payload = JSON.stringify({ at: now, day, manual: true, text: parserAlertMessage(messages),
    states: states.map(({ report, ...state }) => state) });
  const overflow = JSON.stringify({ at: now, day, manual: true, text: "Сегодня много алертов разбора. Остальные события смотри в Actions." });
  // The twentieth slot is reserved for the overflow message. Admission and
  // dedup run in the same SQL statement, so parallel Actions respect the cap.
  const result = await store.run(
    "WITH usage AS (SELECT COUNT(*) n FROM jobs WHERE id>=? AND id<? AND kind='owner_alert' AND json_extract(payload,'$.day')=?) "
    + "INSERT OR IGNORE INTO jobs(id,user_id,epoch,kind,date,priority,due,payload) "
    + "SELECT CASE WHEN usage.n=? THEN ? ELSE ? END,u.user_id,u.epoch,'owner_alert',?,-1,?,CASE WHEN usage.n=? THEN ? ELSE ? END "
    + "FROM usage CROSS JOIN users u WHERE usage.n<? AND u.user_id=? AND u.blocked=0 AND NOT EXISTS(SELECT 1 FROM jobs WHERE id=?)",
    prefix, "owner:alert;", day, ownerAlertDailyLimit - 1, prefix + "overflow:" + day, id, states[0].date, now,
    ownerAlertDailyLimit - 1, overflow, payload, ownerAlertDailyLimit, Number(ownerId), id);
  return { queued: result.meta.changes > 0, messages };
}
