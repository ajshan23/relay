import { router, usePathname } from "expo-router";
import { useEffect } from "react";
import { AppState } from "react-native";
import { isShared } from "@/lib/shared-in";

/** Somebody shared something to Relay from another app: asks who gets it, also after signing in. */
export function SharedToRelay() {
  const here = usePathname() === "/share";
  useEffect(() => {
    if (here) return;
    const look = () => {
      if (isShared()) router.push("/share");
    };
    look();
    const sub = AppState.addEventListener("change", (s) => s === "active" && look());
    return () => sub.remove();
  }, [here]);
  return null;
}
