/**
 * The Relay the app talks to: the live one, unless EXPO_PUBLIC_RELAY_URL says otherwise (a Mac running
 * `pnpm dev`: see docs/mobile-app.md). It's the web app's address: /api and the live updates are behind it.
 */
export const SERVER_URL = (process.env.EXPO_PUBLIC_RELAY_URL || "https://app.relay.operium.pro").replace(
  /\/+$/,
  "",
);

export const IS_LIVE = SERVER_URL === "https://app.relay.operium.pro";

/** The public website, with the pages the stores ask every app to link to (repo relay-site). */
export const SITE_URL = "https://relay.operium.pro";
export const HELP_EMAIL = "support@teamrelay.in";
