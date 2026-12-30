/*
 * Turns Mira's rendered frames into the pictures the app shows (packages/ui/src/mira): per gesture one
 * sheet with all 48 frames, and one still pose; her face for avatars and browser notifications.
 *   npx tsx scripts/mira/sheets.ts <folder with one folder of PNGs per gesture>
 */
import { mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

const from = process.argv[2] as string;
const to = join(import.meta.dirname, "../../../../packages/ui/src/mira");
const HEIGHT = 320;
/** Empty edge round every frame, so none of its neighbours shows at a size with half pixels. */
const EDGE = 4;
const COLS = 8;
const FRAMES = 48;

/** The frame that says it best when she stands still. */
const best: Record<string, number> = {
  Wave: 22,
  Idle: 1,
  Thinking: 25,
  Excited: 12,
  Listening: 25,
  Happy: 24,
  Worried: 20,
  Present: 25,
  Proud: 25,
  Curious: 25,
  Dance: 13,
  Surprised: 25,
  Wink: 23,
  Sleep: 25,
  Talking: 13,
};

const file = (gesture: string, n: number) => join(from, gesture, `${String(n).padStart(3, "0")}.png`);

// One crop for every gesture, so she stays the same size and in the same place when one follows another.
let box = { left: 1e9, top: 1e9, right: 0, bottom: 0 };
await Promise.all(
  Object.keys(best).flatMap((g) =>
    Array.from({ length: FRAMES }, async (_, i) => {
      const { info } = await sharp(file(g, i + 1))
        .trim({ threshold: 6 })
        .toBuffer({ resolveWithObject: true });
      const left = -(info.trimOffsetLeft ?? 0);
      const top = -(info.trimOffsetTop ?? 0);
      box = {
        left: Math.min(box.left, left),
        top: Math.min(box.top, top),
        right: Math.max(box.right, left + info.width),
        bottom: Math.max(box.bottom, top + info.height),
      };
    }),
  ),
);
const crop = { left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top };
const cell = { width: Math.round((HEIGHT * crop.width) / crop.height), height: HEIGHT };
console.log("crop", crop, "cell", cell);

mkdirSync(to, { recursive: true });
const frame = (g: string, n: number) =>
  sharp(file(g, n))
    .extract(crop)
    .resize(cell.width - 2 * EDGE, cell.height - 2 * EDGE, { kernel: "lanczos3", fit: "fill" })
    .extend({ top: EDGE, bottom: EDGE, left: EDGE, right: EDGE, background: { r: 0, g: 0, b: 0, alpha: 0 } });
const gesture = async ([g, still]: [string, number]) => {
  const name = g.toLowerCase();
  const cells = await Promise.all(
    Array.from({ length: FRAMES }, async (_, i) => ({
      input: await frame(g, i + 1)
        .png()
        .toBuffer(),
      left: (i % COLS) * cell.width,
      top: Math.floor(i / COLS) * cell.height,
    })),
  );
  await sharp({
    create: {
      width: cell.width * COLS,
      height: (cell.height * FRAMES) / COLS,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite(cells)
    .webp({ quality: 70, alphaQuality: 80, effort: 6, smartSubsample: true })
    .toFile(join(to, `${name}.webp`));
  await frame(g, still)
    .webp({ quality: 82, effort: 6 })
    .toFile(join(to, `${name}-still.webp`));
};
await Promise.all(Object.entries(best).map(gesture));

// Her face, for places too small for all of her.
const head = { left: 190, top: 118, width: 160, height: 160 };
const face = () => sharp(file("Idle", 1)).extract(head);
await face().resize(112, 112).webp({ quality: 85 }).toFile(join(to, "face.webp"));
await face()
  .resize(192, 192)
  .flatten({ background: "#ede9fb" })
  .png()
  .toFile(join(import.meta.dirname, "../../../web/public/mira.png"));

for (const f of readdirSync(to))
  if (f.endsWith(".webp")) console.log(f, `${Math.round(statSync(join(to, f)).size / 1024)} KB`);
