import assert from "node:assert/strict";
import test from "node:test";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { legal } from "../miniapp/app/legal.js";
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
  assert.deepEqual([...preloaded].sort(), [...modules].sort());
});

test("the start cache no longer depends on the launch signature", async () => {
  const source = await readFile(join(app, "app.js"), "utf8");
  assert.doesNotMatch(source, /digest\([^)]*initData/u);
  assert.match(source, /additionalData: bytes\.encode\("mgmk-v2:" \+ viewer\)/u);
  assert.match(source, /generateKey\(\{ name: "AES-GCM", length: 256 \}, false/u);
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

test("privacy policy and terms exist in both languages with the bot's contact", () => {
  for (const kind of ["privacy", "terms"]) {
    const ru = legal("ru", kind), en = legal("en", kind);
    assert.ok(ru.title && en.title && ru.updated && en.updated);
    assert.equal(ru.sections.length, en.sections.length);
    for (const [index, [, lines]] of ru.sections.entries()) assert.equal(lines.length, en.sections[index][1].length);
    assert.ok(JSON.stringify(ru).includes("@" + AUTHOR_USERNAME));
    assert.ok(JSON.stringify(en).includes("@" + AUTHOR_USERNAME));
  }
});
