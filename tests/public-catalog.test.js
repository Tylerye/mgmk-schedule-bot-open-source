import test from "node:test";
import assert from "node:assert/strict";
import catalog from "../config/personal-catalog.json" with { type: "json" };

test("the public release ships an empty catalog", () => {
  assert.deepEqual(catalog, []);
});
