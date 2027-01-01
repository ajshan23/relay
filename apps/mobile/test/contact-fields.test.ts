import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ContactFieldDef } from "@relay/core/contacts";
import { dateAsTyped, dateToType, fieldWords, typedDate } from "../src/lib/contact-fields";

const field = (type: ContactFieldDef["type"], options: [string, string][] = []): ContactFieldDef => ({
  id: type,
  key: type,
  label: type,
  type,
  options: options.map(([value, label]) => ({ value, label, colour: "gray" })),
  position: 0,
});

describe("a date", () => {
  it("is read as day, month, year", () => {
    assert.equal(typedDate("14/03/1990"), "1990-03-14");
    assert.equal(typedDate("4-3-1990"), "1990-03-04");
    assert.equal(typedDate("31/02/1990"), null);
    assert.equal(typedDate("14/03/90"), null);
    assert.equal(dateToType("1990-03-14"), "14/03/1990");
    assert.equal(dateToType(null), "");
  });
  it("gets its slashes while it's typed, and loses them again", () => {
    let text = "";
    for (const c of "14031990") text = dateAsTyped(text + c, text);
    assert.equal(text, "14/03/1990");
    assert.equal(dateAsTyped("14/03", "14/03/"), "14/0");
    assert.equal(dateAsTyped("14/03/199", "14/03/1990"), "14/03/199");
  });
});

it("values are said in words", () => {
  const insurance = field("select", [["star", "Star Health"]]);
  assert.equal(fieldWords(insurance, "star"), "Star Health");
  assert.equal(
    fieldWords(
      field("multi_select", [
        ["a", "Gold"],
        ["b", "Kids"],
      ]),
      ["a", "b"],
    ),
    "Gold, Kids",
  );
  assert.equal(fieldWords(field("boolean"), false), "No");
  assert.equal(fieldWords(field("text"), ""), null);
  assert.match(fieldWords(field("date"), "1990-03-14") ?? "", /14/);
});
