import { capital, format, haptic, lessonsOf, longDate, minutes, noon, nowTime, person, roomName, state, today, webApp, words, dayDiff } from "../model.js";
import { Banner, button, EmptyState, icon, make } from "../ui.js";
import { closeSheet, invalidateRoot, lowMotion, Sheet } from "../nav.js";
import { subjectId, subjectLabel } from "../subjects.js";
import { openTask } from "./study.js";
import { lessonView, saveSplit } from "../subgroups.js";

export function defaultDay(days, date = today(), time = nowTime()) {
  if (lessonsOf(days.find(day => day.date === date)).some(lesson => lesson.end > time)) return date;
  return days.filter(day => day.date > date && lessonsOf(day).length).map(day => day.date).sort()[0] ?? date;
}
const share = (start, end, time) => Math.max(0, Math.min(1, (minutes(time) - minutes(start)) / ((minutes(end) - minutes(start)) || 1)));
// The passed part of a class is a moving wave, the rest a flat track.
const WAVE_STEP = 24;
let wavePath;
function Wave(part) {
  const box = make("div", null, "wave");
  box.style.setProperty("--p", (part * 100).toFixed(2) + "%");
  if (!wavePath) {
    wavePath = "M0 6";
    for (let x = 0; x < 1600; x += WAVE_STEP) wavePath += " q" + WAVE_STEP / 4 + " -4.5 " + WAVE_STEP / 2 + " 0 t" + WAVE_STEP / 2 + " 0";
  }
  const fill = make("div", null, "wave-fill");
  fill.innerHTML = '<svg width="1600" height="12" aria-hidden="true"><path d="' + wavePath + '"/></svg>';
  box.append(make("span", null, "wave-track"), fill, make("span", null, "wave-dot"));
  box.setAttribute("role", "progressbar");
  box.setAttribute("aria-valuenow", String(Math.round(part * 100)));
  box.setAttribute("aria-valuemin", "0"); box.setAttribute("aria-valuemax", "100");
  return box;
}
export function dayBanner(day) {
  const notes = day.notes ?? [];
  const text = day.degraded ? [words().degraded, ...notes.filter(n => !n.startsWith("Часть расписания группы не разобралась"))] : notes;
  if (!text.length) return null;
  const banner = Banner(text.join("\n"));
  if (day.degraded && /^https:\/\//iu.test(day.pdfUrl ?? "")) banner.append(button(words().pdfOpen, "link", () => webApp?.openLink?.(day.pdfUrl)));
  return banner;
}
const roomText = raw => {
  const room = roomName(raw);
  return room && (/^\d/u.test(room) ? (state.lang === "en" ? "Rm " : "каб. ") : "") + room;
};
const metaOf = variant => [roomText(variant.room), person(variant.teacher)].filter(Boolean).join(" · ");
const sameSubject = split => new Set(split.variants.map(v => subjectId(v.subject))).size === 1;

// One question per split: which teacher is yours. The answer stays on this device.
function chooseSplit(split, group, done) {
  const w = words();
  Sheet(w.splitTitle, parent => {
    parent.append(make("p", w.splitQuestion(split.variants.length), "sheet-lead"));
    const list = make("div", null, "options");
    for (const variant of split.variants) {
      const option = button(null, "option", () => pick(variant));
      option.append(make("strong", [!sameSubject(split) && variant.subject, person(variant.teacher) || variant.subject].filter(Boolean).join(" · ")),
        make("small", [roomText(variant.room), variant.subgroup && w.subgroupNo(variant.subgroup)].filter(Boolean).join(" · ")));
      list.append(option);
    }
    parent.append(list, button(w.allSplits, "link block", () => pick("all")));
  });
  function pick(variant) {
    saveSplit(group, split.family, variant);
    closeSheet(true);
    invalidateRoot("study"); invalidateRoot("schedule");
    done();
  }
}

// Each task gets one badge a day: on the next class of its subject that has
// not ended yet, or on the last one once they all have.
function badgePlaces(events, tasks, group, time) {
  const places = new Map();
  for (const task of tasks) {
    const matches = events.filter(event => event.type === "lesson"
      && lessonView(event, group).variants.some(v => subjectId(v.subject) === subjectId(task.subject)));
    const place = matches.find(event => !time || event.end > time) ?? matches[matches.length - 1];
    if (place) places.set(task.id, place);
  }
  return places;
}

function LessonRow(event, time, tasks, group, changed, places = new Map(), kind = "group") {
  if (event.slot?.length > 1) return SlotRow(event, time, kind);
  const w = words(), active = time && event.start <= time && time < event.end;
  const row = make("article", null, "lesson" + (active ? " active" : time && event.end <= time ? " past" : ""));
  const when = LessonTime(event), body = make("div", null, "lesson-body");
  const view = lessonView(event, group);
  const several = view.variants.length > 1, uniform = sameSubject({ variants: view.variants });
  const head = make("div", null, "lesson-head");
  head.append(make("strong", uniform ? view.variants[0].subject : [...new Set(view.variants.map(v => v.subject))].join(" / "), "subject"));
  const own = tasks.filter(t => places.get(t.id) === event);
  body.append(head);
  if (!several) {
    const meta = metaOf(view.variants[0]);
    if (meta) body.append(make("p", meta, "meta"));
  } else {
    const list = make("ul", null, "variants");
    for (const variant of view.variants) {
      const item = make("li");
      item.append(make("span", [!uniform && variant.subject, person(variant.teacher)].filter(Boolean).join(" · ") || variant.subject),
        make("small", roomText(variant.room)));
      list.append(item);
    }
    body.append(list);
  }
  if (view.split) {
    const label = view.own ? w.splitMine : view.choice?.all ? w.splitAll : view.choice ? w.missingSplit : w.splitPick;
    const pick = button(null, "split-pick" + (view.choice ? "" : " ask"), () => chooseSplit(view.split, group, () => changed(event.number)));
    pick.append(make("span", label), icon("chevron"));
    body.append(pick);
  }
  if (event.groups?.length) body.append(make("p", event.groups.join(", "), "meta"));
  if (own.length) body.append(HomeworkLink(own));
  if (active) body.append(Wave(share(event.start, event.end, time)));
  row.append(when, body);
  return row;
}
function LessonTime(event) {
  const when = make("div", null, "when");
  if (event.number > 0) when.append(make("b", String(event.number), "num"));
  when.append(make("time", event.start), make("time", event.end));
  return when;
}

function NoteRow([first, ...rest]) {
  const card = make("article", null, "lesson lesson-note"), body = make("div", null, "lesson-body");
  body.append(make("strong", first, "subject"), ...rest.map(note => make("p", note, "meta")));
  card.append(body);
  return card;
}
// A full-width bar in the text column of the class, so it lines up with the
// subject and the room. Several tasks say how many and open a short list.
function HomeworkLink(own) {
  const w = words(), link = button(null, "hw-link", () => own.length === 1 ? openTask(own[0].id) : taskList(own));
  link.append(icon("task"), make("span", own.length === 1 ? w.hwOpen : w.hwCount(own.length), "hw-label"), icon("chevron", "icon hw-chevron"));
  link.setAttribute("aria-label", w.homework + " · " + own[0].subject);
  return link;
}
function taskList(own) {
  Sheet(own[0].subject, parent => {
    const card = make("section", null, "card");
    for (const task of own) {
      const row = button(null, "list-row", () => { closeSheet(true); openTask(task.id); });
      row.append(make("span", task.text, "row-label clamp"), icon("chevron", "icon row-chevron"));
      card.append(row);
    }
    parent.append(card);
  });
}
// A room or a teacher can have several classes at once (a gym with three
// groups). They form one row: the subject, then who teaches whom; a long
// list shows two entries and opens the rest on tap.
function SlotRow(event, time, kind) {
  const w = words(), active = time && event.start <= time && time < event.end;
  const row = make("article", null, "lesson" + (active ? " active" : time && event.end <= time ? " past" : ""));
  const when = LessonTime(event), body = make("div", null, "lesson-body"), head = make("div", null, "lesson-head");
  head.append(make("strong", [...new Set(event.slot.map(item => item.subject))].join(" / "), "subject"));
  const groups = new Set(event.slot.flatMap(item => item.groups ?? []));
  body.append(head, make("p", w.groupCount(groups.size), "meta"));
  const list = make("ul", null, "variants");
  const entry = item => {
    const line = make("li");
    const where = [kind !== "room" && roomText(item.room), (item.groups ?? []).join(", ")].filter(Boolean).join(" · ");
    line.append(make("span", person(item.teacher) || item.subject), make("small", where));
    return line;
  };
  const shown = event.slot.length > 3 ? event.slot.slice(0, 2) : event.slot;
  list.append(...shown.map(entry));
  body.append(list);
  if (shown.length < event.slot.length) {
    const more = button(null, "split-pick ask", () => { list.replaceChildren(...event.slot.map(entry)); more.remove(); });
    more.append(make("span", w.showMore(event.slot.length - shown.length)), icon("chevron"));
    body.append(more);
  }
  if (active) body.append(Wave(share(event.start, event.end, time)));
  row.append(when, body);
  return row;
}
function mergeSlots(events) {
  const merged = [];
  for (const event of events) {
    const last = merged[merged.length - 1];
    if (event.type === "lesson" && last?.type === "lesson" && last.start === event.start && last.end === event.end) last.slot.push(event);
    else merged.push(event.type === "lesson" ? { ...event, slot: [event] } : event);
  }
  return merged;
}
// The curator and information hours are events of the day with their own time.
function HourRow(event, label, time) {
  const row = make("div", null, "soft" + (time && event.end <= time ? " past" : ""));
  const when = make("div", null, "when");
  if (event.start) when.append(make("time", event.start));
  if (event.end) when.append(make("time", event.end));
  row.append(when, make("span", label, "soft-label"));
  return row;
}
// Every pause between classes looks the same: a centered capsule with its
// length. Lunch is the same capsule with a mark; a long gap is a free window.
function Pause(label, length, kind = "break", past = false) {
  const box = make("div", null, "pause " + kind + (past ? " past" : ""));
  box.append(make("span", label + (length > 0 ? " · " + words().duration(length) : "")));
  return box;
}
const WINDOW = 30;
const gapLabel = (length, view) => length <= WINDOW ? words().break : view === "room" ? words().roomFree : words().window;

const sunday = date => noon(date).getUTCDay() === 0;
const offsetDate = (date, offset) => new Date(noon(date).valueOf() + offset * 86400000).toISOString().slice(0,10);
function WeekStrip(date, select, map) {
  const row = make("div", null, "week-strip"), weekday = noon(date).getUTCDay(), currentDate = today();
  const monday = offsetDate(date, -(weekday === 0 ? 6 : weekday - 1));
  for (let n = 0; n < 6; n++) {
    const value = offsetDate(monday, n), known = map.get(value);
    const cell = button(null, "day-cell", () => select(value));
    cell.setAttribute("aria-pressed", String(value === date));
    cell.append(make("small", format({ weekday: "short" }).format(noon(value)).replace(".", "")), make("b", String(noon(value).getUTCDate())));
    if (value < currentDate) cell.classList.add("past");
    if (value === currentDate) { cell.classList.add("today"); cell.setAttribute("aria-current", "date"); }
    if (!known || known.source === "none") cell.classList.add("blank");
    cell.setAttribute("aria-label", longDate(value));
    row.append(cell);
  }
  return row;
}
function dayList(item, tasks, group, changed, view) {
  const w = words(), box = make("div", null, "day-list");
  if (!item.events.length && item.notes?.length && !item.degraded) {
    box.append(NoteRow(item.notes));
    return box;
  }
  const note = dayBanner(item);
  if (note) box.append(note);
  const time = item.date === today() ? nowTime() : null;
  if (!item.events.length) box.append(EmptyState(item.source !== "none" ? w.emptyDay
    : sunday(item.date) ? w.dayOff : item.date < today() ? w.nonePast : w.none));
  let previous;
  const places = badgePlaces(item.events, tasks.filter(t => t.date === item.date), group, time);
  for (const event of view === "room" || view === "teacher" ? mergeSlots(item.events) : item.events) {
    if (event.type === "lesson") {
      if (previous?.type === "lesson" && previous.end < event.start) {
        const length = minutes(event.start) - minutes(previous.end);
        box.append(Pause(gapLabel(length, view), length, length <= WINDOW ? "break" : "window", Boolean(time) && event.start <= time));
      }
      const row = LessonRow(event, time, tasks, group, changed, places, view);
      row.dataset.lesson = event.number;
      box.append(row);
    } else {
      const duration = event.start && event.end ? minutes(event.end) - minutes(event.start) : 0;
      const past = Boolean(time && event.end && event.end <= time);
      if (event.subject) box.append(HourRow(event, event.subject, time));
      else box.append(Pause(event.type === "lunch" ? w.lunch : w.break, duration, event.type === "lunch" ? "lunch" : "break", past));
    }
    previous = event;
  }
  return box;
}
const clockOf = total => String(Math.floor(total / 60)).padStart(2, "0") + ":" + String(total % 60).padStart(2, "0");

// These synthetic days are created only for rendering the Schedule tab.
function demoDays(date, time) {
  const now = minutes(time), start = now - now % 45, w = words();
  const next = offsetDate(date, 1), practice = sunday(next) ? offsetDate(next, 1) : next;
  const events = [
    { type: "lesson", number: 1, start: start - 55, end: start - 10, subject: w.demoMath },
    { type: "lesson", number: 2, start, end: start + 45, subject: w.demoSubject },
    { type: "lesson", number: 3, start: start + 55, end: start + 100, subject: w.demoHistory },
    { type: "lunch", start: start + 100, end: start + 130 },
    { type: "lesson", number: 4, start: start + 130, end: start + 175, subject: w.demoLater },
  ].filter(event => event.end > 0 && (event.type === "lunch" ? event.end <= 1440 : event.start < 1440))
    .map(event => ({ ...(event.type === "lesson" ? { room: "301", teacher: w.demoMeta, variants: [] } : {}), ...event,
      start: clockOf(Math.max(0, event.start)), end: clockOf(Math.min(1440, event.end)) }));
  const weekday = noon(practice).getUTCDay();
  const bells = [["08:15", "09:00"], ["09:10", "09:55"],
    weekday === 6 ? ["10:15", "11:00"] : ["10:05", "10:50"],
    weekday === 4 ? ["11:40", "12:25"] : ["11:10", "11:55"]];
  const practiceEvents = bells.map(([start, end], index) => ({
    type: "lesson", number: index + 1, start, end, subject: w.demoPractice,
    room: w.demoWorkshop, teacher: w.demoMeta, variants: [],
  }));
  return [{ date, source: "demo", events }, { date: practice, source: "demo", events: practiceEvents }];
}

function Count(text, duration) {
  const box = make("span", null, "now-time"), at = text.indexOf(duration);
  if (at < 0) { box.textContent = text; return box; }
  const before = text.slice(0, at).trim(), after = text.slice(at + duration.length).trim();
  if (before) box.append(make("small", before), " ");
  box.append(make("b", duration));
  if (after) box.append(" ", make("small", after));
  return box;
}
function NowCard(day, group, slide) {
  const w = words(), time = nowTime(), lessons = lessonsOf(day);
  const at = lessons.findIndex(lesson => lesson.end > time), event = lessons[at];
  if (!event) return null;
  const view = lessonView(event, group), chosen = view.own ?? event, running = event.start <= time;
  const card = button(null, "now" + (running ? " running" : ""), () => {
    slide.querySelector('[data-lesson="' + event.number + '"]')?.scrollIntoView({block:"center",behavior:lowMotion() ? "instant" : "smooth"});
  });
  const head = make("div", null, "now-head"), left = minutes(running ? event.end : event.start) - minutes(time);
  const previous = lessons[at - 1], inBreak = !running && previous && previous.end <= time;
  head.append(make("span", running ? w.now : inBreak ? w.breakNow : w.inMinutes(left), "now-label"),
    running ? Count(w.left(left), w.duration(left)) : inBreak ? Count(w.inMinutes(left), w.duration(left)) : make("span", event.start, "now-time"));
  card.append(head);
  if (view.split && !view.own) {
    card.append(make("strong", sameSubject(view.split) ? event.subject : [...new Set(view.split.variants.map(v => v.subject))].join(" / ")),
      make("span", w.splitCount(view.split.variants.length) + " · " + w.splitHint, "meta"));
  } else {
    card.append(make("strong", chosen.subject));
    const meta = metaOf(chosen);
    if (meta) card.append(make("span", meta, "meta"));
  }
  if (running || inBreak) {
    const from = running ? event.start : previous.end, to = running ? event.end : event.start;
    const scale = make("div", null, "now-scale");
    scale.append(make("time", from), make("time", to));
    card.append(Wave(share(from, to, time)), scale);
  }
  const next = running && lessons[at + 1];
  if (next) {
    const nextView = lessonView(next, group), nextSubject = (nextView.own ?? next).subject;
    card.append(make("span", w.next + ": " + nextSubject + " · " + next.start, "now-next"));
  }
  return card;
}
function DayHeader(date, heading, preliminary) {
  const w = words(), box = make("header", null, "title day-title"), text = make("div", null, "title-text");
  const shift = dayDiff(today(), date);
  const relative = shift === 0 ? w.today : shift === 1 ? w.tomorrow : shift === -1 ? w.yesterday : null;
  const dayMonth = format({ day: "numeric", month: "long" }).format(noon(date));
  text.append(make("h1", heading || capital(format({ weekday: "long" }).format(noon(date)))));
  const hint = make("p", heading ? capital(longDate(date)) : [dayMonth, relative?.toLowerCase()].filter(Boolean).join(" · "), "title-hint");
  if (preliminary) hint.append(make("span", w.plan, "tag"));
  text.append(hint);
  box.append(text);
  return box;
}
// Days can be swiped; the hint says so until the first swipe or a tap on it.
const hintKey = "mgmk.hint.swipe";
const swipeKnown = () => { try { return localStorage.getItem(hintKey) === "1"; } catch { return true; } };
const learnSwipe = () => { try { localStorage.setItem(hintKey, "1"); } catch { /* Optional. */ } };
function SwipeHint() {
  const hint = button(null, "swipe-hint", () => { learnSwipe(); hint.remove(); });
  hint.append(icon("back"), make("span", words().swipeHint), icon("chevron"));
  return hint;
}
// Lessons show one name per subject wherever they come from. The copy is made
// once per day object, so the minute redraw does not redo it.
const named = new WeakMap();
function labelled(day) {
  if (!named.has(day)) named.set(day, { ...day, events: day.events.map(event => event.type !== "lesson" ? event : {
    ...event, subject: subjectLabel(event.subject), variants: (event.variants ?? []).map(variant => ({ ...variant, subject: subjectLabel(variant.subject) })),
  }) });
  return named.get(day);
}
const EASE = "cubic-bezier(.2,.8,.25,1)";
export function DayPager(days, cursor, { own = false, demo = false, heading, view = "group" } = {}) {
  const shell = make("div", null, "day-view");
  const map = new Map(days.map(d => [d.date, labelled(d)]));
  const demoDate = own && demo ? today() : null;
  if (demoDate) for (const day of demoDays(demoDate, nowTime())) map.set(day.date, day);
  const fallback = date => map.get(date) ?? { date, events: [], source: "none" };
  const tasks = own ? state.data.homework.filter(t => !t.done) : [];
  const group = own ? state.data.group.id : null;
  let enter = 0;
  function select(date) { cursor.date = date; draw(); }
  function draw() {
    const date = cursor.date ?? demoDate ?? defaultDay(days), current = fallback(date);
    // An empty Sunday is not a page to swipe through; it shows only when it is the open day.
    const keys = [...new Set([...map.keys(), date])]
      .filter(key => key === date || !sunday(key) || fallback(key).events.length).sort(), at = keys.indexOf(date);
    const changed = number => {
      draw();
      shell.querySelector('[data-lesson="' + number + '"]')?.scrollIntoView({block:"nearest"});
    };
    const pager = make("div", null, "day-pager"), slide = dayList(current, tasks, group, changed, view);
    pager.append(slide);
    const now = own && date === today() ? NowCard(current, group, slide) : null;
    const hint = own && keys.length > 1 && !swipeKnown() ? SwipeHint() : null;
    const strip = WeekStrip(date, select, map);
    shell.replaceChildren(DayHeader(date, heading, current.preliminary), strip, ...(hint ? [hint] : []), ...(now ? [now] : []), pager);
    weekSwipe(strip, date, keys);
    // A new week slides in from the side it was swiped to.
    if (enter && !lowMotion()) {
      const from = { transform: "translateX(" + enter * 24 + "%)", opacity: 0 }, to = { transform: "none", opacity: 1 };
      strip.animate([from, to], { duration: 220, easing: EASE });
      slide.animate([from, to], { duration: 220, easing: EASE });
    }
    enter = 0;
    // The whole screen below the title turns the day, not only the list of
    // classes: a short day leaves empty space that must swipe too.
    let touch, neighbor, target, finishing = false, settle = null;
    const down = e => {
      if (finishing) {
        // A quick next swipe ends the running turn at once and starts on the
        // new day, instead of being dropped until the animation is over.
        settle?.();
        if (shell.onpointerdown !== down) shell.onpointerdown(e);
        return;
      }
      if (e.isPrimary && e.clientX > 28 && !e.target.closest(".week-strip")) touch = { x: e.clientX, y: e.clientY, dx: 0 };
    };
    shell.onpointerdown = down;
    shell.onpointermove = e => {
      if (!touch || !e.isPrimary) return;
      const dx = e.clientX - touch.x;
      if (!touch.dx && Math.abs(e.clientY - touch.y) > Math.max(8, Math.abs(dx))) { touch = null; return; }
      if (!touch.dx && Math.abs(dx) <= 8) return;
      const next = keys[at + (dx < 0 ? 1 : -1)];
      if (next !== target) {
        neighbor?.remove(); neighbor = null; target = next;
        if (next) {
          neighbor = dayList(fallback(next), tasks, group, changed, view); neighbor.classList.add("neighbor"); neighbor.inert = true; pager.append(neighbor);
          // The pager is as tall as the taller day while both are on screen, so a
          // long day slides in whole instead of being cut and then jumping.
          pager.style.minHeight = Math.max(slide.offsetHeight, neighbor.offsetHeight) + "px";
        }
      }
      touch.dx = next ? dx : 0;
      if (!next) { slide.style.transform = ""; return; }
      try { if (!shell.hasPointerCapture(e.pointerId)) shell.setPointerCapture(e.pointerId); } catch { /* Released pointer. */ }
      slide.style.transform = "translateX(" + dx + "px)";
      neighbor.style.transform = "translateX(calc(" + (dx < 0 ? "100%" : "-100%") + " + " + dx + "px))";
    };
    function release(commit) {
      if (!touch) return;
      const dx = touch.dx; touch = null;
      if (!neighbor || !dx) return;
      const advance = commit && Math.abs(dx) > Math.min(65, innerWidth * .16);
      const finish = () => { if (advance) { learnSwipe(); select(target); } else draw(); };
      if (lowMotion()) { finish(); return; }
      finishing = true;
      const duration = 180, dir = dx < 0 ? 1 : -1;
      const moves = [
        neighbor.animate([{ transform: neighbor.style.transform }, { transform: "translateX(" + (advance ? 0 : dir * 100) + "%)" }], { duration, fill: "forwards", easing: EASE }),
        slide.animate([{ transform: slide.style.transform }, { transform: "translateX(" + (advance ? -dir * 100 : 0) + "%)" }], { duration, fill: "forwards", easing: EASE }),
      ];
      let settled = false;
      settle = () => {
        if (settled) return;
        settled = true;
        moves.forEach(move => move.cancel());
        finish();
      };
      moves[1].onfinish = settle;
      // A backgrounded WebView may never finish the animation; the day still turns.
      setTimeout(settle, duration + 220);
    }
    shell.onpointerup = () => release(true);
    shell.onpointercancel = () => release(false);
  }
  // The week strip follows the finger and turns the week: the same weekday
  // of the next or previous week, or its first loaded day. Without a loaded
  // week it only stretches a little and comes back.
  function weekSwipe(strip, date, keys) {
    const weekOf = value => offsetDate(value, -((noon(value).getUTCDay() + 6) % 7));
    const targetWeek = step => {
      const wanted = offsetDate(date, step * 7), monday = weekOf(wanted);
      if (keys.includes(wanted)) return wanted;
      return keys.find(key => weekOf(key) === monday) ?? null;
    };
    let drag = null, settling = false;
    strip.onpointerdown = e => { if (e.isPrimary && !settling) drag = { x: e.clientX, y: e.clientY, dx: 0, moved: false }; };
    strip.onpointermove = e => {
      if (!drag || !e.isPrimary) return;
      const dx = e.clientX - drag.x;
      if (!drag.moved) {
        if (Math.abs(e.clientY - drag.y) > Math.max(8, Math.abs(dx))) { drag = null; return; }
        if (Math.abs(dx) <= 8) return;
        drag.moved = true;
        try { strip.setPointerCapture(e.pointerId); } catch { /* Released pointer. */ }
      }
      drag.target = targetWeek(dx < 0 ? 1 : -1);
      drag.dx = dx;
      strip.style.transform = "translateX(" + (drag.target ? dx : dx / 4) + "px)";
      strip.style.opacity = String(drag.target ? 1 - Math.min(.5, Math.abs(dx) / strip.offsetWidth) : 1);
    };
    const release = commit => {
      const gesture = drag; drag = null;
      if (!gesture?.moved) return;
      // The finger moved: the tap must not also pick the day under it.
      const swallow = e => { e.stopPropagation(); e.preventDefault(); };
      strip.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => strip.removeEventListener("click", swallow, { capture: true }), 0);
      const advance = commit && gesture.target && Math.abs(gesture.dx) > Math.min(60, innerWidth * .15);
      const dir = gesture.dx < 0 ? 1 : -1;
      const from = { transform: strip.style.transform || "none", opacity: strip.style.opacity || "1" };
      strip.style.transform = ""; strip.style.opacity = "";
      const turn = () => { haptic("select"); enter = dir; select(gesture.target); };
      if (lowMotion()) { if (advance) turn(); return; }
      if (!advance) { strip.animate([from, { transform: "none", opacity: 1 }], { duration: 200, easing: EASE }); return; }
      // A backgrounded WebView may never finish the animation; the week still turns.
      settling = true;
      let turned = false;
      const once = () => { if (!turned) { turned = true; settling = false; turn(); } };
      setTimeout(once, 400);
      strip.animate([from, { transform: "translateX(" + -dir * 40 + "%)", opacity: 0 }], { duration: 140, easing: EASE, fill: "forwards" }).onfinish = once;
    };
    strip.onpointerup = () => release(true);
    strip.onpointercancel = () => release(false);
  }
  draw();
  return shell;
}
