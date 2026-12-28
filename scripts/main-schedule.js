import { parseGroupSchedule } from "../src/schedule/parse.js";
import { parseAllGroupSchedules } from "../src/personal/parse.js";
import { displayGroup } from "../src/personal/catalog.js";
import { isExactGroup } from "../src/group.js";

// Missing from a complete table is not evidence of a day off.
export function mainSchedule(pdf, options) {
  try {
    return parseGroupSchedule(pdf, options);
  } catch (error) {
    if (error.code !== "GROUP_NOT_FOUND") throw error;
    const result = parseAllGroupSchedules(pdf, options);
    const { discovered, parsed, dataRows, accountedRows } = result.coverage;
    if (!result.publishable || result.errors.length || result.structuralErrors.length ||
        !parsed || parsed !== discovered || !dataRows || accountedRows !== dataRows ||
        result.observations.some(({ group }) => isExactGroup(displayGroup(group), options.targetGroup))) throw error;
    return null;
  }
}
