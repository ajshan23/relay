import { expoClient } from "@better-auth/expo/client";
import { emailOTPClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import { endDemo, theDemo } from "./demo";
import { stopPhone } from "./phone-push";
import { SERVER_URL } from "./server";
import { LOCK_KEY, storage } from "./storage";

/**
 * Sign-in and the session, against the same /api/auth as the web app. A phone has no browser cookies, so
 * the Expo plugin keeps the session in the phone's secure storage and sends it with each request.
 *
 * `origin`: Better Auth refuses changes made with a session unless they come from Relay's own address. A
 * browser says where a request comes from by itself; an app has to.
 */
export const authClient = createAuthClient({
  baseURL: SERVER_URL,
  fetchOptions: { headers: { origin: SERVER_URL } },
  plugins: [expoClient({ scheme: "relay", storagePrefix: "relay", storage }), emailOTPClient()],
});

export const useSession = authClient.useSession;

export type AuthError = { code?: string; message?: string; status?: number };

/**
 * Runs a sign-in step and gives what went wrong, or null. Without a connection Better Auth throws instead of
 * answering; that comes back as an error with no status (see auth-messages.ts).
 */
export async function attempt(step: () => Promise<{ error: AuthError | null }>): Promise<AuthError | null> {
  try {
    return (await step()).error;
  } catch {
    return {};
  }
}

/** Signs this phone out. What's kept here goes first, so it works without a connection too. */
export async function signOut() {
  await stopPhone();
  // The next person on this phone chooses for themselves.
  storage.setItem(LOCK_KEY, "");
  if (theDemo()) return endDemo();
  return attempt(() => authClient.signOut());
}
