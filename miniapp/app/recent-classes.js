import { format, lessonsOf, noon, words } from "./model.js";
import { subjectId } from "./subjects.js";
import { lessonView } from "./subgroups.js";

export function recentSubjects(data, date, time) {
  const result = new Map();
  const byName = new Map((data.subjects ?? []).map(subject => [subjectId(subject.label),subject]));
  const days = [...data.week.days, ...(data.previousStudyDay ? [data.previousStudyDay] : [])];
  const recent = days.filter(day => day.date < date && lessonsOf(day).length).sort((a,b) => b.date.localeCompare(a.date))[0];
  for (const day of [days.find(day => day.date === date), recent].filter(Boolean)) {
    for (const lesson of [...lessonsOf(day)].sort((a,b) => b.start.localeCompare(a.start))) {
      if (day.date === date && lesson.start > time) continue;
      for (const variant of lessonView(lesson,data.group.id).variants) {
        const subject = byName.get(subjectId(variant.subject));
        if (subject && !result.has(subject.key)) result.set(subject.key, {
          subject, hint: format({weekday:"short"}).format(noon(day.date)) + " · " + words().lessonNo(lesson.number)
        });
        if (result.size === 6) return result;
      }
    }
  }
  return result;
}
