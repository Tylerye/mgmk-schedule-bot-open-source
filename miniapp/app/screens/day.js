import { capital, format, lessonsOf, longDate, minutes, noon, nowTime, person, roomName, state, today, webApp, words } from "../model.js";
import { Banner, button, Chip, EmptyState, LargeTitle, make } from "../ui.js";
import { lowMotion } from "../nav.js";
import { subjectId } from "../subjects.js";
import { openTask } from "./study.js";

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
function LessonRow(event, time, tasks) {
  const active = time && event.start <= time && time < event.end;
  const row = make("article", null, "lesson" + (active ? " active" : ""));
  const when = make("div", null, "when"), body = make("div", null, "lesson-body");
  when.append(make("time", event.start), make("time", event.end));
  for (const variant of [event, ...event.variants ?? []]) {
    const line = make("div", null, "variant");
    line.append(make("strong", [variant.subject, variant.subgroup].filter(Boolean).join(" · ")));
    const room = roomName(variant.room);
    const meta = [room && (/^\d/u.test(room) ? (state.lang === "en" ? "Rm " : "каб. ") : "") + room, person(variant.teacher)].filter(Boolean);
    if (meta.length) line.append(make("small", meta.join(" · ")));
    for (const task of tasks.filter(t => subjectId(t.subject) === subjectId(variant.subject))) {
      const link = button(null, "task-link", () => openTask(task.id));
      link.setAttribute("aria-label", words().homework + " · " + task.subject);
      line.append(link);
    }
    body.append(line);
  }
  if (event.groups?.length) body.append(make("small", event.groups.join(", ")));
  if (active) body.append(progress(event, time));
  row.append(when, body);
  return row;
}
const offsetDate = (date, offset) => new Date(noon(date).valueOf() + offset * 86400000).toISOString().slice(0,10);
function WeekStrip(date, select, tasks) {
  const row = make("div", null, "week-strip"), weekday = noon(date).getUTCDay();
  const monday = offsetDate(date, -(weekday === 0 ? 6 : weekday - 1));
  for (let n = 0; n < 6; n++) {
    const value = offsetDate(monday, n);
    const b = Chip(null, value === date, () => select(value));
    b.append(make("small", format({ weekday: "short" }).format(noon(value))), make("b", String(noon(value).getUTCDate())));
    if (tasks.some(t => t.date === value)) b.classList.add("has-task");
    b.setAttribute("aria-label", longDate(value)); row.append(b);
  }
  return row;
}
function dayList(item, tasks) {
  const box = make("div", null, "day-list"), note = dayBanner(item);
  if (note) box.append(note);
  const time = item.date === today() ? nowTime() : null;
  if (!item.events.length) box.append(EmptyState(item.source === "none" ? words().none : words().emptyDay));
  let previous;
  for (const event of item.events) {
    if (event.type === "lesson") {
      if (previous?.type === "lesson" && previous.end < event.start)
        box.append(make("p", words().break + " " + (minutes(event.start) - minutes(previous.end)) + " " + words().min, "gap"));
      box.append(LessonRow(event, time, tasks.filter(t => t.date === item.date)));
    } else {
      const duration = event.start && event.end ? minutes(event.end) - minutes(event.start) : 0;
      box.append(make("p", (event.subject || words()[event.type] || words().break) + (duration > 0 ? " " + duration + " " + words().min : ""), "gap " + event.type));
    }
    previous = event;
  }
  return box;
}
// Only the current day is built on mount. A neighbor is prepared when a horizontal swipe begins.
export function DayPager(days, cursor, { own = false, heading } = {}) {
  const shell = make("div", null, "day-view");
  const map = new Map(days.map(d => [d.date, d]));
  const fallback = date => map.get(date) ?? { date, events: [], source: "none" };
  const tasks = own ? state.data.homework.filter(t => !t.done) : [];
  function select(date) { cursor.date = date; draw(); }
  function draw() {
    const date = cursor.date ?? defaultDay(days), current = fallback(date);
    const keys = [...new Set([...map.keys(), date])].sort(), at = keys.indexOf(date);
    const label = capital(longDate(date));
    const head = LargeTitle(heading || label, current.preliminary ? make("small", words().plan, "plan") : null, heading ? label : null);
    const pager = make("div", null, "day-pager"), slide = dayList(current, tasks);
    const strip = WeekStrip(date, select, tasks);
    pager.append(slide); shell.replaceChildren(head, strip, pager);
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
        if (next) { neighbor = dayList(fallback(next), tasks); neighbor.classList.add("neighbor"); neighbor.inert = true; pager.append(neighbor); }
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
