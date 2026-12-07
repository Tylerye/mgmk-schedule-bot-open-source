import { demoMode, state } from "../model.js";
import { invalidateRoot } from "../nav.js";
import { DayPager } from "./day.js";
const cursor = {};
const demoCursor = {};
export function followNewDay(previous) {
  if (cursor.date === previous) cursor.date = null;
  if (demoCursor.date === previous) demoCursor.date = null;
  invalidateRoot("schedule");
}
export function schedule(parent) {
  if (cursor.group !== state.data.group.id) { cursor.group = state.data.group.id; cursor.date = null; }
  const demo = demoMode();
  if (!demo) demoCursor.date = null;
  parent.append(DayPager(state.data.week.days, demo ? demoCursor : cursor, { own: true, demo }));
}
