import { state } from "../model.js";
import { invalidateRoot } from "../nav.js";
import { DayPager } from "./day.js";
import { IdeasNotice } from "./ideas.js";
const cursor = {};
export function followNewDay(previous) {
  if (cursor.date === previous) cursor.date = null;
  invalidateRoot("schedule");
}
export function schedule(parent) {
  if (cursor.group !== state.data.group.id) { cursor.group = state.data.group.id; cursor.date = null; }
  const notice = IdeasNotice();
  if (notice) parent.append(notice);
  parent.append(DayPager(state.data.week.days, cursor, { own: true }));
}
