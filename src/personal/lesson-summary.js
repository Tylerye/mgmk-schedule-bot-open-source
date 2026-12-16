import { scheduleViewTimeline } from "../schedule/view-timeline.js";

const pilotGroup = "8СА";
export const hasLessonSummary = schedule => schedule.canonicalGroup === pilotGroup;
const subjects = lesson => JSON.stringify([...new Set(lesson.variants.map(v => v.subject))].sort());
const rooms = lesson => [...new Set(lesson.variants.map(v => v.room).filter(Boolean))].sort().join(" / ");

export function lessonDetailsChanges(schedule, card) {
  if (!hasLessonSummary(schedule) || !card?.schedule) return undefined;
  if (card.schedule.hash === schedule.hash) return card.parts[0]?.lessonChanges;

  const previous = new Map(scheduleViewTimeline(card.schedule).filter(e => e.type === "lesson").map(e => [e.number, e]));
  const changes = [];
  for (const lesson of scheduleViewTimeline(schedule)) {
    const old = lesson.type === "lesson" && previous.get(lesson.number);
    if (!old) continue;
    if (subjects(old) !== subjects(lesson)) continue;
    const beforeRooms = rooms(old), afterRooms = rooms(lesson);
    const beforeTime = old.start && old.end && `${old.start}–${old.end}`;
    const afterTime = lesson.start && lesson.end && `${lesson.start}–${lesson.end}`;
    const room = beforeRooms && afterRooms && beforeRooms !== afterRooms ? [beforeRooms, afterRooms] : null;
    const time = beforeTime && afterTime && beforeTime !== afterTime ? [beforeTime, afterTime] : null;
    if (room || time) changes.push({ number: lesson.number, room, time });
  }
  return changes.length ? changes : undefined;
}

export const currentLesson = (timeline, time) => timeline.find(e => e.type === "lesson" && e.start && e.end && e.start <= time && time < e.end);

export function lessonSummary(timeline, time, english) {
  const lessons = timeline.filter(e => e.type === "lesson" && e.start && e.end);
  const current = currentLesson(lessons, time);
  const next = lessons.find(e => e.start > time);
  const places = lesson => [...new Set(lesson.variants.map(v =>
    v.room ? `${v.subject}, ${english ? "room" : "каб."} ${v.room}` : v.subject))].join(" / ");
  const lines = [];
  if (current) lines.push((english ? "Now · until " : "Сейчас · до ") + current.end + " · " + places(current));
  if (next) {
    const following = lessons[lessons.indexOf(next) + 1];
    const pair = following && next.number % 2 === 1 && following.number === next.number + 1
      && places(next) === places(following);
    const numbers = pair ? next.number + "–" + following.number : next.number;
    lines.push(current ? (english ? "next " : "дальше ") + numbers + " " + places(next)
      : (english ? "Next · " : "Дальше · ") + next.start + " · " + places(next));
  }
  return lines;
}
