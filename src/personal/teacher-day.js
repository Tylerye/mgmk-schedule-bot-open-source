import { addDays, dateInTimezone, dayKey, timeInTimezone } from "../dates.js";
import bells from "../../config/bells.json" with { type: "json" };
import { bellEvents } from "../schedule/timeline.js";
import { groupKey, displayGroup, isGroupLabel } from "./catalog.js";
import { directoryView, reserveDirectoryRead } from "./miniapp-directory.js";
import { plannedDay } from "./week.js";
import { scheduleViewTimeline } from "../schedule/view-timeline.js";

// Only the approved curator's group supplied by Main. A published date
// supersedes the plan even if the group is absent from that day's PDF.
async function upcomingHours(store, group, today, now) {
  const end = addDays(today, 30), time = timeInTimezone(now, "Europe/Minsk");
  const data = await store.weekSchedules(groupKey(displayGroup(group)), today, end);
  const periods = [];
  for (let date = today; date <= end; date = addDays(date, 1)) {
    const published = data.publishedDates.includes(date);
    const schedule = published ? data.schedules.find(s => s.date === date) : null;
    const planned = !published && date >= data.plan?.effectiveFrom ? data.plan.days[dayKey(date)] : null;
    for (const { type, start } of bellEvents(bells, date)) {
      if (!["curator_hour", "information_hour"].includes(type) || (date === today && start <= time)) continue;
      if (published ? schedule?.timeline?.some(e => e.type === type && e.start === start)
        : planned?.hours.includes(type))
        periods.push({ date, start, hour: type });
    }
  }
  return periods;
}

// Internal, authenticated Main -> Personal only. Public directory requests never
// forward botDay. One bounded week per tap, even across a weekend or year end.
export async function teacherWeek(store, input, now) {
  const { userId, botDay: start, curator } = input;
  const today = dateInTimezone(now, "Europe/Minsk");
  const groupWeek = input.kind === "group" && isGroupLabel(input.id);
  if ((!groupWeek && input.kind !== "teacher") || !input.id || !input.week || !/^\d{4}-\d{2}-\d{2}$/u.test(start)
    || !Number.isFinite(Date.parse(start)) || addDays(start, 0) !== start)
    return { ok: false, status: "bad-request" };
  const end = addDays(start, 6);
  // Taps do not update activity, counters or delivery state. Keep the deletion
  // gate even though this path does not enqueue a Personal inbox action.
  const account = await store.first(input.botCard
    ? "SELECT a.deleting,u.language FROM privacy_accounts a LEFT JOIN users u ON u.user_id=a.user_id WHERE a.user_id=?"
    : "SELECT deleting FROM privacy_accounts WHERE user_id=?", userId);
  if (!account || account.deleting) return { ok: false, status: "denied" };
  const result = await directoryView(store, userId, { ...input, english: account.language === "en" || input.english === true }, now, {
    span: { start, end, today },
    charge: async () => {
      // Only Main's approved homework lookup can use the shared browsing
      // reserve on a cold miss. Cards and background refresh stay read-only.
      const [requests, read, written] = store.budgetLimits("directory");
      const row = await store.first("SELECT requests,rows_read,rows_written FROM budgets WHERE day=?", now.toISOString().slice(0, 10));
      if (!row || (row.requests + 1 < requests && row.rows_read + 1000 < read && row.rows_written < written)) return true;
      return input.homework === true && !groupWeek && !input.botCard
        && reserveDirectoryRead(store, now, false);
    },
  });
  if (groupWeek) return result;
  if (result.ok && input.homework === true && isGroupLabel(input.homeworkGroup))
    result.periods = await upcomingHours(store, input.homeworkGroup, today, now);
  if (input.botCard) result.lang = account.language === "en" ? "en" : "ru";
  if (!result.ok || result.status !== "ready" || !curator || !isGroupLabel(curator)) return result;
  // The teacher index contains lessons only. Use the actual group's timeline
  // for the hour, including the same PDF-over-plan rule as the group screen.
  const data = await store.weekSchedules(groupKey(curator), start, end);
  for (const day of result.days) {
    const schedule = data.publishedDates.includes(day.date)
      ? data.schedules.find(item => item.date === day.date) : plannedDay(data.plan, day.date);
    if (!schedule) continue;
    for (const event of scheduleViewTimeline(schedule)) {
      if (event.type !== "curator_hour" || !event.start || !event.end) continue;
      if (schedule.preliminary) {
        day.source = "plan";
        day.preliminary = true;
      }
      day.events.push({ type: event.type, start: event.start, end: event.end, groups: [displayGroup(curator)],
        room: event.room || event.rooms?.join(", ") || "" });
    }
    day.events.sort((a, b) => a.start.localeCompare(b.start));
  }
  return result;
}
