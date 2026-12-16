import { drafts, saveFiles, removeFile } from "./album-drafts.js";
import { state, atLeast, findTask, photosOf, haptic, webApp, words } from "./model.js";
import { make, button, confirmAction, icon } from "./ui.js";
import { modalLayer, overlay } from "./nav.js";
import { accept, act, api, fail, refreshAttachmentConflict, render, requestId, say, settled, syncAttachments, timing } from "./app.js";
import { devicePhoto, dropDevicePhoto, keepPhoto } from "./device-photos.js";

export function pickFiles(kind, multiple, onPick) {
  const input = make("input");
  input.type = "file";
  input.multiple = multiple;
  input.accept = kind === "p" ? "image/jpeg,image/png,image/webp,image/heic" : ".pdf,.docx,.xlsx,.pptx,.txt";
  input.addEventListener("change", () => onPick([...input.files]));
  input.click();
}
// The viewer may reuse a full photo, never a thumbnail.
const photoUrls = new Map();
// Limit background requests, with room for one album of oversized originals.
// A viewer can start a queued photo immediately or use a download in progress.
let previewQueue = Promise.resolve(), quietUntil = 0;
const previewStarts = [];
const previewsPerMinute = 8;
async function previewSlot(isQueued, maxStarts = previewsPerMinute) {
  while (isQueued()) {
    if (typeof state !== "undefined" && state.upload?.total) { await new Promise(resolve => setTimeout(resolve, 250)); continue; }
    const now = Date.now();
    if (now < quietUntil) return;
    while (previewStarts.length && now - previewStarts[0] >= 60000) previewStarts.shift();
    const wait = previewStarts.length >= maxStarts ? previewStarts[0] + 60000 - now : 0;
    if (wait <= 0) return;
    await new Promise(resolve => setTimeout(resolve, wait));
  }
}
async function download(route, body, options) {
  if (Date.now() < quietUntil) throw Object.assign(new Error("download cooldown"), { status: 429 });
  try { return await api(route, body, options); }
  catch (error) {
    if (error?.status === 429) quietUntil = Math.max(quietUntil, Date.now() + Math.max(60, error.retryAfter || 0) * 1000);
    throw error;
  }
}
const memoryPhotoKey = (item, file) => file.key ?? item.id + ":" + file.index;
const thumbKey = file => "thumb:" + file.key;
async function unpackThumbs(blob, count) {
  // Big-endian lengths. The high bit marks a bounded original, safe to reuse in the viewer.
  let offset = count * 4;
  if (blob.size < offset || blob.size > offset + count * 2 * 1024 * 1024) return [];
  const lengths = new DataView(await blob.slice(0, offset).arrayBuffer()), result = [];
  for (let i = 0; i < count; i++) {
    const raw = lengths.getUint32(i * 4), full = raw >= 0x80000000, length = raw & 0x7fffffff;
    if (length > (full ? 2048 : 192) * 1024 || offset + length > blob.size) return [];
    result.push(length ? { full, blob: blob.slice(offset, offset + length, "image/jpeg") } : null);
    offset += length;
  }
  return offset === blob.size ? result : [];
}

async function loadThumbs(item, entries) {
  await Promise.all(entries.map(async e => {
    const local = await devicePhoto(e.key) ?? await devicePhoto(e.file.key);
    if (local) { e.cached = true; e.finish(local); }
  }));
  const pending = () => entries.filter(e => !e.cached && e.active());
  if (!pending().length) return;
  previewQueue = previewQueue.then(async () => {
    await previewSlot(() => pending().length > 0);
    const missing = pending();
    if (!missing.length) return;
    const files = missing.map(({ file }) => ({ index: file.index, key: file.key }));
    if (Date.now() >= quietUntil) previewStarts.push(Date.now());
    const data = await download("thumbs", { itemId: String(item.id), files, album: true, large: true }, { blob: true, timeout: 25000 });
    const blobs = await unpackThumbs(data, files.length);
    missing.forEach((entry, i) => {
      const part = blobs[i];
      if (part && entry.active()) {
        if (part.full) seedPhoto(entry.file.key, part.blob);
        else void keepPhoto(entry.key, part.blob);
      }
      entry.finish(part?.blob);
    });
  }).catch(error => {
    for (const entry of pending()) {
      if ([403, 404, 409, 429].includes(error?.status)) entry.fail(error);
      else entry.finish(null);
    }
  });
}

function previewUrl(item, first) {
  const known = photoUrls.get(thumbKey(first));
  if (known) return known.promise;
  const entries = [];
  for (const file of [first, ...photosOf(item)]) {
    if (!file.key || photoUrls.has(file.key) || photoUrls.has(thumbKey(file))) continue;
    const key = thumbKey(file);
    const entry = { item: item.id, file, key, active: () => photoUrls.get(key) === entry };
    entry.promise = new Promise((resolve, reject) => { entry.finish = resolve; entry.fail = reject; }).then(blob => {
      if (!entry.active()) return null;
      if (blob) return URL.createObjectURL(blob);
      photoUrls.delete(key);
      return photoUrl(item, file.index, false, true);
    }, error => {
      if (entry.active()) photoUrls.delete(key);
      throw error;
    });
    // A draft may render only a subset of the preloaded album.
    void entry.promise.catch(() => {});
    entry.cancel = () => entry.finish(null);
    photoUrls.set(key, entry);
    entries.push(entry);
    if (entries.length === 10) break;
  }
  void loadThumbs(item, entries).catch(() => entries.forEach(entry => entry.finish(null)));
  return entries[0].promise;
}

function photoUrl(item, index, wanted = false, fullOnly = false) {
  const file = (item.media ?? []).find(entry => entry.index === index);
  if (!file) return Promise.resolve(null);
  const key = memoryPhotoKey(item, file);
  const known = photoUrls.get(key);
  if (known) {
    if (wanted) known.promote?.();
    return known.promise;
  }
  const entry = { item: item.id, wanted, queued: false };
  if (!wanted && !fullOnly && file.key && (file.thumb || photosOf(item).length > 1)) return previewUrl(item, file);
  let resolvePhoto, rejectPhoto;
  const pending = new Promise((resolve, reject) => { resolvePhoto = resolve; rejectPhoto = reject; });
  const active = () => photoUrls.get(key) === entry;
  const isQueued = () => entry.queued && active();
  async function fetchPhoto() {
    entry.queued = false;
    try {
      const blob = await download("file", { itemId: String(item.id), index, key: file.key }, { blob: true });
      if (active() && file.key) void keepPhoto(file.key, blob);
      resolvePhoto(blob);
    } catch (error) {
      rejectPhoto(error);
    }
  }
  entry.promote = () => {
    entry.wanted = true;
    if (isQueued()) void fetchPhoto();
  };
  entry.cancel = () => resolvePhoto(null);
  entry.promise = pending.then(blob => {
    if (active() && blob) return URL.createObjectURL(blob);
    if (active()) photoUrls.delete(key);
    return null;
  }).catch(error => {
    if (active()) photoUrls.delete(key);
    throw error;
  });
  photoUrls.set(key, entry);
  void (async () => {
    const kept = file.key ? await devicePhoto(file.key) : null;
    if (kept || !active()) { resolvePhoto(kept); return; }
    entry.queued = true;
    if (entry.wanted) { entry.promote(); return; }
    previewQueue = previewQueue.then(async () => {
      await previewSlot(isQueued, fullOnly && file.key ? 12 : previewsPerMinute);
      if (!isQueued()) return;
      if (Date.now() >= quietUntil) previewStarts.push(Date.now());
      await fetchPhoto();
    }).catch(rejectPhoto);
  })().catch(rejectPhoto);
  return entry.promise;
}
// A photo the phone has just sent is shown from the phone: no download.
function seedPhoto(key, blob) {
  if (!key || photoUrls.has(key)) return;
  photoUrls.set(key, { promise: Promise.resolve(URL.createObjectURL(blob)), item: null });
  void keepPhoto(key, blob);
}
function releasePhoto(key, entry) {
  photoUrls.delete(key);
  entry.cancel?.();
  void entry.promise.then(url => { if (url) URL.revokeObjectURL(url); }, () => {});
}
// Keys stay the same when other attachments are removed, so photos already
// on screen are kept and only those gone from the list are released.
export function prunePhotos(homework) {
  const keys = new Set((homework ?? []).flatMap(item => photosOf(item).flatMap(file =>
    file.key ? [memoryPhotoKey(item, file), thumbKey(file)] : [memoryPhotoKey(item, file)])));
  for (const [key, entry] of photoUrls) if (!keys.has(key)) releasePhoto(key, entry);
}

export const storedPhoto = (item, index) => photoUrl(item, index);
// A preview that cannot be decoded (a cut download, a damaged phone copy) is
// dropped from both caches and asked for once more, once per session.
const healed = new Set();
export function healPhoto(item, index, wanted = false) {
  const file = (item.media ?? []).find(entry => entry.index === index);
  if (!file) return Promise.resolve(null);
  const key = memoryPhotoKey(item, file);
  if (healed.has(key)) return Promise.resolve(null);
  healed.add(key);
  for (const retryKey of [key, thumbKey(file)]) {
    const known = photoUrls.get(retryKey);
    if (known) releasePhoto(retryKey, known);
  }
  return (file.key ? Promise.all([dropDevicePhoto(file.key), dropDevicePhoto(thumbKey(file))]) : Promise.resolve())
    .then(() => photoUrl(item, index, wanted, true))
    .catch(error => {
      if (error?.status === 429) healed.delete(key);
      throw error;
    });
}
// Never leave the browser's broken-image mark: retry once, then an empty tile.
function whenBroken(image, tile, heal) {
  const give = () => { image.onerror = null; image.removeAttribute("src"); tile.classList.add("broken"); };
  image.onerror = () => {
    if (!heal) return give();
    image.onerror = null; image.removeAttribute("src");
    heal().then(url => { if (!url) return give(); image.onerror = give; image.src = url; }).catch(give);
  };
}
// A thumbnail with a corner cross. Without a source it shows only its place.
export function draftThumb(source, label, remove, heal) {
  const tile = make("div", null, "thumb"), image = make("img");
  image.alt = ""; image.decoding = "async";
  whenBroken(image, tile, heal);
  tile.append(image);
  if (source) Promise.resolve(source).then(url => { if (url) image.src = url; }).catch(error => { if ([403, 404].includes(error?.status)) tile.classList.add("broken"); });
  const drop = button(null, "thumb-x", remove);
  drop.append(icon("close"));
  drop.setAttribute("aria-label", words().removeAttachment + " · " + label);
  tile.append(drop);
  return tile;
}

// The task screen only shows attachments. Adding and removing them is done in
// "Edit" (removing also inside the photo viewer), so a tap meant for a photo
// never changes the task.
export function attachments(item) {
  const box = make("section", null, "media");
  box.append(make("h2", words().attachments));
  showFailures(item, box);
  const uploading = state.upload?.total && state.upload.item === item.id ? state.upload : null;
  if (uploading) box.append(make("p", words().uploading(uploading.index, uploading.total)
    + (uploading.retrying ? " · " + words().uploadRetry : ""), "upload-note"));
  const grid = make("div", null, "thumbs");
  let downloadNotice;
  const waiting = new Set();
  function retryAfterLimit(load) {
    waiting.add(load);
    if (downloadNotice) return;
    downloadNotice = make("p", words().downloadsBusy, "upload-note");
    downloadNotice.setAttribute("role", "status");
    grid.before(downloadNotice);
    // One timer per visible album. A later 429 may extend the cooldown.
    function resume() {
      if (!grid.isConnected) return;
      const delay = quietUntil - Date.now();
      if (delay > 0) { setTimeout(resume, Math.min(delay, 2147483647)); return; }
      downloadNotice.remove();
      downloadNotice = null;
      for (const retry of waiting) retry();
      waiting.clear();
    }
    resume();
  }
  for (const [position, file] of photosOf(item).entries()) {
    const tile = make("div", null, "thumb"), open = button(null, "thumb-open", () => openViewer(item.id, position));
    const image = make("img");
    image.alt = "";
    open.setAttribute("aria-label", words().addPhoto + " " + (position + 1));
    image.decoding = "async";
    open.append(image);
    tile.append(open);
    const number = make("span", String(position + 1), "thumb-number");
    open.append(number);
    whenBroken(image, tile, () => healPhoto(item, file.index));
    // The full-size viewer stays independent of a pending batch.
    const load = () => photoUrl(item, file.index).then(url => { if (url) { image.src = url; number.remove(); } })
      .catch(error => {
        if ([403, 404].includes(error?.status)) tile.classList.add("broken");
        if (error?.status === 429) retryAfterLimit(load);
      });
    load();
    grid.append(tile);
  }
  // Photos on their way show at once from the phone, dimmed until they land.
  for (const [position, url] of (uploading?.previews ?? []).entries()) {
    if (!url || position < uploading.index - 1) continue;
    const tile = make("div", null, "thumb sending"), image = make("img");
    image.alt = ""; image.src = url;
    tile.append(image, make("span", null, "spinner"));
    tile.setAttribute("aria-label", words().sending);
    grid.append(tile);
  }
  for (const file of (item.media ?? []).filter(entry => entry.type !== "photo")) {
    const row = make("div", null, "file");
    const preview = /\.(?:pdf|jpe?g|png|webp|gif)$/iu.test(file.name ?? "");
    const openButton = button(null, "file-open", () => preview ? previewFile(item, file) : downloadFile(item, file));
    openButton.append(make("span", null, "file-icon"), make("span", file.name ?? words().files(1), "file-name"));
    row.append(openButton);
    if (preview) row.append(button(words().download, "link", () => downloadFile(item,file)));
    grid.append(row);
  }
  if (!grid.childElementCount && !uploading && box.childElementCount === 1) return null;
  if (grid.childElementCount) box.append(grid);
  return box;
}

function dropMedia(item, file) {
  if (state.upload?.item === item.id) return;
  if (!file.key) return refreshAttachmentConflict();
  return act({ action: "hw:dropmedia:" + item.id + ":" + file.index + ":" + file.key }, null, { badRequest: words().dropSoon });
}

// Documents open through a short-lived link that Telegram downloads itself.
async function downloadFile(item, file) {
  try {
    const { url } = await download("file-link", { itemId: String(item.id), index: file.index, key: file.key });
    if (atLeast("8.0") && webApp.downloadFile) webApp.downloadFile({ url, file_name: file.name ?? "file" });
    else webApp?.openLink?.(url);
  } catch (error) { say(error?.status === 429 ? words().downloadsBusy : words().fileInChat); }
}
const pdfModuleUrl = new URL("./pdf-preview.js", import.meta.url);
async function previewFile(item, file) {
  const layer = make("div", null, "viewer"), head = make("div", null, "viewer-top");
  const stage = make("div", null, "file-preview"), tools = make("div", null, "viewer-bottom");
  const status = make("p", words().loading);
  status.setAttribute("role","status");
  let resource, dispose, closed = false;
  const close = () => {
    closed = true; dispose?.(); resource?.(); unmount(); overlay(null);
  };
  const closeButton = button(words().close,"viewer-close",close);
  layer.setAttribute("aria-label",file.name);
  head.append(make("span",file.name),closeButton);
  stage.append(status);
  tools.append(button(words().download,"link",() => downloadFile(item,file)));
  layer.append(head,stage,tools);
  const unmount = modalLayer(layer);
  overlay(close);
  closeButton.focus({preventScroll:true});
  try {
    const blob = await download("file", { itemId: String(item.id), index: file.index, key: file.key }, { blob: true });
    if (closed) return;
    if (/\.pdf$/iu.test(file.name)) {
      let viewPdf;
      try { ({ viewPdf } = await import("./pdf-preview.js")); }
      catch (error) {
        if (closed || await window.recoverModule?.(pdfModuleUrl)) return;
        throw error;
      }
      if (closed) return;
      dispose = await viewPdf(blob, stage, tools, () => closed);
      if (closed) dispose?.();
    } else {
      const url = URL.createObjectURL(blob);
      resource = () => URL.revokeObjectURL(url);
      const image = make("img"); image.alt = file.name;
      image.onerror = () => { status.textContent = words().fileInChat; stage.replaceChildren(status); };
      image.onload = () => {
        if (closed) return;
        stage.className = "image-stage";
        dispose = imageControls(layer, stage, image, close).dispose;
        stage.replaceChildren(image);
      };
      image.src = url;
    }
  } catch (error) {
    if (!closed) { status.textContent = error?.status === 429 ? words().downloadsBusy : words().fileInChat; stage.replaceChildren(status); }
  }
}

// Keep the long side at 2000 px for small print and subscripts.
// A JPEG can carry location and device metadata. Drop APP1/APP13 and
// comments without re-encoding pixels. Keep the canvas path for orientation.
async function cleanJpeg(file) {
  const view = new DataView(await file.slice(0, 262144).arrayBuffer());
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return null;
  let start = 0, pos = 2;
  const parts = [];
  while (pos + 4 <= view.byteLength && view.getUint8(pos) === 255) {
    const marker = view.getUint8(pos + 1);
    if (marker === 0xda) return parts.length
      ? new File([...parts, file.slice(start)], file.name, { type: file.type }) : file;
    const size = view.getUint16(pos + 2);
    if (size < 2 || pos + size + 2 > view.byteLength) return null;
    if ([0xe1, 0xed, 0xfe].includes(marker)) {
      if (marker === 0xe1 && size > 16 && view.getUint32(pos + 4) === 0x45786966) {
        const base = pos + 10, little = view.getUint16(base) === 0x4949;
        const table = base + view.getUint32(base + 4, little);
        if (table + 2 > pos + size + 2) return null;
        const n = view.getUint16(table, little);
        if (table + 2 + n * 12 > pos + size + 2) return null;
        for (let i = 0; i < n; i++) {
          const tag = table + 2 + 12 * i;
          if (view.getUint16(tag, little) === 274 && view.getUint16(tag + 8, little) !== 1) return null;
        }
      }
      parts.push(file.slice(start, pos));
      start = pos + 2 + size;
    }
    pos += 2 + size;
  }
  return null;
}

async function compress(file) {
  const start = performance.now();
  try {
    const url = URL.createObjectURL(file);
    let width, height;
    try {
      const image = new Image();
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = reject;
        image.src = url;
      });
      width = image.naturalWidth;
      height = image.naturalHeight;
    } finally { URL.revokeObjectURL(url); }
    const ratio = Math.min(1, 2000 / Math.max(width, height));
    if (ratio === 1 && file.type === "image/jpeg" && file.size <= 10 * 1024 * 1024) {
      const jpeg = await cleanJpeg(file);
      if (jpeg) return jpeg;
    }
    const options = ratio < 1 ? { resizeWidth: Math.max(1, Math.round(width * ratio)),
      resizeHeight: Math.max(1, Math.round(height * ratio)), resizeQuality: "medium" } : {};
    const bitmap = await createImageBitmap(file, options).catch(() => createImageBitmap(file));
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    const canvas = make("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", ratio < 1 ? 0.68 : 0.75));
    if (!blob) return file;
    return new File([blob], (file.name.replace(/\.[^.]+$/u, "") || "photo") + ".jpg", { type: "image/jpeg" });
  } catch { return file; }
  finally { timing("compress", start); }
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
// A weak network can lose the reply after the server took the file. The same
// requestId lets the server return the saved result. A previous upload can
// finish even after its slot expires, so keep that same ID until the deadline.
const retryUpload = error => error?.status === undefined || error.status === 429 || error.status === 503
  || (error.status === 409 && error.reason === "upload_busy");
const failures = new Map();
let restored = false;
export async function recoverAlbums() {
  if (restored || state.pending || !state.data?.group?.id) return;
  restored = true;
  const records = await drafts();
  const files = records.filter(e => !e.names);
  let partial = false;
  for (const record of records) {
    if (!record.names || record.group !== state.data?.group?.id) continue;
    partial ||= record.saved < record.total && !!findTask(record.task);
    await removeFile(record.id);
  }
  for (const id of new Set(files.map(e => e.task))) {
    const item = findTask(id);
    const entries = files.filter(e => e.task === id && e.group === state.data?.group?.id);
    if (!item || !entries.length) continue;
    const queue = [];
    for (const entry of entries) {
      if (["failed", "uncertain"].includes(entry.phase)) failures.set(entry.id, entry);
      else queue.push(entry);
    }
    if (state.pending) { restored = false; return; }
    if (queue.length) await uploadAll(item, queue);
  }
  if (partial) state.flash = state.lang === "en" ? "Some photos could not be saved. Add them again."
    : "Часть фото не успела сохраниться, добавь их еще раз";
  if (partial || files.length) render(true);
}

async function sendFile(item, file, waiting, compact, entry = { id: requestId() }) {
  const deadline = Date.now() + 200000;
  const { id } = entry;
  let check = entry.phase === "sending";
  for (let attempt = 0; ; attempt++) {
    try {
      if (check) {
        const status = await api("media?status=1", { itemId: String(item.id), requestId: id });
        if (status.item) return status;
        if (!status.missing || Date.now() - entry.created > 3600000)
          throw Object.assign(new Error("unknown"), { status: 409, reason: "upload_uncertain" });
      }
      entry.phase = "sending";
      if (entry.task) await saveFiles([entry]);
      const form = new FormData();
      form.set("itemId", String(item.id));
      form.set("requestId", id);
      form.set("file", file, file.name);
      return await api("media", null, { form, compact, timeout: Math.min(90000, Math.max(1, deadline - Date.now())) });
    } catch (error) {
      const delay = error?.status === 429 ? 60000 : [3000, 8000, 15000, 30000][Math.min(attempt, 3)];
      if (!retryUpload(error) || Date.now() + delay >= deadline) throw error;
      check = true;
      waiting();
      await pause(delay);
      if (Date.now() >= deadline) throw error;
    }
  }
}

function showFailures(item, box) {
  for (const entry of failures.values()) {
    if (entry.task !== item.id || entry.group !== state.data.group?.id) continue;
    const uncertain = entry.phase === "uncertain";
    const en = state.lang === "en";
    const label = uncertain ? words().uploadUncertain : en ? "Not sent" : "Не отправлено";
    const row = make("p", entry.file.name + " · " + label + " ", "upload-note");
    if (!uncertain) row.append(button(en ? "Retry" : "Повторить", "", () => {
      if (!state.pending && state.upload?.item !== item.id) void uploadAll(item, [{ ...entry, phase: "sending" }]);
    }));
    row.append(button(en ? "Dismiss" : "Убрать", "", () => {
      failures.delete(entry.id);
      void removeFile(entry.id);
      render(true);
    }));
    box.append(row);
  }
}

let uploads = Promise.resolve();
export function uploadAll(item, entries) {
  const group = state.data?.group?.id;
  const running = uploads.then(() => {
    if (state.data?.group?.id === group) return runUpload(item, entries);
  });
  uploads = running.catch(() => {});
  return running;
}
async function runUpload(item, entries) {
  if (!state.data) return;
  const limits = state.data.mediaLimits ?? { p: 15, d: 5 };
  const used = { p: photosOf(item).length, d: (item.media ?? []).length - photosOf(item).length };
  const room = { p: limits.p - used.p, d: limits.d - used.d };
  const created = Date.now();
  const queue = entries.filter(entry => entry.id || room[entry.kind]-- > 0).map((entry, position) => entry.id ? entry :
    { file: entry.file, kind: entry.kind, task: item.id, group: state.data.group?.id, created, position, id: requestId(), phase: "ready" });
  if (!queue.length) return say(words().limit);
  const previews = queue.map(entry => entry.kind === "p" ? URL.createObjectURL(entry.file) : null);
  let sent = 0, uncertain = false;
  state.flash = null;
  state.upload = { index: 1, total: queue.length, item: item.id, previews };
  try {
    render(true);
    await settled();
    // Persist the manifest first. After #1 starts, back up the remaining
    // originals in one transaction so a reload can resume compression too.
    const manifest = entries[0].id ? null : { id: "album-" + queue[0].id, created,
      task: item.id, group: queue[0].group, names: queue.map(e => e.file.name), total: queue.length, saved: 0 };
    const persist = async files => {
      if (await saveFiles(files)) return true;
      state.flash = state.lang === "en" ? "Keep the app open until upload finishes" : "Не закрывай приложение до конца загрузки";
      return false;
    };
    if (manifest) await persist([manifest]);
    let backed = false;
    const prepare = async index => {
      const entry = queue[index];
      if (!manifest && !entry.raw) return;
      if (index === 1 && manifest) {
        backed = await persist(queue.slice(1).map(e => ({ ...e, raw: true })));
        if (backed && manifest.saved === 1) await removeFile(manifest.id);
      }
      if (entry.kind === "p") entry.file = await compress(entry.file);
      delete entry.raw;
      if (!manifest || backed) await persist([entry]);
      else {
        const saved = manifest.saved === index ? index + 1 : manifest.saved;
        if (await persist([entry, { ...manifest, saved }])) manifest.saved = saved;
        if (manifest.saved === queue.length) await removeFile(manifest.id);
      }
    };
    // Sequential decoding bounds memory. Only the network overlaps it.
    const ready = [prepare(0)];
    for (const [index, entry] of queue.entries()) {
      await ready[index];
      if (state.data?.group?.id !== entry.group) throw new Error("group changed");
      const before = state.data;
      state.upload = { index: index + 1, total: queue.length, item: item.id, previews };
      render(true);
      const { file } = entry;
      const known = new Set((findTask(item.id)?.media ?? []).map(entry => entry.key));
      let result;
      try {
        while (ready.length < queue.length && ready.length <= index + 3) {
          const next = ready.length;
          ready.push(ready[next - 1].then(() => prepare(next)));
        }
        if (file.size > (entry.kind === "p" ? 10 : 20) * 1024 * 1024) throw Object.assign(new Error("size"), { status: 413 });
        result = await sendFile(item, file, () => {
          state.upload = { ...state.upload, retrying: true };
          render(true);
        }, index + 1 < queue.length, entry);
      } catch (error) {
        const unknown = error.reason === "upload_uncertain" || (error.status === 502 && error.reason !== "upload_rejected");
        if (!unknown && ![400, 413, 502].includes(error.status) && !retryUpload(error)) {
          await ready[ready.length - 1];
          for (let i = ready.length; i < queue.length; i++) await prepare(i);
          for (const rest of queue.slice(index)) {
            rest.phase = "failed";
            failures.set(rest.id, rest);
          }
          await saveFiles(queue.slice(index));
          throw error;
        }
        uncertain ||= unknown;
        entry.phase = unknown ? "uncertain" : "failed";
        failures.set(entry.id, entry);
        await saveFiles([entry]);
        continue;
      }
      await settled();
      if (state.data?.group?.id !== entry.group) throw new Error("group changed");
      if (result.status === "ready" && state.data !== before) {
        result = { status: "media", item: result.homework.find(task => task.id === item.id) };
      }
      if (result.status === "media") {
        if (result.item.id !== item.id || !state.data.homework.some(task => task.id === item.id)) throw new Error("stale");
        accept({ ...state.data, homework: state.data.homework.map(task => task.id === item.id
          ? { ...task, media: result.item.media } : task) });
      } else accept(result);
      sent++;
      failures.delete(entry.id);
      await removeFile(entry.id);
      if (entry.kind === "p") seedPhoto(photosOf(findTask(item.id)).find(sent => !known.has(sent.key))?.key, file);
    }
    if (sent < queue.length) {
      state.flash = words().uploadPartial(sent, queue.length) + (uncertain ? words().uploadUncertain : words().failed);
      await syncAttachments(null, true);
    } else {
      if (manifest) await removeFile(manifest.id);
      haptic("success");
      state.flash = entries.length > queue.length ? words().cut(queue.length) : null;
    }
  } catch (error) {
    const text = words();
    const conflict = error?.reason === "uploads_paused" ? text.uploadPaused
      : error?.reason === "attachment_limit" ? text.limit : text.failed;
    fail(error, { conflict });
    if (sent) state.flash = text.uploadPartial(sent, queue.length) + state.flash;
    render(true);
    await syncAttachments(null, true);
  } finally {
    state.upload = null;
    render(true);
    for (const url of previews) if (url) URL.revokeObjectURL(url);
  }
}

// Photo viewer: full screen, swipe sideways, swipe down or ✕ / Back to close.
export function forgetPhotos(item) {
  for (const [key, entry] of photoUrls) if (!item || entry.item === item.id) releasePhoto(key, entry);
}
function openViewer(id, start) {
  const item = findTask(id), files = photosOf(item);
  if (!files.length) return;
  const layer = make("div", null, "viewer"), top = make("div", null, "viewer-top");
  const stage = make("div", null, "image-stage"), image = make("img"), bottom = make("div", null, "viewer-bottom");
  image.alt = words().addPhoto;
  const count = make("span");
  function close() { controls.dispose(); unmount(); overlay(null); }
  const closeButton = button(words().close, "viewer-close", close);
  top.append(count, closeButton);
  layer.setAttribute("aria-label", words().addPhoto);
  stage.append(image);
  let position = start;
  const controls = imageControls(layer, stage, image, close, delta => show(position + delta));
  function show(next) {
    if (next < 0 || next >= files.length) return;
    position = next; controls.reset();
    count.textContent = words().photoOf(next + 1, files.length);
    [...dots.children].forEach((dot, n) => dot.classList.toggle("on", n === next));
    // Hiding the focused arrow would send subsequent keys to the document.
    if (stage.contains(document.activeElement)) stage.focus({ preventScroll: true });
    prevButton.hidden = next === 0; nextButton.hidden = next === files.length - 1;
    image.removeAttribute("src");
    let healing = false;
    image.onerror = () => {
      image.removeAttribute("src");
      if (healing || position !== next) { if (position === next) count.textContent = words().photoFailed; return; }
      healing = true;
      healPhoto(item, files[next].index, true).then(url => url ?? photoUrl(item, files[next].index, true))
        .then(url => { if (position === next && url) image.src = url; else if (position === next) count.textContent = words().photoFailed; })
        .catch(error => { if (position === next) count.textContent = error?.status === 429 ? words().downloadsBusy : words().photoFailed; });
    };
    photoUrl(item, files[next].index, true)
      .then(url => {
        if (position !== next || !url) return;
        image.src = url;
        if (navigator.connection?.saveData || !layer.isConnected) return;
        for (const neighbor of [files[next - 1], files[next + 1]]) {
          if (neighbor?.key) void photoUrl(item, neighbor.index, false, true).catch(() => {});
        }
      })
      .catch(error => { if (position === next) count.textContent = error?.status === 429 ? words().downloadsBusy : words().photoFailed; });
  }
  if (state.upload?.item !== item.id) bottom.append(button(words().remove, "danger", async () => {
    const file = files[position];
    if (await confirmAction(words().sureOne,words().remove) && layer.isConnected) { close(); await dropMedia(item, file); }
  }));
  const dots = make("div", null, "viewer-dots");
  const prevButton = button(null, "viewer-arrow prev", () => show(position - 1)), nextButton = button(null, "viewer-arrow next", () => show(position + 1));
  prevButton.append(icon("back")); nextButton.append(icon("chevron"));
  prevButton.setAttribute("aria-label", words().prev); nextButton.setAttribute("aria-label", words().nextPhoto);
  if (files.length > 1) {
    stage.append(prevButton, nextButton);
    for (let n = 0; n < Math.min(files.length, 15); n++) dots.append(make("i"));
    bottom.prepend(dots);
  }
  layer.append(top, stage, bottom);
  const unmount = modalLayer(layer);
  overlay(close); closeButton.focus({preventScroll:true});
  show(start);
}

// Same fit as .image-stage img, before the CSS transform (including subpixel sizes).
function fittedSize(image, box) {
  const { naturalWidth: w, naturalHeight: h } = image;
  const fit = w && h ? Math.min(1, box.width / w, box.height / h) : 0;
  return { width: w * fit, height: h * fit };
}

function imageControls(layer, stage, image, close, step) {
  let scale = 1, x = 0, y = 0, animation;
  function transform() {
    animation?.cancel();
    const box = stage.getBoundingClientRect(), size = fittedSize(image, box);
    const mx = Math.max(0, (size.width * scale - box.width) / 2);
    const my = Math.max(0, (size.height * scale - box.height) / 2);
    x = Math.max(-mx, Math.min(mx, x)); y = Math.max(-my, Math.min(my, y));
    image.style.transform = "translate(" + x + "px," + y + "px) scale(" + scale + ")";
    stage.classList.toggle("zoomed", scale > 1);
  }
  const resize = new ResizeObserver(transform);
  resize.observe(stage);
  layer.tabIndex = stage.tabIndex = -1;
  const points = new Map();
  let origin, pinch, lastTap = null, lastTouch = -Infinity;
  const center = () => { const r = stage.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  const pair = () => { const [a, b] = [...points.values()]; return { span: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
  const zoomAt = (target, px, py) => {
    target = Math.max(1, Math.min(5, target));
    const c = center(), ratio = target / scale;
    x = px - c.x - (px - c.x - x) * ratio; y = py - c.y - (py - c.y - y) * ratio; scale = target;
    if (scale <= 1) { scale = 1; x = y = 0; }
  };
  const animateTo = () => {
    const from = image.style.transform;
    transform();
    if (!document.body.classList.contains("lite")) animation = image.animate([{ transform: from }, { transform: image.style.transform }], { duration: 200, easing: "cubic-bezier(.2,.8,.25,1)" });
  };
  function toggle(e) {
    zoomAt(scale > 1 ? 1 : 2.5, e.clientX, e.clientY);
    animateTo();
  }
  stage.addEventListener("wheel", e => {
    e.preventDefault();
    if (!image.naturalWidth || !e.deltaY) return;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? stage.clientHeight : 1;
    zoomAt(scale * Math.exp(-e.deltaY * unit * (e.ctrlKey ? .01 : .003)), e.clientX, e.clientY);
    transform();
  }, { passive: false });
  stage.ondblclick = e => {
    // Some WebViews synthesize a mouse double click after a double tap.
    if (!image.naturalWidth || e.target.closest("button") || e.timeStamp - lastTouch < 500) return;
    e.preventDefault();
    toggle(e);
  };
  layer.onkeydown = e => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (step && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      step(e.key === "ArrowLeft" ? -1 : 1);
      return;
    }
    if (!image.naturalWidth || !["+", "=", "-", "0"].includes(e.key)) return;
    e.preventDefault();
    const c = center();
    zoomAt(e.key === "0" ? 1 : scale * (e.key === "-" ? .8 : 1.25), c.x, c.y);
    transform();
  };
  stage.onpointerdown = e => {
    if (e.button !== 0 || e.target.closest("button")) return;
    try { stage.setPointerCapture(e.pointerId); } catch { /* Synthetic or already released pointer. */ }
    points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (points.size === 1) origin = { x: e.clientX, y: e.clientY, t: e.timeStamp };
    if (points.size === 2) {
      lastTap = origin = null;
      const p = pair();
      pinch = { span: Math.max(1, p.span), x: p.x, y: p.y, scale, ox: x, oy: y };
    }
  };
  stage.onpointermove = e => {
    const before = points.get(e.pointerId);
    if (!before) return;
    points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (points.size === 2 && pinch && image.naturalWidth) {
      const p = pair(), c = center(), target = Math.max(1, Math.min(5, pinch.scale * p.span / pinch.span)), ratio = target / pinch.scale;
      scale = target;
      x = p.x - c.x - (pinch.x - c.x - pinch.ox) * ratio; y = p.y - c.y - (pinch.y - c.y - pinch.oy) * ratio;
      if (scale === 1) x = y = 0;
    } else if (scale > 1) { x += e.clientX - before.x; y += e.clientY - before.y; }
    transform();
  };
  stage.onpointercancel = e => { points.delete(e.pointerId); origin = null; if (!points.size) pinch = null; };
  stage.onpointerup = e => {
    if (!points.delete(e.pointerId)) return;
    if (e.pointerType !== "mouse") lastTouch = e.timeStamp;
    if (points.size < 2) pinch = null;
    if (points.size || !origin) return;
    const dx = e.clientX - origin.x, dy = e.clientY - origin.y, still = Math.hypot(dx, dy) < 12;
    if (still && e.pointerType !== "mouse" && image.naturalWidth) {
      // Two quick taps zoom in at the finger, or back out.
      if (lastTap && e.timeStamp - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40) {
        toggle(e); lastTap = null;
      } else lastTap = { t: e.timeStamp, x: e.clientX, y: e.clientY };
    } else if (scale === 1) {
      if (dy > 80 && dy > Math.abs(dx)) close();
      else if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) step?.(dx < 0 ? 1 : -1);
    }
    origin = null;
  };
  return {
    reset() {
      scale = 1; x = y = 0;
      points.clear(); origin = pinch = lastTap = null;
      transform();
    },
    dispose() { resize.disconnect(); animation?.cancel(); },
  };
}
