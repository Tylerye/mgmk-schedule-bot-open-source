import { appendFile } from "node:fs/promises";
import { parserAlertMessage } from "../src/personal/parser-alert.js";

export async function publishParserAlerts(request, reports, { summary = process.env.GITHUB_STEP_SUMMARY } = {}) {
  const valid = reports.filter(report => report.date && report.generation > 0);
  if (!valid.length) return;
  const issues = valid.filter(report => report.events.length);
  const locations = new Set();
  for (const report of issues) for (const { id, page, row, code } of report.locations ?? []) {
    if (!Number.isInteger(page) || !Number.isInteger(row)) continue;
    const group = /^\d{1,3}\p{L}{1,6}$/u.test(id) ? id : "PDF";
    locations.add(`${report.date} · ${group} · стр. ${page}, строка ${row} · ${code}`);
  }
  let recoveries = [];
  try {
    const reports = valid.map(({ locations, ...report }) => report);
    const result = await request("/internal/personal/alert", { method: "POST", body: JSON.stringify({ reports }) });
    recoveries = (result.messages ?? []).filter(report => report.recovered);
  } catch {
    console.warn("::warning::Алерты разбора не приняты очередью Personal");
  }
  const message = [parserAlertMessage([...issues, ...recoveries]), ...locations].filter(Boolean).join("\n");
  if (!message) return;
  console.warn("::warning::" + message.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A"));
  if (summary) await appendFile(summary, "\n### Разбор PDF\n\n" + message + "\n").catch(() => {
    console.warn("::warning::Не удалось записать сводку разбора");
  });
}
