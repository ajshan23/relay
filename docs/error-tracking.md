# Error tracking

When something in Relay breaks, a report goes to Sentry with what went wrong, where in the code, for which
business, and in which version. Without a DSN nothing is sent and errors are only in the logs.

```
browser ── /problem-reports (our own address) ─┐
web · api · realtime · worker ─────────────────┴─▶ Sentry (or anything that speaks its protocol)
```

Everything goes through one package, `packages/errors`. The rest of Relay calls `reportError(err, {area, orgId, ids})`
and doesn't know Sentry exists.

## What is reported

- Requests that fail on our side (the person sees a reference; the report and the log line have the same one).
- Background jobs that gave up after their last try: sending, receiving, files, imports, templates, calendar…
- Automation and AI agent runs that stopped with an error.
- Messages waiting over 10 seconds, Redis nearly full, counts that had to be repaired.
- Crashes of a process, and errors on a page in the browser.

Not reported, because they're part of the day: a job that will be tried again, a number that isn't on WhatsApp,
a closed reply window, somebody without permission, a browser that lost its connection.

## What never leaves Relay

Messages, names, phone numbers, emails, tokens, request bodies, headers, cookies, search words and the values of
database statements. Only ids go (business, person, message). `src/privacy.ts` cleans every text, `src/event.ts`
keeps only listed parts, and the SDK's own collection is off, category by category: an update that adds a new
category fails the type check until somebody decides.

## Floods

Each problem is sent at most 5 times a minute per process (3 in a browser), 60 in all, and the next report says how
many were left out. So an outage doesn't use up the month's allowance.

## Turning it on

1. Make a **new Sentry organization for Relay** at sentry.io (EU or US storage is chosen here and can't be changed).
   Make two projects: `relay-server` (platform Node.js) and `relay-web` (platform Browser JavaScript).
2. On the server, in `/var/www/ajmal/relay/.env`:
   ```
   SENTRY_DSN=<DSN of relay-server>
   SENTRY_ENVIRONMENT=production
   ```
   and in `apps/web/.env.production.local`:
   ```
   NEXT_PUBLIC_SENTRY_DSN=<DSN of relay-web>
   NEXT_PUBLIC_SENTRY_ENVIRONMENT=production
   ```
3. Build the web app again and restart:
   `pnpm --filter @relay/web build && pm2 reload ecosystem.config.cjs`
4. In Sentry, for both projects: Settings → Security & Privacy → turn on "Prevent Storing of IP Addresses", and add an
   alert "a new issue is created" to your email.
5. Send a test from the server: `pnpm --filter @relay/worker errors:test` (prints the reference to look for).

**Readable browser errors (optional).** Browser code is shrunk, so its errors point at `a.b(1:2345)`. With an
organization token (Settings → Auth Tokens) in `.env` as `SENTRY_AUTH_TOKEN`, plus `SENTRY_ORG` and
`SENTRY_PROJECT_WEB=relay-web`, each deploy's web build makes source maps, uploads them and deletes them
(`scripts/upload-source-maps.sh`). They are never on the site. The build then needs more memory.

## Finding what somebody reports

They send the reference from their screen, for example `47iva7f9`. In Sentry search `reference:47iva7f9`; in the logs
`pm2 logs --nostream --lines 100000 | grep 47iva7f9`. All of one business: `org:org_01…`. One part: `area:sending`.

## In code

```ts
import { reportError, reportProblem } from "@relay/errors";

reportError(err, { area: "broadcasts", orgId, ids: { broadcastId }, group: "prepare" });
reportProblem("40 messages are waiting", { area: "queues" });
```

- `ids` takes ids only, never what a customer wrote.
- `group` makes errors one issue whatever their words; without it they group by where they happened.
- A job reports by itself when it gives up (`watchJobs`). Throw `UnrecoverableError` for an answer that isn't an error.
- Something that recovers by itself: `console.warn`.
