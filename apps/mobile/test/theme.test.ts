import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

/* The phone's colours are the web's. Read as text: theme.ts imports React Native, which Node can't load. */
const css = readFileSync(new URL("../../../packages/ui/src/styles/globals.css", import.meta.url), "utf8");
const app = readFileSync(new URL("../src/lib/theme.ts", import.meta.url), "utf8");

function block(text: string, start: string) {
  const from = text.indexOf(start);
  assert.notEqual(from, -1, `${start} not found`);
  return text.slice(from, text.indexOf("}", from));
}
const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

for (const [ours, theirs] of [
  ["export const light", ".light {"],
  ["export const dark", ".dark {\n  --"],
] as const) {
  it(`${ours} matches globals.css`, () => {
    const web = new Map(
      [...block(css, theirs).matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]?.trim()]),
    );
    const mine = [...block(app, ours).matchAll(/^ {2}(\w+): "([^"]+)"/gm)];
    assert.ok(mine.length > 15);
    for (const [, name = "", value] of mine) assert.equal(value, web.get(kebab(name)), name);
  });
}
