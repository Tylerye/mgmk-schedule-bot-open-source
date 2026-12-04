import { atLeast, haptic, state, webApp, words } from "./model.js";
import { button, make, Screen } from "./ui.js";

const host = document.querySelector("#content"), island = document.querySelector("#island");
const buttons = [...island.querySelectorAll("button")], glider = island.querySelector(".glider");
const tabs = new Map();
let active = "home", requested = active, revision = 0, roots, modal, overlayBack, switchFrame;
let islandLeft = 0, slot = 0;
const index = name => buttons.findIndex(el => el.dataset.tab === name);
export const currentTab = () => active;
export function invalidateRoot(name) {
  const root = tabs.get(name)?.stack[0];
  if (root) root.revision = -1;
}
export const hasOverlay = () => Boolean(modal || overlayBack);
export const lowMotion = () => document.body.classList.contains("lite") || matchMedia("(prefers-reduced-motion: reduce)").matches;
const top = () => tabs.get(active)?.stack.at(-1);
function motion(el, frames, duration, finish) {
  el.getAnimations().forEach(animation => animation.cancel());
  if (lowMotion()) { finish?.(); return; }
  el.style.willChange = Object.keys(frames[0]).join(", ");
  const a = el.animate(frames, { duration, easing: "cubic-bezier(.2,.8,.25,1)" });
  const clean = () => { el.style.willChange = ""; };
  a.oncancel = clean;
  a.onfinish = () => { clean(); finish?.(); };
}
function entry(draw) { return { el: Screen(), draw, revision: -1 }; }
function paint(view) {
  if (!view || view.revision === revision) return;
  view.revision = revision;
  const fragment = document.createDocumentFragment();
  view.draw(fragment);
  view.el.replaceChildren(fragment);
}
function getTab(name) {
  if (!tabs.has(name)) {
    const panel = make("section", null, "tab-panel");
    panel.dataset.section = name;
    const root = entry(roots[name]);
    panel.append(root.el);
    host.append(panel);
    tabs.set(name, { panel, stack: [root] });
  }
  return tabs.get(name);
}
function backButton() {
  if (hasOverlay() || tabs.get(active)?.stack.length > 1) webApp?.BackButton?.show();
  else webApp?.BackButton?.hide();
}
export function overlay(handler) { overlayBack = handler; backButton(); }
export function redraw() {
  revision++;
  if (state.data) {
    paint(top());
    if (modal) modal.paint();
  }
}
function selectButton(name) {
  buttons.forEach(el => {
    el.querySelector("span").textContent = words()[el.dataset.tab];
    if (el.dataset.tab === name) el.setAttribute("aria-current", "page");
    else el.removeAttribute("aria-current");
  });
}
function measure() {
  if (island.hidden) return;
  const rect = island.getBoundingClientRect();
  islandLeft = rect.left + island.clientLeft;
  slot = island.clientWidth / buttons.length;
}
function position(value) { glider.style.transform = "translate3d(" + value * 100 + "%,0,0)"; }
export function switchTab(name, { root = false, quiet = false } = {}) {
  if (hasOverlay() || state.pending || !roots[name]) return;
  requested = name;
  const same = active === name;
  position(index(name));
  selectButton(name);
  if (!same && !quiet) haptic("select");
  if (state.flash) { state.flash = ""; document.querySelector("#status").hidden = true; }
  cancelAnimationFrame(switchFrame);
  switchFrame = requestAnimationFrame(() => {
    const previous = tabs.get(active);
    if (previous && !same) previous.panel.hidden = true;
    const direction = index(name) >= index(active) ? 1 : -1;
    active = name;
    const next = getTab(name);
    next.panel.hidden = false;
    if (root || same) {
      next.stack.splice(1).forEach(view => view.el.remove());
      next.stack[0].el.hidden = false;
      next.stack[0].el.inert = false;
      next.stack[0].el.scrollTop = 0;
    }
    paint(top());
    if (!same) motion(next.panel, [{ opacity: 0, transform: "translateX(" + direction * 12 + "px)" }, { opacity: 1, transform: "none" }], 180);
    backButton();
  });
}
export function push(draw) {
  const section = tabs.get(active), previous = top(), view = entry(draw);
  section.stack.push(view);
  section.panel.append(view.el);
  paint(view);
  previous.el.inert = true;
  motion(previous.el, [{ opacity: 1 }, { opacity: .6 }], 260, () => { if (top() !== previous) previous.el.hidden = true; });
  motion(view.el, [{ transform: "translateX(100%)" }, { transform: "none" }], 260);
  backButton();
}
function pop(fraction = 0) {
  const stack = tabs.get(active)?.stack;
  if (!stack || stack.length < 2) return;
  const view = stack.pop(), previous = top();
  previous.el.hidden = false;
  previous.el.inert = false;
  previous.el.style.opacity = "";
  view.el.inert = true;
  paint(previous);
  motion(previous.el, [{ opacity: .6 + .4 * fraction }, { opacity: 1 }], 260);
  motion(view.el, [{ transform: "translateX(" + fraction * 100 + "%)" }, { transform: "translateX(100%)" }], 260 * (1 - fraction), () => view.el.remove());
  backButton();
}
export function back() {
  if (overlayBack) overlayBack();
  else if (modal) closeSheet();
  else pop();
}
export function dirty(value = true) {
  if (!modal) return;
  modal.dirty = value;
  if (atLeast("6.2")) webApp[value ? "enableClosingConfirmation" : "disableClosingConfirmation"]?.();
}
export function closeSheet(force = false) {
  if (!modal || (!force && (state.pending || (modal.dirty && !window.confirm(words().discard))))) return;
  dirty(false);
  modal.el.close();
  modal.el.remove();
  modal.cleanup?.();
  modal = null;
  backButton();
}
export function Sheet(label, draw, cleanup) {
  const el = make("dialog", null, "sheet");
  el.setAttribute("aria-label", label);
  const handle = make("div", null, "sheet-head");
  handle.append(make("h2", label), button("×", "close-sheet", () => closeSheet()));
  handle.lastChild.setAttribute("aria-label", words().close);
  const body = make("div", null, "sheet-body");
  el.append(handle, body);
  document.body.append(el);
  modal = { el, cleanup, paint() { const fragment = document.createDocumentFragment(); draw(fragment); body.replaceChildren(fragment); } };
  modal.paint();
  el.showModal();
  motion(el, [{ transform: "translateY(100%)" }, { transform: "none" }], 240);
  let start;
  handle.onpointerdown = e => { start = e.clientY; if (!e.target.closest("button")) handle.setPointerCapture(e.pointerId); };
  handle.onpointerup = e => { if (e.clientY - start > 50) closeSheet(); };
  let swipe;
  body.addEventListener("touchstart", e => {
    swipe = !body.scrollTop && e.touches.length === 1 ? e.touches[0] : null;
  }, { passive:true });
  body.addEventListener("touchend", e => {
    const end = e.changedTouches[0], dy = swipe && end.clientY - swipe.clientY;
    if (dy > 70 && dy > Math.abs(end.clientX - swipe.clientX)) closeSheet();
    swipe = null;
  }, { passive:true });
  el.oncancel = e => { e.preventDefault(); closeSheet(); };
  backButton();
}
export function showShell(available) {
  island.hidden = !available;
  if (!available) {
    closeSheet(true);
    overlayBack?.();
    tabs.clear(); host.replaceChildren(); active = requested = "home"; cancelAnimationFrame(switchFrame);
  } else {
    getTab(active);
    selectButton(requested);
    position(index(requested));
    redraw();
  }
  backButton();
}
export function startNav(renderers) {
  roots = renderers;
  new ResizeObserver(measure).observe(island);
  window.addEventListener("resize", measure);
  webApp?.BackButton?.onClick(back);
  if (atLeast("7.7")) webApp.disableVerticalSwipes?.();
}
let drag, suppressClick = false;
const bounded = n => Math.max(0, Math.min(buttons.length - 1, n));
island.onpointerdown = e => {
  if (!e.isPrimary || e.button !== 0 || !slot) return;
  drag = { start: e.clientX, moved: false, target:index(active) };
};
island.onpointermove = e => {
  if (!drag || !e.isPrimary) return;
  if (!drag.moved && Math.abs(e.clientX - drag.start) <= 8) return;
  drag.moved = true;
  island.setPointerCapture(e.pointerId);
  island.classList.add("dragging");
  const next = bounded(Math.floor((e.clientX - islandLeft) / slot));
  if (drag.target !== next) { haptic("select"); drag.target = next; }
  position(bounded((e.clientX - islandLeft) / slot - .5));
};
function endDrag(e, commit) {
  if (!drag) return;
  if (drag.moved) {
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    island.classList.remove("dragging");
    if (commit) switchTab(buttons[bounded(Math.floor((e.clientX - islandLeft) / slot))].dataset.tab, {quiet:true});
    else position(index(requested));
  }
  drag = null;
}
island.onpointerup = e => endDrag(e, true);
island.onpointercancel = island.onlostpointercapture = e => endDrag(e, false);
island.onpointerleave = e => { if (!drag?.moved) endDrag(e, false); };
island.onclick = e => { const name = e.target.closest("button")?.dataset.tab; if (name && !suppressClick) switchTab(name); };
island.oncontextmenu = e => e.preventDefault();
glider.ontransitionrun = () => { glider.style.willChange = "transform"; };
glider.ontransitionend = glider.ontransitioncancel = () => { glider.style.willChange = ""; };
window.addEventListener("blur", e => endDrag(e, false));
let edge;
host.onpointerdown = e => {
  const stack = tabs.get(active)?.stack;
  if (e.isPrimary && e.clientX <= 28 && stack?.length > 1)
    edge = { x: e.clientX, y: e.clientY, view: top(), prev: stack.at(-2), fraction: 0 };
};
host.onpointermove = e => {
  if (!edge || !e.isPrimary) return;
  const dx = e.clientX - edge.x;
  if (!edge.fraction && Math.abs(e.clientY - edge.y) > Math.max(8, dx)) { edge = null; return; }
  if (dx <= 8 && !edge.fraction) return;
  host.setPointerCapture(e.pointerId);
  edge.prev.el.hidden = false;
  edge.fraction = Math.min(1, Math.max(0, dx / innerWidth));
  edge.view.el.style.transform = "translateX(" + edge.fraction * 100 + "%)";
  edge.prev.el.style.opacity = .6 + .4 * edge.fraction;
};
function releaseEdge(commit) {
  if (!edge) return;
  const { view, prev, fraction } = edge;
  edge = null;
  view.el.style.transform = ""; prev.el.style.opacity = "";
  if (fraction && commit && fraction > .22) pop(fraction);
  else if (fraction) motion(view.el, [{ transform: "translateX(" + fraction * 100 + "%)" }, { transform: "none" }], 180, () => { prev.el.hidden = true; });
}
host.onpointerup = () => releaseEdge(true);
host.onpointercancel = () => releaseEdge(false);
document.addEventListener("keydown", e => { if (e.key === "Escape" && !modal) back(); });
document.addEventListener("contextmenu", e => { if (e.target.closest("img")) e.preventDefault(); });
