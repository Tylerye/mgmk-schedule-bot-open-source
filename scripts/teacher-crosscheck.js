import { boundedText } from "../src/source/bounded.js";
import { downloadDriveFile, inspectDriveFile, listDriveFiles } from "../src/source/drive.js";
import { fetchWithRetry } from "../src/http.js";
import { extractPdf } from "../src/pdf/extract.js";
import { checkedStudentPages, verifyStudentPdf } from "../src/schedule/student-layout.js";
import { groupKey, isGroupLabel } from "../src/personal/catalog.js";
import { parseScheduleDate } from "../src/dates.js";
import catalog from "../config/personal-catalog.json" with { type: "json" };

const name = text => text.replace(/[\s.]/gu, "").toUpperCase();
const options = { httpRetries: 1, httpTimeoutMs: 4500 };

async function companion(source, root) {
  const [year, month] = source.scheduleDate.split("-").map(Number);
  const start = month >= 9 ? year : year - 1;
  const title = new Intl.DateTimeFormat("ru", { month: "long" }).format(new Date(Date.UTC(year, month - 1, 15)));
  let folder = root;
  for (const label of ["архив", start + "-" + (start + 1), title + " " + String(year).slice(-2)]) {
    const url = "https://drive.google.com/drive/folders/" + encodeURIComponent(folder) + "?hl=en";
    const response = await fetchWithRetry(url, {}, options);
    if (!response.ok) return;
    const html = await boundedText(response);
    const matches = [...html.matchAll(/data-id="([\w-]{20,})"[\s\S]{0,1800}?data-tooltip="([^"]+)"/gu)]
      .filter(m => m[2].toLowerCase() === label + " shared folder");
    if (matches.length !== 1) return;
    folder = matches[0][1];
  }
  const files = (await listDriveFiles({ ...options, driveFolderId: folder }))
    .filter(f => f.audience === "teachers" && f.scheduleDate === source.scheduleDate);
  if (files.length !== 1) return;
  const teacher = await inspectDriveFile(files[0], options);
  if (!(Math.abs(Date.parse(teacher.lastModified) - Date.parse(source.lastModified)) <= 90000)) return;
  return extractPdf(await downloadDriveFile(teacher, options));
}

// Only a full, unmarked row ending an otherwise intact block can be expanded.
function candidate(pages) {
  const rows = pages.flatMap(p => p.rows);
  const faults = rows.filter(r => r.fault || r.uncertainBoundary);
  const [row] = faults;
  if (faults.length !== 1 || !row.ambiguous || row.uncertainBoundary) return;
  const at = rows.indexOf(row), c = row.fields;
  if (c.length !== 7 || c[1] || c[2] || !c[3] || !c[4] || !c[5] || !/^\+(?:-+\+){5}$/u.test(rows[at+1]?.line)) return;
  const labels = rows.map(r => r.groupStart ?? r.fields[1]).filter(isGroupLabel).map(groupKey);
  let first = at - 1;
  while (first >= 0 && !rows[first].fields[1]) first--;
  const group = first >= 0 && groupKey(rows[first].fields[1]);
  if (!group || !isGroupLabel(group) || labels.filter(g => g.startsWith(group.slice(0,3))).length !== 1
      || catalog.some(g => g.id !== group && g.id.startsWith(group.slice(0,3)))) return;
  const prior = rows.slice(first, at);
  if (prior.length < 2 || !prior.every((r,i) => +r.fields[2] === i+1 && r.fields[5] && !r.groupStart)) return;
  if (!/^\p{L}[\p{L}’-]+\s+\p{L}\.?\s*\p{L}\.?$/u.test(c[5]) ||
      prior.some(r => name(r.fields[5]) === name(c[5]))) return;
  return { row, prior, group, rows };
}

function confirmed({ group, row, prior, rows }, pdf, date) {
  const [,mm,dd] = date.split("-");
  const lines = pdf.pages.flatMap(p => p.rows.map(r => r.line));
  const bodyDate = parseScheduleDate(pdf.text);
  if ((bodyDate && bodyDate !== date) || !lines.slice(0,5).some(s => s.includes(dd + "." + mm))) return;
  const split = line => line.split(/[¦|]/u).map(x => x.trim());
  const header = lines.slice(0,8).map(split).find(a => a[2] === "1");
  if (!header || header[1] || header.at(-1) || !header.slice(2,-1).every((v,i) => +v === i+1)) return;
  const table = lines.map(split);
  const short = group.slice(0,3);
  const positions = teacher => {
    const matches = table.filter(r => r[1] && name(r[1]) === name(teacher));
    if (matches.length !== 1 || matches[0].length !== header.length) return [];
    return matches[0].slice(2,-1).flatMap((v,i) => groupKey(v) === short ? [i+1] : []);
  };
  if (!prior.every((r,i) => positions(r.fields[5]).includes(i+1))) return;
  // The shortened group must have no other teacher in these columns.
  if (table.some(r => r.slice(2,-1).some((v,i) => groupKey(v) === short &&
    name(r[1]) !== name(i < prior.length ? prior[i].fields[5] : row.fields[5])))) return;
  const slots = positions(row.fields[5]);
  if (slots.length !== 2 || !slots.every((n,i) => n === prior.length+1+i)) return;
  if (rows.some(r => slots.includes(+r.fields[2]) && (name(r.fields[5] ?? "") === name(row.fields[5]) || r.fields[4] === row.fields[4]))) return;
  return slots;
}

export async function verifyDailyPdf(pdf, root, lookup = companion) {
  const verified = verifyStudentPdf(pdf);
  const pages = checkedStudentPages(verified);
  const target = candidate(pages);
  if (!target || !root || !pdf.source.lastModified || !pdf.source.scheduleDate) return verified;
  try {
    const other = await lookup(pdf.source, root);
    if (!other) return verified;
    const slots = confirmed(target, other, pdf.source.scheduleDate);
    if (!slots) return verified;
    const { row } = target;
    const page = pages.find(p => p.rows.includes(row));
    // Keep the original raw text and coordinates for both confirmed slots.
    page.rows.splice(page.rows.indexOf(row), 1, ...slots.map(n => {
      const fields = [...row.fields];
      fields[2] = String(n);
      return { ...row, fields, line: fields.join("¦"), fault: undefined, ambiguous: false };
    }));
  } catch { console.warn("Teacher cross-check unavailable; retaining student warning"); }
  return verified;
}
