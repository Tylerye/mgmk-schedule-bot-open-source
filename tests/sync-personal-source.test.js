import test from "node:test";
import assert from "node:assert/strict";
import { syncPersonalSource } from "../scripts/sync-personal-source.js";
import { personalFingerprint } from "../scripts/personal-upload.js";

const now = new Date("2026-08-10T21:00:00Z"); // 11 August in Minsk
const config = { driveFolderId: "fake-drive", httpRetries: 1, httpTimeoutMs: 1000 };
const target = { id: "fake-target-AAAAAAAAAAA", date: "2026-08-11" };
const neighbor = { id: "fake-other-BBBBBBBBBBB", date: "2026-08-12" };

function fixture(t, status) {
  const heads = [];
  const downloads = [];
  const calls = [];
  const listing = [target, neighbor].map(({ id, date }) =>
    `<div data-id="${id}" data-tooltip="${date.slice(8)}.08.26 учащихся.pdf PDF"></div>`).join("");
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    if (url.hostname === "drive.google.com") return new Response(listing);
    assert.equal(url.hostname, "drive.usercontent.google.com");
    const id = url.searchParams.get("id");
    if (options.method === "HEAD") {
      heads.push(id);
      return new Response(null);
    }
    downloads.push(id);
    return new Response("Mock negative download");
  });
  const request = async (path, { body }) => {
    calls.push({ path, body: JSON.parse(body) });
    return path.endsWith("/source-status") ? status(JSON.parse(body)) : { ok: true };
  };
  return { run: forceDate => syncPersonalSource({ config, request, forceDate, now }), heads, downloads, calls };
}

test("invalid, missing and out-of-window forced dates do not contact the Worker", async t => {
  const { run, heads, calls } = fixture(t);
  for (const date of ["bad", "2026-02-30", "2026-08-11\n"]) await assert.rejects(run(date), /valid YYYY-MM-DD/u);
  for (const date of ["2026-08-10", "2026-08-17"]) await assert.rejects(run(date), /today through \+5 days/u);
  await assert.rejects(run("2026-08-13"), /Student PDF.*not found/u);
  assert.deepEqual(heads, []);
  assert.deepEqual(calls, []);
});

test("forced recovery inspects only its date and yields to a parse started after recovery", async t => {
  const { run, heads, downloads, calls } = fixture(t, () => ({ activeGeneration: now.getTime() + 1 }));
  await run(target.date);
  assert.deepEqual(heads, [target.id]);
  assert.deepEqual(downloads, []);
  assert.deepEqual(calls, [{ path: "/internal/personal/source-status", body: { id: target.id, date: target.date } }]);
});

test("empty force date retains ordinary recovery and a forced date ignores an unchanged fingerprint", async t => {
  const { run, heads, downloads, calls } = fixture(t, ({ id }) =>
    ({ activeGeneration: now.getTime() - 1, known: { fingerprint: personalFingerprint({ id }) } }));
  await run("");
  assert.deepEqual(heads, [target.id, neighbor.id]);
  assert.deepEqual(downloads, []);
  await assert.rejects(run(target.date), /recovery incomplete for: 2026-08-11/u);
  assert.deepEqual(downloads, [target.id]);
  assert.deepEqual(calls.at(-1), {
    path: "/internal/personal/source-error", body: { date: target.date, generation: now.getTime() },
  });
});

test("recovery notices an old parser revision once within the existing window", async t => {
  const { run, downloads } = fixture(t, ({ id }) => {
    const current = JSON.parse(personalFingerprint({ id }));
    assert.match(current[0], /^[a-f0-9]{64}$/);
    if (id === target.id) current[0] = "old";
    return { known: { fingerprint: JSON.stringify(current) } };
  });
  await assert.rejects(run(""), /recovery incomplete/);
  assert.deepEqual(downloads, [target.id]);
});
