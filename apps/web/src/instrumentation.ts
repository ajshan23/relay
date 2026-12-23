import type { Instrumentation } from "next";

/** Errors on the web server itself: rendering a page, or a route of its own. (The API is another process.) */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startErrors } = await import("@relay/errors/node");
  startErrors({
    service: "web",
    dsn: process.env.SENTRY_DSN ?? process.env.NEXT_PUBLIC_SENTRY_DSN,
    crashes: false,
  });
}

export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  const { reportError } = await import("@relay/errors");
  // The page's pattern, not its address, which can hold a search.
  reportError(err, { area: "pages", ids: { route: `${request.method} ${context.routePath}` } });
};
