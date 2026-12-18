// Independent recovery for the new subsystem. PDF parsing stays in Actions;
// the original group's source jobs and their delivery status are untouched.
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { loadConfig } from "../src/config.js";
import { listDriveFiles, inspectNewestDriveFiles, downloadDriveFile } from "../src/source/drive.js";
import { extractPdf } from "../src/pdf/extract.js";
import { verifyDailyPdf } from "./teacher-crosscheck.js";
import { createWorkerRequester } from "./worker-request.js";
import { personalFingerprint, publishPersonalSource } from "./personal-upload.js";
import { publishParserAlerts } from "./parser-alert.js";
import { dateInTimezone, addDays } from "../src/dates.js";

export async function syncPersonalSource({ config, request, forceDate = "", now = new Date() }) {
  const today = dateInTimezone(now, "Europe/Minsk");
  const end = addDays(today, 5);
  if (forceDate !== "") {
    const date = new Date(`${forceDate}T00:00:00Z`);
    if (!/^20\d\d-\d\d-\d\d$/u.test(forceDate) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== forceDate)
      throw new Error("PERSONAL_FORCE_DATE must be a valid YYYY-MM-DD date");
    if (forceDate < today || forceDate > end)
      throw new Error("PERSONAL_FORCE_DATE must be within today through +5 days in Minsk");
  }
  // Sample the generation before observing Drive so a concurrent parse of a
  // newer document can win even if it finishes before we start uploading.
  const generation = now.getTime();
  const listed = (await listDriveFiles(config)).filter(f => f.audience === "students"
    && f.scheduleDate >= today && f.scheduleDate <= end && (!forceDate || f.scheduleDate === forceDate));
  if (forceDate && !listed.length) throw new Error("Student PDF for PERSONAL_FORCE_DATE was not found");
  const { sources, failures } = await inspectNewestDriveFiles(listed, config);
  const deferredDates = new Set(failures.map(({ file }) => file.scheduleDate));
  const reports = failures.map(({ file }) => ({ date: file.scheduleDate, generation, scope: "personal", published: false,
    groups: 0, events: [{ code: "download" }] }));
  for (const source of sources) {
    let phase = "upload";
    try {
      const status = await request("/internal/personal/source-status", {
        method: "POST", body: JSON.stringify({ id: source.id, date: source.scheduleDate }),
      });
      if (status.activeGeneration >= generation) {
        console.log(JSON.stringify({ event: "personal_source_superseded", date: source.scheduleDate }));
        continue;
      }
      if (!forceDate && status.known?.fingerprint === personalFingerprint(source)) {
        console.log(JSON.stringify({ event: "personal_source_unchanged", date: source.scheduleDate }));
        continue;
      }
      phase = "download";
      const raw = await downloadDriveFile(source, config);
      phase = "extract";
      const pdf = await verifyDailyPdf(await extractPdf(raw), config.driveFolderId);
      phase = null; // publishPersonalSource records its own failure.
      const uploaded = await publishPersonalSource({ pdf, bells: config.bells, source, generation,
        contentHash: createHash("sha256").update(raw.bytes).digest("hex"), request, reports });
      console.log(JSON.stringify({ event: uploaded.active ? "personal_source_ready" : "personal_source_superseded",
        date: source.scheduleDate, groups: uploaded.groups }));
    } catch {
      deferredDates.add(source.scheduleDate);
      if (phase) reports.push({ date: source.scheduleDate, scope: "personal", generation, published: false,
        groups: 0, events: [{ code: phase }] });
    }
  }
  await publishParserAlerts(request, reports);
  if (deferredDates.size) {
    const dates = [...deferredDates].sort();
    await request("/internal/personal/source-error", {
      method: "POST", body: JSON.stringify({ date: dates[0], generation }),
    }).catch(() => {});
    throw new Error(`Personal source recovery incomplete for: ${dates.join(", ")}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = await loadConfig();
  const request = createWorkerRequester({ baseUrl: process.env.WORKER_BASE_URL, sharedSecret: process.env.PARSER_SHARED_SECRET });
  await syncPersonalSource({ config, request, forceDate: process.env.PERSONAL_FORCE_DATE });
}
