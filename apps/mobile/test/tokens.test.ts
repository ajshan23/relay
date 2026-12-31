import assert from "node:assert/strict";
import { it } from "node:test";
import { tokenAt, withMentions } from "../src/lib/tokens";

it("finds what's being typed after a mark", () => {
  assert.deepEqual(tokenAt("/tim", "/"), { mark: "/", query: "tim", start: 0 });
  assert.deepEqual(tokenAt("Hi! /", "/"), { mark: "/", query: "", start: 4 });
  assert.deepEqual(tokenAt("ask @Pri", "@"), { mark: "@", query: "pri", start: 4 });
  for (const no of ["and/or", "https://x.test/a", "/tim done", "a@b"])
    assert.equal(tokenAt(no, no.includes("@") ? "@" : "/"), null, no);
});

it("writes mentions the way Relay keeps them", () => {
  const people = new Map([
    ["Priya", "u1"],
    ["Priya Shah", "u2"],
  ]);
  assert.equal(
    withMentions("@Priya Shah and @Priya, see x@y", people),
    "@[Priya Shah](u2) and @[Priya](u1), see x@y",
  );
});
