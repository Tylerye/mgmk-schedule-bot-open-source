import { buildMiniApp } from "./build-miniapp.js";
import { mkdtemp, mkdir, readdir, rename, rm } from "node:fs/promises";

await mkdir(".wrangler", { recursive: true });
const staging = await mkdtemp(".wrangler/miniapp-");
await buildMiniApp(staging);
// Snapshot only backups created by earlier builds, before rotating this one.
const backups = (await readdir(".wrangler", { withFileTypes: true }))
  .filter(entry => entry.isDirectory() && /^miniapp-[a-zA-Z0-9]{6}-previous$/u.test(entry.name));
const previous = staging + "-previous";
let rotated = false;
try {
  await rename(".wrangler/miniapp", previous);
  rotated = true;
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
try {
  await rename(staging, ".wrangler/miniapp");
} catch (error) {
  if (rotated) await rename(previous, ".wrangler/miniapp");
  throw error;
}
for (const backup of backups) {
  await rm(`.wrangler/${backup.name}`, { recursive: true, force: true, maxRetries: 3 });
}
