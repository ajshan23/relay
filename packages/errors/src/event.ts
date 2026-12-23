import { cleanPath, cleanText } from "./privacy";

/*
 * The last gate before an event leaves, on the server and in the browser: only what's listed here goes.
 * Written as "keep these" rather than "remove those", so something a new version adds stays home until
 * somebody decides about it.
 */

type Frame = { filename?: string; abs_path?: string; vars?: unknown };
export type SentEvent = {
  message?: string;
  exception?: { values?: { type?: string; value?: string; stacktrace?: { frames?: Frame[] } }[] };
  request?: { url?: string; method?: string; headers?: Record<string, string> };
  user?: { id?: string | number };
  breadcrumbs?: { category?: string; message?: string; data?: Record<string, unknown> }[];
  extra?: unknown;
  contexts?: Record<string, unknown>;
  tags?: Record<string, unknown>;
  transaction?: string;
};

/** What the machine is: harmless, and it tells a bug in one browser from a bug in all. */
const keptContexts = ["os", "browser", "device", "runtime", "app", "ids", "left_out"];

export function cleanEvent<T extends SentEvent>(event: T): T {
  if (event.message) event.message = cleanText(event.message);
  if (event.transaction) event.transaction = cleanPath(event.transaction);
  for (const e of event.exception?.values ?? []) {
    if (e.value) e.value = cleanText(e.value);
    for (const f of e.stacktrace?.frames ?? []) {
      f.vars = undefined;
      // A script's address can have anything after "?".
      if (f.filename) f.filename = f.filename.split("?")[0];
      if (f.abs_path) f.abs_path = f.abs_path.split("?")[0];
    }
  }
  // The address without its search, and which browser it was; no other header.
  const { url, method, headers } = event.request ?? {};
  const browser = headers?.["User-Agent"];
  event.request = url
    ? {
        url: cleanPath(url),
        ...(method ? { method } : {}),
        ...(browser ? { headers: { "User-Agent": browser } } : {}),
      }
    : undefined;
  event.user = event.user?.id === undefined ? undefined : { id: event.user.id };
  event.extra = undefined;
  event.contexts = Object.fromEntries(
    Object.entries(event.contexts ?? {}).filter(([name]) => keptContexts.includes(name)),
  );
  event.breadcrumbs = event.breadcrumbs?.map((b) => {
    const data = b.data ?? {};
    const kept: Record<string, unknown> = {};
    for (const k of ["method", "status_code"]) if (data[k] !== undefined) kept[k] = data[k];
    for (const k of ["url", "from", "to"]) if (typeof data[k] === "string") kept[k] = cleanPath(data[k]);
    return { ...b, message: b.message ? cleanText(b.message) : undefined, data: kept };
  });
  return event;
}
