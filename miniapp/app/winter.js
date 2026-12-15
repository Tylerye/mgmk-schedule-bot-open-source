import { haptic, modestDevice, today, webApp } from "./model.js";
// Same rule as nav.js lowMotion, kept here so this module has no screen imports.
const lowMotion = () => document.body.classList.contains("lite") || matchMedia("(prefers-reduced-motion: reduce)").matches;

// Winter look for the preview: the owl, the scene in the "Now" card and snow.
// "§" becomes a unique prefix so several drawings can share a page.
// Everything here is local to the device: no requests and no D1 writes.
let uid = 0;
const OWL_DEFS = `<linearGradient id="§fur" x2=".35" y2="1"><stop stop-color="#864319"/><stop offset="1" stop-color="#402319"/></linearGradient>
<linearGradient id="§wool" x2=".2" y2="1"><stop stop-color="#ff7846"/><stop offset="1" stop-color="#ce391b"/></linearGradient>
<linearGradient id="§face" x2="0" y2="1"><stop stop-color="#fffae4"/><stop offset="1" stop-color="#ffdc99"/></linearGradient>`;
const owlBody = wait => `<g transform="rotate(-7,106,108)">
<ellipse cx="106" cy="145" rx="49" ry="6" fill="#bd5c21" opacity=".43"/>
<path d="M74 98Q55 132 82 144Q128 156 143 132Q147 103 131 92" fill="url(#§fur)"/>
<ellipse cx="104" cy="125" rx="27" ry="21" fill="url(#§face)"/>
<path d="M99 130l3 3 3-3m4 7 3 3 3-3m-21 0 3 3 3-3" stroke="#dc9851" stroke-width="2.3" stroke-linecap="round" fill="none"/>
<g fill="#fa9824" stroke="#893812" stroke-width="1.6"><rect x="83" y="140" width="16" height="8" rx="4"/><rect x="110" y="140" width="16" height="8" rx="4"/></g>
<path d="M69 68Q60 57 66 44L85 54Q110 46 128 55L147 43Q153 55 146 70C167 117 126 116 102 116S46 106 69 68" fill="url(#§fur)"/>
<path d="M104 79C127 54 154 78 141 99Q133 112 103 112Q68 112 65 93C62 71 90 61 104 79Z" fill="url(#§face)"/>
${wait ? `<path d="M78 90q8 7 16 0M114 90q8 7 16 0" stroke="#311f19" stroke-width="3.4" stroke-linecap="round" fill="none"/>`
  : `<g class="owl-eyes"><g fill="#311f19"><ellipse cx="86" cy="89" rx="9" ry="11"/><ellipse cx="122" cy="89" rx="9" ry="11"/></g>
<g fill="white"><circle cx="83" cy="85" r="3.2"/><circle cx="119" cy="85" r="3.2"/><circle cx="89" cy="92" r="1.45"/><circle cx="125" cy="92" r="1.45"/></g></g>`}
<g fill="#fa9962"><ellipse cx="77" cy="100" rx="6" ry="3"/><ellipse cx="131" cy="100" rx="6" ry="3"/></g>
<path fill="#f38a19" d="M98 97Q104 90 110 97L104 104Z"/>
<path d="M72 106Q107 119 140 106L144 119Q108 135 68 117Z" fill="url(#§wool)"/>
<path d="M85 112Q78 127 61 129L64 142Q89 139 96 114" fill="#ef5126"/>
<path d="M68 127l5 13m26-28-3 12m13-11-2 12m16-13 2 11" stroke="#ffd19e" stroke-width="3.5"/>
<path d="M136 116Q149 116 149 137Q130 138 125 124T136 116M69 109Q56 92 44 99Q45 125 72 123Z" fill="#70401f"/>
<path d="M71 63Q81 24 118 36Q136 40 141 64Z" fill="url(#§wool)"/>
<path d="M78 52l7-4 5 5 8-6 7 5 8-6 6 6 7-5 7 6" stroke="#ffdda5" stroke-width="3" fill="none"/>
<rect x="66" y="56" width="80" height="15" rx="7.5" fill="#fff3db"/>
<path d="M74 60v6m8-6v6m8-6v6m8-6v6m8-6v6m8-6v6m8-6v6m8-6v6m8-6v6" stroke="#efd6ab" stroke-width="3" stroke-linecap="round"/>
<circle cx="109" cy="32" r="10" fill="#fff8e9"/>
</g>`;
const SCENE_DEFS = `<radialGradient id="§light"><stop stop-color="#fffcdc"/><stop offset="1" stop-color="#fff4b0" stop-opacity="0"/></radialGradient>
<g id="§bulb"><circle r="11" fill="url(#§light)"/><rect x="-1.7" y="-5" width="3.4" height="5" rx="1" fill="#613013"/><ellipse rx="2.85" ry="3.7" fill="#fffee6"/></g>
<path id="§star" d="M0 -7Q.6 -1 5 0Q.6 1 0 7Q-.6 1 -5 0Q-.6 -1 0 -7" fill="#fff6d6"/>
<path id="§pine" d="M0 0l11 25-6-2 12 22-7-3 13 22h-46l13-22-7 3 12-22-6 2Z"/>
<linearGradient id="§wall" x2="0" y2="1"><stop stop-color="#ffd877"/><stop offset="1" stop-color="#f2a53b"/></linearGradient>
<linearGradient id="§fir" x2=".3" y2="1"><stop stop-color="#5f8a4c"/><stop offset="1" stop-color="#2f5636"/></linearGradient>`;
const SCENE_BACK = `<circle cx="116" cy="94" r="67" fill="#fff1bc" opacity=".34"/>
<g fill="#c4651e" opacity=".53"><use href="#§pine" transform="translate(48 87) scale(.8)"/><use href="#§pine" transform="translate(17 106) scale(.5)"/><use href="#§pine" transform="translate(164 68) scale(1.05)"/><use href="#§pine" transform="translate(188 41) scale(1.4)"/></g>
<path d="M10 144Q112 104 190 128V170H0Z" fill="#f3a448"/>
<path d="M3 149Q121 151 190 118V170H0Z" fill="#ffc76c"/>
<g fill="#fff1c9"><circle cx="57" cy="45" r="2"/><circle cx="157" cy="52" r="2.3"/><circle cx="30" cy="78" r="1.8"/><circle cx="51" cy="73" r="1.3"/><circle cx="176" cy="65" r="1.5"/><circle cx="141" cy="31" r="1.2"/><circle cx="183" cy="100" r="2"/></g>
<use href="#§star" x="30" y="53"/><use href="#§star" x="162" y="81"/><use href="#§star" x="63" y="26"/>`;
const SCENE_LIGHTS = `<path d="M8 -2Q64 39 111 -4Q142 37 194 1" stroke="#723812" stroke-width="1.5" fill="none"/>
<use href="#§bulb" x="23" y="12"/><use href="#§bulb" x="48" y="20"/><use href="#§bulb" x="75" y="18"/><use href="#§bulb" x="96" y="10"/><use href="#§bulb" x="127" y="13"/><use href="#§bulb" x="148" y="20"/><use href="#§bulb" x="172" y="18"/>`;
/* The college house in amber: yellow walls, brown roof under snow, clock on the gable */
const houseWin = (x, y, lit) => `<rect x="${x}" y="${y}" width="9" height="11" rx="1.5" fill="${lit ? "#fff6d6" : "#8a4417"}"/><path d="M${x + 4.5} ${y}v11M${x} ${y + 5.5}h9" stroke="${lit ? "#e7a04a" : "#a85a22"}" stroke-width="1"/>`;
const HOUSE = `<ellipse cx="110" cy="146" rx="56" ry="6" fill="#bd5c21" opacity=".43"/>
<use href="#§pine" transform="translate(166 101) scale(.68)" fill="#8a4417"/>
<path d="M92 92V69L110 54L128 69V92Z" fill="url(#§wall)" stroke="#8a4417" stroke-width="1.5" stroke-linejoin="round"/>
<path d="M66 144V90H154V144Z" fill="url(#§wall)" stroke="#8a4417" stroke-width="1.5"/>
<path d="M58 92L70 79H150L162 92Z" fill="#6e3214"/>
<path d="M58 92Q60 86 70 80H150Q160 86 162 92Q156 95 148 92Q140 96 131 92Q122 96 113 92Q104 96 95 92Q86 96 77 92Q68 96 58 92Z" fill="#fff3db"/>
<path d="M88 71L110 52L132 71" stroke="#6e3214" stroke-width="5" fill="none" stroke-linejoin="round" stroke-linecap="round"/>
<path d="M88 69L110 50L132 69" stroke="#fff3db" stroke-width="3.2" fill="none" stroke-linejoin="round" stroke-linecap="round"/>
<circle cx="110" cy="68" r="6.5" fill="#fff6d6" stroke="#6e3214" stroke-width="1.6"/><path d="M110 64.5V68l2.6 1.6" stroke="#6e3214" stroke-width="1.4" stroke-linecap="round" fill="none"/>
${[[72,1],[85,0],[98,1],[113,1],[126,0],[139,1]].map(([x, l]) => houseWin(x, 99, l)).join("")}
${[[72,0],[85,1],[126,1],[139,0]].map(([x, l]) => houseWin(x, 118, l)).join("")}
<path d="M103 144V127a7 7 0 0 1 14 0V144Z" fill="#6e3214"/><circle cx="114" cy="136" r="1" fill="#ffd877"/>
<path d="M60 147Q84 139 110 145T162 143V151H60Z" fill="#fff3db"/>`;
/* A fir tree with lights and two presents */
const TREE = `<ellipse cx="108" cy="146" rx="46" ry="6" fill="#bd5c21" opacity=".43"/>
<rect x="103" y="118" width="10" height="26" rx="2" fill="#6e3214"/>
<path d="M108 38L124 64H116L134 92H122L142 124H74L94 92H82L100 64H92Z" fill="url(#§fir)" stroke-linejoin="round"/>
<path d="M92 64Q100 68 108 64Q116 68 124 64M82 92Q95 97 108 92Q121 97 134 92M74 124Q91 129 108 124Q125 129 142 124" stroke="#fff3db" stroke-width="3.5" stroke-linecap="round" fill="none"/>
<g>${[[103,74,"#ce391b"],[116,82,"#fff1bc"],[96,104,"#ffb152"],[119,108,"#ce391b"],[108,97,"#fff1bc"],[88,117,"#fff1bc"],[129,118,"#ffb152"],[109,56,"#ffb152"]].map(([x, y, c]) => `<circle cx="${x}" cy="${y}" r="3.6" fill="${c}"/>`).join("")}</g>
<use href="#§star" transform="translate(108 35) scale(1.6)"/>
<rect x="68" y="130" width="22" height="15" rx="2" fill="#ce391b"/><path d="M79 130v15M68 136h22" stroke="#fff3db" stroke-width="2.5"/>
<rect x="125" y="133" width="17" height="12" rx="2" fill="#fff3db"/><path d="M133.5 133v12" stroke="#ce391b" stroke-width="2.5"/>
<path d="M58 147Q84 140 108 145T160 144V151H58Z" fill="#fff3db"/>`;

const SCENES = ["owl", "house", "tree"];
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* Optional. */ } },
  remove(key) { try { localStorage.removeItem(key); } catch { /* Optional. */ } },
};

// December and the first two weeks of January.
export function winterSeason(date = today()) {
  const [, month, day] = date.split("-").map(Number);
  return month === 12 || month === 1 || (month === 2 && day <= 15);
}

// A new scene on each launch (owl, college, tree) or the one the student chose.
export const scenePref = () => { const v = store.get("mgmk.sceneChoice"); return SCENES.includes(v) ? v : "auto"; };
export const saveScene = value => store.set("mgmk.sceneChoice", value);
const sceneIndex = (Number(store.get("mgmk.scene")) || 0) % SCENES.length;
store.set("mgmk.scene", String(sceneIndex + 1));

export function sceneArt() {
  const box = document.createElement("span");
  box.className = "now-art";
  box.setAttribute("aria-hidden", "true");
  const pref = scenePref(), kind = pref === "auto" ? SCENES[sceneIndex] : pref;
  const subject = kind === "house" ? HOUSE : kind === "tree" ? TREE : owlBody(false);
  box.innerHTML = `<svg viewBox="0 0 190 170">${"<defs>" + OWL_DEFS + SCENE_DEFS + "</defs>" + SCENE_BACK + subject + SCENE_LIGHTS}</svg>`.replaceAll("§", "s" + (++uid) + "-");
  return box;
}

// Preview: an empty list gets the owl above its line.
export function OwlEmpty(node) {
  const box = document.createElement("div");
  box.className = "empty-owl";
  box.append(owl(68, true), node);
  return box;
}
export function owl(size = 72, wait = false) {
  const box = document.createElement("span");
  box.className = "owl";
  box.setAttribute("aria-hidden", "true");
  box.innerHTML = `<svg width="${size}" height="${Math.round(size * 140 / 124)}" viewBox="38 16 124 140"><defs>${OWL_DEFS}</defs>${owlBody(wait)}</svg>`.replaceAll("§", "m" + (++uid) + "-");
  return box;
}

// Positions come from elapsed time, so a slow frame never releases a clump of flakes.
let stopShower;
function shower(tap) {
  stopShower?.();
  const layer = document.createElement("canvas");
  const ctx = layer.getContext("2d");
  if (!ctx) return;
  layer.className = "owl-shower";
  layer.setAttribute("aria-hidden", "true");
  const w = innerWidth, h = innerHeight;
  const scale = modestDevice ? 1 : Math.min(devicePixelRatio || 1, 1.5);
  layer.width = w * scale;
  layer.height = h * scale;
  ctx.scale(scale, scale);
  ctx.fillStyle = document.documentElement.dataset.scheme === "light" ? "#a5c5e5" : "#fff8ef";

  const count = Math.min(modestDevice ? 900 : 1800, Math.ceil(w * h / 145));
  // Batch paths by opacity to keep the canvas work bounded on slower devices.
  const groups = Array.from({ length: 10 }, () => []);
  for (let i = 0; i < count; i++) {
    const depth = Math.random(), radius = (1.2 + 6.5 * depth ** 2) * (modestDevice ? 1.23 : 1);
    const opacity = Math.floor(6 * Math.random() + 4 * depth);
    groups[opacity].push({
      x: Math.random() * w, born: 1.35 * i / count, radius,
      speed: h * (.35 + .52 * depth + Math.random() * .15),
      sway: 6 + Math.random() * 22, phase: Math.random() * Math.PI * 2, rate: 1.5 + Math.random() * 2.5
    });
  }
  const start = performance.now(), reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let frame;
  function stop() {
    cancelAnimationFrame(frame);
    document.removeEventListener("visibilitychange", stop);
    layer.remove();
    layer.width = 0;
    stopShower = null;
  }
  function draw(now) {
    if (reduced.matches || document.body.classList.contains("lite") || !tap.isConnected || tap.closest("[inert]")) return stop();
    const elapsed = (now - start) / 1000;
    ctx.clearRect(0, 0, w, h);
    let remaining = false;
    for (let i = 0; i < groups.length; i++) {
      ctx.globalAlpha = .33 + i * .073;
      ctx.beginPath();
      for (const f of groups[i]) {
        const age = elapsed - f.born;
        if (age < 0) { remaining = true; break; }
        const y = age * f.speed - f.radius;
        if (y - f.radius > h) continue;
        remaining = true;
        const x = f.x + f.sway * Math.sin(f.phase + age * f.rate);
        ctx.moveTo(x + f.radius, y);
        ctx.arc(x, y, f.radius, 0, Math.PI * 2);
      }
      ctx.fill();
    }
    if (remaining) frame = requestAnimationFrame(draw);
    else stop();
  }
  document.body.append(layer);
  document.addEventListener("visibilitychange", stop);
  stopShower = stop;
  frame = requestAnimationFrame(draw);
}

export function profileOwl(title, lang) {
  const bird = owl(62);
  if (!winterSeason()) return bird;
  const en = lang === "en";
  const tap = document.createElement("button");
  tap.type = "button";
  tap.className = "owl-tap";
  tap.setAttribute("aria-label", en ? "Say hello to the owl" : "Поздороваться с совой");
  tap.append(bird);
  const reply = document.createElement("span");
  reply.className = "owl-reply";
  reply.setAttribute("role", "status");
  title.classList.add("owl-title");
  title.append(reply);
  let count = 0, last = 0, timer, nod;
  tap.addEventListener("click", () => {
    const now = performance.now();
    count = now - last < 1400 ? count + 1 : 1;
    last = now;
    const surprise = count === 3;
    if (!lowMotion()) haptic(surprise ? "success" : "select");
    const lines = en ? ["Happy holidays!", "Two more taps", "One more tap", "Make a wish!"]
      : ["С наступающим!", "Нажми еще 2 раза", "Еще один раз", "Загадай желание!"];
    reply.textContent = lines[surprise ? 3 : 0];
    if (!surprise) {
      const hint = document.createElement("small");
      hint.textContent = lines[count];
      reply.append(hint);
    }
    title.classList.add("speaking");
    clearTimeout(timer);
    timer = setTimeout(() => {
      title.classList.remove("speaking");
      reply.textContent = "";
    }, surprise ? 2400 : 1400);
    if (surprise) count = 0;
    nod?.cancel();
    if (lowMotion()) return;
    nod = bird.animate([{ transform: "none" }, { transform: "rotate(9deg) scaleY(.9)" },
      { transform: "none" }], { duration: 320, easing: "ease-out" });
    if (surprise) shower(tap);
  });
  return tap;
}

// Theme of this device: like Telegram, light or dark.
export const themePref = () => ["light", "dark"].includes(store.get("mgmk.theme")) ? store.get("mgmk.theme") : "tg";
export const saveTheme = value => store.set("mgmk.theme", value);
// The device may keep its own theme (preview); otherwise Telegram's.
export function applyScheme() {
  const pref = themePref(), scheme = pref !== "tg" ? pref : webApp?.colorScheme;
  if (scheme === "light" || scheme === "dark") {
    document.documentElement.style.colorScheme = scheme;
    document.documentElement.dataset.scheme = scheme;
  }
  if (!webApp?.isVersionAtLeast?.("6.1")) return;
  const rgb = /^rgb\(\s*(\d+)[, ]+\s*(\d+)[, ]+\s*(\d+)\s*\)$/u.exec(getComputedStyle(document.body).backgroundColor);
  if (!rgb) return;
  const hex = "#" + rgb.slice(1).map(channel => Number(channel).toString(16).padStart(2, "0")).join("");
  try { webApp.setHeaderColor?.(hex); } catch { /* Older clients. */ }
  try { webApp.setBackgroundColor?.(hex); } catch { /* Older clients. */ }
  try { webApp.setBottomBarColor?.(hex); } catch { /* Older clients. */ }
}

// Snow: 0 off, 1 a little, 2 medium, 3 a lot.
export const snowPref = () => { const base = modestDevice ? 1 : 2, v = Number(store.get("mgmk.snow") ?? base); return [0, 1, 2, 3].includes(v) ? v : base; };
const SNOW = [null, { n: 16, a: .42, r: .75, v: .75 }, { n: 34, a: .65, r: 1, v: 1 }, { n: 72, a: .8, r: 1.2, v: 1.15 }];
let canvas, ctx, flakes = [], level = 0, frame = 0, dark = true, held = false, skip = false;
// While a day is being swiped the snow moves at half rate, so the swipe gets the frames.
export function holdSnow(on) { held = on; }
function flake(any, w, h) {
  const k = SNOW[level];
  return { x: Math.random() * w, y: any ? Math.random() * h : -8, r: (1 + Math.random() * 2.2) * k.r, v: (.25 + Math.random() * .55) * k.v, s: Math.random() * 6.28 };
}
function size() {
  // Flakes are soft dots: a 1.5x canvas looks the same and costs far less.
  const d = Math.min(devicePixelRatio || 1, 1.5);
  canvas.width = innerWidth * d; canvas.height = innerHeight * d;
  ctx.setTransform(d, 0, 0, d, 0, 0);
}
function tick() {
  frame = 0;
  if (!level || document.hidden) return;
  if (held && (skip = !skip)) { frame = requestAnimationFrame(tick); return; }
  const w = innerWidth, h = innerHeight, k = SNOW[level];
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = dark ? `rgba(255,248,238,${k.a})` : `rgba(150,175,205,${k.a + .1})`;
  for (const f of flakes) {
    f.y += f.v * (f.r > 2.4 ? 1.5 : 1); f.s += .012; f.x += Math.sin(f.s) * .3;
    if (f.y > h + 6) Object.assign(f, flake(false, w, h));
    ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, 6.283); ctx.fill();
  }
  frame = requestAnimationFrame(tick);
}
// Called on every render; cheap when nothing changed.
export function snow(on) {
  const want = on && !lowMotion() ? snowPref() : 0;
  dark = document.documentElement.dataset.scheme !== "light";
  if (!canvas && !want) return;
  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.className = "snow";
    canvas.setAttribute("aria-hidden", "true");
    document.body.append(canvas);
    ctx = canvas.getContext("2d");
    addEventListener("resize", () => { if (level) size(); });
    document.addEventListener("visibilitychange", () => { if (!document.hidden && level && !frame) frame = requestAnimationFrame(tick); });
  }
  canvas.hidden = !want;
  if (want === level) return;
  level = want;
  if (!level) { cancelAnimationFrame(frame); frame = 0; ctx.clearRect(0, 0, canvas.width, canvas.height); return; }
  size();
  flakes = Array.from({ length: SNOW[level].n }, () => flake(true, innerWidth, innerHeight));
  if (!frame) frame = requestAnimationFrame(tick);
}

// The bottom bar of this device: any order; Timetable and Profile cannot be
// hidden (Profile holds the settings). Ideas start hidden.
export const FIXED_TABS = ["schedule", "profile"];
export function tabOrder(kind, all) {
  let saved = null;
  try { saved = JSON.parse(store.get("mgmk.tabs." + kind)); } catch { /* Default below. */ }
  const order = Array.isArray(saved?.order) ? saved.order.filter((name, i) => all.includes(name) && saved.order.indexOf(name) === i) : [];
  for (const name of all) if (!order.includes(name)) order.push(name);
  const hidden = new Set((Array.isArray(saved?.hidden) ? saved.hidden : ["ideas"]).filter(name => all.includes(name) && !FIXED_TABS.includes(name)));
  return { order, hidden };
}
export const saveTabOrder = (kind, order, hidden) => store.set("mgmk.tabs." + kind, JSON.stringify({ order, hidden: [...hidden] }));
export const resetTabOrder = kind => store.remove("mgmk.tabs." + kind);
