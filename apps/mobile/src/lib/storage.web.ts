/** `pnpm preview` only (the app in a browser, to look at screens): there is no Keychain there. */
export const storage = {
  getItem: (key: string) => window.localStorage.getItem(key),
  getItemAsync: async (key: string) => window.localStorage.getItem(key),
  setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
  setItemAsync: async (key: string, value: string) => window.localStorage.setItem(key, value),
};

export const LOCK_KEY = "relay.lock";

/** Which chats are translated on this phone, and into what. */
export const TRANSLATE_KEY = "relay.translate";
