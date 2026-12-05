import { fold, lessonsOf, state, webApp } from "./model.js";
import { subjectId } from "./subjects.js";

const teacherId = name => fold(name).replace(/\s/gu, "");
const prefix = group => "mgmk.split." + (webApp?.initDataUnsafe?.user?.id ?? "local") + "." + group + ".";
const memory = new Map();
const allVariants = lesson => [lesson, ...lesson.variants ?? []];

export function splitOf(lesson) {
  const variants = allVariants(lesson);
  const subjects = [...new Set(variants.map(v => subjectId(v.subject)))].sort();
  if (subjects.length < 2 && new Set(variants.map(v => teacherId(v.teacher))).size < 2) return null;
  return { family: subjects.join("+"), variants };
}

export function readSplit(group, family) {
  const key = prefix(group) + family;
  if (memory.has(key)) return memory.get(key);
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

export function saveSplit(group, family, variant) {
  const key = prefix(group) + family;
  const choice = variant === null ? null : variant === "all" ? { all:true }
    : {teacher:variant.teacher ?? "", subject:variant.subject ?? "", subgroup:variant.subgroup ?? null};
  memory.set(key, choice);
  try {
    if (choice) localStorage.setItem(key, JSON.stringify(choice));
    else localStorage.removeItem(key);
  } catch { /* In-memory selection is available for this session. */ }
}

function unique(variants, predicate) {
  const matches = variants.filter(predicate);
  return matches.length === 1 ? matches[0] : null;
}

export function resolveSplit(split, choice) {
  if (!split || !choice || choice.all) return null;
  const { variants } = split;
  const teacher = teacherId(choice.teacher), subject = subjectId(choice.subject);
  return (teacher && unique(variants, v => teacherId(v.teacher) === teacher))
    || (choice.subgroup && unique(variants, v => v.subgroup === choice.subgroup))
    || (subject && unique(variants, v => subjectId(v.subject) === subject)) || null;
}

export function lessonView(lesson, group) {
  const split = group && splitOf(lesson);
  const choice = split ? readSplit(group, split.family) : null;
  const own = resolveSplit(split, choice);
  return { split, choice, own, variants:own ? [own] : allVariants(lesson) };
}

export function groupSplits(days = state.data.week.days) {
  const splits = new Map();
  for (const day of [...days].sort((a,b) => b.date.localeCompare(a.date))) for (const lesson of lessonsOf(day)) {
    const split = splitOf(lesson);
    if (split && !splits.has(split.family)) splits.set(split.family, split);
  }
  return [...splits.values()];
}
