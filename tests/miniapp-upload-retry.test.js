import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = await readFile(new URL("../miniapp/app/media.js", import.meta.url), "utf8");
const part = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));

const start = await readFile(new URL("../miniapp/app/start.js", import.meta.url), "utf8");
const app = await readFile(new URL("../miniapp/app/app.js", import.meta.url), "utf8");
const model = await readFile(new URL("../miniapp/app/model.js", import.meta.url), "utf8");
const busy = { reason: "upload_busy" };
// Exercise the real api and queue with a fake clock and fetch.
function harness(replies) {
  let clock = 0, ids = 0;
  const calls = [], waits = [], timeouts = [], urls = [], accepted = [];
  const context = {
    FormData, File, Response, AbortSignal: { timeout: ms => ms }, authorization: () => "test",
    state: { data: { homework: [{ id: 7, text: "keep" }, { id: 8 }] }, lang: "ru" }, photosOf: () => [], findTask: () => null,
    saveFiles: () => true, removeFile() {}, render() {}, settled() {}, accept(data) { accepted.push(data); }, haptic() {}, performance, timing() {},
    syncAttachments() { urls.push("sync"); },
    Date: { now: () => clock },
    setTimeout: (callback, ms) => { waits.push(ms); clock += ms; callback(); },
    requestId: () => "id-" + ++ids,
    fetch: async (url, { body: form, signal: timeout }) => {
      if (typeof form === "string") return Response.json({ missing: true });
      calls.push(form.get("requestId"));
      urls.push(url);
      timeouts.push(timeout);
      const reply = replies.shift();
      if (typeof reply === "number") { clock += 1000; return new Response(null, { status: reply }); }
      if (reply === "network") { clock += timeout; throw new TypeError("Failed to fetch"); }
      if (reply === "invalid") return new Response("{", { status: 409 });
      if (reply?.status === "ready" || reply?.status === "media") return Response.json(reply);
      clock += 1000;
      return Response.json(reply ?? {}, { status: 409 });
    },
  };
  const code = [
    model.slice(model.indexOf("const languages ="), model.indexOf("export const state =")),
    "const words = () => languages[state.lang];",
    start.slice(start.indexOf("export async function api("), start.indexOf("// Executed after")),
    app.slice(app.indexOf("export function fail("), app.indexOf("// One request at a time")),
    part("const pause =", "// Photo viewer:"),
    "({ sendFile, uploadAll })",
  ].join("\n").replaceAll("export ", "");
  const { sendFile, uploadAll } = runInNewContext(code, context);
  const file = new File(["x"], "photo.jpg", { type: "image/jpeg" });
  let waiting = 0;
  const album = async () => {
    await uploadAll({ id: 7 }, Array(3).fill({ file, kind: "d" }));
    return context.state.flash;
  };
  return { context, album, urls, accepted, run: () => sendFile({ id: 7 }, file, () => { waiting++; }), calls, waits, timeouts, waiting: () => waiting };
}

test("album requests keep navigation unlocked and follow durable preparation", async () => {
  const run = harness(Array(3).fill({ status: "ready" }));
  const saved = new Set(), observed = [];
  run.context.saveFiles = entries => {
    for (const entry of entries) if (!entry.raw) saved.add(entry.id);
    return true;
  };
  const fetch = run.context.fetch;
  run.context.fetch = (url, opts) => {
    const { pending, upload } = run.context.state;
    observed.push([!!pending, upload.item, upload.index, saved.has(opts.body.get("requestId"))]);
    return fetch(url, opts);
  };
  await run.album();
  assert.deepEqual(observed, [1, 2, 3].map(i => [false, 7, i, true]));
  assert.equal(run.context.state.upload, null);
});

test("an album merges only media until the last reply or a single error sync", async () => {
  const patch = { status: "media", item: { id: 7, media: [{ type: "file", index: 0 }] } };
  const done = { status: "ready" };
  const run = harness([patch, patch, done]);
  await run.album();
  assert.deepEqual(run.urls, ["./api/media?reply=media", "./api/media?reply=media", "./api/media"]);
  assert.deepEqual(JSON.parse(JSON.stringify(run.accepted[0].homework)), [{ ...patch.item, text: "keep" }, { id: 8 }]);
  assert.deepEqual(run.accepted.at(-1), done);
  const broken = harness([patch, { reason: "attachment_limit" }]);
  await broken.album();
  assert.deepEqual(broken.urls, ["./api/media?reply=media", "./api/media?reply=media", "sync"]);
});

for (const [reason, message] of [
  ["uploads_paused", /Загрузка вложений сейчас на паузе/u],
  ["attachment_limit", /Больше вложений добавить нельзя/u],

]) {
  test(reason + " stops immediately and explains a partial upload", async () => {
    const single = harness([{ reason }]);
    await assert.rejects(single.run(), error => error.status === 409 && error.reason === reason);
    assert.deepEqual(single.waits, []);
    const partial = harness([{ status: "ready" }, { reason }]);
    const flash = await partial.album();
    assert.deepEqual(partial.calls, ["id-1", "id-2"]);
    assert.match(flash, /Подтверждено 1 из 3/u);
    assert.match(flash, message);
  });
}

test("an uncertain upload keeps its id and does not stop the next file", async () => {
  const run = harness([{ status: "ready" }, { reason: "upload_uncertain" }, { status: "ready" }]);
  assert.match(await run.album(), /Обнови ДЗ/u);
  assert.deepEqual(run.calls, ["id-1", "id-2", "id-3"]);
});

test("old, malformed or unknown 409 responses never retry", async () => {
  for (const reply of [409, "invalid", { reason: "other" }, { reason: ["upload_busy"] }]) {
    const attempt = harness([reply]);
    await assert.rejects(attempt.run(), error => error.status === 409);
    assert.deepEqual(attempt.calls, ["id-1"]);
  }
});

test("only upload_busy retries a 409 and 503 still retries independently", async () => {
  for (const reply of [busy, 503]) {
    const attempt = harness([reply, { status: "ready" }]);
    assert.equal((await attempt.run()).status, "ready");
    assert.deepEqual(attempt.calls, ["id-1", "id-1"]);
    assert.deepEqual(attempt.waits, [3000]);
  }
  const attempt = harness([busy, 409]);
  await assert.rejects(attempt.run(), error => error.status === 409);
  assert.deepEqual(attempt.calls, ["id-1", "id-1"]);
});

test("a lost upload reply is retried with the same requestId, so the server does not add the photo twice", async () => {
  const done = { status: "ready" };
  const lost = harness(["network", busy, done]);
  assert.deepEqual(await lost.run(), done);
  assert.deepEqual(lost.calls, ["id-1", "id-1", "id-1"]);
  assert.equal(lost.waiting(), 2);

  const limited = harness([429, done]);
  await limited.run();
  assert.deepEqual(limited.waits, [60000]);
});

test("a slot held past two minutes keeps the same requestId; permanent errors stop at once", async () => {
  const done = { status: "ready" };
  const stuck = harness(["network", busy, busy, busy, busy, done]);
  assert.deepEqual(await stuck.run(), done);
  assert.deepEqual(stuck.calls, Array(6).fill("id-1"));

  const slow = harness(["network", "network", "network"]);
  await assert.rejects(slow.run(), /Failed to fetch/u);
  assert.deepEqual(slow.calls, ["id-1", "id-1", "id-1"]);
  assert.deepEqual(slow.timeouts, [90000, 90000, 9000]);

  for (const status of [400, 413, 502]) {
    const final = harness([status]);
    await assert.rejects(final.run(), error => error.status === status);
    assert.equal(final.calls.length, 1);
  }
  const endless = harness(Array(40).fill(503));
  await assert.rejects(endless.run(), error => error.status === 503);
  assert.ok(endless.calls.length < 12);
});

test("the task screen shows attachments without add buttons: adding is done in Edit", () => {
  const view = part("export function attachments(", "function dropMedia(");
  assert.doesNotMatch(view, /pickFiles|uploadAll|addFile/u);
});

// download/photoUrl from the Mini App with a fake clock and fake network.
function photos(load = async body => "photo-" + body.index) {
  let clock = 0;
  const timers = [], requests = [], kept = new Map(), created = [], revoked = [];
  const context = {
    Blob,
    Date: { now: () => clock },
    setTimeout: (callback, ms) => { timers.push({ at: clock + ms, callback }); },
    URL: {
      createObjectURL: blob => { const url = "blob:" + blob; created.push(url); return url; },
      revokeObjectURL: url => revoked.push(url),
    },
    photosOf: item => item.media.filter(file => file.type === "photo"),
    devicePhoto: async key => kept.get(key) ?? null,
    keepPhoto: async (key, blob) => { kept.set(key, blob); },
    api: async (route, body) => { requests.push([clock, route === "thumbs" ? "thumbs" : body.index]); return load(body, route); },
  };
  const code = part("const photoUrls = new Map();", "export const storedPhoto").replace("export function", "function");
  const { photoUrl, prunePhotos } = runInNewContext(code + "\n({ photoUrl, prunePhotos })", context);
  const flush = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };
  const advance = async ms => {
    const until = clock + ms;
    for (;;) {
      await flush();
      timers.sort((a, b) => a.at - b.at);
      if (!timers.length || timers[0].at > until) break;
      const next = timers.shift();
      clock = next.at;
      next.callback();
    }
    clock = until;
    await flush();
  };
  return { photoUrl, prunePhotos, requests, advance, created, revoked, kept };
}

test("ten tile previews share one request, never used for the full viewer", async () => {
  const item = { id: 11, media: Array.from({ length: 10 }, (_, index) => ({ index, type: "photo", key: "k" + index, thumb: true })) };
  const { photoUrl, requests, kept, prunePhotos, revoked, advance } = photos(async (body, route) => {
    if (route === "file") return "full";
    assert.equal(body.files.length, 10);
    const data = new Uint8Array(80);
    for (let i = 0; i < 10; i++) {
      data[4*i+3] = 4;
      data.set([255,216,255,217], 40+4*i);
    }
    return new Blob([data]);
  });
  const loaded = Promise.all(item.media.map(file => photoUrl(item, file.index)));
  await advance(61000);
  await loaded;
  assert.deepEqual(requests, [[0, "thumbs"]]);
  assert.equal(kept.get("thumb:k0").size, 4);
  assert.equal(await photoUrl(item, 0, true), "blob:full");
  assert.equal(kept.get("k0"), "full");
  assert.equal(kept.get("thumb:k0").size, 4);
  prunePhotos([]);
  await Promise.resolve();
  assert.equal(revoked.length, 11);
});

test("mixed legacy album shows ten slots immediately and reuses bounded originals on the next entry", async () => {
  const item = { id: 11, media: Array.from({ length: 10 }, (_, index) =>
    ({ index, type: "photo", key: "key" + index, thumb: index < 4 })) };
  const { photoUrl, requests, kept, prunePhotos } = photos(async (body, route) => {
    assert.equal(route, "thumbs");
    assert.equal(body.album, true);
    assert.equal(body.files.length, 10);
    const data = new Uint8Array(80);
    for (let i = 0; i < 10; i++) {
      if (i >= 4) data[4*i] = 128;
      data[4*i+3] = 4;
      data.set([255,216,255,217], 40+4*i);
    }
    return new Blob([data]);
  });
  const open = () => Promise.all(item.media.map(file => photoUrl(item, file.index)));
  assert.ok((await open()).every(Boolean));
  assert.equal(kept.get("key9").size, 4);
  prunePhotos([]);
  assert.ok((await open()).every(Boolean));
  assert.deepEqual(requests, [[0, "thumbs"]]);
});

test("photos 8 and 10 over 1 MiB stay in one batch without requesting files again", async () => {
  const item = { id: 11, media: Array.from({ length: 10 }, (_, index) =>
    ({ index, type: "photo", key: "key" + index })) };
  const { photoUrl, requests, kept } = photos(async (body, route) => {
    assert.equal(route, "thumbs");
    assert.equal(body.large, true);
    const parts = item.media.map(({ index }) => new Uint8Array(index === 7 || index === 9 ? 1048577 : 4));
    const sizes = new DataView(new ArrayBuffer(40));
    parts.forEach((part, i) => sizes.setUint32(i * 4, 0x80000000 + part.length));
    return new Blob([sizes.buffer, ...parts]);
  });
  assert.ok((await Promise.all(item.media.map(file => photoUrl(item, file.index)))).every(Boolean));
  assert.equal(kept.get("key7").size, 1048577);
  assert.equal(kept.get("key9").size, 1048577);
  assert.deepEqual(requests, [[0, "thumbs"]]);
});

test("a rate limited album retries as one batch when reopened after cooldown", async () => {
  const item = { id: 11, media: Array.from({ length: 10 }, (_, index) => ({ index, type: "photo", key: "key" + index })) };
  let first = true;
  const { photoUrl, requests, advance } = photos(async () => {
    if (first) { first = false; throw Object.assign(new Error("limited"), { status: 429 }); }
    const data = new Uint8Array(80);
    for (let i = 0; i < 10; i++) data[i*4+3] = 4;
    return new Blob([data]);
  });
  const open = () => Promise.all(item.media.map(file => photoUrl(item, file.index)));
  await assert.rejects(open(), { status: 429 });
  await assert.rejects(open(), { status: 429 });
  assert.deepEqual(requests, [[0, "thumbs"]]);
  await advance(60000);
  assert.ok((await open()).every(Boolean));
  assert.deepEqual(requests, [[0, "thumbs"], [60000, "thumbs"]]);
});

test("failed, empty and truncated preview batches fall back to the full queue", async () => {
  const item = { id: 11, media: [{ index: 0, type: "photo", key: "k", thumb: true }] };
  for (const result of [null, new Uint8Array(4), new Uint8Array([0,0,0,20])]) {
    const { photoUrl, requests } = photos(async (body, route) => {
      if (route === "file") return "full";
      if (!result) throw new Error("offline");
      return new Blob([result]);
    });
    assert.equal(await photoUrl(item, 0), "blob:full");
    assert.deepEqual(requests, [[0,"thumbs"], [0,0]]);
  }
});

test("keyless files use the legacy queue with viewer priority", async () => {
  const { photoUrl, requests, advance } = photos();
  const item = { id: 1, media: Array.from({ length: 10 }, (_, index) => ({ index, type: "photo" })) };
  const shown = [];
  for (const file of item.media) photoUrl(item, file.index).then(url => shown.push(url));
  await advance(1000);
  assert.equal(requests.length, 8);
  // Opening photo 10 does not wait for the minute: it is asked for at once.
  assert.equal(await photoUrl(item, 9, true), "blob:photo-9");
  assert.equal(requests.length, 9);
  await advance(61000);
  assert.equal(shown.length, 10);
  assert.equal(requests.filter(([, index]) => index === 9).length, 1);
  assert.ok(requests.filter(([at]) => at < 60000).length <= 9);
});

test("a limited preview holds the remaining queue until the next open", async () => {
  let first = true;
  const { photoUrl, requests, advance } = photos(async body => {
    if (first) { first = false; throw Object.assign(new Error("rate limit"), { status: 429 }); }
    return "photo-" + body.index;
  });
  const item = { id: 1, media: [{ index: 0, key: "a" }, { index: 1, key: "b" }] };
  const open = () => Promise.all([photoUrl(item, 0), photoUrl(item, 1)]);
  await assert.rejects(open(), { status: 429 });
  await advance(59999);
  await assert.rejects(open(), { status: 429 });
  assert.deepEqual(requests, [[0, 0]]);
  await advance(1);
  assert.deepEqual(await open(), ["blob:photo-0", "blob:photo-1"]);
  assert.deepEqual(requests, [[0, 0], [60000, 0], [60000, 1]]);
});

test("the viewer shares an in-flight photo and pruning releases only live URLs", async () => {
  let complete;
  const response = new Promise(resolve => { complete = resolve; });
  const { photoUrl, prunePhotos, requests, advance, created, revoked } = photos(() => response);
  const item = { id: 1, media: [{ index: 0, type: "photo" }, { index: 1, type: "photo", key: "b" }] };
  const preview = photoUrl(item, 0);
  const removed = photoUrl(item, 1);
  await advance(0);
  assert.equal(photoUrl(item, 0, true), preview);
  prunePhotos([{ ...item, media: [item.media[0]] }]);
  assert.equal(await removed, null);
  complete("shared");
  assert.equal(await preview, "blob:shared");
  await advance(0);
  assert.deepEqual(requests, [[0, 0]]);
  assert.deepEqual(created, ["blob:shared"]);
  prunePhotos([]);
  await advance(0);
  assert.deepEqual(revoked, created);
});
