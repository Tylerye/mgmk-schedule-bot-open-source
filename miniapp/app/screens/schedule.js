import { state } from "../model.js";
import { invalidateRoot } from "../nav.js";
import { DayPager } from "./day.js";
const cursor = {};
export function followNewDay(previous) {
  if (cursor.date === previous) cursor.date = null;
  invalidateRoot("schedule");
}
export function schedule(parent) {
  if (cursor.group !== state.data.group.id) { cursor.group = state.data.group.id; cursor.date = null; }
  parent.append(DayPager(state.data.week.days, cursor, { own: true }));
}
