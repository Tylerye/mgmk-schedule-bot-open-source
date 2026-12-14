import test from "node:test";
import assert from "node:assert/strict";
import { previewAllowed } from "../src/personal/miniapp-access.js";
import { miniAppUsername } from "../cloudflare/miniapp-auth.js";
import { decideTeacher } from "../cloudflare/teacher-apply.js";

test("preview is open to the owner and listed usernames or IDs only", () => {
  const list = "owner, @sample_user_a ,sample_user_b,123";
  assert.equal(previewAllowed(list, 7, null, 7), true);
  assert.equal(previewAllowed(list, 8, "SAMPLE_USER_A", 7), true);
  assert.equal(previewAllowed(list, 9, "sample_user_b", 7), true);
  assert.equal(previewAllowed(list, 123, null, 7), true);
  assert.equal(previewAllowed(list, 10, "someone", 7), false);
  assert.equal(previewAllowed("off", 7, null, 7), false);
  assert.equal(previewAllowed(undefined, 7, null, 7), false);
  assert.equal(previewAllowed(list, 0, "sample_user_a", 7), false);
});

test("the username is read from init data and rejected when malformed", () => {
  const auth = user => "tma user=" + encodeURIComponent(JSON.stringify(user)) + "&hash=x";
  assert.equal(miniAppUsername(auth({ id: 1, username: "Sample_User_B" })), "Sample_User_B");
  assert.equal(miniAppUsername(auth({ id: 1, username: "bad name" })), null);
  assert.equal(miniAppUsername(auth({ id: 1 })), null);
  assert.equal(miniAppUsername("tma user=%7B"), null);
});

test("only the owner in the private chat can decide a teacher request", async () => {
  const env = { ADMIN_USER_ID: "7", DB: { prepare() { throw new Error("no database access expected"); } } };
  const tap = (from, chat, data = "tapply:ok:55") => ({ id: "q", data, from: { id: from }, message: { chat: { id: chat }, message_id: 1 } });
  assert.equal(await decideTeacher(env, tap(8, 8)), null);
  assert.equal(await decideTeacher(env, tap(7, -100)), null);
  assert.equal(await decideTeacher(env, tap(7, 7, "tapply:ok:x")), null);
});
