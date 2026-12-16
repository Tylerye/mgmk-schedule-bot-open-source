import { releases } from "../src/personal/releases.js";
import { build, transform } from "esbuild";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";

// A single versioned directory keeps relative imports, CSS URLs, lazy
// modules and the PDF worker on the same release, including circular imports.
export async function buildMiniApp(out) {
  const root = new URL("../miniapp/", import.meta.url);
  const files = await readdir(new URL("app/", root), { recursive: true, withFileTypes: true });
  const assets = new Map(), hash = createHash("sha256");
  const app = fileURLToPath(new URL("app/", root));
  const outdir = join(app, "bundle");
  const bundle = await build({
    absWorkingDir: app, entryPoints: ["start.js", "app.js", "pdf-preview.js"],
    format: "esm", splitting: true, bundle: true, minify: true, charset: "utf8", target: "es2022",
    external: ["./vendor/*"], write: false, outdir,
  });
  const preload = [];
  for (const file of bundle.outputFiles) {
    const key = relative(outdir, file.path).replaceAll("\\", "/");
    assets.set(key, file.contents);
    hash.update(JSON.stringify([key, file.contents.length])).update(file.contents);
    if (!["app.js", "start.js", "pdf-preview.js"].includes(key))
      preload.push(`  <link rel="modulepreload" href="./${key}">`);
  }
  for (const file of files.filter(f => f.isFile()).sort((a,b) => a.name.localeCompare(b.name))) {
    const path = join(file.parentPath, file.name);
    const key = relative(app, path).replaceAll("\\", "/");
    if (key === "index.html" || (key.endsWith(".js") && key !== "boot-guard.js" && !key.startsWith("vendor/"))) continue;
    let bytes = await readFile(path);
    if (!key.startsWith("vendor/") && /\.(?:js|css)$/u.test(key)) {
      const loader = key.endsWith(".css") ? "css" : "js";
      const result = await transform(bytes, { loader, minify: true, charset: "utf8", target: "es2022" });
      bytes = Buffer.from(result.code);
    }
    hash.update(JSON.stringify([key, bytes.length])).update(bytes);
    assets.set(key, bytes);
  }
  const history = Buffer.from("export default " + JSON.stringify(releases));
  hash.update("release-data.js").update(history);
  assets.set("release-data.js", history);
  const prefix = "static/" + hash.digest("hex").slice(0, 20);
  const html = (await readFile(new URL("app/index.html", root), "utf8"))
    .replace(/(?:  <link rel="modulepreload" [^>]+>\r?\n)+/u, preload.join("\n") + "\n")
    .replace(/(src|href)="\.\//gu, '$1="./' + prefix + '/');
  for (const [file, bytes] of assets) {
    const path = join(out, "app", prefix, file);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, bytes);
  }
  await writeFile(join(out, "app/index.html"), html);
  // A stable address for the inline result thumbnail. The public distribution
  // ships without the brand image, so the file is optional.
  try { await writeFile(join(out, "app/inline-thumb.jpg"), await readFile(new URL("inline-thumb.jpg", root))); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  await writeFile(join(out, "_headers"), await readFile(new URL("_headers", root)));
}
