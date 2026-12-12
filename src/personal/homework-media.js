export const homeworkMediaLimits = { p: 15, d: 5, total: 100 };
export const albumDelay = 1500;

export function homeworkMediaAllowed(mode, id, ownerId) {
  return mode === "all" || (mode === "owner" && ownerId != null && String(id) === String(ownerId));
}

export const mediaKey = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,512}$/u.test(value);
export const mediaGroupKey = value => typeof value === "string" && /^[0-9A-Za-z_-]{1,64}$/u.test(value);
export const attachmentKeyValid = value => typeof value === "string" && /^[a-f0-9]{24}$/u.test(value);

const utf8 = new TextEncoder();
export async function homeworkAttachmentKey(file) {
  const kind = file.t === "p" ? "photo" : "document";
  const unique = mediaKey(file.u);
  // Keep the existing photo cache keys. Older stored files may only have file_id.
  const source = `mgmk-${kind}${unique ? "" : "-legacy"}:${unique ? file.u : file.id}`;
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", utf8.encode(source)));
  return Array.from(hash.subarray(0, 12), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function validHomeworkMedia({ media, mediaGroup, caption }) {
  return media && typeof media === "object" && (media.t === "p" || media.t === "d")
    && mediaKey(media.id) && mediaKey(media.u)
    && (media.n === undefined || (media.t === "d" && typeof media.n === "string" && media.n.length <= 60))
    && (media.s === undefined || (media.t === "p" && mediaKey(media.s) && media.s !== media.id))
    && Object.keys(media).every(key => ["t", "id", "u", "n", "s"].includes(key))
    && (mediaGroup === undefined || mediaGroupKey(mediaGroup))
    && typeof caption === "string" && caption.length <= 1000;
}

export function collectHomeworkMedia(message) {
  if (message.video || message.video_note || message.animation || message.sticker || /^video\//iu.test(message.document?.mime_type ?? "")
    || /\.(?:mp4|mov|webm|mkv|avi|m4v|mpeg|mpg|3gp)$/iu.test(message.document?.file_name ?? "")) return null;
  const photo = Array.isArray(message.photo) ? message.photo.at(-1) : null;
  const document = message.document;
  const file = photo ?? document;
  if (!file) return null;
  const side = size => Math.max(size.width, size.height);
  const small = photo && message.photo.filter(size => mediaKey(size?.file_id) && size.file_id !== photo.file_id
    && Number.isFinite(side(size)) && side(size) >= 200)
    .sort((a,b) => Math.abs(side(a) - 320) - Math.abs(side(b) - 320))[0];
  const name = !photo && typeof document.file_name === "string" ? document.file_name.slice(0, 60) : undefined;
  const result = {
    media: { t: photo ? "p" : "d", id: file.file_id, u: file.file_unique_id,
      ...(small && { s: small.file_id }), ...(name ? { n: name } : {}) },
    ...(message.media_group_id !== undefined ? { mediaGroup: message.media_group_id } : {}),
    caption: typeof message.caption === "string" ? message.caption.trim().slice(0, 1000) : "",
  };
  return validHomeworkMedia(result) && !result.caption.startsWith("/") ? result : null;
}

export function mediaCounts(media = []) {
  return { photos: media.filter(file => file.t === "p").length, files: media.filter(file => file.t === "d").length };
}

export function mediaSummary(media, en, badge = false) {
  const { photos, files } = mediaCounts(media);
  if (!photos && !files) return "";
  if (!badge) return en ? `Photos: ${photos} · Files: ${files}` : `Фото: ${photos} · Файлы: ${files}`;
  return "📎 " + mediaLabel({ photos, files }, en);
}

export function mediaLabel({ photos, files }, en) {
  const plural = files % 100 >= 11 && files % 100 <= 14 ? "файлов"
    : ({ 1: "файл", 2: "файла", 3: "файла", 4: "файла" })[files % 10] ?? "файлов";
  return [photos && (en ? `${photos} photo${photos === 1 ? "" : "s"}` : `${photos} фото`),
    files && (en ? `${files} file${files === 1 ? "" : "s"}` : `${files} ${plural}`)].filter(Boolean).join(", ");
}

export function mediaRequests(media, caption) {
  const photos = media.filter(file => file.t === "p");
  const documents = media.filter(file => file.t === "d");
  return [photos.slice(0, 10), photos.slice(10), documents].filter(group => group.length).map((group, groupIndex) => {
    const type = group[0].t === "p" ? "photo" : "document";
    const firstCaption = groupIndex === 0 ? { caption } : {};
    if (group.length === 1) return [type === "photo" ? "sendPhoto" : "sendDocument", { [type]: group[0].id, ...firstCaption }];
    return ["sendMediaGroup", { media: group.map((file, i) => ({ type, media: file.id, ...(i === 0 ? firstCaption : {}) })) }];
  });
}
