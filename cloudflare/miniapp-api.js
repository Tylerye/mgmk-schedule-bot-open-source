import { miniAppIdentity, miniAppUsername } from "./miniapp-auth.js";
import { appEnabled, previewAllowed } from "../src/personal/miniapp-access.js";
import { appAction, appUpdateId, itemIdValid } from "../src/personal/miniapp-actions.js";
import { attachmentKeyValid, collectHomeworkMedia, mediaKey } from "../src/personal/homework-media.js";
import { InputError, readJson } from "./request-json.js";
import { openUpload } from "./miniapp-upload.js";
import { attachmentFingerprint, attachmentIndexValid, makeFileLink, verifyFileLink } from "./miniapp-file-link.js";
import { accountRequest } from "./account-privacy.js";
import { authorCopy, dispatchTeacherBatch } from "./teacher-batch.js";
import { groupHomework, teacherHomework } from "./teacher-homework.js";
import { applicationGeneration, applicationView, applyTeacher, changeCurator, teacherApplication } from "./teacher-apply.js";
import { issueFirstTeacherCard } from "./teacher-day.js";
import { privacyVersion } from "../src/personal/privacy.js";
import { reviewRequest } from "../src/personal/reviews.js";
import { ideaRequest, ideasAllowed } from "../src/personal/ideas.js";

const jsonHeaders = { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" };
const fail = status => new Response('{"ok":false}', { status, headers: jsonHeaders });
const retrySeconds = value => /^[1-9]\d{0,8}$/u.test(String(value)) ? Number(value) : 60;
const downloadLimited = seconds => new Response('{"ok":false}', {
  status: 429, headers: { ...jsonHeaders, "retry-after": String(retrySeconds(seconds)) },
});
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

async function telegram(token, method, body, headers, signal) {
  const response = await fetch("https://api.telegram.org/bot" + token + "/" + method, { method: "POST", redirect: "manual", body, headers, signal });
  const data = await response.json().catch(() => null);
  if (response.ok && data?.ok === true) return { result: data.result };
  const rejected = [400, 401, 403, 413, 429].includes(response.status)
    && data?.ok === false && data.error_code === response.status;
  return { rejected, status: response.status, retryAfter: data?.parameters?.retry_after };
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
      const { result, status, retryAfter } = await telegram(token, "getFile", new URLSearchParams({ file_id: id }), undefined, signal);
      if (status === 429 || status >= 500) throw Object.assign(Error("getFile unavailable"), { status, retryAfter });
      const path = result?.file_path;
      // Telegram can return an opaque basename with no extension.
      if (typeof path !== "string" || !/^(?:[A-Za-z0-9_-]+\/)+[A-Za-z0-9_-]+(?:\.[A-Za-z0-9]+)?$/u.test(path)) return null;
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

// Enforce a per-slot bound even for chunked downloads.
async function thumbnail(token, id, limit, signal) {
  if (!mediaKey(id)) return null;
  const response = await telegramFile(token, id, limit, signal);
  if (!response?.ok || !response.body || Number(response.headers.get("content-length")) > limit) {
    await response?.body?.cancel();
    return null;
  }
  const reader = response.body.getReader(), chunks = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      const expected = Number(response.headers.get("content-length"));
      if (!length || (expected && !response.headers.has("content-encoding") && length !== expected))
        throw Error("incomplete photo");
      return new Blob(chunks);
    }
    length += value.byteLength;
    if (length > limit) { await reader.cancel(); return null; }
    chunks.push(value);
  }
}

// Big-endian uint32 lengths in request order, followed by the raw files.
// Zero means the client should use its existing full-photo queue for that slot.
// Album clients can also use legacy photos without a small Telegram size.
async function thumbnailBatch(token, ids, originals, large) {
  const deadline = AbortSignal.timeout(18000);
  // One slow file must not consume the whole album deadline. Retry only
  // failed reads, with the original authorization and no extra D1 lookups.
  let retries = 4;
  let limitedFor = 0;
  async function part(id, limit, timeout) {
    for (let attempt = 0; !deadline.aborted; attempt++) {
      try {
        return await thumbnail(token, id, limit, AbortSignal.any([deadline, AbortSignal.timeout(timeout)]));
      } catch (error) {
        if (error.status === 429) limitedFor = Math.max(limitedFor, retrySeconds(error.retryAfter));
        if (!originals || attempt || !retries || deadline.aborted) return null;
        const delay = error.status === 429 ? (Number(error.retryAfter) || 30) * 1000 : 150;
        if (delay > 2000) return null;
        retries--;
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
    return null;
  }
  const lengths = new DataView(new ArrayBuffer(ids.length * 4)), parts = [];
  let next = 0, remaining = 3 * MiB - lengths.byteLength;
  async function download() {
    while (next < ids.length) {
      const i = next++;
      let blob = await part(ids[i], originals ? 192 * 1024 : 48 * 1024, 3000);
      const full = !blob?.size && Boolean(originals?.[i]);
      if (full && remaining > 0) blob = await part(originals[i], Math.min(remaining, large ? 2 * MiB : MiB), 5000);
      if (blob?.size > remaining) blob = null;
      remaining -= blob?.size ?? 0;
      parts[i] = blob ?? new Blob([]);
      lengths.setUint32(i * 4, parts[i].size + (full && parts[i].size ? 0x80000000 : 0));
    }
  }
  await Promise.all(Array.from({ length: Math.min(5, ids.length) }, download));
  if (limitedFor && parts.every(blob => !blob.size)) return downloadLimited(limitedFor);
  return new Response(new Blob([lengths.buffer, ...parts]), {
    headers: { ...jsonHeaders, "content-type": "application/octet-stream" },
  });
}

export async function miniAppApi(request, env, route, context) {
  if (!["bootstrap", "media", "review-media", "file", "review-file", "thumbs"].includes(route))
    return handle(request, env, route, undefined, context);
  const stages = [];
  let start = performance.now();
  function mark(name) {
    const now = performance.now();
    stages.push(name + ";dur=" + Math.max(0, now - start).toFixed(1));
    start = now;
  }
  const response = await handle(request, env, route, mark, context)
    .catch(error => error?.status === 429 && ["file", "review-file", "thumbs"].includes(route)
      ? downloadLimited(error.retryAfter) : fail(error instanceof InputError ? error.status : 503));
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
  const download = route === "thumbs" || route === "file" || route === "file-link" || route === "review-file";
  const reading = route === "bootstrap" || route === "directory";
  const limiter = (route === "media" || route === "review-media" ? env.MINIAPP_UPLOAD
    : download ? env.MINIAPP_DOWNLOAD ?? env.MINIAPP_READ : reading ? env.MINIAPP_READ : null) ?? env.MINIAPP_USER;
  if (!(await limiter.limit({ key: String(id) })).success) return download ? downloadLimited() : fail(429);
  mark("auth");
  mark("main");
  const ideas = ideasAllowed(env.PERSONAL_IDEAS, id, env.ADMIN_USER_ID);
  const username = !linked && miniAppUsername(request.headers.get("authorization"));
  const preview = !linked && previewAllowed(env.MINIAPP_PREVIEW, id, username, env.ADMIN_USER_ID);
  if ((route === "teacher" || route === "teacher-hw") && !preview) return fail(404);
  if (route === "ideas" && !ideas) return fail(404);
  const personal = async (path, data, { signal } = {}) => {
    const response = await env.PERSONAL.fetch("https://personal.internal/" + path, { method: "POST",
      headers: { authorization: "Bearer " + env.PERSONAL_SHARED_SECRET, "content-type": "application/json" },
      signal, body: JSON.stringify({ ...data, userId: id }) });
    if (route === "media" && response.status === 409
      && (path === "miniapp/upload" || path === "inbox" || path === "miniapp/review-photo")) {
      const reason = (await response.json().catch(() => null))?.reason;
      if (["upload_busy", "uploads_paused", "attachment_limit", "upload_uncertain"].includes(reason))
        return Response.json({ ok: false, reason }, { status: 409, headers: jsonHeaders });
      return fail(409);
    }
    if (route === "review-media" && response.status === 409 && path === "miniapp/review-photo") {
      const reason = (await response.json().catch(() => null))?.reason;
      if (reason === "uploads_paused") return Response.json({ ok: false, reason }, { status: 409, headers: jsonHeaders });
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
  const bootstrap = async (v, resumeTeacher = false) => {
    const response = personal("miniapp/bootstrap", { v, ...(preview && { onboarding: true }), checkEntry: route === "bootstrap", lang: url.searchParams.get("lang"), countOpen: opening, ...(preview && opening && username && { previewUsername: username }) });
    const [result, application] = await Promise.all([response, preview ? teacherApplication(env.DB, id) : null]);
    const data = await result.json();
    if (route === "bootstrap") {
      mark("privacy");
      if (["consent", "deleting"].includes(data.status)) return Response.json(data, { headers: jsonHeaders });
      if (result.headers.get("x-app-entry") !== "1") return fail(503);
    }
    // Consent is durable before the bot inbox creates the users row. The
    // first authenticated launch can already choose a role during that gap.
    if (data.status === "no-user" && preview) data.status = "no-group";
    // One indexed read, only for the preview accounts. A teacher may have no
    // student group at all, so "no-group" carries the request too.
    const shown = preview && (data.status === "ready" || data.status === "no-group");
    const teacher = shown ? applicationView(application) : null;
    const subscription = data.subscription ?? data.settings;
    // A successful consent or resume can make an approved profile eligible.
    // Ordinary opens and replays of accepted consent never trigger delivery.
    if (resumeTeacher && !subscription?.paused && teacher?.status === "approved" && application.userId === id)
      context?.waitUntil?.(issueFirstTeacherCard(env, application).catch(() => console.warn("teacher_first_card_deferred")));
    delete data.subscription;
    const teacherSettings = teacher?.status === "approved" && subscription
      ? { sound: subscription.sound, paused: subscription.paused } : null;
    const assignments = shown && data.status === "ready" && teacher?.status !== "approved"
      ? await groupHomework(env.DB, data.group?.id) : null;
    return Response.json({ ...data, privacy: true, ...(teacher && { teacher }),
      ...(teacherSettings && { teacherSettings }),
      ...(assignments && { teacherHomework: assignments }), ...(ideas && data.status === "ready" && { ideas: true }), ...(shown && { preview: true }) }, { headers: jsonHeaders });
  };
  if (route === "consent") {
    const input = await readJson(request, 128);
    if (input.version !== privacyVersion) return fail(409);
    const consent = await account(false, input.version);
    if (!consent.allowed) return fail(409);
    return bootstrap(1, consent.accepted === true);
  }
  if (route === "bootstrap") {
    const result = await bootstrap(url.searchParams.get("v") === "1" ? 1 : 0);
    if (String(id) === String(env.ADMIN_USER_ID)) result.headers.set("X-Owner-Timing", "1");
    return result;
  }
  // Snapshot before checking Personal, including time spent waiting for the directory.
  const generation = route === "teacher" ? await applicationGeneration(env.DB) : null;
  const preferences = await account(false);
  mark("privacy");
  if (!preferences.allowed) return fail(403);
  if (route === "teacher-hw") {
    const input = await readJson(request, 16384);
    try {
      const result = await teacherHomework(env.DB, id, input, personal, username, new Date(), env.WORKER_PUBLIC_ORIGIN || url.origin,
        (item, groupKey) => {
          context?.waitUntil?.(dispatchTeacherBatch(env, { target: { author: id, groupKey, id: item.id } })
            .catch(() => console.warn("teacher_batch_deferred")));
          context?.waitUntil?.(authorCopy(env, id, item, groupKey, preferences)
            .catch(() => console.warn("teacher_copy_unknown")));
        },
        (item, groupKey) => context?.waitUntil?.(dispatchTeacherBatch(env, { target: { author: id, groupKey, id: item.id } })
          .catch(() => console.warn("teacher_batch_deferred"))));
      return Response.json(result, { headers: jsonHeaders });
    } catch (error) {
      if (error instanceof InputError && error.status === 400 && ["lesson", "date", "text", "room", "period", "ambiguous"].includes(error.message))
        return Response.json({ ok: false, reason: error.message }, { status: 400, headers: jsonHeaders });
      throw error;
    }
  }
  if (route === "teacher") {
    const fields = new URLSearchParams(String(request.headers.get("authorization")).slice(4));
    let user = null;
    try { user = JSON.parse(fields.get("user")); } catch { /* Verified above; names are optional. */ }
    // Names, keys and groups are taken from the same directory the client lists.
    const directory = async kind => (await (await personal("miniapp/directory", { kind, application: true })).json()).items;
    const input = await readJson(request, 1024);
    const outcome = input.op === "curator-request" || input.op === "curator-remove"
      ? await changeCurator(env, id, input, directory, generation)
      : await applyTeacher(env, id, user, input, directory, generation);
    if (!outcome.ok) return fail(outcome.status);
    return bootstrap(1);
  }
  if (route === "reviews") {
    const action = reviewRequest(await readJson(request, 4096));
    if (!action) return fail(400);
    return new Response((await personal("miniapp/reviews", action)).body, { headers: jsonHeaders });
  }
  if (route === "ideas") {
    // A 500-character answer fits even with four UTF-8 bytes per character.
    const idea = ideaRequest(await readJson(request, 4096));
    if (!idea) return fail(400);
    if ((idea.op === "reply" || idea.op === "delete") && String(id) !== String(env.ADMIN_USER_ID)) return fail(403);
    return new Response((await personal("miniapp/ideas", idea)).body, { headers: jsonHeaders });
  }
  if (route === "review-media") {
    const length = Number(request.headers.get("content-length"));
    if (length > 10 * MiB + 8192) return fail(413);
    const input = await openUpload(request, { item: false });
    try {
      const { file } = input;
      const token = input.requestId;
      const type = uploadType({ ...file, size: input.estimated === null ? 1 : Math.max(1, input.estimated - 2) });
      if (type !== "p" || !token || !await appUpdateId(id, token)) return fail(400);
      if (!uploadMatchesType(file, input.sample)) return fail(400);
      const finish = async () => {
        const begun = await personal("miniapp/review-photo", { op: "begin", requestId: token });
        if ((await begun.json()).existing) return Response.json({ ok: true, photo: token }, { headers: jsonHeaders });
        const prepared = await input.prepare(String(id), "photo", 10 * MiB);
        const upload = prepared("");
        const sent = await telegram(env.BOT_TOKEN, "sendPhoto", upload.body, upload.headers,
          AbortSignal.timeout(25000)).catch(() => null);
        mark("telegram");
        const result = sent?.result && collectHomeworkMedia(sent.result);
        if (!result || result.media.t !== "p") {
          const uncertain = !sent?.rejected;
          return Response.json({ ok: false, reason: uncertain ? "upload_uncertain" : "upload_rejected" },
            { status: 502, headers: jsonHeaders });
        }
        await personal("miniapp/review-photo", { op: "save", requestId: token, photo: result.media });
        mark("upload");
        return Response.json({ ok: true, photo: token }, { headers: jsonHeaders });
      };
      const work = finish();
      context?.waitUntil?.(work.then(() => {}, () => {}));
      return await work;
    } finally { void input.cancel(); }
  }
  if (route === "review-file") {
    const { id: reviewId, key, full } = await readJson(request, 256);
    if (!itemIdValid(reviewId) || !attachmentKeyValid(key)) return fail(400);
    const file = await (await personal("miniapp/review-photo", {
      op: "file", id: Number(reviewId), key, full: full === true,
    })).json();
    mark("file");
    if (!mediaKey(file.id)) return fail(404);
    const bytes = await telegramFile(env.BOT_TOKEN, file.id);
    mark("telegram");
    if (!bytes?.ok) return fail(502);
    return new Response(bytes.body, { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=3600",
      "vary": "Authorization", "x-content-type-options": "nosniff" } });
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
    const personalWeek = kind === "teacher" && week === true && input.personalWeek === true;
    return new Response((await personal("miniapp/directory", { kind, id: target, week,
      ...(personalWeek && { personalWeek: true, english: preferences.lang === "en" }) })).body, { headers: jsonHeaders });
  }
  if (route === "thumbs") {
    const { itemId, files } = input;
    if (!itemIdValid(itemId) || !Array.isArray(files) || !files.length || files.length > 10
      || files.some(ref => !Number.isInteger(ref?.index) || !attachmentIndexValid(ref.index) || !attachmentKeyValid(ref.key))
      || new Set(files.map(ref => ref.index)).size !== files.length) return fail(400);
    const refs = files.map(({ index, key }) => ({ index, key }));
    const { ids, originals } = await (await personal("miniapp/thumbs", { itemId, files: refs, album: input.album === true, requirePrivacy: true })).json();
    if (!Array.isArray(ids) || ids.length !== files.length) return fail(502);
    mark("file");
    const batch = await thumbnailBatch(env.BOT_TOKEN, ids, input.album === true ? originals : null, input.large === true);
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
  const teacherPreferences = preview && /^(?:lang:(?:ru|en)|toggle:(?:sound|paused))$/u.test(action.action)
    && (await teacherApplication(env.DB, id))?.status === "approved";
  await personal("inbox", { ...action, update_id, source: "miniapp", requirePrivacy: true,
    ...(teacherPreferences && { teacherPreferences: true }),
    ...(preview && action.action.startsWith("group:") && input.onboarding === true &&
      { onboarding: true, ...(input.appOnly === true && { appOnly: true }) }) });
  return bootstrap(1, teacherPreferences && action.action === "toggle:paused");
}
