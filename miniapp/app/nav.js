import { atLeast, haptic, state, webApp, words } from "./model.js";
import { button, confirmAction, icon, make, Screen } from "./ui.js";

const host = document.querySelector("#content"), island = document.querySelector("#island"), railGroup = document.querySelector("#rail-group");
let buttons = [...island.querySelectorAll("button")];
const glider = island.querySelector(".glider"), pool = new Map(buttons.map(el => [el.dataset.tab, el]));
const firstTab = () => buttons[0].dataset.tab;
island.style.setProperty("--tabs", buttons.length);
let tabLabels = {};
const tabs = new Map();
// Only the active tab can have a forward path. Repaint screens instead of
// reattaching nodes that might still be running their exit animation.
const ahead = [];
function clearForward() { ahead.length = 0; }
let active = firstTab(), requested = active, roots, modal, overlayBack;
let origin = 0, slot = 0;
// On a wide window the tabs stand in a side rail; the glider moves and drags down.
const rail = matchMedia("(min-width:720px)");
const index = name => buttons.findIndex(el => el.dataset.tab === name);
export const currentTab = () => active;
export function invalidateRoot(name) {
  if (name === active) clearForward();
  const root = tabs.get(name)?.stack[0];
  if (root) root.stale = true;
}
export const hasOverlay = () => Boolean(modal || overlayBack);
export const lowMotion = () => document.body.classList.contains("lite") || matchMedia("(prefers-reduced-motion: reduce)").matches;
const rich = () => document.body.classList.contains("rich");
// "Smooth" motion is a little longer and springier; "Off" skips animations.
const timing = ms => rich() ? Math.round(ms * 1.25) : ms;
const spring = "cubic-bezier(.22,1.15,.36,1)";
const top = () => {
  const stack = tabs.get(active)?.stack;
  return stack?.[stack.length - 1];
};
function motion(el, frames, duration, finish, easing = "cubic-bezier(.2,.8,.25,1)") {
  el.getAnimations().forEach(animation => animation.cancel());
  if (lowMotion()) { finish?.(); return; }
  el.style.willChange = Object.keys(frames[0]).join(", ");
  const a = el.animate(frames, { duration: timing(duration), easing });
  const clean = () => { el.style.willChange = ""; };
  a.oncancel = clean;
  a.onfinish = () => { clean(); finish?.(); };
}
function entry(draw) { return { el: Screen(), draw, stale: true }; }
// Inactive tabs stay laid out and are only made invisible: showing one again
// is a compositor change, not a relayout of the whole screen.
function shown(panel, on) {
  panel.classList.toggle("off", !on);
  panel.toggleAttribute("inert", !on);
}
// On a clock tick anchor the first surviving class when scrolled. At the
// top, let the remaining rows glide into the space that has just opened.
function rememberLessons(screen) {
  const list = screen.querySelector(".day-list:not(.neighbor)");
  if (!list) return;
  const visible = ".lesson[data-lesson]:not([hidden])";
  const old = new Map([...list.querySelectorAll(visible)].map(row => [row.dataset.lesson, row.getBoundingClientRect().top]));
  const scroll = screen.scrollTop;
  return () => {
    const fresh = screen.querySelector(".day-list:not(.neighbor)");
    if (fresh === list || fresh?.dataset.date !== list.dataset.date || !fresh.querySelector(".past-toggle")) return;
    const rows = [...fresh.querySelectorAll(visible)];
    if (rows.length >= old.size) return;
    const first = rows[0], y = old.get(first?.dataset.lesson);
    if (y == null) return;
    if (scroll) screen.scrollTop += first.getBoundingClientRect().top - y;
    const delta = y - first.getBoundingClientRect().top;
    if (!lowMotion() && Math.abs(delta) > 1) {
      for (const row of fresh.children) if (row.matches(".lesson,.pause,.soft") && !row.hidden)
        row.animate([{ transform: "translateY(" + delta + "px)" }, { transform: "none" }], { duration: 230, easing: "ease-out" });
    }
  };
}
function paint(view, clock = false) {
  if (!view?.stale) return;
  view.stale = false;
  const restore = clock && rememberLessons(view.el);
  const fragment = document.createDocumentFragment();
  view.draw(fragment);
  view.el.replaceChildren(fragment);
  if (restore) restore();
}
function getTab(name) {
  if (!tabs.has(name)) {
    const panel = make("section", null, "tab-panel");
    panel.dataset.section = name;
    shown(panel, name === active);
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
export function overlay(handler) {
  if (handler) clearForward();
  overlayBack = handler;
  backButton();
}
export function redraw({ all = false, sheet = false, clock = false } = {}) {
  if (all || state.pending) clearForward();
  if (all) for (const {stack} of tabs.values()) for (const view of stack) view.stale = true;
  else if (top()) top().stale = true;
  if (state.data && !drag?.moved) paint(top(), clock);
  if (sheet && modal) modal.paint();
}
export function redrawSheet() { modal?.paint(); }
function selectButton(name) {
  buttons.forEach(el => {
    const label = el.querySelector("span"), text = tabLabels[el.dataset.tab] ?? words()[el.dataset.tab];
    if (label.textContent !== text) label.textContent = text;
    if (el.dataset.tab === name && !el.hasAttribute("aria-current")) el.setAttribute("aria-current", "page");
    else if (el.dataset.tab !== name && el.hasAttribute("aria-current")) el.removeAttribute("aria-current");
  });
}
// The glider can be dragged along the bar, and down the rail on a wide window.
// "origin" is the middle of the first tab, "slot" the step to the next one,
// both along the axis the tabs follow.
function measure() {
  if (island.hidden) return;
  if (rail.matches) {
    const first = buttons[0].getBoundingClientRect(), second = buttons[1]?.getBoundingClientRect();
    origin = first.top + first.height / 2;
    slot = second ? second.top - first.top : first.height;
    return;
  }
  const rect = island.getBoundingClientRect();
  slot = island.clientWidth / buttons.length;
  origin = rect.left + island.clientLeft + slot / 2;
}
const along = e => rail.matches ? e.clientY : e.clientX;
const tabAt = e => (along(e) - origin) / slot;
// A longer trip takes a little longer, so the glider keeps one speed feel
// instead of jumping across the bar in the same time as a single step.
let at = 0;
function position(value) {
  const distance = Math.abs(value - at);
  at = value;
  glider.style.setProperty("--glide", Math.round(Math.min(380, 260 + 40 * distance)) + "ms");
  glider.style.setProperty("--i", value);
}
// Tabs switch at once, like native tab bars. The glider is a compositor-only
// transform on its own layer, so painting the screen does not stall it.
let swapFrame;
// `then` runs once the tab is on screen, e.g. to open a screen inside it.
function restoreTab() {
  cancelAnimationFrame(swapFrame);
  requested = active;
  under(-1);
  position(index(active));
  selectButton(active);
}
export function switchTab(name, { root = false, quiet = false, then } = {}) {
  if (hasOverlay() || state.pending || !roots[name] || index(name) < 0) return restoreTab();
  clearForward();
  requested = name;
  const same = active === name;
  position(index(name));
  selectButton(name);
  if (!same && !quiet) haptic("select");
  if (state.flash) { state.flash = ""; document.querySelector("#status").hidden = true; }
  cancelAnimationFrame(swapFrame);
  // The glider starts moving in the next frame; the new screen is built one
  // frame later, so its layout never delays the start of the slide.
  if (same || lowMotion()) swapTab(name, root, same, then);
  else swapFrame = requestAnimationFrame(() => { swapFrame = requestAnimationFrame(() => swapTab(name, root, false, then)); });
}
function swapTab(name, root, same, then) {
  if (requested !== name) return;
  if (hasOverlay() || state.pending) return restoreTab();
  const previous = tabs.get(active);
  if (!same && active === "groups" && state.teacherGroup) {
    state.teacherGroup = null;
    invalidateRoot("groups");
  }
  if (previous && !same) shown(previous.panel, false);
  active = name;
  const next = getTab(name);
  shown(next.panel, true);
  if (root || same) {
    next.stack.splice(1).forEach(view => view.el.remove());
    next.stack[0].el.hidden = false;
    next.stack[0].el.removeAttribute("inert");
    if (same) next.stack[0].el.scrollTo({ top: 0, behavior: lowMotion() ? "instant" : "smooth" });
  }
  paint(top());
  backButton();
  then?.();
}
export function push(draw, { canRestore } = {}) {
  clearForward();
  openView({ draw, canRestore });
}
function openView({ draw, canRestore, scroll = 0 }) {
  const section = tabs.get(active), previous = top(), view = entry(draw);
  view.canRestore = canRestore;
  section.stack.push(view);
  section.panel.append(view.el);
  paint(view);
  if (scroll) view.el.scrollTop = scroll;
  previous.el.setAttribute("inert", "");
  motion(previous.el, [{ opacity: 1 }, { opacity: .6 }], 260, () => { if (top() !== previous) previous.el.hidden = true; });
  motion(view.el, [{ transform: "translateX(100%)" }, { transform: "none" }], 260);
  backButton();
}
function pop(fraction = 0) {
  const stack = tabs.get(active)?.stack;
  if (!stack || stack.length < 2) return;
  const view = stack.pop(), previous = top();
  if (state.pending || requested !== active || view.el.querySelector("form,input,textarea,select,[contenteditable]")) {
    clearForward();
  } else {
    ahead.push({ draw: view.draw, canRestore: view.canRestore, scroll: view.el.scrollTop, data: state.data });
  }
  previous.el.hidden = false;
  previous.el.removeAttribute("inert");
  previous.el.style.opacity = "";
  view.el.setAttribute("inert", "");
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
function forward() {
  if (!ahead.length || hasOverlay() || state.pending || requested !== active) return;
  const next = ahead.pop();
  if (!state.data || next.data !== state.data || (next.canRestore && !next.canRestore())) {
    clearForward();
    return;
  }
  openView(next);
}
export function dirty(value = true) {
  if (!modal) return;
  modal.dirty = value;
  if (atLeast("6.2")) webApp[value ? "enableClosingConfirmation" : "disableClosingConfirmation"]?.();
}
export async function closeSheet(force = false) {
  const closing = modal;
  if (!closing || (!force && state.pending)) return;
  if (!force && closing.dirty && (!await confirmAction(words().discard) || modal !== closing)) return;
  dirty(false);
  modal = null;
  backButton();
  const finish = () => { closing.close(); closing.cleanup?.(); };
  if (!closing.leave || island.hidden) finish(); else closing.leave(finish);
}
export function modalLayer(el, onBackdrop) {
  clearForward();
  const layer = make("div", null, "modal-layer"), shade = make("div", null, "backdrop");
  const previous = document.activeElement;
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  // A tap on the dimmed area above a sheet closes it, as in native apps.
  if (onBackdrop) shade.addEventListener("click", onBackdrop);
  layer.append(shade, el);
  document.body.append(layer);
  host.setAttribute("inert", "");
  island.setAttribute("inert", "");
  const viewport = window.visualViewport;
  // With the keyboard open the field and the main button under it both stay
  // in view, so "Save" never hides behind the keyboard.
  const keepVisible = () => {
    const field = document.activeElement;
    if (!el.contains(field) || !field.matches("textarea,input")) return;
    const action = [...el.querySelectorAll("button.primary")].pop();
    if (action && action.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_PRECEDING) action.scrollIntoView({ block: "nearest" });
    field.scrollIntoView({ block: "nearest" });
  };
  const resize = () => {
    layer.style.top = (viewport?.offsetTop ?? 0) + "px";
    layer.style.height = (viewport?.height ?? innerHeight) + "px";
    requestAnimationFrame(keepVisible);
  };
  viewport?.addEventListener("resize", resize);
  viewport?.addEventListener("scroll", resize);
  el.addEventListener("focusin", () => requestAnimationFrame(keepVisible));
  resize();
  return () => {
    viewport?.removeEventListener("resize", resize);
    viewport?.removeEventListener("scroll", resize);
    layer.remove();
    // A viewer over a sheet must not unlock the screen under the sheet.
    const covered = Boolean(document.querySelector(".modal-layer"));
    host.toggleAttribute("inert", covered);
    island.toggleAttribute("inert", covered);
    if (previous?.isConnected && !previous.closest("[hidden],.off")) previous.focus({preventScroll:true});
  };
}
export function Sheet(label, draw, cleanup, onClick) {
  if (hasOverlay()) return;
  const el = make("div", null, "sheet");
  if (onClick) el.addEventListener("click", onClick);
  el.setAttribute("aria-label", label);
  const handle = make("div", null, "sheet-head");
  handle.append(make("h2", label), button(null, "close-sheet", () => closeSheet()));
  handle.lastChild.append(icon("close"));
  handle.lastChild.setAttribute("aria-label", words().close);
  const body = make("div", null, "sheet-body");
  el.append(handle, body);
  const own = { cleanup, close: modalLayer(el, () => { if (modal === own) closeSheet(); }),
    paint() { const fragment = document.createDocumentFragment(); draw(fragment); body.replaceChildren(fragment); },
    leave(done) { slideOut(el, done); } };
  modal = own;
  modal.paint();
  handle.lastChild.focus({preventScroll:true});
  motion(el, [{ transform: "translateY(100%)" }, { transform: "none" }], 280, null, rich() ? spring : undefined);
  dragToClose(el, handle, body, own);
  backButton();
}
const shadeOf = el => el.parentElement?.querySelector(".backdrop");
const offsetY = el => new DOMMatrixReadOnly(getComputedStyle(el).transform).m42 || 0;
function slideOut(el, done) {
  if (lowMotion()) { done(); return; }
  const shade = shadeOf(el), height = el.offsetHeight || innerHeight, from = offsetY(el);
  const left = Math.max(.25, 1 - from / height), duration = timing(Math.round(220 * left));
  el.getAnimations().forEach(a => a.cancel());
  el.style.pointerEvents = "none";
  // A backgrounded WebView may never deliver onfinish; the timer still unlocks the screen.
  let finished = false;
  const once = () => { if (!finished) { finished = true; done(); } };
  setTimeout(once, duration + 200);
  el.animate([{ transform: "translateY(" + from + "px)" }, { transform: "translateY(100%)" }],
    { duration, easing: "cubic-bezier(.4,0,.8,.4)", fill: "forwards" }).onfinish = once;
  shade?.animate([{ opacity: getComputedStyle(shade).opacity }, { opacity: 0 }], { duration, fill: "forwards" });
}
// A list scrolled inside the sheet scrolls back up before the sheet moves.
function scrolled(target, body) {
  for (let el = target; el && el !== body.parentElement; el = el.parentElement) if (el.scrollTop > 0) return true;
  return false;
}
// The sheet follows the finger down from its header, or from its content when
// that is scrolled to the top. A short flick or a quarter of the height closes it.
function dragToClose(el, head, body, own) {
  let drag = null;
  const settle = () => {
    const shade = shadeOf(el), from = offsetY(el);
    el.style.transform = "";
    if (shade) shade.style.opacity = "";
    if (from) motion(el, [{ transform: "translateY(" + from + "px)" }, { transform: "none" }], 220, null, rich() ? spring : undefined);
  };
  el.addEventListener("touchstart", e => {
    const target = e.target, inHead = head.contains(target) && !target.closest("button");
    const inBody = body.contains(target) && !target.closest("input,textarea,.free-list,.thumbs");
    drag = e.touches.length === 1 && (inHead || inBody)
      ? { x: e.touches[0].clientX, y: e.touches[0].clientY, head: inHead, target, active: false, dy: 0, samples: [] } : null;
  }, { passive: true });
  el.addEventListener("touchmove", e => {
    if (!drag || e.touches.length !== 1) return;
    const touch = e.touches[0], dx = touch.clientX - drag.x, dy = touch.clientY - drag.y;
    if (!drag.active) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dx) > Math.abs(dy) || dy < 0 || (!drag.head && scrolled(drag.target, body))) { drag = null; return; }
      drag.active = true; drag.y = touch.clientY;
      el.getAnimations().forEach(a => a.cancel());
    }
    e.preventDefault();
    const distance = Math.max(0, touch.clientY - drag.y);
    drag.dy = distance;
    drag.samples.push([e.timeStamp, distance]);
    while (drag.samples.length > 2 && e.timeStamp - drag.samples[0][0] > 100) drag.samples.shift();
    el.style.transform = "translateY(" + distance + "px)";
    const shade = shadeOf(el);
    if (shade) shade.style.opacity = String(1 - Math.min(1, distance / (el.offsetHeight || innerHeight)));
  }, { passive: false });
  const end = async commit => {
    const gesture = drag; drag = null;
    if (!gesture?.active) return;
    // Speed over the last 100 ms, so a finger that slows before lifting
    // still counts as a flick.
    const [first, last] = [gesture.samples[0], gesture.samples[gesture.samples.length - 1]];
    const speed = first && last && last[0] > first[0] ? (last[1] - first[1]) / (last[0] - first[0]) : 0;
    if (commit && modal === own && (gesture.dy > Math.min(160, el.offsetHeight * .25) || (speed > .3 && gesture.dy > 30))) {
      await closeSheet();
      if (modal === own) settle();
    } else settle();
  };
  el.addEventListener("touchend", () => void end(true));
  el.addEventListener("touchcancel", () => void end(false));
  let start;
  head.onpointerdown = e => { if (e.pointerType === "mouse" && !e.target.closest("button")) { start = e.clientY; head.setPointerCapture(e.pointerId); } };
  head.onpointerup = e => { if (start !== undefined && e.clientY - start > 50) closeSheet(); start = undefined; };
  head.onpointercancel = () => { start = undefined; };
}
// Which tabs stand in the bar and in what order (teacher tabs, the
// student's own order). A new set starts the screens over.
const tabIcons = {
  groups: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="9" r="3.5"/><path d="M3 19.5c.8-3.3 3.1-5 6-5s5.2 1.7 6 5"/><path d="M15.5 5.6a3.4 3.4 0 0 1 0 6.8M17.5 14.8c1.9.6 3.1 2.2 3.5 4.7"/></svg>',
  ideas: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z"/></svg>'
};
export function setTabs(names, labels = {}) {
  tabLabels = labels;
  if (names.length === buttons.length && names.every((name, i) => buttons[i].dataset.tab === name)) return;
  for (const name of names) if (!pool.has(name)) {
    const el = make("button");
    el.type = "button"; el.dataset.tab = name;
    el.innerHTML = (tabIcons[name] ?? "") + "<span></span>";
    pool.set(name, el);
  }
  buttons.forEach(el => el.remove());
  buttons = names.map(name => pool.get(name));
  island.append(...buttons);
  island.style.setProperty("--tabs", buttons.length);
  island.classList.toggle("crowded", buttons.length > 4);
  clearForward();
  for (const [name, {panel}] of tabs) if (!names.includes(name)) { panel.remove(); tabs.delete(name); }
  if (!names.includes(active)) { active = firstTab(); const next = tabs.get(active); if (next) shown(next.panel, true); }
  requested = active;
  at = index(active);
  measure();
}
export function showShell(available, options) {
  island.hidden = !available;
  document.body.classList.toggle("shell", available);
  railGroup.textContent = state.data?.group?.label ?? "";
  if (!available) {
    clearForward();
    closeSheet(true);
    overlayBack?.();
    tabs.clear(); host.replaceChildren(); active = requested = firstTab();
  } else {
    // Drop the standalone welcome / application screen before mounting the first tab.
    if (!tabs.size) host.replaceChildren();
    getTab(active);
    selectButton(requested);
    position(index(requested));
    if (options?.paint !== false) redraw(options);
  }
  backButton();
}
// The island hides only while the keyboard is really open. Android's Back can
// close the keyboard and leave the field focused, so focus alone is not enough;
// when the keyboard goes away the field is released too.
function watchKeyboard() {
  const viewport = window.visualViewport;
  let tallest = 0, width = innerWidth, open = false;
  const check = () => {
    const height = viewport?.height ?? innerHeight;
    if (innerWidth !== width) { width = innerWidth; tallest = 0; }
    tallest = Math.max(tallest, height);
    const field = document.activeElement?.matches?.("input,textarea") ? document.activeElement : null;
    const now = Boolean(field) && height < tallest - 120;
    if (open && !now && field && height >= tallest - 120) field.blur();
    open = now;
    document.body.classList.toggle("keyboard", open);
  };
  viewport?.addEventListener("resize", check);
  window.addEventListener("resize", check);
  document.addEventListener("focusin", () => setTimeout(check, 350));
  document.addEventListener("focusout", () => setTimeout(check, 50));
  check();
}
export function startNav(renderers) {
  roots = renderers;
  watchKeyboard();
  new ResizeObserver(measure).observe(island);
  window.addEventListener("resize", measure);
  webApp?.BackButton?.onClick(back);
  if (atLeast("7.7")) webApp.disableVerticalSwipes?.();
}
let drag, suppressClick = false;
const bounded = n => Math.max(0, Math.min(buttons.length - 1, n));
const under = n => buttons.forEach((el, i) => el.classList.toggle("under", i === n));
island.onpointerdown = e => {
  if (!e.isPrimary || e.button !== 0) return;
  measure();
  if (!slot) return;
  drag = { start: along(e), rail: rail.matches, moved: false, target:index(active) };
};
island.onpointermove = e => {
  if (!drag || !e.isPrimary) return;
  // The window changed between bar and rail under the finger: start over.
  if (drag.rail !== rail.matches) { endDrag(e, false); return; }
  if (!drag.moved && Math.abs(along(e) - drag.start) <= 8) return;
  drag.moved = true;
  island.setPointerCapture(e.pointerId);
  island.classList.add("dragging");
  const next = bounded(Math.round(tabAt(e)));
  // Only the label color follows the finger; the glider motion is unchanged.
  if (drag.target !== next || !drag.lit) { if (drag.target !== next) haptic("select"); drag.target = next; drag.lit = true; under(next); }
  position(bounded(tabAt(e)));
};
function endDrag(e, commit) {
  if (!drag) return;
  if (drag.moved) {
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    island.classList.remove("dragging");
    under(-1);
    if (commit && drag.rail === rail.matches) switchTab(buttons[bounded(Math.round(tabAt(e)))].dataset.tab, {quiet:true});
    else position(index(requested));
  }
  drag = null;
}
island.onpointerup = e => endDrag(e, true);
island.onpointercancel = e => endDrag(e, false);
// A finger implicitly captures the button it touched. Moving the capture to the
// island makes that button fire lostpointercapture, which bubbles up here; only
// the island's own capture loss may cancel the drag.
island.onlostpointercapture = e => { if (e.target === island) endDrag(e, false); };
island.onpointerleave = e => { if (!drag?.moved) endDrag(e, false); };
island.onclick = e => { const name = e.target.closest("button")?.dataset.tab; if (name && !suppressClick) switchTab(name); };
island.oncontextmenu = e => e.preventDefault();
window.addEventListener("blur", e => endDrag(e, false));
let edge;
host.onpointerdown = e => {
  const stack = tabs.get(active)?.stack;
  if (e.isPrimary && e.clientX <= 28 && stack?.length > 1)
    edge = { x: e.clientX, y: e.clientY, view: top(), prev: stack[stack.length - 2], fraction: 0 };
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
document.addEventListener("keydown", e => { if (e.key === "Escape") back(); });
// Side buttons must not start a swipe, drag a sheet or move a zoomed photo.
// Keep pointerdown uncancelled so the WebView still emits the mouse events.
const sideButton = e => e.button === 3 || e.button === 4;
document.addEventListener("pointerdown", e => { if (sideButton(e)) e.stopPropagation(); }, true);
let released;
function mouseNavigation(e) {
  if (!sideButton(e)) return;
  e.preventDefault();
  if (e.type === "mousedown") { released = null; return; }
  // Chromium pairs mouseup with auxclick. Some WebViews deliver only one.
  if (e.type === "auxclick") {
    const paired = released === e.button;
    released = null;
    if (paired) return;
  } else released = e.button;
  if (e.button === 3) back();
  else forward();
}
for (const type of ["mousedown", "mouseup", "auxclick"]) document.addEventListener(type, mouseNavigation, true);
document.addEventListener("contextmenu", e => { if (e.target.closest("img")) e.preventDefault(); });
