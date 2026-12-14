import assert from "node:assert/strict";
import test from "node:test";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { legal } from "../miniapp/app/legal.js";
import { devicePhoto, keepPhoto, pruneDevicePhotos } from "../miniapp/app/device-photos.js";
import { AUTHOR_USERNAME } from "../src/personal/view.js";

const app = join(dirname(fileURLToPath(import.meta.url)), "..", "miniapp", "app");

async function staticImports(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  const source = await readFile(join(app, file), "utf8");
  for (const [, path] of source.matchAll(/^import[^;]*?from\s+"(\.[^"]+)"/gmu))
    await staticImports(relative(app, normalize(join(app, dirname(file), path))).replaceAll("\\", "/"), seen);
  return seen;
}

test("index.html preloads every static module of the app", async () => {
  const html = await readFile(join(app, "index.html"), "utf8");
  const preloaded = new Set([...html.matchAll(/<link rel="modulepreload" href="\.\/([^"]+)">/gu)].map(match => match[1]));
  const modules = await staticImports("app.js");
  modules.delete("app.js");
  modules.add("winter.js");
  modules.add("screens/teacher.js");
  // The launch module is loaded directly by a script tag before app.js.
  assert.ok(html.includes('type="module" src="./start.js"'));
  modules.delete("start.js");
  assert.deepEqual([...preloaded].sort(), [...modules].sort());
});

test("the start cache no longer depends on the launch signature", async () => {
  const source = await readFile(join(app, "app.js"), "utf8");
  assert.doesNotMatch(source, /digest\([^)]*initData/u);
  assert.match(source, /additionalData: bytes\.encode\("mgmk-v2:" \+ viewer\)/u);
  assert.match(source, /generateKey\(\{ name: "AES-GCM", length: 256 \}, false/u);
});

test("each fresh homework list removes deleted photos without overlapping cache writes", async t => {
  const entries = new Map();
  let readingKeys = false, overlapping = false, enumerations = 0;
  const listingStarted = Promise.withResolvers(), resumeListing = Promise.withResolvers();
  const cache = {
    async keys() {
      overlapping ||= readingKeys;
      readingKeys = true;
      if (++enumerations === 2) {
        listingStarted.resolve();
        await resumeListing.promise;
      }
      readingKeys = false;
      return [...entries.keys()].map(url => new Request(url));
    },
    async match(request) { return entries.get(request.url)?.clone(); },
    async put(request, response) { overlapping ||= readingKeys; entries.set(request.url, response); },
    async delete(request) { overlapping ||= readingKeys; return entries.delete(request.url); },
  };
  const globals = { location: { href: "https://example.invalid/app/" }, caches: { open: async () => cache } };
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
  }
  const photo = key => ({ type: "photo", key });
  const snapshot = (...media) => [{ media }];
  const blob = new Blob(["photo"], { type: "image/jpeg" });
  await pruneDevicePhotos(snapshot(photo("first"), photo("second")));
  await keepPhoto("first", blob);
  await keepPhoto("thumb:first", blob);
  assert.ok(await devicePhoto("thumb:first"));
  await keepPhoto("second", blob);
  assert.ok(await devicePhoto("first"));

  const afterDelete = pruneDevicePhotos(snapshot(photo("second")));
  await listingStarted.promise;
  const nextSnapshot = pruneDevicePhotos(snapshot(photo("second"), { type: "file", key: "first" }));
  const lateDownload = keepPhoto("first", blob);
  resumeListing.resolve();
  await Promise.all([afterDelete, nextSnapshot, lateDownload]);
  assert.equal(await devicePhoto("first"), null);
  assert.equal(await devicePhoto("thumb:first"), null);
  assert.ok(await devicePhoto("second"));
  assert.equal(entries.size, 1);
  assert.equal(enumerations, 3);
  assert.equal(overlapping, false);
});

test("the upload reservation finds an active upload by index, not by scanning inbox", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const migrations = join(app, "..", "..", "personal", "migrations");
  const db = new DatabaseSync(":memory:");
  for (const file of (await readdir(migrations)).filter(name => name.endsWith(".sql")).sort()) db.exec(await readFile(join(migrations, file), "utf8"));
  const worker = await readFile(join(app, "..", "..", "personal", "worker.js"), "utf8");
  const guard = /NOT EXISTS\((SELECT 1 FROM inbox WHERE user_id=\? AND status='uploading' AND received_at>\?)\)/u.exec(worker)?.[1];
  assert.ok(guard, "reservation guard not found");
  const plan = db.prepare("EXPLAIN QUERY PLAN " + guard).all(1, 0).map(row => row.detail).join(" | ");
  assert.match(plan, /USING (?:COVERING )?INDEX inbox_uploading/u);
  assert.doesNotMatch(plan, /SCAN inbox/u);
});

test("privacy policy and terms exist in both languages and the policy links to the author", () => {
  for (const kind of ["privacy", "terms"]) {
    const ru = legal("ru", kind), en = legal("en", kind);
    assert.ok(ru.title && en.title && ru.updated && en.updated);
    assert.equal(ru.sections.length, en.sections.length);
    for (const [index, [, lines]] of ru.sections.entries()) assert.equal(lines.length, en.sections[index][1].length);
    if (kind === "privacy") {
      assert.ok(JSON.stringify(ru).includes("@" + AUTHOR_USERNAME));
      assert.ok(JSON.stringify(en).includes("@" + AUTHOR_USERNAME));
    }
  }
});
