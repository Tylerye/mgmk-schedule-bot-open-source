import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

test("public scan checks PDF files and account fields without printing identifiers", () => {
  const cwd = mkdtempSync(join(tmpdir(),"scan-example-"));
  const script = fileURLToPath(new URL("../scripts/check-repository-privacy.js",import.meta.url));
  const check = (file,content,expected) => {
    const path = join(cwd,file);
    writeFileSync(path,content);
    try {
      const result = spawnSync(process.execPath,[script,"--public","--directory"],{cwd,encoding:"utf8"});
      assert.equal(result.status,expected);
      assert.ok(!result.stderr.includes("76543210"));
    } finally { unlinkSync(path); }
  };
  try {
    check("example.PDF","fake",1);
    check("fixture","%PDF-1.4",1);
    for(const field of ["enrollmentUserId","userId","CURATOR_USER_ID","adminUserId","chat_id"])
      check("fixture.js",JSON.stringify({[field]:76543210}),1);
    check("fixture.js","enrollmentUserId: 10005",0);
    check("fixture.js",JSON.stringify({enrollmentUserId: Number("4321")}),1);
    check("teachers.js", JSON.stringify({ username: "unexpected_account" }),1);
    check("teachers.js", JSON.stringify({ username: "example_teacher_one" }),0);
  } finally { rmdirSync(cwd); }
});
