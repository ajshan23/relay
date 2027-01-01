import assert from "node:assert/strict";
import { it } from "node:test";
import { searchWords, typedEmail, typedPhone } from "../src/lib/addresses";

it("knows a whole number with its country code", () => {
  assert.equal(typedPhone("+91 98470 12345"), "919847012345");
  assert.equal(typedPhone("(971) 50-123-4567"), "971501234567");
  for (const no of ["98470", "Priya", "+91 98470 12345 99999", "a919847012345"])
    assert.equal(typedPhone(no), null, no);
});

it("knows an email address", () => {
  assert.equal(typedEmail(" Sam@Example.com "), "sam@example.com");
  for (const no of ["sam", "sam@", "sam@x", "Sam <sam@example.com>"]) assert.equal(typedEmail(no), null, no);
});

it("looks for a number by its digits and a name as it is", () => {
  assert.equal(searchWords("+91 984"), "91984");
  assert.equal(searchWords(" Priya M "), "Priya M");
});
