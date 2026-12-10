// Independent recovery for the new subsystem. PDF parsing stays in Actions;
// the original group's source jobs and their delivery status are untouched.
import { createHash } from "node:crypto";
import { loadConfig } from "../src/config.js";
import { listDriveFiles, inspectNewestDriveFiles, downloadDriveFile } from "../src/source/drive.js";
import { extractPdf } from "../src/pdf/extract.js";
import { createWorkerRequester } from "./worker-request.js";
import { personalFingerprint, publishPersonalSource } from "./personal-upload.js";
import { publishParserAlerts } from "./parser-alert.js";
import { dateInTimezone, addDays } from "../src/dates.js";

const config = await loadConfig({ dryRun: true });
const request = createWorkerRequester({ baseUrl: process.env.WORKER_BASE_URL, sharedSecret: process.env.PARSER_SHARED_SECRET });
const today = dateInTimezone(new Date(), "Europe/Minsk");
const end = addDays(today, 5);
// Manual re-publication of one date after a parser fix: the PDF itself did not
// change, so its fingerprint alone would skip the recovery.
const forceDate = /^20\d\d-\d\d-\d\d$/u.test(process.env.PERSONAL_FORCE_DATE ?? "") ? process.env.PERSONAL_FORCE_DATE : null;
const listed = (await listDriveFiles(config)).filter(f => f.audience === "students" && f.scheduleDate >= today && f.scheduleDate <= end);
const { sources, failures } = await inspectNewestDriveFiles(listed, config);
const deferredDates = new Set(failures.map(({ file }) => file.scheduleDate));
const reports = failures.map(({ file }) => ({ date: file.scheduleDate, generation: Date.now(), scope: "personal", published: false,
  groups: 0, events: [{ code: "download" }] }));
for (const source of sources) {
  const generation = Date.now();
  let phase = "upload";
  try {
    const status = await request("/internal/personal/source-status", {
      method: "POST", body: JSON.stringify({ id: source.id, date: source.scheduleDate }),
    });
    if (status.known?.fingerprint === personalFingerprint(source) && source.scheduleDate !== forceDate) {
      console.log(JSON.stringify({ event: "personal_source_unchanged", date: source.scheduleDate }));
      continue;
    }
    phase = "download";
    const raw = await downloadDriveFile(source, config);
    phase = "extract";
    const pdf = await extractPdf(raw);
    phase = null; // publishPersonalSource records its own failure.
    const uploaded = await publishPersonalSource({ pdf, bells: config.bells, source, generation,
      contentHash: createHash("sha256").update(raw.bytes).digest("hex"), request, reports });
    console.log(JSON.stringify({ event: "personal_source_ready", date: source.scheduleDate, groups: uploaded.groups }));
  } catch {
    deferredDates.add(source.scheduleDate);
    if (phase) reports.push({ date: source.scheduleDate, scope: "personal", generation, published: false,
      groups: 0, events: [{ code: phase }] });
  }
}
await publishParserAlerts(request, reports);
if (deferredDates.size) {
  await request("/internal/personal/source-error", { method: "POST", body: JSON.stringify({ date: [...deferredDates].sort()[0] }) }).catch(() => {});
  throw new Error(`Personal source recovery incomplete for: ${[...deferredDates].sort().join(", ")}`);
}
