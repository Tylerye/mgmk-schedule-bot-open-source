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
  picture: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="m4 18 5-4 3 2 5-6 4 5"/>',
  bell: '<path d="M5 10a7 7 0 0 1 14 0c0 3 1 5 2 6H3c1-1 2-3 2-6M10 20q2 2 4 0"/>',
  tabs: '<rect x="3" y="4" width="18" height="16" rx="4"/><path d="M3 13h18M9 13v7M15 13v7"/>',
  sound: '<path d="M3 9h4l5-4v14l-5-4H3zM16 9q3 3 0 6M19 6q6 6 0 12"/>',
  tack: '<path d="m14 3 7 7-3 1-4 4v5L4 10h5l4-4zM9 15l-6 6"/>',
  snow: '<path d="M12 2v20M3 7l18 10M3 17 21 7M9 4l3 3 3-3M9 20l3-3 3 3"/>',
  send: '<path d="M3 10.5 21 3l-6.5 18-3.6-7.9L3 10.5Zm7.9 2.6L21 3"/>',
  book: '<path d="M12 6Q8 3.5 3 5v14q5-1.5 9 1 4-2.5 9-1V5q-5-1.5-9 1v14"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  up: '<path d="m6 15 6-6 6 6"/>',
  reset: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/>',
  "tab-schedule": '<rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  "tab-study": '<path d="M6 3.5h9l3.5 3.5v13.5H6z"/><path d="M9 11.5h6M9 15.5h6"/>',
  "tab-find": '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  "tab-profile": '<circle cx="12" cy="8.5" r="4"/><path d="M4.5 20.5c1.2-4 4-6 7.5-6s6.3 2 7.5 6"/>',
  "tab-groups": '<circle cx="9" cy="9" r="3.5"/><path d="M3 19.5c.8-3.3 3.1-5 6-5s5.2 1.7 6 5"/><path d="M15.5 5.6a3.4 3.4 0 0 1 0 6.8M17.5 14.8c1.9.6 3.1 2.2 3.5 4.7"/>',
  "tab-ideas": '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z"/>',
  grip: '<path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" stroke-width="3.2" stroke-linecap="round"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  minus: '<path d="M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  heart: '<path d="M12 19.5s-7-4.3-7-9.6A3.9 3.9 0 0 1 12 7.6a3.9 3.9 0 0 1 7 2.3c0 5.3-7 9.6-7 9.6z"/>',
  bulb: '<path d="M9.5 18h5M10.5 21h3"/><path d="M12 3.5a5.8 5.8 0 0 0-3.4 10.5c.6.5.9 1.1.9 1.9v.1h5v-.1c0-.8.3-1.4.9-1.9A5.8 5.8 0 0 0 12 3.5z"/>',
  more: '<circle cx="6" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="18" cy="12" r="1.3"/>',
  back: '<path d="m15 6-6 6 6 6"/>',
  task: '<path d="M7 3.5h7.5L18 7v13.5H7z"/><path d="M10 12h5M10 16h3.5"/>',
  trash: '<path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/>',
  pin: '<path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  cap: '<path d="M2.5 9 12 4.5 21.5 9 12 13.5z"/><path d="M6.5 11v4.5c1.5 1.6 3.4 2.5 5.5 2.5s4-.9 5.5-2.5V11M21.5 9v5"/>',
  star: '<path d="m12 4 2.4 5 5.4.6-4 3.7 1.1 5.4L12 16l-4.9 2.7 1.1-5.4-4-3.7 5.4-.6z"/>',
  shield: '<path d="M12 3.5 5 6.2v5.3c0 4.2 2.9 7.5 7 9 4.1-1.5 7-4.8 7-9V6.2z"/><path d="m9 12.2 2.2 2.2 3.9-4.1"/>',
  doc: '<path d="M7 3.5h7.5L18 7v13.5H7z"/><path d="M10 11h5M10 14.5h5M10 18h3"/>',
  data: '<ellipse cx="12" cy="6.5" rx="6.5" ry="2.8"/><path d="M5.5 6.5v11c0 1.5 2.9 2.8 6.5 2.8s6.5-1.3 6.5-2.8v-11M5.5 12c0 1.5 2.9 2.8 6.5 2.8s6.5-1.3 6.5-2.8"/>',
  globe: '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c2.2 2.3 3.2 5 3.2 8s-1 5.7-3.2 8c-2.2-2.3-3.2-5-3.2-8s1-5.7 3.2-8z"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2M6 6l1.6 1.6M16.4 16.4 18 18M6 18l1.6-1.6M16.4 7.6 18 6"/><circle cx="12" cy="12" r="6.3"/>',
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
  // With a value the label keeps its width and the value wraps, so a long
  // subject never squeezes "Subject" into a column of letters.
  const row = button(null, value ? "list-row has-value" : "list-row", action);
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
  // The pressed segment moves at once; the screen may redraw later.
  let selected = current;
  for (const [value, label, count] of options) {
    const item = button(null, "seg-item", () => {
      if (value === selected) return;
      selected = value;
      for (const other of row.children) other.setAttribute("aria-pressed", String(other === item));
      choose(value);
    });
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

// Undo snackbar like Telegram's "chat deleted": a ring counts the seconds
// down. A sideways swipe throws it out to that side, a swipe down drops it;
// the axis is chosen once, so the toast never wobbles between directions.
let toast, toastTimer, toastTick;
const TOAST_SECONDS = 5;
export function showToast(text, actionLabel, action) {
  toast?.remove();
  clearTimeout(toastTimer); clearInterval(toastTick);
  const el = toast = make("aside", null, "toast");
  const message = make("span", text, "toast-text");
  message.setAttribute("role", "status");
  let left = TOAST_SECONDS, seconds;
  if (actionLabel) {
    const ring = make("span", null, "toast-ring");
    seconds = make("b", String(TOAST_SECONDS));
    ring.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/></svg>';
    ring.style.setProperty("--toast-time", TOAST_SECONDS + "s");
    ring.append(seconds);
    el.append(ring);
  }
  el.append(message);
  const lite = () => document.body.classList.contains("lite");
  const dismiss = (dx = 0, dy = 0) => {
    if (toast !== el) return;
    toast = null; clearTimeout(toastTimer); clearInterval(toastTick);
    if (lite()) { el.remove(); return; }
    el.style.pointerEvents = "none";
    const { opacity, transform: from } = getComputedStyle(el);
    const to = dx ? "translate(" + Math.sign(dx) * (innerWidth + 40) + "px," + dy + "px)" : "translate(0," + Math.max(dy, 0) + "px) translateY(140%)";
    el.style.transform = "";
    el.animate([{ transform: from, opacity }, { transform: to, opacity: 0 }], { duration: dx ? 240 : 220, easing: "cubic-bezier(.4,0,.9,.6)", fill: "forwards" }).onfinish = () => el.remove();
  };
  if (actionLabel) el.append(button(actionLabel, "toast-action", () => { dismiss(); action(); }));
  document.body.append(el);
  if (seconds) toastTick = setInterval(() => { seconds.textContent = String(Math.max(0, --left)); }, 1000);
  let drag = null, expired = false;
  toastTimer = setTimeout(() => {
    // Keep an informational hint under the finger. Undo still expires on time.
    if (drag && !actionLabel && el.hasPointerCapture?.(drag.id)) expired = true;
    else dismiss();
  }, (actionLabel || text.length > 70 ? TOAST_SECONDS : 3) * 1000);
  const place = (dx, dy) => {
    el.style.transform = "translate(" + dx + "px," + dy + "px)";
    el.style.opacity = String(1 - Math.min(.6, dx ? Math.abs(dx) / el.offsetWidth : dy / 120));
  };
  el.addEventListener("pointerdown", e => {
    if (drag || e.target.closest("button") || !e.isPrimary || e.button !== 0) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp, axis: null, dx: 0, dy: 0 };
    try { el.setPointerCapture(e.pointerId); } catch { /* Synthetic pointer. */ }
  });
  el.addEventListener("pointermove", e => {
    if (!drag || drag.id !== e.pointerId || toast !== el) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.axis) {
      if (Math.hypot(dx, dy) < 8) return;
      el.getAnimations().forEach(a => a.cancel());
      drag.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
    }
    // Stay at rest above the origin. A return from above is not a fling.
    drag.dx = drag.axis === "x" ? dx : 0;
    drag.dy = drag.axis === "y" ? Math.max(0, dy - 8) : 0;
    place(drag.dx, drag.dy);
  });
  const release = (e, commit) => {
    if (!drag || drag.id !== e.pointerId || toast !== el) return;
    const gesture = drag; drag = null;
    const distance = Math.abs(gesture.dx);
    const flick = distance > 20 && distance > .4 * (e.timeStamp - gesture.at);
    if (commit && (distance > el.offsetWidth * .3 || flick)) dismiss(gesture.dx, 0);
    else if (expired || (commit && gesture.dy > 20)) dismiss(0, gesture.dy);
    else if (!gesture.axis) return;
    else {
      const from = el.style.transform, opacity = el.style.opacity;
      el.style.transform = ""; el.style.opacity = "";
      if (!lite()) el.animate([{ transform: from, opacity }, { transform: "none", opacity: 1 }], { duration: 180, easing: "cubic-bezier(.2,.8,.25,1)" });
    }
  };
  el.addEventListener("pointerup", e => release(e, true));
  el.addEventListener("pointercancel", e => release(e, false));
  el.addEventListener("lostpointercapture", e => { if (e.target === el) release(e, false); });
  return () => dismiss();
}
