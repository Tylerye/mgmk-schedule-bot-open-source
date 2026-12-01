import { createHash } from "node:crypto";
import aliases from "../../config/subject-aliases.json" with { type: "json" };

export function splitSubjectTeacher(entry) {
  const tail = /^(.*?)\s+(\p{Lu}[\p{Ll}’'\-]+\s+\p{Lu}\.?(?:\s*\p{Lu}\.?)?)$/u.exec(entry.trim());
  return tail ? { subject: tail[1], teacher: tail[2] } : { subject: entry.trim(), teacher: "" };
}

export const subjectName = name => Array.from(name.replace(/\s+/gu, " ").trim()).slice(0, 150).join("");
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

const displayCaps = name => /\p{Lu}/u.test(name) && name === name.toUpperCase()
  ? name.toLowerCase().replace(/\p{L}+/gu, word => word.length <= 4 ? word.toUpperCase() : word)
    .replace(/^\p{L}/u, letter => letter.toUpperCase())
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
