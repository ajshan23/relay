import * as SecureStore from "expo-secure-store";

/** Small things kept on this phone, encrypted by the system (iOS Keychain, Android Keystore). */
export const storage = {
  getItem: (key: string) => SecureStore.getItem(key),
  getItemAsync: (key: string) => SecureStore.getItemAsync(key),
  setItem: (key: string, value: string) => SecureStore.setItem(key, value),
  setItemAsync: (key: string, value: string) => SecureStore.setItemAsync(key, value),
};

/** The lock on this phone: after how many seconds away, or nothing. Goes when somebody signs out. */
export const LOCK_KEY = "relay.lock";

/** Which chats are translated on this phone, and into what. */
export const TRANSLATE_KEY = "relay.translate";
