import { useSyncExternalStore } from "react";
import { assetUri } from "@/demo/files";
import { createDemo, type Demo } from "@/demo/server";
import { storage } from "./storage";

/**
 * Looking around with a made-up business (src/demo): no account, no server, and nothing is sent to anybody. What was
 * changed is forgotten when the app starts again.
 */
const KEY = "relay.demo";

let demo: Demo | null = null;
const listeners = new Set<() => void>();

function turn(on: boolean) {
  demo?.stop();
  demo = on ? createDemo() : null;
  demo?.begin();
  for (const l of listeners) l();
}
if (storage.getItem(KEY) === "1") turn(true);

/** The sample business, while it's being looked at. */
export const theDemo = () => demo;
export const useDemo = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => !!demo,
    () => !!demo,
  );

export function startDemo() {
  storage.setItem(KEY, "1");
  turn(true);
}
export function endDemo() {
  storage.setItem(KEY, "");
  turn(false);
}

/** As long as a good connection takes, so the app shows itself as it is. */
const moment = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function askDemo(d: Demo, method: string, path: string, body?: unknown) {
  await moment(120);
  return d.answer(method, path, body);
}

/** Where a file of the sample is on this phone. */
export async function demoFile(d: Demo, path: string): Promise<string> {
  const file = d.file(path);
  if (!file) throw new Error("not in the sample");
  return "uri" in file ? file.uri : assetUri(file.asset);
}

/** A file from this phone, with a bar that moves. */
export async function demoUpload(
  d: Demo,
  file: Parameters<Demo["upload"]>[0],
  o: { voice?: boolean; onProgress?: (part: number) => void; signal?: AbortSignal },
) {
  for (const part of [0.3, 0.7, 1]) {
    await moment(180);
    o.signal?.throwIfAborted();
    o.onProgress?.(part);
  }
  return d.upload(file, o.voice);
}
