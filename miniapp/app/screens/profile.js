import { person, state, words } from "../model.js";
import { button, Card, LargeTitle, make, SectionHeader, Segmented, locked } from "../ui.js";
import { act } from "../app.js";
import { groupPicker } from "./find.js";
import { invalidateRoot, Sheet } from "../nav.js";
import { groupSplits, readSplit, resolveSplit, saveSplit } from "../subgroups.js";
import { SplitOptions } from "./day.js";

function subgroupSettings() {
  const w = words(), group = state.data.group.id;
  Sheet(w.splits, parent => {
    const content = make("div");
    function paint() {
      content.replaceChildren();
      const days = [...state.data.week.days, ...(state.data.previousStudyDay ? [state.data.previousStudyDay] : [])];
      for (const split of groupSplits(days)) {
        const choice = readSplit(group, split.family), current = resolveSplit(split, choice);
        const title = [...new Set(split.variants.map(v => v.subject))].join(" / ");
        const details = make("details");
        details.append(make("summary", [title, current ? person(current.teacher) : choice?.all ? w.allSplits : choice?.teacher].filter(Boolean).join(" · ")));
        function choose(variant) {
          saveSplit(group, split.family, variant);
          invalidateRoot("schedule"); invalidateRoot("study"); invalidateRoot("find");
          paint();
        }
        details.append(SplitOptions(split, choose));
        if (choice) details.append(button(w.resetSplit, "link", () => choose(null)));
        content.append(details);
      }
      if (!content.childElementCount) content.append(make("p", w.none));
    }
    paint(); parent.append(content);
  });
}

export function profile(parent) {
  const w = words(), settings = state.data.settings;
  const group = locked(button(null,"list-row",groupPicker));
  group.append(make("span",w.group), make("b",state.data.group.label + " ›"));
  parent.append(LargeTitle(w.profile),SectionHeader(w.study),Card(group, button(w.splits + " ›", "list-row", subgroupSettings)));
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
