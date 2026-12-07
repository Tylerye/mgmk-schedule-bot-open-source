import { addDays, dateInTimezone } from "../dates.js";

const counterKey = date => "appusers:" + date;
export const miniAppDayKey = userId => "appday:" + userId;

export function miniAppOpenStatements(userId, date) {
  const marker = miniAppDayKey(userId), value = JSON.stringify(date);
  return [
    // The marker is checked first. The profile checks prevent a bootstrap
    // already in flight from recreating the marker after account deletion.
    ["INSERT INTO settings(key,value) SELECT ?1,'1' WHERE CASE WHEN NOT EXISTS("
      + "SELECT 1 FROM settings WHERE key=?2 AND value>=?3) THEN "
      + "EXISTS(SELECT 1 FROM users WHERE user_id=?4 AND blocked=0 AND group_id IS NOT NULL) "
      + "AND NOT EXISTS(SELECT 1 FROM privacy_accounts WHERE user_id=?4 AND deleting=1) ELSE 0 END "
      + "ON CONFLICT(key) DO UPDATE SET value=CAST(settings.value AS INTEGER)+1", counterKey(date), marker, value, userId],
    ["INSERT INTO settings(key,value) SELECT ?,? WHERE changes()=1 "
      + "ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value IS NOT excluded.value", marker, value],
  ];
}

export function miniAppUsageStatement(now) {
  const today = dateInTimezone(now, "Europe/Minsk");
  return ["SELECT key,value FROM settings WHERE key IN (?,?,?,?,?,?,?)",
    ...Array.from({ length: 7 }, (_, index) => counterKey(addDays(today, -index)))];
}

export async function miniAppUsageText(store, now) {
  const statement = miniAppUsageStatement(now);
  const rows = new Map((await store.all(...statement)).map(row => [row.key, Number(row.value)]));
  const counts = statement.slice(1).map(key => rows.get(key) ?? 0);
  const average = Math.round(counts.reduce((sum, count) => sum + count, 0) * 10 / counts.length) / 10;
  return `Приложение: сегодня ${counts[0]} · вчера ${counts[1]} · 7 дней в ср. ${String(average).replace(".", ",")}`;
}

export const pruneMiniAppUsage = now => [
  "DELETE FROM settings WHERE key>=? AND key<?", "appusers:", counterKey(addDays(dateInTimezone(now, "Europe/Minsk"), -30)),
];
