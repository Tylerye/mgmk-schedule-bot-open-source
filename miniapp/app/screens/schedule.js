import { state, webApp, words } from "../model.js";
import { make, locked, button, icon } from "../ui.js";
import { settingsScreen } from "./profile.js";
import { invalidateRoot, push, switchTab } from "../nav.js";
import { DayPager } from "./day.js";
import { IdeasNotice } from "./ideas.js";
import { teacherMode, teacherSchedule, ThemeButton } from "../preview.js";
const cursor = {};
const noticeKey = "homework_reminder_v1";
const localKey = noticeKey + "." + webApp?.initDataUnsafe?.user?.id;
let dismissed = false, lookup;

function reminderNotice() {
  if (dismissed || typeof state.data.settings?.remind !== "boolean") return null;
  try { if (localStorage.getItem(localKey)) return null; } catch { /* Storage may be disabled. */ }
  const w = words(), box = make("aside", null, "idea-notice"), text = make("div", null, "idea-notice-text");
  const mark = make("span", null, "idea-notice-mark");
  mark.append(icon("clock"));
  text.append(make("strong", w.remindTitle), ...w.remindIntro.split("\n").map(line => make("p", line)));
  const cloud = webApp?.isVersionAtLeast?.("6.9") && webApp.CloudStorage;
  function dismiss(remote = false) {
    dismissed = true;
    box.remove();
    try { localStorage.setItem(localKey, "1"); } catch { /* Keep session state. */ }
    if (cloud && !remote) {
      try { cloud.setItem(noticeKey, "1", () => {}); } catch { /* Local fallback. */ }
    }
  }
  const open = locked(button(w.settings, "primary idea-notice-go", () => {
    dismiss();
    switchTab("profile", { root: true, then: () => push(settingsScreen) });
  }));
  const close = button(null, "idea-notice-close", () => dismiss());
  close.setAttribute("aria-label", w.close);
  close.append(icon("close"));
  box.append(mark, text, open, close);
  // Telegram syncs the dismissal across devices. Do not block the timetable.
  if (cloud) {
    box.hidden = true;
    lookup ??= new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), 1500);
      cloud.getItem(noticeKey, (error, value) => { clearTimeout(timer); resolve(!error && value === "1"); });
    }).catch(() => false);
    lookup.then(seen => { if (seen || dismissed) dismiss(true); else box.hidden = false; });
  }
  return box;
}
export function followNewDay(previous) {
  if (cursor.date === previous) cursor.date = null;
  invalidateRoot("schedule");
}
// Preview: one card about what changed. Once closed or opened it never comes
// back: the mark is kept on the device and in Telegram's cloud storage, so a
// WebView that loses its local storage still remembers it.
const previewSeenKey = "mgmk.preview.seen", previewCloudKey = "preview_seen_v1";
let previewDismissed = false, previewLookup;
function PreviewNotice() {
  if (!state.data.preview || previewDismissed) return null;
  try { if (localStorage.getItem(previewSeenKey)) return null; } catch { return null; }
  const en = state.lang === "en", box = make("aside", null, "idea-notice preview-notice"), text = make("div", null, "idea-notice-text");
  const mark = make("span", null, "idea-notice-mark");
  mark.append(icon("star"));
  text.append(make("strong", en ? "Lots of new things" : "Много нового"),
    make("p", en ? "Theme, snow, pictures in the Now card, your own tabs and Done in Study" : "Тема, снег, картинки в карточке, свои вкладки и «Готово» в учебе"));
  const cloud = webApp?.isVersionAtLeast?.("6.9") && webApp.CloudStorage;
  const dismiss = (remote = false) => {
    previewDismissed = true;
    try { localStorage.setItem(previewSeenKey, "1"); } catch { /* Session flag still holds. */ }
    if (cloud && !remote) { try { cloud.setItem(previewCloudKey, "1", () => {}); } catch { /* Local mark only. */ } }
    box.remove();
  };
  const open = button(en ? "Look" : "Посмотреть", "primary idea-notice-go", () => { dismiss(); switchTab("profile", { root: true, then: () => push(settingsScreen) }); });
  const close = button(null, "idea-notice-close", () => dismiss());
  close.setAttribute("aria-label", words().close);
  close.append(icon("close"));
  box.append(mark, text, open, close);
  if (cloud) {
    box.hidden = true;
    previewLookup ??= new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), 1500);
      cloud.getItem(previewCloudKey, (error, value) => { clearTimeout(timer); resolve(!error && value === "1"); });
    }).catch(() => false);
    previewLookup.then(seen => { if (seen || previewDismissed) dismiss(true); else box.hidden = false; });
  }
  return box;
}
function HeadTools() {
  const box = make("div", null, "head-tools");
  if (state.data.group?.label) box.append(make("span", state.data.group.label, "group-chip"));
  box.append(ThemeButton());
  return box;
}
export function schedule(parent) {
  if (cursor.group !== state.data.group.id) { cursor.group = state.data.group.id; cursor.date = null; }
  if (teacherMode()) { teacherSchedule(parent); return; }
  const notice = PreviewNotice() ?? reminderNotice() ?? IdeasNotice();
  if (notice) parent.append(notice);
  parent.append(DayPager(state.data.week.days, cursor, { own: true, ...(state.data.preview && { action: HeadTools }) }));
}
