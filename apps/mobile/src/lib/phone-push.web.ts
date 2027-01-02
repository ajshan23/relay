import type { Permission, Pressed } from "./phone-push";

/** `pnpm preview` only: a browser that always says yes, so the screens can be tried. */
const KEY = "relay.preview.push";
const given = () => window.localStorage.getItem(KEY) === "1";
export const permission = async (): Promise<Permission> => (given() ? "granted" : "ask");
export const askPermission = async (): Promise<Permission> => {
  window.localStorage.setItem(KEY, "1");
  return "granted";
};
export class PushUnavailable extends Error {}
export const phoneAddress = async () => "ExponentPushToken[preview-in-a-browser]";
export const onPressed = (_listener: (pressed: Pressed) => void) => () => undefined;
export const lookingAt = (_chatId: string | null) => undefined;
export const forgetCall = (_callId: string) => undefined;
export const setBadge = (_unread: number) => undefined;
export const stopPhone = async () => undefined;
export const showSample = async () => undefined;
