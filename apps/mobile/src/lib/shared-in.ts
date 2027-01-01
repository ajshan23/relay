import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { clearSharedPayloads, getResolvedSharedPayloadsAsync, getSharedPayloads } from "expo-sharing";
import type { Picked } from "./files";
import { type SharedIn, sharedWords } from "./shared-words";

/** What another app gave to Relay with its share button. (shared-in.web.ts is for `pnpm preview`.) */

/** Something is waiting. Never in Expo Go, which nobody can share to. */
export function isShared(): boolean {
  try {
    return getSharedPayloads().length > 0;
  } catch {
    return false;
  }
}

export const forgetShared = () => {
  try {
    clearSharedPayloads();
  } catch {
    // There was nothing.
  }
};

/** An iPhone's own kind of photo, which WhatsApp doesn't take. */
const APPLE_PHOTO = /^image\/(heic|heif)$/i;

export async function readShared(): Promise<SharedIn> {
  const raw = getSharedPayloads();
  const words = sharedWords(raw);
  if (!raw.some((p) => p.shareType !== "text" && p.shareType !== "url")) return { words, files: [] };
  const files: Picked[] = [];
  for (const p of await getResolvedSharedPayloadsAsync()) {
    if (p.shareType === "text" || p.shareType === "url" || !p.contentUri) continue;
    const mimeType = p.contentMimeType ?? p.mimeType ?? "application/octet-stream";
    const name = p.originalName ?? "file";
    if (APPLE_PHOTO.test(mimeType)) {
      const photo = await (await ImageManipulator.manipulate(p.contentUri).renderAsync()).saveAsync({
        format: SaveFormat.JPEG,
        compress: 0.85,
      });
      files.push({
        uri: photo.uri,
        name: name.replace(/\.[^.]*$/, ".jpg"),
        mimeType: "image/jpeg",
        size: null,
        width: photo.width,
        height: photo.height,
      });
    } else files.push({ uri: p.contentUri, name, mimeType, size: p.contentSize });
  }
  return { words, files };
}
