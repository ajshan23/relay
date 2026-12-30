"use client";

import { Mira } from "@relay/ui/components/mira";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { DropdownMenuCheckboxItem } from "@relay/ui/ui/dropdown-menu";
import { useSyncExternalStore } from "react";
import { canNotify, saveNotifySettings, turnOnNotifications, useNotifySettings } from "./settings";
import { chime, prepareSound } from "./sound";

const never = () => () => {};
/** False on the server and on phones. */
const useCanNotify = () => useSyncExternalStore(never, canNotify, () => false);

async function turnOn() {
  const result = await turnOnNotifications();
  if (result === "blocked")
    notify.error("Your browser is blocking notifications", {
      description:
        "Click the icon to the left of the web address, allow notifications for Relay, and try again.",
    });
  if (result !== "on") return;
  prepareSound();
  chime();
  notify.success("Notifications are on", { description: "They show while Relay is open in a tab." });
}

/** Above the chat list, until somebody chooses. */
export function NotificationsPrompt() {
  const supported = useCanNotify();
  const { on } = useNotifySettings();
  if (!supported || on !== null) return null;
  return (
    <div className="flex items-end gap-2 border-b bg-accent px-3 pt-3 text-sm">
      <Mira mood="present" once size="md" />
      <div className="flex min-w-0 flex-1 flex-col gap-2 pb-3">
        <p className="text-pretty">
          Shall I tell you when a customer needs you, even while you're on another site?
        </p>
        <div className="flex gap-1">
          <Button size="sm" onClick={() => void turnOn()}>
            Yes, please
          </Button>
          <Button size="sm" variant="ghost" onClick={() => saveNotifySettings({ on: false })}>
            Not now
          </Button>
        </div>
      </div>
    </div>
  );
}

/** In the account menu. */
export function NotificationsMenuItems() {
  const supported = useCanNotify();
  const { on, sound } = useNotifySettings();
  if (!supported) return null;
  const active = !!on && Notification.permission === "granted";
  return (
    <>
      <DropdownMenuCheckboxItem
        checked={active}
        onCheckedChange={(v) => (v ? void turnOn() : saveNotifySettings({ on: false }))}
      >
        Notifications
      </DropdownMenuCheckboxItem>
      {active ? (
        <DropdownMenuCheckboxItem
          checked={sound}
          onCheckedChange={(v) => {
            saveNotifySettings({ sound: v });
            if (v) {
              prepareSound();
              chime();
            }
          }}
        >
          Notification sound
        </DropdownMenuCheckboxItem>
      ) : null}
    </>
  );
}
