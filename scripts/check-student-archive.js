// Offline only. Point this at a private folder of student PDFs. stdout contains
// hashes, counts and diagnostic locations, never the contents of table cells.
// node scripts/check-student-archive.js <folder> [digit source-digit border source-border]
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { extractPdf } from "../src/pdf/extract.js";
import { parseScheduleDate } from "../src/dates.js";
import { parseGroupSchedule } from "../src/schedule/parse.js";
import { parseAllGroupSchedules } from "../src/personal/parse.js";
import { compactSchedule, validSchedule } from "../src/personal/ingest.js";
import bells from "../config/bells.json" with { type: "json" };

const [folder, ...modes] = process.argv.slice(2);
if (!folder) throw Error("Provide a folder of student PDFs");
if (modes.some(m => !["digit", "source-digit", "border", "source-border"].includes(m)))
  throw Error("Unknown probe mode");
const digest = value => createHash("sha256").update(value).digest("hex");
const valid = s => validSchedule(compactSchedule(s), s, { [s.canonicalGroup]: s.hash });
const main = pdf => {
  try { return parseGroupSchedule(pdf, { bells, targetGroup: "8Са" }); }
  catch { return null; }
};
function probe(pdf, base, mode, target) {
  const counts = { trials: 0, exact: 0, flagged: 0, rejected: 0, silent: 0, merged: 0,
    changedNeighbors: 0, invalid: 0, mainTrials: 0, mainExact: 0, mainBlocked: 0 };
  for (const [j, s] of base.schedules.entries()) {
    if (s.degraded) continue;
    for (const [i, l] of s.lessons.entries()) {
      if (s.lessons[i-1]?.number !== l.number-1 || s.lessons[i+1]?.number !== l.number+1) continue;
      const v = l.variants[0], row = pdf.pages[v.page-1].rows[v.row-1];
      const match = row.line.match(/^[¦|]\s*[¦|]\s*(\d)\s*[¦|]/u);
      if (!match) continue;
      const { line, items } = row;
      const at = mode.includes("border") ? match[0].length-1 : match[0].indexOf(match[1]);
      const erase = (text, index) => text.slice(0, index) + " " + text.slice(index+1);
      try {
        row.line = erase(line, at);
        if (mode.startsWith("source")) {
          // Remove the glyph in the PDF elements as well as the projection.
          const glyph = line.slice(0, at).replace(/\s/gu, "").length;
          let n = 0, removed = false;
          row.items = items.map(item => ({ ...item, text: item.text.replace(/\S/gu, ch => {
            if (n++ !== glyph) return ch;
            if (ch !== line[at]) throw Error("Ambiguous probe alignment");
            removed = true;
            return " ";
          }) }));
          if (!removed) throw Error("No matching glyph");
        }
        const result = parseAllGroupSchedules(pdf, { bells });
        counts.trials++;
        const out = result.schedules[j];
        if (result.schedules.length !== base.schedules.length || base.schedules.some((a,k) =>
          j !== k && result.schedules[k]?.hash !== a.hash)) counts.changedNeighbors++;
        if (!out || !valid(out)) counts.invalid++;
        if (!result.publishable) counts.rejected++;
        else if (result.errors.length || result.warnings.length !== base.warnings.length) counts.flagged++;
        else if (s.hash === out?.hash && JSON.stringify(compactSchedule(s)) === JSON.stringify(compactSchedule(out))) counts.exact++;
        else {
          counts.silent++;
          if (!out.lessons.some(a => a.number === l.number) && out.lessons[i-1]?.variants.length > 1) counts.merged++;
        }
        if (s.canonicalGroup === "8СА") {
          counts.mainTrials++;
          const parsed = main(pdf);
          if (!parsed) counts.mainBlocked++;
          else if (target && parsed.hash === target.hash) counts.mainExact++;
        }
      } finally { Object.assign(row, { line, items }); }
    }
  }
  return counts;
}

const seen = new Set();
for (const name of (await readdir(folder)).sort()) {
  if (!/\.pdf$/iu.test(name)) continue;
  const bytes = new Uint8Array(await readFile(join(folder, name)));
  const sha = digest(bytes);
  if (seen.has(sha)) continue;
  seen.add(sha);
  const started = performance.now();
  let phase = "extract";
  try {
    const pdf = await extractPdf({ bytes, source: { id: sha, name } });
    const extracted = performance.now();
    const date = parseScheduleDate(pdf.text);
    // Hash-only archive names have no date. Preserve genuine filename checks.
    if (!parseScheduleDate(name) && date) pdf.source.name = date.split("-").reverse().join(".") + ".pdf";
    phase = "parse";
    const result = parseAllGroupSchedules(pdf, { bells });
    const target = main(pdf);
    const parsed = performance.now();
    phase = "probe";
    const groups = result.schedules.map(s => ({ id: s.canonicalGroup, hash: s.hash,
      fields: digest(JSON.stringify(compactSchedule(s))), valid: valid(s), degraded: s.degraded?.reason,
      numbers: s.lessons.map(l => l.number), variants: s.lessons.reduce((n,l) => n+l.variants.length,0) }));
    const probes = Object.fromEntries(modes.map(mode => [mode, probe(pdf, result, mode, target)]));
    console.log(JSON.stringify({ date, sha, extractMs: extracted-started, parseMs: parsed-extracted,
      publishable: result.publishable, coverage: result.coverage, groups, warnings: result.warnings,
      issues: result.errors.map(({ id, errors: [e] }) => [id, e.code, e.page, e.row]),
      structural: result.structuralErrors.map(e => [e.page,e.row]), main: target?.hash,
      mainNumbers: target?.lessons.map(l => l.number), probes }));
  } catch {
    console.log(JSON.stringify({ sha, failed: phase }));
    process.exitCode = 1;
  }
}
