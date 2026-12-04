import { state } from "../model.js";
import { invalidateRoot, switchTab } from "../nav.js";
import { DayPager } from "./day.js";
const cursor = {};
export function openSchedule(date) {
  cursor.group = state.data.group.id;
  cursor.date = date;
  invalidateRoot("schedule");
  switchTab("schedule", { root: true });
}
export function schedule(parent) {
  if (cursor.group !== state.data.group.id) { cursor.group = state.data.group.id; cursor.date = null; }
  parent.append(DayPager(state.data.week.days, cursor, { own: true }));
}
