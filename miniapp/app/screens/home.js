import { state, words, today, nowTime, lessonsOf, longDate, capital, dayDiff, roomName, person } from "../model.js";
import { LargeTitle, Card, button, make, SectionHeader, EmptyState, Banner } from "../ui.js";
import { switchTab } from "../nav.js";
import { dayBanner, progress } from "./day.js";
import { openSchedule } from "./schedule.js";
import { TaskRow, editTask } from "./study.js";

function nowCard() {
  const days = state.data.week.days, date = today(), time = nowTime();
  const day = days.find(d => d.date === date), events = day?.events ?? [];
  const current = events.find(e => e.start <= time && time < e.end), next = lessonsOf(day).find(e => e.start > time);
  let target = date;
  const jump = button(null, "now-card", () => openSchedule(target));
  jump.append(make("small", words().now));
  if (current?.type === "lesson") {
    jump.append(make("strong", current.subject), make("span", [roomName(current.room), person(current.teacher)].filter(Boolean).join(" · ")),
      progress(current, time), make("small", words().until + " " + current.end));
  } else if (next) {
    const prefix = current ? (current.subject || words()[current.type] || words().break) + " " + words().until + " " + current.end : words().starts + " " + next.start;
    jump.append(make("strong", prefix), make("span", [next.subject, roomName(next.room)].filter(Boolean).join(" · ")));
  } else {
    const future = days.filter(d => d.date > date && lessonsOf(d).length).sort((a,b) => a.date.localeCompare(b.date))[0];
    if (future) {
      target = future.date;
      const first = lessonsOf(future)[0];
      jump.append(make("strong", (dayDiff(date,target) === 1 ? words().tomorrow + " · " : "") + capital(longDate(target))),
        make("span", words().firstNext + " " + first.start + " · " + first.subject));
    } else jump.append(make("strong", lessonsOf(day).length ? words().over : words().noToday));
  }
  return Card(jump);
}
function homeworkCard() {
  const box = Card(SectionHeader(words().homework));
  const tasks = state.data.homework.filter(t => !t.done && t.date >= today()).sort((a,b) => a.date.localeCompare(b.date)).slice(0,3);
  if (!tasks.length) box.append(EmptyState(words().upcomingEmpty));
  for (const task of tasks) box.append(TaskRow(task, true));
  const actions = make("div", null, "actions");
  actions.append(button(words().allTasks, "link", () => switchTab("study", { root:true })));
  if (state.data.settings) actions.append(button(words().record, "link", () => editTask()));
  box.append(actions);
  return box;
}
function statusCard() {
  const item = state.data.week.days.find(d => d.date === today());
  return item && (dayBanner(item) || (item.preliminary ? Banner(words().plan) : null));
}
const homeCards = [nowCard, homeworkCard, statusCard];
export function home(parent) {
  parent.append(LargeTitle(capital(longDate(today())), null, state.data.group.label));
  for (const HomeCard of homeCards) { const card = HomeCard(); if (card) parent.append(card); }
}
