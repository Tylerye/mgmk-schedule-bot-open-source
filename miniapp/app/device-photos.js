// Cache only photos from the latest accepted homework list. Serialize writes,
// pruning and clearing so a late download cannot restore a removed photo.
const photoStore = "mgmk-photos";
const deviceUrl = key => new Request(new URL("./device/photo/" + encodeURIComponent(key), location.href));
let writes = Promise.resolve();
let activeUrls = null;

function updateCache(run) {
  writes = writes.then(run).catch(() => { /* Cache Storage is optional. */ });
  return writes;
}

export async function devicePhoto(key) {
  try { return await (await (await caches.open(photoStore)).match(deviceUrl(key)))?.blob() ?? null; }
  catch { return null; }
}

export function keepPhoto(key, blob) {
  return updateCache(async () => {
    const request = deviceUrl(key);
    if (activeUrls && !activeUrls.has(request.url)) return;
    const cache = await caches.open(photoStore);
    await cache.put(request, new Response(blob, { headers: { "content-type": blob.type || "image/jpeg" } }));
  });
}

// A copy that cannot be shown is removed before the photo is asked for again.
export function dropDevicePhoto(key) {
  return updateCache(async () => { await (await caches.open(photoStore)).delete(deviceUrl(key)); });
}

export function forgetDevicePhotos() {
  activeUrls = new Set();
  return updateCache(() => caches.delete(photoStore));
}

export function pruneDevicePhotos(homework) {
  activeUrls = new Set(homework.flatMap(item => (item.media ?? [])
    .filter(file => file.type === "photo" && file.key)
    .flatMap(file => [deviceUrl(file.key).url, deviceUrl("thumb:" + file.key).url])));
  return updateCache(async () => {
    const cache = await caches.open(photoStore);
    for (const request of await cache.keys()) {
      if (!activeUrls.has(request.url)) await cache.delete(request);
    }
  });
}
