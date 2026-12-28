import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extractPdf } from "../src/pdf/extract.js";
import { mainSchedule } from "./main-schedule.js";
import { verifyDailyPdf } from "./teacher-crosscheck.js";
import { loadConfig } from "../src/config.js";
import { groupKey } from "../src/personal/catalog.js";
import { downloadDriveFile } from "../src/source/drive.js";
import { createWorkerRequester } from "./worker-request.js";
import { personalFingerprint, publishPersonalSource } from "./personal-upload.js";
import { publishParserAlerts } from "./parser-alert.js";

const workerBaseUrl = process.env.WORKER_BASE_URL?.replace(/\/$/u, "");
const sharedSecret = process.env.PARSER_SHARED_SECRET;
const jobId = process.env.JOB_ID;
if (!workerBaseUrl || !sharedSecret || !jobId) throw new Error("WORKER_BASE_URL, PARSER_SHARED_SECRET, and JOB_ID are required");

const request = createWorkerRequester({ baseUrl: workerBaseUrl, sharedSecret });
let personalUpload = null;
const reports = [];
let source, generation, scope, phase;

async function run() {
  const job = await request(`/internal/jobs/${encodeURIComponent(jobId)}`, {}, { retryBusy: true });
  source = job.source;
  scope = job.status === "complete" ? "personal" : "main";
  const personalEnabled = job.personalEnabled && job.source.audience === "students";
  generation = Date.parse(job.createdAt);
  if (job.status === "complete") {
    console.log(JSON.stringify({ event: "parse_job_already_complete", jobId }));
    if (!personalEnabled) return;
    const { known, activeGeneration } = await request("/internal/personal/source-status", {
      method: "POST", body: JSON.stringify({ id: job.source.id, date: job.source.scheduleDate }),
    }, { retryBusy: true });
    if (known?.fingerprint === personalFingerprint(job.source) || (activeGeneration ?? known?.generation) > generation) return;
  }
  const bells = JSON.parse(await readFile(new URL("../config/bells.json", import.meta.url), "utf8"));
  phase = "download";
  const raw = await downloadDriveFile(job.source, { httpTimeoutMs: 30_000, httpRetries: 3 });
  phase = "extract";
  const parsedPdf = await verifyDailyPdf(await extractPdf(raw), (await loadConfig()).driveFolderId);
  const contentHash = createHash("sha256").update(raw.bytes).digest("hex");
  if (personalEnabled) {
    // Both destinations use the same extraction and have independent queues.
    // In particular, a retry on the group endpoint must not hold up Personal.
    personalUpload = Promise.resolve().then(() => publishPersonalSource({
      pdf: parsedPdf, bells, source, contentHash, generation, request, reports,
    })).then(result => {
      console.log(JSON.stringify({ event: "personal_source_ready", groups: result.groups }));
    }).catch(() => {
      console.warn(`::warning::Personal source deferred for ${job.source.scheduleDate}`);
    });
  }
  if (job.status === "complete") return;
  phase = "main_parse";
  const schedule = mainSchedule(parsedPdf, {
    targetGroup: process.env.GROUP_NAME || "8Са",
    displayGroup: process.env.DISPLAY_GROUP_NAME || "8Са",
    expectedDate: job.source.scheduleDate,
    bells,
  });
  if (!schedule) {
    phase = "upload";
    await request(`/internal/jobs/${encodeURIComponent(jobId)}/result`, {
      method: "POST", body: JSON.stringify({ groupAbsent: true, sourceId: source.id, date: source.scheduleDate }),
    }, { retryBusy: true });
    console.log(JSON.stringify({ event: "main_group_absent", date: source.scheduleDate }));
    return;
  }
  const nowIso = new Date().toISOString();
  const document = {
    id: job.source.id,
    name: job.source.name,
    scheduleDate: job.source.scheduleDate,
    lastModified: job.source.lastModified,
    contentLength: job.source.contentLength,
    etag: job.source.etag,
    contentHash,
    detectedAt: nowIso,
    checkedAt: nowIso,
  };
  phase = "upload";
  const result = await request(`/internal/jobs/${encodeURIComponent(jobId)}/result`, {
    method: "POST",
    body: JSON.stringify({ schedule, document }),
  }, { retryBusy: true });
  console.log(JSON.stringify({ event: result.queued ? "parse_job_result_stored" : "parse_job_complete", jobId,
    date: schedule?.date ?? job.source.scheduleDate, lessons: schedule?.lessons.length }));
  reports.push({ date: source.scheduleDate, scope, generation, published: true, groups: 0, events: [] });
}

try {
  await run();
} catch (error) {
  if (source && phase) reports.push({ date: source.scheduleDate, scope, generation, published: false, groups: 0,
    locations: error.location ? [{ ...error.location, id: groupKey(process.env.GROUP_NAME || "8Са") }] : [],
    events: [{ code: phase }] });
  try {
    await request(`/internal/jobs/${encodeURIComponent(jobId)}/failure`, {
      method: "POST",
      body: JSON.stringify({ error: "parser_failed:" + (phase ?? "request") }),
    });
  } catch {}
  throw new Error("Parser failed during " + (phase ?? "request"));
} finally {
  await personalUpload;
  await publishParserAlerts(request, reports);
}
