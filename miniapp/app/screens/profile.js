import { launchSummary } from "../start.js";
import { state, words, motionLevel, saveMotion, haptic, webApp } from "../model.js";
import { Card, LargeTitle, ListRow, make, SectionHeader, Segmented, button, icon, locked, confirmAction } from "../ui.js";
import { back, push } from "../nav.js";
import { act, eraseAccount } from "../app.js";
import { groupPicker } from "./find.js";
import { AUTHOR_CONTACT, legal, legalWords } from "../legal.js";
import { ideasScreen } from "./ideas.js";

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
  if (state.data.ideas) {
    const row = ListRow(w.ideas, () => push(ideasScreen), w.ideasHint);
    row.classList.add("idea-entry");
    row.prepend(icon("bulb", "icon idea-entry-icon"));
    parent.append(Card(row));
  }
  // The guide and the documents first, a message to the author at the end.
  parent.append(SectionHeader(w.about), Card(
    ...["guide", "privacy", "terms"].map(kind => ListRow(legal(state.lang, kind).title, () => push(view => legalScreen(view, kind)))),
    ListRow(w.contact, writeAuthor, w.contactHint)));
  parent.append(Footnote());
  const summary = launchSummary();
  if (summary) parent.append(make("p", summary, "footnote"));
}

export function settingsScreen(parent) {
  const w = words(), settings = state.data.settings;
  parent.append(BackButton(), LargeTitle(w.settings));
  if (!settings) return;
  const switches = Card();
  const options = [["sound","sound"],["changes","changes"],["autoPin","auto_pin"],["paused","paused"]];
  if (typeof settings.remind === "boolean") options.push(["remind","remind"]);
  for (const [name, key] of options) {
    const row = locked(button(null, "toggle", () => {
      // The switch moves at once; a failed save redraws it from the server state.
      row.setAttribute("aria-checked", String(row.getAttribute("aria-checked") !== "true"));
      haptic("select");
      const action = key === "remind" ? (settings.remind ? "remind:off" : "remind:on") : "toggle:" + key;
      void act({ action }, null, { background: true });
    }));
    row.setAttribute("role", "switch"); row.setAttribute("aria-checked", String(settings[name]));
    row.append(make("span", w[name]), make("i", null, "switch")); switches.append(row);
  }
  if (typeof settings.remind === "boolean") switches.append(make("p", w.remindHint, "card-note"));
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

const legalIcons = { privacy: ["data", "globe", "trash"], terms: ["doc"], guide: ["clock", "task", "search", "gear"] };
export function renderLegal(parent, kind) {
  const text = legal(state.lang, kind), mark = make("div", null, "legal-mark");
  mark.append(icon(kind === "privacy" ? "shield" : kind === "guide" ? "star" : "doc"));
  parent.append(mark, LargeTitle(text.title, null, text.updated));
  text.sections.forEach(([heading, lines], index) => {
    if (heading) {
      const title = SectionHeader(heading);
      title.classList.add("legal-title");
      title.prepend(icon(legalIcons[kind]?.[index] ?? "doc", "icon section-icon"));
      parent.append(title);
    }
    const card = Card(...lines.map(line => DocLine(line, kind !== "terms")));
    card.classList.add("legal-card");
    parent.append(card);
  });
}

function Footnote() {
  return make("p", state.lang === "en" ? "МГМК · Timetable" : "МГМК · Расписание", "footnote");
}
