"use client";

import { Icon } from "@relay/ui/components/icon";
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
    <div className="flex flex-col gap-2 border-b bg-muted/40 px-4 py-3 text-sm">
      <p className="flex items-start gap-2">
        <Icon name="notifications" size="sm" className="mt-0.5 shrink-0 text-muted-foreground" />
        Get a popup when a customer needs you, even while you're on another site.
      </p>
      <div className="flex gap-2 pl-6">
        <Button size="sm" onClick={() => void turnOn()}>
          Turn on
        </Button>
        <Button size="sm" variant="ghost" onClick={() => saveNotifySettings({ on: false })}>
          Not now
        </Button>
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
