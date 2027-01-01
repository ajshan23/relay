import type { SharedIn } from "./shared-words";

/** `pnpm preview` only: nobody shares to a browser, so what's in this box stands in for it. */
const KEY = "relay.preview.shared";
export const isShared = () => !!window.localStorage.getItem(KEY);
export const forgetShared = () => window.localStorage.removeItem(KEY);
export const readShared = async (): Promise<SharedIn> =>
  JSON.parse(window.localStorage.getItem(KEY) ?? '{"words":"","files":[]}') as SharedIn;
