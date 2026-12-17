import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

export function renderMonospaceRow(items) {
  // The college changes font size when fitting more groups onto a page.
  // Measure this row instead of projecting every PDF onto the old 6pt grid.
  const widths = items.map((item) => item.width / item.text.length)
    .filter((width) => Number.isFinite(width) && width > 0).sort((a, b) => a - b);
  if (!widths.length) throw new Error("PDF row has no measurable character width");
  const pitch = widths[Math.floor(widths.length / 2)];
  const leftEdge = items[0].x;
  const characters = [];
  // A cell typed in a smaller font has more characters than grid slots. Never
  // drop them: on a collision, move the rest of this row right. Cells are read
  // by their borders, so the row stays parseable; rows without collisions keep
  // exactly the old projection.
  let shift = 0;
  for (const item of items) {
    let start = Math.max(0, Math.round((item.x - leftEdge) / pitch)) + shift;
    for (let index = 0; index < item.text.length; index += 1) {
      let position = start + index;
      const previous = characters[position];
      const next = item.text[index];
      if (previous !== undefined && previous !== " " && next !== " " && previous !== next) {
        const moved = characters.length - position;
        shift += moved;
        start += moved;
        position += moved;
      }
      if (!Number.isSafeInteger(position) || position >= 20000) throw new Error("PDF row limit exceeded");
      if (characters[position] === undefined || characters[position] === " ") characters[position] = next;
    }
  }
  return Array.from({ length: characters.length }, (_, index) => characters[index] ?? " ").join("").trimEnd();
}
function groupRows(items) {
  const rows = [];
  for (const item of items.sort((a, b) => b.y - a.y || a.x - b.x)) {
    // PDF items descend by Y. If the latest row's anchor is already out of
    // range, all older anchors are farther away.
    let row = rows.at(-1);
    if (!row || row.y - item.y > 0.8) {
      row = { y: item.y, items: [] };
      rows.push(row);
    }
    row.items.push(item);
  }
  return rows.map(({ y, items }) => {
    items.sort((a, b) => a.x - b.x);
    return { y, line: renderMonospaceRow(items), items };
  });
}
// A scan/export can shift the gutter away from the paper midpoint. Require
// empty space across the entire page and complete tables on BOTH sides.
function shiftedColumns(items, width) {
  const sorted = items.slice().sort((a, b) => a.x - b.x);
  let end = -Infinity, cut, gap = 0;
  for (const item of sorted) {
    const center = (end + item.x) / 2;
    if (item.x - end > gap && center > width * 0.3 && center < width * 0.7) {
      cut = center;
      gap = item.x - end;
    }
    end = Math.max(end, item.x + item.width);
  }
  if (!cut) return;
  const parts = [sorted.filter(t => t.x < cut), sorted.filter(t => t.x > cut)].map(groupRows);
  const complete = row => /^[¦|][^¦|]*[¦|]\s*\d{1,2}\s*[¦|](?:[^¦|]*[¦|]){3}\s*$/u.test(row.line);
  if (parts.every(rows => rows.filter(complete).length >= 5)) return parts;
}

// The college sometimes prints two table columns side by side on one sheet,
// vertically offset from each other. Read such a page left column first,
// then right, so each column keeps its own row order.
export function pageRows(items, pageWidth) {
  const middle = pageWidth / 2;
  const left = items.filter(item => item.x + item.width <= middle);
  const right = items.filter(item => item.x >= middle);
  const tableRows = side => new Set(side.filter(item => /[¦|]/u.test(item.text)).map(item => Math.round(item.y))).size;
  if (!Number.isFinite(middle)) return groupRows(items);
  const columns = left.length + right.length === items.length && tableRows(left) >= 5 && tableRows(right) >= 5
    ? [groupRows(left), groupRows(right)] : shiftedColumns(items, pageWidth);
  if (!columns) return groupRows(items);
  const [a, b] = columns;
  // A continuation sheet can end in the left column (18 Dec 2026).
  // Only reverse complete columns with an unambiguous end marker.
  const signature = row => /^Зам\.\s*директора/iu.test(row.line.trim());
  if (signature(a.at(-1)) && /^[L└][-─]/u.test(a.at(-2).line.trim())
    && !a.some(row => /РАСПИСАНИЕ/iu.test(row.line)) && !b.some(signature) && /^[¦|]/u.test(b[0].line.trim())) return [...b, ...a];
  return [...a, ...b];
}

export async function extractPdf(rawSource) {
  if (rawSource.bytes.byteLength > 20 * 1024 * 1024) throw new Error("PDF byte limit exceeded");
  const stableBytes = rawSource.bytes.slice();
  const document = await getDocument({ data: stableBytes }).promise;
  if (document.numPages > 100) { await document.destroy(); throw new Error("PDF page limit exceeded"); }
  let symbols = 0;
  const pages = [];
  const allText = [];
  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
    const page = await document.getPage(pageNumber);
    const textContent = await page.getTextContent();
    if (textContent.items.length > 20000) { await document.destroy(); throw new Error("PDF item limit exceeded"); }
    const items = textContent.items
      .filter((item) => "str" in item && item.str.trim())
      .map((item) => ({
        text: item.str,
        x: item.transform[4],
        y: item.transform[5],
        width: item.width,
      }));
    if (items.some(i => ![i.x,i.y,i.width].every(Number.isFinite))) throw new Error("Invalid PDF coordinates");
    symbols += items.reduce((n,i)=>n+i.text.length,0);
    if (symbols > 2000000) { await document.destroy(); throw new Error("PDF text limit exceeded"); }
    allText.push(...items.map((item) => item.text));
    pages.push({ pageNumber, rows: pageRows(items, page.getViewport({ scale: 1 }).width) });
  }
  await document.destroy();
  return {
    source: rawSource.source,
    pageCount: document.numPages,
    text: allText.join(" "),
    pages,
  };
}
