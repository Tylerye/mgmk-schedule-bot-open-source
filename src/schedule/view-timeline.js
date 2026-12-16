import bells from "../../config/bells.json" with { type: "json" };
import { bellEvents } from "./timeline.js";

// The college table calls several gaps meals. For this group only the first
// designated meal (after lesson 3 / Thursday information hour) is lunch.
// Relabel views, not persisted parser hashes or historical lesson times.
export function scheduleViewTimeline(schedule) {
  // Older PDF snapshots can still contain the withdrawn pre-lesson interval.
  const timeline = schedule.timeline?.filter(event => event.type !== "assembly") ?? (schedule.lessons ?? []).map(lesson => ({
    type: "lesson", ...lesson, start: lesson.time?.[0] ?? null, end: lesson.time?.[1] ?? null,
  }));
  // Both intervals on the shortened timetable are explicitly designated meals.
  if (bells.shortDates.includes(schedule.date)) return timeline;
  const meal = bellEvents(bells, schedule.date).find(event => event.type === "lunch");
  return timeline.map(event => event.type === "lunch" && !(event.start === meal?.start && event.end === meal?.end)
    ? { ...event, type: "large_break" } : event);
}
