import { startBrowserErrors } from "@relay/errors/browser";

/* Runs before the app does, so an error while it starts is reported too. Off without a DSN. */
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
if (dsn) {
  try {
    startBrowserErrors({
      dsn,
      tunnel: "/problem-reports",
      release: process.env.NEXT_PUBLIC_RELEASE,
      environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT ?? process.env.NODE_ENV,
    });
  } catch (err) {
    // Never the reason the app doesn't start.
    console.warn("[errors] not started", err);
  }
}
