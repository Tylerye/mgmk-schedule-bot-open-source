const utf8 = new TextEncoder();

// Compares a received secret with the expected one in time that does not
// depend on where they first differ. A missing expected secret never matches.
export function sameSecret(received, expected) {
  if (typeof expected !== "string" || !expected || typeof received !== "string") return false;
  const a = utf8.encode(received), b = utf8.encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i];
  return diff === 0;
}

export const bearerMatches = (request, secret) =>
  typeof secret === "string" && Boolean(secret) && sameSecret(request.headers.get("authorization"), "Bearer " + secret);
