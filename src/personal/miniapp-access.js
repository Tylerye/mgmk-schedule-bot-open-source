export function miniAppMode(value) {
  return value === "owner" || value === "all" ? value : "off";
}

// Beta testers listed by numeric Telegram ID get the owner's Mini App access.
export function miniAppTesters(value) {
  return String(value ?? "").split(",").map(item => item.trim()).filter(item => /^[1-9]\d{0,15}$/u.test(item));
}

export function miniAppMember(env, id) {
  return Number.isSafeInteger(id) && id > 0
    && (String(id) === String(env.ADMIN_USER_ID) || miniAppTesters(env.PERSONAL_MINIAPP_TESTERS).includes(String(id)));
}

export function miniAppAllowed(mode, id, ownerId, testers = "") {
  return Number.isSafeInteger(id) && id > 0
    && (mode === "all" || (mode === "owner" && miniAppMember({ ADMIN_USER_ID: ownerId, PERSONAL_MINIAPP_TESTERS: testers }, id)));
}

export function miniAppMenuUrl(env, id) {
  if (!miniAppAllowed(env.PERSONAL_MINIAPP, id, env.ADMIN_USER_ID, env.PERSONAL_MINIAPP_TESTERS)) return null;
  try {
    const url = new URL(env.MINIAPP_URL);
    if (url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash && url.pathname === "/app/")
      return url.href;
  } catch { /* Missing or invalid URL keeps the menu unchanged. */ }
  return null;
}
