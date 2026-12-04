import test from "node:test";
import assert from "node:assert/strict";
import config from "../config/subject-aliases.json" with { type: "json" };
import { entries, subjectId } from "../miniapp/app/subjects.js";

test("Mini App subject lookup matches every catalog label, short label and variant", () => {
  const token = name => name.normalize("NFKC").toLowerCase().replaceAll("ё","е").replaceAll("і","и").replace(/[^\p{L}\p{N}]/gu,"");
  const expected = config.map(({ label, short, variants }) => {
    const key = token(label);
    for (const name of [label, short, ...variants]) assert.equal(subjectId(name), key, name);
    return [label, ...new Set([...variants, short].map(token).filter(value => value !== key))];
  });
  assert.deepEqual(entries, expected);
});
