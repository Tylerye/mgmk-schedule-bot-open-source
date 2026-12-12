export function miniAppMode(value) {
  return value === "owner" || value === "all" ? value : "off";
}

export function miniAppAllowed(mode, id, ownerId) {
  return Number.isSafeInteger(id) && id > 0
    && (mode === "all" || (mode === "owner" && String(id) === String(ownerId)));
}

export const appEnabled = env => env.PERSONAL_MINIAPP === "all";

export function miniAppMenuUrl(env, id) {
  if (!appEnabled(env) || !Number.isSafeInteger(id) || id <= 0) return null;
  try {
    const url = new URL(env.MINIAPP_URL);
    if (url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash && url.pathname === "/app/")
      return url.href;
  } catch { /* Missing or invalid URL keeps the menu unchanged. */ }
  return null;
}
