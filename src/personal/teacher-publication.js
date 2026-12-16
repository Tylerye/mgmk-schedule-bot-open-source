import { createHash } from "node:crypto";
import { dateInTimezone, timeInTimezone } from "../dates.js";
import { teacherGroup } from "./teacher-card.js";
import { teacherWeek } from "./teacher-day.js";
import { privacyVersion } from "./privacy.js";

const zone = "Europe/Minsk";

// Recheck source corrections within five minutes and never sleep past issuance.
export function nextTeacherCheck(now) {
  const ms = now.getTime();
  const day = dateInTimezone(now, zone);
  return Math.min(ms + 300000, ...["06:30", "16:00"].map(time =>
    Date.parse(day + "T" + time + ":00+03:00")).filter(at => at > ms));
}

// Main supplies only approved, non-pilot accounts. Never turn a student
// subscription into a teacher subscription or share its pin.
export async function publishTeacher(store, item, now, reserve) {
  const { userId: id, key, label, curator, view } = item;
  const today = dateInTimezone(now, zone), time = timeInTimezone(now, zone);
  const profile = await store.user(id, { privacy: true });
  if (!profile?.privacy_id || profile.privacy_deleting || profile.group_id || profile.blocked || profile.paused) return "skipped";
  if (!await store.first("SELECT 1 FROM privacy_accounts WHERE user_id=? AND deleting=0 AND consent_version=?", id, privacyVersion)) return "skipped";
  const user = { ...profile, user_id: id, epoch: profile.epoch ?? 1, group_id: teacherGroup };
  const start = view?.date ?? today;
  const versions = await store.all("SELECT a.date,a.dataset_id,c.schedule_payload FROM active_versions a LEFT JOIN cards c "
    + "ON c.user_id=? AND c.group_id=? AND c.date=a.date WHERE a.date BETWEEN ? AND date(?, '+6 day') ORDER BY a.date", id, teacherGroup, start, start);
  if (!versions.length) return "skipped";
  if (!view && !item.start && versions.every(row => {
    if (!row.schedule_payload) return time < "06:30" || (row.date > today && time < "16:00");
    const saved = JSON.parse(row.schedule_payload);
    return saved.dataset === row.dataset_id && saved.label === label && saved.curator === (curator ?? null);
  })) return "skipped";
  const week = await teacherWeek(store, { userId: id, kind: "teacher", id: key, week: true, botDay: start, curator }, now);
  if (week.status !== "ready") return "skipped";
  let outcome = "skipped", upcoming = false;
  for (const day of week.days) {
    const { date, events } = day;
    if (day.source !== "pdf" || day.preliminary || (view && date !== view.date)) continue;
    const dataset = versions.find(v => v.date === date)?.dataset_id;
    if (!dataset) continue;
    const card = await store.card(user, date);
    if (view && card?.parts[0]?.id !== view.messageId) return "skipped";
    const future = date > today;
    const eligible = day.notes?.length || events.some(e => future || e.end > time);
    const issue = eligible && (item.start || time >= "06:30") && (!future || time >= "16:00" || (item.start && outcome === "skipped")) && !upcoming;
    if (future && issue) upcoming = true;
    if (!card && !issue) continue;
    const hash = createHash("sha256").update(JSON.stringify(day.notes?.length ? [date, events, day.notes] : [date, events])).digest("hex");
    const schedule = { teacherDay: true, label, curator: curator ?? null, date, timeline: events, ...(day.notes?.length && { notes: day.notes }), hash, dataset };
    if (card?.schedule_hash === hash && card.schedule?.label === label && card.schedule?.dataset === dataset
      && card.schedule.curator === schedule.curator && !view && !item.start) continue;
    const jobId = `${id}:card:${date}`;
    const previous = await store.first("SELECT status,revision FROM jobs WHERE id=?", jobId);
    if (previous && ["uncertain", "failed"].includes(previous.status)) {
      if (item.start || view) return "unavailable";
      outcome = "unavailable";
      continue;
    }
    if (!view && previous?.status === "pending") {
      if (item.start) return "pending";
      if (outcome === "skipped") outcome = "pending";
      continue;
    }
    if (!await reserve()) throw Error("Teacher card budget exhausted");
    // Serialize publication with navigation, account deletion and delivery.
    let result = "busy";
    await store.lock(id, now.getTime(), async (_token, _work, complete) => {
      const current = await store.first("SELECT a.dataset_id FROM active_versions a JOIN privacy_accounts p ON p.user_id=? "
        + "LEFT JOIN users u ON u.user_id=p.user_id WHERE a.date=? AND p.deleting=0 AND p.consent_version>=? "
        + "AND u.group_id IS NULL AND COALESCE(u.epoch,1)=? AND COALESCE(u.blocked,0)=0 AND COALESCE(u.paused,0)=0",
      id, date, privacyVersion, user.epoch);
      if (current?.dataset_id !== dataset) return;
      const latest = await store.first("SELECT status,revision FROM jobs WHERE id=?", jobId);
      if (latest?.revision !== previous?.revision || latest?.status !== previous?.status) return;
      const fresh = await store.card(user, date);
      if (view && fresh?.parts[0]?.id !== view.messageId) return;
      const statements = [];
      if (!profile.user_id) statements.push(["INSERT OR IGNORE INTO users(user_id) VALUES(?)", id]);
      const payload = { teacher: schedule, ...(view && { mode: view.mode }), ...(item.start || view ? { manual: true } : {}) };
      statements.push(store.jobStatement(user, "card", date, { priority: payload.manual ? 0 : 1, due: now.getTime(), payload }));
      await complete(statements);
      result = "queued";
    });
    if (item.start || view) return result;
    if (outcome !== "busy" && outcome !== "unavailable") outcome = result;
  }
  return outcome;
}
