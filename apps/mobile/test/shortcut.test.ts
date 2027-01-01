import assert from "node:assert/strict";
import { it } from "node:test";
import { shortcutOf, suggestShortcut } from "../src/lib/shortcut";
import { tokenAt } from "../src/lib/tokens";

it("makes a shortcut the server takes, in any script", () => {
  const taken = /^[\p{L}\p{M}\p{N}_-]+$/u;
  assert.equal(suggestShortcut(" Opening hours! "), "opening-hours");
  assert.equal(shortcutOf("/Price list"), "price-list");
  assert.equal(shortcutOf("a".repeat(50)).length, 30);
  assert.equal(suggestShortcut("!!!"), "");
  for (const name of ["Öffnungszeiten", "സമയം", "समय", "ساعات العمل", "Price 2"])
    assert.match(suggestShortcut(name), taken, name);
});

it("finds one written in an Indian script after the slash", () => {
  assert.equal(tokenAt("/സമയ", "/")?.query, "സമയ");
  assert.equal(tokenAt("നമസ്കാരം @പ്രിയ", "@")?.query, "പ്രിയ");
});
