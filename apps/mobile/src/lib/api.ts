import type { Permission } from "@relay/core/permissions";
import type { Place } from "@relay/core/places";
import { Platform } from "react-native";
import { authClient, signOut } from "./auth";
import { askDemo, theDemo } from "./demo";
import { SERVER_URL } from "./server";

/** Shapes returned by the API: the parts the app uses. Keep in step with apps/web/src/lib/api.ts. */

export type BranchSummary = {
  id: string;
  name: string;
  timezone: string;
  logoUrl: string | null;
  /** Where it is on the map. */
  place?: Place | null;
  /** Their role name(s) in this branch, or "Owner". */
  role: string | null;
  permissions: Permission[];
};

export type Me = {
  user: { id: string; name: string; email: string; image: string | null };
  organization: { id: string; name: string; slug: string } | null;
  owner: boolean;
  permissions: Permission[];
  branches: BranchSummary[];
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

/** The request never got through: no connection, or Relay is down. */
export class Unreachable extends Error {}

/** An error in words for the person looking at it. */
export function errorText(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Unreachable) return "Can't reach Relay. Check your internet connection.";
  return "Something went wrong. Try again.";
}

/** Who this phone is, for requests that don't go through api(). A browser (`pnpm preview`) knows by itself. */
export async function sessionHeaders(): Promise<Record<string, string>> {
  const cookie = await authClient.getCookie();
  return cookie ? { cookie } : {};
}

/** Relay's answer, or an ApiError that says what went wrong. */
export function readAnswer<T>(status: number, body: unknown): T {
  if (status >= 200 && status < 300) return body as T;
  const said = body as { error?: string; message?: string } | null;
  // The session ended somewhere else (password changed, removed from the team): back to sign-in.
  if (status === 401) void signOut();
  throw new ApiError(
    status,
    said?.error ?? "request_failed",
    said?.message ??
      (status >= 500
        ? "Something went wrong on our side. Try again in a moment."
        : "That didn't work. Try again."),
  );
}

/** Calls Relay's API with the session kept on this phone. Throws ApiError on a non-2xx reply. */
export async function api<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, headers, ...rest } = init ?? {};
  const demo = theDemo();
  if (demo) {
    const { status, body } = await askDemo(demo, rest.method ?? "GET", path, json);
    return readAnswer<T>(status, body);
  }
  const res = await fetch(`${SERVER_URL}/api${path}`, {
    ...rest,
    // The session is sent below; the phone's own cookie jar must not add a second, older one. (In a
    // browser, `pnpm preview`, the session is a normal cookie.)
    credentials: Platform.OS === "web" ? "include" : "omit",
    headers: {
      ...(await sessionHeaders()),
      ...(json === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: json === undefined ? rest.body : JSON.stringify(json),
  }).catch((err) => {
    throw new Unreachable(String(err));
  });
  if (res.status === 204) return undefined as T;
  return readAnswer<T>(res.status, await res.json().catch(() => null));
}
