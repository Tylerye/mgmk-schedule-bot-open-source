import { state, words, motionLevel, saveMotion, toggleDemo, haptic } from "../model.js";
import { Card, LargeTitle, ListRow, make, SectionHeader, Segmented, button, locked, showToast } from "../ui.js";
import { invalidateRoot, redraw } from "../nav.js";
import { act } from "../app.js";
import { groupPicker } from "./find.js";

export function profile(parent) {
  const w = words(), settings = state.data.settings;
  const group = locked(ListRow(w.group, groupPicker, state.data.group.label));
  parent.append(LargeTitle(w.profile), SectionHeader(w.study), Card(group));
  if (!settings) { group.disabled = true; return; }
  const modes = [["keep",w.keep],["done",w.markDoneMode],["delete",w.deleteMode]];
  const after = Card(make("p", w.afterLesson, "card-label"), Segmented(modes, settings.afterLesson, mode => act({action:"hw:after:" + mode})));
  parent.append(after);
  const switches = Card();
  for (const [name,key] of [["sound","sound"],["changes","changes"],["autoPin","auto_pin"],["paused","paused"]]) {
    const row = locked(button(null,"toggle",() => act({action:"toggle:" + key})));
    row.setAttribute("role","switch"); row.setAttribute("aria-checked",String(settings[name]));
    row.append(make("span",w[name]),make("i",null,"switch")); switches.append(row);
  }
  const motion = Card(make("p", w.motion, "card-label"),
    Segmented([["off",w.motionOff],["on",w.motionOn],["rich",w.motionRich]], motionLevel(), value => { saveMotion(value); haptic("select"); redraw(); }),
    make("p", w.motionHint, "card-note"));
  // Five taps on the footnote switch the owner's test mode (an endless class).
  let taps = 0, reset;
  const footnote = button(state.lang === "en" ? "МГМК · Timetable" : "МГМК · Расписание", "footnote", () => {
    clearTimeout(reset); reset = setTimeout(() => { taps = 0; }, 1500);
    if (++taps < 5) return;
    taps = 0;
    const on = toggleDemo();
    haptic("success"); invalidateRoot("schedule");
    showToast(on ? w.demoOn : w.demoOff);
  });
  parent.append(SectionHeader(w.notifications), switches, SectionHeader(w.app),
    Card(make("p", w.language, "card-label"), Segmented([["ru","Русский"],["en","English"]],settings.language,v => act({action:"lang:" + v}))),
    motion, footnote);
}
