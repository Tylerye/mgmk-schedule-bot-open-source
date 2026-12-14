import { miniAppIdentity } from "./miniapp-auth.js";
import { appEnabled } from "../src/personal/miniapp-access.js";
import { appAction, appUpdateId, itemIdValid } from "../src/personal/miniapp-actions.js";
import { attachmentKeyValid, collectHomeworkMedia, mediaKey } from "../src/personal/homework-media.js";
import { InputError, readJson } from "./request-json.js";
import { openUpload } from "./miniapp-upload.js";
import { attachmentFingerprint, attachmentIndexValid, makeFileLink, verifyFileLink } from "./miniapp-file-link.js";
import { accountRequest } from "./account-privacy.js";
import { privacyVersion } from "../src/personal/privacy.js";
import { ideaRequest, ideasAllowed } from "../src/personal/ideas.js";

const jsonHeaders = { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const fail = status => new Response('{"ok":false}', { status, headers: jsonHeaders });
const extensions = new Map([
  ["image/jpeg", ["jpg","jpeg"]], ["image/png", ["png"]], ["image/webp", ["webp"]], ["image/heic", ["heic"]],
  ["application/pdf", ["pdf"]], ["text/plain", ["txt"]],
  ...[["wordprocessingml.document","docx"],["spreadsheetml.sheet","xlsx"],["presentationml.presentation","pptx"]]
    .map(([type, ext]) => ["application/vnd.openxmlformats-officedocument." + type, [ext]]),
]);
const MiB = 1024 * 1024;
export function uploadType(file) {
  if (!file || typeof file.name !== "string" || !file.size) return null;
  const type = file.type.toLowerCase(), ext = file.name.split(".").at(-1).toLowerCase();
  if (!extensions.get(type)?.includes(ext)) return null;
  const photo = type.startsWith("image/");
  if (file.size > (photo ? 10 : 20) * MiB) throw new InputError(413, "file size");
  return photo ? "p" : "d";
}

export function uploadMatchesType(file, bytes) {
  const head = String.fromCharCode(...bytes);
  switch (file.type) {
    case "image/jpeg": return head.startsWith("\xff\xd8\xff");
    case "image/png": return head.startsWith("\x89PNG\r\n\x1a\n");
    case "image/webp": return head.startsWith("RIFF") && head.slice(8, 12) === "WEBP";
    case "image/heic": return head.slice(4, 8) === "ftyp" && /heic|heix|heim|heis/u.test(head.slice(8, 64));
    case "application/pdf": return head.startsWith("%PDF-");
    case "text/plain": return !/[\x00-\x08\x0e-\x1f]/u.test(head);
    default: return head.startsWith("PK\x03\x04");
  }
}

async function telegram(token, method, body, headers) {
  const response = await fetch("https://api.telegram.org/bot" + token + "/" + method, { method: "POST", redirect: "manual", body, headers });
  const data = await response.json().catch(() => null);
  if (response.ok && data?.ok === true) return { result: data.result };
  const rejected = [400, 401, 403, 413, 429].includes(response.status)
    && data?.ok === false && data.error_code === response.status;
  return { rejected };
}

// Authorization and attachment-key validation still run on every request.
const filePaths = new Map();
let bot;
async function telegramFile(token, id, limit = Infinity, signal = AbortSignal.timeout(30000)) {
  if (bot !== token) { filePaths.clear(); bot = token; }
  let hit = filePaths.get(id);
  if (hit && hit.expires <= Date.now()) { filePaths.delete(id); hit = null; }
  for (;;) {
    let file = hit;
    if (!file) {
      const { result } = await telegram(token, "getFile", new URLSearchParams({ file_id: id }));
      const path = result?.file_path;
      if (typeof path !== "string" || !/^(?:[A-Za-z0-9_-]+\/)+[A-Za-z0-9_-]+\.[A-Za-z0-9]+$/u.test(path)) return null;
      file = { path, size: result.file_size, expires: Date.now() + 50 * 60000 };
      if (filePaths.size >= 500) filePaths.delete(filePaths.keys().next().value);
      if (bot === token) filePaths.set(id, file);
    }
    if (file.size > limit) return null;
    const bytes = await fetch("https://api.telegram.org/file/bot" + token + "/" + file.path, { redirect: "manual", signal });
    if (hit && [403, 404].includes(bytes.status)) {
      await bytes.body?.cancel();
      filePaths.delete(id);
      hit = null;
      continue;
    }
    if (bytes.status === 429 || bytes.status >= 500) {
      await bytes.body?.cancel();
      throw Object.assign(Error("file unavailable"), { status: bytes.status, retryAfter: bytes.headers.get("retry-after") });
    }
    return bytes;
  }
}

// Up to ten JPEGs, 48 KiB each. Enforce the bound even for chunked downloads.
async function thumbnail(token, id) {
  if (!mediaKey(id)) return null;
  const limit = 48 * 1024;
  const response = await telegramFile(token, id, limit);
  if (!response?.ok || !response.body || Number(response.headers.get("content-length")) > limit) {
    await response?.body?.cancel();
    return null;
  }
  const reader = response.body.getReader(), chunks = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return new Blob(chunks);
    length += value.byteLength;
    if (length > limit) { await reader.cancel(); return null; }
    chunks.push(value);
  }
}

// Big-endian uint32 lengths in request order, followed by the raw files.
// Zero means the client should use its existing full-photo queue for that slot.
async function thumbnailBatch(token, ids) {
  const lengths = new DataView(new ArrayBuffer(ids.length * 4)), parts = [];
  let next = 0;
  async function download() {
    while (next < ids.length) {
      const i = next++;
      const blob = await thumbnail(token, ids[i]).catch(() => null);
      parts[i] = blob ?? new Blob([]);
      lengths.setUint32(i * 4, parts[i].size);
    }
  }
  await Promise.all([download(), download(), download()]);
  return new Response(new Blob([lengths.buffer, ...parts]), {
    headers: { ...jsonHeaders, "content-type": "application/octet-stream" },
  });
}

export async function miniAppApi(request, env, route, context) {
  if (!["bootstrap", "media", "file", "thumbs"].includes(route)) return handle(request, env, route);
  const stages = [];
  let start = performance.now();
  function mark(name) {
    const now = performance.now();
    stages.push(name + ";dur=" + Math.max(0, now - start).toFixed(1));
    start = now;
  }
  const response = await handle(request, env, route, mark, context)
    .catch(error => fail(error instanceof InputError ? error.status : 503));
  mark("response");
  response.headers.set("Server-Timing", stages.join(", "));
  return response;
}

async function handle(request, env, route, mark = () => {}, context) {
  if (!appEnabled(env) || env.PERSONAL_ENABLED !== "true") return fail(404);
  if (request.method !== "POST" && !(route === "file" && request.method === "GET")) return fail(405);
  const url = new URL(request.url);
  const linked = route === "file" && request.method === "GET" && url.searchParams.has("signature");
  // A download link carries the account it was signed for.
  const fileSecret = env.MINIAPP_FILE_SIGNING_SECRET || env.PERSONAL_SHARED_SECRET;
  const proof = linked ? await verifyFileLink(url.searchParams, fileSecret) : null;
  const id = linked ? (proof ? Number(proof.user) : null) : await miniAppIdentity(request.headers.get("authorization"), env.BOT_TOKEN);
  if (!Number.isSafeInteger(id) || id <= 0) return fail(403);
  if (!env.MINIAPP_USER || !env.PERSONAL || !env.PERSONAL_SHARED_SECRET) return fail(503);
  const limiter = route === "media" ? env.MINIAPP_UPLOAD ?? env.MINIAPP_USER : env.MINIAPP_USER;
  if (!(await limiter.limit({ key: String(id) })).success) return fail(429);
  mark("auth");
  // Enrollment is revocable. Check each authenticated request, including a
  // signed download, against the same indexed seat used by the bot.
  if (String(id) !== String(env.ADMIN_USER_ID)
    && await env.DB.prepare("SELECT 1 FROM teacher_users WHERE user_id=?").bind(id).first()) return fail(403);
  mark("main");
  const ideas = ideasAllowed(env.PERSONAL_IDEAS, id, env.ADMIN_USER_ID);
  if (route === "ideas" && !ideas) return fail(404);
  const personal = async (path, data) => {
    const response = await env.PERSONAL.fetch("https://personal.internal/" + path, { method: "POST",
      headers: { authorization: "Bearer " + env.PERSONAL_SHARED_SECRET, "content-type": "application/json" },
      body: JSON.stringify({ ...data, userId: id }) });
    if (route === "media" && response.status === 409 && (path === "miniapp/upload" || path === "inbox")) {
      const reason = (await response.json().catch(() => null))?.reason;
      if (["upload_busy", "uploads_paused", "attachment_limit", "upload_uncertain"].includes(reason))
        return Response.json({ ok: false, reason }, { status: 409, headers: jsonHeaders });
      return fail(409);
    }
    if (!response.ok) throw new InputError([400,403,404,409,413,422,429].includes(response.status) ? response.status : 503, "personal");
    return response;
  };
  if (route === "delete") {
    const input = await readJson(request, 128);
    if (input.confirm !== true) return fail(400);
    const outcome = await accountRequest(env, "delete", { userId: id, channel: "app", lang: url.searchParams.get("lang") });
    return outcome ? Response.json({ deleted: outcome.deleted }, { status: outcome.deleted ? 200 : 202, headers: jsonHeaders }) : fail(503);
  }
  const account = async (entry, accept) => {
    const result = await accountRequest(env, "entry", {
      userId: id, channel: "app", entry, accept, lang: url.searchParams.get("lang"),
    });
    if (!result) throw new InputError(503, "privacy");
    return result;
  };
  // Recovering an interrupted album is not a new Mini App open.
  const opening = route === "bootstrap" && url.searchParams.get("sync") !== "media";
  const bootstrap = async v => {
    const response = personal("miniapp/bootstrap", { v, checkEntry: route === "bootstrap", lang: url.searchParams.get("lang"), countOpen: opening });
    const result = await response;
    const data = await result.json();
    if (route === "bootstrap") {
      mark("privacy");
      if (["consent", "deleting"].includes(data.status)) return Response.json(data, { headers: jsonHeaders });
      if (result.headers.get("x-app-entry") !== "1") return fail(503);
    }
    return Response.json({ ...data, privacy: true, ...(ideas && data.status === "ready" && { ideas: true }) }, { headers: jsonHeaders });
  };
  if (route === "consent") {
    const input = await readJson(request, 128);
    if (input.version !== privacyVersion) return fail(409);
    if (!(await account(false, input.version)).allowed) return fail(409);
    return bootstrap(1);
  }
  if (route === "bootstrap") {
    const result = await bootstrap(url.searchParams.get("v") === "1" ? 1 : 0);
    if (String(id) === String(env.ADMIN_USER_ID)) result.headers.set("X-Owner-Timing", "1");
    return result;
  }
  const preferences = await account(false);
  mark("privacy");
  if (!preferences.allowed) return fail(403);
  if (route === "ideas") {
    // A 500-character answer fits even with four UTF-8 bytes per character.
    const idea = ideaRequest(await readJson(request, 4096));
    if (!idea) return fail(400);
    if ((idea.op === "reply" || idea.op === "delete") && String(id) !== String(env.ADMIN_USER_ID)) return fail(403);
    return new Response((await personal("miniapp/ideas", idea)).body, { headers: jsonHeaders });
  }
  if (route === "media") {
    if (url.searchParams.get("status") === "1") {
      const { itemId, requestId } = await readJson(request, 256);
      const update_id = await appUpdateId(id, requestId);
      if (!itemIdValid(itemId) || !update_id) return fail(400);
      const status = await personal("miniapp/upload", { itemId, type: "p", update_id, statusOnly: true, requirePrivacy: true, compact: true });
      if (!status.ok) return status;
      const result = await status.json();
      return Response.json(result.complete ? { status: "media", item: result.item } : { missing: true }, { headers: jsonHeaders });
    }
    const length = Number(request.headers.get("content-length"));
    const max = 20 * MiB + 8192;
    if (length > max) return fail(413);
    const input = await openUpload(request);
    try {
      const { itemId, file } = input;
      // Either CRLF or EOF can terminate the last multipart boundary. The
      // streaming encoder verifies the exact byte count before closing it.
      const type = uploadType({ ...file, size: input.estimated === null ? 1 : Math.max(1,input.estimated-2) });
      const update_id = await appUpdateId(id, input.requestId);
      if (!type || !itemIdValid(itemId) || !update_id || !uploadMatchesType(file,input.sample)) return fail(400);
      const compact = url.searchParams.get("reply") === "media";
      const receipt = item => compact && item
        ? Response.json({ ok: true, status: "media", item }, { headers: jsonHeaders }) : bootstrap(1);
      const photo = type === "p";
      const field = photo ? "photo" : "document";
      const prepared = await input.prepare(String(id), field, (photo ? 10 : 20) * MiB);
      // The complete body is local. Finish even if the WebView disappears.
      const finish = async () => {
        const reservation = await personal("miniapp/upload", { itemId, type, update_id, requirePrivacy: true, compact, combined: true });
        mark("upload");
        if (!reservation.ok) return reservation;
        const { complete, item, caption, reservationId, grant } = await reservation.json();
        if (complete) return receipt(item);
        const upload = prepared(caption);
        const sent = await telegram(env.BOT_TOKEN, photo ? "sendPhoto" : "sendDocument", upload.body, upload.headers,
          AbortSignal.timeout(25000)).catch(() => null);
        mark("telegram");
        const result = sent?.result && collectHomeworkMedia(sent.result);
        if (!result || result.media.t !== type) {
          const uncertain = !sent?.rejected;
          await personal("miniapp/upload-rejected", { update_id, itemId, reservationId, uncertain, grant });
          return Response.json({ ok: false, reason: uncertain ? "upload_uncertain" : "upload_rejected" }, { status: 502, headers: jsonHeaders });
        }
        const saved = await personal("inbox", { update_id, source: "miniapp", action: "hw:media", id: Number(itemId),
          media: result.media, requirePrivacy: true, compact, grant });
        mark("inbox");
        if (!saved.ok) return saved;
        return receipt(compact && (await saved.json()).item);
      };
      const work = finish();
      context?.waitUntil?.(work.then(() => {}, () => {}));
      return await work;
    } finally { void input.cancel(); }
  }
  const input = request.method === "GET" ? Object.fromEntries(url.searchParams) : await readJson(request, 8192);
  if (route === "directory") {
    const { kind, id: target, week } = input;
    if (!["teacher","group","room"].includes(kind) || (target !== undefined && (typeof target !== "string" || target.length > 180))
      || (week !== undefined && typeof week !== "boolean")) return fail(400);
    return new Response((await personal("miniapp/directory", { kind, id: target, week })).body, { headers: jsonHeaders });
  }
  if (route === "thumbs") {
    const { itemId, files } = input;
    if (!itemIdValid(itemId) || !Array.isArray(files) || !files.length || files.length > 10
      || files.some(ref => !Number.isInteger(ref?.index) || !attachmentIndexValid(ref.index) || !attachmentKeyValid(ref.key))
      || new Set(files.map(ref => ref.index)).size !== files.length) return fail(400);
    const refs = files.map(({ index, key }) => ({ index, key }));
    const { ids } = await (await personal("miniapp/thumbs", { itemId, files: refs, requirePrivacy: true })).json();
    if (!Array.isArray(ids) || ids.length !== files.length) return fail(502);
    mark("file");
    const batch = await thumbnailBatch(env.BOT_TOKEN, ids);
    mark("telegram");
    return batch;
  }
  if (route === "file" || route === "file-link") {
    const { itemId, index, key } = input;
    if (!itemIdValid(itemId) || !attachmentIndexValid(index) || (key !== undefined && !attachmentKeyValid(key))) return fail(400);
    const file = await (await personal("miniapp/file", { itemId, index: Number(index), key, requirePrivacy: true })).json();
    mark("file");
    if (!mediaKey(file.id)) return fail(404);
    if (route === "file-link") return Response.json({
      url: await makeFileLink(url.origin, fileSecret, id, itemId, index, file.id),
    }, { headers: jsonHeaders });
    if (proof && proof.attachment !== await attachmentFingerprint(file.id)) return fail(404);
    const bytes = await telegramFile(env.BOT_TOKEN, file.id);
    mark("telegram");
    if (!bytes?.ok) return fail(502);
    const headers = { "content-type": file.type === "p" ? "image/jpeg" : "application/octet-stream",
      "content-disposition": file.type === "p" ? "inline" : "attachment", "vary": "Authorization",
      "x-content-type-options": "nosniff", "cache-control": "private, max-age=3600" };
    if (proof) {
      const name = (file.name || (file.type === "p" ? "photo.jpg" : "file")).replace(/[\x00-\x1f\x7f"\\/]/gu, "_");
      const ascii = name.replace(/[^\x20-\x7e]/gu, "_");
      const encoded = encodeURIComponent(name.toWellFormed()).replace(/['()*]/gu, char => "%" + char.charCodeAt(0).toString(16));
      headers["content-disposition"] = `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
      headers["access-control-allow-origin"] = "https://web.telegram.org";
      headers["cache-control"] = "private, no-store";
      headers["referrer-policy"] = "no-referrer";
    }
    return new Response(bytes.body, { headers });
  }
  const action = appAction(input), update_id = await appUpdateId(id, input.requestId);
  if (!action || !update_id) return fail(400);
  await personal("inbox", { ...action, update_id, source: "miniapp", requirePrivacy: true });
  return bootstrap(1);
}
