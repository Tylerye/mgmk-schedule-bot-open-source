import { capital, format, haptic, longDate, noon, shortDate, state } from "./model.js";
import { button, Chip, icon, make } from "./ui.js";

const iso = date => date.toISOString().slice(0, 10);
const shift = (date, days) => iso(new Date(noon(date).getTime() + days * 86400000));
function monthStart(date, offset = 0) {
  const d = noon(date);
  return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1)));
}

// Only replace the date controls. The textarea, primary action and keyboard
// handling in the enclosing sheet keep their original DOM nodes.
export function assignmentDate(today, selected, dates, choose, periodsOnly = false) {
  const en = state.lang === "en";
  const end = shift(today, 30), marked = new Set(dates);
  const section = make("section", null, "assign-pick due-picker");
  const inRange = value => value >= today && value <= end && (!periodsOnly || marked.has(value));
  const heading = make("h3", periodsOnly ? (en ? "Date" : "Дата") : (en ? "Due" : "Срок"));
  const lesson = en ? "Class scheduled" : "Есть занятие";
  const title = make("div", null, "due-title");
  title.append(heading);
  if (dates.some(inRange)) title.append(make("span", "— " + lesson, "due-legend"));
  const body = make("div");
  section.append(title, body);
  let month = null;
  function select(value) {
    if (!inRange(value)) return;
    selected = value;
    month = null;
    choose(value);
    haptic("select");
    draw();
  }
  function day(value, label) {
    const chip = Chip(label, value === selected, () => select(value));
    chip.dataset.date = value;
    chip.disabled = !inRange(value);
    const hasLesson = marked.has(value) && !chip.disabled;
    if (hasLesson) chip.classList.add("has-class");
    chip.setAttribute("aria-label", longDate(value) + (hasLesson ? ", " + lesson : ""));
    return chip;
  }
  function calendar() {
    const box = make("div", null, "due-calendar");
    const bar = make("div", null, "due-month");
    function arrow(step, label) {
      const target = monthStart(month, step);
      const el = button(null, step < 0 ? "due-prev" : "due-next", () => { month = target; draw(); });
      el.append(icon("chevron"));
      el.setAttribute("aria-label", label);
      el.disabled = target < monthStart(today) || target > end;
      return el;
    }
    const label = capital(format({ month: "long", year: "numeric" }).format(noon(month)));
    bar.append(arrow(-1, en ? "Previous month" : "Предыдущий месяц"), make("b", label),
      arrow(1, en ? "Next month" : "Следующий месяц"));
    const grid = make("div", null, "due-grid");
    for (const name of (en ? "Mo Tu We Th Fr Sa Su" : "Пн Вт Ср Чт Пт Сб Вс").split(" ")) grid.append(make("span", name));
    const offset = (noon(month).getUTCDay() + 6) % 7;
    for (let i = 0; i < offset; i++) grid.append(make("i"));
    const next = monthStart(month, 1);
    for (let value = month; value < next; value = shift(value, 1)) grid.append(day(value, String(Number(value.slice(8)))));
    box.append(bar, grid);
    return box;
  }
  function draw() {
    const row = make("div", null, "due-week");
    for (let i = 0; i < 7; i++) {
      const value = shift(today, i);
      row.append(day(value, i === 0 ? (en ? "Today" : "Сегодня") : i === 1 ? (en ? "Tomorrow" : "Завтра") : shortDate(value)));
    }
    const outside = inRange(selected) && selected > shift(today, 6);
    const more = Chip(outside ? shortDate(selected) : (en ? "Other date" : "Другая дата"), outside, () => {
      month = month ? null : monthStart(inRange(selected) ? selected : today);
      draw();
    });
    more.classList.add("due-other");
    more.setAttribute("aria-expanded", String(Boolean(month)));
    if (outside && marked.has(selected)) more.classList.add("has-class");
    row.append(more);
    body.replaceChildren(row);
    if (month) body.append(calendar());
  }
  draw();
  return section;
}
