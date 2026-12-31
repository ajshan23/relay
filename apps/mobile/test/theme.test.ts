import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

/* The phone's colours are the web's. Read as text: theme.ts imports React Native, which Node can't load. */
const css = readFileSync(new URL("../../../packages/ui/src/styles/globals.css", import.meta.url), "utf8");
const chat = readFileSync(
  new URL("../../web/src/components/ui/whatsapp/styles/whatsapp.css", import.meta.url),
  "utf8",
);
const app = readFileSync(new URL("../src/lib/theme.ts", import.meta.url), "utf8");

function block(text: string, start: string) {
  const from = text.indexOf(start);
  assert.notEqual(from, -1, `${start} not found`);
  return text.slice(from, text.indexOf("}", from));
}
/** wa-ui's names: "wa-bubble-outgoing", "wa-text-primary", "wa-read". */
const bubble = (name: string) =>
  name === "outgoing" || name === "incoming" ? `wa-bubble-${name}` : `wa-${name}`;
const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

for (const [ours, file, theirs, rename] of [
  ["export const light", css, ".light {", (n: string) => n],
  ["export const dark", css, ".dark {\n  --", (n: string) => n],
  ["export const bubblesLight", chat, '[data-theme="light"] {', (n: string) => bubble(n)],
  ["export const bubblesDark", chat, "\n.dark {", (n: string) => bubble(n)],
] as const) {
  it(`${ours} matches the web`, () => {
    const web = new Map(
      [...block(file, theirs).matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]?.trim()]),
    );
    const mine = [...block(app, ours).matchAll(/^ {2}(\w+): "([^"]+)"/gm)];
    assert.ok(mine.length > 5);
    for (const [, name = "", value] of mine) assert.equal(value, web.get(rename(kebab(name))), name);
  });
}
