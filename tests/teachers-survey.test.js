import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { collectTeacherUpdate, enqueueTeacherUpdate, teacherMaintenance, teacherSurveyText, TEACHER_SURVEY } from "../cloudflare/teachers.js";

const at = time => new Date(`2026-12-12T${time}:00+03:00`);
const logger = { info() {}, warn() {}, error() {}, debug() {} };

async function setup() {
  const mf = new Miniflare(convertV4MiniflareOptions({ workers: [{ name: "survey", modules: true, script: "export default { fetch() { return new Response('ok') } }", compatibilityDate: "2026-09-14", d1Databases: ["DB"] }] }));
  const db = await mf.getD1Database("DB");
  for (const file of fs.readdirSync("migrations").filter(f => f.endsWith(".sql")).sort()) {
    for (const sql of fs.readFileSync(`migrations/${file}`, "utf8").replace(/--[^\n]*/g, "").replace(/;\s*END;/gi, "__END__;")
      .split(";").map(s => s.replaceAll("__END__", "; END;")).filter(s => s.trim())) await db.prepare(sql).run();
  }
  await db.prepare("INSERT INTO teacher_users(teacher_id,user_id,enrolled_at,notifications) VALUES('teacher-three',42,'x',0)").run();
  await db.prepare("INSERT INTO teacher_users(teacher_id,user_id,enrolled_at) VALUES('preview-teacher-one',7,'x')").run();
  const calls = [];
  let fail = null;
  const client = {
    async sendMessage(chat_id, text, { replyMarkup } = {}) {
      calls.push({ method: "sendMessage", chat_id, text, replyMarkup });
      if (fail) { const error = fail; fail = null; throw error; }
      return { message_id: 500 + calls.length };
    },
    async editMessage(chat_id, message_id, text, { replyMarkup } = {}) { calls.push({ method: "edit", chat_id, message_id, text, replyMarkup }); return {}; },
    async answerCallbackQuery(id) { calls.push({ method: "answer", id }); },
    async call(method) { calls.push({ method }); return true; },
    async pinMessage() {}, async unpinOwnMessage() {},
  };
  const env = { DB: db, TEACHER_SURVEY, ADMIN_USER_ID: "7", OWNER_PREVIEW_ENABLED: "true", PERSONAL_ENABLED: "true", TEACHER_BRANDED_MENU: "true", TEACHER_USER_IDS: JSON.stringify({ "teacher-three": 42 }) };
  const config = { timezone: "Europe/Minsk", pinSwitchTime: "16:00", adminUserId: "7" };
  return { mf, db, calls, client, env, config, failNext: error => { fail = error; } };
}

test("survey goes once to each enrolled seat, even on pause, only in the daytime and only when enabled", async () => {
  const { mf, db, calls, client, env, config } = await setup();
  try {
    await teacherMaintenance({ ...env, TEACHER_SURVEY: "" }, config, logger, "teacher-three", at("15:40"), client);
    await teacherMaintenance(env, config, logger, "teacher-three", new Date("2026-12-11T21:00:00+03:00"), client);
    assert.equal(calls.filter(c => c.method === "sendMessage").length, 0);
    await teacherMaintenance(env, config, logger, "teacher-three", at("15:40"), client);
    await teacherMaintenance(env, config, logger, "teacher-three", at("15:41"), client);
    await teacherMaintenance(env, config, logger, "preview-teacher-one", at("15:41"), client);
    const sent = calls.filter(c => c.method === "sendMessage");
    assert.deepEqual(sent.map(c => c.chat_id), [42, 7]);
    assert.equal(sent[0].text, teacherSurveyText);
    assert.doesNotMatch(sent[0].text, /МГМК ·/u);
    const buttons = sent[0].replyMarkup.inline_keyboard[0];
    assert.deepEqual(buttons.map(b => [b.text, b.callback_data, b.style, Boolean(b.icon_custom_emoji_id)]),
      [["Да, интересно", "teacher:survey:yes", "primary", true], ["Нет, не нужно", "teacher:survey:no", "primary", true]]);
    assert.equal(JSON.parse((await db.prepare("SELECT value FROM teacher_settings WHERE key=?").bind(`survey-sent:${TEACHER_SURVEY}:teacher-three`).first()).value).status, "sent");
  } finally { await mf.dispose(); }
});

test("an ambiguous survey send is not repeated", async () => {
  const { mf, db, calls, client, env, config, failNext } = await setup();
  try {
    failNext(Object.assign(new Error("timeout"), { errorCode: undefined, apiRejected: false }));
    await teacherMaintenance(env, config, logger, "teacher-three", at("15:40"), client);
    await teacherMaintenance(env, config, logger, "teacher-three", at("15:45"), client);
    assert.equal(calls.filter(c => c.method === "sendMessage").length, 1);
    assert.equal(JSON.parse((await db.prepare("SELECT value FROM teacher_settings WHERE key=?").bind(`survey-sent:${TEACHER_SURVEY}:teacher-three`).first()).value).status, "uncertain");
  } finally { await mf.dispose(); }
});

test("votes keep the first answer, remove buttons and tell the owner who voted how", async () => {
  const { mf, db, calls, client, env, config } = await setup();
  try {
    env.TEACHER_SURVEY = "off";
    const tap = async (update_id, id, data, username) => {
      const update = await collectTeacherUpdate(db, { update_id, callback_query: { id: "cb" + update_id, from: { id, username }, data,
        message: { message_id: 900, chat: { id, type: "private" } } } }, env);
      if (update) await enqueueTeacherUpdate(db, update);
      return update;
    };
    assert.equal(await tap(1, 99, "teacher:survey:yes", "stranger"), null);
    assert.equal(await collectTeacherUpdate(db, { update_id: 2, callback_query: { id: "g", from: { id: 42 }, data: "teacher:survey:yes",
      message: { message_id: 900, chat: { id: -5, type: "group" } } } }, env), null);
    await tap(3, 42, "teacher:survey:yes", "example_teacher_three");
    await teacherMaintenance(env, config, logger, "teacher-three", at("15:50"), client);
    await tap(4, 42, "teacher:survey:no", "example_teacher_three");
    await teacherMaintenance(env, config, logger, "teacher-three", at("15:51"), client);
    await tap(5, 7, "teacher:survey:no", "owner");
    await teacherMaintenance(env, config, logger, "preview-teacher-one", at("15:52"), client);

    const vote = JSON.parse((await db.prepare("SELECT value FROM teacher_settings WHERE key=?").bind(`survey:${TEACHER_SURVEY}:teacher-three`).first()).value);
    assert.equal(vote.choice, "yes");
    const thanks = calls.filter(c => c.method === "edit" && c.message_id === 900);
    assert.equal(thanks.length, 3);
    assert.ok(thanks.every(c => c.text.endsWith("Спасибо, ваш ответ учтен") && c.replyMarkup.inline_keyboard.length === 0));
    const reports = calls.filter(c => c.method === "sendMessage" && c.chat_id === "7" && c.text.startsWith("<b>Опрос учителей"));
    assert.equal(reports.length, 2);
    assert.match(reports[0].text, /За: Тестовый В\. В\. @example_teacher_three\nПротив: —\nНет ответа: Примеров/u);
    assert.match(reports[1].text, /Твой тестовый голос: нет \(не считается\)/u);
    assert.doesNotMatch(reports[1].text, /Против: Примеров/u);
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM teacher_inbox WHERE status<>'done'").first()).n, 0);
  } finally { await mf.dispose(); }
});
