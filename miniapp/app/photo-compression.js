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

export async function compressPhoto(file, timing) {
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
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", ratio < 1 ? 0.68 : 0.75));
    if (!blob) return file;
    return new File([blob], (file.name.replace(/\.[^.]+$/u, "") || "photo") + ".jpg", { type: "image/jpeg" });
  } catch { return file; }
  finally { timing?.("compress", start); }
}
