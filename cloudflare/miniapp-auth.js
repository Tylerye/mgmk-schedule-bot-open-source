const utf8 = new TextEncoder();
const hmac = (key, usage) => crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, [usage]);

export async function miniAppIdentity(authorization, botToken, now = Date.now()) {
  if (!botToken || !authorization?.startsWith("tma ") || authorization.length > 4100) return null;
  const fields = new URLSearchParams(authorization.slice(4));
  const names = new Set();
  for (const [name, value] of fields) {
    if (!/^[a-z_][a-z0-9_]*$/u.test(name) || names.has(name) || /[\r\n]/u.test(value)) return null;
    names.add(name);
  }
  const hash = fields.get("hash"), authDate = fields.get("auth_date");
  if (!/^[a-f0-9]{64}$/u.test(hash ?? "") || !/^\d{1,12}$/u.test(authDate ?? "")) return null;
  const age = Math.floor(now / 1000) - Number(authDate);
  if (age > 86400 || age < -300) return null;
  fields.delete("hash");
  fields.sort();
  const check = Array.from(fields, ([name, value]) => name + "=" + value).join("\n");
  const derivation = await hmac(utf8.encode("WebAppData"), "sign");
  const secret = await crypto.subtle.sign("HMAC", derivation, utf8.encode(botToken));
  const verification = await hmac(secret, "verify");
  const signature = Uint8Array.from(hash.match(/../gu), byte => Number.parseInt(byte, 16));
  if (!await crypto.subtle.verify("HMAC", verification, signature, utf8.encode(check))) return null;
  try {
    const id = JSON.parse(fields.get("user"))?.id;
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch { return null; }
}

// The username from init data that miniAppIdentity has already verified.
export function miniAppUsername(authorization) {
  try {
    const name = JSON.parse(new URLSearchParams(String(authorization).slice(4)).get("user"))?.username;
    return typeof name === "string" && /^[A-Za-z0-9_]{3,32}$/u.test(name) ? name : null;
  } catch { return null; }
}
