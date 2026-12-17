import { createHash } from "node:crypto";
import { parseScheduleDate } from "../dates.js";
import { bellEvents, buildScheduleTimeline } from "../schedule/timeline.js";
import { lessonMark, mergedStudentRoom, outsideLessonMark } from "../schedule/student-table.js";
import { checkedStudentPages } from "../schedule/student-layout.js";
import { groupKey, displayGroup, isGroupLabel, mergeCatalog } from "./catalog.js";
import { degradedNotice, degradedRowsLimit, degradedRowLength } from "./degraded.js";
import { compactSchedule, validSchedule } from "./ingest.js";

const clean = value => String(value ?? "").replace(/\s+/gu, " ").trim();
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const border = line => /^[-+L└─┌┐┘┬┴┼]/u.test(line);
const heading = line => /^(?:РАСПИСАНИЕ|с уч[её]том|ПОНЕДЕЛЬНИК|ВТОРНИК|СРЕД[АУ]|ЧЕТВЕРГ|ПЯТНИЦ[АУ]|СУББОТ[АУ]|ВОСКРЕСЕНЬЕ)/iu.test(line);
const footer = line => /^Зам\.\s*директора/iu.test(line);
const noteText = text => /^(?:вся группа|подгрупп[аы]|примечание|\*|для |сбор |занятия |начало )/iu.test(text);
// A few isolated typos are safe to publish; above this threshold suspect the whole PDF layout.
const degradedShare = 0.1;

function dateOf(pdf, expectedDate) {
  const nameDate = parseScheduleDate(pdf.source.name);
  const bodyDate = parseScheduleDate(pdf.text);
  if (!nameDate || nameDate !== bodyDate || (pdf.source.scheduleDate && pdf.source.scheduleDate !== nameDate)
    || (expectedDate && expectedDate !== nameDate)) throw new Error("Student filename/PDF date mismatch");
  return nameDate;
}

function teacherName(value) {
  return clean(value).replace(/^(.+?)\s+([А-ЯЁA-Z])\s+([А-ЯЁA-Z])$/u, "$1 $2.$3.");
}

function scheduleHash(schedule) {
  // Source coordinates do not trigger correction notifications on PDF reflow.
  const { date, canonicalGroup: group, lessons, statuses, notes, timeline, degraded } = schedule;
  return hash({ date, group, lessons: lessons.map(l => ({ number: l.number,
    variants: l.variants.map(v => ({ subject: v.subject, room: v.room, teacher: v.teacher })), notes: l.notes.map(n => n.text) })),
    statuses: statuses.map(s => s.text), notes: notes.map(n => n.text),
    times: timeline.map(e => [e.type, e.number, e.start, e.end]), ...(degraded && { degraded }) });
}

// The extractor runs once per PDF. A single traversal discovers EVERY group,
// retains every data row and its provenance, and keeps subgroup tuples linked.
// No calls to the old single-group parser and no catch-and-filter catalog.
export function parseAllGroupSchedules(pdf, { expectedDate, bells, previousCatalog = [] } = {}) {
  const date = dateOf(pdf, expectedDate);
  const groups = new Map();
  let current = null;
  let tableSeen = false;
  let footerSeen = false;
  // Some PDFs omit the signature. A closing bottom border after the last row
  // still proves the table ended: page breaks use "+----" rows instead.
  let closedSeen = false;
  let dataRows = 0;
  let accountedRows = 0;
  const structuralErrors = [];

  function error(code, message, ref, recoverable = false) {
    current.errors.push({ code, message, ...ref });
    current.blocked = recoverable && current.blocked !== "block" ? "row" : "block";
  }
  function note(text, ref) {
    const entry = { text, ...ref };
    const last = current.lessons.at(-1);
    if (last) last.notes.push(entry);
    else current.notes.push(entry);
  }

  for (const page of checkedStudentPages(pdf)) for (const pdfRow of page.rows) {
    const line = clean(pdfRow.line);
    const ref = { page: page.pageNumber, row: pdfRow.row, raw: pdfRow.raw };
    if (border(line)) { if (/^[L└]/u.test(line) && tableSeen) closedSeen = true; continue; }
    if (heading(line)) continue;
    if (footer(line)) { footerSeen = true; continue; }
    if (!/[¦|]/u.test(line)) {
      if (!line) continue;
      if (current && !footerSeen) {
        current.rawRows.push(ref); dataRows++; accountedRows++;
        // Unruled notes are real content in the September PDF, not decoration.
        if (!current.blocked) note(line, ref);
      } else structuralErrors.push({ message: "Unrecognized text outside table", ...ref });
      continue;
    }
    if (footerSeen) { structuralErrors.push({ message: "Table data after footer", ...ref }); continue; }
    closedSeen = false;
    const cells = line.split(/[¦|]/u).map(clean);
    if (/^(?:No|гр\.)$/iu.test(cells[1]) || cells[3] === "Предмет") { tableSeen = true; continue; }
    if (cells.every(cell => !cell)) continue;
    if (pdfRow.uncertainBoundary) {
      structuralErrors.push({ message: "Uncertain group boundary", ...ref });
      current = null;
      continue;
    }
    const label = pdfRow.groupStart ?? cells[1];
    const newGroup = label && isGroupLabel(label);
    const knownMark = label && !newGroup && lessonMark(label);
    const unknownMark = label && !newGroup && !knownMark;
    if (newGroup) {
      const id = groupKey(label);
      if (groups.has(id) && current?.id !== id) {
        structuralErrors.push({ message: "Non-contiguous repeated group block", group: label, ...ref });
      }
      current = groups.get(id) ?? { id, group: label, date, lessons: [], notes: [], statuses: [], rawRows: [], errors: [] };
      groups.set(id, current);
    } else if (unknownMark && (!current || /\p{Nd}/u.test(groupKey(label)))) {
      structuralErrors.push({ message: "Unrecognized group column", ...ref });
      current = null;
      continue;
    }
    dataRows++;
    if (!current) { structuralErrors.push({ message: "Orphan table row", ...ref }); continue; }
    current.rawRows.push(ref);
    accountedRows++;
    if (unknownMark) error("label", "Unrecognized lesson mark", ref);
    if (pdfRow.fault) error(pdfRow.fault, "Conflicting or ambiguous table cells", ref, pdfRow.ambiguous);
    // Resume only at the next explicit, intact number in the same block.
    // All other failures retain the original safe-prefix policy.
    if (current.blocked) {
      if (current.blocked === "block" || pdfRow.fault || !/^\d{1,2}$/u.test(cells[2])) continue;
      current.blocked = null;
    }
    // Short text rows are notes/statuses. A numbered lesson needs its columns.
    const merged = mergedStudentRoom(cells);
    const validColumns = cells.length === 7 || (cells.length === 5 && !cells[2]) || merged;
    const outsideMark = outsideLessonMark(cells);
    if (!validColumns || cells[0] || (cells.at(-1) && !outsideMark)) {
      error("columns", "Malformed table columns", ref);
      continue;
    }
    const numberText = cells[2];
    const subject = cells[3];
    const room = cells.length === 7 ? cells[4] : merged?.room ?? "";
    const teacher = teacherName(cells.length === 7 ? cells[5] : merged?.teacher);
    if (!numberText) {
      if (!subject && !room && !teacher) continue;
      if (noteText(subject) && !room && !teacher) {
        note(subject, ref);
      } else if (!current.lessons.length) {
        // A text-only block can represent practice, holidays, or another status.
        current.statuses.push({ text: [subject, room, teacher].filter(Boolean).join(" — "), ...ref });
      } else if (cells.length === 5) {
        note(subject, ref);
      } else if (!subject) {
        const variant = current.lessons.at(-1).variants.at(-1);
        // Preserve a wrapped cell with the SAME tuple instead of shifting it to
        // a separate parallel array or guessing a subgroup identity.
        if (room) variant.room = clean(`${variant.room} ${room}`);
        if (teacher) variant.teacher = clean(`${variant.teacher} ${teacher}`);
        variant.continuations.push(ref);
      } else {
        current.lessons.at(-1).variants.push({ subject, room, teacher, ...ref, continuations: [] });
      }
      continue;
    }
    if (!/^\d{1,2}$/u.test(numberText) || Number(numberText) < 1) { error("lesson_number", "Invalid lesson number", ref); continue; }
    const number = Number(numberText);
    if (!subject) { error("subject", "Missing subject", ref); continue; }
    let lesson = current.lessons.at(-1);
    if (lesson && number < lesson.number) { error("order", "Out-of-order lesson number", ref); continue; }
    if (!lesson || lesson.number !== number) {
      lesson = { number, variants: [], notes: [] };
      current.lessons.push(lesson);
    }
    lesson.variants.push({ subject, room, teacher, ...ref, continuations: [] });
    if (knownMark) lesson.notes.push({ text: label, ...ref });
    if (outsideMark && !(knownMark && label.toLowerCase() === outsideMark.toLowerCase()))
      lesson.notes.push({ text: outsideMark, ...ref });
  }
  if (!tableSeen || !groups.size || !(footerSeen || closedSeen)) structuralErrors.push({ message: "Incomplete student table envelope" });
  const dayEvents = bellEvents(bells, date);
  const schedules = [];
  const errors = [];
  const warnings = [];
  for (const group of groups.values()) {
    if (!group.errors.length && !group.lessons.length && !group.statuses.length && !group.notes.length)
      group.errors.push({ code: "empty", message: "Empty group block" });
    const degraded = group.errors.length ? {
      reason: group.errors[0].code,
      rows: group.rawRows.slice(0, degradedRowsLimit).map(row => row.raw.slice(0, degradedRowLength)),
    } : undefined;
    if (degraded) {
      errors.push({ group: group.group, id: group.id, errors: group.errors });
      group.notes.unshift({ text: degradedNotice });
    }
    const untimed = [];
    group.lessons = group.lessons.filter(lesson => {
      if (dayEvents.some(e => e.type === "lesson" && e.number === lesson.number)) return true;
      if (lesson.number <= 24) untimed.push(lesson);
      const variants = lesson.variants.map(v => ({
        text: [v.subject, v.room && `ауд. ${v.room}`, v.teacher].filter(Boolean).join(" · "),
      }));
      group.notes.push({ text: `${lesson.number}-й урок: время не указано, уточните в колледже` }, ...variants, ...lesson.notes);
      warnings.push({ id: group.id, number: lesson.number });
      return false;
    });
    const schedule = { date, group: group.group, canonicalGroup: group.id, displayGroup: displayGroup(group.group),
      lessons: group.lessons, notes: group.notes, statuses: group.statuses,
      ...(untimed.length && { untimedLessons: untimed }),
      timeline: group.lessons.length ? buildScheduleTimeline(group.lessons, dayEvents) : [],
      source: { id: pdf.source.id, name: pdf.source.name, url: pdf.source.downloadUrl, pageCount: pdf.pageCount }, rows: group.rawRows,
      ...(degraded && { degraded }) };
    schedule.hash = scheduleHash(schedule);
    if (degraded && !validSchedule(compactSchedule(schedule), { date }, { [group.id]: schedule.hash })) {
      // An unsafe prefix must not make staging reject the entire document.
      delete schedule.untimedLessons;
      Object.assign(schedule, { lessons: [], timeline: [], statuses: [], notes: [{ text: degradedNotice }] });
      schedule.hash = scheduleHash(schedule);
    }
    schedules.push(schedule);
  }
  const observations = [...groups.values()].map(({ group }) => ({ group, date }));
  return { schemaVersion: 1, date, catalog: mergeCatalog(previousCatalog, observations), observations, schedules, errors, structuralErrors, warnings,
    coverage: { discovered: groups.size, parsed: schedules.length, dataRows, accountedRows },
    publishable: structuralErrors.length === 0 && errors.length <= Math.max(2, Math.ceil(degradedShare * groups.size)) };
}
