import { hidePast, capital, format, haptic, lessonsOf, longDate, minutes, noon, nowTime, person, roomName, lessonRoom, state, today, webApp, words, dayDiff } from "../model.js";
import { Banner, button, EmptyState, icon, make } from "../ui.js";
import { closeSheet, invalidateRoot, lowMotion, Sheet } from "../nav.js";
import { subjectId, subjectLabel } from "../subjects.js";
import { openTask, openTeacherTask, teacherTasks } from "./study.js";
import { lessonView, saveSplit } from "../subgroups.js";
import { holdSnow, OwlEmpty, sceneArt, winterSeason } from "../preview.js";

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
const metaOf = variant => [lessonRoom(variant), person(variant.teacher)].filter(Boolean).join(" · ");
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
        make("small", [lessonRoom(variant), variant.subgroup && w.subgroupNo(variant.subgroup)].filter(Boolean).join(" · ")));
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
  // A mark of this class from the PDF (ЛР, ЛП…) sits next to the subject.
  for (const note of event.notes ?? []) head.append(make("span", note, "tag lesson-mark"));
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
        make("small", lessonRoom(variant)));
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
const openAny = task => task.fromTeacher ? openTeacherTask(task) : openTask(task.id);
function HomeworkLink(own) {
  const w = words(), teacher = own.some(t => t.fromTeacher);
  const link = button(null, "hw-link" + (teacher ? " from-teacher" : ""), () => own.length === 1 ? openAny(own[0]) : taskList(own));
  const label = own.length > 1 ? w.hwCount(own.length) : teacher ? (state.lang === "en" ? "Homework from the teacher" : "ДЗ от преподавателя") : w.hwOpen;
  link.append(icon(teacher ? "cap" : "task"), make("span", label, "hw-label"), icon("chevron", "icon hw-chevron"));
  link.setAttribute("aria-label", w.homework + " · " + own[0].subject);
  return link;
}
function taskList(own) {
  Sheet(own[0].subject, parent => {
    const card = make("section", null, "card");
    // Own and the teacher's side by side: the label says whose it is.
    for (const task of own) {
      const row = button(null, "list-row hw-choice", () => { closeSheet(true); openAny(task); });
      const text = make("span", null, "row-label");
      text.append(make("small", task.fromTeacher ? task.teacher : (state.lang === "en" ? "Mine" : "Мое"), "hw-whose" + (task.fromTeacher ? " teacher" : "")),
        make("span", task.text, "clamp"));
      row.append(icon(task.fromTeacher ? "cap" : "task", "icon row-icon"), text, icon("chevron", "icon row-chevron"));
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
    const where = [kind !== "room" && lessonRoom(item), (item.groups ?? []).join(", ")].filter(Boolean).join(" · ");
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
  const active = time && event.start && event.end && event.start <= time && time < event.end;
  const row = make("div", null, "soft" + (active ? " active" : time && event.end <= time ? " past" : ""));
  if (event.start) row.dataset.hour = event.start;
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
const weekOf = date => offsetDate(date, -((noon(date).getUTCDay() + 6) % 7));
function WeekStrip(date, select, map) {
  const row = make("div", null, "week-strip"), monday = weekOf(date), currentDate = today();
  for (let n = 0; n < 6; n++) {
    const value = offsetDate(monday, n), known = map.get(value);
    const cell = button(null, "day-cell", () => select(value));
    cell.dataset.date = value;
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
function foldPast(box, cursor, date) {
  const rows = [...box.children];
  const past = rows.filter(row => row.classList.contains("past"));
  const count = past.filter(row => row.classList.contains("lesson")).length;
  if (!count) return;
  // During a break the Now card already shows its remaining time.
  const gap = rows[rows.indexOf(past[past.length - 1]) + 1];
  const toggle = button(null, "past-toggle", () => {
    cursor.expanded = cursor.expanded === date ? null : date;
    haptic("select");
    update();
  });
  toggle.append(icon("clock"), make("span", words().pastLessons(count)), icon("down"));
  function update() {
    const open = cursor.expanded === date;
    toggle.setAttribute("aria-expanded", String(open));
    for (const row of past) row.hidden = !open;
    if (gap?.classList.contains("pause")) gap.hidden = !open;
  }
  box.prepend(toggle);
  update();
}
function dayList(item, tasks, group, changed, view, cursor) {
  const w = words(), box = make("div", null, "day-list");
  if (item.truncated) {
    box.append(Banner(state.lang === "en" ? "Timetable shortened. Check the original PDF" : "Расписание сокращено. Сверьте занятия с PDF колледжа"));
    if (!item.events.length && !item.notes?.length) {
      const warning = dayBanner(item);
      if (warning) box.append(warning);
      return box;
    }
  }
  if (!item.events.length && item.notes?.length && !item.degraded) {
    box.append(NoteRow(item.notes));
    return box;
  }
  const note = dayBanner(item);
  if (note) box.append(note);
  const time = item.date === today() ? nowTime() : null;
  if (!item.events.length) {
    const empty = EmptyState(item.source !== "none" ? w.emptyDay : sunday(item.date) ? w.dayOff : item.date < today() ? w.nonePast : w.none);
    box.append(state.data?.preview ? OwlEmpty(empty) : empty);
  }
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
  if (time && cursor && hidePast()) foldPast(box, cursor, item.date);
  return box;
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
// The card follows everything that has its own time in the day: classes and
// the information or curator hour. During a pause it says so first ("Now:
// break, 5 min left") and names what comes next below, so the countdown is
// never read as the time until the break.
const timed = event => event.type === "lesson" || Boolean(event.subject && event.start && event.end);
const titleOf = (event, group) => event.type === "lesson" ? (lessonView(event, group).own ?? event).subject : event.subject;
function NowCard(day, group, slide, mode) {
  const w = words(), time = nowTime(), items = day.events.filter(timed);
  const at = items.findIndex(item => item.end > time), event = items[at];
  if (!event) return null;
  const lesson = event.type === "lesson";
  const view = lesson ? lessonView(event, group) : null, chosen = view?.own ?? event, running = event.start <= time;
  const card = button(null, "now" + (running ? " running" : ""), () => {
    const target = lesson ? '[data-lesson="' + event.number + '"]' : '[data-hour="' + event.start + '"]';
    slide.querySelector(target)?.scrollIntoView({block:"center",behavior:lowMotion() ? "instant" : "smooth"});
  });
  const head = make("div", null, "now-head"), left = minutes(running ? event.end : event.start) - minutes(time);
  const previous = items[at - 1], inBreak = !running && previous && previous.end <= time;
  const lunch = inBreak && day.events.some(item => item.type === "lunch" && item.start <= time && time < item.end);
  if (state.data.preview) return HeroCard(card, { event, lesson, view, chosen, running, inBreak, lunch, left, previous, time, mode, number: lesson ? lessonWord(day, event, group) : "" });
  head.append(make("span", running ? w.now : inBreak ? (lunch ? w.lunchNow : w.breakNow) : w.inMinutes(left), "now-label"),
    running || inBreak ? Count(w.left(left), w.duration(left)) : make("span", event.start, "now-time"));
  card.append(head);
  const title = text => {
    const strong = make("strong");
    if (inBreak) strong.append(make("small", w.upNext(event.start), "now-kicker"));
    strong.append(text);
    return strong;
  };
  if (view?.split && !view.own) {
    card.append(title(sameSubject(view.split) ? event.subject : [...new Set(view.split.variants.map(v => v.subject))].join(" / ")),
      make("span", w.splitCount(view.split.variants.length) + " · " + w.splitHint, "meta"));
  } else {
    card.append(title(chosen.subject));
    const meta = lesson ? metaOf(chosen) : "";
    if (meta) card.append(make("span", meta, "meta"));
  }
  if (running || inBreak) {
    const from = running ? event.start : previous.end, to = running ? event.end : event.start;
    const scale = make("div", null, "now-scale");
    scale.append(make("time", from), make("time", to));
    card.append(Wave(share(from, to, time)), scale);
  }
  const next = running && items[at + 1];
  if (next) card.append(make("span", w.next + ": " + titleOf(next, group) + " · " + next.start, "now-next"));
  return card;
}
// A long subject shrinks until its longest word fits the line, so
// «Производственное» never breaks in the middle. Refits on resize.
const fitted = new WeakMap();
const fitObserver = typeof ResizeObserver === "function" ? new ResizeObserver(entries => entries.forEach(entry => fit(entry.target))) : null;
function fit(node) {
  const width = node.clientWidth;
  if (!width || fitted.get(node) === width) return;
  fitted.set(node, width);
  node.classList.remove("tight");
  node.style.fontSize = "";
  let size = parseFloat(getComputedStyle(node).fontSize);
  while (node.scrollWidth > width + 1 && size > 17) node.style.fontSize = --size + "px";
  if (node.scrollWidth > width + 1) node.classList.add("tight");
}
// The web font arrives later and is wider than the fallback: fit again.
const refitAll = () => document.querySelectorAll(".hero-title").forEach(node => { fitted.delete(node); fit(node); });
document.fonts?.addEventListener?.("loadingdone", refitAll);
document.fonts?.ready?.then(refitAll, () => {});
function fitTitle(node) {
  if (fitObserver) fitObserver.observe(node);
  return node;
}
// Preview: the compact card from the design. A scene on the right in winter,
// the class in large type, the room and the teacher, the wave and time left.
// A lesson number in the PDF is a 45-minute lesson. Two lessons of the same
// subject in one pair (1–2, 3–4…) make a pair; otherwise it is a lesson.
function lessonWord(day, event, group) {
  const n = event.number, en = state.lang === "en";
  if (!(n > 0)) return "";
  const partner = day.events.find(e => e.type === "lesson" && e.number === (n % 2 ? n + 1 : n - 1));
  if (partner && titleOf(partner, group) === titleOf(event, group)) return en ? "pair " + Math.ceil(n / 2) : Math.ceil(n / 2) + "-я пара";
  return en ? "lesson " + n : n + "-й урок";
}
function HeroCard(card, { event, lesson, view, chosen, running, inBreak, lunch, left, previous, time, mode, number }) {
  const w = words(), en = state.lang === "en";
  card.classList.add("hero");
  if (winterSeason()) { card.classList.add("with-art"); card.append(sceneArt()); }
  const label = make("span", null, "now-label");
  // A long gap between the teacher's classes is a free window, not a break.
  const gap = inBreak ? minutes(event.start) - minutes(previous.end) : 0;
  const pause = lunch ? w.lunchNow : mode === "teacher" && gap > WINDOW ? (en ? "Free window" : "Окно") : w.breakNow;
  label.append(make("i"), running ? [w.now, number].filter(Boolean).join(" · ") : inBreak ? pause : w.inMinutes(left));
  card.append(label);
  const split = view?.split && !view.own;
  const title = split ? (sameSubject(view.split) ? event.subject : [...new Set(view.split.variants.map(v => v.subject))].join(" / ")) : chosen.subject;
  card.append(fitTitle(make("strong", title, "hero-title")));
  if (split) card.append(make("span", w.splitCount(view.split.variants.length) + " · " + w.splitHint, "hero-by"));
  else if (lesson) {
    const room = roomName(chosen.room);
    if (room) {
      const where = make("span", null, "hero-where");
      where.append(icon("pin"), /^\d/u.test(room) ? (en ? "Room " : "Кабинет ") + room : room);
      card.append(where);
    }
    // The teacher sees whom they teach; a student sees who teaches.
    const by = mode === "teacher" ? (event.slot ?? [event]).flatMap(item => item.groups ?? []).filter((g, i, all) => all.indexOf(g) === i).join(", ")
      : person(chosen.teacher);
    if (by) card.append(make("span", by, "hero-by"));
  }
  const from = inBreak ? previous.end : event.start, to = inBreak ? event.start : event.end;
  if (running || inBreak) card.append(Wave(share(from, to, time)));
  const foot = make("span", null, "hero-foot");
  foot.append(make("b", running || inBreak ? w.left(left) : number ? capital(number) : event.subject), make("span", from + " – " + to));
  card.append(foot);
  return card;
}
function DayHeader(date, heading, preliminary, action) {
  const w = words(), box = make("header", null, "title day-title"), text = make("div", null, "title-text");
  const shift = dayDiff(today(), date);
  const relative = shift === 0 ? w.today : shift === 1 ? w.tomorrow : shift === -1 ? w.yesterday : null;
  const dayMonth = format({ day: "numeric", month: "long" }).format(noon(date));
  text.append(make("h1", heading || capital(format({ weekday: "long" }).format(noon(date)))));
  // One line on every width: a narrow header shortens the month, then the date
  // gives way (ellipsis); the tag never wraps under it.
  const hint = make("p", null, "title-hint" + (preliminary ? " with-tag" : ""));
  const line = month => heading ? capital(longDate(date)) : [month, relative?.toLowerCase()].filter(Boolean).join(" · ");
  const when = make("span", null, "hint-date");
  when.append(make("span", line(dayMonth), "hint-long"));
  if (preliminary && !heading) when.append(make("span", line(format({ day: "numeric", month: "short" }).format(noon(date))), "hint-short"));
  hint.append(when);
  if (preliminary) hint.append(make("span", w.plan, "tag"));
  text.append(hint);
  box.append(text);
  if (action) box.append(action());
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
export function DayPager(days, cursor, { own = false, heading, view = "group", now = own, action } = {}) {
  const shell = make("div", null, "day-view");
  const map = new Map(days.map(d => [d.date, labelled(d)]));
  const fallback = date => map.get(date) ?? { date, events: [], source: "none" };
  // Preview: a teacher's task for the group marks the class too.
  const tasks = own ? [...state.data.homework, ...teacherTasks()].filter(t => !t.done) : [];
  const group = own ? state.data.group.id : null;
  let enter = 0;
  // The neighbor days are built while the phone is idle, so a swipe starts
  // without building a page; the page slid in becomes the new day as is.
  let prepared = new Map(), reuse = null, generation = 0;
  function select(date) { cursor.date = date; draw(); }
  const turnAt = () => Math.min(65, innerWidth * .16);
  // Today's card is part of today's page, so it slides away with it.
  function page(day, changed) {
    const list = dayList(day, tasks, group, changed, view, now ? cursor : null);
    list.dataset.date = day.date;
    const card = now && day.date === today() ? NowCard(view === "teacher" ? { ...day, events: mergeSlots(day.events) } : day, group, list, view) : null;
    if (card) list.prepend(card);
    return list;
  }
  function draw() {
    const date = cursor.date ?? defaultDay(days), current = fallback(date);
    // Keep an open day in place when its final class ends.
    if (now && date === today() && hidePast()) cursor.date = date;
    // An empty Sunday is not a page to swipe through; it shows only when it is the open day.
    const keys = [...new Set([...map.keys(), date])]
      .filter(key => key === date || !sunday(key) || fallback(key).events.length).sort(), at = keys.indexOf(date);
    const changed = number => {
      draw();
      shell.querySelector('[data-lesson="' + number + '"]')?.scrollIntoView({block:"nearest"});
    };
    const ready = reuse?.dataset.date === date ? reuse : null;
    reuse = null;
    if (ready) { ready.classList.remove("neighbor"); ready.inert = false; ready.style.transform = ""; }
    const pager = make("div", null, "day-pager"), slide = ready ?? page(current, changed);
    prepared = new Map();
    const turn = ++generation;
    (window.requestIdleCallback ?? (fn => setTimeout(fn, 250)))(() => {
      if (turn !== generation || !shell.isConnected) return;
      for (const key of [keys[at + 1], keys[at - 1]]) if (key && !prepared.has(key)) prepared.set(key, page(fallback(key), changed));
    });
    pager.append(slide);
    const hint = own && keys.length > 1 && !swipeKnown() ? SwipeHint() : null;
    let strip = WeekStrip(date, select, map);
    let header = DayHeader(date, heading, current.preliminary, action);
    shell.replaceChildren(header, strip, ...(hint ? [hint] : []), pager);
    // While the finger is past the turning point, the title and the week strip
    // already show the day it turns to; back under it, they show this one again.
    let shown = date;
    const show = value => {
      if (value === shown) return;
      const fresh = DayHeader(value, heading, fallback(value).preliminary, action);
      header.replaceWith(fresh); header = fresh;
      if (weekOf(shown) !== weekOf(value)) {
        const nextStrip = WeekStrip(value, select, map);
        strip.replaceWith(nextStrip); strip = nextStrip;
        weekSwipe(strip, value, keys);
      } else {
        for (const cell of strip.querySelectorAll(".day-cell")) cell.setAttribute("aria-pressed", String(cell.dataset.date === value));
      }
      shown = value;
      haptic("select");
    };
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
        if (neighbor) { neighbor.remove(); prepared.set(target, neighbor); }
        neighbor = null; target = next;
        if (next) {
          neighbor = prepared.get(next) ?? page(fallback(next), changed); prepared.delete(next);
          neighbor.classList.add("neighbor"); neighbor.inert = true; pager.append(neighbor);
          // The pager is as tall as the taller day while both are on screen, so a
          // long day slides in whole instead of being cut and then jumping.
          pager.style.minHeight = Math.max(slide.offsetHeight, neighbor.offsetHeight) + "px";
        }
      }
      if (!touch.dx) holdSnow(true);
      touch.dx = next ? dx : 0;
      show(next && Math.abs(dx) > turnAt() ? next : date);
      if (!next) { slide.style.transform = ""; return; }
      try { if (!shell.hasPointerCapture(e.pointerId)) shell.setPointerCapture(e.pointerId); } catch { /* Released pointer. */ }
      slide.style.transform = "translateX(" + dx + "px)";
      neighbor.style.transform = "translateX(calc(" + (dx < 0 ? "100%" : "-100%") + " + " + dx + "px))";
    };
    function release(commit) {
      holdSnow(false);
      if (!touch) return;
      const dx = touch.dx; touch = null;
      if (!neighbor || !dx) return;
      const advance = commit && Math.abs(dx) > turnAt();
      if (!advance) show(date);
      // A cancelled turn only slides back; nothing is rebuilt.
      const finish = () => {
        if (advance) { learnSwipe(); reuse = neighbor; select(target); return; }
        finishing = false; settle = null;
        slide.style.transform = ""; pager.style.minHeight = "";
        if (neighbor) { neighbor.remove?.(); prepared.set(target, neighbor); }
        neighbor = null; target = undefined;
      };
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
