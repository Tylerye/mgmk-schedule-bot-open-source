import { createHash } from "node:crypto";
import { parseScheduleDate } from "../dates.js";
import { isExactGroup, looksLikeGroup, normalizeGroupName } from "../group.js";
import { bellEvents, buildScheduleTimeline } from "./timeline.js";
import { lessonMark, mergedStudentRoom, outsideLessonMark } from "./student-table.js";
import { checkedStudentPages } from "./student-layout.js";
import { isGroupLabel } from "../personal/catalog.js";

function cleanCell(value) {
  return String(value ?? "").replace(/[|¦]/g, "").replace(/\s+/g, " ").trim();
}

function parseTableLine(line) {
  if (!/[|¦]/.test(line)) return null;
  const cells = line.split(/[|¦]/).map(cleanCell);
  const merged = mergedStudentRoom(cells);
  return {
    group: cells[1] ?? "",
    lesson: cells[2] ?? "",
    subject: cells[3] ?? "",
    room: cells.length === 7 ? cells[4] : merged?.room ?? "",
    teacher: cells.length === 7 ? cells[5] : merged?.teacher ?? "",
    // The 8Са card has no mark notes, so an accepted outside mark is dropped
    // like a mark in the group column.
    valid: !cells[0] && (!cells.at(-1) || outsideLessonMark(cells) !== "") && (cells.length === 7 || merged !== null || (cells.length === 5 && !cells[2])),
  };
}

function formatTeacher(value) {
  const cleaned = cleanCell(value);
  const match = cleaned.match(/^(.+?)\s+([А-ЯЁA-Z])\s+([А-ЯЁA-Z])$/u);
  return match ? `${match[1]} ${match[2]}.${match[3]}.` : cleaned;
}

function appendContinuation(entry, row) {
  if (!entry) return;
  const subject = cleanCell(row.subject);
  const room = cleanCell(row.room).replace(/\s*-\s*$/u, "");
  const teacher = formatTeacher(row.teacher);
  if (subject && subject !== entry.subject && !entry.subjectVariants.includes(subject)) entry.subjectVariants.push(subject);
  if (room && !entry.rooms.includes(room)) entry.rooms.push(room);
  if (teacher && !entry.teachers.includes(teacher)) entry.teachers.push(teacher);
}

export function applyBellSchedule(schedule, { bells, displayGroup = "8Са" }) {
  const dayEvents = bellEvents(bells, schedule.date);
  // Keep late PDF rows visible without giving them a made-up time or
  // rejecting the whole document. Reapplying bells must keep those rows.
  const source = [...schedule.lessons, ...(schedule.untimedLessons ?? [])];
  const untimed = source.filter(row => !dayEvents.some(e => e.type === "lesson" && e.number === row.number));
  const timeline = buildScheduleTimeline(untimed.length ? source.filter(row => !untimed.includes(row)) : source, dayEvents);
  const result = {
    ...schedule,
    displayGroup,
    lessons: timeline.filter((event) => event.type === "lesson"),
    timeline,
  };
  if (untimed.length) result.untimedLessons = untimed.map(({ start, end, time, type, ...lesson }) => lesson);
  else delete result.untimedLessons;
  result.hash = createHash("sha256")
    .update(JSON.stringify({ date: result.date, group: result.canonicalGroup, lessons: result.lessons, timeline: result.timeline, untimed: result.untimedLessons }))
    .digest("hex");
  return result;
}

export function parseGroupSchedule(parsedPdf, { targetGroup, expectedDate, bells, displayGroup = "8Са" }) {
  const filenameDate = parseScheduleDate(parsedPdf.source.name);
  const documentDate = parseScheduleDate(parsedPdf.text);
  if (!filenameDate) throw new Error(`No schedule date in filename ${parsedPdf.source.name}`);
  if (!documentDate) throw new Error("No schedule date found inside PDF");
  if (filenameDate !== documentDate || (parsedPdf.source.scheduleDate && parsedPdf.source.scheduleDate !== filenameDate))
    throw new Error(`Filename/PDF date mismatch: ${filenameDate} vs ${documentDate}`);
  if (expectedDate && filenameDate !== expectedDate) throw new Error(`Unexpected schedule date: ${filenameDate}, expected ${expectedDate}`);

  let insideTarget = false;
  let foundTarget = false;
  const lessons = [];

  outer: for (const page of checkedStudentPages(parsedPdf)) {
    for (const pdfRow of page.rows) {
      if (pdfRow.uncertainBoundary) throw new Error("Uncertain group boundary");
      const row = parseTableLine(pdfRow.line);
      if (!row) continue;
      const groupCell = pdfRow.groupStart ?? cleanCell(row.group);
      if (groupCell && (looksLikeGroup(groupCell) || isGroupLabel(groupCell))) {
        if (isExactGroup(groupCell, targetGroup)) {
          insideTarget = true;
          foundTarget = true;
        } else if (insideTarget) {
          break outer;
        }
      }
      if (!insideTarget) continue;

      if (pdfRow.fault || !row.valid || (groupCell && !isExactGroup(groupCell, targetGroup) && !lessonMark(groupCell))) {
        const code = pdfRow.fault ?? "columns";
        const error = new Error(code === "lesson_number" ? "Invalid lesson number" : "Malformed table columns");
        error.location = { page: page.pageNumber, row: pdfRow.row, code };
        throw error;
      }

      const numberMatch = row.lesson.match(/^(\d{1,2})$/u);
      if (!numberMatch) {
        if (cleanCell(row.lesson)) throw new Error("Invalid lesson number");
        if (!groupCell) appendContinuation(lessons.at(-1), row);
        continue;
      }
      const number = Number(numberMatch[1]);
      const subject = cleanCell(row.subject);
      if (!subject) throw new Error(`Missing subject for lesson ${number} in ${targetGroup}`);
      const room = cleanCell(row.room).replace(/\s*-\s*$/u, "");
      const teacher = formatTeacher(row.teacher);
      const previous = lessons.at(-1);
      if (previous?.number === number && !groupCell && previous.page === page.pageNumber
        && ((subject !== previous.subject && !previous.subjectVariants.includes(subject)) || (teacher && !previous.teachers.includes(teacher))
          || (room && !previous.rooms.includes(room)))) {
        appendContinuation(previous, row);
        continue;
      }
      lessons.push({
        number,
        subject,
        subjectVariants: [],
        rooms: room ? [room] : [],
        teachers: teacher ? [teacher] : [],
        page: page.pageNumber,
      });
    }
  }

  if (!foundTarget) throw Object.assign(new Error(`Exact group ${targetGroup} was not found`), { code: "GROUP_NOT_FOUND" });
  if (lessons.length === 0) throw new Error(`Group ${targetGroup} has no parseable lessons`);
  if (new Set(lessons.map((lesson) => lesson.number)).size !== lessons.length) {
    throw new Error(`Duplicate lesson numbers found for ${targetGroup}`);
  }

  const schedule = {
    date: filenameDate,
    group: targetGroup,
    canonicalGroup: normalizeGroupName(targetGroup),
    lessons,
    source: {
      id: parsedPdf.source.id,
      name: parsedPdf.source.name,
      url: parsedPdf.source.downloadUrl,
      pageCount: parsedPdf.pageCount,
    },
  };
  return applyBellSchedule(schedule, { bells, displayGroup });
}
