import { isGroupLabel } from "../personal/catalog.js";
import { lessonMark, studentTableLine } from "./student-table.js";

const borders = line => Array.from(line.matchAll(/[¦|]/gu), m => m.index);
const cells = line => line.split(/[¦|]/u).map(s => s.trim());
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const numbered = c => /^[1-9]\d?$/u.test(c[2]) && !!c[3];

// A second reading, independent of renderMonospaceRow's pitch and collision
// shifts. Measure spaces between adjacent runs, keeping each run's own pitch.
// Mixed fonts can still confirm a number, but cannot vote for a fixed grid.
function coordinates(row) {
  if (!row.items?.length) return null;
  let text = "", end, uniform = true;
  const first = row.items[0];
  const pitch = first.width / first.text.length;
  for (const item of row.items) {
    if (![item.x, item.y, item.width, row.y].every(Number.isFinite) || Math.abs(item.y - row.y) > 0.81)
      throw Error("Invalid student row coordinates");
    const step = item.width / item.text.length;
    const gap = end === undefined ? 0 : (item.x - end) / step;
    if (!(step > 0) || gap > 20000 || text.length + gap + item.text.length > 20000)
      throw Error("Invalid student cell geometry");
    // Overprinted characters can be intentional (simulated bold). Don't
    // treat the repeated run as independent proof of a number.
    if (gap < -0.5) return null;
    if (Math.abs(step / pitch - 1) > 0.015 || Math.abs(gap - Math.round(gap)) > 0.15) uniform = false;
    text += " ".repeat(Math.max(0, Math.round(gap))) + item.text;
    end = item.x + item.width;
  }
  return { text: text.trimEnd(), x: first.x, pitch, uniform, edges: borders(text) };
}

function aligned(a, b) {
  return a?.uniform && b?.uniform && Math.abs(a.x - b.x) < a.pitch * 0.15 && Math.abs(a.pitch / b.pitch - 1) < 0.015;
}

// Require two independent full rows in the same column. A page break or a
// different grid is not a license to guess a cell from its text.
function nearbyGrid(rows, index) {
  const here = rows[index].geo;
  if (!here?.uniform) return;
  let grid, votes = 0;
  for (let j = Math.max(0, index - 5); j <= Math.min(rows.length - 1, index + 5); j++) {
    const other = rows[j].geo;
    if (j === index || !aligned(here, other) || other.edges.length !== 6 || other.edges[0] !== 0) continue;
    if (grid && !same(grid, other.edges)) {
      // The teacher column sometimes runs longer. This doesn't invalidate
      // agreement on the internal rules, but can't prove the right edge.
      if (!same(grid.slice(0, 5), other.edges.slice(0, 5)) || here.edges.at(-1) <= grid[4]) return;
      grid = [...grid.slice(0, 5), here.edges.at(-1)];
      votes++;
      continue;
    }
    grid = other.edges;
    votes++;
  }
  if (votes >= 2) return grid;
}

function readRow(rows, index) {
  const { raw, geo } = rows[index];
  if (!geo || !/[¦|]/u.test(geo.text)) return raw;
  const { text, edges } = geo;
  if (raw !== text) {
    // The projected line alone lost a number or a rule. No replacements
    // of arbitrary subject/teacher text or conflicting explicit numbers.
    const a = cells(raw), b = cells(text);
    if (numbered(b) && edges[0] === 0 && (edges.length === 5 || edges.length === 6)) {
      const erased = (i, length) => ["", " ".repeat(length)].some(blank =>
        text.slice(0, i) + blank + text.slice(i+length) === raw);
      if ((!a[2] && erased(text.indexOf(b[2], edges[1]+1), b[2].length))
          || edges.some(i => erased(i, 1))) return text;
    }
    if (a[1] !== b[1] && (isGroupLabel(a[1]) || isGroupLabel(b[1])))
      throw Error("Conflicting student group coordinates");
    if (a[2] !== b[2] && (numbered(b) || numbered(a))) rows[index].fault = "lesson_number";
    else if (a[3] && b[3] && !same(a, b)) rows[index].fault = "columns";
    return raw;
  }
  if (edges.length < 3 || edges[0] !== 0 || !geo.uniform) return raw;
  const c = cells(text);
  // A note may span two or three cells, with an empty group/number area.
  if (edges.length <= 5 && !text.slice(edges.at(-1) + 1)) {
    const note = c.filter(Boolean);
    if (note.length === 1 && /^(?:вся группа|подгруппа)(?:\s|$)/iu.test(note[0])) {
      const grid = nearbyGrid(rows, index);
      if (grid && edges.includes(grid[2]) && edges.at(-1) === grid[5] &&
          !text.slice(0, grid[2]).replace(/[¦|\s]/gu, "")) return "¦¦¦" + note[0] + "¦";
    }
  }
  if (edges.length < 4) return raw;
  const grid = nearbyGrid(rows, index);
  if (!grid) return raw;
  // The number/subject boundary can be recovered independently even if
  // room and teacher still need the existing merged-cell parser.
  if (same(edges, [grid[0], grid[1], grid[3], grid[5]]) && text[grid[2]] === " "
      && /^\s*[1-9]\d?\s*$/u.test(text.slice(grid[1]+1, grid[2]))
      && /^\s*\p{L}/u.test(text.slice(grid[2]+1, grid[3]))) {
    return text.slice(0, grid[2]) + "¦" + text.slice(grid[2]+1);
  }
  // A missing or offset rule must occupy white space. Do not cut words
  // or infer a new number from a digit in the subject.
  const lost = grid.filter(at => !edges.includes(at));
  const extra = edges.filter(at => !grid.includes(at));
  if (lost.length !== 1 || extra.length > 1) return raw;
  const at = lost[0], column = grid.indexOf(at);
  if (column === 0 || (extra.length && Math.abs(extra[0] - at) !== 1)) return raw;
  if (column === 5 && (extra.length || text.length > at || !numbered(c) || !c[5] ||
      !/\p{L}\s+[А-ЯЁA-Z]\.?\s*[А-ЯЁA-Z]\.?$/u.test(c[5]))) return raw;
  if (column !== 5 && text[at] !== " ") return raw;
  let fixed = text;
  if (extra.length) fixed = text.slice(0, extra[0]) + " " + text.slice(extra[0] + 1);
  fixed = fixed.slice(0, at) + "¦" + fixed.slice(at + 1);
  const fields = cells(fixed);
  if (!numbered(fields) || fields[6] || (fields[1] && !isGroupLabel(fields[1]) && !lessonMark(fields[1]))) return raw;
  if (column === 2 && /^\d/u.test(fields[3])) return raw;
  if (column === 3 && !/^\d{2,4}$/u.test(fields[4])) return raw;
  if (column === 4 && (!/^\d{2,4}$/u.test(fields[4]) || !/^\p{L}/u.test(fields[5]))) return raw;
  return fixed;
}

// Some parallel classes print the number twice. Losing the first copy
// doesn't create a gap, but breaks the repeated pair of complete tuples.
function brokenPair(rows, i) {
  const second = rows[i+1]?.fields;
  if (!second || second[1] || !numbered(second)) return false;
  return [-2, 2].some(offset => {
    const a = rows[i+offset]?.fields, b = rows[i+offset+1]?.fields;
    return a && b && !b[1] && !rows[i].fields[1] && (offset < 0 || !a[1])
      && +a[2] === +second[2] + Math.sign(offset) && a[2] === b[2]
      && same(a.slice(3), rows[i].fields.slice(3)) && same(b.slice(3), second.slice(3));
  });
}

// A blank at the end has no following number to reveal a gap. A parallel
// class needs a different teacher and a compatible subject. The college also
// schedules pre-conscription and medical training in parallel.
const key = s => (s ?? "").toUpperCase().replaceAll("Ё", "Е").replace(/[.\s]/gu, "");
function parallelSubjects(a, b) {
  return a === b || (a === "ДПЮ" && b === "МЕДПОДГОТОВКА")
    || (b === "ДПЮ" && a === "МЕДПОДГОТОВКА");
}

function checkBlocks(rows) {
  let previous, pending, label, leading, tail, subject;
  const teachers = new Set();
  for (const [i, row] of rows.entries()) {
    const c = row.fields;
    const next = rows[i+1];
    const unnumbered = c.length === 7 && !c[0] && !c[6] && !c[2] && c[3] && (c[4] || c[5]);
    // The group name is sometimes printed on line two. Only move the
    // boundary with a full-width horizontal rule and consecutive numbers.
    if (!c[1] && (numbered(c) || unnumbered) && /^\+(?:-+\+){5}$/u.test(rows[i-1]?.line)) {
      if (numbered(c) && next && isGroupLabel(next.fields[1]) && numbered(next.fields)
          && +next.fields[2] === +c[2] + 1 && aligned(row.geo, next.geo)
          && !row.fault && !next.fault && aligned(row.geo, rows[i-1].geo)
          && row.geo.edges.length === 6 && same(row.geo.edges, next.geo.edges)
          && same(row.geo.edges, Array.from(rows[i-1].line.matchAll(/\+/gu), m => m.index))) {
        row.groupStart = next.fields[1];
      } else row.uncertainBoundary = true;
    }
    const group = row.groupStart ?? c[1];
    if (isGroupLabel(group) && group !== label) {
      if (tail) tail.ambiguous = true;
      label = group;
      previous = pending = leading = tail = undefined;
    }
    if (numbered(c)) {
      // Entirely unnumbered blocks (including exams with a room and
      // teacher) remain statuses. A lesson-shaped prefix of a numbered
      // block cannot safely be treated as a status or assigned number 1.
      if (leading) leading.ambiguous = true;
      leading = tail = undefined;
      if (+c[2] !== previous) teachers.clear();
      subject = key(c[3]);
      teachers.add(key(c[5]));
      // A parallel lesson followed by a gap and a lost number are
      // indistinguishable without a glyph. Quarantine from the first
      // uncertain continuation. A plain gap has no such row.
      if (pending && +c[2] > previous + 1) pending.ambiguous = true;
      const above = rows[i-1]?.fields;
      const duplicate = +c[2] === previous && above && same(c.slice(2), above.slice(2));
      previous = +c[2];
      pending = duplicate ? row : undefined;
    } else if (unnumbered && !row.uncertainBoundary) {
      if (!previous) {
        leading ??= row;
        continue;
      }
      const teacher = key(c[5]);
      if (!teacher || teachers.has(teacher) || !parallelSubjects(subject, key(c[3]))) tail ??= row;
      teachers.add(teacher);
      if (!lessonMark(c[1])) {
        if (brokenPair(rows, i)) row.ambiguous = true;
        pending ??= row;
      }
    }
  }
  if (tail) tail.ambiguous = true;
  for (const row of rows) if (row.ambiguous) row.fault = "lesson_number";
}

const verified = Symbol("verified student layout");

// Actions verify one immutable extraction before either destination starts.
// Direct parser calls (including offline mutation tests) compute a fresh view.
export function verifyStudentPdf(pdf) {
  if (pdf.pages.some(p => p.rows.some(row => !row.items?.length))) throw Error("Missing student coordinates");
  return { ...pdf, [verified]: checkedStudentPages(pdf) };
}

export function checkedStudentPages(pdf) {
  if (pdf[verified]) return pdf[verified];
  const pages = pdf.pages.map(page => {
    const rows = page.rows.map((row, i) => ({ raw: row.line, geo: coordinates(row), row: i+1 }));
    for (const [i, row] of rows.entries()) {
      const line = readRow(rows, i);
      row.line = line === row.raw ? studentTableLine(page.rows, i) : line;
      row.fields = cells(row.line);
    }
    // Two transposed physical rows with all four explicit consecutive
    // numbers. Never sort a block with unknown boundaries or continuations.
    for (let i = 1; i + 2 < rows.length; i++) {
      const a = rows[i], b = rows[i+1];
      if (+a.fields[2] !== +b.fields[2] + 1 || !a.fields[2] || !b.fields[2]) continue;
      const window = rows.slice(i-1, i+3);
      if (+rows[i-1].fields[2] !== +b.fields[2] - 1 || +rows[i+2].fields[2] !== +a.fields[2] + 1) continue;
      if (window.every((r, j) => !r.fault && numbered(r.fields) && (j === 0 || !r.fields[1])
        && r.geo?.edges.length === 6 && aligned(a.geo, r.geo) && same(a.geo.edges, r.geo.edges)
        && r.line === r.raw && r.geo.text === r.raw)) [rows[i], rows[i+1]] = [b, a];
    }
    return { pageNumber: page.pageNumber, rows };
  });
  checkBlocks(pages.flatMap(p => p.rows));
  return pages;
}
