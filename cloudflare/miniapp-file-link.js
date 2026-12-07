import { itemIdValid } from "../src/personal/miniapp-actions.js";

const utf8 = new TextEncoder();
const hex = data => Array.from(new Uint8Array(data), byte => byte.toString(16).padStart(2, "0")).join("");
const sha256Hex = /^[a-f0-9]{64}$/u;
export const attachmentIndexValid = index => (typeof index === "number" || typeof index === "string")
  && /^(?:0|[1-9]\d?)$/u.test(String(index));
export const attachmentFingerprint = async fileId => hex(await crypto.subtle.digest("SHA-256", utf8.encode(fileId)));

const message = (user, { itemId, index, expires, attachment }) =>
  utf8.encode(JSON.stringify(["miniapp-file-v2", Number(user), Number(itemId), Number(index), Number(expires), attachment]));
const userValid = user => /^[1-9]\d{0,15}$/u.test(String(user ?? "")) && Number.isSafeInteger(Number(user));
const signingKey = (secret, usage) => crypto.subtle.importKey("raw", utf8.encode(secret),
  { name: "HMAC", hash: "SHA-256" }, false, [usage]);

export async function makeFileLink(origin, secret, user, itemId, index, fileId, now = Date.now()) {
  const url = new URL("/app/api/file", origin);
  const fields = { user, itemId, index, expires: Math.floor(now / 1000) + 300, attachment: await attachmentFingerprint(fileId) };
  const signature = await crypto.subtle.sign("HMAC", await signingKey(secret, "sign"), message(user, fields));
  for (const [field, value] of Object.entries({ ...fields, signature: hex(signature) })) url.searchParams.set(field, value);
  return url.href;
}

export async function verifyFileLink(params, secret, now = Date.now()) {
  const fields = Object.fromEntries(params);
  const { user, itemId, index, expires, attachment, signature } = fields;
  const second = Math.floor(now / 1000);
  if ([...params].length !== 6 || !secret || !userValid(user)
    || !itemIdValid(itemId) || !attachmentIndexValid(index) || !/^\d{1,12}$/u.test(expires ?? "")
    || Number(expires) <= second || Number(expires) > second + 300
    || !sha256Hex.test(attachment ?? "") || !sha256Hex.test(signature ?? "")) return null;
  const bytes = Uint8Array.from(signature.match(/../gu), byte => Number.parseInt(byte, 16));
  return await crypto.subtle.verify("HMAC", await signingKey(secret, "verify"), bytes, message(user, fields)) ? fields : null;
}
