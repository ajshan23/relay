import assert from "node:assert/strict";
import { it } from "node:test";
import { redirectSystemPath } from "../src/app/+native-intent";
import { sharedWords } from "../src/lib/shared-words";

it("takes the words and links that came along, each once", () => {
  const text = (value: string) => ({ shareType: "text", value });
  const url = (value: string) => ({ shareType: "url", value });
  assert.equal(sharedWords([url("https://a.test/1")]), "https://a.test/1");
  assert.equal(
    sharedWords([url("https://a.test/1"), text("Look: https://a.test/1")]),
    "Look: https://a.test/1",
  );
  assert.equal(
    sharedWords([text("Look: https://a.test/1"), url("https://a.test/1")]),
    "Look: https://a.test/1",
  );
  assert.equal(sharedWords([text("one"), text(" "), url("https://a.test/2")]), "one\nhttps://a.test/2");
  assert.equal(sharedWords([{ shareType: "image", value: "file:///x.jpg" }]), "");
});

it("leaves every other link as it was", () => {
  assert.equal(redirectSystemPath({ path: "relay://expo-sharing" }), "/share");
  assert.equal(redirectSystemPath({ path: "expo-sharing" }), "/share");
  assert.equal(redirectSystemPath({ path: "/chat/conv_1" }), "/chat/conv_1");
  assert.equal(redirectSystemPath({ path: "relay://chat/expo-sharing" }), "relay://chat/expo-sharing");
});
