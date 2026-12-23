import { createTunnel } from "@relay/errors/tunnel";

/** Where the browser sends its error reports (see src/instrumentation-client.ts). */
const pass = createTunnel({ dsn: process.env.NEXT_PUBLIC_SENTRY_DSN });

export const POST = (request: Request) => pass(request);
