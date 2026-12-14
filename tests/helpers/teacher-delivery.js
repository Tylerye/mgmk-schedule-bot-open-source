import { publishTeacher } from "../../src/personal/teacher-publication.js";
import { deliverUser } from "../../src/personal/delivery.js";
import { clearDirectoryCache } from "../../src/personal/miniapp-directory.js";

export const date = "2026-12-15";
export const at = time => new Date(date + "T" + time + ":00+03:00");
export const events = ["08:15","09:10","10:10","11:05","12:10","13:05"].map((start,i) => ({
  type: "lesson", number: i + 1, start, end: ["09:00","09:55","10:55","11:50","12:55","13:50"][i],
  teacher: "Иванов А.А.", groups: ["1А"], room: "101", subject: "Тест",
}));
export const teacher = { userId: 101, key: "иванов|аа", label: "Иванов А.А." };

export async function teacherFixture(store) {
  clearDirectoryCache();
  const calls = [];
  let mid = 10;
  const client = { async call(method, body) { calls.push({ method, body }); return { message_id: body.message_id ?? ++mid }; } };
  const publish = (now, command) => publishTeacher(store, { ...teacher, ...command }, now, async () => true);
  const deliver = (now, catchUp = false) => deliverUser(store, client, 101, { now, catchUp, clock: () => now.getTime(),
    brandedMenu: true, miniAppUrl: "https://example.invalid/app/" });
  const drain = async now => {
    for (let i = 0; i < 10; i++) {
      const ms = now.getTime() + i * 2000;
      if (!await store.pendingJob(101, ms, "normal")) return;
      await deliver(new Date(ms));
    }
    throw Error("Delivery did not settle");
  };
  const source = async (version, lessons = events, day = date) => {
    await store.run("INSERT OR REPLACE INTO active_versions(date,dataset_id,generation) VALUES(?,?,1)", day, version);
    await store.setSetting("teacher-index:" + day, { dataset: version, teachers: { "иванов": lessons } });
  };
  await store.run("INSERT INTO users(user_id,pin_message_id,pin_date) VALUES(101,5,'2026-12-14')");
  await store.run("INSERT INTO privacy_accounts(user_id,consent_version,last_active_at) VALUES(101,2,?)", at("06:30").getTime());
  await source("a");
  return { calls, publish, deliver, drain, source, client };
}
