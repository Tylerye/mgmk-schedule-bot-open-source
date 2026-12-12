import { readFile } from "node:fs/promises";

function integer(name, fallback, { min = 0 } = {}) {
  const raw = process.env[name];
  const value = raw === undefined || raw === "" ? fallback : Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`${name} must be an integer >= ${min}`);
  }
  return value;
}

export async function loadConfig() {
  const bellsUrl = new URL("../config/bells.json", import.meta.url);
  const bells = JSON.parse(await readFile(bellsUrl, "utf8"));
  const config = {
    driveFolderId: process.env.DRIVE_FOLDER_ID?.trim() || "REPLACE_WITH_YOUR_PUBLIC_FOLDER_ID",
    groupName: process.env.GROUP_NAME?.trim() || "8Са",
    displayGroup: process.env.DISPLAY_GROUP_NAME?.trim() || "8Са",
    timezone: process.env.TIMEZONE?.trim() || "Europe/Minsk",
    lookaheadDays: integer("LOOKAHEAD_DAYS", 5, { min: 1 }),
    httpTimeoutMs: integer("HTTP_TIMEOUT_MS", 30_000, { min: 1_000 }),
    httpRetries: integer("HTTP_RETRIES", 3, { min: 1 }),
    logLevel: process.env.LOG_LEVEL?.trim() || "info",
    bells,
  };

  new Intl.DateTimeFormat("ru-RU", { timeZone: config.timezone }).format(new Date());
  return config;
}
