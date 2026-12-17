import { createHash } from "node:crypto";
import { dateInTimezone, timeInTimezone } from "../dates.js";
import { teacherGroup } from "./teacher-card.js";
import { teacherWeek } from "./teacher-day.js";
import { parseTeacher } from "./miniapp-directory.js";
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
export async function publishTeacher(store, item, now, reserve, details = {}) {
  const { userId: id, key, label, curator, view } = item;
  const today = dateInTimezone(now, zone), time = timeInTimezone(now, zone);
  const profile = await store.user(id, { privacy: true });
  details.lang = profile?.language;
  if (!profile?.privacy_id || profile.privacy_deleting || profile.group_id || profile.paused
    || profile.privacy_version !== privacyVersion) return item.start ? "inactive" : "skipped";
  if (profile.blocked) {
    // Only an incoming private /start proves the chat is open again.
    // Keep failed/uncertain operations intact. Telegram records 403 as retry.
    if (!item.start || !item.confirmDelivery) return item.start ? "inactive" : "skipped";
    if (!await reserve()) return "unavailable";
    let restored = false;
    await store.lock(id, +now, async () => {
      const result = await store.run("UPDATE users SET blocked=0,next_due=? WHERE user_id=? AND epoch=? AND group_id IS NULL "
        + "AND paused=0 AND blocked=1 AND EXISTS(SELECT 1 FROM privacy_accounts WHERE user_id=? AND deleting=0 AND consent_version=?)",
      +now, id, profile.epoch, id, privacyVersion);
      restored = result.meta.changes === 1;
    });
    if (!restored) return "busy";
  }
  const user = { ...profile, user_id: id, epoch: profile.epoch ?? 1, group_id: teacherGroup };
  const start = view?.date ?? today;
  const versions = await store.all("SELECT a.date,a.dataset_id,c.schedule_payload"
    + (item.start ? ",json_extract(c.parts,'$[0].id') AS receipt" : "")
    + " FROM active_versions a LEFT JOIN cards c "
    + "ON c.user_id=? AND c.group_id=? AND c.date=a.date WHERE a.date BETWEEN ? AND date(?, '+6 day') ORDER BY a.date", id, teacherGroup, start, start);
  // An old teacher can have no matching PDF after a profile change. Only
  // detach a proven former teacher card outside the current publication set.
  // A reissued day in the set is edited in place, keeping its message id.
  if (!view && profile.pin_message_id && profile.pin_date && !versions.some(v => v.date === profile.pin_date)) {
    const former = await store.card(user, profile.pin_date);
    const formerKey = former?.schedule?.teacherKey ?? parseTeacher(former?.schedule?.label ?? "")?.key;
    if (former?.schedule?.teacherDay && former.parts[0]?.id === profile.pin_message_id && formerKey
      && formerKey !== key && !formerKey.startsWith(key) && !key.startsWith(formerKey)) {
      if (!await reserve()) return "unavailable";
      const mid = profile.pin_message_id;
      const changed = await store.lock(id, +now, async (_token, _work, complete) => {
        const fresh = await store.user(id, { privacy: true });
        if (fresh?.epoch !== user.epoch || fresh.pin_message_id !== mid || fresh.group_id || fresh.paused || fresh.blocked
          || fresh.privacy_deleting || fresh.privacy_version !== privacyVersion) return;
        const saved = await store.card(user, profile.pin_date);
        if (saved?.parts[0]?.id !== mid || saved.schedule_payload !== former.schedule_payload) return;
        await complete([store.jobStatement(user, "unpin", String(mid), { priority: 1, due: +now,
          payload: { messageId: mid, manual: true, groupChange: true } }),
          ["UPDATE users SET pin_date=NULL,pin_message_id=NULL WHERE user_id=? AND pin_message_id=?",id,mid]]);
      });
      if (!changed) return "busy";
    }
  }
  if (!versions.length) return item.start ? "empty" : "skipped";
  // Browsing is independent of the automatic card. Cron owns corrections,
  // scheduled rollover and retries, even when /start is pressed repeatedly.
  if (item.start && versions.some(row => row.receipt > 0 && JSON.parse(row.schedule_payload ?? "null")?.label === label)
    && !versions.some(row => row.receipt > 0 && row.schedule_payload && JSON.parse(row.schedule_payload).label !== label)) return "existing";
  if (!view && !item.start && versions.every(row => {
    if (!row.schedule_payload) return time < "06:30" || (row.date > today && time < "16:00");
    const saved = JSON.parse(row.schedule_payload);
    // A shorthand or warning may change meaning when another day or the
    // plan is replaced. Reproject only those cards, retaining the hash gate.
    if (saved.notes?.length || key.split("|")[1]?.length < 2
      || saved.timeline?.some(e => e.type === "lesson" && parseTeacher(e.teacher)?.key !== key)) return false;
    return saved.dataset === row.dataset_id && saved.label === label && saved.curator === (curator ?? null);
  })) return "skipped";
  const week = await teacherWeek(store, { userId: id, kind: "teacher", id: key, week: true, botDay: start, curator,
    english: profile.language === "en" }, now);
  if (week.status !== "ready") return item.start ? "unavailable" : "skipped";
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
    if (!card && !issue) {
      // Only a published, empty day can retire yesterday without a new card.
      // A weekend without a PDF or a pending lesson never authorizes removal.
      if (!view && !item.start && date === today && time >= "06:30" && !events.length && !day.notes?.length
        && profile.auto_pin && profile.pin_message_id && profile.pin_date < today
        && await store.first("SELECT 1 FROM cards WHERE user_id=? AND group_id=? AND date=? "
          + "AND json_extract(parts,'$[0].id')=? AND json_extract(schedule_payload,'$.teacherDay')=1",
        id, teacherGroup, profile.pin_date, profile.pin_message_id)
        && !await store.first("SELECT 1 FROM jobs WHERE id IN (?,?) AND status='pending'",
          id + ":pin:", id + ":card:" + date)
        && !await store.first("SELECT 1 FROM operations WHERE id=? AND status IN ('started','uncertain','failed')",
          id + ":expire-pin:" + profile.pin_message_id)) {
        if (!await reserve()) throw Error("Teacher pin budget exhausted");
        await store.lock(id, +now, async () => {
          const fresh = await store.user(id, { privacy: true });
          if (!fresh?.auto_pin || fresh.epoch !== user.epoch || fresh.pin_message_id !== profile.pin_message_id
            || fresh.blocked || fresh.paused || fresh.group_id || fresh.privacy_deleting || fresh.privacy_version !== privacyVersion
            || await store.first("SELECT 1 FROM jobs WHERE id IN (?,?) AND status='pending'", id + ":pin:", id + ":card:" + date)) return;
          await store.enqueue(user, "pin", "", { due: +now, payload: { teacherPin: true, emptyDataset: dataset } });
          outcome = "queued";
        });
      }
      continue;
    }
    const hash = createHash("sha256").update(JSON.stringify(day.notes?.length ? [date, events, day.notes] : [date, events])).digest("hex");
    const schedule = { teacherDay: true, teacherKey: key, label, curator: curator ?? null, date, timeline: events, ...(day.notes?.length && { notes: day.notes }), hash, dataset };
    if (card?.schedule_hash === hash && card.schedule?.label === label && card.schedule?.dataset === dataset
      && card.schedule.curator === schedule.curator && !view && !item.start) continue;
    details.date = date;
    const jobId = `${id}:card:${date}`;
    const previous = await store.first("SELECT status,revision,json_extract(payload,'$.manual') AS manual FROM jobs WHERE id=?", jobId);
    if (previous && ["uncertain", "failed"].includes(previous.status)) {
      if (item.start || view) return "unavailable";
      outcome = "unavailable";
      continue;
    }
    const promote = item.start && previous?.status === "pending" && !previous.manual;
    if (!view && !promote && previous?.status === "pending") {
      if (item.start) return "pending";
      if (outcome === "skipped") outcome = "pending";
      continue;
    }
    if (!await reserve()) throw Error("Teacher card budget exhausted");
    // Serialize publication with navigation, account deletion and delivery.
    let result = "busy";
    await store.lock(id, now.getTime(), async (_token, _work, complete) => {
      const current = await store.first("SELECT a.dataset_id FROM active_versions a JOIN privacy_accounts p ON p.user_id=? "
        + "LEFT JOIN users u ON u.user_id=p.user_id WHERE a.date=? AND p.deleting=0 AND p.consent_version=? "
        + "AND u.group_id IS NULL AND COALESCE(u.epoch,1)=? AND COALESCE(u.blocked,0)=0 AND COALESCE(u.paused,0)=0",
      id, date, privacyVersion, user.epoch);
      if (current?.dataset_id !== dataset) return;
      const latest = await store.first("SELECT status,revision FROM jobs WHERE id=?", jobId);
      if (latest?.revision !== previous?.revision || latest?.status !== previous?.status) return;
      const fresh = await store.card(user, date);
      if (item.start && fresh?.parts[0]?.id && fresh.schedule?.label === label) { result = "existing"; return; }
      if (promote) {
        // Cron won the race. Keep the revision, receipt key and retry deadline.
        const change = await store.run("UPDATE jobs SET priority=0,payload=json_set(payload,'$.manual',json('true')) "
          + "WHERE id=? AND epoch=? AND revision=? AND status='pending' AND json_extract(payload,'$.teacher.dataset')=? "
          + "AND json_extract(payload,'$.teacher.label')=?", jobId, user.epoch, previous.revision, dataset, label);
        result = change.meta.changes ? "queued" : "pending";
        return;
      }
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
  return item.start && outcome === "skipped" ? "empty" : outcome;
}
