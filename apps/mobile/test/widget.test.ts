import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { it } from "node:test";
import { createContext, runInContext } from "node:vm";
import { nobody, type WaitingProps } from "../src/lib/waiting";

/*
 * The widget's function runs by itself on the iPhone, without the app around it: a name from outside of it is an
 * empty widget there, and nobody would see why. So it's packed here as for the phone, and drawn with only what a
 * widget has.
 */
const expo = createRequire(createRequire(import.meta.url).resolve("expo/package.json"));
const { transformFileSync } = expo("@babel/core") as {
  transformFileSync: (file: string, options: object) => { code: string };
};
const { code } = transformFileSync(new URL("../src/widgets/waiting.tsx", import.meta.url).pathname, {
  babelrc: false,
  configFile: false,
  presets: [expo.resolve("babel-preset-expo")],
  caller: { name: "metro", bundler: "metro", platform: "ios", isDev: false, supportsStaticESM: true },
});
const packed = /Waiting\s*=\s*(`(?:\\[\s\S]|[^`\\])*`)/.exec(code)?.[1];

type Drawn = { type: string; props: { children?: unknown } & Record<string, unknown> };
const draw = (props: WaitingProps, env: object): Drawn => {
  assert.ok(packed, "the function wasn't packed for the widget");
  const made = (type: string, p: Drawn["props"]) => ({ type, props: p });
  const pieces = ["HStack", "Image", "Link", "Spacer", "Text", "VStack"];
  const modifiers = [
    ...["containerBackground", "font", "foregroundStyle", "lineLimit"],
    ...["minimumScaleFactor", "monospacedDigit", "widgetURL"],
  ];
  const context = createContext({
    _jsx: made,
    _jsxs: made,
    ...Object.fromEntries(pieces.map((n) => [n, n])),
    ...Object.fromEntries(modifiers.map((n) => [n, (...args: unknown[]) => ({ [n]: args })])),
  });
  return runInContext(`(${runInContext(packed, context)})`, context)(props, env);
};
const texts = (x: unknown): string[] =>
  Array.isArray(x)
    ? x.flatMap(texts)
    : typeof x === "string"
      ? [x]
      : x && typeof x === "object"
        ? texts((x as Drawn).props?.children)
        : [];

const now = 1_800_000_000_000;
const min = 60_000;
const busy: WaitingProps = {
  signedIn: true,
  branchId: "br",
  waiting: 5,
  showNames: true,
  at: now,
  chats: [
    { id: "a", name: "Priya Menon", since: now - 72 * min },
    { id: "b", name: "Arjun Pillai", since: now - 12 * min },
  ],
};

it("draws every size, by day and night, in every state", () => {
  const families = [
    "systemSmall",
    "systemMedium",
    "accessoryCircular",
    "accessoryRectangular",
    "accessoryInline",
  ];
  const states = [busy, nobody, { ...busy, waiting: 0, chats: [] }, { ...busy, at: now - 9 * 3600_000 }];
  for (const widgetFamily of families)
    for (const colorScheme of ["light", "dark"])
      for (const p of states) {
        const root = draw(p, { widgetFamily, colorScheme, date: new Date(now) });
        assert.ok(texts(root).length, widgetFamily);
        // Without this an iPhone shows an error instead of the widget.
        if (widgetFamily !== "accessoryInline")
          assert.ok(
            (root.props.modifiers as object[]).some((m) => "containerBackground" in m),
            widgetFamily,
          );
      }
});

it("counts the minutes on by itself, and doesn't show old news as new", () => {
  const medium = (at: number, p = busy) =>
    texts(draw(p, { widgetFamily: "systemMedium", date: new Date(at) }));
  assert.equal(medium(now).slice(0, 3).join(" | "), "5 | customers wait | Longest 1 h");
  assert.ok(medium(now).includes("12 min"));
  assert.ok(medium(now + 20 * min).includes("32 min"));
  const old = medium(now + 200 * min);
  assert.ok(old.includes("Open Relay to update") && !old.includes("Priya Menon"));
});

it("shows no name on a phone that locks Relay, and nothing after signing out", () => {
  const hidden = { ...busy, showNames: false, chats: busy.chats.map((c) => ({ ...c, name: "" })) };
  for (const widgetFamily of ["systemMedium", "accessoryRectangular"]) {
    const t = texts(draw(hidden, { widgetFamily, date: new Date(now) })).join(" ");
    assert.ok(t.includes("5") && !t.includes("Priya"), t);
  }
  assert.ok(!texts(draw(nobody, { widgetFamily: "systemSmall", date: new Date(now) })).includes("0"));
});
