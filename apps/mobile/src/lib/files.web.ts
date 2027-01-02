import type { Upload } from "@relay/core/inbox-types";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { api } from "./api";
import { demoFile, demoUpload, theDemo } from "./demo";
import type { Picked } from "./files";
import { SERVER_URL } from "./server";

/** `pnpm preview` only: a browser has its own ways with files. */
export const fileAddress = async (path: string) => {
  const demo = theDemo();
  return { uri: demo ? await demoFile(demo, path) : `${SERVER_URL}${path}` };
};
export const localFile = async (path: string, _name: string) => (await fileAddress(path)).uri;
export const openFile = async (path: string, _name: string, _mimeType: string | null) =>
  void window.open((await fileAddress(path)).uri, "_blank", "noopener");
export const forgetFiles = () => undefined;
export class NotAllowed extends Error {}

export async function pickPhotos(most: number): Promise<Picked[]> {
  const r = await ImagePicker.launchImageLibraryAsync({ allowsMultipleSelection: most > 1 });
  return r.canceled
    ? []
    : r.assets.map((a) => ({
        uri: a.uri,
        name: a.fileName ?? "photo.jpg",
        mimeType: a.mimeType ?? "image/jpeg",
        size: a.fileSize ?? null,
        width: a.width,
        height: a.height,
      }));
}
export const takePhoto = () => pickPhotos(1);
export async function pickDocument(_mimeTypes: string[]): Promise<Picked[]> {
  const r = await DocumentPicker.getDocumentAsync();
  return r.canceled
    ? []
    : r.assets.map((a) => ({ uri: a.uri, name: a.name, mimeType: a.mimeType ?? "", size: a.size ?? null }));
}
export async function uploadFile(
  chatId: string,
  file: Picked,
  o: { voice?: boolean; onProgress?: (part: number) => void; signal?: AbortSignal } = {},
): Promise<Upload> {
  const demo = theDemo();
  if (demo) return demoUpload(demo, file, o);
  const form = new FormData();
  form.set("conversationId", chatId);
  if (o.voice) form.set("use", "voice");
  form.set("file", new File([await (await fetch(file.uri)).blob()], file.name, { type: file.mimeType }));
  return (await api<{ upload: Upload }>("/uploads", { method: "POST", body: form, signal: o.signal })).upload;
}
export function uploadSheet<T>(path: string, name: string, text: string): Promise<T> {
  if (theDemo()) return api<T>(path, { method: "POST", json: { text } });
  const form = new FormData();
  form.set("file", new File([text], name, { type: "text/csv" }));
  return api<T>(path, { method: "POST", body: form });
}
