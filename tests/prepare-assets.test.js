import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const script = fileURLToPath(new URL("../scripts/prepare-assets.js", import.meta.url));

test("asset rotation keeps only the last successful build and leaves unrelated entries alone", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "asset-rotation-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const root = join(cwd, ".wrangler");
  const build = () => promisify(execFile)(process.execPath, [script], { cwd });
  const backups = async () => (await readdir(root)).filter(name => /^miniapp-\w{6}-previous$/.test(name));
  await build();
  assert.deepEqual(await backups(), []);
  await mkdir(join(root, "miniapp-abc123-previous"));
  await mkdir(join(root, "miniapp-manual-copy-previous"));
  await mkdir(join(root, "tmp"));
  for (const marker of ["first", "second"]) {
    await writeFile(join(root, "miniapp", "marker"), marker);
    await build();
    const saved = await backups();
    assert.equal(saved.length, 1);
    assert.equal(await readFile(join(root, saved[0], "marker"), "utf8"), marker);
    assert.match(await readFile(join(root, "miniapp", "app", "index.html"), "utf8"), /static\//);
  }
  assert((await readdir(root)).includes("miniapp-manual-copy-previous"));
  assert((await readdir(root)).includes("tmp"));
});

test("failed promotion restores the current assets and preserves older backups", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "asset-failure-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const root = join(cwd, ".wrangler");
  await mkdir(join(root, "miniapp"), { recursive: true });
  await writeFile(join(root, "miniapp", "marker"), "current");
  await mkdir(join(root, "miniapp-abc123-previous"));
  await copyFile(script, join(cwd, "prepare-assets.mjs"));
  await writeFile(join(cwd, "package.json"), '{"type":"module"}');
  // Simulate the staging directory disappearing before the final rename.
  await writeFile(join(cwd, "build-miniapp.js"),
    'import { rmdir } from "node:fs/promises"; export const buildMiniApp = rmdir;');
  await assert.rejects(promisify(execFile)(process.execPath, ["prepare-assets.mjs"], { cwd }), /ENOENT/);
  assert.equal(await readFile(join(root, "miniapp", "marker"), "utf8"), "current");
  assert.deepEqual((await readdir(root)).sort(), ["miniapp", "miniapp-abc123-previous"]);
});
