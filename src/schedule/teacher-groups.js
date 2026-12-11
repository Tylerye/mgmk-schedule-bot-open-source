import catalog from "../../config/personal-catalog.json" with { type: "json" };
import { displayGroup, groupKey, isGroupLabel } from "../personal/catalog.js";

// The teacher PDF prints groups in three-character cells, so 38ТО arrives as
// 38Т and 6Сб as 6С. Show the full name when exactly one known group starts
// with the printed code; otherwise keep the PDF text as it is.
export function fullTeacherGroup(value, groups = catalog) {
  if (typeof value !== "string" || !isGroupLabel(value)) return value;
  const key = groupKey(value);
  const name = group => displayGroup(group.displayName ?? group.label ?? group.id);
  const exact = groups.find(group => groupKey(group.id) === key);
  if (exact) return name(exact);
  const matches = groups.filter(group => groupKey(group.id).startsWith(key));
  return matches.length === 1 ? name(matches[0]) : value;
}
