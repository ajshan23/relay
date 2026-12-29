import { useSyncExternalStore } from "react";

/*
 * Whether this browser shows a notification when a customer needs the team, and whether it makes a
 * sound. Kept per browser: somebody may want them on the office computer and not at home.
 */

export type NotifySettings = {
  /** Null: never asked. */
  on: boolean | null;
  sound: boolean;
};

const KEY = "relay.notifications";
const CHANGED = "relay:notifications-changed";
const unset: NotifySettings = { on: null, sound: true };

let raw: string | null = null;
let current = unset;

export function notifySettings(): NotifySettings {
  try {
    const next = window.localStorage.getItem(KEY);
    // The same object while nothing changed, as useSyncExternalStore needs.
    if (next !== raw) {
      raw = next;
      current = next ? { ...unset, ...(JSON.parse(next) as Partial<NotifySettings>) } : unset;
    }
  } catch {
    // Storage blocked or unreadable: as if never asked.
  }
  return current;
}

export function saveNotifySettings(change: Partial<NotifySettings>) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ ...notifySettings(), ...change }));
  } catch {
    return;
  }
  window.dispatchEvent(new Event(CHANGED));
}

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGED, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGED, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export const useNotifySettings = () => useSyncExternalStore(subscribe, notifySettings, () => unset);

/** Phones show these only for installed apps, so there it isn't offered. */
export const canNotify = () =>
  typeof window !== "undefined" &&
  "Notification" in window &&
  !/Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

/**
 * Asks the browser for permission (it must follow a click) and turns them on. "blocked" when the browser
 * said no before: only the person can change that, in the browser's own settings.
 */
export async function turnOnNotifications(): Promise<"on" | "blocked" | "dismissed"> {
  const answer =
    Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
  if (answer !== "granted") return answer === "denied" ? "blocked" : "dismissed";
  saveNotifySettings({ on: true });
  return "on";
}
