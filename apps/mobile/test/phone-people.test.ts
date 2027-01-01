import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readWorkbook } from "@relay/core/sheets";
import { homeCountry, needsCountry, type PhoneEntry, toPeople, toSheet } from "../src/lib/phone-people";

const entry = (name: string, numbers: (string | [string, string])[], emails: string[] = []): PhoneEntry => ({
  id: name,
  name,
  phones: numbers.map((n) => (typeof n === "string" ? { number: n } : { label: n[0], number: n[1] })),
  emails,
});

describe("people from the phone", () => {
  it("get their country code, however the number is written", () => {
    const of = (number: string) => toPeople([entry("A", [number])], "IN").people[0]?.phone ?? null;
    assert.equal(of("098460 11223"), "919846011223");
    assert.equal(of("(0) 98460-11223"), "919846011223");
    assert.equal(of("98460 11223"), "919846011223");
    assert.equal(of("00919846011223"), "919846011223");
    assert.equal(of("+971 50 123 4567"), "971501234567");
    assert.equal(of("1906"), null);
  });

  it("have the mobile number before others", () => {
    const { people } = toPeople(
      [
        entry("Dr Anil", [
          ["work", "0484 235 6789"],
          ["mobile", "98460 11223"],
        ]),
      ],
      "IN",
    );
    assert.equal(people[0]?.phone, "919846011223");
  });

  it("are once each, by name, and counted when they can't be reached", () => {
    const { people, without } = toPeople(
      [
        entry("Zara", ["98460 11223"]),
        entry("", ["98460 11224"]),
        entry("Asha", ["+91 98460 11223"]),
        entry("Binu", [], [" Binu@Example.com "]),
        entry("Gas booking", ["1906"]),
      ],
      "IN",
    );
    assert.deepEqual(
      people.map((p) => [p.name, p.phone ?? p.email]),
      [
        ["Binu", "binu@example.com"],
        ["Zara", "919846011223"],
        [null, "919846011224"],
      ],
    );
    assert.equal(without, 1);
  });

  it("are from the business's country, else from where most of them are, else from the phone's region", () => {
    const some = [
      entry("A", ["+971 50 123 4567"]),
      entry("B", ["+971 50 123 4568"]),
      entry("C", ["+91 98460 11223"]),
    ];
    assert.equal(homeCountry("+91 484 235 6789", some, "en-US"), "IN");
    assert.equal(homeCountry(null, some, "en-US"), "AE");
    assert.equal(homeCountry(null, [], "en-GB"), "GB");
    assert.equal(homeCountry(null, [], "en"), null);
  });

  it("are marked when Relay has them, by any of their numbers or their address", () => {
    const known = { phones: new Set(["914842356789"]), emails: new Set(["binu@example.com"]) };
    const { people } = toPeople(
      [
        entry("Dr Anil", [
          ["mobile", "98460 11223"],
          ["work", "0484 235 6789"],
        ]),
        entry("Binu", ["98460 11225"], ["old@example.com", "Binu@Example.com"]),
        entry("Zara", ["98460 11224"]),
      ],
      "IN",
      known,
    );
    assert.deepEqual(
      people.map((p) => [p.name, p.there, p.phone, p.email]),
      [
        ["Binu", true, "919846011225", "binu@example.com"],
        ["Dr Anil", true, "914842356789", null],
        ["Zara", false, "919846011224", null],
      ],
    );
  });

  it("only need a country when a number comes without one", () => {
    assert.equal(needsCountry([entry("A", ["+91 98460 11223"]), entry("B", [])]), false);
    assert.equal(needsCountry([entry("A", ["98460 11223"])]), true);
  });
});

it("the list arrives word for word, whatever a spreadsheet would make of it", () => {
  const names = [
    "March 3",
    "1/2",
    "=1+1",
    'Anu "Ammu" R, Kochi',
    "007",
    "TRUE",
    "വിനോദ് കുമാർ",
    "محمد",
    "50%",
    "- Raj",
  ];
  const people = names.map((name, i) => ({
    id: name,
    name,
    phone: `91984601122${i}`,
    email: i ? null : "a@b.example",
  }));
  const sheets = readWorkbook(new TextEncoder().encode(toSheet(people)));
  assert.equal(sheets.length, 1);
  assert.deepEqual(sheets[0]?.headers, ["Name", "Phone", "Email"]);
  assert.deepEqual(
    sheets[0]?.rows,
    people.map((p) => [p.name, p.phone, p.email]),
  );
});
