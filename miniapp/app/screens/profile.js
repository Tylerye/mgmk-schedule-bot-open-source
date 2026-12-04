import { state, words } from "../model.js";
import { button, Card, LargeTitle, make, SectionHeader, Segmented, locked } from "../ui.js";
import { act } from "../app.js";
import { groupPicker } from "./find.js";

export function profile(parent) {
  const w = words(), settings = state.data.settings;
  const group = locked(button(null,"list-row",groupPicker));
  group.append(make("span",w.group), make("b",state.data.group.label + " ›"));
  parent.append(LargeTitle(w.profile),SectionHeader(w.study),Card(group));
  if (!settings) { group.disabled = true; return; }
  const modes = [["keep",w.keep],["done",w.markDoneMode],["delete",w.deleteMode]];
  parent.append(Card(make("b",w.afterLesson),Segmented(modes,settings.afterLesson,mode => act({action:"hw:after:" + mode}))));
  const switches = Card();
  for (const [name,key] of [["sound","sound"],["changes","changes"],["autoPin","auto_pin"],["paused","paused"]]) {
    const row = locked(button(null,"toggle",() => act({action:"toggle:" + key})));
    row.setAttribute("role","switch"); row.setAttribute("aria-checked",String(settings[name]));
    row.append(make("span",w[name]),make("i",null,"switch")); switches.append(row);
  }
  parent.append(SectionHeader(w.notifications),switches,SectionHeader(w.app),
    Card(make("b",w.language),Segmented([["ru","Русский"],["en","English"]],settings.language,v => act({action:"lang:" + v}))),
    SectionHeader(w.about),Card(make("p",state.lang === "en" ? "МГМК · Timetable" : "МГМК · Расписание")));
}
