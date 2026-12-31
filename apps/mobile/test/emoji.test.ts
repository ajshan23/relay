import assert from "node:assert/strict";
import { it } from "node:test";
import { onlyEmoji } from "../src/lib/emoji";

it("knows a message of only emoji", () => {
  for (const yes of ["👍", "🙏🏽", "❤️", "👨‍👩‍👧", "🇮🇳", "😂 😂", "🎉🎉🎉"])
    assert.equal(onlyEmoji(yes), true, yes);
  for (const no of ["", "ok 👍", "1", "5 * 3", "👍👍👍👍", "#", "©2026"])
    assert.equal(onlyEmoji(no), false, no);
});
