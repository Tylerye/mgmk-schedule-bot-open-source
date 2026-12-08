import assert from "node:assert/strict";
import test from "node:test";
import { bearerMatches, sameSecret } from "../src/secret-compare.js";

test("secrets match only exactly, and a missing secret never matches", () => {
  const secret = "s".repeat(40);
  assert.equal(sameSecret(secret, secret), true);
  for (const other of [secret + "x", secret.slice(0, -1), "S" + secret.slice(1), "", null, undefined])
    assert.equal(sameSecret(other, secret), false);
  for (const missing of ["", undefined, null]) assert.equal(sameSecret("", missing), false);
  const request = value => new Request("https://example.test/", { headers: value ? { authorization: value } : {} });
  assert.equal(bearerMatches(request("Bearer " + secret), secret), true);
  assert.equal(bearerMatches(request(secret), secret), false);
  assert.equal(bearerMatches(request("Bearer "), ""), false);
  assert.equal(bearerMatches(request(null), undefined), false);
});
