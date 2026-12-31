import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useEffect } from "react";
import { Alert } from "react-native";
import { api, errorText } from "@/lib/api";
import { keepDraft } from "@/lib/drafts";
import { keys, refreshNewest } from "@/lib/inbox";
import { onPressed, setBadge } from "@/lib/phone-push";
import { useKeepPhoneKnown } from "@/lib/push";
import { storage } from "@/lib/storage";

const HANDLED_KEY = "relay.push.handled";

/** Opens the chat of a pressed notification, sends what was answered from outside, and keeps the icon's number. */
export function PushPresses() {
  const qc = useQueryClient();
  useKeepPhoneKnown();

  useEffect(
    () =>
      onPressed(({ key, chatId, reply }) => {
        // The phone may tell about the same press again when the app restarts: a reply must not go out twice.
        if (!chatId || storage.getItem(HANDLED_KEY) === key) return;
        storage.setItem(HANDLED_KEY, key);
        router.navigate({ pathname: "/chat/[id]", params: { id: chatId } });
        if (!reply) return;
        api(`/conversations/${chatId}/messages`, { method: "POST", json: { text: reply } })
          .then(() => refreshNewest(qc, chatId))
          .catch((err) => {
            // Never lose what they wrote.
            keepDraft(chatId, reply);
            Alert.alert("Your reply wasn't sent", `${errorText(err)}\n\n“${reply}”`);
          });
      }),
    [qc],
  );

  const badge = useQuery({
    queryKey: keys.badge(),
    queryFn: async () => (await api<{ unread: number }>("/push/badge")).unread,
  }).data;
  useEffect(() => {
    if (badge !== undefined) setBadge(badge);
  }, [badge]);
  return null;
}
