import { state, webApp, words } from "../model.js";
import { make, button, icon } from "../ui.js";
import { releaseHistory } from "./profile.js";
import { invalidateRoot, push, switchTab } from "../nav.js";
import { DayPager } from "./day.js";
import { teacherMode, teacherSchedule, ThemeButton } from "../preview.js";
const cursor = {};
export function followNewDay(previous) {
  if (cursor.date === previous) cursor.date = null;
  invalidateRoot("schedule");
}
// Keep the banner through redraws, but mark it on display even without a tap.
const releaseKey = "mgmk.release.v3.1." + (webApp?.initDataUnsafe?.user?.id ?? "");
let showRelease;
function releaseNotice() {
  if (showRelease === undefined) {
    try {
      showRelease = !localStorage.getItem(releaseKey);
      if (showRelease) localStorage.setItem(releaseKey, "1");
    } catch { showRelease = true; }
  }
  if (!showRelease) return null;
  const en = state.lang === "en", box = make("aside", null, "idea-notice");
  const mark = make("span", null, "idea-notice-mark"), text = make("div", null, "idea-notice-text");
  mark.append(icon("star"));
  text.append(make("strong", "V3.1"), make("p", en
    ? "Share a timetable in any chat with @MGMK_app and hide past classes in Settings"
    : "Делись расписанием в любом чате через @MGMK_app и сворачивай прошедшие пары в настройках"));
  const dismiss = () => { showRelease = false; box.remove(); };
  const open = button(en ? "What’s new" : "Что нового", "primary idea-notice-go", () => {
    dismiss();
    switchTab("profile", { root: true, then: () => push(releaseHistory) });
  });
  const close = button(null, "idea-notice-close", dismiss);
  close.setAttribute("aria-label", words().close);
  close.append(icon("close"));
  box.append(mark, text, open, close);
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
  const notice = releaseNotice();
  if (notice) parent.append(notice);
  if (teacherMode()) { teacherSchedule(parent); return; }
  parent.append(DayPager(state.data.week.days, cursor, { own: true, ...(state.data.preview && { action: HeadTools }) }));
}
