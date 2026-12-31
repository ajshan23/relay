import type { Permission } from "@relay/core/permissions";
import { Platform } from "react-native";
import { authClient, signOut } from "./auth";
import { SERVER_URL } from "./server";

/** Shapes returned by the API: the parts the app uses. Keep in step with apps/web/src/lib/api.ts. */

export type BranchSummary = {
  id: string;
  name: string;
  timezone: string;
  logoUrl: string | null;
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

/** Chats of one branch, by the inbox's views (GET /api/conversations/counts). */
export type Counts = { open: number; needs_you: number; mine: number; unassigned: number; unread: number };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

/** An error in words for the person looking at it. */
export function errorText(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  // fetch throws a TypeError when the request never got through.
  if (err instanceof TypeError) return "Can't reach Relay. Check your internet connection.";
  return "Something went wrong. Try again.";
}

/** Calls Relay's API with the session kept on this phone. Throws ApiError on a non-2xx reply. */
export async function api<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, headers, ...rest } = init ?? {};
  const res = await fetch(`${SERVER_URL}/api${path}`, {
    ...rest,
    // The session is sent below; the phone's own cookie jar must not add a second, older one. (In a
    // browser, `pnpm preview`, the session is a normal cookie.)
    credentials: Platform.OS === "web" ? "include" : "omit",
    headers: {
      cookie: await authClient.getCookie(),
      ...(json === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: json === undefined ? rest.body : JSON.stringify(json),
  });
  if (res.status === 204) return undefined as T;
  const body = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
  if (!res.ok) {
    // The session ended somewhere else (password changed, removed from the team): back to sign-in.
    if (res.status === 401) void signOut();
    throw new ApiError(
      res.status,
      body?.error ?? "request_failed",
      body?.message ??
        (res.status >= 500
          ? "Something went wrong on our side. Try again in a moment."
          : "That didn't work. Try again."),
    );
  }
  return body as T;
}
