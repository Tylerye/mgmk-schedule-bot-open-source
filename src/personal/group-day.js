import { scheduleViewTimeline } from "../schedule/view-timeline.js";

const types = { lesson: "lesson", lunch: "lunch", break: "break", large_break: "break",
  information_hour: "break", curator_hour: "break" };
const short = (value, limit = 180) => typeof value === "string" ? value.slice(0, limit) : null;

export const displayRoom = room => /^СЗ-$/iu.test(room) ? room.slice(0, -1) : room;

export function groupDayFields(schedule, lang) {
  const events = schedule ? scheduleViewTimeline(schedule).flatMap(event => {
    if (!Object.hasOwn(types, event.type)) return [];
    const type = types[event.type];
    if (type !== "lesson") {
      const subject = event.type === "information_hour" ? (lang === "en" ? "Information period" : "Информационный час")
        : event.type === "curator_hour" ? (lang === "en" ? "Tutor period" : "Кураторский час") : null;
      return [{ type, start: event.start, end: event.end, ...(subject && { subject }) }];
    }
    const variants = (event.variants ?? []).slice(0, 12).map(variant => ({
      subject: short(variant.subject), room: short(displayRoom(variant.room), 60), teacher: short(variant.teacher),
      ...(variant.subgroup != null && { subgroup: short(String(variant.subgroup), 30) }),
    }));
    const [first, ...others] = variants;
    // Marks of one class (ЛР, ЛП…) that the bot card already shows.
    const notes = (event.notes ?? []).map(note => short(note?.text, 120)).filter(Boolean);
    return [{ type, number: event.number, start: event.start, end: event.end, ...first, variants: others, ...(notes.length && { notes }) }];
  }) : [];
  // Keep the header and all subgroups together. Stored schedules already
  // bound both arrays, and the bootstrap enforces the final byte ceiling.
  const notes = [...(schedule?.statuses ?? []), ...(schedule?.notes ?? [])]
    .map(note => short(note.text, 500)).filter(Boolean);
  return { events, ...(notes.length && { notes }) };
}
