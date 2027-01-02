import type { Upload } from "@relay/core/inbox-types";
import * as DocumentPicker from "expo-document-picker";
import { Directory, File, Paths, UploadType } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { api, readAnswer, sessionHeaders, Unreachable } from "./api";
import { askDemo, demoFile, demoUpload, theDemo } from "./demo";
import { SERVER_URL } from "./server";

/*
 * Files on the phone: customers' photos, recordings and documents come from Relay, which only gives them to
 * people who may see the chat; what the team sends goes there. (files.web.ts does the same in `pnpm preview`.)
 */

/** Something chosen, photographed or recorded on this phone. */
export type Picked = {
  uri: string;
  name: string;
  mimeType: string;
  size: number | null;
  width?: number;
  height?: number;
};

const withQuery = (path: string, query: string) => `${path}${path.includes("?") ? "&" : "?"}${query}`;

/**
 * Where a file is, for right now: a short-lived link at the storage provider, or Relay itself, which wants the
 * session. The session never goes to anyone else.
 */
export async function fileAddress(path: string): Promise<{ uri: string; headers?: Record<string, string> }> {
  const demo = theDemo();
  if (demo) return { uri: await demoFile(demo, path) };
  const { url } = await api<{ url: string | null }>(withQuery(path.replace(/^\/api/, ""), "link=1"));
  return url ? { uri: url } : { uri: `${SERVER_URL}${path}`, headers: await sessionHeaders() };
}

const folder = () => new Directory(Paths.cache, "relay-files");

/** The file on this phone, fetched the first time. Its name keeps the ending, which players go by. */
export async function localFile(path: string, name: string): Promise<string> {
  const dir = folder();
  dir.create({ idempotent: true, intermediates: true });
  const id = path.replace(/^.*\/attachments\//, "").replace(/[^\w.-]/g, "_");
  const file = new File(dir, `${id}-${name.replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(-80)}`);
  if (file.exists) return file.uri;
  const demo = theDemo();
  if (demo) {
    await new File(await demoFile(demo, path)).copy(file);
    return file.uri;
  }
  const { uri, headers } = await fileAddress(path);
  try {
    return (await File.downloadFileAsync(uri, file, { headers, idempotent: true })).uri;
  } catch (err) {
    // Half a file is worse than none.
    if (file.exists) file.delete();
    throw new Unreachable(String(err));
  }
}

/** Shows a document in the phone's own viewer, which can also save and share it. */
export async function openFile(path: string, name: string, mimeType: string | null) {
  await File.preview(new File(await localFile(path, name)), {
    title: name,
    ...(mimeType ? { mimeType } : {}),
  });
}

/** Signed out: customers' files don't stay on the phone. */
export function forgetFiles() {
  try {
    const dir = folder();
    if (dir.exists) dir.delete();
  } catch {
    // The system clears this folder too when it needs room.
  }
}

export class NotAllowed extends Error {}

const photo = (a: ImagePicker.ImagePickerAsset): Picked => ({
  uri: a.uri,
  name: a.fileName ?? "photo.jpg",
  mimeType: a.mimeType ?? "image/jpeg",
  size: a.fileSize ?? null,
  width: a.width,
  height: a.height,
});
/** Good enough for a chat; also turns an iPhone's HEIC into JPEG, which every channel takes. */
const PHOTO = { mediaTypes: ["images"], quality: 0.85 } satisfies ImagePicker.ImagePickerOptions;

export async function pickPhotos(most: number): Promise<Picked[]> {
  const r = await ImagePicker.launchImageLibraryAsync({
    ...PHOTO,
    allowsMultipleSelection: most > 1,
    selectionLimit: most,
    orderedSelection: true,
  });
  return r.canceled ? [] : r.assets.map(photo);
}

export async function takePhoto(): Promise<Picked[]> {
  const allowed = await ImagePicker.requestCameraPermissionsAsync();
  if (!allowed.granted) throw new NotAllowed("Allow the camera for Relay in the phone's settings first.");
  const r = await ImagePicker.launchCameraAsync(PHOTO);
  return r.canceled ? [] : r.assets.map(photo);
}

export async function pickDocument(mimeTypes: string[]): Promise<Picked[]> {
  const r = await DocumentPicker.getDocumentAsync({ type: mimeTypes.length ? mimeTypes : "*/*" });
  return r.canceled
    ? []
    : r.assets.map((a) => ({
        uri: a.uri,
        name: a.name,
        mimeType: a.mimeType ?? "application/octet-stream",
        size: a.size ?? null,
      }));
}

/** Sends a file to Relay for a chat. It reaches the customer with the message that names it. */
export async function uploadFile(
  chatId: string,
  file: Picked,
  o: { voice?: boolean; onProgress?: (part: number) => void; signal?: AbortSignal } = {},
): Promise<Upload> {
  const demo = theDemo();
  if (demo) return demoUpload(demo, file, o);
  const answer = await new File(file.uri)
    .upload(`${SERVER_URL}/api/uploads`, {
      uploadType: UploadType.MULTIPART,
      fieldName: "file",
      mimeType: file.mimeType,
      parameters: { conversationId: chatId, ...(o.voice ? { use: "voice" } : {}) },
      headers: await sessionHeaders(),
      sessionType: "foreground",
      signal: o.signal,
      onProgress: ({ bytesSent, totalBytes }) => {
        if (totalBytes > 0) o.onProgress?.(bytesSent / totalBytes);
      },
    })
    .catch((err) => {
      throw new Unreachable(String(err));
    });
  let body: unknown = null;
  try {
    body = JSON.parse(answer.body);
  } catch {
    // An answer that isn't Relay's: judged by its status.
  }
  return readAnswer<{ upload: Upload }>(answer.status, body).upload;
}

/** Sends a list of people to Relay as a spreadsheet. It's only on this phone while it's on its way. */
export async function uploadSheet<T>(path: string, name: string, text: string): Promise<T> {
  const demo = theDemo();
  if (demo) {
    const { status, body } = await askDemo(demo, "POST", path, { text });
    return readAnswer<T>(status, body);
  }
  const dir = folder();
  dir.create({ idempotent: true, intermediates: true });
  const file = new File(dir, name);
  try {
    file.create({ overwrite: true });
    file.write(text);
    const answer = await file
      .upload(`${SERVER_URL}/api${path}`, {
        uploadType: UploadType.MULTIPART,
        fieldName: "file",
        mimeType: "text/csv",
        headers: await sessionHeaders(),
        sessionType: "foreground",
      })
      .catch((err) => {
        throw new Unreachable(String(err));
      });
    let body: unknown = null;
    try {
      body = JSON.parse(answer.body);
    } catch {
      // An answer that isn't Relay's: judged by its status.
    }
    return readAnswer<T>(answer.status, body);
  } finally {
    if (file.exists) file.delete();
  }
}
