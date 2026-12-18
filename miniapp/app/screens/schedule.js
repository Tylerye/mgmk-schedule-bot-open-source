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
  if (state.data.chatStartNeeded && !teacherMode()) {
    const en = state.lang === "en";
    const box = make("section", null, "card");
    const link = make("a", en ? "Start bot" : "Запустить бота", "link");
    link.href = "https://t.me/MGMK_app?start=delivery";
    link.addEventListener("click", event => {
      if (webApp?.openTelegramLink) { event.preventDefault(); webApp.openTelegramLink(link.href); }
    });
    box.append(make("p", en ? "Telegram refused the timetable. Tap Start in the chat or send /start."
      : "Расписание не пришло в чат. Нажми «Запустить» в Telegram или отправь боту /start"), link);
    parent.append(box);
  }
  const notice = releaseNotice();
  if (notice) parent.append(notice);
  if (teacherMode()) { teacherSchedule(parent); return; }
  parent.append(DayPager(state.data.week.days, cursor, { own: true, ...(state.data.preview && { action: HeadTools }) }));
}
