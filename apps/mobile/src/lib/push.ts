import type { PushSettings } from "@relay/core/push";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import { api, errorText } from "./api";
import { theDemo } from "./demo";
import {
  askPermission,
  type Permission,
  PushUnavailable,
  permission,
  phoneAddress,
  showSample,
} from "./phone-push";
import { storage } from "./storage";

/** What this phone wants to be told, kept by Relay (GET /api/push/device); null when it gets nothing yet. */

const keys = { permission: ["push", "permission"] as const, settings: ["push", "settings"] as const };

const register = async () =>
  (
    await api<{ settings: PushSettings }>("/push/device", {
      method: "PUT",
      json: {
        token: theDemo() ? "sample" : await phoneAddress(),
        platform: Platform.OS === "android" ? "android" : "ios",
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      },
    })
  ).settings;

export function usePush() {
  const qc = useQueryClient();
  const allowed = useQuery({ queryKey: keys.permission, queryFn: permission });
  const settings = useQuery({
    queryKey: keys.settings,
    queryFn: async () => (await api<{ settings: PushSettings | null }>("/push/device")).settings,
  });

  // Allowed or not can change in the phone's own settings while Relay is in the background.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void qc.invalidateQueries({ queryKey: keys.permission });
    });
    return () => sub.remove();
  }, [qc]);

  const turnOn = useMutation({
    mutationFn: async (): Promise<Permission> => {
      const answer = await askPermission();
      qc.setQueryData(keys.permission, answer);
      if (answer === "granted") qc.setQueryData(keys.settings, await register());
      return answer;
    },
  });
  const change = useMutation({
    mutationFn: (part: Partial<PushSettings>) =>
      api<{ settings: PushSettings }>("/push/device", { method: "PATCH", json: part }),
    // The switch moves at once, and back if Relay didn't take it.
    onMutate: async (part) => {
      await qc.cancelQueries({ queryKey: keys.settings });
      const before = qc.getQueryData<PushSettings | null>(keys.settings);
      if (before) qc.setQueryData(keys.settings, { ...before, ...part });
      return { before };
    },
    onSuccess: (r) => qc.setQueryData(keys.settings, r.settings),
    onError: (_err, _part, was) => qc.setQueryData(keys.settings, was?.before),
  });
  const test = useMutation({
    mutationFn: async () => void (await (theDemo() ? showSample() : api("/push/test", { method: "POST" }))),
  });

  return {
    /** Undefined while looking. */
    allowed: allowed.data,
    settings: settings.data,
    error: settings.error,
    turnOn,
    change,
    test,
  };
}

/** A phone's address can change, and people travel: told to Relay once each time the app starts. */
export function useKeepPhoneKnown() {
  const { allowed, settings } = usePush();
  const known = allowed === "granted" && !!settings;
  useEffect(() => {
    if (known) void register().catch(() => undefined);
  }, [known]);
}

export const pushErrorText = (err: unknown) =>
  err instanceof PushUnavailable ? err.message : errorText(err);

const ASKED_KEY = "relay.push.asked";
/** "Not now" in the chat list counts for this phone; the You tab still has it. */
export const wasAsked = () => storage.getItem(ASKED_KEY) === "1";
export const setAsked = () => storage.setItem(ASKED_KEY, "1");
