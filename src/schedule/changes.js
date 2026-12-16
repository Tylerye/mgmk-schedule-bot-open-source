import { scheduleViewTimeline } from "./view-timeline.js";

const present = values => (values ?? []).filter(Boolean).join(" / ");
const time = lesson => lesson.start && lesson.end ? `${lesson.start}–${lesson.end}` : "";

// Keep the parser hash for source tracking. Compare the fields shown on the card.
export function visibleScheduleKey(schedule) {
  // The group name is not part of what changed: renaming must not look like an update.
  const events = scheduleViewTimeline(schedule);
  const rows = schedule.untimedLessons ? events.concat(schedule.untimedLessons.map(row => ({ ...row, type: "lesson" }))) : events;
  return JSON.stringify([rows.map(event => {
    const timing = [event.type, event.start ?? null, event.end ?? null];
    if (event.type === "lesson") return [...timing, Number(event.number), present(subject(event)),
      present(event.rooms), present(event.teachers)];
    if (event.type === "curator_hour" || event.type === "information_hour")
      return [...timing, event.rooms?.length ? present(event.rooms) : event.room ?? null];
    return timing;
  })]);
}

function lessonsByNumber(schedule) {
  const timedLessons = scheduleViewTimeline(schedule).filter((event) => event.type === "lesson");
  const lessons = timedLessons.length ? timedLessons : (schedule?.lessons ?? []);
  return new Map([...lessons, ...(schedule.untimedLessons ?? [])].map((lesson) => [Number(lesson.number), lesson]));
}

function display(value) {
  const text = Array.isArray(value) ? value.filter(Boolean).join(" / ") : String(value ?? "");
  const trimmed = text.trim();
  const characters = Array.from(trimmed);
  return trimmed ? `${characters.slice(0, 80).join("")}${characters.length > 80 ? "…" : ""}` : "—";
}

function subject(lesson) {
  return [lesson.subject, ...(lesson.subjectVariants ?? [])].filter(Boolean);
}

export function describeScheduleChanges(previous, current, { includeDetails = false } = {}) {
  if (!previous || !current) return [];
  const before = lessonsByNumber(previous);
  const after = lessonsByNumber(current);
  const numbers = [...new Set([...before.keys(), ...after.keys()])].sort((left, right) => left - right);
  const changes = [];

  for (const number of numbers) {
    const oldLesson = before.get(number);
    const newLesson = after.get(number);
    if (!oldLesson) {
      changes.push(`${number} урок добавлен: ${display(subject(newLesson))}`);
      continue;
    }
    if (!newLesson) {
      changes.push(`${number} урок убран: ${display(subject(oldLesson))}`);
      continue;
    }
    const from = display(subject(oldLesson));
    const to = display(subject(newLesson));
    if (present(subject(oldLesson)) !== present(subject(newLesson))) changes.push(`${number} урок: ${from} → ${to}`);
    if (includeDetails) {
      for (const [label, before, after] of [
        ["кабинет", present(oldLesson.rooms), present(newLesson.rooms)],
        ["время", time(oldLesson), time(newLesson)],
      ]) {
        if (before !== after) changes.push(`${number} урок, ${label}: ${display(before)} → ${display(after)}`);
      }
    }
  }

  return changes;
}
