import { createHash } from "node:crypto";
import aliases from "../../config/subject-aliases.json" with { type: "json" };

export function splitSubjectTeacher(entry) {
  const tail = /^(.*?)\s+(\p{Lu}[\p{Ll}’'\-]+\s+\p{Lu}\.?(?:\s*\p{Lu}\.?)?)$/u.exec(entry.trim());
  return tail ? { subject: tail[1], teacher: tail[2] } : { subject: entry.trim(), teacher: "" };
}

// The weekly spreadsheet writes one cell as "SUBJECT / Teacher A/ Teacher B";
// each teacher is a subgroup. Rooms "308 / 312" pair with the teachers when
// the counts match.
const teacherLike = /^\p{Lu}[\p{Ll}’'\-]+\s+\p{Lu}\.?(?:\s*\p{Lu}\.?)?$/u;
export function planEntryVariants(entry, room = "") {
  const parts = String(entry ?? "").split("/").map(part => part.replace(/[()]+$/u, "").trim()).filter(Boolean)
    .flatMap((part, index) => {
      // Some XLS cells omit a slash between two complete teacher names.
      // Only split a whole subgroup field with two explicit sets of initials.
      const pair = index && /^(\p{Lu}[\p{Ll}’'\-]+\s+\p{Lu}\.?\s*\p{Lu}\.?)\s+(\p{Lu}[\p{Ll}’'\-]+\s+\p{Lu}\.?\s*\p{Lu}\.?)$/u.exec(part);
      return pair ? pair.slice(1) : [part];
    });
  if (parts.length < 2) {
    const names = splitSubjectTeacher(String(entry ?? "").split("/")[0] ?? "");
    return [{ subject: planSubject(names.subject), teacher: names.teacher, room: String(room ?? "").trim() }];
  }
  const subjects = [], teachers = [];
  for (const [index, part] of parts.entries()) {
    // After the first slash a capitalized word is a teacher ("Физика/Иванов"),
    // a name in capitals is another subject.
    if (teacherLike.test(part) || (index > 0 && /^\p{Lu}[\p{Ll}’'\-]/u.test(part))) { teachers.push(part); continue; }
    const names = splitSubjectTeacher(part);
    subjects.push(planSubject(names.subject));
    if (names.teacher) teachers.push(names.teacher);
  }
  const rooms = String(room ?? "").split("/").map(value => value.trim()).filter(Boolean);
  const roomAt = index => rooms.length === teachers.length ? rooms[index] : rooms.join(" / ");
  if (teachers.length < 2) return [{ subject: subjects.join(" / "), teacher: teachers[0] ?? "", room: rooms.join(" / ") }];
  const paired = subjects.length === teachers.length;
  return teachers.map((teacher, index) => ({ subject: paired ? subjects[index] : subjects.join(" / "), teacher, room: roomAt(index) }));
}

// A Belarusian "і" typed inside a Russian subject name ("РУССКІЙ ЯЗЫК") is a
// typo when the name with "и" is a known subject whose label has no "і".
export function planSubject(name) {
  const value = String(name ?? "").trim();
  if (!/[іІ]/u.test(value) || /[ўЎ]/u.test(value)) return value;
  const fixed = value.replaceAll("і", "и").replaceAll("І", "И");
  const entry = byToken.get(token(fixed));
  return entry && !/[іІ]/u.test(entry.label) ? fixed : value;
}

export function subjectName(name) {
  const clean = name.replace(/\s+/gu, " ").trim();
  return clean.length <= 150 ? clean : Array.from(clean).slice(0, 150).join("");
}
const folded = name => subjectName(name).normalize("NFKC").toLowerCase().replaceAll("ё", "е");
const token = name => folded(name).replaceAll("і", "и").replace(/[^\p{L}\p{N}]/gu, "");
const hash = value => createHash("sha256").update(value).digest("hex").slice(0, 16);
const byToken = new Map(aliases.flatMap(entry =>
  [entry.label, ...entry.variants].map(name => [token(name), entry])));
const previousLabels = {
  "История Беларуси": "История Беларуси в контексте всемирной истории",
  "Физкультура": "Физическая культура и здоровье",
  "Технология машиностроения": "Основы технологии машиностроения",
};

function subjectClass(name) {
  const cleaned = subjectName(splitSubjectTeacher(name).subject);
  const rawToken = token(cleaned);
  const entry = byToken.get(rawToken);
  const course = /^(.*?)\s+(?:кп|к)\.?$/iu.exec(cleaned);
  const base = course && byToken.get(token(course[1]));
  const label = entry?.label ?? (course ? (base?.label ?? course[1]) + " (курсовой)" : cleaned);
  return { label, entry, key: hash(entry || course ? token(label) : rawToken) };
}

export const subjectKey = name => subjectClass(name).key;

const small = new Set(["и", "в", "во", "на", "с", "со", "по", "для", "к", "о", "об", "у", "за", "из", "от", "до"]);
const displayCaps = name => /\p{Lu}/u.test(name) && name === name.toUpperCase()
  ? name.toLowerCase().replace(/\p{L}+/gu, word => (word.length <= 3 || word === "сапр") && !small.has(word) ? word.toUpperCase() : word).replace(/^\p{L}/u, letter => letter.toUpperCase())
  : name;
const fit = (label, length) => label.length <= length ? label : label.slice(0, length - 1).trimEnd() + "…";

export function subjectDisplay(name) {
  const { label, entry } = subjectClass(name);
  const display = entry ? label : displayCaps(label);
  return { label: display, short: entry?.short ?? fit(display, 18) };
}

export function subjectChoice(name) {
  const { label, entry, key } = subjectClass(name);
  const variants = entry ? [entry.label, ...entry.variants] : [];
  const legacy = new Set([name, ...variants].flatMap(value => [hash(folded(value)), hash(token(value))]));
  if (Object.hasOwn(previousLabels, label)) legacy.add(hash(token(previousLabels[label])));
  return { ...subjectDisplay(name), key, legacy };
}

export const serviceSubject = name => /^(?:дифзачет|консультация|экзамен)$/u.test(token(splitSubjectTeacher(name).subject));
