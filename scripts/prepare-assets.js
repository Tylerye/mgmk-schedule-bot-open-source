import { buildMiniApp } from "./build-miniapp.js";
import { mkdtemp, mkdir, rename } from "node:fs/promises";

await mkdir(".wrangler", { recursive: true });
const staging = await mkdtemp(".wrangler/miniapp-");
await buildMiniApp(staging);
try {
  await rename(".wrangler/miniapp", staging + "-previous");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
await rename(staging, ".wrangler/miniapp");
