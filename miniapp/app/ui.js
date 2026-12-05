import { state, webApp, words } from "./model.js";
let confirming = false;
export async function confirmAction(message, accept = words().confirm) {
  if (confirming) return false;
  confirming = true;
  try {
    if (webApp?.isVersionAtLeast?.("6.2")) {
      if (typeof webApp.showPopup === "function") return await new Promise(resolve => {
        webApp.showPopup({message, buttons:[{id:"accept",type:"default",text:accept},{type:"cancel"}]},
          id => resolve(id === "accept"));
      });
      if (typeof webApp.showConfirm === "function") return await new Promise(resolve => webApp.showConfirm(message, resolve));
    }
    return !webApp && window.confirm(message);
  } catch { return false; }
  finally { confirming = false; }
}
export const make = (tag, text, className) => {
  const element = document.createElement(tag);
  if (tag === "img") element.draggable = false;
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
};
export const button = (text, className, action) => {
  const element = make("button", text, className);
  element.type = "button";
  if (action) element.addEventListener("click", action);
  return element;
};
export const Screen = () => make("article", null, "screen");
export function LargeTitle(label, action, hint) {
  const box = make("header", null, "title");
  box.append(make("h1", label));
  if (action) box.append(action);
  if (hint) box.append(make("small", hint));
  return box;
}
export function Card(...children) {
  const card = make("section", null, "card");
  card.append(...children);
  return card;
}
export const SectionHeader = label => make("h2", label, "section-title");
export const ListRow = (label, action) => button(label, "list-row", action);
export const EmptyState = label => make("p", label, "empty");
export const Banner = label => make("aside", label, "banner");
export function Chip(label, selected, action) {
  const el = button(label, selected ? "chip on" : "chip", action);
  el.setAttribute("aria-pressed", String(selected));
  return el;
}
export function Segmented(options, current, choose) {
  const row = make("div", null, "segmented");
  row.hidden = options.length < 2;
  for (const [value, label] of options) row.append(Chip(label, value === current, () => choose(value)));
  return row;
}
export function searchBox(value, update) {
  const input = make("input");
  input.type = "search";
  input.placeholder = words().search;
  input.setAttribute("aria-label", words().search);
  input.enterKeyHint = "search";
  input.value = value;
  input.oninput = () => update(input.value);
  input.onkeydown = event => { if (event.key === "Enter") { event.preventDefault(); input.blur(); } };
  return input;
}
export const locked = el => { el.disabled = Boolean(state.pending); return el; };
