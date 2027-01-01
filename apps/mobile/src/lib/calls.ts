import { useSyncExternalStore } from "react";
import { Alert, Linking, Platform } from "react-native";
import { api, errorText } from "./api";
import { ask } from "./ask";
import { type CallInfo, type CallNews, createCalls, NoMicrophone } from "./call-machine";
import { hasLine, openLine } from "./line";

/** WhatsApp voice calls on this phone. The rules are in call-machine.ts, the sound in line.ts. */

const post = <T>(path: string, json?: object) => api<T>(path, { method: "POST", json });
const one = async (r: Promise<{ call: CallInfo }>) => (await r).call;

export const calls = createCalls({
  openLine,
  server: {
    live: async () => (await api<{ calls: CallInfo[] }>("/calls/live")).calls,
    call: (id) => one(api(`/calls/${id}`)),
    place: (conversationId, sdp) => one(post("/calls", { conversationId, sdp })),
    answer: (id, sdp) => post(`/calls/${id}/answer`, { sdp }),
    decline: (id) => post(`/calls/${id}/decline`),
    hangup: (id) => post(`/calls/${id}/hangup`),
  },
});

export const useCalls = () => useSyncExternalStore(calls.subscribe, calls.now, calls.now);
/** Somebody talks on this phone right now: nothing else may use its sound. */
export const onCall = () => calls.now().live !== null;

/** From the live updates (live.tsx). */
export function callNews(data: string) {
  // Expo Go can't carry a call, so it doesn't ring for one either.
  if (!hasLine()) return;
  try {
    void calls.heard(JSON.parse(data) as CallNews);
  } catch {
    // Ignore a malformed hint.
  }
}

/** What to say when a call didn't work, with the way to the phone's settings when that's what it needs. */
export function callProblem(title: string, err: unknown) {
  if (!(err instanceof NoMicrophone))
    return Alert.alert(title, err instanceof Error ? err.message : errorText(err));
  Alert.alert(
    "Relay can't hear you",
    "Allow the microphone for Relay in the phone's settings, then try again.",
    [
      { text: "Not now", style: "cancel" },
      { text: "Settings", onPress: () => void Linking.openSettings() },
    ],
  );
}

type Permission = { canCall: boolean; canAsk: boolean; reason: string | null };

/**
 * The call button in a chat. WhatsApp only lets a business call people who allowed it: with that it calls, without
 * it it offers to ask them in the chat.
 */
export async function callCustomer(chat: { conversationId: string; name: string }) {
  if (!hasLine())
    return Alert.alert(
      "Calls need the Relay app itself",
      `They don't work in Expo Go${Platform.OS === "ios" ? ", only in the app from TestFlight or the App Store" : ""}.`,
    );
  if (onCall()) return;
  let may: Permission;
  try {
    may = await api<Permission>(
      `/calls/permission?conversationId=${encodeURIComponent(chat.conversationId)}`,
    );
  } catch (err) {
    return Alert.alert("Couldn't start the call", errorText(err));
  }
  if (may.canCall)
    return ask(
      `Call ${chat.name}?`,
      "A WhatsApp voice call from your business number.",
      { yes: "Call" },
      () => {
        calls.call(chat).catch((err) => callProblem("Couldn't call", err));
      },
    );
  if (!may.canAsk) return Alert.alert(`You can't call ${chat.name} yet`, may.reason ?? undefined);
  ask(
    `Ask ${chat.name} if you may call?`,
    "WhatsApp lets businesses call only people who allowed it. They get a message with Allow and Don't allow. You can ask once a day, twice a week.",
    { yes: "Ask" },
    () => {
      post("/calls/ask", { conversationId: chat.conversationId }).catch((err) =>
        Alert.alert("Not asked", errorText(err)),
      );
    },
  );
}
