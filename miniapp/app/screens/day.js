import { capital, format, lessonsOf, longDate, minutes, noon, nowTime, person, roomName, state, today, webApp, words } from "../model.js";
import { Banner, button, Chip, EmptyState, LargeTitle, make } from "../ui.js";
import { invalidateRoot, lowMotion } from "../nav.js";
import { subjectId } from "../subjects.js";
import { openTask } from "./study.js";
import { lessonView, saveSplit } from "../subgroups.js";

export function defaultDay(days, date = today(), time = nowTime()) {
  if (lessonsOf(days.find(day => day.date === date)).some(lesson => lesson.end > time)) return date;
  return days.filter(day => day.date > date && lessonsOf(day).length).map(day => day.date).sort()[0] ?? date;
}
export function progress(event, time) {
  const bar = make("div", null, "bar"), fill = make("span");
  const total = minutes(event.end) - minutes(event.start);
  fill.style.transform = "scaleX(" + Math.max(0, Math.min(1, (minutes(time) - minutes(event.start)) / (total || 1))) + ")";
  bar.append(fill);
  return bar;
}
export function dayBanner(day) {
  const notes = day.notes ?? [];
  const text = day.degraded ? [words().degraded, ...notes.filter(n => !n.startsWith("Часть расписания группы не разобралась"))] : notes;
  if (!text.length) return null;
  const banner = Banner(text.join("\n"));
  if (day.degraded && /^https:\/\//iu.test(day.pdfUrl ?? "")) banner.append(button(words().pdfOpen, "link", () => webApp?.openLink?.(day.pdfUrl)));
  return banner;
}
export function SplitOptions(split, choose) {
  const box = make("div", null, "split-options");
  const sameSubject = new Set(split.variants.map(v => subjectId(v.subject))).size === 1;
  for (const variant of split.variants) {
    const label = [(!sameSubject || !variant.teacher) && variant.subject, person(variant.teacher), variant.subgroup, roomName(variant.room)].filter(Boolean).join(" · ");
    box.append(button(label, "list-row", () => choose(variant)));
  }
  box.append(button(words().allSplits, "link", () => choose("all")));
  return box;
}
function LessonRow(event, time, tasks, group, changed) {
  const active = time && event.start <= time && time < event.end;
  const row = make("article", null, "lesson" + (active ? " active" : time && event.end <= time ? " past" : ""));
  const when = make("div", null, "when"), body = make("div", null, "lesson-body");
  when.append(make("time", event.start), make("time", event.end));
  const view = lessonView(event, group);
  function lineFor(variant, withTasks) {
    const line = make("div", null, "variant");
    line.append(make("strong", [variant.subject, variant.subgroup].filter(Boolean).join(" · ")));
    const room = roomName(variant.room);
    const meta = [room && (/^\d/u.test(room) ? (state.lang === "en" ? "Rm " : "каб. ") : "") + room, person(variant.teacher)].filter(Boolean);
    if (meta.length) line.append(make("small", meta.join(" · ")));
    for (const task of withTasks ? tasks.filter(t => subjectId(t.subject) === subjectId(variant.subject)) : []) {
      const link = button(null, "task-link", () => openTask(task.id));
      link.setAttribute("aria-label", words().homework + " · " + task.subject);
      line.append(link);
    }
    return line;
  }
  for (const variant of view.variants) body.append(lineFor(variant, true));
  if (view.own) {
    const others = make("details");
    others.append(make("summary", (state.lang === "en" ? "+ " : "Ещё ") + words().splitCount(view.split.variants.length - 1)));
    for (const variant of view.split.variants.filter(v => v !== view.own)) others.append(lineFor(variant, false));
    body.append(others);
  } else if (view.split && !view.choice) {
    body.append(make("p", words().splitQuestion(view.split.variants.length)),
      SplitOptions(view.split, variant => {
        saveSplit(group, view.split.family, variant);
        invalidateRoot("study"); invalidateRoot("profile"); invalidateRoot("schedule");
        changed(event.number);
      }));
  } else if (view.split && !view.choice?.all) {
    body.append(make("small", words().missingSplit));
  }
  if (event.groups?.length) body.append(make("small", event.groups.join(", ")));
  if (active) body.append(progress(event, time));
  row.append(when, body);
  return row;
}
const offsetDate = (date, offset) => new Date(noon(date).valueOf() + offset * 86400000).toISOString().slice(0,10);
function WeekStrip(date, select, tasks) {
  const row = make("div", null, "week-strip"), weekday = noon(date).getUTCDay(), currentDate = today();
  const monday = offsetDate(date, -(weekday === 0 ? 6 : weekday - 1));
  for (let n = 0; n < 6; n++) {
    const value = offsetDate(monday, n);
    const b = Chip(null, value === date, () => select(value));
    b.append(make("small", format({ weekday: "short" }).format(noon(value))), make("b", String(noon(value).getUTCDate())));
    if (tasks.some(t => t.date === value)) b.classList.add("has-task");
    if (value < currentDate) b.classList.add("past");
    if (value === currentDate) b.setAttribute("aria-current", "date");
    b.setAttribute("aria-label", longDate(value)); row.append(b);
  }
  return row;
}
function dayList(item, tasks, group, changed) {
  const box = make("div", null, "day-list"), note = dayBanner(item);
  if (note) box.append(note);
  const time = item.date === today() ? nowTime() : null;
  if (!item.events.length) box.append(EmptyState(item.source === "none" ? words().none : words().emptyDay));
  let previous;
  for (const event of item.events) {
    if (event.type === "lesson") {
      if (previous?.type === "lesson" && previous.end < event.start)
        box.append(make("p", words().break + " " + (minutes(event.start) - minutes(previous.end)) + " " + words().min, "gap"));
      const row = LessonRow(event, time, tasks.filter(t => t.date === item.date), group, changed);
      row.dataset.lesson = event.number;
      box.append(row);
    } else {
      const duration = event.start && event.end ? minutes(event.end) - minutes(event.start) : 0;
      box.append(make("p", (event.subject || words()[event.type] || words().break) + (duration > 0 ? " " + duration + " " + words().min : ""), "gap " + event.type));
    }
    previous = event;
  }
  return box;
}
// Only the current day is built on mount. A neighbor is prepared when a horizontal swipe begins.
function currentLine(day, group, slide) {
  const time = nowTime(), event = lessonsOf(day).find(lesson => lesson.end > time);
  if (!event) return null;
  const view = lessonView(event, group), chosen = view.own ?? event;
  const prefix = event.start <= time ? words().now : words().inMinutes(minutes(event.start) - minutes(time));
  const description = view.split && !view.own
    ? [...new Set(view.split.variants.map(v => v.subject))].join(" / ") + " · " + words().splitCount(view.split.variants.length)
    : [chosen.subject, event.start <= time && words().until + " " + event.end, roomName(chosen.room), person(chosen.teacher)].filter(Boolean).join(" · ");
  return button(prefix + ": " + description, "now-line link", () => {
    slide.querySelector('[data-lesson="' + event.number + '"]')?.scrollIntoView({block:"start",behavior:lowMotion() ? "instant" : "smooth"});
  });
}
export function DayPager(days, cursor, { own = false, heading } = {}) {
  const shell = make("div", null, "day-view");
  const map = new Map(days.map(d => [d.date, d]));
  const fallback = date => map.get(date) ?? { date, events: [], source: "none" };
  const tasks = own ? state.data.homework.filter(t => !t.done) : [];
  const group = own ? state.data.group.id : null;
  function select(date) { cursor.date = date; draw(); }
  function draw() {
    const date = cursor.date ?? defaultDay(days), current = fallback(date);
    const keys = [...new Set([...map.keys(), date])].sort(), at = keys.indexOf(date);
    const label = capital(longDate(date));
    const head = LargeTitle(heading || label, current.preliminary ? make("small", words().plan, "plan") : null, heading ? label : null);
    const changed = number => {
      draw();
      shell.querySelector('[data-lesson="' + number + '"]')?.scrollIntoView({block:"nearest"});
    };
    const pager = make("div", null, "day-pager"), slide = dayList(current, tasks, group, changed);
    const strip = WeekStrip(date, select, tasks);
    pager.append(slide);
    const now = own && date === today() ? currentLine(current, group, slide) : null;
    shell.replaceChildren(head, strip, ...(now ? [now] : []), pager);
    let touch, neighbor, target, finishing = false;
    pager.onpointerdown = e => {
      if (!finishing && e.isPrimary && e.clientX > 28) touch = { x: e.clientX, y: e.clientY, dx: 0 };
    };
    pager.onpointermove = e => {
      if (!touch || !e.isPrimary) return;
      const dx = e.clientX - touch.x;
      if (!touch.dx && Math.abs(e.clientY - touch.y) > Math.max(8, Math.abs(dx))) { touch = null; return; }
      if (!touch.dx && Math.abs(dx) <= 8) return;
      const next = keys[at + (dx < 0 ? 1 : -1)];
      if (next !== target) {
        neighbor?.remove(); neighbor = null; target = next;
        if (next) { neighbor = dayList(fallback(next), tasks, group, changed); neighbor.classList.add("neighbor"); neighbor.inert = true; pager.append(neighbor); }
      }
      touch.dx = next ? dx : 0;
      if (!next) { slide.style.transform = ""; return; }
      pager.setPointerCapture(e.pointerId);
      slide.style.transform = "translateX(" + dx + "px)";
      neighbor.style.transform = "translateX(calc(" + (dx < 0 ? "100%" : "-100%") + " + " + dx + "px))";
    };
    function release(commit) {
      if (!touch) return;
      const dx = touch.dx; touch = null;
      if (!neighbor || !dx) return;
      const advance = commit && Math.abs(dx) > Math.min(65, innerWidth * .16);
      const finish = () => { if (advance) select(target); else draw(); };
      if (lowMotion()) { finish(); return; }
      finishing = true;
      const duration = 180, dir = dx < 0 ? 1 : -1;
      neighbor.animate([{ transform: neighbor.style.transform }, { transform: "translateX(" + (advance ? 0 : dir * 100) + "%)" }], { duration, fill: "forwards" });
      slide.animate([{ transform: slide.style.transform }, { transform: "translateX(" + (advance ? -dir * 100 : 0) + "%)" }], { duration, fill: "forwards" }).onfinish = finish;
    }
    pager.onpointerup = () => release(true);
    pager.onpointercancel = () => release(false);
  }
  draw();
  return shell;
}
