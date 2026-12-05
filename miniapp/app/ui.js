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

// Line icons on a 24px grid. Static markup only, never user text.
const paths = {
  chevron: '<path d="m9 6 6 6-6 6"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  back: '<path d="m15 6-6 6 6 6"/>',
  star: '<path d="m12 4 2.4 5 5.4.6-4 3.7 1.1 5.4L12 16l-4.9 2.7 1.1-5.4-4-3.7 5.4-.6z"/>',
  people: '<circle cx="9" cy="9" r="3.2"/><path d="M3.5 19c.8-3 2.9-4.6 5.5-4.6s4.7 1.6 5.5 4.6"/><circle cx="16.5" cy="9.5" r="2.6"/><path d="M15.5 14.6c2.3.1 4 1.5 4.8 4.4"/>',
};
export function icon(name, className = "icon") {
  const ns = "http://www.w3.org/2000/svg", svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", className);
  svg.innerHTML = paths[name];
  return svg;
}

export const Screen = () => make("article", null, "screen");
export function LargeTitle(label, action, hint) {
  const box = make("header", null, "title");
  const text = make("div", null, "title-text");
  text.append(make("h1", label));
  if (hint) text.append(make("p", hint, "title-hint"));
  box.append(text);
  if (action) box.append(action);
  return box;
}
export function Card(...children) {
  const card = make("section", null, "card");
  card.append(...children);
  return card;
}
export const SectionHeader = label => make("h2", label, "section-title");
export function ListRow(label, action, value) {
  const row = button(null, "list-row", action);
  row.append(make("span", label, "row-label"));
  if (value) row.append(make("span", value, "row-value"));
  row.append(icon("chevron", "icon row-chevron"));
  return row;
}
export const EmptyState = label => make("p", label, "empty");
export const Banner = label => make("aside", label, "banner");
export function Chip(label, selected, action) {
  const el = button(label, selected ? "chip on" : "chip", action);
  el.setAttribute("aria-pressed", String(selected));
  return el;
}
// options: [value, label, count?]. Equal-width segments, the count is a quiet badge.
export function Segmented(options, current, choose) {
  const row = make("div", null, "seg");
  row.setAttribute("role", "group");
  row.hidden = options.length < 2;
  for (const [value, label, count] of options) {
    const item = button(null, "seg-item", () => { if (value !== current) choose(value); });
    item.setAttribute("aria-pressed", String(value === current));
    item.append(make("span", label));
    if (count != null) item.append(make("span", String(count), "seg-count" + (count ? "" : " zero")));
    row.append(item);
  }
  return row;
}
export function searchBox(value, update) {
  const box = make("label", null, "search");
  const input = make("input");
  input.type = "search";
  input.placeholder = words().search;
  input.setAttribute("aria-label", words().search);
  input.enterKeyHint = "search";
  input.autocomplete = "off";
  input.value = value;
  input.oninput = () => update(input.value);
  input.onkeydown = event => { if (event.key === "Enter") { event.preventDefault(); input.blur(); } };
  box.append(icon("search"), input);
  return box;
}
export const locked = el => { el.disabled = Boolean(state.pending); return el; };

let toast, toastTimer;
export function showToast(text, actionLabel, action) {
  toast?.remove();
  clearTimeout(toastTimer);
  toast = make("aside", null, "toast");
  const message = make("span", text);
  message.setAttribute("role", "status");
  toast.append(message);
  const dismiss = () => { toast?.remove(); toast = null; clearTimeout(toastTimer); };
  if (actionLabel) toast.append(button(actionLabel, "toast-action", () => { dismiss(); action(); }));
  document.body.append(toast);
  toastTimer = setTimeout(dismiss, 4000);
  return dismiss;
}
