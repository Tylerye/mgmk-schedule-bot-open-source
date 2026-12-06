import { atLeast, haptic, state, webApp, words } from "./model.js";
import { button, confirmAction, icon, make, Screen } from "./ui.js";

const host = document.querySelector("#content"), island = document.querySelector("#island");
const buttons = [...island.querySelectorAll("button")], glider = island.querySelector(".glider");
const initialTab = buttons[0].dataset.tab;
island.style.setProperty("--tabs", buttons.length);
const tabs = new Map();
let active = initialTab, requested = active, roots, modal, overlayBack;
let islandLeft = 0, slot = 0;
const index = name => buttons.findIndex(el => el.dataset.tab === name);
export const currentTab = () => active;
export function invalidateRoot(name) {
  const root = tabs.get(name)?.stack[0];
  if (root) root.stale = true;
}
export const hasOverlay = () => Boolean(modal || overlayBack);
export const lowMotion = () => document.body.classList.contains("lite") || matchMedia("(prefers-reduced-motion: reduce)").matches;
const rich = () => document.body.classList.contains("rich");
// "Smooth" motion is a little longer and springier; "Off" skips animations.
const timing = ms => rich() ? Math.round(ms * 1.25) : ms;
const spring = "cubic-bezier(.22,1.15,.36,1)";
const top = () => tabs.get(active)?.stack.at(-1);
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
  panel.inert = !on;
}
function paint(view) {
  if (!view?.stale) return;
  view.stale = false;
  const fragment = document.createDocumentFragment();
  view.draw(fragment);
  view.el.replaceChildren(fragment);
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
export function overlay(handler) { overlayBack = handler; backButton(); }
export function redraw({ all = false, sheet = false } = {}) {
  if (all) for (const {stack} of tabs.values()) for (const view of stack) view.stale = true;
  else if (top()) top().stale = true;
  if (state.data && !drag?.moved) paint(top());
  if (sheet && modal) modal.paint();
}
function selectButton(name) {
  buttons.forEach(el => {
    const label = el.querySelector("span"), text = words()[el.dataset.tab];
    if (label.textContent !== text) label.textContent = text;
    if (el.dataset.tab === name && !el.hasAttribute("aria-current")) el.setAttribute("aria-current", "page");
    else if (el.dataset.tab !== name && el.hasAttribute("aria-current")) el.removeAttribute("aria-current");
  });
}
function measure() {
  if (island.hidden) return;
  const rect = island.getBoundingClientRect();
  islandLeft = rect.left + island.clientLeft;
  slot = island.clientWidth / buttons.length;
}
// The glider is a compositor-only transform on its own layer (Web Animations),
// so building the next screen does not stall it. On the way it stretches a
// little, like Telegram's tab bar, and settles with a soft spring.
const SPRING = CSS.supports?.("transition-timing-function", "linear(0, 1)")
  ? "linear(0, .11 4%, .38 10%, .66 17%, .86 25%, .97 33%, 1.03 41%, 1.045 48%, 1.04 56%, 1.02 66%, 1.005 78%, 1)"
  : "cubic-bezier(.25,1.25,.4,1)";
let gliderAt = 0, gliderMove;
const gliderTransform = (value, stretch = 1) => "translate3d(" + value * 100 + "%,0,0)" + (stretch !== 1 ? " scaleX(" + stretch.toFixed(3) + ")" : "");
// Where the glider is on screen right now, also in the middle of a slide.
function gliderNow() {
  if (!gliderMove || gliderMove.playState !== "running" || !glider.offsetWidth) return gliderAt;
  return new DOMMatrixReadOnly(getComputedStyle(glider).transform).m41 / glider.offsetWidth;
}
function position(value, animate = false) {
  const from = gliderNow();
  gliderMove?.cancel(); gliderMove = null;
  gliderAt = value;
  glider.style.transform = gliderTransform(value);
  const distance = Math.abs(value - from);
  if (!animate || lowMotion() || distance < .01) return;
  const duration = timing(Math.round(300 + Math.min(3, distance) * 40));
  const stretch = 1 + Math.min(.22, distance * .12);
  gliderMove = glider.animate([
    { transform: gliderTransform(from), easing: "cubic-bezier(.3,0,.2,1)" },
    { transform: gliderTransform(from + (value - from) * .55, stretch), offset: .4, easing: SPRING },
    { transform: gliderTransform(value) },
  ], { duration });
}
// Tabs switch at once, like native tab bars.
let swapFrame;
export function switchTab(name, { root = false, quiet = false } = {}) {
  if (hasOverlay() || state.pending || !roots[name]) return;
  requested = name;
  const same = active === name;
  position(index(name), true);
  selectButton(name);
  if (!same && !quiet) haptic("select");
  if (state.flash) { state.flash = ""; document.querySelector("#status").hidden = true; }
  cancelAnimationFrame(swapFrame);
  // The glider starts moving in the next frame; the new screen is built one
  // frame later, so its layout never delays the start of the slide.
  if (same || lowMotion()) swapTab(name, root, same);
  else swapFrame = requestAnimationFrame(() => { swapFrame = requestAnimationFrame(() => swapTab(name, root, false)); });
}
function swapTab(name, root, same) {
  if (requested !== name || hasOverlay()) return;
  const previous = tabs.get(active);
  if (previous && !same) shown(previous.panel, false);
  active = name;
  const next = getTab(name);
  shown(next.panel, true);
  if (root || same) {
    next.stack.splice(1).forEach(view => view.el.remove());
    next.stack[0].el.hidden = false;
    next.stack[0].el.inert = false;
    if (same) next.stack[0].el.scrollTo({ top: 0, behavior: lowMotion() ? "instant" : "smooth" });
  }
  paint(top());
  backButton();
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
  const layer = make("div", null, "modal-layer"), shade = make("div", null, "backdrop");
  const previous = document.activeElement;
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  // A tap on the dimmed area above a sheet closes it, as in native apps.
  if (onBackdrop) shade.addEventListener("click", onBackdrop);
  layer.append(shade, el);
  document.body.append(layer);
  host.inert = island.inert = true;
  const viewport = window.visualViewport;
  const keepVisible = () => {
    const field = document.activeElement;
    if (el.contains(field) && field.matches("textarea,input")) field.scrollIntoView({ block: "nearest" });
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
    host.inert = island.inert = Boolean(document.querySelector(".modal-layer"));
    if (previous?.isConnected && !previous.closest("[hidden],.off")) previous.focus({preventScroll:true});
  };
}
export function Sheet(label, draw, cleanup) {
  if (hasOverlay()) return;
  const el = make("div", null, "sheet");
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
      ? { x: e.touches[0].clientX, y: e.touches[0].clientY, head: inHead, active: false, dy: 0, samples: [] } : null;
  }, { passive: true });
  el.addEventListener("touchmove", e => {
    if (!drag || e.touches.length !== 1) return;
    const touch = e.touches[0], dx = touch.clientX - drag.x, dy = touch.clientY - drag.y;
    if (!drag.active) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dx) > Math.abs(dy) || dy < 0 || (!drag.head && body.scrollTop > 0)) { drag = null; return; }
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
    const [first, last] = [gesture.samples[0], gesture.samples.at(-1)];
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
export function showShell(available, options) {
  island.hidden = !available;
  if (!available) {
    closeSheet(true);
    overlayBack?.();
    tabs.clear(); host.replaceChildren(); active = requested = initialTab;
  } else {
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
// Holding the island and sliding moves the glider with the finger. Moves are
// drawn once per frame with the newest (and, where the browser offers it,
// predicted) finger position, so the glider does not lag behind the finger.
// It stretches with the speed and resists a little past the edges.
let drag, suppressClick = false, dragFrame = 0;
const bounded = n => Math.max(0, Math.min(buttons.length - 1, n));
const slotAt = x => bounded(Math.floor((x - islandLeft) / slot));
function under(n) { buttons.forEach((el, i) => el.classList.toggle("under", i === n)); }
function drawDrag() {
  dragFrame = 0;
  if (!drag?.moved) return;
  const raw = (drag.x - islandLeft) / slot - .5, last = buttons.length - 1;
  const value = raw < 0 ? raw / 3 : raw > last ? last + (raw - last) / 3 : raw;
  const [a, b] = [drag.samples[0], drag.samples.at(-1)];
  const speed = a && b && b[0] > a[0] ? Math.abs(b[1] - a[1]) / (b[0] - a[0]) : 0;
  gliderAt = value;
  glider.style.transform = gliderTransform(value, 1 + Math.min(.18, speed * .1));
}
island.onpointerdown = e => {
  if (!e.isPrimary || e.button !== 0 || !slot) return;
  drag = { start: e.clientX, x: e.clientX, moved: false, target: index(active), samples: [] };
};
island.onpointermove = e => {
  if (!drag || !e.isPrimary) return;
  if (!drag.moved && Math.abs(e.clientX - drag.start) <= 8) return;
  if (!drag.moved) {
    drag.moved = true;
    island.setPointerCapture(e.pointerId);
    island.classList.add("dragging");
    gliderMove?.cancel(); gliderMove = null;
  }
  const predicted = e.getPredictedEvents?.().at(-1);
  drag.x = predicted?.clientX ?? e.clientX;
  drag.samples.push([e.timeStamp, e.clientX]);
  while (drag.samples.length > 2 && e.timeStamp - drag.samples[0][0] > 80) drag.samples.shift();
  const next = slotAt(e.clientX);
  if (drag.target !== next) { haptic("select"); drag.target = next; under(next); }
  if (!dragFrame) dragFrame = requestAnimationFrame(drawDrag);
};
function endDrag(e, commit) {
  if (!drag) return;
  if (drag.moved) {
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    cancelAnimationFrame(dragFrame); dragFrame = 0;
    island.classList.remove("dragging");
    under(-1);
    glider.style.transform = gliderTransform(gliderAt);
    if (commit) switchTab(buttons[slotAt(e.clientX)].dataset.tab, {quiet:true});
    else position(index(requested), true);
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
document.addEventListener("keydown", e => { if (e.key === "Escape") back(); });
document.addEventListener("contextmenu", e => { if (e.target.closest("img")) e.preventDefault(); });
