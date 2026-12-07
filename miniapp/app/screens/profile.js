import { state, words, motionLevel, saveMotion, toggleDemo, demoMode, haptic, webApp } from "../model.js";
import { Card, LargeTitle, ListRow, make, SectionHeader, Segmented, button, icon, locked, showToast, confirmAction } from "../ui.js";
import { back, invalidateRoot, push } from "../nav.js";
import { act, eraseAccount } from "../app.js";
import { groupPicker } from "./find.js";
import { AUTHOR_CONTACT, legal, legalWords } from "../legal.js";

// The author is written to in Telegram itself, as with the bot's "Написать автору".
const writeAuthor = () => {
  const url = "https://t.me/" + AUTHOR_CONTACT;
  if (webApp?.openTelegramLink) webApp.openTelegramLink(url);
  else if (webApp?.openLink) webApp.openLink(url);
  else location.assign(url);
};

function BackButton() {
  const el = button(null, "back", back);
  el.append(icon("back"), make("span", words().back));
  return el;
}

// Profile keeps who you are (the group) and the documents; everything that
// changes how the bot and the app behave lives in Settings.
export function profile(parent) {
  const w = words(), settings = state.data.settings;
  const group = locked(ListRow(w.group, groupPicker, state.data.group.label));
  if (!settings) group.disabled = true;
  parent.append(LargeTitle(w.profile), Card(group, ...(settings ? [ListRow(w.settings, () => push(settingsScreen))] : [])));
  parent.append(SectionHeader(w.about), Card(ListRow(w.contact, writeAuthor, w.contactHint),
    ...["privacy", "terms"].map(kind => ListRow(legal(state.lang, kind).title, () => push(view => legalScreen(view, kind))))));
  parent.append(Footnote());
}

function settingsScreen(parent) {
  const w = words(), settings = state.data.settings;
  parent.append(BackButton(), LargeTitle(w.settings));
  if (!settings) return;
  const switches = Card();
  for (const [name, key] of [["sound","sound"],["changes","changes"],["autoPin","auto_pin"],["paused","paused"]]) {
    const row = locked(button(null, "toggle", () => {
      // The switch moves at once; a failed save redraws it from the server state.
      row.setAttribute("aria-checked", String(row.getAttribute("aria-checked") !== "true"));
      haptic("select");
      void act({ action: "toggle:" + key }, null, { background: true });
    }));
    row.setAttribute("role", "switch"); row.setAttribute("aria-checked", String(settings[name]));
    row.append(make("span", w[name]), make("i", null, "switch")); switches.append(row);
  }
  const modes = [["keep",w.keep],["done",w.markDoneMode],["delete",w.deleteMode]];
  const after = Card(make("p", w.afterLesson, "card-label"),
    Segmented(modes, settings.afterLesson, mode => act({ action: "hw:after:" + mode }, null, { background: true })));
  const motion = Card(make("p", w.motion, "card-label"),
    Segmented([["off",w.motionOff],["on",w.motionOn],["rich",w.motionRich]], motionLevel(), value => { saveMotion(value); haptic("select"); }),
    make("p", w.motionHint, "card-note"));
  parent.append(SectionHeader(w.notifications), switches, SectionHeader(w.homework), after, SectionHeader(w.app),
    Card(make("p", w.language, "card-label"), Segmented([["ru","Русский"],["en","English"]], settings.language, v => act({ action: "lang:" + v }))),
    motion);
  if (state.data.privacy) {
    const copy = legalWords(state.lang);
    const erase = locked(ListRow(copy.remove, async () => {
      if (await confirmAction(copy.confirm, copy.remove)) await eraseAccount();
    }));
    erase.classList.add("delete-data-row");
    parent.append(Card(erase));
  }
}

function withMention(parent, text) {
  const mention = "@" + AUTHOR_CONTACT, at = text.indexOf(mention);
  if (at < 0) parent.append(text);
  else parent.append(text.slice(0, at), button(mention, "inline-link", writeAuthor), text.slice(at + mention.length));
  return parent;
}
// "What — why": the what reads first, the why is a quiet second line.
function DocLine(line, split = false) {
  const p = make("p", null, "doc-line"), dash = split ? line.indexOf(" — ") : -1;
  if (dash < 0) return withMention(p, line);
  p.append(withMention(make("b"), line.slice(0, dash)), withMention(make("small"), line.slice(dash + 3)));
  return p;
}

function legalScreen(parent, kind) {
  parent.append(BackButton());
  renderLegal(parent, kind);
}

const legalIcons = { privacy: ["data", "globe", "trash"], terms: ["doc"] };
export function renderLegal(parent, kind) {
  const text = legal(state.lang, kind), mark = make("div", null, "legal-mark");
  mark.append(icon(kind === "privacy" ? "shield" : "doc"));
  parent.append(mark, LargeTitle(text.title, null, text.updated));
  text.sections.forEach(([heading, lines], index) => {
    if (heading) {
      const title = SectionHeader(heading);
      title.classList.add("legal-title");
      title.prepend(icon(legalIcons[kind]?.[index] ?? "doc", "icon section-icon"));
      parent.append(title);
    }
    const card = Card(...lines.map(line => DocLine(line, kind === "privacy")));
    card.classList.add("legal-card");
    parent.append(card);
  });
}

// Five taps on the footnote switch the owner's local test schedule.
// In that mode the footnote also shows how long the last request took.
function Footnote() {
  const w = words(), timing = demoMode() && state.timing;
  const footnote = button(null, "footnote");
  footnote.append(make("span", state.lang === "en" ? "МГМК · Timetable" : "МГМК · Расписание"));
  if (timing) footnote.append(make("small", timing.route + " · " + timing.total + " ms" + (timing.server ? " · " + timing.server : ""), "timing"));
  let taps = 0, reset;
  footnote.addEventListener("click", () => {
    clearTimeout(reset); reset = setTimeout(() => { taps = 0; }, 1500);
    if (++taps < 5) return;
    taps = 0;
    const on = toggleDemo();
    haptic("success"); invalidateRoot("schedule");
    showToast(on ? w.demoOn : w.demoOff);
  });
  return footnote;
}
