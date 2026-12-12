import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { compactSchedule, MAX_STAGE_BYTES, MAX_STAGE_SCHEDULES } from "../src/personal/ingest.js";
import { parseAllGroupSchedules } from "../src/personal/parse.js";

// Keep these inputs in sync with the workflow path filter. Ignore checkout line endings.
const parserVersion = createHash("sha256");
for (const path of ["src/personal/parse.js", "src/pdf/extract-inprocess.js", "src/schedule/student-table.js", "src/schedule/timeline.js", "config/bells.json"]) {
  parserVersion.update(path).update((await readFile(new URL("../" + path, import.meta.url), "utf8")).replaceAll("\r\n", "\n"));
}
const revision = parserVersion.digest("hex");
export const personalFingerprint = source => JSON.stringify([revision, source.id, source.lastModified ?? null, source.contentLength ?? null, source.etag ?? null]);

export async function publishPersonalSource({ pdf, bells, source, contentHash, generation, request, reports }) {
  const report = { date: source.scheduleDate, scope: "personal", generation, published: false, groups: 0, events: [] };
  let result;
  try {
    result = parseAllGroupSchedules(pdf, { expectedDate: source.scheduleDate, bells });
    report.groups = result.coverage.discovered;
    report.events = result.errors.map(({ id, errors }) => ({ id, code: errors[0].code }));
    if (result.structuralErrors.length) report.events.unshift({ code: "document" });
    const uploaded = await uploadPersonalResult({ result, source, contentHash, generation, request });
    if (uploaded.active) reports.push({ ...report, published: true,
      events: [...report.events, ...result.warnings.map(warning => ({ code: "bell", ...warning }))] });
    return uploaded;
  } catch (error) {
    if (!result || result.publishable || !report.events.length)
      report.events.unshift({ code: result ? "upload" : "personal_parse" });
    reports.push(report);
    if (!result || result.publishable) await request("/internal/personal/source-error", {
      method: "POST", body: JSON.stringify({ date: source.scheduleDate, generation }),
    }, { retryBusy: true }).catch(() => {});
    throw error;
  }
}

export async function uploadPersonalResult({ result, source, contentHash, generation, request }) {
  const post = (path, payload) => request("/internal/personal/" + path, { method: "POST", body: JSON.stringify(payload) }, { retryBusy: true });
  const uploadObservations = async (observations, seedVersion) => {
    for (let i = 0; i < observations.length; i += 10)
      await post("catalog", { observations: observations.slice(i, i + 10), seedVersion: i + 10 >= observations.length ? seedVersion : undefined });
  };
  const seed = await readFile(new URL("../config/personal-catalog.json", import.meta.url));
  const seedVersion = createHash("sha256").update(seed).digest("hex");
  const historical = () => JSON.parse(seed).flatMap(g => g.dates.map(date => ({ group: g.label, date })));
  if (!result.publishable) {
    const grouped = result.errors.find(entry => entry.errors?.length);
    const issue = grouped?.errors[0] ?? result.structuralErrors[0];
    if (issue) console.warn(JSON.stringify({ event: "personal_table_error", group: grouped?.id ?? issue.group,
      page: issue.page, row: issue.row, reason: issue.message }));
    try { await uploadObservations([...historical(), ...result.observations], seedVersion); }
    finally {
      await post("source-error", { date: result.date, generation, coverage: result.coverage,
        groups: result.errors.map(e => e.id), structuralErrors: result.structuralErrors.length });
    }
    throw new Error(`Personal parser coverage failed: ${result.coverage.parsed}/${result.coverage.discovered}`);
  }
  const manifest = Object.fromEntries(result.schedules.map(s => [s.canonicalGroup, s.hash]));
  const id = createHash("sha256").update(JSON.stringify([1, contentHash, generation, result.date])).digest("hex");
  let begin, active;
  try {
    begin = await post("begin", { id, date: result.date, generation, manifest, sourceId: source.id,
      fingerprint: personalFingerprint(source), observations: [], seedVersion });
    // Old Workers continue accepting three schedules while a rolling deploy
    // moves new Workers to larger batches. The request body bound still applies.
    const cap = Number.isInteger(begin.maxStageSchedules) && begin.maxStageSchedules > 0
      ? Math.min(begin.maxStageSchedules, MAX_STAGE_SCHEDULES) : 3;
    if (begin.ready !== true) {
      let schedules = [];
      for (const schedule of result.schedules.map(compactSchedule)) {
        if (schedules.length && (schedules.length === cap
          || Buffer.byteLength(JSON.stringify({ id, schedules: [...schedules, schedule] })) > MAX_STAGE_BYTES)) {
          await post("stage", { id, schedules });
          schedules = [];
        }
        schedules.push(schedule);
      }
      if (schedules.length) await post("stage", { id, schedules });
    }
    const finish = await post("finish", { id });
    active = finish?.active !== false;
    if (active) console.log(JSON.stringify({ event: "personal_source_activated", date: result.date, groups: result.schedules.length,
      degraded: result.schedules.filter(schedule => schedule.degraded).map(schedule => schedule.canonicalGroup) }));
  } catch (error) {
    // Catalog discovery is independent of staging. Preserve the source error
    // if the catalog also fails, so the existing recovery records this failure.
    await uploadObservations(result.observations).catch(() => {});
    throw error;
  }
  // Historical discovery is versioned and never delays a published PDF.
  // Keep real observations first so news about new groups survives a seed retry.
  try {
    await uploadObservations(result.observations);
    if (begin.catalogSeedKnown !== true)
      await uploadObservations(historical(), seedVersion);
  } catch {
    console.warn(JSON.stringify({ event: "personal_catalog_deferred", date: result.date }));
  }
  return { id, groups: result.schedules.length, active };
}
