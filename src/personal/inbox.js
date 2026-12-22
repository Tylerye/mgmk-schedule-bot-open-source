import { weekPage, weekRange } from "./week.js";
import { publishedDayButtons } from "./timetable-table.js";
import { releasePage } from "./releases.js";
import { displayGroup, findGroups } from "./catalog.js";
import { escapeHtml } from "../schedule/format.js";
import { screenHash, readScreenState, richScreen, screenStateStatement } from './screen-state.js';
import { hasLessonSummary, lessonDetailsChanges } from "./lesson-summary.js";
import { discardHomeworkDraft, homeworkOnCard, homeworkScreen, readCardHomework, readHomework } from "./homework.js";
import { groupSearch } from "./update.js";
import { PRIVATE_COMMAND_LANGUAGES, privateCommandsVersion } from "../bot-commands.js";
import { privacyActivityStatement, privacyVersion } from "./privacy.js";
import { themedButton } from "../chat-theme.js";
import { editInlineScreen, telegramSlotStatement } from "./delivery.js";

export const isScheduleTap = update => update.acknowledged && update.messageId
  && /^(?:today|tomorrow|next|schedule|preview:[\d-]+:(?:full|compact)(?::\d+)?|widget-text:[\d-]+)$/u.test(update.action);
export const isInlineNavigation = update => update.source !== "miniapp" && update.acknowledged && update.messageId
  && (isScheduleTap(update) || /^(?:menu|settings|week(?::.*)?|groups:[0-9]+|group:.+|table:[\d-]+|hw(?::(?:list|teachers):\d+|:show:\d+|:day:[\d-]+(?::\d+)?)?|help|feedback|privacy|support|language|updates:.+)$/u.test(update.action));
// The date of a schedule screen that does not depend on published dates.
const fixedScreenDate = (action, now) => /^(?:preview|table|widget-text):/u.test(action) ? action.split(":")[1]
  : ["today", "tomorrow"].includes(action) ? selectedDate([], action, now) : null;

// Hold consecutive date taps on the same screen in order while an earlier
// edit is ready. A rate-limited or old reply can still be superseded.
export const earlierScreenReply = (user, update, message, lower, upper) =>
  "EXISTS(SELECT 1 FROM jobs WHERE id=" + user + "||':reply:screen' AND status='pending' "
  + "AND due BETWEEN " + lower + " AND " + upper + " AND json_extract(payload,'$.navigation')<" + update
  + " AND json_extract(payload,'$.editId')=" + message + ")";
export const screenHandoffMs = 4000;
import { t, menu, button, backToMenu, screenText, supportKeyboard, settingsKeyboard, groupsKeyboard, initialDates, selectedDate, renderPersonal, informationText, informationKeyboard, widgetGroup, widgetLabel } from "./view.js";

export { collectPersonalUpdate } from "./update.js";

export function enqueueStatement(update, now = Date.now()) {
  const awaitingText = update.action === "hw:text" || (update.action === "hw:plain" && !groupSearch(update.homeworkText));
  const expiry = update.action === "hw:text" ? "$.draft.until" : "$.draft.plainUntil";
  const activeDraft = awaitingText ? " AND EXISTS(SELECT 1 FROM settings s JOIN users u ON u.user_id=? "
    + "WHERE s.key=? AND json_extract(s.value,'$.draft.group')=u.group_id "
    + "AND json_extract(s.value,?)>? AND json_extract(s.value,'$.draft.text') IS NULL)" : "";
  // Telegram IDs and random negative app IDs are separate namespaces. Order
  // selections by admission, including two inserts in the same millisecond.
  const choosing = update.action.startsWith("group:");
  const received = choosing
    ? "MAX(?,COALESCE((SELECT MAX(received_at)+1 FROM inbox WHERE user_id=? AND status='pending'),0))" : "?";
  return ["INSERT OR IGNORE INTO inbox(update_id,user_id,payload,received_at) SELECT ?,?,?," + received + " "
    + "WHERE NOT EXISTS(SELECT 1 FROM inbox WHERE update_id=?) "
    + "AND NOT EXISTS(SELECT 1 FROM inbox WHERE status='pending' LIMIT 1 OFFSET 499) "
    + "AND NOT EXISTS(SELECT 1 FROM inbox WHERE user_id=? AND status='pending' LIMIT 1 OFFSET 4) "
    + "AND (SELECT rows FROM security_storage_counts WHERE name='inbox')<100000" + activeDraft
    + (update.deferPrivacy ? " AND COALESCE((SELECT deleting=0 FROM privacy_accounts WHERE user_id=?),"
      + "EXISTS(SELECT 1 FROM users WHERE user_id=?))"
      : update.requirePrivacy ? " AND EXISTS(SELECT 1 FROM privacy_accounts WHERE user_id=? AND deleting=0)" : ""),
  update.update_id, update.userId, JSON.stringify(update), now, ...(choosing ? [update.userId] : []), update.update_id, update.userId,
  ...(awaitingText ? [update.userId, `homework:${update.userId}`, expiry, now] : []),
  ...(update.deferPrivacy ? [update.userId, update.userId] : update.requirePrivacy ? [update.userId] : [])];
}
export const admittedUpdate = inserted => Number(inserted?.meta?.changes ?? 0) > 0;
export async function enqueuePersonalUpdate(store, update, now = Date.now()) {
  const inserted = await store.run(...enqueueStatement(update, now));
  // D1 includes the storage-counter trigger in changes (normally 2).
  // A duplicate changes no rows; trigger writes must not defer a new tap.
  return admittedUpdate(inserted);
}

export async function processPersonalInbox(store, row, now = new Date(), {
  ownerId, widgetEnabled = false, brandedMenu = false, miniAppUrl = null, syncCommands = false, inlineClient, onInbox, teacherItems, reminders = false,
} = {}) {
  const update = JSON.parse(row.payload);
  if (update.fromCard && update.action === "menu") update.messageId = null;
  const navigation = isScheduleTap(update) ? row.update_id : null;
  const inline = inlineClient && isInlineNavigation(update);
  const job = (user, kind, date, options = {}) => store.jobStatement(user, kind, date, { due: now.getTime(), ...options });
  const app = update.source === "miniapp";
  const syncMenu = !app && syncCommands && /^(?:start(?::[\d\p{L}]{1,12})?|app|settings|lang:(?:ru|en))$/u.test(update.action);
  const commandKeys = syncMenu ? PRIVATE_COMMAND_LANGUAGES.map(code => `commands-v2:${row.user_id}:${code}`) : [];
  const privacy = update.requirePrivacy;
  // An inline screen reads its independent state and claims its global send
  // slot in the lease batch, then group data in one more batch: the edit
  // waits for two D1 round trips instead of five or six.
  const cacheScreen = String(row.user_id) !== String(ownerId);
  const homeworkRead = /^(?:settings|hw(?::.*)?)$/u.test(update.action) || isScheduleTap(update);
  const prefetch = inline ? [screenStateStatement(row.user_id, update.messageId, cacheScreen),
    ...(homeworkRead ? [["SELECT value FROM settings WHERE key=?", "homework:" + row.user_id]] : []),
    ...(/^groups:/u.test(update.action) ? [["SELECT payload FROM catalog WHERE id>=''"]] : [])] : [];
  const slotAt = Date.now();
  let earlier = null, delivery = false, acquired;
  try {
  acquired = await store.lock(row.user_id, now.getTime(), async (_token, work, complete) => {
    const first = work ? work.first : await store.first("SELECT update_id FROM inbox WHERE user_id=? AND status='pending' ORDER BY received_at,update_id LIMIT 1",row.user_id);
    if (!first) return;
    if (first.update_id !== row.update_id) { earlier = first.update_id; return; }
    const readUser = () => store.user(row.user_id, { commandKeys, privacy });
    const record = work ? work.user : await readUser();
    let user = record?.user_id == null ? null : record;
    if (update.requirePrivacy && (record?.privacy_deleting || (!record?.privacy_id && !(update.deferPrivacy && user)))) {
      await store.run("UPDATE inbox SET status='rejected',payload='{}',completed_at=? WHERE update_id=?", Date.now(), row.update_id);
      return;
    }
    const activity = update.deferPrivacy ? privacyActivityStatement(row.user_id, record?.privacy_active, now.getTime()) : null;
    async function finish(statements, status = "done") {
      // Check what really survived the upserts and supersedes, including older manual work.
      const batch = [...statements, ...(activity ? [activity] : []),
        ["UPDATE inbox SET status=?,payload='{}',completed_at=COALESCE(completed_at,?) WHERE update_id=? "
          + "RETURNING EXISTS(SELECT 1 FROM jobs WHERE user_id=? AND status='pending' AND kind<>'commands' "
          + "AND json_extract(payload,'$.manual')=1) AS delivery",
        status, Date.now(), row.update_id, row.user_id]];
      const results = await complete(batch);
      delivery = Boolean(results.at(-1)?.results?.[0]?.delivery);
    }
    const reject = (status = "rejected") => finish([], status);
    const teacherPreferences = app && privacy && (update.teacherPreferences === true
      ? /^(?:lang:(?:ru|en)|toggle:(?:sound|paused))$/u.test(update.action)
      : update.teacherLanguage === true && /^lang:(ru|en)$/u.test(update.action));
    const joining = app && update.action.startsWith("group:") && privacy && miniAppUrl
      && record?.privacy_version === privacyVersion && (!user?.group_id || update.onboarding === true);
    if (app && (user?.blocked || (!user?.group_id && !teacherPreferences && !joining))) { await reject(); return; }
    if (!user?.group_id && privacy && record?.privacy_version !== privacyVersion
      && /^(group:|start:)/u.test(update.action)) { await reject(); return; }
    const quietJoin = app && update.action.startsWith("group:")
      && (user?.paused || (joining && !user?.group_id && update.appOnly === true));
    const welcomeReply = joining && !quietJoin && update.action.slice(6) !== user?.group_id;
    const findGroup = action => store.first("SELECT id FROM catalog WHERE id=?", action.slice(6));
    const firstGroup = joining && !user ? await findGroup(update.action) : null;
    if (joining && !user && !firstGroup) { await reject(); return; }
    if (!user) {
      await store.run("INSERT OR IGNORE INTO users(user_id) VALUES(?)", row.user_id);
      user = await readUser();
    }
    let homeworkState;
    if (update.action === "hw:plain" || update.action === "hw:text") {
      homeworkState = await readHomework(store, user.user_id);
      const draft = homeworkState.draft;
      if (update.action === "hw:plain" && !(draft?.plainUntil > now.getTime() && draft.group === user.group_id)) update.action = groupSearch(update.homeworkText);
      if (!update.action || (update.action.startsWith("hw:") && (!draft || draft.text))) {
        await finish([]);
        return;
      }
    }
    if (/^(rating|miniapp):/u.test(update.action)) return finish([]);
    const original = { ...user };
    const today = selectedDate([], "today", now);
    if (inline && user.group_id) {
      const date = fixedScreenDate(update.action, now);
      const range = /^week(?::|$)/u.test(update.action) ? weekRange(now) : null;
      await store.prefetch([
        ...(date ? [store.previewStatement(user.group_id, date), store.cardStatement(user, date)] : []),
        ...(/^(?:next|schedule)$/u.test(update.action) ? [store.upcomingStatement(user.group_id, today)] : []),
        ...(range ? [store.weekStatement(user.group_id, range.start, range.end)] : []),
      ]);
    }
    const upcoming = group => store.upcomingSchedules(group, today);
    const initial = async group => initialDates(await upcoming(group), now);
    // Already published dates will not fan out again for an unchanged group.
    // Catch up at subscription time only, bounded to one teaching week.
    const subscriptionCards = group => store.upcomingSchedules(group, today, 7);
    let catalog;
    const groups = async () => catalog ??= (await store.groups()).sort((a, b) =>
      Number.parseInt(a.id, 10) - Number.parseInt(b.id, 10) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const jobs = [], replies = [];
    const commandJobs = [];
    const preview = joining || (!app && update.preview === true);
    const onboarding = !user.group_id && preview && miniAppUrl;
    // The target comes only from the last successful chat picker, never from the browser.
    if (welcomeReply) {
      update.messageId = Number(/^groups:(\d+)$/u.exec(user.screen)?.[1]) || null;
      if (user.group_id) {
        const previous = await store.first("SELECT json_extract(payload,'$.editId') AS target FROM jobs "
          + "WHERE id=? AND status='pending' AND json_extract(payload,'$.welcome')=1", user.user_id + ":reply:screen");
        update.messageId = previous?.target ?? null;
      }
    }
    const mainMenu = (hideSupport = false) => menu(user, widgetEnabled, brandedMenu, miniAppUrl, hideSupport);
    const groupPicker = (items, page = 0) => groupsKeyboard(items, user, page, brandedMenu, preview ? miniAppUrl : null);
    // `after` replies wait for the timetable cards and the first pin.
    const reply = (text, keyboard = mainMenu(), editId = update.messageId ?? null, after = false) => {
      if (!app || welcomeReply) replies.push({ text, keyboard, editId, ...(after && { after: true }),
        ...(editId && action.startsWith("group:") && user.group_id && { welcome: true }) });
    };
    const titled = (icon, text) => screenText(icon, text, brandedMenu);
    const settings = async afterLesson => {
      const state = user.has_homework || (reminders && user.group_id) ? await readHomework(store, user.user_id) : null;
      const remind = reminders && user.group_id ? state?.remind !== false : undefined;
      reply(titled("settings", t(user).settingsText), settingsKeyboard(user, brandedMenu, afterLesson ?? state?.afterLesson, remind));
    };
    const menuText = () => titled("menu", t(user).menu);
    const groupText = () => titled("group", onboarding ? (user.language === "en"
      ? "<b>Choose your role in the app</b>\n\nYou can also pick a group below or type its name here"
      : "<b>Открой приложение и выбери, кто ты</b>\n\nМожно выбрать группу здесь или написать ее название в чат")
      : t(user).choose);
    const showGroups = (items, page) => {
      reply(groupText(), groupPicker(items, page));
      if (onboarding && !app) replies.at(-1).picker = true;
    };
    const missingText = () => titled("view", t(user).missing);
    let initialCards = [];
    let homework;
    const cardHomework = async through => homework === undefined ? (homework = await readCardHomework(store, user, now, through)) : homework;
    const refreshExistingCards = async (dates, verifyMessageId = null) => {
      const cards = await store.all("SELECT c.date,j.id AS pending,json_extract(j.payload,'$.album') AS album,json_extract(j.payload,'$.manual') AS manual, "
        + "json_extract(j.payload,'$.verifyMessageId') AS verifyMessageId "
        + "FROM json_each(?) d CROSS JOIN cards c ON c.user_id=? AND c.group_id=? AND c.date=d.value "
        + "LEFT JOIN jobs j ON j.id=?||c.date AND j.epoch=? AND j.status='pending' "
        + "WHERE json_extract(c.parts,'$[0].id') IS NOT NULL",
      JSON.stringify(dates), user.user_id, user.group_id, `${user.user_id}:card:`, user.epoch);
      for (const card of cards) {
        if (app && update.action === "hw:media" && update.compact) {
          // A single durable fallback for an interrupted album.
          if (!card.pending) jobs.push(job(user, "card", card.date, { priority: 0, due: now.getTime() + 120000,
            payload: { album: true, existingOnly: true } }));
        } else if (card.album) {
          jobs.push(["UPDATE jobs SET due=?,payload=json_set(payload,'$.manual',json('true'),'$.album',json('false'),'$.verifyMessageId',?) WHERE id=?",
            now.getTime(), verifyMessageId, card.pending]);
        } else if (!card.pending) jobs.push(job(user, "card", card.date, { priority: 0, payload: {
          manual: true, existingOnly: true, ...(verifyMessageId ? { verifyMessageId } : {}),
        } }));
        else if (verifyMessageId && card.verifyMessageId !== verifyMessageId)
          jobs.push(["UPDATE jobs SET priority=MIN(priority,0),payload=json_set(payload,'$.manual',json('true'),'$.verifyMessageId',?) WHERE id=?", verifyMessageId, card.pending]);
        else if (!card.manual) jobs.push(["UPDATE jobs SET priority=MIN(priority,0),payload=json_set(payload,'$.manual',json('true')) WHERE id=?", card.pending]);
      }
    };
    let repeatedSelection = false;
    let action = update.action;
    // A link from an inline card. Without a group it selects that group at once.
    // A subscriber of another group gets a one-tap choice instead of a silent
    // switch: a friend's card must not move their pin to another group.
    if (action.startsWith("start:")) {
      const linked = action.slice("start:".length);
      action = !user.group_id ? "group:" + linked : user.group_id === linked ? "start" : "search:" + linked;
      if (action === "start") update.action = "start";
    }
    if (action.startsWith("table:")) action = "preview:" + action.slice("table:".length) + ":full";
    // Only the latest navigation request should survive rapid taps
    const supersedeNavigation = ["UPDATE jobs SET status='superseded',completed_at=COALESCE(completed_at,?),"
      + "payload=CASE WHEN json_extract(payload,'$.homework')=1 THEN '{}' ELSE payload END "
      + "WHERE user_id=? AND status='pending' AND kind IN ('reply','callback')", now.getTime(), user.user_id];
    if ((!app || welcomeReply) && !action.startsWith("hw:showmedia:")) jobs.push(supersedeNavigation);
    if (action === "start" || (action === "app" && !miniAppUrl)) action = user.group_id ? "menu" : /^groups(?::\d+)?$/u.test(user.screen) ? "groups:0" : "language";
    if (onboarding && action === "menu") action = "groups:0";
    if ((action === "menu" || update.action === "start") && user.has_homework) jobs.push(discardHomeworkDraft(user.user_id));
    if (action === "remind:on" || action === "remind:off") {
      if (!user.group_id || (!app && !reminders)) { await reject(); return; }
      const state = await readHomework(store, user.user_id);
      const remind = action === "remind:on";
      if ((state.remind !== false) !== remind)
        jobs.push(store.settingStatement("homework:" + user.user_id, { ...state, remind }));
      if (!app) reply(titled("settings", t(user).settingsText), settingsKeyboard(user, brandedMenu, state.afterLesson, remind));
    } else if (action === "hw" || action.startsWith("hw:")) {
      const refreshDates = new Set();
      const view = await homeworkScreen(store, user, update, now, brandedMenu, jobs, homeworkState, refreshDates,
        preview && user.group_id && teacherItems ? () => teacherItems(user) : null);
      if (app && view.invalid) { await reject(); return; }
      if (app && view.conflict) { await reject("conflict"); return; }
      if (refreshDates.size) await refreshExistingCards([...refreshDates]);
      if (action === "hw:after:settings") await settings(view.afterLesson);
      else if (view.mediaItem !== undefined) {
        const jobId = `${user.user_id}:hwmedia:${view.mediaItem}`;
        jobs.push(["INSERT INTO jobs (id,user_id,epoch,kind,date,priority,due,payload,revision) "
          + "SELECT ?,?,?,'hwmedia',?,-2,?,'{\"manual\":true}',? "
          + "WHERE NOT EXISTS (SELECT 1 FROM jobs WHERE user_id=? AND kind='hwmedia' AND status='pending' LIMIT 1 OFFSET 4) "
          + "ON CONFLICT(id) DO UPDATE SET "
          + "epoch=excluded.epoch,due=excluded.due,payload=excluded.payload,revision=excluded.revision,status='pending',completed_at=NULL "
          + "WHERE jobs.status<>'pending'", jobId, user.user_id, user.epoch, String(view.mediaItem), now.getTime(), row.update_id, user.user_id]);
      } else if (!view.silent) reply(view.text, view.keyboard, view.editId);
    } else if (action === "app" && miniAppUrl) {
      // Telegram opens a Mini App only on a tap: a wide titled message and one blue button.
      const en = user.language === "en";
      reply(titled("app", en ? "<b>МГМК app</b>\nTimetable, homework and search in one window"
        : "<b>Приложение МГМК</b>\nРасписание, ДЗ и поиск в одном окне"),
        { inline_keyboard: [[themedButton(en ? "Open the app" : "Открыть приложение", { web_app: { url: miniAppUrl } }, "app", { branded: brandedMenu, style: "primary" })]] }, null);
    } else if (action === "language") {
      const en = user.language === "en";
      reply(titled("language", en ? "<b>Pick a language</b>" : "<b>На каком языке будем общаться?</b>"), {
        inline_keyboard: [[button("Русский", "lang:ru", { branded: brandedMenu, style: "primary" }),
          button("English", "lang:en", { branded: brandedMenu, style: "primary" })],
          ...(user.group_id ? backToMenu(user, brandedMenu).inline_keyboard : [])],
      });
    } else if (action.startsWith("lang:")) {
      user.language = action.split(":")[1];
      if (user.language !== original.language) user.epoch++;
      user.screen = user.group_id ? "menu" : "groups";
      if (!app) {
        if (user.group_id) reply(menuText());
        else showGroups(await groups());
      }
      if (user.group_id) initialCards = await initial(user.group_id);
      repeatedSelection = user.language === original.language;
    } else if (action.startsWith("groups:") || action.startsWith("search:")) {
      // A typed group search alone is not an explicit language choice.
      if (user.group_id || /^groups(?::\d+)?$/u.test(user.screen)) user.screen = "groups";
      const catalog = await groups();
      const matches = action.startsWith("search:") ? findGroups(catalog, action.slice(7)) : catalog;
      showGroups(matches, action.startsWith("groups:") ? Number(action.split(":")[1]) : 0);
    } else if (action.startsWith("group:")) {
      const group = firstGroup ?? await findGroup(action);
      if (app && !group) { await reject(); return; }
      if (!group) showGroups(await groups());
      else {
        if (user.group_id !== group.id) {
          user.group_id = group.id;
          user.epoch++;
          if (user.pin_message_id) {
            jobs.push(job(user, "unpin", String(user.pin_message_id), { priority: 0, payload: {
              messageId: user.pin_message_id, manual: true, groupChange: true,
            } }));
          }
          user.pin_message_id = null;
          user.pin_date = null;
        }
        user.screen = "menu";
        const previewWelcome = preview && !original.group_id;
        if (quietJoin) {
          user.paused = 1;
          user.next_due = null;
        }
        initialCards = quietJoin ? [] : group.id === original.group_id ? await initial(group.id) : await subscriptionCards(group.id);
        // A new group: the picker becomes a short note, then the timetable and
        // its pin arrive, and the menu comes last so it stays at the bottom.
        const fresh = group.id !== original.group_id && initialCards.length > 0;
        if (fresh) {
          const label = escapeHtml(displayGroup(group.id));
          reply(titled("group", user.language === "en" ? "<b>Group " + label + "</b>\n\nSending your timetable"
            : "<b>Группа " + label + "</b>\n\nСейчас пришлю расписание"), { inline_keyboard: [] });
        }
        if (initialCards.length) reply(menuText(), mainMenu(previewWelcome), fresh ? null : undefined, fresh);
        if (!user.support_seen) {
          if (!previewWelcome) reply(titled("support", t(user).supportText), supportKeyboard(user, brandedMenu), fresh ? null : undefined, fresh);
          user.support_seen = 1;
        }
        if (!initialCards.length) {
          const label = escapeHtml(displayGroup(group.id));
          const latest = await store.first("SELECT s.group_id FROM active_versions a LEFT JOIN snapshots s "
            + "ON s.dataset_id=a.dataset_id AND s.group_id=? WHERE a.date>='' ORDER BY a.date DESC LIMIT 1", group.id);
          const text = !latest || latest.group_id ? (user.language === "en"
            ? "<b>The next timetable isn’t out yet</b>\n\nI’ll send the card here as soon as it’s published"
            : "<b>Расписание на ближайшие дни еще не вышло</b>\n\nКогда оно появится, карточка придет сюда автоматически")
            : user.language === "en"
            ? "<b>Group " + label + " isn’t in the latest timetables</b>\n\nI’ll send the card here when your group appears"
            : "<b>Группы " + label + " нет в последних расписаниях</b>\n\nКак только группа появится в расписании, сюда придет карточка";
          reply(titled("view", text), mainMenu(previewWelcome));
        }
        repeatedSelection = group.id === original.group_id;
      }
    } else if (action === "pause") { user.paused = 1; user.next_due = null; await settings();
    } else if (action.startsWith("toggle:")) {
      const key = action.split(":")[1]; user[key] = user[key] ? 0 : 1;
      if (key === 'auto_pin') {
        jobs.push(["INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", 'auto-pin:'+user.user_id, JSON.stringify(Boolean(user.auto_pin))]);
        if (!user.auto_pin && user.pin_message_id) {
          jobs.push(job(user,'unpin',String(user.pin_message_id),{priority:0,payload:{messageId:user.pin_message_id,manual:true}}));
          user.pin_message_id=null;
          user.pin_date=null;
        } else if (user.auto_pin) {
          jobs.push(job(user, "pin", "", { priority: 1, payload: { manual: true } }));
        }
      }
      if (key === "paused") {
        user.epoch++; user.next_due = null;
        if (!user.paused && teacherPreferences && !user.group_id && record.privacy_version === privacyVersion)
          user.next_due = now.getTime();
        if (!user.paused && user.group_id && user.auto_pin && user.pin_message_id) user.next_due = now.getTime();
        if (!user.paused && user.group_id) for (const s of await subscriptionCards(user.group_id)) jobs.push(job(user, "card", s.date, { priority: 0, payload: { manual: true } }));
      }
      if (!teacherPreferences) await settings();
    } else if (action === "settings") await settings();
    else if (action === "help") reply(titled("help", t(user).helpText), backToMenu(user, brandedMenu));
    else if (action === "feedback" || action === "privacy") reply(titled(action, informationText(user, action)), informationKeyboard(user, brandedMenu));
    else if (action.startsWith("updates:")) {
      const page = releasePage(user, action.slice("updates:".length), brandedMenu);
      reply(page.text, page.keyboard);
    } else if (action === "support") reply(titled("support", t(user).supportText), supportKeyboard(user, brandedMenu));
    else if (action === "donate") replies.push({
      supportDetails: true, branded: brandedMenu, keyboard: { inline_keyboard: [[button(t(user).back, "support", { branded: brandedMenu })]] }, editId: update.messageId ?? null,
    });
    else if (action === "later") reply(titled("menu", t(user).closed), mainMenu(), update.messageId);
    else if (/^diagnostics(?::[1-9]\d{0,4})?$/u.test(action)) {
      // Delivery checks the owner again before loading votes.
      if (String(user.user_id) === String(ownerId)) jobs.push(job(user, "diagnostics", String(row.update_id), { priority: 0, payload: { manual: true, page: Number(action.split(":")[1] ?? 1) } }));
    } else if (action === "widget" || action.startsWith("widget:")) {
      if (user.group_id === widgetGroup) {
        const w = t(user);
        if (!widgetEnabled) {
          reply(user.language === "en"
            ? "Telegram has paused HTML widgets for regular bots. You can still open the text timetable below."
            : "Telegram приостановил HTML-виджеты для обычных ботов. Расписание можно открыть кнопками ниже.");
        } else if (action === "widget") {
          reply(widgetLabel(user), { inline_keyboard: [
            [button(w.today, "widget:today"), button(w.tomorrow, "widget:tomorrow")],
            [button(w.next, "widget:next")], [button(w.back, "menu")],
          ] });
        } else {
          const target = action.slice("widget:".length);
          const date = /^\d{4}-\d{2}-\d{2}$/u.test(target) ? target
            : selectedDate(target === "next" ? await upcoming(widgetGroup) : [], target, now);
          replies.push({ widgetDate: date, widgetSchedule: await store.schedule(widgetGroup, date), editId: null });
        }
      }
    } else if (action.startsWith("view:")) {
      const [, date, mode] = action.split(":");
      const card = user.group_id && await store.card(user, date);
      if (card?.parts[0]?.id === update.messageId) {
        if (card.mode !== mode) jobs.push(["UPDATE cards SET mode=? WHERE user_id=? AND group_id=? AND date=?", mode, user.user_id, user.group_id, date]);
        jobs.push(job(user, "card", date, { priority: 0, payload: { manual: true, history: true } }));
      }
    } else if (action === "week" || action.startsWith("week:")) {
      if (!user.group_id) showGroups(await groups());
      else {
        const range = weekRange(now);
        const week = await store.weekSchedules(user.group_id, range.start, range.end);
        replies.push({ ...weekPage(week, user, range, brandedMenu, action.split(":")[1]), editId: update.messageId ?? null });
      }
    } else if (["today", "tomorrow", "next", "schedule"].includes(action) || action.startsWith("preview:") || action.startsWith("widget-text:")) {
      if (!user.group_id) showGroups(await groups());
      else {
        const fromWidget = action.startsWith("widget-text:");
        if (fromWidget) action = `preview:${action.slice("widget-text:".length)}:full`;
        const fixedDate = action.startsWith("preview:") ? action.split(":")[1]
          : ["today", "tomorrow"].includes(action) ? selectedDate([], action, now) : null;
        const date = fixedDate ?? selectedDate(await upcoming(user.group_id), action, now);
        if (inline && !fixedDate) await store.prefetch([store.previewStatement(user.group_id, date), store.cardStatement(user, date)]);
        const schedules = await store.previewSchedules(user.group_id, date);
        if (!schedules.some(s => s.date === date)) reply(missingText(), mainMenu(), fromWidget ? null : update.messageId);
        else {
          const schedule = schedules.find(s => s.date === date);
          const pinned = brandedMenu && user.auto_pin && !user.paused && user.pin_message_id && user.pin_date === date;
          const card = pinned || hasLessonSummary(schedule) ? await store.card(user, date) : null;
          const lessonChanges = lessonDetailsChanges(schedule, card);
          const base = renderPersonal(schedule, user, { now, branded: brandedMenu, lessonChanges,
            mode: action.startsWith("preview:") ? action.split(":")[2] : "compact" });
          const assignments = await cardHomework(schedule.date);
          const rendered = homeworkOnCard(base, schedule, user, assignments, brandedMenu);
          if (pinned && card?.parts[0]?.id === user.pin_message_id) {
            const fresh = renderPersonal(schedule, user, { now, branded: brandedMenu, mode: card.mode, lessonChanges });
            const expected = homeworkOnCard(fresh, schedule, user, assignments, brandedMenu);
            const verifyMessageId = card.parts[0].themeAccepted === true ? null : user.pin_message_id;
            if (expected.parts.length <= card.parts.length && (verifyMessageId || expected.parts.some((text, i) =>
              card.parts[i]?.id && card.parts[i].hash !== screenHash(text, i ? undefined : expected.keyboard))))
              await refreshExistingCards([date], verifyMessageId);
          }
          const keyboard = structuredClone(rendered.keyboard);
          for (const row of keyboard.inline_keyboard) for (const item of row) {
            if (!item.callback_data) continue;
            const target = item.callback_data.slice("personal:".length).replace(/^view:/u, "preview:").replace(/^menu:card$/u, "menu");
            Object.assign(item, button(item.text, target, { branded: brandedMenu, style: item.style }));
          }
          if (widgetEnabled && user.group_id === widgetGroup) keyboard.inline_keyboard.splice(-1, 0, [button(widgetLabel(user), `widget:${date}`)]);
          // A preview is one navigable screen, independent of automatic cards.
          // Paging needs no extra sends, receipts or persisted message IDs.
          const page = Math.max(0, Math.min(Number(action.split(":")[3]) || 0, rendered.parts.length - 1));
          if (rendered.parts.length > 1) {
            const mode = action.startsWith("preview:") ? action.split(":")[2] : "compact";
            const pages = [];
            if (page > 0) pages.push(button("◀️", `preview:${date}:${mode}:${page - 1}`));
            if (page + 1 < rendered.parts.length) pages.push(button("▶️", `preview:${date}:${mode}:${page + 1}`));
            keyboard.inline_keyboard.unshift(pages);
          }
          const days = publishedDayButtons(schedules, date, user, brandedMenu);
          if (days.length) keyboard.inline_keyboard.splice(-1, 0, days);
          reply(rendered.parts[page], keyboard, fromWidget ? null : update.messageId);
          if (rendered !== base) replies.at(-1).homework = true;
        }
      }
    } else reply(menuText());
    // Returning from a block re-enables delivery, but pause remains a choice.
    if (app && !welcomeReply) { user.screen = original.screen; user.support_seen = original.support_seen; }
    else user.blocked = 0;
    if (syncMenu) {
      const markers = JSON.parse(user.command_markers);
      for (const [index, code] of PRIVATE_COMMAND_LANGUAGES.entries()) {
        const version = privateCommandsVersion(code || user.language, Boolean(miniAppUrl), String(user.user_id) === String(ownerId));
        if (markers[commandKeys[index]] === version) continue;
        const command = job(user, "commands", code, { priority: 5, payload: { version } });
        command[0] = command[0].replace("VALUES(?,?,?,?,?,?,?,?)", "SELECT * FROM (VALUES(?,?,?,?,?,?,?,?)) "
          + "WHERE NOT EXISTS(SELECT 1 FROM jobs WHERE id=? AND status='pending' AND epoch=? AND json_extract(payload,'$.version')=?)");
        command.push(command[1], user.epoch, version);
        commandJobs.push(command);
      }
    }
    const starting = update.action === "start" && user.group_id;
    if (starting) {
      const upcomingCards = await subscriptionCards(user.group_id);
      initialCards = initialDates(upcomingCards, now);
      // Only recover later dates if their first delivery was actually refused.
      if (!user.paused && upcomingCards.length > initialCards.length) {
        const failed = await store.all("SELECT date FROM jobs WHERE id>=? AND id<? AND epoch=? "
          + "AND (status='failed' OR (status='cancelled' AND json_extract(payload,'$.needsChatStart')=1)) LIMIT 7",
          user.user_id + ":card:" + today, user.user_id + ":card;", user.epoch);
        initialCards.push(...upcomingCards.filter(s => !initialCards.includes(s) && failed.some(r => r.date === s.date)));
      }
      if (user.auto_pin && !user.paused && user.pin_message_id && user.next_due == null)
        user.next_due = now.getTime();
      if (user.auto_pin && !user.paused && user.pin_message_id && initialCards.some(s => s.date === user.pin_date))
        jobs.push(job(user, "pin", "", { priority: 1, payload: { manual: true, verify: true } }));
    }
    if (initialCards.length) {
      for (const s of initialCards) {
        // An explicit /start can repair a deleted pin or a card overwritten by
        // an older bot version, even when the saved render hash still matches.
        const verifyMessageId = starting && user.pin_date === s.date ? user.pin_message_id : null;
        // Keep the first selected card on the normal path to reconcile pins and deadlines.
        const needsFirstPin = user.auto_pin && !user.paused && !user.pin_message_id && s === initialCards[0];
        const canSkip = !needsFirstPin && (starting || (repeatedSelection && s !== initialCards[0]));
        if (canSkip && !verifyMessageId && !original.blocked && original.next_due > now.getTime()) {
          const card = await store.card(user, s.date);
          if (card?.schedule_hash === s.hash && card.schedule_payload === JSON.stringify(s)) {
            const base = renderPersonal(s, user, { now, branded: brandedMenu, mode: card.mode, lessonChanges: lessonDetailsChanges(s, card) });
            const rendered = homeworkOnCard(base, s, user, await cardHomework(initialCards.at(-1).date), brandedMenu);
            const count = Math.max(rendered.parts.length, card.parts.length);
            const current = Array.from({ length: count }, (_, index) => card.parts[index]?.id
              && card.parts[index].hash === screenHash(rendered.parts[index] ?? t(user).emptyPart, index ? undefined : rendered.keyboard));
            if (current.every(Boolean) && (starting || !await store.first(
              "SELECT 1 FROM jobs WHERE id=? AND status='pending'", `${user.user_id}:card:${s.date}`
            ))) continue;
          }
        }
        jobs.push(job(user, "card", s.date, { priority: 0, payload: starting ? { manual: true, verifyMessageId,
          ...(!app && !user.paused && row.update_id > 0 && { chatStartAt: row.received_at ?? now.getTime() }) } : { manual: true } }));
      }
    }
    const picker = replies.find(item => item.picker);
    if (picker?.editId) user.screen = "groups:" + picker.editId;
    const keys = ["language", "group_id", "epoch", "screen", "sound", "changes", "pin", "paused", "blocked", "support_seen", "pin_message_id", "pin_date", "next_due"];
    const changed = keys.filter(key => user[key] !== original[key]);
    // Only skip a proven standalone screen, using its durable successful receipt.
    // User/card/source state is freshly read under the same lock as delivery.
    // Supersede older navigation even when this latest tap needs no new job.
    const only = replies.length === 1 ? replies[0] : null;
    const canSkip = only && !only.supportDetails && update.acknowledged && !changed.length && jobs.length === 1 && cacheScreen;
    const canInline = inline && only && !only.supportDetails && !only.texts;
    let unchanged = false, retryAt, replace = false, claimedAt, textOnly = false;
    const receipts = [];
    if (only?.editId && (canSkip || canInline)) {
      const saved = await readScreenState(store, user, only.editId, cacheScreen);
      unchanged = !saved.timetable && saved.hash === screenHash(richScreen(only.richHtml) ?? only.text, only.keyboard);
      if (!saved.timetable && canInline && !unchanged) {
        const result = await editInlineScreen(store, inlineClient, user, only, work?.slotAt, slotAt);
        ({ claimedAt, retryAt } = result);
        textOnly = result.rich === false && Boolean(only.richHtml);
        if (result.done) {
          unchanged = true;
          if (cacheScreen) receipts.push(store.settingStatement(`screen-v1:${user.user_id}:${only.editId}`,
            screenHash((result.rich && richScreen(only.richHtml)) || only.text, only.keyboard)));
        } else if (result.blocked) {
          unchanged = true;
          if (changed.includes("blocked")) changed.splice(changed.indexOf("blocked"), 1);
        } else if (result.failed) replace = true;
      }
    }
    if (!unchanged) {
      const screenId = `${user.user_id}:reply:screen`;
      if (replies.some(payload => payload.editId)) {
        // Replace the screen in one write instead of closing and reopening it.
        supersedeNavigation[0] += " AND id<>?";
        supersedeNavigation.push(screenId);
      }
      for (const [index, payload] of replies.entries()) jobs.push(job(user, "reply", payload.editId && !action.startsWith("hw:edit:") ? "screen" : `${row.update_id}:${index}`, {
        // Cards are 0 and the first pin 1, so 2 lands below both. Delivery
        // also holds an `after` reply until no card or pin is pending.
        priority: payload.after ? 2 : -2, replacePending: Boolean(payload.editId), ...(retryAt && { due: retryAt }),
        payload: { ...payload, ...(payload.after && { queuedAt: now.getTime() }), ...(replace && { editId: null }), ...(textOnly && { richHtml: null }),
          manual: true, ...(navigation != null && { navigation }),
          ...(action === "hw" || action.startsWith("hw:") ? { homework: true } : {}) },
      }));
    }
    // Insert after superseding older navigation jobs. Keep the visible reply
    // first; the transient acknowledgement must not delay the screen edit.
    if (update.callbackId && !update.acknowledged) jobs.push(job(user, "callback", String(row.update_id), { priority: -1, payload: { callbackId: update.callbackId, manual: true } }));
    if (claimedAt != null) {
      user.last_api_at = claimedAt;
      changed.push("last_api_at");
    }
    await finish([...(changed.length ? [[`UPDATE users SET ${changed.map(k => `${k}=?`).join(",")} WHERE user_id=?`, ...changed.map(k => user[k]), user.user_id]] : []),
      ...jobs, ...commandJobs, ...receipts]);
  }, { onInbox: inline && onInbox ? id => { if (id !== row.update_id) onInbox(id); } : undefined,
    inboxWork: { commandKeys, privacy, prefetch,
      slot: inline && update.messageId ? guard => telegramSlotStatement(slotAt, guard) : undefined },
    admit: navigation == null ? undefined : ["NOT " + earlierScreenReply("?", "?", "?", "?", "?"),
    row.user_id, now.getTime() - screenHandoffMs, now.getTime(), row.update_id, update.messageId] });
  } finally { store.primed?.clear(); }
  return earlier !== null ? { earlier } : acquired ? { delivery } : false;
}
