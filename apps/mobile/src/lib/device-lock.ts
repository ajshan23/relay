import * as Local from "expo-local-authentication";
import { Platform } from "react-native";

/** What this phone can ask its owner for, in its own words; null when it has neither a code nor anything else. */
export async function unlockName(): Promise<string | null> {
  const level = await Local.getEnrolledLevelAsync();
  if (level === Local.SecurityLevel.NONE) return null;
  if (level === Local.SecurityLevel.SECRET) return "the phone's code";
  const kinds = await Local.supportedAuthenticationTypesAsync();
  const face = kinds.includes(Local.AuthenticationType.FACIAL_RECOGNITION);
  if (Platform.OS === "ios") return face ? "Face ID" : "Touch ID";
  return face ? "your face or fingerprint" : "your fingerprint";
}

/** Asks with the phone's own question. After a few failed tries the phone asks for its code. */
export async function askOwner(why: string): Promise<boolean> {
  const r = await Local.authenticateAsync({ promptMessage: why, cancelLabel: "Cancel" });
  return r.success;
}
