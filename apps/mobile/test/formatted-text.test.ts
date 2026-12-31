import assert from "node:assert/strict";
import { it } from "node:test";
import { formatText } from "../src/lib/formatted-text";

const show = (text: string) =>
  formatText(text).map((p) => [p.text, ...Object.keys(p.style), ...(p.url ? ["link"] : [])].join("|"));

it("formats like WhatsApp", () => {
  assert.deepEqual(show("a *bold _both_* ~no~ `x`"), [
    "a ",
    "bold |bold",
    "both|bold|italic",
    " ",
    "no|strike",
    " ",
    "x|code",
  ]);
  assert.deepEqual(show("```two\nlines```"), ["two\nlines|code"]);
});

it("leaves sums, names_with_marks and lone stars alone", () => {
  for (const text of ["2*3*4", "file_name_here", "* not bold *", "5 * 3"])
    assert.deepEqual(show(text), [text]);
});

it("finds links without the full stop after them, and doesn't format inside", () => {
  assert.deepEqual(show("See https://x.test/a_b_c. Bye"), ["See ", "https://x.test/a_b_c|link", ". Bye"]);
});
