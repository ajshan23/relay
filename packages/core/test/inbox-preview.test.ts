import assert from "node:assert/strict";
import { it } from "node:test";
import { messagePreview } from "../src/inbox";
import { previewLine } from "../src/inbox-format";

const line = (type: string, content: Record<string, unknown>) =>
  previewLine(messagePreview(type, { type, ...content }, "outbound", "Asha"), "direct", "Asha");

it("names a voice message without its file name", () => {
  const media = { fileName: "voice-note.ogg", caption: null };
  assert.equal(line("audio", { voice: true, media }), "You: Voice message");
});

it("keeps the words and names people gave their files", () => {
  assert.equal(line("document", { media: { fileName: "invoice.pdf" } }), "You: Document: invoice.pdf");
  assert.equal(
    line("image", { media: { fileName: "x.jpg", caption: "The entrance" } }),
    "You: Photo: The entrance",
  );
  assert.equal(
    line("audio", { voice: false, media: { fileName: "song.mp3" } }),
    "You: Voice message: song.mp3",
  );
});
