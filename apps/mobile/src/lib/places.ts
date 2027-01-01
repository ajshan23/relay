import type { MapLink, Place } from "@relay/core/places";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert, Linking } from "react-native";
import { api, errorText } from "./api";
import { NoLocation } from "./phone-place";

/** Where a branch is. Everyone in it can send it; who may change the branch sets it. */
export function useSavePlace(branch: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (place: Place | null) => api(`/branches/${branch}`, { method: "PATCH", json: { place } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["me"] }),
  });
}

/** What a pasted map link points at. Relay follows the short ones. */
export const readLink = (link: string) => api<MapLink>("/places/read", { method: "POST", json: { link } });

/** Looks like something to read as a link rather than an address. */
export const isLink = (text: string) => /https?:\/\/|^geo:|^\s*-?\d+\.\d+\s*,/i.test(text);

/** "Within 15 m"; null when it's as good as exact. */
export function roughly(within: number | null): string | null {
  if (within === null || within <= 50) return null;
  return within < 1000 ? `${Math.round(within / 10) * 10} m` : `${(within / 1000).toFixed(1)} km`;
}

export function locationProblem(err: unknown) {
  if (!(err instanceof NoLocation))
    return Alert.alert("Couldn't find where you are", err instanceof Error ? err.message : errorText(err));
  Alert.alert(
    "Relay can't see where you are",
    "Allow the location for Relay in the phone's settings, then try again.",
    [
      { text: "Not now", style: "cancel" },
      { text: "Settings", onPress: () => void Linking.openSettings() },
    ],
  );
}
