import { state, atLeast, findTask, photosOf, haptic, webApp, words } from "./model.js";
import { make, button } from "./ui.js";
import { overlay } from "./nav.js";
import { accept, act, api, fail, render, requestId, say } from "./app.js";

export function pickFiles(kind, multiple, onPick) {
  const input = make("input");
  input.type = "file";
  input.multiple = multiple;
  input.accept = kind === "p" ? "image/jpeg,image/png,image/webp,image/heic" : ".pdf,.docx,.xlsx,.pptx,.txt";
  input.addEventListener("change", () => onPick([...input.files]));
  input.click();
}
const photoUrls = new Map();
async function photoUrl(item, index) {
  const key = item.id + ":" + index;
  if (!photoUrls.has(key)) photoUrls.set(key, (async () => {
    const response = await api("file", { itemId: String(item.id), index }, { raw: true });
    return URL.createObjectURL(await response.blob());
  })().catch(error => { photoUrls.delete(key); throw error; }));
  return photoUrls.get(key);
}

export function attachments(item, busy) {
  const box = make("section", null, "media");
  box.append(make("h2", words().attachments));
  if (state.pending?.total) box.append(make("p", words().uploading(state.pending.index, state.pending.total)));
  const grid = make("div", null, "thumbs");
  // Every preview is a request against the 20/min Mini App limit: load four,
  // the rest on tap (cached for the session once opened).
  let previews = 0;
  for (const [position, file] of photosOf(item).entries()) {
    const tile = button(null, "thumb", () => openViewer(item.id, position));
    const image = make("img");
    image.alt = "";
    tile.setAttribute("aria-label", words().addPhoto + " " + (position + 1));
    image.decoding = "async";
    tile.append(image);
    if (previews++ < 4 || photoUrls.has(item.id + ":" + file.index))
      photoUrl(item, file.index).then(url => { image.src = url; }).catch(() => tile.classList.add("broken"));
    else tile.append(make("span", String(position + 1), "thumb-number"));
    grid.append(tile);
  }
  for (const file of (item.media ?? []).filter(entry => entry.type !== "photo")) {
    const row = make("div", null, "file");
    const openButton = button(null, "file-open", () => openFile(item, file));
    openButton.append(make("span", null, "file-icon"), make("span", file.name ?? words().files(1), "file-name"));
    const drop = button("✕", "file-x", () => {
      if (!window.confirm(words().sure)) return;
      dropMedia(item, file.index);
    });
    drop.disabled = busy;
    row.append(openButton, drop);
    grid.append(row);
  }
  if (grid.childElementCount) box.append(grid);
  const limits = state.data.mediaLimits ?? { p: 15, d: 5 };
  const photos = photosOf(item).length, files = (item.media ?? []).length - photos;
  const row = make("div", null, "actions");
  const add = (label, kind, room) => {
    const control = button("+ " + label, "secondary", () => pickFiles(kind, true, list => uploadAll(item, list.map(file => ({ file, kind })))));
    control.disabled = busy || room <= 0;
    row.append(control);
  };
  add(words().addPhoto, "p", limits.p - photos);
  add(words().addFile, "d", limits.d - files);
  if ((item.media ?? []).length && item.text) {
    const clear = button(words().clearMedia, "danger", () => {
      if (!window.confirm(words().sureMedia)) return;
      act({ action: "hw:clearmedia:" + item.id }, () => forgetPhotos(item));
    });
    clear.disabled = busy;
    row.append(clear);
  }
  box.append(row);
  return box;
}

function dropMedia(item, index) {
  return act({ action: "hw:dropmedia:" + item.id + ":" + index }, () => {
    forgetPhotos(item);
  }, { badRequest: words().dropSoon });
}

// Documents open through a short-lived link that Telegram downloads itself.
async function openFile(item, file) {
  try {
    const { url } = await api("file-link", { itemId: String(item.id), index: file.index });
    if (atLeast("8.0") && webApp.downloadFile) webApp.downloadFile({ url, file_name: file.name ?? "file" });
    else webApp?.openLink?.(url);
  } catch { say(words().fileInChat); }
}

// Long side ~2000 px, JPEG 0.85: phone photos shrink 5-10x before upload.
async function compress(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    const canvas = make("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob) return file;
    return new File([blob], (file.name.replace(/\.[^.]+$/u, "") || "photo") + ".jpg", { type: "image/jpeg" });
  } catch { return file; }
}

// Files go one by one: the server admits a single upload per user at a time.
export async function uploadAll(item, entries) {
  if (state.pending && !state.pending.chain) return;
  const limits = state.data.mediaLimits ?? { p: 15, d: 5 };
  const used = { p: photosOf(item).length, d: (item.media ?? []).length - photosOf(item).length };
  const room = { p: limits.p - used.p, d: limits.d - used.d };
  const queue = entries.filter(entry => room[entry.kind]-- > 0);
  const skipped = entries.length - queue.length;
  state.flash = null;
  try {
    for (const [index, entry] of queue.entries()) {
      state.pending = { index: index + 1, total: queue.length };
      render();
      const file = entry.kind === "p" ? await compress(entry.file) : entry.file;
      if (file.size > (entry.kind === "p" ? 10 : 20) * 1024 * 1024) throw Object.assign(new Error("size"), { status: 413 });
      const form = new FormData();
      form.set("itemId", String(item.id));
      form.set("requestId", requestId());
      form.set("file", file, file.name);
      accept(await api("media", null, { form }));
    }
    haptic("success");
    if (skipped) state.flash = queue.length ? words().cut(queue.length) : words().limit;
  } catch (error) {
    fail(error, { conflict: words().uploadBusy });
    if (error?.status === 502) state.flash = words().uploadBusy;
  } finally {
    for (const entry of entries) if (entry.url) URL.revokeObjectURL(entry.url);
    state.pending = null;
    render();
  }
}

// Photo viewer: full screen, swipe sideways, swipe down or ✕ / Back to close.
function forgetPhotos(item) {
  for (const [key, url] of photoUrls) if (key.startsWith(item.id + ":")) {
    photoUrls.delete(key);
    url.then(value => URL.revokeObjectURL(value)).catch(() => {});
  }
}
function openViewer(id, start) {
  const item = findTask(id), files = photosOf(item);
  if (!files.length) return;
  const layer = make("dialog", null, "viewer"), top = make("div", null, "viewer-top");
  const stage = make("div", null, "image-stage"), image = make("img"), bottom = make("div", null, "viewer-bottom");
  image.alt = words().addPhoto;
  const count = make("span");
  function close() { layer.close(); layer.remove(); overlay(null); }
  top.append(count, button("×", "viewer-close", close));
  stage.append(image);
  let position = start, scale = 1, x = 0, y = 0;
  function transform() { image.style.transform = "translate(" + x + "px," + y + "px) scale(" + scale + ")"; }
  function show(next) {
    if (next < 0 || next >= files.length) return;
    position = next; scale = 1; x = y = 0; transform();
    count.textContent = (next + 1) + " / " + files.length;
    image.removeAttribute("src");
    photoUrl(item, files[next].index).then(url => { if (position === next) image.src = url; }).catch(() => { count.textContent = words().failed; });
  }
  if (files.length > 1) bottom.append(button("‹", "viewer-step", () => show(position - 1)), button("›", "viewer-step", () => show(position + 1)));
  bottom.append(button(words().removePhoto, "danger", () => {
    if (window.confirm(words().sureOne)) { close(); void dropMedia(item, files[position].index); }
  }));
  layer.append(top, stage, bottom); document.body.append(layer); layer.showModal(); overlay(close);
  layer.oncancel = e => { e.preventDefault(); close(); };
  stage.ondblclick = () => { scale = scale > 1 ? 1 : 2; x = y = 0; transform(); };
  const points = new Map();
  let origin, distance, initialScale;
  const span = () => { const [a,b] = [...points.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  stage.onpointerdown = e => {
    stage.setPointerCapture(e.pointerId);
    points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (points.size === 1) origin = { x: e.clientX, y: e.clientY };
    if (points.size === 2) { distance = span(); initialScale = scale; origin = null; }
  };
  stage.onpointermove = e => {
    const prev = points.get(e.pointerId);
    if (!prev) return;
    points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (points.size === 2 && distance) scale = Math.max(1, Math.min(4, initialScale * span() / distance));
    else if (scale > 1) { x += e.clientX - prev.x; y += e.clientY - prev.y; }
    if (scale === 1) x = y = 0;
    transform();
  };
  stage.onpointercancel = e => { points.delete(e.pointerId); origin = null; };
  stage.onpointerup = e => {
    points.delete(e.pointerId);
    if (points.size || !origin || scale > 1) return;
    const dx = e.clientX - origin.x, dy = e.clientY - origin.y;
    if (dy > 80 && dy > Math.abs(dx)) close();
    else if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) show(position + (dx < 0 ? 1 : -1));
    origin = null;
  };
  show(start);
}
