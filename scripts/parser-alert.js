import { appendFile } from "node:fs/promises";
import { parserAlertMessage } from "../src/personal/parser-alert.js";

export async function publishParserAlerts(request, reports, { summary = process.env.GITHUB_STEP_SUMMARY } = {}) {
  const valid = reports.filter(report => report.date && report.generation > 0);
  if (!valid.length) return;
  const issues = valid.filter(report => report.events.length);
  let recoveries = [];
  try {
    const result = await request("/internal/personal/alert", { method: "POST", body: JSON.stringify({ reports: valid }) });
    recoveries = (result.messages ?? []).filter(report => report.recovered);
  } catch {
    console.warn("::warning::Алерты разбора не приняты очередью Personal");
  }
  const message = parserAlertMessage([...issues, ...recoveries]);
  if (!message) return;
  console.warn("::warning::" + message.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A"));
  if (summary) await appendFile(summary, "\n### Разбор PDF\n\n" + message + "\n").catch(() => {
    console.warn("::warning::Не удалось записать сводку разбора");
  });
}
