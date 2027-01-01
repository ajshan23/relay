import { AESEncryptionKey, AESSealedData, aesDecryptAsync, aesEncryptAsync } from "expo-crypto";
import { File, Paths } from "expo-file-system";
import { deleteItemAsync, getItemAsync, setItemAsync } from "expo-secure-store";

/*
 * One encrypted file with the newest chats. Its key is in the phone's own safe, so the file says nothing by itself.
 * It lies where the phone keeps what it may throw away: that isn't in an iCloud or Google backup, and losing it
 * only means loading the chats again.
 */

const KEY = "relay.kept-key";
const file = () => new File(Paths.cache, "relay-chats.bin");

async function theKey(): Promise<AESEncryptionKey> {
  const kept = await getItemAsync(KEY);
  if (kept) return AESEncryptionKey.import(kept, "base64");
  const made = await AESEncryptionKey.generate();
  await setItemAsync(KEY, await made.encoded("base64"));
  return made;
}

/** Null when there's nothing, or nothing that can be read. */
export async function readKept(): Promise<unknown> {
  try {
    const f = file();
    const kept = f.exists ? await getItemAsync(KEY) : null;
    if (!kept) return null;
    const sealed = AESSealedData.fromCombined(await f.bytes());
    const plain = await aesDecryptAsync(sealed, await AESEncryptionKey.import(kept, "base64"));
    return JSON.parse(new TextDecoder().decode(plain as Uint8Array));
  } catch {
    return null;
  }
}

/** `still`: asked right before it's written, for somebody who signed out meanwhile. */
export async function writeKept(data: unknown, still: () => boolean): Promise<void> {
  const sealed = await aesEncryptAsync(new TextEncoder().encode(JSON.stringify(data)), await theKey());
  const bytes = await sealed.combined();
  if (still()) file().write(bytes);
}

export async function forgetKept(): Promise<void> {
  try {
    const f = file();
    if (f.exists) f.delete();
  } finally {
    // Without its key a copy that was left somewhere can't be read either.
    await deleteItemAsync(KEY).catch(() => undefined);
  }
}
