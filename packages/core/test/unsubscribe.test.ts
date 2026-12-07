import assert from "node:assert/strict";
import { test } from "node:test";
import { readUnsubscribeToken, unsubscribeHeaders, unsubscribeToken } from "../src/unsubscribe";

const secret = "s".repeat(40);
const target = { contactId: "ct_01abc", channelAccountId: "ch_01xyz" };

test("an unsubscribe token reads back to the contact and inbox", () => {
  const token = unsubscribeToken(secret, target);
  assert.deepEqual(readUnsubscribeToken(secret, token), target);
  assert.match(token, /^[\w-]+\.[\w-]{22}$/);
});

test("a changed or foreign token is refused", () => {
  const token = unsubscribeToken(secret, target);
  const last = token.at(-1) === "A" ? "B" : "A";
  assert.equal(readUnsubscribeToken(secret, `${token.slice(0, -1)}${last}`), null);
  assert.equal(readUnsubscribeToken("t".repeat(40), token), null);
  const other = Buffer.from("ct_other.ch_01xyz").toString("base64url");
  assert.equal(readUnsubscribeToken(secret, `${other}.${token.split(".")[1]}`), null);
  assert.equal(readUnsubscribeToken(secret, "garbage"), null);
});

test("one-click unsubscribe headers", () => {
  assert.deepEqual(unsubscribeHeaders("https://x.test/u/abc"), {
    "List-Unsubscribe": "<https://x.test/u/abc>",
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  });
});
