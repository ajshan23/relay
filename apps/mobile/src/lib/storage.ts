import * as SecureStore from "expo-secure-store";

/** Small things kept on this phone, encrypted by the system (iOS Keychain, Android Keystore). */
export const storage = {
  getItem: (key: string) => SecureStore.getItem(key),
  getItemAsync: (key: string) => SecureStore.getItemAsync(key),
  setItem: (key: string, value: string) => SecureStore.setItem(key, value),
  setItemAsync: (key: string, value: string) => SecureStore.setItemAsync(key, value),
};
