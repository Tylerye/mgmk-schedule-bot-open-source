import { initData } from "./model.js";

function account() {
  try { return JSON.parse(new URLSearchParams(initData).get("user")).id; }
  catch { return null; }
}
const owner = account();
let opened;
async function transaction(action) {
  if (!owner || !globalThis.indexedDB) return null;
  try {
    const db = await (opened ??= new Promise((resolve, reject) => {
      const request = indexedDB.open("mgmk.albums", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("files", { keyPath: "id" });
      request.onerror = request.onblocked = () => reject();
      request.onsuccess = () => resolve(request.result);
    }));
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("files", "readwrite");
      const result = action(tx.objectStore("files"));
      tx.oncomplete = () => resolve(result?.result ?? true);
      tx.onerror = tx.onabort = () => reject();
    });
  } catch { return null; }
}
export const saveFiles = entries => transaction(store => {
  for (const entry of entries) store.put({ ...entry, owner });
});
export const removeFile = id => transaction(store => store.delete(id));
export async function drafts(clear = false) {
  const files = await transaction(store => store.getAll()) ?? [];
  const keep = [];
  for (const file of files) {
    if (Date.now() - file.created > 24 * 3600000 || (clear && file.owner === owner)) await removeFile(file.id);
    else if (file.owner === owner) keep.push(file);
  }
  return keep.sort((a, b) => a.created - b.created || a.position - b.position);
}
